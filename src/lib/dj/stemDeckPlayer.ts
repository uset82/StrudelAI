/**
 * DJ4.43 — Sample-accurate `stereo <-> 4-stem` deck playback.
 *
 * A deck has two mutually exclusive lanes sharing one timeline and one media position:
 * the original stereo AudioBuffer, and four Demucs stem buffers (`drums`, `bass`,
 * `vocals`, `other`). Only one lane ever sounds: switching schedules the outgoing
 * source(s) to stop and the incoming source(s) to start at the exact same
 * AudioContext sample, with the media offset projected to that instant. Per-stem
 * mute/solo/gain/restore state is preserved across switches.
 *
 * Zero cold audio invariant: constructing this class never creates an AudioContext,
 * Worker, or AudioWorklet; all nodes come from the injected `ctx`.
 */

import { DJ_STEM_IDS, type DeckPlaybackMode, type DeckStemControlState, type DjStemId } from './dj4Contracts';
import { DJ_PITCH_LOCK_WORKLET_SOURCE } from './audio-deck';

export interface StemDeckBuffers {
    stereo: AudioBuffer | null;
    stems: Partial<Record<DjStemId, AudioBuffer>>;
}

export interface StemDeckPlayerOptions {
    ctx: BaseAudioContext;
    destination: AudioNode;
    onEnded?: () => void;
    /** Defaults to max(12 ms, baseLatency + 5 ms) — enough for a glitch-free atomic cut. */
    lookaheadSec?: number;
}

export interface StemDeckSwitchAudit {
    mode: DeckPlaybackMode;
    soundingMode: DeckPlaybackMode | null;
    stereoActive: boolean;
    stemActive: number;
    /** Always false when no outgoing source outlives the incoming cut. */
    doubleLayered: boolean;
    atAudioTime: number;
}

export const DEFAULT_STEM_CONTROL: Readonly<DeckStemControlState> = Object.freeze({
    muted: false,
    solo: false,
    gain: 1,
});

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const PITCH_LOCK_WORKLET_NAME = 'aether-dj-pitch-lock';
const pitchLockModules = new WeakMap<BaseAudioContext, Promise<void>>();
const MAX_JOG_BEND = 0.08;

export class StemDeckPlayer {
    readonly output: GainNode;
    private readonly ctx: BaseAudioContext;
    private destination: AudioNode;
    private readonly onEnded?: () => void;
    private readonly lookaheadSec: number;

    private buffers: StemDeckBuffers = { stereo: null, stems: {} };
    private mode: DeckPlaybackMode = 'stereo';
    private soundingMode: DeckPlaybackMode | null = null;

    private stereoSource: AudioBufferSourceNode | null = null;
    private stemSources: Partial<Record<DjStemId, AudioBufferSourceNode>> = {};
    private stemGains: Partial<Record<DjStemId, GainNode>> = {};
    private controls: Record<DjStemId, DeckStemControlState> = emptyControls();
    /** Outgoing sources stopped on the audio clock; they own the sound until `pendingSwitch.when`. */
    private outgoing: AudioBufferSourceNode[] = [];
    private outgoingMode: DeckPlaybackMode | null = null;

    private startTimeSec = 0;
    private offsetSec = 0;
    private rate = 1;
    private jogBend = 0;
    private detuneCents = 0;
    private loop: { enabled: boolean; startSec: number; endSec: number } = { enabled: false, startSec: 0, endSec: 0 };
    private pendingSwitch: { when: number; mode: DeckPlaybackMode; offsetAtWhen: number } | null = null;

    private keyLock = false;
    private pitchLockNode: AudioWorkletNode | null = null;
    private pitchLockGeneration = 0;

    constructor(options: StemDeckPlayerOptions) {
        this.ctx = options.ctx;
        this.destination = options.destination;
        this.onEnded = options.onEnded;
        this.lookaheadSec = options.lookaheadSec ?? Math.max(0.012, ((options.ctx as AudioContext).baseLatency || 0) + 0.005);
        this.output = this.ctx.createGain();
        this.output.connect(this.destination);
        for (const stem of DJ_STEM_IDS) {
            const gain = this.ctx.createGain();
            gain.gain.value = DEFAULT_STEM_CONTROL.gain;
            gain.connect(this.output);
            this.stemGains[stem] = gain;
        }
    }

    getMode(): DeckPlaybackMode {
        return this.mode;
    }

    getBuffers(): StemDeckBuffers {
        return { stereo: this.buffers.stereo, stems: { ...this.buffers.stems } };
    }

    getStemState(stem: DjStemId): DeckStemControlState {
        return { ...this.controls[stem] };
    }

    getAllStemStates(): Record<DjStemId, DeckStemControlState> {
        return Object.fromEntries(DJ_STEM_IDS.map(stem => [stem, this.getStemState(stem)])) as Record<DjStemId, DeckStemControlState>;
    }

    getEffectiveStemGain(stem: DjStemId): number {
        const state = this.controls[stem];
        const anySolo = DJ_STEM_IDS.some(id => this.controls[id].solo);
        return !state.muted && (!anySolo || state.solo) ? state.gain : 0;
    }

    setStemState(stem: DjStemId, patch: Partial<DeckStemControlState>): { ok: boolean; reason?: string } {
        if (!DJ_STEM_IDS.includes(stem)) return { ok: false, reason: 'unknown_stem' };
        const current = this.controls[stem];
        const next: DeckStemControlState = {
            muted: patch.muted === undefined ? current.muted : Boolean(patch.muted),
            solo: patch.solo === undefined ? current.solo : Boolean(patch.solo),
            gain: patch.gain === undefined ? current.gain : Number.isFinite(patch.gain) ? clamp(patch.gain, 0, 2) : current.gain,
        };
        this.controls[stem] = next;
        this.applyStemGains();
        return { ok: true };
    }

    restoreAllStems(): { ok: boolean } {
        this.controls = emptyControls();
        this.applyStemGains();
        return { ok: true };
    }

    private applyStemGains() {
        const now = this.ctx.currentTime;
        for (const stem of DJ_STEM_IDS) {
            const gain = this.stemGains[stem]?.gain;
            if (!gain) continue;
            const target = this.getEffectiveStemGain(stem);
            gain.cancelScheduledValues(now);
            gain.setValueAtTime(target, now);
        }
    }

    setDestination(destination: AudioNode) {
        this.destination = destination;
        try { this.output.disconnect(); } catch { /* already detached */ }
        this.output.connect(destination);
        if (this.pitchLockNode) {
            try { this.pitchLockNode.disconnect(); } catch { /* already detached */ }
            this.pitchLockNode.connect(destination);
        }
    }

    load(buffers: StemDeckBuffers, { resetControls = true } = {}) {
        this.stopAllSources();
        this.buffers = {
            stereo: buffers.stereo ?? null,
            stems: Object.fromEntries(DJ_STEM_IDS.map(stem => [stem, buffers.stems?.[stem] ?? null])) as Partial<Record<DjStemId, AudioBuffer>>,
        };
        this.offsetSec = 0;
        this.jogBend = 0;
        this.soundingMode = null;
        this.outgoingMode = null;
        this.outgoing = [];
        this.pendingSwitch = null;
        if (resetControls) this.restoreAllStems();
        this.loop = { enabled: false, startSec: 0, endSec: this.getDurationSec() };
    }

    getDurationSec(): number {
        if (this.mode === 'stereo') return this.buffers.stereo?.duration ?? 0;
        const durations = DJ_STEM_IDS.map(stem => this.buffers.stems[stem]?.duration ?? 0).filter(d => d > 0);
        return durations.length ? Math.max(...durations) : 0;
    }

    private getSourceRate() {
        return clamp(this.rate * (1 + this.jogBend), 0.25, 4);
    }

    getEffectivePlaybackRate() {
        return this.getSourceRate() * 2 ** (this.detuneCents / 1200);
    }

    setPlaybackRate(rate: number) {
        const next = clamp(rate, 0.25, 4);
        if (Math.abs(next - this.rate) < 1e-6) return;
        const now = this.ctx.currentTime;
        const pos = this.positionAt(now);
        this.offsetSec = pos;
        this.startTimeSec = now;
        this.rate = next;
        const sourceRate = this.getSourceRate();
        for (const source of this.liveSources()) source.playbackRate.setValueAtTime(sourceRate, now);
        this.pitchLockNode?.port.postMessage({ type: 'rate', rate: sourceRate });
    }

    setJogBend(bend: number) {
        const next = clamp(bend, -MAX_JOG_BEND, MAX_JOG_BEND);
        if (Math.abs(next - this.jogBend) < 1e-4) return;
        const now = this.ctx.currentTime;
        this.offsetSec = this.positionAt(now);
        this.startTimeSec = now;
        this.jogBend = next;
        const sourceRate = this.getSourceRate();
        for (const source of this.liveSources()) source.playbackRate.setValueAtTime(sourceRate, now);
        this.pitchLockNode?.port.postMessage({ type: 'rate', rate: sourceRate });
    }

    setDetuneCents(cents: number) {
        if (Math.abs(cents - this.detuneCents) < 1e-6) return;
        const now = this.ctx.currentTime;
        this.offsetSec = this.positionAt(now);
        this.startTimeSec = now;
        this.detuneCents = cents;
        for (const source of this.liveSources()) source.detune.setValueAtTime(cents, now);
    }

    setLoop(loop: { enabled: boolean; startSec: number; endSec: number }) {
        const duration = this.getDurationSec();
        const next = {
            enabled: Boolean(loop.enabled),
            startSec: clamp(loop.startSec, 0, duration),
            endSec: clamp(loop.endSec, 0, duration),
        };
        if (next.endSec <= next.startSec) next.enabled = false;
        const now = this.ctx.currentTime;
        if (this.isPlaying()) {
            this.offsetSec = this.positionAt(now);
            this.startTimeSec = now;
        }
        this.loop = next;
        for (const source of this.liveSources()) {
            source.loop = next.enabled;
            if (next.enabled) {
                source.loopStart = next.startSec;
                source.loopEnd = next.endSec;
            }
        }
    }

    private liveSources(): AudioBufferSourceNode[] {
        const list: AudioBufferSourceNode[] = [];
        if (this.stereoSource) list.push(this.stereoSource);
        for (const stem of DJ_STEM_IDS) {
            const source = this.stemSources[stem];
            if (source) list.push(source);
        }
        return list;
    }

    private promoteSwitch(now: number) {
        if (this.pendingSwitch && now >= this.pendingSwitch.when) {
            this.pendingSwitch = null;
            this.outgoing = [];
            this.soundingMode = this.mode;
        }
    }

    private positionAt(now: number): number {
        this.promoteSwitch(now);
        const duration = this.getDurationSec();
        if (!duration) return 0;
        if (this.pendingSwitch) {
            // Before the cut, the outgoing lane still owns the position; project backwards from the cut.
            const projected = this.pendingSwitch.offsetAtWhen - (this.pendingSwitch.when - now) * this.getEffectivePlaybackRate();
            return clamp(projected, 0, duration);
        }
        if (!this.isSounding()) return clamp(this.offsetSec, 0, duration);
        let pos = this.offsetSec + Math.max(0, now - this.startTimeSec) * this.getEffectivePlaybackRate();
        if (this.loop.enabled && this.loop.endSec > this.loop.startSec) {
            const len = this.loop.endSec - this.loop.startSec;
            if (pos >= this.loop.endSec) pos = this.loop.startSec + ((pos - this.loop.startSec) % len);
        }
        return clamp(pos, 0, duration);
    }

    getPositionSec(now = this.ctx.currentTime): number {
        return this.positionAt(now);
    }

    private soundingSources(): AudioBufferSourceNode[] {
        return this.pendingSwitch ? this.outgoing : this.liveSources();
    }

    private soundingModeAtSwitch(): DeckPlaybackMode | null {
        return this.pendingSwitch ? this.outgoingMode : this.soundingMode;
    }

    private isSounding(): boolean {
        return this.soundingModeAtSwitch() !== null && this.soundingSources().length > 0;
    }

    isPlaying(): boolean {
        this.promoteSwitch(this.ctx.currentTime);
        return this.isSounding() || this.pendingSwitch !== null;
    }

    /** Count sources that are currently sounding (stereo xor stems); never both. */
    activeSourceCount(now = this.ctx.currentTime): number {
        this.promoteSwitch(now);
        return this.soundingSources().length;
    }

    audit(atAudioTime = this.ctx.currentTime): StemDeckSwitchAudit {
        this.promoteSwitch(atAudioTime);
        const sounding = this.soundingSources();
        const soundingMode = this.soundingModeAtSwitch();
        const stereoActive = soundingMode === 'stereo' && sounding.length > 0;
        const stemActive = soundingMode === 'stems' ? sounding.length : 0;
        return {
            mode: this.mode,
            soundingMode,
            stereoActive,
            stemActive,
            doubleLayered: stereoActive && stemActive > 0,
            atAudioTime,
        };
    }

    /** Sample-accurate mode switch on the shared AudioContext clock; never layers both lanes. */
    setMode(mode: DeckPlaybackMode, atAudioTime?: number): { ok: boolean; reason?: string; when?: number } {
        this.promoteSwitch(this.ctx.currentTime);
        if (mode !== 'stereo' && mode !== 'stems') return { ok: false, reason: 'invalid_mode' };
        if (mode === this.mode && !this.pendingSwitch) return { ok: true, when: atAudioTime ?? this.ctx.currentTime };
        if (mode === 'stereo' && !this.buffers.stereo) return { ok: false, reason: 'stereo_missing' };
        if (mode === 'stems' && !DJ_STEM_IDS.some(stem => this.buffers.stems[stem])) return { ok: false, reason: 'stems_missing' };
        const now = this.ctx.currentTime;
        const when = Math.max(now + this.lookaheadSec, atAudioTime ?? 0);
        if (!this.isSounding()) {
            this.stopAllSources();
            this.mode = mode;
            this.soundingMode = null;
            this.pendingSwitch = null;
            return { ok: true, when };
        }
        const offset = this.positionAt(when);
        this.outgoingMode = this.soundingModeAtSwitch();
        this.stopAllSources(when);
        this.mode = mode;
        this.pendingSwitch = { when, mode, offsetAtWhen: offset };
        this.startLane(mode, when, offset);
        this.startTimeSec = when;
        this.offsetSec = offset;
        return { ok: true, when };
    }

    play(atAudioTime?: number) {
        if (this.isPlaying()) return false;
        const duration = this.getDurationSec();
        if (!duration) return false;
        const when = Math.max(this.ctx.currentTime, atAudioTime ?? this.ctx.currentTime);
        const offset = clamp(this.offsetSec, 0, Math.max(0, duration - 1e-6));
        this.startLane(this.mode, when, offset);
        this.startTimeSec = when;
        this.offsetSec = offset;
        this.soundingMode = this.mode;
        this.pendingSwitch = null;
        return true;
    }

    pause() {
        if (!this.isPlaying()) return;
        this.offsetSec = this.positionAt(this.ctx.currentTime);
        this.stopAllSources();
        this.soundingMode = null;
        this.pendingSwitch = null;
    }

    stop() {
        this.stopAllSources();
        this.offsetSec = 0;
        this.soundingMode = null;
        this.pendingSwitch = null;
    }

    seek(sec: number) {
        const duration = this.getDurationSec();
        const next = clamp(sec, 0, duration);
        if (!this.isPlaying()) {
            this.offsetSec = next;
            return;
        }
        const now = this.ctx.currentTime;
        const when = Math.max(now + this.lookaheadSec, now);
        this.stopAllSources(when);
        this.startLane(this.soundingMode ?? this.mode, when, next);
        this.startTimeSec = when;
        this.offsetSec = next;
        this.soundingMode = this.soundingMode ?? this.mode;
    }

    private startLane(mode: DeckPlaybackMode, when: number, offset: number) {
        if (mode === 'stereo') {
            const buffer = this.buffers.stereo;
            if (!buffer) return;
            this.stereoSource = this.createSource(buffer, when, offset, this.output);
            return;
        }
        for (const stem of DJ_STEM_IDS) {
            const buffer = this.buffers.stems[stem];
            const gain = this.stemGains[stem];
            if (!buffer || !gain) continue;
            this.stemSources[stem] = this.createSource(buffer, when, offset, gain);
        }
    }

    private createSource(buffer: AudioBuffer, when: number, offset: number, destination: AudioNode): AudioBufferSourceNode {
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = this.getSourceRate();
        source.detune.value = this.detuneCents;
        source.loop = this.loop.enabled;
        if (this.loop.enabled) {
            source.loopStart = this.loop.startSec;
            source.loopEnd = this.loop.endSec;
        }
        source.connect(this.pitchLockNode ?? destination);
        source.onended = () => {
            source.disconnect();
            if (this.stereoSource === source) this.stereoSource = null;
            for (const stem of DJ_STEM_IDS) {
                if (this.stemSources[stem] === source) delete this.stemSources[stem];
            }
            if (!this.liveSources().length) {
                this.soundingMode = null;
                this.offsetSec = 0;
                this.onEnded?.();
            }
        };
        source.start(when, Math.min(offset, Math.max(0, buffer.duration - 1e-6)));
        return source;
    }

    private stopAllSources(when?: number) {
        const current = this.liveSources();
        for (const source of current) {
            try {
                if (when === undefined) source.stop();
                else source.stop(when);
            } catch { /* already stopped or scheduled */ }
        }
        this.outgoing = when === undefined ? [] : current;
        if (when === undefined) this.outgoingMode = null;
        this.stereoSource = null;
        this.stemSources = {};
    }

    isKeyLocked() {
        return this.keyLock;
    }

    isPitchLockActive() {
        return this.keyLock && this.pitchLockNode !== null;
    }

    /** Opt-in pitch-lock shared with AudioDeck; loads nothing until enabled. */
    setKeyLock(enabled: boolean) {
        const next = Boolean(enabled);
        if (next === this.keyLock && (!next || this.pitchLockNode)) return;
        this.keyLock = next;
        const generation = ++this.pitchLockGeneration;
        if (!next) {
            const node = this.pitchLockNode;
            this.pitchLockNode = null;
            if (node) {
                try { node.disconnect(); } catch { /* detached */ }
                try { node.port.close(); } catch { /* closed */ }
            }
            this.rerouteSources();
            return;
        }
        void this.ensurePitchLockNode(generation);
    }

    private async ensurePitchLockNode(generation: number) {
        const ctx = this.ctx;
        if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' ||
            typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
        let loaded = pitchLockModules.get(ctx);
        if (!loaded) {
            const url = URL.createObjectURL(new Blob([DJ_PITCH_LOCK_WORKLET_SOURCE], { type: 'text/javascript' }));
            loaded = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
            pitchLockModules.set(ctx, loaded);
        }
        try {
            await loaded;
        } catch {
            pitchLockModules.delete(ctx);
            return;
        }
        if (generation !== this.pitchLockGeneration || !this.keyLock || this.pitchLockNode) return;
        const node = new AudioWorkletNode(ctx, PITCH_LOCK_WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 2,
            channelCountMode: 'explicit',
            outputChannelCount: [2],
            processorOptions: { rate: this.getSourceRate() },
        });
        node.connect(this.destination);
        this.pitchLockNode = node;
        this.rerouteSources();
    }

    private rerouteSources() {
        if (!this.isPlaying()) return;
        const offset = this.positionAt(this.ctx.currentTime);
        const mode = this.soundingMode ?? this.mode;
        this.stopAllSources();
        this.startLane(mode, this.ctx.currentTime, offset);
        this.startTimeSec = this.ctx.currentTime;
        this.offsetSec = offset;
        this.soundingMode = mode;
    }

    dispose() {
        this.keyLock = false;
        this.pitchLockGeneration++;
        this.setKeyLock(false);
        this.stop();
        for (const stem of DJ_STEM_IDS) {
            try { this.stemGains[stem]?.disconnect(); } catch { /* detached */ }
        }
        try { this.output.disconnect(); } catch { /* detached */ }
    }
}

function emptyControls(): Record<DjStemId, DeckStemControlState> {
    return Object.fromEntries(DJ_STEM_IDS.map(stem => [stem, { ...DEFAULT_STEM_CONTROL }])) as Record<DjStemId, DeckStemControlState>;
}
