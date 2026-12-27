/**
 * DJ4.46–DJ4.48 — View-independent Hybrid DJ + Code engine.
 *
 * Implements `HybridDjEnginePort` from the frozen `dj4Contracts.ts` with zero React /
 * DOM dependency. DJ Decks A and B (stereo or 4-stem) and the 5 Code orbits are
 * summed exactly ONCE into a single summing node before the shared -1.0 dBFS
 * brickwall master limiter — never twice, and never on a separate recording bus.
 *
 * Zero cold audio invariant: importing or constructing this module never creates
 * an AudioContext, Worker, or AudioWorklet. All nodes are created from the
 * injected `ctx` only after a user gesture has unlocked audio.
 */

import { MASTER_LIMITER_CEILING_LINEAR, createBrickwallShaperCurve } from '@/lib/audio/studioMeter';
import {
    DJ_STEM_IDS,
    type CrateTrackEntry,
    type DeckPlaybackMode,
    type DeckStemControlState,
    type DjDeckId,
    type DjStemId,
    type HybridDeckSnapshot,
    type HybridDjEnginePort,
    type HybridMasterSnapshot,
    type DjTransitionBarsV4,
    type DjTransitionStyleV4,
} from './dj4Contracts';
import { StemDeckPlayer, type StemDeckBuffers } from './stemDeckPlayer';
import {
    cancelHybridTransition,
    planHybridTransition,
    scheduleHybridTransition,
    type HybridTransitionClock,
    type HybridTransitionPlan,
    type HybridTransitionLanes,
} from './transition';
import { analyseDjChromaKey } from './beatAnalysis';
import type { HostedV14PerformEnvelope } from '@/lib/studio/hostedLanes';

export interface HybridDjEngineOptions {
    ctx: BaseAudioContext;
    /** Usually `ctx.destination`; the -1 dBFS brickwall is inserted immediately before it. */
    destination: AudioNode;
    /** Live take clock (e.g. `readLiveTakeClock`), used to align transitions to bar boundaries. */
    clock?: () => HybridTransitionClock | null;
    tracks?: ReadonlyMap<string, CrateTrackEntry> | ((trackId: string) => CrateTrackEntry | null | undefined);
    /** Decode stereo + 4 stem buffers for a crate track. */
    loadBuffers?: (track: CrateTrackEntry) => Promise<StemDeckBuffers>;
    /** The 5 Code orbits' shared summing output; connected once to the hybrid sum. */
    codeBus?: AudioNode | null;
    /** Handles v14 codeEdits / mixerOps / cue_control payloads. */
    onCodeOps?: (envelope: HostedV14PerformEnvelope, context: { requestId: string; targetBar?: number }) => boolean | Promise<boolean>;
    /** Brickwall ceiling; defaults to the studio's -1.0 dBFS ceiling. */
    ceiling?: number;
    meter?: string;
    now?: () => number;
}

export interface HybridMasterGraph {
    masterSum: GainNode;
    limiter: DynamicsCompressorNode;
    brickwall: WaveShaperNode;
    destination: AudioNode;
    codeBus: AudioNode | null;
    /** Number of times the Code bus is connected to masterSum (always 0 or 1). */
    codeBusConnections: number;
    /** Number of deck faders connected to masterSum (always 2). */
    deckConnections: number;
}

export interface HybridV14ApplyResult {
    ok: boolean;
    applied: string[];
    reason?: string;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const EMPTY_EQ = { low: 0.5, mid: 0.5, high: 0.5 };

interface DeckRig {
    player: StemDeckPlayer;
    low: BiquadFilterNode;
    mid: BiquadFilterNode;
    high: BiquadFilterNode;
    filter: BiquadFilterNode;
    fader: GainNode;
    crossfade: GainNode;
    track: CrateTrackEntry | null;
    title: string | null;
    bpm: number | null;
    musicalKey: string | null;
    camelotKey: string | null;
    keyLock: boolean;
    eq: { low: number; mid: number; high: number };
    filterKnob: number;
    faderLevel: number;
    cueSec: number | null;
    loopActive: boolean;
    playing: boolean;
    mode: DeckPlaybackMode;
}

export class HybridDjEngine implements HybridDjEnginePort {
    private readonly ctx: BaseAudioContext;
    private readonly destination: AudioNode;
    private readonly clock?: () => HybridTransitionClock | null;
    private readonly tracks?: HybridDjEngineOptions['tracks'];
    private readonly loadBuffers?: HybridDjEngineOptions['loadBuffers'];
    private readonly onCodeOps?: HybridDjEngineOptions['onCodeOps'];
    private readonly meter: string;
    private readonly now: () => number;

    readonly masterSum: GainNode;
    readonly limiter: DynamicsCompressorNode;
    readonly brickwall: WaveShaperNode;
    private codeBus: AudioNode | null = null;
    private codeBusConnections = 0;
    private readonly decks: Record<DjDeckId, DeckRig>;
    private readonly listeners = new Set<(snapshot: HybridMasterSnapshot) => void>();
    private crossfader = 0;
    private activeTransition: HybridTransitionPlan | null = null;
    private transitioning = false;
    private cueIsolated = false;
    private recordingActive = false;
    private recordingStartedAt: number | null = null;
    private codeStemsActive: string[] = [];
    private disposed = false;

    constructor(options: HybridDjEngineOptions) {
        this.ctx = options.ctx;
        this.destination = options.destination;
        this.clock = options.clock;
        this.tracks = options.tracks;
        this.loadBuffers = options.loadBuffers;
        this.onCodeOps = options.onCodeOps;
        this.meter = options.meter ?? '4/4';
        this.now = options.now ?? Date.now;

        this.masterSum = this.ctx.createGain();
        this.limiter = this.ctx.createDynamicsCompressor();
        this.limiter.threshold.value = -2.2;
        this.limiter.knee.value = 1.5;
        this.limiter.ratio.value = 20;
        this.limiter.attack.value = 0.001;
        this.limiter.release.value = 0.06;
        this.brickwall = this.ctx.createWaveShaper();
        this.brickwall.curve = createBrickwallShaperCurve(options.ceiling ?? MASTER_LIMITER_CEILING_LINEAR);
        this.brickwall.oversample = 'none';
        this.masterSum.connect(this.limiter);
        this.limiter.connect(this.brickwall);
        this.brickwall.connect(this.destination);

        this.decks = { A: this.createDeckRig(), B: this.createDeckRig() };
        if (options.codeBus) this.connectCodeBus(options.codeBus);
        this.applyCrossfaderGains();
    }

    private createDeckRig(): DeckRig {
        const low = this.ctx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 220;
        const mid = this.ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 1000;
        mid.Q.value = 0.8;
        const high = this.ctx.createBiquadFilter();
        high.type = 'highshelf';
        high.frequency.value = 4000;
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 20_000;
        const fader = this.ctx.createGain();
        fader.gain.value = 1;
        const crossfade = this.ctx.createGain();
        crossfade.gain.value = 1;

        const player = new StemDeckPlayer({ ctx: this.ctx, destination: low });
        low.connect(mid);
        mid.connect(high);
        high.connect(filter);
        filter.connect(fader);
        fader.connect(crossfade);
        crossfade.connect(this.masterSum);

        return {
            player, low, mid, high, filter, fader, crossfade,
            track: null, title: null, bpm: null, musicalKey: null, camelotKey: null,
            keyLock: false, eq: { ...EMPTY_EQ }, filterKnob: 0.5, faderLevel: 1,
            cueSec: null, loopActive: false, playing: false, mode: 'stereo',
        };
    }

    /** Connect the 5 Code orbits' sum once; re-connecting replaces the previous edge. */
    connectCodeBus(node: AudioNode | null) {
        if (this.disposed) return;
        if (this.codeBus && this.codeBusConnections > 0) {
            try { this.codeBus.disconnect(this.masterSum); } catch { /* already detached */ }
            this.codeBusConnections = 0;
        }
        this.codeBus = node;
        if (node) {
            node.connect(this.masterSum);
            this.codeBusConnections = 1;
        }
        this.emit();
    }

    setCodeTracksActive(tracks: readonly string[]) {
        this.codeStemsActive = [...tracks];
        this.emit();
    }

    setRecordingActive(active: boolean, atMs = this.now()) {
        this.recordingActive = Boolean(active);
        this.recordingStartedAt = this.recordingActive ? atMs : null;
        this.emit();
    }

    setCueIsolated(isolated: boolean) {
        this.cueIsolated = Boolean(isolated);
        this.emit();
    }

    getMasterGraph(): HybridMasterGraph {
        return {
            masterSum: this.masterSum,
            limiter: this.limiter,
            brickwall: this.brickwall,
            destination: this.destination,
            codeBus: this.codeBus,
            codeBusConnections: this.codeBusConnections,
            deckConnections: 2,
        };
    }

    getClock() {
        return this.clock?.() ?? null;
    }

    private lookupTrack(trackId: string): CrateTrackEntry | null {
        if (!this.tracks) return null;
        if (typeof this.tracks === 'function') return this.tracks(trackId) ?? null;
        return this.tracks.get(trackId) ?? null;
    }

    private emit() {
        if (this.disposed) return;
        const snapshot = this.getSnapshot();
        for (const listener of [...this.listeners]) listener(snapshot);
    }

    getSnapshot(): HybridMasterSnapshot {
        return {
            crossfader: this.crossfader,
            deckA: this.deckSnapshot('A'),
            deckB: this.deckSnapshot('B'),
            codeStemsActive: [...this.codeStemsActive] as HybridMasterSnapshot['codeStemsActive'],
            transitionState: this.activeTransition ? (this.transitioning ? 'running' : 'scheduled') : 'idle',
            transitionStyle: this.activeTransition?.intent.style ?? null,
            cueIsolated: this.cueIsolated,
            recordingActive: this.recordingActive,
            recordingElapsedSec: this.recordingActive && this.recordingStartedAt !== null
                ? Math.max(0, (this.now() - this.recordingStartedAt) / 1000)
                : 0,
        };
    }

    private deckSnapshot(deck: DjDeckId): HybridDeckSnapshot {
        const rig = this.decks[deck];
        const effectiveBpm = rig.bpm !== null ? rig.bpm * rig.player.getEffectivePlaybackRate() : null;
        const audibleWeight = deck === 'A'
            ? Math.cos((this.crossfader + 1) * Math.PI / 4)
            : Math.sin((this.crossfader + 1) * Math.PI / 4);
        return {
            deck,
            trackId: rig.track?.trackId ?? null,
            title: rig.title,
            playing: rig.playing,
            mode: rig.mode,
            bpm: rig.bpm,
            effectiveBpm,
            musicalKey: rig.musicalKey,
            camelotKey: rig.camelotKey,
            keyLock: rig.keyLock,
            positionSec: rig.player.getPositionSec(),
            durationSec: rig.player.getDurationSec(),
            cueSec: rig.cueSec,
            loopActive: rig.loopActive,
            eq: { ...rig.eq },
            filter: rig.filterKnob,
            fader: rig.faderLevel,
            stems: Object.fromEntries(DJ_STEM_IDS.map(stem => [stem, rig.player.getStemState(stem)])) as Record<DjStemId, DeckStemControlState>,
            onAir: rig.playing && audibleWeight > 0.01 && rig.faderLevel > 0.01 && !this.cueIsolated,
        };
    }

    subscribe(listener: (snapshot: HybridMasterSnapshot) => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    async loadTrack(deck: DjDeckId, trackId: string): Promise<{ ok: boolean; reason?: string }> {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        const rig = this.decks[deck];
        if (rig.player.isPlaying() && this.deckSnapshot(deck).onAir) {
            return { ok: false, reason: 'deck_on_air' };
        }
        const track = this.lookupTrack(trackId);
        if (!track) return { ok: false, reason: 'track_not_found' };
        if (!this.loadBuffers) return { ok: false, reason: 'no_buffer_loader' };
        let buffers: StemDeckBuffers;
        try {
            buffers = await this.loadBuffers(track);
        } catch {
            return { ok: false, reason: 'decode_failed' };
        }
        if (!buffers.stereo && !DJ_STEM_IDS.some(stem => buffers.stems[stem])) {
            return { ok: false, reason: 'empty_audio' };
        }
        const position = rig.player.getPositionSec();
        const wasPlaying = rig.player.isPlaying();
        rig.player.load(buffers, { resetControls: true });
        if (wasPlaying && position > 0) {
            rig.player.seek(Math.min(position, rig.player.getDurationSec()));
            rig.player.play();
        }
        rig.track = track;
        rig.title = track.title;
        rig.bpm = track.bpm;
        rig.musicalKey = track.musicalKey;
        rig.camelotKey = track.camelotKey;
        rig.cueSec = track.cuePointsSec?.[0] ?? null;
        rig.playing = rig.player.isPlaying();
        rig.mode = rig.player.getMode();
        rig.loopActive = false;
        // DJ4.44: derive the key from decoded PCM when the crate has no key annotation.
        if ((!rig.musicalKey || !rig.camelotKey) && buffers.stereo) {
            const key = analyseDjChromaKey([buffers.stereo.getChannelData(0), buffers.stereo.getChannelData(1)], buffers.stereo.sampleRate);
            if (key.musicalKey) {
                rig.musicalKey = rig.musicalKey ?? key.musicalKey;
                rig.camelotKey = rig.camelotKey ?? key.camelotKey;
            }
        }
        this.emit();
        return { ok: true };
    }

    setDeckMode(deck: DjDeckId, mode: DeckPlaybackMode): { ok: boolean; reason?: string } {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        const rig = this.decks[deck];
        const result = rig.player.setMode(mode);
        if (result.ok) {
            rig.mode = mode;
            this.emit();
        }
        return result;
    }

    setStemState(deck: DjDeckId, stem: DjStemId, patch: Partial<DeckStemControlState>): { ok: boolean; reason?: string } {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        const result = this.decks[deck].player.setStemState(stem, patch);
        if (result.ok) this.emit();
        return result;
    }

    restoreAllStems(deck: DjDeckId): { ok: boolean; reason?: string } {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        const result = this.decks[deck].player.restoreAllStems();
        if (result.ok) this.emit();
        return result;
    }

    setKeyLock(deck: DjDeckId, enabled: boolean): { ok: boolean; reason?: string } {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        this.decks[deck].player.setKeyLock(enabled);
        this.decks[deck].keyLock = Boolean(enabled);
        this.emit();
        return { ok: true };
    }

    setDeckPlay(deck: DjDeckId, playing: boolean, atAudioTime?: number): boolean {
        if (deck !== 'A' && deck !== 'B') return false;
        const rig = this.decks[deck];
        if (playing) {
            if (!rig.player.play(atAudioTime)) return false;
        } else {
            rig.player.pause();
        }
        rig.playing = rig.player.isPlaying();
        this.emit();
        return rig.playing === playing;
    }

    setCrossfader(value: number) {
        const next = clamp(Number.isFinite(value) ? value : 0, -1, 1);
        if (this.activeTransition) this.cancelTransition('manual_crossfader');
        this.crossfader = next;
        this.applyCrossfaderGains();
        this.emit();
    }

    private applyCrossfaderGains() {
        const now = this.ctx.currentTime;
        const a = Math.cos((this.crossfader + 1) * Math.PI / 4);
        const b = Math.sin((this.crossfader + 1) * Math.PI / 4);
        for (const [rig, value] of [[this.decks.A, a], [this.decks.B, b]] as const) {
            rig.crossfade.gain.cancelScheduledValues(now);
            rig.crossfade.gain.setValueAtTime(value, now);
        }
    }

    setDeckEq(deck: DjDeckId, band: 'low' | 'mid' | 'high', value: number): { ok: boolean } {
        if (deck !== 'A' && deck !== 'B') return { ok: false };
        const rig = this.decks[deck];
        const knob = clamp(value, 0, 1);
        rig.eq = { ...rig.eq, [band]: knob };
        const db = knob <= 0.02 ? -42 : clamp((knob - 0.5) * 24, -26, 12);
        const param = rig[band].gain;
        param.cancelScheduledValues(this.ctx.currentTime);
        param.setValueAtTime(db, this.ctx.currentTime);
        this.emit();
        return { ok: true };
    }

    setDeckFilter(deck: DjDeckId, value: number): { ok: boolean } {
        if (deck !== 'A' && deck !== 'B') return { ok: false };
        const rig = this.decks[deck];
        const knob = clamp(value, 0, 1);
        rig.filterKnob = knob;
        rig.filter.frequency.cancelScheduledValues(this.ctx.currentTime);
        rig.filter.frequency.setValueAtTime(knobToFilterHz(knob), this.ctx.currentTime);
        this.emit();
        return { ok: true };
    }

    setDeckFader(deck: DjDeckId, value: number): { ok: boolean } {
        if (deck !== 'A' && deck !== 'B') return { ok: false };
        const rig = this.decks[deck];
        rig.faderLevel = clamp(value, 0, 1);
        rig.fader.gain.cancelScheduledValues(this.ctx.currentTime);
        rig.fader.gain.setValueAtTime(rig.faderLevel, this.ctx.currentTime);
        this.emit();
        return { ok: true };
    }

    cueDeck(deck: DjDeckId, sec?: number): { ok: boolean } {
        if (deck !== 'A' && deck !== 'B') return { ok: false };
        const rig = this.decks[deck];
        const target = sec ?? rig.cueSec ?? 0;
        rig.player.seek(target);
        rig.cueSec = target;
        this.emit();
        return { ok: true };
    }

    setLoop(deck: DjDeckId, loop: { enabled: boolean; startSec: number; endSec: number }): { ok: boolean } {
        if (deck !== 'A' && deck !== 'B') return { ok: false };
        const rig = this.decks[deck];
        rig.player.setLoop(loop);
        rig.loopActive = loop.enabled;
        this.emit();
        return { ok: true };
    }

    scheduleHybridTransition(input: {
        from: DjDeckId;
        bars: DjTransitionBarsV4;
        style: DjTransitionStyleV4;
        targetBar?: number;
        meter?: string;
    }): { ok: boolean; targetAudioTime?: number; reason?: string } {
        const meter = input.meter ?? this.meter ?? this.clock?.()?.meter ?? '4/4';
        if (meter !== '4/4') {
            return { ok: false, reason: 'meter_unsupported' };
        }
        const clock = this.clock?.() ?? null;
        if (!clock) return { ok: false, reason: 'grid_unknown' };
        const result = planHybridTransition(
            { from: input.from, bars: input.bars, style: input.style, targetBar: input.targetBar, meter },
            clock,
        );
        if (!result.ok) return { ok: false, reason: result.code };
        const plan = result.plan;
        const to: DjDeckId = input.from === 'A' ? 'B' : 'A';
        if (this.decks[input.from].player.getDurationSec() <= 0 || this.decks[to].player.getDurationSec() <= 0) {
            return { ok: false, reason: 'not_enough_audio' };
        }
        const lanes: HybridTransitionLanes = {
            gainA: this.decks.A.crossfade.gain,
            gainB: this.decks.B.crossfade.gain,
            lowA: this.decks.A.low.gain,
            lowB: this.decks.B.low.gain,
            filterA: this.decks.A.filter.frequency,
            filterB: this.decks.B.filter.frequency,
            echoA: this.decks.A.high.gain,
            rollA: this.decks.A.fader.gain,
            spinbackA: this.decks.A.mid.gain,
        };
        try {
            scheduleHybridTransition(plan, lanes);
        } catch {
            return { ok: false, reason: 'schedule_failed' };
        }
        this.activeTransition = plan;
        this.transitioning = false;
        this.emit();
        return { ok: true, targetAudioTime: plan.when };
    }

    getTransitionPlan() {
        return this.activeTransition;
    }

    cancelTransition(reason?: string) {
        if (!this.activeTransition) return;
        const plan = this.activeTransition;
        const lanes: HybridTransitionLanes = {
            gainA: this.decks.A.crossfade.gain,
            gainB: this.decks.B.crossfade.gain,
            lowA: this.decks.A.low.gain,
            lowB: this.decks.B.low.gain,
            filterA: this.decks.A.filter.frequency,
            filterB: this.decks.B.filter.frequency,
            echoA: this.decks.A.high.gain,
            rollA: this.decks.A.fader.gain,
            spinbackA: this.decks.A.mid.gain,
        };
        try {
            cancelHybridTransition(plan, lanes, this.ctx.currentTime);
        } catch { /* context closed */ }
        this.activeTransition = null;
        this.transitioning = false;
        // Restore canonical EQ / filter / fader values after cancelling style automation.
        for (const deck of ['A', 'B'] as const) this.setDeckEq(deck, 'low', this.decks[deck].eq.low);
        for (const deck of ['A', 'B'] as const) this.setDeckFilter(deck, this.decks[deck].filterKnob);
        for (const deck of ['A', 'B'] as const) this.setDeckFader(deck, this.decks[deck].faderLevel);
        void reason;
        this.emit();
    }

    stopAllDecks() {
        this.cancelTransition('stop_all');
        for (const deck of ['A', 'B'] as const) {
            this.decks[deck].player.stop();
            this.decks[deck].playing = false;
        }
        this.emit();
    }

    /** Off-air deck hot-swap: refuse while the deck is audible in the audience mix. */
    canHotSwapDeck(deck: DjDeckId): { ok: boolean; reason?: string } {
        if (deck !== 'A' && deck !== 'B') return { ok: false, reason: 'unknown_deck' };
        if (this.deckSnapshot(deck).onAir) return { ok: false, reason: 'deck_on_air' };
        if (this.activeTransition) return { ok: false, reason: 'transition_running' };
        return { ok: true };
    }

    /** Sample-accurate buffer replacement on an off-air deck; preserves stem control state. */
    hotSwapDeck(deck: DjDeckId, buffers: StemDeckBuffers): { ok: boolean; reason?: string } {
        const check = this.canHotSwapDeck(deck);
        if (!check.ok) return check;
        const rig = this.decks[deck];
        const position = rig.player.getPositionSec();
        const wasPlaying = rig.player.isPlaying();
        rig.player.load(buffers, { resetControls: false });
        if (wasPlaying && position > 0) {
            rig.player.seek(Math.min(position, rig.player.getDurationSec()));
            rig.player.play();
        }
        rig.playing = rig.player.isPlaying();
        this.emit();
        return { ok: true };
    }

    /** Consume a DS-W2 v1.4 `perform.v14` atomic bundle or cue-control envelope. */
    async applyV14Envelope(envelope: HostedV14PerformEnvelope, context: { requestId: string; targetBar?: number }): Promise<HybridV14ApplyResult> {
        const applied: string[] = [];
        if (envelope.kind === 'bundle') {
            for (const op of envelope.deckOps ?? []) {
                const deck = op.deck as DjDeckId;
                let ok = false;
                switch (op.action) {
                    case 'load': ok = typeof op.value === 'string' && (await this.loadTrack(deck, op.value)).ok; break;
                    case 'play': ok = this.setDeckPlay(deck, true); break;
                    case 'pause': ok = this.setDeckPlay(deck, false); break;
                    case 'cue': ok = this.cueDeck(deck, typeof op.value === 'number' ? op.value : undefined).ok; break;
                    case 'loop': ok = this.setLoop(deck, { enabled: true, startSec: Number(op.value ?? 0), endSec: Number(op.value ?? 0) + 4 }).ok; break;
                    case 'eq': ok = op.band && typeof op.value === 'number' ? this.setDeckEq(deck, op.band, op.value).ok : false; break;
                    case 'filter': ok = typeof op.value === 'number' ? this.setDeckFilter(deck, op.value).ok : false; break;
                    case 'fader': ok = typeof op.value === 'number' ? this.setDeckFader(deck, op.value).ok : false; break;
                    case 'key_lock': ok = this.setKeyLock(deck, Boolean(op.value)).ok; break;
                    case 'mode': ok = op.value === 'stereo' || op.value === 'stems' ? this.setDeckMode(deck, op.value).ok : false; break;
                }
                if (!ok) return { ok: false, applied, reason: `deckOp ${op.action} on ${deck} failed` };
                applied.push(`deck:${deck}:${op.action}`);
            }
            for (const op of envelope.stemOps ?? []) {
                const stems = op.stem === 'all' ? DJ_STEM_IDS : [op.stem];
                for (const stem of stems) {
                    const patch: Partial<DeckStemControlState> = {};
                    if (op.action === 'restore') {
                        if (!this.restoreAllStems(op.deck).ok) return { ok: false, applied, reason: 'restore failed' };
                    } else if (op.action === 'mute' || op.action === 'solo') {
                        const key = op.action === 'mute' ? 'muted' : 'solo';
                        patch[key] = op.value === undefined ? true : Boolean(op.value);
                    }
                    else if (op.action === 'gain' && typeof op.value === 'number') patch.gain = op.value;
                    else return { ok: false, applied, reason: `invalid stemOp ${op.action}` };
                    if (op.action !== 'restore' && !this.setStemState(op.deck, stem, patch).ok) {
                        return { ok: false, applied, reason: `stemOp ${op.action} on ${op.deck}/${stem} failed` };
                    }
                }
                applied.push(`stem:${op.deck}:${op.stem}:${op.action}`);
            }
            if (envelope.transition) {
                const res = this.scheduleHybridTransition({
                    from: envelope.transition.from as DjDeckId,
                    bars: envelope.transition.bars as DjTransitionBarsV4,
                    style: envelope.transition.style as DjTransitionStyleV4,
                    targetBar: context.targetBar,
                });
                if (!res.ok) return { ok: false, applied, reason: res.reason };
                applied.push(`transition:${envelope.transition.style}`);
            }
            if (envelope.codeEdits || envelope.mixerOps) {
                if (!this.onCodeOps?.(envelope, context)) return { ok: false, applied, reason: 'no_code_consumer' };
                applied.push('code:ops');
            }
            return { ok: true, applied };
        }
        if (envelope.action === 'cancel') {
            this.cancelTransition('v14_cue_cancel');
            applied.push('cue:cancel');
        }
        if (envelope.source || envelope.edits || envelope.operations || envelope.ramps || envelope.macro || envelope.action === 'replace') {
            if (!this.onCodeOps?.(envelope, context)) return { ok: false, applied, reason: 'no_code_consumer' };
            applied.push('cue:replace');
        }
        return { ok: true, applied };
    }

    dispose() {
        this.disposed = true;
        this.listeners.clear();
        this.cancelTransition('dispose');
        for (const deck of ['A', 'B'] as const) this.decks[deck].player.dispose();
        if (this.codeBus && this.codeBusConnections > 0) {
            try { this.codeBus.disconnect(this.masterSum); } catch { /* detached */ }
        }
        for (const node of [this.masterSum, this.limiter, this.brickwall]) {
            try { node.disconnect(); } catch { /* detached */ }
        }
    }
}

export function createHybridDjEngine(options: HybridDjEngineOptions): HybridDjEngine {
    return new HybridDjEngine(options);
}

function knobToFilterHz(knob: number): number {
    return knob < 0.48 ? 220 * 2 ** (knob / 0.48 * 6) : knob > 0.52 ? 650 * 2 ** ((knob - 0.52) / 0.48 * 4.5) : 20_000;
}
