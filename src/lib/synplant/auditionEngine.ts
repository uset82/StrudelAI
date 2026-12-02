import { InstrumentType } from '@/types/sonic';
import { TrackGenome, genomeCutoffHz, resolveTimbreGenes } from './genome';
import {
    ComparisonPhrase,
    ComparisonPhraseEvent,
    DrumKitVoice,
    GrowSlotId,
    computeMatchedAuditionGain,
    computePhraseEventFingerprint,
    gardenTimbreForGenome,
} from './growVariations';
import { getCachedGardenSample, loadGardenSample, resolveGardenSample } from './gardenSamples';
import { GardenPatchBus, scheduleGardenPhraseVoice } from './gardenPreviewVoice';
import { GardenFilterWheel } from './gardenFilterWheel';
import { resolveGardenPatchControls, type GardenPatchControls } from './gardenPatchControls';
import {
    DRUM_BRANCH_ARTICULATIONS,
    DrumVoiceSlot,
    getDrumGroove,
    getDrumKit,
    isDrumKitId,
} from '@/lib/audio/githubDrumCatalog';

const NOTE_SEMITONES: Record<string, number> = {
    C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5,
    'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11,
};

const BRANCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const VOWEL_FORMANTS: Record<string, [number, number]> = {
    a: [730, 1090],
    e: [530, 1840],
    i: [270, 2290],
    o: [570, 840],
    u: [300, 870],
};

export const GENOPATCH_TEST_NOTES = ['C2', 'D2', 'E2', 'G2', 'A2', 'C3', 'C4'] as const;

export function branchNoteName(branch: number, trackId: InstrumentType): string {
    const idx = ((Math.round(branch) % 12) + 12) % 12;
    const octave = trackId === 'bass' ? 2 : trackId === 'drums' ? 2 : trackId === 'fx' ? 4 : 4;
    return `${BRANCH_NAMES[idx]}${octave}`;
}

export function defaultTestNoteForTrack(trackId: InstrumentType): string {
    if (trackId === 'bass' || trackId === 'drums') return 'C2';
    return 'C4';
}

export function noteNameToHz(noteName: string): number {
    const match = /^([A-Ga-g][#bB]?)(-?\d)$/.exec(noteName.trim());
    if (!match) return 261.63;
    const key = match[1].toUpperCase();
    const octave = Number(match[2]);
    const semitone = NOTE_SEMITONES[key];
    if (semitone === undefined || !Number.isFinite(octave)) return 261.63;
    const midi = (octave + 1) * 12 + semitone;
    return 440 * Math.pow(2, (midi - 69) / 12);
}

export function synthToOscType(synth: string): OscillatorType {
    if (synth === 'sine' || synth === 'triangle' || synth === 'square' || synth === 'sawtooth') {
        return synth;
    }
    return 'sawtooth';
}

function clamp(v: number, min: number, max: number) {
    return Math.max(min, Math.min(max, v));
}

export interface GardenAuditionStatus {
    audioState: 'idle' | 'running' | 'blocked';
    listening: boolean;
    phrasePlaying: boolean;
    soundingSlot: GrowSlotId | null;
    phraseBeat: number;
    phraseFingerprint: string | null;
    sourceLabel: string | null;
    unlockError: string | null;
    activeBranch: number | null;
    activeRadius: number | null;
    activeNote: string | null;
}

interface ActivePhraseVoice {
    stopImmediate: (now: number) => void;
    morphToGenome?: (genome: TrackGenome, now: number) => void;
}

export interface AuditionResult {
    ok: boolean;
    error?: string;
}

interface ActiveHoldGraph {
    releaseWheel: () => void;
    unbindPitch: () => void;
    carrier: OscillatorNode;
    subOsc: OscillatorNode;
    fmOsc: OscillatorNode;
    fmGain: GainNode;
    noiseSource: AudioBufferSourceNode;
    noiseGain: GainNode;
    subGain: GainNode;
    filter: BiquadFilterNode;
    formant: BiquadFilterNode;
    dryGain: GainNode;
    delayNode: DelayNode;
    delayFeedback: GainNode;
    wetGain: GainNode;
    voiceEnv: GainNode;
    baseHz: number;
}

/**
 * Isolated, lazy Web Audio audition synthesizer for Synplant Garden.
 * - Creates zero AudioContexts until an explicit user gesture calls unlock/startHold/audition*.
 * - Never touches the main Studio transport, Strudel scheduler, or session tracks.
 * - Supports click-free real-time morphing during branch drags and immediate silence on release/cancel/exit.
 */
export class GardenAuditionEngine {
    private readonly filterWheel = new GardenFilterWheel();
    private patchBus: GardenPatchBus | null = null;
    private patchSeed = '';
    private usesSlotControls = false;
    private controlBranch = 0;
    private controlGrowth = 0;
    private patchRelease: number | undefined;
    private releasingHolds = new Set<() => void>();
    private ctx: AudioContext | null = null;
    private unlockAttempt = 0;
    private masterGain: GainNode | null = null;
    private compressor: DynamicsCompressorNode | null = null;
    private noiseBuffer: AudioBuffer | null = null;

    private holdGraph: ActiveHoldGraph | null = null;
    private holdIntent = false;
    private sessionToken = 0;
    private pendingHold: { genome: TrackGenome; branch: number; radius: number; noteName: string; slot?: GrowSlotId } | null = null;

    private oneShotCleanup: (() => void) | null = null;
    private oneShotTimer: ReturnType<typeof setTimeout> | null = null;
    private sectorHitCleanups = new Set<() => void>();
    private openHatCleanups = new Set<() => void>();
    private prewarmedKits = new Set<string>();

    private phraseRunning = false;
    private phrase: ComparisonPhrase | null = null;
    private phraseSlot: GrowSlotId = 'original';
    private phraseGenome: TrackGenome | null = null;
    private phraseOriginTime = 0;
    private phraseScheduledTo = 0;
    private phraseTimer: ReturnType<typeof setInterval> | null = null;
    private phraseVoices = new Set<ActivePhraseVoice>();
    private phraseSampleLoads: AbortController | null = null;
    private phraseSamples = new Map<ComparisonPhraseEvent, NonNullable<Awaited<ReturnType<typeof loadGardenSample>>>>();

    private status: GardenAuditionStatus = {
        audioState: 'idle',
        listening: false,
        phrasePlaying: false,
        soundingSlot: null,
        phraseBeat: 0,
        phraseFingerprint: null,
        sourceLabel: null,
        unlockError: null,
        activeBranch: null,
        activeRadius: null,
        activeNote: null,
    };

    private listeners = new Set<(status: GardenAuditionStatus) => void>();

    getStatus(): GardenAuditionStatus {
        return { ...this.status };
    }

    setFilterWheel(position: number) {
        this.filterWheel.set(position);
    }

    setPatchControls(controls: GardenPatchControls, branch = 0, growth = 0) {
        this.controlBranch = branch;
        this.controlGrowth = growth;
        if (this.usesSlotControls) this.applyPatch(controls, branch, growth);
    }

    private applyPatch(controls: GardenPatchControls | undefined, branch: number, growth: number, immediate = false) {
        const resolved = resolveGardenPatchControls(controls, this.patchSeed, branch, growth);
        this.patchRelease = resolved.release;
        this.patchBus?.set(resolved, immediate);
    }

    private selectPatch(genome: TrackGenome, slot: GrowSlotId | undefined, branch?: number, growth?: number, immediate = false) {
        this.usesSlotControls = slot !== undefined;
        this.patchSeed = genome.seedKey ?? genome.id;
        this.applyPatch(genome.controls, branch ?? (this.usesSlotControls ? this.controlBranch : 0),
            growth ?? (this.usesSlotControls ? this.controlGrowth : 0), immediate);
    }

    subscribe(listener: (status: GardenAuditionStatus) => void): () => void {
        this.listeners.add(listener);
        listener(this.getStatus());
        return () => { this.listeners.delete(listener); };
    }

    private emit(patch: Partial<GardenAuditionStatus>) {
        this.status = { ...this.status, ...patch };
        const snapshot = this.getStatus();
        for (const listener of this.listeners) listener(snapshot);
    }

    private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer {
        if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
            return this.noiseBuffer;
        }
        const length = Math.max(2048, Math.floor(ctx.sampleRate * 1.5));
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        // Deterministic pink-ish noise buffer (Voss-style low-pass filter on LCG)
        let state = 0x12345678;
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        for (let i = 0; i < length; i++) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            const white = (state / 0xffffffff) * 2 - 1;
            b0 = 0.997 * b0 + white * 0.0299;
            b1 = 0.985 * b1 + white * 0.0329;
            b2 = 0.950 * b2 + white * 0.0482;
            data[i] = clamp((b0 + b1 + b2 + white * 0.04) * 1.4, -1, 1);
        }
        this.noiseBuffer = buffer;
        return buffer;
    }

    private ensureContextSync(): { ctx: AudioContext | null; error?: string } {
        if (typeof window === 'undefined') {
            return { ctx: null, error: 'Audio preview is only available in a browser.' };
        }
        if (this.ctx && this.ctx.state !== 'closed') {
            return { ctx: this.ctx };
        }
        try {
            const Ctor =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!Ctor) {
                return { ctx: null, error: 'Web Audio API is unavailable in this browser. Try another browser or output device.' };
            }
            const ctx = new Ctor();
            const masterGain = ctx.createGain();
            masterGain.gain.value = 1.25;
            const compressor = ctx.createDynamicsCompressor();
            compressor.threshold.value = -3;
            compressor.knee.value = 6;
            compressor.ratio.value = 8;
            compressor.attack.value = 0.002;
            compressor.release.value = 0.06;
            masterGain.connect(compressor);
            compressor.connect(ctx.destination);
            this.ctx = ctx;
            this.masterGain = masterGain;
            this.patchBus = new GardenPatchBus(ctx, masterGain);
            this.compressor = compressor;
            return { ctx };
        } catch (err) {
            const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
            return {
                ctx: null,
                error: `Audio output could not initialize${detail}. Check your output device and select Retry audio.`,
            };
        }
    }

    async unlock(): Promise<AuditionResult> {
        const attempt = ++this.unlockAttempt;
        const { ctx, error } = this.ensureContextSync();
        if (!ctx) {
            this.emit({ audioState: 'blocked', listening: false, unlockError: error ?? 'Audio preview unavailable.' });
            return { ok: false, error };
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (ctx.state !== 'running') {
                // Some mobile browsers leave resume() pending until a completed tap.
                await Promise.race([
                    ctx.resume(),
                    new Promise<void>(resolve => { timer = setTimeout(resolve, 1800); }),
                ]);
            }
            if (attempt !== this.unlockAttempt || this.ctx !== ctx) return { ok: false };
            if (ctx.state !== 'running') {
                const msg = 'Audio output stayed suspended. Check browser sound permissions and select Retry audio.';
                this.emit({ audioState: 'blocked', listening: false, unlockError: msg });
                return { ok: false, error: msg };
            }
            this.emit({ audioState: 'running', unlockError: null });
            return { ok: true };
        } catch (err) {
            if (attempt !== this.unlockAttempt || this.ctx !== ctx) return { ok: false };
            const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
            const msg = `Audio output could not unlock${detail}. Check your device and select Retry audio.`;
            this.emit({ audioState: 'blocked', listening: false, unlockError: msg });
            return { ok: false, error: msg };
        } finally {
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    async retryUnlock(): Promise<AuditionResult> {
        this.stopAll(true);
        this.filterWheel.clearVoices();
        this.patchBus?.dispose();
        this.patchBus = null;
        this.prewarmedKits.clear();
        // Create/resume the replacement inside the click, while user activation is available.
        if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => {});
        this.ctx = null;
        this.masterGain = null;
        this.compressor = null;
        this.noiseBuffer = null;
        return this.unlock();
    }

    /**
     * Silently unlocks Web Audio on pointer hover only when the browser has already seen a user gesture
     * (`userActivation.hasBeenActive`). Never creates an AudioContext on cold load and never raises
     * a blocking error alert if autoplay stays suspended.
     */
    async unlockQuiet(): Promise<boolean> {
        if (this.ctx && this.ctx.state === 'running' && this.patchBus) return true;
        if (typeof window === 'undefined') return false;
        const activated = typeof navigator !== 'undefined' && Boolean(navigator.userActivation?.hasBeenActive);
        if (!activated && !this.ctx) return false;
        const { ctx } = this.ensureContextSync();
        if (!ctx || !this.patchBus) return false;
        if (ctx.state === 'running') {
            this.emit({ audioState: 'running', unlockError: null });
            return true;
        }
        try {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                ctx.resume(),
                new Promise<void>(resolve => { timer = setTimeout(resolve, 600); }),
            ]);
            if (timer !== undefined) clearTimeout(timer);
            if (this.ctx === ctx && (ctx.state as AudioContextState) === 'running') {
                this.emit({ audioState: 'running', unlockError: null });
                return true;
            }
        } catch {
            // Stay silent on hover if autoplay policy still requires an explicit click.
        }
        return false;
    }

    /**
     * Lazily decode and cache all 12 ring articulations for the active drum kit once audio is running,
     * so gliding across C..B fires decoded WAV hits synchronously with ~2 ms latency.
     */
    prewarmDrumKit(genome: TrackGenome) {
        const ctx = this.ctx;
        if (!ctx || ctx.state !== 'running') return;
        if (genome.trackId !== 'drums' || !isDrumKitId(genome.drumKit)) return;
        const takeOffset = Math.max(0, Math.trunc(genome.drumTake ?? 0));
        const cacheKey = `${genome.drumKit}:${takeOffset}`;
        if (this.prewarmedKits.has(cacheKey)) return;
        this.prewarmedKits.add(cacheKey);
        const kit = getDrumKit(genome.drumKit);
        const seen = new Set<string>();
        for (const art of DRUM_BRANCH_ARTICULATIONS) {
            const token = kit.tokens[art.slot];
            const take = art.take + takeOffset;
            const key = `${token}:${take}`;
            if (seen.has(key)) continue;
            seen.add(key);
            void loadGardenSample(ctx, token, take);
        }
    }

    private applyGenomeToHold(graph: ActiveHoldGraph, genome: TrackGenome, noteName: string, immediate = false) {
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        const tau = immediate ? 0.004 : 0.008;
        const timbre = resolveTimbreGenes(genome);
        const baseHz = noteNameToHz(noteName);
        graph.baseHz = baseHz;

        const carrierType = synthToOscType(genome.synth);
        if (graph.carrier.type !== carrierType) {
            graph.carrier.type = carrierType;
        }
        const subType: OscillatorType = genome.trackId === 'bass' ? 'sine' : carrierType === 'sine' ? 'triangle' : 'sawtooth';
        if (graph.subOsc.type !== subType) {
            graph.subOsc.type = subType;
        }

        const cutoff = clamp(genomeCutoffHz(genome), 180, 12000);
        const q = clamp(timbre.resonance, 0.7, 14);
        const fmHz = clamp(baseHz * timbre.fmRatio, 20, 8000);
        // Strong, musical FM harmonic index so timbre shifts unmistakably across 0 -> 0.25 -> 0.5 -> 1
        const fmDev = baseHz * (0.04 + timbre.fmDepth * (genome.trackId === 'bass' ? 1.9 : 2.5));
        const subFreq = genome.trackId === 'bass' ? baseHz : baseHz * 2;
        const subMix = genome.trackId === 'bass' ? 0.45 : clamp(0.18 + genome.spice * 0.35, 0.12, 0.55);
        const noiseMix = genome.synth === 'pink'
            ? 0.32
            : genome.trackId === 'drums' || genome.trackId === 'fx'
                ? clamp(0.06 + genome.spice * 0.22, 0.04, 0.3)
                : clamp(genome.spice * 0.06, 0, 0.08);
        const [f1, f2] = VOWEL_FORMANTS[genome.vowel] ?? VOWEL_FORMANTS.a;
        const formantFreq = genome.trackId === 'voice' || genome.trackId === 'fx' ? f2 : f1;
        const formantGainDb = genome.trackId === 'voice' || genome.trackId === 'fx' ? 8.5 : 2.5 + genome.spice * 3.5;

        const targetLevel = computeMatchedAuditionGain(genome);
        const wetLevel = clamp((genome.delay * 0.16 + genome.room * 0.10), 0, 0.22);

        if (immediate) {
            graph.carrier.frequency.setValueAtTime(baseHz, now);
            graph.subOsc.frequency.setValueAtTime(subFreq, now);
            graph.subOsc.detune.setValueAtTime(timbre.detune, now);
            graph.fmOsc.frequency.setValueAtTime(fmHz, now);
            graph.fmGain.gain.setValueAtTime(fmDev, now);
            graph.subGain.gain.setValueAtTime(subMix, now);
            graph.noiseGain.gain.setValueAtTime(noiseMix, now);
            graph.filter.frequency.setValueAtTime(cutoff, now);
            graph.filter.Q.setValueAtTime(q, now);
            graph.formant.frequency.setValueAtTime(formantFreq, now);
            graph.formant.gain.setValueAtTime(formantGainDb, now);
            graph.wetGain.gain.setValueAtTime(wetLevel, now);
            graph.voiceEnv.gain.setValueAtTime(0.0001, now);
            graph.voiceEnv.gain.linearRampToValueAtTime(targetLevel, now + Math.min(0.012, Math.max(0.005, timbre.attack)));
        } else {
            graph.carrier.frequency.setTargetAtTime(baseHz, now, tau);
            graph.subOsc.frequency.setTargetAtTime(subFreq, now, tau);
            graph.subOsc.detune.setTargetAtTime(timbre.detune, now, tau);
            graph.fmOsc.frequency.setTargetAtTime(fmHz, now, tau);
            graph.fmGain.gain.setTargetAtTime(fmDev, now, tau);
            graph.subGain.gain.setTargetAtTime(subMix, now, tau);
            graph.noiseGain.gain.setTargetAtTime(noiseMix, now, tau);
            graph.filter.frequency.setTargetAtTime(cutoff, now, tau);
            graph.filter.Q.setTargetAtTime(q, now, tau);
            graph.formant.frequency.setTargetAtTime(formantFreq, now, tau);
            graph.formant.gain.setTargetAtTime(formantGainDb, now, tau);
            graph.wetGain.gain.setTargetAtTime(wetLevel, now, tau);
            graph.voiceEnv.gain.setTargetAtTime(targetLevel, now, tau);
        }
    }

    private mountHoldGraph(genome: TrackGenome, branch: number, radius: number, noteName: string, slot?: GrowSlotId) {
        if (!this.ctx || !this.patchBus) return;
        this.teardownHoldGraph(true);
        this.selectPatch(genome, slot, branch, radius, true);

        const ctx = this.ctx;
        const carrier = ctx.createOscillator();
        const subOsc = ctx.createOscillator();
        const fmOsc = ctx.createOscillator();
        const fmGain = ctx.createGain();
        const subGain = ctx.createGain();
        const noiseSource = ctx.createBufferSource();
        const noiseGain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        const formant = ctx.createBiquadFilter();
        const dryGain = ctx.createGain();
        const delayNode = ctx.createDelay(0.5);
        const delayFeedback = ctx.createGain();
        const wetGain = ctx.createGain();
        const voiceEnv = ctx.createGain();

        noiseSource.buffer = this.ensureNoiseBuffer(ctx);
        noiseSource.loop = true;

        filter.type = 'lowpass';
        formant.type = 'peaking';
        formant.Q.value = 3.2;

        delayNode.delayTime.value = 0.055;
        delayFeedback.gain.value = 0.16;
        dryGain.gain.value = 0.94;

        // Signal chain: (carrier + sub + noise) -> filter -> formant -> (dry + delay wet) -> voiceEnv -> masterGain
        // Note: placing voiceEnv AFTER delay ensures releasing/canceling produces clean digital silence immediately.
        fmOsc.connect(fmGain);
        fmGain.connect(carrier.frequency);

        carrier.connect(filter);
        subOsc.connect(subGain);
        subGain.connect(filter);
        noiseSource.connect(noiseGain);
        noiseGain.connect(filter);

        filter.connect(formant);
        formant.connect(dryGain);
        dryGain.connect(voiceEnv);

        formant.connect(delayNode);
        delayNode.connect(delayFeedback);
        delayFeedback.connect(delayNode);
        delayNode.connect(wetGain);
        wetGain.connect(voiceEnv);

        voiceEnv.connect(this.patchBus.input);

        const graph: ActiveHoldGraph = {
            releaseWheel: this.filterWheel.attach(filter),
            unbindPitch: this.patchBus.bind([carrier.detune, subOsc.detune, fmOsc.detune]),
            carrier,
            subOsc,
            fmOsc,
            fmGain,
            noiseSource,
            noiseGain,
            subGain,
            filter,
            formant,
            dryGain,
            delayNode,
            delayFeedback,
            wetGain,
            voiceEnv,
            baseHz: noteNameToHz(noteName),
        };

        this.applyGenomeToHold(graph, genome, noteName, true);
        const now = ctx.currentTime;
        carrier.start(now);
        subOsc.start(now);
        fmOsc.start(now);
        noiseSource.start(now);

        this.holdGraph = graph;
        this.emit({
            audioState: 'running',
            listening: true,
            soundingSlot: slot ?? this.status.soundingSlot,
            sourceLabel: `Branch ${branch + 1} (${noteName})`,
            unlockError: null,
            activeBranch: branch,
            activeRadius: radius,
            activeNote: noteName,
        });
    }

    private teardownHoldGraph(immediate = false) {
        if (immediate) for (const silence of this.releasingHolds) silence();
        const graph = this.holdGraph;
        this.holdGraph = null;
        if (!graph || !this.ctx) return;
        graph.releaseWheel();
        const ctx = this.ctx;
        const now = ctx.currentTime;
        const releaseSec = immediate ? 0.008 : this.patchRelease ?? 0.045;
        const silence = () => {
            const time = ctx.currentTime;
            graph.voiceEnv.gain.cancelScheduledValues(time);
            graph.voiceEnv.gain.setValueAtTime(0, time);
            for (const source of [graph.carrier, graph.subOsc, graph.fmOsc, graph.noiseSource]) source.stop(time + 0.014);
            this.releasingHolds.delete(silence);
        };
        if (!immediate) this.releasingHolds.add(silence);
        try {
            if (typeof graph.voiceEnv.gain.cancelAndHoldAtTime === 'function') graph.voiceEnv.gain.cancelAndHoldAtTime(now);
            else {
                const level = graph.voiceEnv.gain.value;
                graph.voiceEnv.gain.cancelScheduledValues(now);
                graph.voiceEnv.gain.setValueAtTime(level, now);
            }
            graph.voiceEnv.gain.linearRampToValueAtTime(0, now + releaseSec);
            const stopAt = now + releaseSec + 0.015;
            graph.carrier.stop(stopAt);
            graph.subOsc.stop(stopAt);
            graph.fmOsc.stop(stopAt);
            graph.noiseSource.stop(stopAt);
            setTimeout(() => {
                this.releasingHolds.delete(silence);
                graph.unbindPitch();
                try {
                    graph.carrier.disconnect();
                    graph.subOsc.disconnect();
                    graph.fmOsc.disconnect();
                    graph.fmGain.disconnect();
                    graph.noiseSource.disconnect();
                    graph.noiseGain.disconnect();
                    graph.subGain.disconnect();
                    graph.filter.disconnect();
                    graph.formant.disconnect();
                    graph.dryGain.disconnect();
                    graph.delayNode.disconnect();
                    graph.delayFeedback.disconnect();
                    graph.wetGain.disconnect();
                    graph.voiceEnv.disconnect();
                } catch {
                    // Already disconnected.
                }
                if (!this.releasingHolds.size && !this.holdGraph && !this.oneShotCleanup && !this.phraseRunning
                    && this.status.listening) this.emit({ listening: false, soundingSlot: null, sourceLabel: null,
                        activeBranch: null, activeRadius: null, activeNote: null });
            }, Math.ceil((releaseSec + 0.04) * 1000));
        } catch {
            // Node already stopped.
        }
    }

    private stopSectorHits() {
        for (const cleanup of Array.from(this.sectorHitCleanups)) cleanup();
        this.sectorHitCleanups.clear();
        this.openHatCleanups.clear();
    }

    private stopOneShot() {
        if (this.oneShotTimer !== null) {
            clearTimeout(this.oneShotTimer);
            this.oneShotTimer = null;
        }
        const cleanup = this.oneShotCleanup;
        this.oneShotCleanup = null;
        if (cleanup) cleanup();
        this.stopSectorHits();
    }

    /** Begin continuous branch audition on pointer/touch down. */
    async startHold(
        genome: TrackGenome,
        options: { branch: number; radius: number; noteName?: string; slot?: GrowSlotId }
    ): Promise<AuditionResult> {
        this.stopPhraseLoop(true);
        this.stopOneShot();
        const token = ++this.sessionToken;
        const noteName = options.noteName ?? branchNoteName(options.branch, genome.trackId);
        this.holdIntent = true;
        this.pendingHold = { genome, branch: options.branch, radius: options.radius, noteName, slot: options.slot };

        const { ctx, error } = this.ensureContextSync();
        if (!ctx) {
            this.holdIntent = false;
            this.pendingHold = null;
            this.emit({ audioState: 'blocked', listening: false, soundingSlot: null, unlockError: error ?? 'Audio preview unavailable.' });
            return { ok: false, error };
        }

        // Fast synchronous path when already unlocked so dragging starts with ~0ms latency.
        if (ctx.state === 'running') {
            this.mountHoldGraph(genome, options.branch, options.radius, noteName, options.slot);
            return { ok: true };
        }

        const unlockResult = await this.unlock();
        if (!unlockResult.ok) {
            if (token === this.sessionToken) {
                this.holdIntent = false;
                this.pendingHold = null;
            }
            return unlockResult;
        }
        // Gesture ended or was canceled before audio finished unlocking.
        if (token !== this.sessionToken || !this.holdIntent || !this.pendingHold) {
            return { ok: true };
        }
        const latest = this.pendingHold;
        this.mountHoldGraph(latest.genome, latest.branch, latest.radius, latest.noteName, latest.slot);
        return { ok: true };
    }

    /** Smoothly morph the held voice while the user drags a branch. */
    updateHold(genome: TrackGenome, options: { branch: number; radius: number; noteName?: string; slot?: GrowSlotId }) {
        const noteName = options.noteName ?? branchNoteName(options.branch, genome.trackId);
        this.pendingHold = { genome, branch: options.branch, radius: options.radius, noteName, slot: options.slot };
        if (!this.holdGraph || !this.holdIntent) return;
        this.selectPatch(genome, options.slot, options.branch, options.radius);
        this.applyGenomeToHold(this.holdGraph, genome, noteName, false);
        const nextSlot = options.slot ?? this.status.soundingSlot;
        const nextLabel = `Branch ${options.branch + 1} (${noteName})`;
        if (
            this.status.listening
            && this.status.soundingSlot === nextSlot
            && this.status.activeBranch === options.branch
            && this.status.activeNote === noteName
            && this.status.sourceLabel === nextLabel
        ) {
            this.status = { ...this.status, activeRadius: options.radius };
            return;
        }
        this.emit({
            listening: true,
            soundingSlot: nextSlot,
            sourceLabel: nextLabel,
            activeBranch: options.branch,
            activeRadius: options.radius,
            activeNote: noteName,
        });
    }

    /** Stop the continuous held branch audition cleanly to digital silence. */
    stopHold(immediate = false) {
        this.sessionToken++;
        this.holdIntent = false;
        this.pendingHold = null;
        this.teardownHoldGraph(immediate);
        if (immediate && !this.phraseRunning && !this.oneShotCleanup) this.patchBus?.clearTail();
        if (!this.oneShotCleanup && !this.phraseRunning && !this.releasingHolds.size) {
            this.emit({
                listening: false,
                soundingSlot: null,
                sourceLabel: null,
                activeBranch: null,
                activeRadius: null,
                activeNote: null,
            });
        }
    }

    private scheduleSyntheticDrumFallbackHit(
        ctx: AudioContext,
        dest: AudioNode,
        startTime: number,
        voice: DrumVoiceSlot,
        velocity: number,
        cutoff: number,
        activeSources: AudioScheduledSourceNode[],
        activeNodes: AudioNode[],
    ): number {
        const vel = clamp(velocity, 0.15, 1.15);
        const isKick = voice === 'bd';
        const isHat = voice === 'hh' || voice === 'oh' || voice === 'rd';
        const isTom = voice === 'lt' || voice === 'mt' || voice === 'ht';
        const hitDur = isKick ? 0.24 : voice === 'oh' || voice === 'rd' ? 0.28 : isHat ? 0.08 : isTom ? 0.22 : 0.19;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, startTime);
        env.gain.linearRampToValueAtTime(vel * (isHat ? 0.34 : 0.65), startTime + 0.003);
        env.gain.exponentialRampToValueAtTime(0.0001, startTime + hitDur);
        env.connect(dest);
        activeNodes.push(env);

        if (isKick || isTom) {
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            const startHz = isKick ? 140 : voice === 'lt' ? 120 : voice === 'mt' ? 175 : 240;
            const endHz = isKick ? 44 : startHz * 0.56;
            osc.frequency.setValueAtTime(startHz, startTime);
            osc.frequency.exponentialRampToValueAtTime(endHz, startTime + Math.min(0.09, hitDur * 0.5));
            osc.connect(env);
            osc.start(startTime);
            osc.stop(startTime + hitDur + 0.015);
            activeSources.push(osc);
            activeNodes.push(osc);
        } else {
            const noise = ctx.createBufferSource();
            noise.buffer = this.ensureNoiseBuffer(ctx);
            noise.loop = true;
            const filt = ctx.createBiquadFilter();
            filt.type = isHat ? 'highpass' : 'bandpass';
            filt.frequency.setValueAtTime(isHat ? Math.max(5400, cutoff * 0.7) : clamp(cutoff * 0.55, 1200, 4200), startTime);
            filt.Q.setValueAtTime(isHat ? 0.8 : 1.8, startTime);
            noise.connect(filt);
            filt.connect(env);
            noise.start(startTime);
            noise.stop(startTime + hitDur + 0.015);
            activeSources.push(noise);
            activeNodes.push(noise, filt);
        }
        return startTime + hitDur;
    }

    /** Schedule a real recorded drum articulation synchronously once its AudioBuffer is available. */
    private schedulePolyphonicDrumHit(
        ctx: AudioContext,
        genome: TrackGenome,
        safeBranch: number,
        art: (typeof DRUM_BRANCH_ARTICULATIONS)[number],
        sample: Awaited<ReturnType<typeof loadGardenSample>>,
        options: {
            noteName?: string;
            growth?: number;
            sourceLabel?: string;
            slot?: GrowSlotId;
        },
    ) {
        if (!this.patchBus || this.ctx !== ctx) return;
        const kit = getDrumKit(genome.drumKit);
        const label = options.sourceLabel ?? `${kit.shortLabel} · ${art.label}`;

        // Closed hat chokes any ringing open hat just like a physical drum kit.
        if (art.slot === 'hh') {
            for (const choke of Array.from(this.openHatCleanups)) choke();
            this.openHatCleanups.clear();
        }

        // Cap overlapping hover/tap drum voices to prevent clipping during fast circular sweeps.
        while (this.sectorHitCleanups.size >= 10) {
            const oldest = this.sectorHitCleanups.values().next().value;
            if (!oldest) break;
            oldest();
        }

        this.selectPatch(genome, options.slot, safeBranch, options.growth, true);

        const now = ctx.currentTime + 0.002;
        const timbre = resolveTimbreGenes(genome);
        const cutoff = clamp(genomeCutoffHz(genome), 420, 15500);

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(cutoff, now);
        filter.Q.setValueAtTime(clamp(timbre.resonance * 0.35, 0.7, 4.5), now);
        const releaseWheel = this.filterWheel.attach(filter);

        const busGain = ctx.createGain();
        const isHat = art.slot === 'hh' || art.slot === 'oh' || art.slot === 'rd';
        busGain.gain.setValueAtTime(clamp(genome.gain * (isHat ? 0.68 : 1.04), 0.38, 1.18), now);
        busGain.connect(filter);
        filter.connect(this.patchBus.input);

        const activeSources: AudioScheduledSourceNode[] = [];
        const activeNodes: AudioNode[] = [busGain, filter];
        let unbindPitch: (() => void) | null = null;
        let endTime = now + 0.30;

        if (sample?.buffer) {
            const source = ctx.createBufferSource();
            source.buffer = sample.buffer;
            source.playbackRate.setValueAtTime(sample.playbackRate, now);
            const rawDur = clamp(sample.buffer.duration / Math.max(0.25, sample.playbackRate), 0.07, 1.85);
            const dur = this.patchRelease !== undefined && this.patchRelease < rawDur
                ? Math.max(0.05, this.patchRelease)
                : rawDur;
            const env = ctx.createGain();
            env.gain.setValueAtTime(1, now);
            const fadeStart = Math.max(now + 0.016, now + dur - 0.016);
            env.gain.setValueAtTime(1, fadeStart);
            env.gain.linearRampToValueAtTime(0, now + dur);
            source.connect(env);
            env.connect(busGain);
            unbindPitch = this.patchBus.bind([source.detune]);
            source.start(now);
            source.stop(now + dur + 0.015);
            activeSources.push(source);
            activeNodes.push(source, env);
            endTime = now + dur;
        } else {
            endTime = this.scheduleSyntheticDrumFallbackHit(ctx, busGain, now, art.slot, 0.95, cutoff, activeSources, activeNodes);
        }

        let cleaned = false;
        let finishTimer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            if (finishTimer !== null) {
                clearTimeout(finishTimer);
                finishTimer = null;
            }
            this.sectorHitCleanups.delete(cleanup);
            this.openHatCleanups.delete(cleanup);
            releaseWheel();
            unbindPitch?.();
            const t = ctx.currentTime;
            try {
                busGain.gain.cancelScheduledValues(t);
                busGain.gain.setValueAtTime(Math.max(0.0001, busGain.gain.value), t);
                busGain.gain.linearRampToValueAtTime(0, t + 0.012);
            } catch {}
            for (const src of activeSources) {
                try { src.stop(t + 0.018); } catch {}
            }
            setTimeout(() => {
                for (const node of activeNodes) {
                    try { node.disconnect(); } catch {}
                }
            }, 35);
            if (!this.sectorHitCleanups.size && !this.oneShotCleanup && !this.holdGraph && !this.phraseRunning && this.status.listening) {
                this.emit({ listening: false, soundingSlot: null, sourceLabel: null, activeBranch: null, activeNote: null });
            }
        };

        this.sectorHitCleanups.add(cleanup);
        if (art.slot === 'oh') this.openHatCleanups.add(cleanup);

        this.emit({
            audioState: 'running',
            listening: true,
            soundingSlot: options.slot ?? null,
            sourceLabel: label,
            unlockError: null,
            activeBranch: safeBranch,
            activeNote: options.noteName ?? art.label,
        });

        finishTimer = setTimeout(() => {
            finishTimer = null;
            cleanup();
        }, Math.max(80, Math.ceil((endTime - ctx.currentTime + 0.04) * 1000)));
    }

    /** Play a single real recorded drum kit articulation when tapping or gliding over a ring sector (C..B). */
    private async playDrumArticulationHit(
        genome: TrackGenome,
        branch: number,
        options: {
            noteName?: string;
            growth?: number;
            sourceLabel?: string;
            slot?: GrowSlotId;
            polyphonic?: boolean;
        },
        token: number,
    ): Promise<AuditionResult> {
        const ctx = this.ctx;
        const patchBus = this.patchBus;
        if (!ctx || !patchBus) return { ok: false };

        this.prewarmDrumKit(genome);

        const kit = getDrumKit(genome.drumKit);
        const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
        const art = DRUM_BRANCH_ARTICULATIONS[safeBranch];
        const sampleToken = kit.tokens[art.slot];
        const takeIndex = art.take + (genome.drumTake ?? 0);

        // Zero-latency synchronous fast-path when the WAV buffer is already prewarmed/cached.
        const cached = getCachedGardenSample(ctx, sampleToken, takeIndex);
        if (cached) {
            this.schedulePolyphonicDrumHit(ctx, genome, safeBranch, art, cached, options);
            return { ok: true };
        }

        const abort = new AbortController();
        const cancelPending = () => { abort.abort(); this.sectorHitCleanups.delete(cancelPending); };
        this.sectorHitCleanups.add(cancelPending);

        const sample = await loadGardenSample(ctx, sampleToken, takeIndex, undefined, abort.signal);
        this.sectorHitCleanups.delete(cancelPending);
        if (abort.signal.aborted || this.ctx !== ctx || !this.patchBus) return { ok: true };
        if (!options.polyphonic && token !== this.sessionToken) return { ok: true };

        this.schedulePolyphonicDrumHit(ctx, genome, safeBranch, art, sample, options);
        return { ok: true };
    }

    /**
     * Ultra-sensitive outer-ring hover trigger (0 ms dwell).
     * - Drums: polyphonic zero-latency real WAV kit articulations with automatic prewarming & hi-hat choke.
     * - Pitched tracks: crisp immediate chromatic audition note with smooth click-free transition.
     */
    async triggerSectorHover(
        genome: TrackGenome,
        options: {
            branch: number;
            growth?: number;
            noteName?: string;
            slot?: GrowSlotId;
            sourceLabel?: string;
            allowSilentUnlock?: boolean;
        },
    ): Promise<AuditionResult> {
        if (this.phraseRunning) return { ok: false };
        if (!this.ctx || this.ctx.state !== 'running' || !this.patchBus) {
            if (!options.allowSilentUnlock) return { ok: false };
            const ready = await this.unlockQuiet();
            if (!ready || !this.ctx || !this.patchBus) return { ok: false };
        }

        if (genome.trackId === 'drums' && isDrumKitId(genome.drumKit)) {
            this.stopHold(true);
            if (this.oneShotCleanup) {
                const cleanup = this.oneShotCleanup;
                this.oneShotCleanup = null;
                if (this.oneShotTimer !== null) {
                    clearTimeout(this.oneShotTimer);
                    this.oneShotTimer = null;
                }
                cleanup();
            }
            return this.playDrumArticulationHit(genome, options.branch, { ...options, polyphonic: true }, this.sessionToken);
        }

        return this.auditionOnce(genome, {
            noteName: options.noteName ?? branchNoteName(options.branch, genome.trackId),
            branch: options.branch,
            growth: options.growth,
            durationMs: 340,
            slot: options.slot,
            sourceLabel: options.sourceLabel,
        });
    }

    /**
     * Audition a real recorded GitHub drum-kit variant as a crisp 1-bar 16-step groove (~1.6–2.1 s)
     * so all 9 variants across Gentle, Wild, and Chaos sound unmistakably distinct.
     */
    async auditionDrumKitPreview(
        genome: TrackGenome,
        options: { bpm?: number; sourceLabel?: string; slot?: GrowSlotId } = {},
    ): Promise<AuditionResult> {
        this.stopPhraseLoop(true);
        this.stopHold(true);
        this.stopOneShot();
        const token = ++this.sessionToken;

        if (!this.ctx || this.ctx.state !== 'running' || !this.patchBus) {
            const unlockResult = await this.unlock();
            if (!unlockResult.ok || !this.ctx || !this.patchBus) return unlockResult;
            if (token !== this.sessionToken) return { ok: true };
        }

        const ctx = this.ctx;
        const kit = getDrumKit(genome.drumKit);
        const groove = getDrumGroove(genome.drumDepth ?? 'wild', genome.drumGroove ?? 0);
        const takeOffset = Math.max(0, Math.trunc(genome.drumTake ?? 0));
        const label = options.sourceLabel ?? `${groove.name} ${kit.shortLabel}`;

        const abort = new AbortController();
        let cleaned = false;
        let releaseWheel: (() => void) | null = null;
        let unbindPitch: (() => void) | null = null;
        const activeSources: AudioScheduledSourceNode[] = [];
        const activeNodes: AudioNode[] = [];
        let busGain: GainNode | null = null;

        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            abort.abort();
            releaseWheel?.();
            unbindPitch?.();
            const now = ctx.currentTime;
            if (busGain) {
                try {
                    busGain.gain.cancelScheduledValues(now);
                    busGain.gain.setValueAtTime(Math.max(0.0001, busGain.gain.value), now);
                    busGain.gain.linearRampToValueAtTime(0, now + 0.015);
                } catch {}
            }
            for (const src of activeSources) {
                try { src.stop(now + 0.02); } catch {}
            }
            setTimeout(() => {
                for (const node of activeNodes) {
                    try { node.disconnect(); } catch {}
                }
            }, 45);
        };

        this.oneShotCleanup = cleanup;
        this.selectPatch(genome, options.slot, undefined, undefined, true);
        this.emit({
            audioState: 'running',
            listening: true,
            soundingSlot: options.slot ?? null,
            sourceLabel: label,
            unlockError: null,
            activeNote: kit.shortLabel,
        });

        // Deduplicate & decode all kit voices needed by this 16-step groove in parallel
        const needed = new Map<string, { sound: string; take: number }>();
        for (const ev of groove.events) {
            const sound = kit.tokens[ev.voice];
            const take = (ev.take ?? 0) + takeOffset;
            const key = `${sound}:${take}`;
            if (!needed.has(key)) needed.set(key, { sound, take });
        }

        const loaded = new Map<string, Awaited<ReturnType<typeof loadGardenSample>>>();
        await Promise.all(
            Array.from(needed.entries()).map(async ([key, req]) => {
                const sample = await loadGardenSample(ctx, req.sound, req.take, undefined, abort.signal);
                if (sample) loaded.set(key, sample);
            }),
        );

        if (cleaned || abort.signal.aborted || token !== this.sessionToken || this.ctx !== ctx || !this.patchBus) {
            return { ok: true };
        }

        const bpm = clamp(
            options.bpm ?? (genome.drumDepth === 'chaos' ? 132 : genome.drumDepth === 'gentle' ? 108 : 120),
            72,
            176,
        );
        const stepSec = 60 / bpm / 4;
        const origin = ctx.currentTime + 0.018;
        const timbre = resolveTimbreGenes(genome);
        const cutoff = clamp(genomeCutoffHz(genome), 450, 15500);

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(cutoff, origin);
        filter.Q.setValueAtTime(clamp(timbre.resonance * 0.32, 0.7, 4.2), origin);
        releaseWheel = this.filterWheel.attach(filter);

        busGain = ctx.createGain();
        busGain.gain.setValueAtTime(clamp(genome.gain * 0.96, 0.45, 1.15), origin);
        busGain.connect(filter);
        filter.connect(this.patchBus.input);
        activeNodes.push(busGain, filter);

        const detuneParams: AudioParam[] = [];
        let maxEndTime = origin + stepSec * 16;

        for (const ev of groove.events) {
            const hitTime = origin + (ev.step & 15) * stepSec;
            const sound = kit.tokens[ev.voice];
            const take = (ev.take ?? 0) + takeOffset;
            const sample = loaded.get(`${sound}:${take}`);
            const isHat = ev.voice === 'hh' || ev.voice === 'oh' || ev.voice === 'rd';
            const voiceScale = ev.voice === 'bd' ? 1.06 : isHat ? 0.56 : 0.88;
            const hitLevel = clamp(ev.velocity * voiceScale, 0.14, 1.15);

            if (sample?.buffer) {
                const source = ctx.createBufferSource();
                source.buffer = sample.buffer;
                source.playbackRate.setValueAtTime(sample.playbackRate, hitTime);

                const rawDur = clamp(sample.buffer.duration / Math.max(0.25, sample.playbackRate), 0.06, 1.35);
                const voiceCap = ev.voice === 'hh' ? Math.min(rawDur, 0.16) : rawDur;
                const dur = this.patchRelease !== undefined && this.patchRelease < voiceCap
                    ? Math.max(0.05, this.patchRelease)
                    : voiceCap;

                const env = ctx.createGain();
                env.gain.setValueAtTime(hitLevel, hitTime);
                const fadeStart = Math.max(hitTime + 0.015, hitTime + dur - 0.016);
                env.gain.setValueAtTime(hitLevel, fadeStart);
                env.gain.linearRampToValueAtTime(0, hitTime + dur);

                source.connect(env);
                env.connect(busGain);
                detuneParams.push(source.detune);
                source.start(hitTime);
                source.stop(hitTime + dur + 0.015);
                activeSources.push(source);
                activeNodes.push(source, env);
                maxEndTime = Math.max(maxEndTime, hitTime + dur);
            } else {
                const end = this.scheduleSyntheticDrumFallbackHit(
                    ctx,
                    busGain,
                    hitTime,
                    ev.voice,
                    ev.velocity,
                    cutoff,
                    activeSources,
                    activeNodes,
                );
                maxEndTime = Math.max(maxEndTime, end);
            }
        }

        if (detuneParams.length > 0) {
            unbindPitch = this.patchBus.bind(detuneParams);
        }

        this.oneShotTimer = setTimeout(() => {
            if (this.oneShotCleanup === cleanup) {
                cleanup();
                this.oneShotCleanup = null;
                this.oneShotTimer = null;
                if (!this.holdGraph && !this.phraseRunning) {
                    this.emit({ listening: false, soundingSlot: null, sourceLabel: null, activeNote: null });
                }
            }
        }, Math.max(180, Math.ceil((maxEndTime - ctx.currentTime + 0.06) * 1000)));

        return { ok: true };
    }

    /**
     * Play a bounded one-shot audition of a genome (keyboard step, DNA check, favorite recall,
     * or Genopatch plucked-bass comparison at a shared test pitch and target loudness).
     */
    async auditionOnce(
        genome: TrackGenome,
        options: {
            noteName?: string;
            durationMs?: number;
            branch?: number;
            growth?: number;
            plucked?: boolean;
            sourceLabel?: string;
            targetGain?: number;
            slot?: GrowSlotId;
        } = {}
    ): Promise<AuditionResult> {
        if (genome.trackId === 'drums' && isDrumKitId(genome.drumKit) && options.branch === undefined) {
            return this.auditionDrumKitPreview(genome, {
                sourceLabel: options.sourceLabel,
                slot: options.slot,
            });
        }

        this.stopPhraseLoop(true);
        this.stopHold(true);
        this.stopOneShot();
        const token = ++this.sessionToken;

        // Fast synchronous path when audio is already running so ring/keyboard notes fire with ~0ms latency.
        if (!this.ctx || this.ctx.state !== 'running' || !this.patchBus) {
            const unlockResult = await this.unlock();
            if (!unlockResult.ok || !this.ctx || !this.patchBus) return unlockResult;
            if (token !== this.sessionToken) return { ok: true };
        }

        if (genome.trackId === 'drums' && isDrumKitId(genome.drumKit) && options.branch !== undefined) {
            return this.playDrumArticulationHit(genome, options.branch, { ...options, polyphonic: true }, token);
        }

        const ctx = this.ctx;
        this.selectPatch(genome, options.slot, options.branch, options.growth, true);
        const coldNoise = !this.noiseBuffer;
        const noiseBuffer = this.ensureNoiseBuffer(ctx);
        // Tight lookahead when warm (4ms) so note taps feel immediate; slightly wider only on first cold noise alloc.
        const now = ctx.currentTime + (coldNoise ? 0.015 : 0.004);
        const timbre = resolveTimbreGenes(genome);
        const noteName = options.noteName ?? defaultTestNoteForTrack(genome.trackId);
        const baseHz = noteNameToHz(noteName);
        const plucked = options.plucked ?? (genome.trackId === 'bass' && timbre.attack <= 0.02);
        const durationSec = clamp((options.durationMs ?? (plucked ? 560 : 420)) / 1000, 0.14, 2.5);

        const carrier = ctx.createOscillator();
        const subOsc = ctx.createOscillator();
        const fmOsc = ctx.createOscillator();
        const fmGain = ctx.createGain();
        const subGain = ctx.createGain();
        const noiseSource = ctx.createBufferSource();
        const noiseGain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        const formant = ctx.createBiquadFilter();
        const env = ctx.createGain();

        carrier.type = synthToOscType(genome.synth);
        carrier.frequency.setValueAtTime(baseHz, now);

        subOsc.type = genome.trackId === 'bass' ? 'sine' : 'triangle';
        subOsc.frequency.setValueAtTime(genome.trackId === 'bass' ? baseHz : baseHz * 2, now);
        subOsc.detune.setValueAtTime(timbre.detune, now);
        subGain.gain.setValueAtTime(genome.trackId === 'bass' ? 0.48 : 0.24, now);

        fmOsc.type = 'sine';
        fmOsc.frequency.setValueAtTime(clamp(baseHz * timbre.fmRatio, 20, 8000), now);
        const peakFm = baseHz * (plucked ? 0.12 + timbre.fmDepth * 2.4 : 0.06 + timbre.fmDepth * 1.8);
        fmGain.gain.setValueAtTime(peakFm, now);
        if (plucked) {
            fmGain.gain.exponentialRampToValueAtTime(Math.max(1, baseHz * 0.04), now + Math.min(durationSec * 0.65, Math.max(0.06, timbre.decay * 0.5)));
        }

        noiseSource.buffer = noiseBuffer;
        noiseSource.loop = true;
        // Brief pluck transient burst on plucked bass so attack is unmistakably tactile!
        const noisePeak = genome.synth === 'pink' ? 0.35 : plucked ? 0.22 : genome.trackId === 'drums' ? 0.26 : 0.04;
        noiseGain.gain.setValueAtTime(noisePeak, now);
        if (plucked) {
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
        }

        const cutoff = clamp(genomeCutoffHz(genome), 200, 11000);
        filter.type = 'lowpass';
        const releaseWheel = this.filterWheel.attach(filter);
        filter.Q.setValueAtTime(clamp(timbre.resonance, 0.8, 12), now);
        if (plucked) {
            // Classic plucked string/bass filter snap: opens bright on attack, decays smoothly to body cutoff.
            const snapStart = clamp(cutoff * 3.8 + 450, cutoff + 300, 12000);
            filter.frequency.setValueAtTime(snapStart, now);
            filter.frequency.exponentialRampToValueAtTime(Math.max(160, cutoff), now + Math.min(durationSec * 0.7, Math.max(0.07, timbre.decay * 0.65)));
        } else {
            filter.frequency.setValueAtTime(cutoff, now);
        }

        const [f1, f2] = VOWEL_FORMANTS[genome.vowel] ?? VOWEL_FORMANTS.a;
        formant.type = 'peaking';
        formant.frequency.setValueAtTime(genome.trackId === 'voice' || genome.trackId === 'fx' ? f2 : f1, now);
        formant.Q.value = 3.0;
        formant.gain.value = genome.trackId === 'voice' || genome.trackId === 'fx' ? 8 : 2.5;

        const peakGain = clamp(options.targetGain ?? computeMatchedAuditionGain(genome), 0.22, 0.88);
        const attackSec = plucked ? clamp(timbre.attack, 0.002, 0.012) : clamp(timbre.attack, 0.008, 0.08);
        const releaseSec = this.patchRelease ?? 0.05;
        const holdEnd = Math.max(now + attackSec + 0.04, now + durationSec - 0.05);
        const endTime = holdEnd + releaseSec;

        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(peakGain, now + attackSec);
        if (plucked) {
            const decayTime = Math.min(holdEnd - now - attackSec, Math.max(0.12, timbre.decay));
            env.gain.exponentialRampToValueAtTime(peakGain * 0.18, now + attackSec + decayTime);
            if (this.patchRelease !== undefined) env.gain.setValueAtTime(peakGain * 0.18, holdEnd);
            env.gain.linearRampToValueAtTime(0, endTime);
        } else {
            env.gain.setValueAtTime(peakGain, holdEnd);
            env.gain.linearRampToValueAtTime(0, endTime);
        }

        fmOsc.connect(fmGain);
        fmGain.connect(carrier.frequency);
        carrier.connect(filter);
        subOsc.connect(subGain);
        subGain.connect(filter);
        noiseSource.connect(noiseGain);
        noiseGain.connect(filter);
        filter.connect(formant);
        formant.connect(env);
        env.connect(this.patchBus.input);
        const unbindPitch = this.patchBus.bind([carrier.detune, subOsc.detune, fmOsc.detune]);

        const stopAt = endTime + 0.02;
        carrier.start(now);
        subOsc.start(now);
        fmOsc.start(now);
        noiseSource.start(now);
        carrier.stop(stopAt);
        subOsc.stop(stopAt);
        fmOsc.stop(stopAt);
        noiseSource.stop(stopAt);

        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            releaseWheel();
            unbindPitch();
            const t = ctx.currentTime;
            try {
                env.gain.cancelScheduledValues(t);
                env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
                env.gain.linearRampToValueAtTime(0, t + 0.012);
                carrier.stop(t + 0.02);
                subOsc.stop(t + 0.02);
                fmOsc.stop(t + 0.02);
                noiseSource.stop(t + 0.02);
            } catch {
                // Already stopped.
            }
            setTimeout(() => {
                try {
                    carrier.disconnect();
                    subOsc.disconnect();
                    fmOsc.disconnect();
                    fmGain.disconnect();
                    subGain.disconnect();
                    noiseSource.disconnect();
                    noiseGain.disconnect();
                    filter.disconnect();
                    formant.disconnect();
                    env.disconnect();
                } catch {
                    // Already disconnected.
                }
            }, 40);
        };

        this.oneShotCleanup = cleanup;
        this.emit({
            audioState: 'running',
            listening: true,
            soundingSlot: options.slot ?? null,
            sourceLabel: options.sourceLabel ?? `${genome.synth} (${noteName})`,
            unlockError: null,
            activeNote: noteName,
        });

        this.oneShotTimer = setTimeout(() => {
            if (this.oneShotCleanup === cleanup) {
                releaseWheel();
                unbindPitch();
                this.oneShotCleanup = null;
                this.oneShotTimer = null;
                if (!this.holdGraph && !this.phraseRunning) {
                    this.emit({ listening: false, soundingSlot: null, sourceLabel: null, activeNote: null });
                }
            }
        }, Math.ceil((endTime - ctx.currentTime + 0.04) * 1000));

        return { ok: true };
    }

    /** Play an imported Genopatch AudioBuffer normalized to a consistent RMS level for fair comparison. */
    async auditionBuffer(
        buffer: AudioBuffer,
        options: { targetRms?: number; sourceLabel?: string } = {}
    ): Promise<AuditionResult> {
        this.stopHold(true);
        this.stopOneShot();
        const token = ++this.sessionToken;

        const unlockResult = await this.unlock();
        if (!unlockResult.ok || !this.ctx || !this.masterGain) return unlockResult;
        if (token !== this.sessionToken) return { ok: true };

        const ctx = this.ctx;
        const ch = buffer.getChannelData(0);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < ch.length; i++) {
            const v = ch[i];
            sumSq += v * v;
            if (Math.abs(v) > peak) peak = Math.abs(v);
        }
        const rms = ch.length > 0 ? Math.sqrt(sumSq / ch.length) : 0;
        const targetRms = options.targetRms ?? 0.22;
        const normGain = rms > 1e-4 ? clamp(targetRms / rms, 0.25, peak > 0 ? 0.92 / peak : 2.0) : 0.8;

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const gain = ctx.createGain();
        const now = ctx.currentTime;
        const dur = clamp(buffer.duration, 0.05, 4.0);
        gain.gain.setValueAtTime(normGain, now);
        gain.gain.setValueAtTime(normGain, now + Math.max(0.02, dur - 0.025));
        gain.gain.linearRampToValueAtTime(0, now + dur);

        source.connect(gain);
        gain.connect(this.masterGain);
        source.start(now);
        source.stop(now + dur + 0.01);

        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            try {
                source.stop();
                source.disconnect();
                gain.disconnect();
            } catch {
                // Already stopped.
            }
        };

        this.oneShotCleanup = cleanup;
        this.emit({
            audioState: 'running',
            listening: true,
            sourceLabel: options.sourceLabel ?? 'Original sample',
            unlockError: null,
            activeNote: null,
        });

        this.oneShotTimer = setTimeout(() => {
            if (this.oneShotCleanup === cleanup) {
                this.oneShotCleanup = null;
                this.oneShotTimer = null;
                if (!this.holdGraph) {
                    this.emit({ listening: false, sourceLabel: null });
                }
            }
        }, Math.ceil((dur + 0.04) * 1000));

        return { ok: true };
    }

    private scheduleMelodicPhraseNote(
        ctx: AudioContext,
        startTime: number,
        durationSec: number,
        noteName: string,
        velocity: number,
        genome: TrackGenome,
    ) {
        if (!this.patchBus) return;
        const timbre = resolveTimbreGenes(genome);
        const baseHz = noteNameToHz(noteName);
        const dur = clamp(durationSec, 0.08, 4.0);

        const carrier = ctx.createOscillator();
        const subOsc = ctx.createOscillator();
        const fmOsc = ctx.createOscillator();
        const fmGain = ctx.createGain();
        const subGain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        const formant = ctx.createBiquadFilter();
        const env = ctx.createGain();

        carrier.type = synthToOscType(genome.synth);
        carrier.frequency.setValueAtTime(baseHz, startTime);

        subOsc.type = genome.trackId === 'bass' ? 'sine' : 'triangle';
        subOsc.frequency.setValueAtTime(genome.trackId === 'bass' ? baseHz : baseHz * 2, startTime);
        subOsc.detune.setValueAtTime(timbre.detune, startTime);
        subGain.gain.setValueAtTime(genome.trackId === 'bass' ? 0.45 : 0.22, startTime);

        fmOsc.type = 'sine';
        fmOsc.frequency.setValueAtTime(clamp(baseHz * timbre.fmRatio, 20, 8000), startTime);
        fmGain.gain.setValueAtTime(baseHz * (0.08 + timbre.fmDepth * 2.2), startTime);

        const cutoff = clamp(genomeCutoffHz(genome), 180, 11500);
        filter.type = 'lowpass';
        const releaseWheel = this.filterWheel.attach(filter);
        filter.Q.setValueAtTime(clamp(timbre.resonance, 0.8, 13), startTime);
        const snapHz = clamp(cutoff * (1.8 + timbre.fmDepth * 1.4), cutoff + 160, 12000);
        filter.frequency.setValueAtTime(snapHz, startTime);
        filter.frequency.exponentialRampToValueAtTime(Math.max(160, cutoff), startTime + Math.min(dur * 0.65, Math.max(0.05, timbre.decay * 0.6)));

        const [f1, f2] = VOWEL_FORMANTS[genome.vowel] ?? VOWEL_FORMANTS.a;
        formant.type = 'peaking';
        formant.frequency.setValueAtTime(genome.trackId === 'voice' || genome.trackId === 'fx' ? f2 : f1, startTime);
        formant.Q.value = 3.0;
        formant.gain.value = genome.trackId === 'voice' || genome.trackId === 'fx' ? 7.5 : 2.5 + genome.spice * 3;

        const matchedPeak = clamp(computeMatchedAuditionGain(genome) * clamp(velocity, 0.25, 1.15), 0.14, 0.88);
        const att = clamp(timbre.attack, 0.003, Math.min(0.06, dur * 0.35));
        const rel = Math.min(0.035, dur * 0.25);
        const end = startTime + dur + (this.patchRelease ?? 0);

        env.gain.setValueAtTime(0.0001, startTime);
        env.gain.linearRampToValueAtTime(matchedPeak, startTime + att);
        env.gain.setValueAtTime(matchedPeak * 0.72, Math.max(startTime + att + 0.01, startTime + dur - rel));
        if (this.patchRelease !== undefined) env.gain.setValueAtTime(matchedPeak * 0.72, startTime + dur);
        env.gain.linearRampToValueAtTime(0, end);

        fmOsc.connect(fmGain);
        fmGain.connect(carrier.frequency);
        carrier.connect(filter);
        subOsc.connect(subGain);
        subGain.connect(filter);
        filter.connect(formant);
        formant.connect(env);
        env.connect(this.patchBus.input);
        const unbindPitch = this.patchBus.bind([carrier.detune, subOsc.detune, fmOsc.detune]);

        const stopAt = end + 0.02;
        carrier.start(startTime);
        subOsc.start(startTime);
        fmOsc.start(startTime);
        carrier.stop(stopAt);
        subOsc.stop(stopAt);
        fmOsc.stop(stopAt);

        let disposed = false;
        const voiceHandle: ActivePhraseVoice = {
            morphToGenome: (nextGenome, now) => {
                if (disposed || now >= startTime + dur - 0.02) return;
                const nextTimbre = resolveTimbreGenes(nextGenome);
                carrier.type = synthToOscType(nextGenome.synth);
                filter.frequency.cancelScheduledValues(now);
                filter.frequency.setTargetAtTime(clamp(genomeCutoffHz(nextGenome), 180, 11500), now, 0.015);
                filter.Q.setTargetAtTime(clamp(nextTimbre.resonance, 0.8, 13), now, 0.015);
                fmOsc.frequency.setTargetAtTime(clamp(baseHz * nextTimbre.fmRatio, 20, 8000), now, 0.015);
                fmGain.gain.setTargetAtTime(baseHz * (0.08 + nextTimbre.fmDepth * 2.2), now, 0.015);
            },
            stopImmediate: (now) => {
                if (disposed) return;
                disposed = true;
                releaseWheel();
                unbindPitch();
                try {
                    env.gain.cancelScheduledValues(now);
                    env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), now);
                    env.gain.linearRampToValueAtTime(0, now + 0.012);
                    const killAt = Math.max(startTime + 0.005, now + 0.018);
                    carrier.stop(killAt);
                    subOsc.stop(killAt);
                    fmOsc.stop(killAt);
                } catch {
                    // Already stopped.
                }
                setTimeout(() => {
                    try {
                        carrier.disconnect();
                        subOsc.disconnect();
                        fmOsc.disconnect();
                        fmGain.disconnect();
                        subGain.disconnect();
                        filter.disconnect();
                        formant.disconnect();
                        env.disconnect();
                    } catch {
                        // Already disconnected.
                    }
                }, 40);
            },
        };

        this.phraseVoices.add(voiceHandle);
        setTimeout(() => {
            this.phraseVoices.delete(voiceHandle);
            if (!disposed) {
                disposed = true;
                releaseWheel();
                unbindPitch();
                try {
                    carrier.disconnect();
                    subOsc.disconnect();
                    fmOsc.disconnect();
                    fmGain.disconnect();
                    subGain.disconnect();
                    filter.disconnect();
                    formant.disconnect();
                    env.disconnect();
                } catch {}
            }
        }, Math.max(60, Math.ceil((stopAt - ctx.currentTime + 0.05) * 1000)));
    }

    private scheduleDrumPhraseHit(
        ctx: AudioContext,
        startTime: number,
        drumVoice: DrumKitVoice,
        velocity: number,
        targetDrumVoice: DrumKitVoice | undefined,
        sampleToken: string | undefined,
        targetSampleToken: string | undefined,
        genome: TrackGenome,
    ) {
        if (!this.masterGain) return;
        const cleanSample = sampleToken?.split(':')[0];
        const isTarget = targetSampleToken
            ? cleanSample === targetSampleToken
            : (!targetDrumVoice || drumVoice === targetDrumVoice);
        const vel = clamp(velocity, 0.2, 1.15);

        const osc = ctx.createOscillator();
        const noise = ctx.createBufferSource();
        noise.buffer = this.ensureNoiseBuffer(ctx);
        noise.loop = true;

        const oscGain = ctx.createGain();
        const noiseFilter = ctx.createBiquadFilter();
        const noiseGain = ctx.createGain();
        const masterHitEnv = ctx.createGain();
        const hitFilter = isTarget ? ctx.createBiquadFilter() : undefined;
        const releaseWheel = hitFilter ? this.filterWheel.attach(hitFilter) : undefined;
        const unbindPitch = isTarget ? this.patchBus?.bind([osc.detune, noise.detune]) : undefined;

        let hitDur = 0.22;

        if (!isTarget) {
            // Invariant reference kit voices so untouched kick/hat stay 100% identical during a snare-only comparison!
            if (drumVoice === 'kick') {
                hitDur = 0.24;
                osc.type = 'sine';
                osc.frequency.setValueAtTime(138, startTime);
                osc.frequency.exponentialRampToValueAtTime(46, startTime + 0.085);
                oscGain.gain.setValueAtTime(0.56 * vel, startTime);
                oscGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.22);
                noiseFilter.type = 'lowpass';
                noiseFilter.frequency.setValueAtTime(900, startTime);
                noiseGain.gain.setValueAtTime(0.06 * vel, startTime);
                noiseGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.018);
            } else if (drumVoice === 'hat') {
                hitDur = 0.085;
                osc.type = 'square';
                osc.frequency.setValueAtTime(420, startTime);
                oscGain.gain.setValueAtTime(0.0001, startTime);
                noiseFilter.type = 'highpass';
                noiseFilter.frequency.setValueAtTime(7600, startTime);
                noiseGain.gain.setValueAtTime(0.22 * vel, startTime);
                noiseGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.065);
            } else {
                hitDur = 0.20;
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(195, startTime);
                osc.frequency.exponentialRampToValueAtTime(118, startTime + 0.06);
                oscGain.gain.setValueAtTime(0.28 * vel, startTime);
                oscGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.12);
                noiseFilter.type = 'bandpass';
                noiseFilter.frequency.setValueAtTime(2400, startTime);
                noiseGain.gain.setValueAtTime(0.28 * vel, startTime);
                noiseGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.16);
            }
            masterHitEnv.gain.setValueAtTime(0.75, startTime);
        } else {
            // Candidate genome applied to the targeted drum voice at matched perceptual loudness
            const timbre = resolveTimbreGenes(genome);
            const cutoff = clamp(genomeCutoffHz(genome), 350, 11000);
            const matched = computeMatchedAuditionGain(genome);
            hitDur = clamp(timbre.decay * 0.95, 0.09, 0.42);
            hitDur += this.patchRelease ?? 0;
            if (hitFilter) {
                hitFilter.type = 'lowpass';
                hitFilter.frequency.value = cutoff;
                hitFilter.Q.value = 0;
            }

            osc.type = genome.synth === 'pink' ? 'triangle' : synthToOscType(genome.synth);
            const startPitch = drumVoice === 'kick'
                ? 135 + genome.spice * 45
                : drumVoice === 'hat'
                    ? 620 + timbre.fmDepth * 480
                    : 175 + (cutoff / 45) + timbre.fmDepth * 110;
            const endPitch = drumVoice === 'kick' ? 45 : Math.max(85, startPitch * 0.54);
            osc.frequency.setValueAtTime(startPitch, startTime);
            osc.frequency.exponentialRampToValueAtTime(endPitch, startTime + Math.min(0.09, hitDur * 0.55));

            const bodyAmt = drumVoice === 'hat' ? 0.08 : 0.42;
            oscGain.gain.setValueAtTime(bodyAmt * vel, startTime);
            oscGain.gain.exponentialRampToValueAtTime(0.0001, startTime + hitDur * 0.72);

            noiseFilter.type = drumVoice === 'kick' ? 'lowpass' : 'bandpass';
            noiseFilter.frequency.setValueAtTime(cutoff, startTime);
            noiseFilter.Q.setValueAtTime(clamp(timbre.resonance * 0.45, 0.7, 6.5), startTime);
            const snapAmt = drumVoice === 'kick' ? 0.14 + genome.spice * 0.18 : 0.46 + genome.spice * 0.22;
            noiseGain.gain.setValueAtTime(snapAmt * vel, startTime);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, startTime + hitDur);

            masterHitEnv.gain.setValueAtTime(clamp(matched * 1.45, 0.26, 0.82), startTime);
        }

        masterHitEnv.gain.setValueAtTime(masterHitEnv.gain.value, startTime + Math.max(0.01, hitDur - 0.015));
        masterHitEnv.gain.linearRampToValueAtTime(0, startTime + hitDur);

        osc.connect(oscGain);
        oscGain.connect(masterHitEnv);
        noise.connect(noiseFilter);
        noiseFilter.connect(noiseGain);
        noiseGain.connect(masterHitEnv);
        if (hitFilter && this.patchBus) masterHitEnv.connect(hitFilter).connect(this.patchBus.input);
        else masterHitEnv.connect(this.masterGain);

        const stopAt = startTime + hitDur + 0.02;
        osc.start(startTime);
        noise.start(startTime);
        osc.stop(stopAt);
        noise.stop(stopAt);

        let disposed = false;
        const voiceHandle: ActivePhraseVoice = {
            stopImmediate: (now) => {
                if (disposed) return;
                disposed = true;
                try {
                    releaseWheel?.();
                    unbindPitch?.();
                    masterHitEnv.gain.cancelScheduledValues(now);
                    masterHitEnv.gain.setValueAtTime(Math.max(0.0001, masterHitEnv.gain.value), now);
                    masterHitEnv.gain.linearRampToValueAtTime(0, now + 0.01);
                    const killAt = Math.max(startTime + 0.005, now + 0.015);
                    osc.stop(killAt);
                    noise.stop(killAt);
                } catch {}
                setTimeout(() => {
                    try {
                        osc.disconnect();
                        oscGain.disconnect();
                        noise.disconnect();
                        noiseFilter.disconnect();
                        noiseGain.disconnect();
                        masterHitEnv.disconnect();
                        hitFilter?.disconnect();
                    } catch {}
                }, 35);
            },
        };

        this.phraseVoices.add(voiceHandle);
        setTimeout(() => {
            this.phraseVoices.delete(voiceHandle);
            if (!disposed) {
                disposed = true;
                releaseWheel?.();
                unbindPitch?.();
                try {
                    osc.disconnect();
                    oscGain.disconnect();
                    noise.disconnect();
                    noiseFilter.disconnect();
                    noiseGain.disconnect();
                    masterHitEnv.disconnect();
                    hitFilter?.disconnect();
                } catch {}
            }
        }, Math.max(60, Math.ceil((stopAt - ctx.currentTime + 0.05) * 1000)));
    }

    private pumpPhraseScheduler() {
        if (!this.phraseRunning || !this.ctx || !this.masterGain || !this.phrase || !this.phraseGenome) return;
        const ctx = this.ctx;
        const phrase = this.phrase;
        const genome = this.phraseGenome;
        const now = ctx.currentTime;
        const beatSec = 60 / Math.max(40, phrase.bpm);
        const loopSec = Math.max(0.25, phrase.lengthBeats * beatSec);
        const horizon = now + 0.085;

        const startScan = Math.max(this.phraseOriginTime, this.phraseScheduledTo, now);
        const patch = this.phraseSlot === 'original' ? undefined : gardenTimbreForGenome(genome);
        if (horizon > startScan && phrase.events.length > 0) {
            const firstCycle = Math.max(0, Math.floor((startScan - this.phraseOriginTime) / loopSec));
            const lastCycle = Math.max(firstCycle, Math.ceil((horizon - this.phraseOriginTime) / loopSec));

            for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
                const cycleStart = this.phraseOriginTime + cycle * loopSec;
                for (const ev of phrase.events) {
                    const evTime = cycleStart + ev.onsetBeats * beatSec;
                    if (evTime >= startScan && evTime < horizon) {
                        if (ev.gain !== undefined) {
                            const frequency = noteNameToHz(ev.note ?? defaultTestNoteForTrack(phrase.trackId));
                            const lifetime: ActivePhraseVoice = {stopImmediate: () => {}};
                            const stop = scheduleGardenPhraseVoice(ctx, this.masterGain, evTime, ev.durationBeats * beatSec, ev,
                                phrase, patch, this.phraseSamples.get(ev), frequency, this.ensureNoiseBuffer(ctx),
                                () => this.phraseVoices.delete(lifetime), this.filterWheel, this.patchBus ?? undefined, this.patchRelease);
                            if (stop) {
                                lifetime.stopImmediate = stop;
                                this.phraseVoices.add(lifetime);
                            }
                        } else if (phrase.trackId === 'drums' || ev.drumVoice) {
                            this.scheduleDrumPhraseHit(
                                ctx,
                                evTime,
                                ev.drumVoice ?? 'snare',
                                ev.velocity,
                                phrase.targetDrumVoice,
                                ev.sampleToken,
                                phrase.targetSampleToken,
                                genome,
                            );
                        } else {
                            this.scheduleMelodicPhraseNote(
                                ctx,
                                evTime,
                                ev.durationBeats * beatSec,
                                ev.note ?? defaultTestNoteForTrack(phrase.trackId),
                                ev.velocity,
                                genome,
                            );
                        }
                    }
                }
            }
            this.phraseScheduledTo = horizon;
        }

        const elapsedSec = Math.max(0, now - this.phraseOriginTime);
        const currentBeat = Number(((elapsedSec / beatSec) % phrase.lengthBeats).toFixed(3));
        this.emit({
            phrasePlaying: true,
            listening: true,
            soundingSlot: this.phraseSlot,
            phraseBeat: currentBeat,
        });
    }

    private async loadPhraseSamples(phrase: ComparisonPhrase) {
        const ctx = this.ctx;
        if (!ctx) return null;
        this.phraseSampleLoads?.abort();
        const loading = new AbortController();
        this.phraseSampleLoads = loading;
        const samples = new Map(this.phraseSamples);
        const results = await Promise.all(phrase.events.map(async event => {
            if (!event.sampleToken || samples.has(event)) return true;
            const recorded = resolveGardenSample(event.sampleToken, event.sampleIndex, event.note);
            const sample = await loadGardenSample(ctx, event.sampleToken, event.sampleIndex, event.note, loading.signal);
            if (sample) samples.set(event, sample);
            return Boolean(sample) || !recorded;
        }));
        if (loading.signal.aborted) return null;
        this.phraseSampleLoads = null;
        if (!results.every(Boolean)) {
            const error = 'A recorded sound could not load. Press Play to retry.';
            this.emit({unlockError:error});
            return null;
        }
        return samples;
    }

    /**
     * Task 08: Starts looping a frozen comparison phrase at matched perceptual loudness.
     * Switching slots via `switchPhraseSlot` preserves exact beat position without restarting the loop.
     */
    async startPhraseLoop(
        phrase: ComparisonPhrase,
        slot: GrowSlotId,
        genome: TrackGenome,
    ): Promise<AuditionResult> {
        this.stopHold(true);
        this.stopOneShot();
        this.stopPhraseLoop(true);
        const token = ++this.sessionToken;

        const unlockResult = await this.unlock();
        if (!unlockResult.ok || !this.ctx || !this.masterGain) return unlockResult;
        if (token !== this.sessionToken) return { ok: true };
        const samples = await this.loadPhraseSamples(phrase);
        if (!samples || token !== this.sessionToken) return {ok:false};
        this.phraseSamples = samples;

        const fingerprint = computePhraseEventFingerprint(phrase);
        this.phrase = phrase;
        this.phraseSlot = slot;
        this.phraseGenome = genome;
        this.selectPatch(genome, slot, undefined, undefined, true);
        this.phraseRunning = true;
        this.phraseOriginTime = this.ctx.currentTime + 0.02;
        this.phraseScheduledTo = this.phraseOriginTime;

        this.emit({
            audioState: 'running',
            listening: true,
            phrasePlaying: true,
            soundingSlot: slot,
            phraseBeat: 0,
            phraseFingerprint: fingerprint,
            sourceLabel: `Phrase · ${slot === 'original' ? 'Original' : slot}`,
            unlockError: null,
        });

        this.pumpPhraseScheduler();
        this.phraseTimer = setInterval(() => this.pumpPhraseScheduler(), 25);
        return { ok: true };
    }

    /**
     * Switches the active comparison slot (`Original / A / B / C`) or updates its phrase/genome.
     * - When idle (`!phraseRunning`), stays 100% silent and creates zero AudioContexts!
     * - When playing (`phraseRunning`), morphs sustained notes in place and keeps exact loop beat phase!
     */
    switchPhraseSlot(slot: GrowSlotId, genome: TrackGenome, updatedPhrase?: ComparisonPhrase) {
        this.phraseSlot = slot;
        this.phraseGenome = genome;
        if (updatedPhrase && this.phraseRunning) {
            void this.loadPhraseSamples(updatedPhrase).then(samples => {
                if (!samples || !this.phraseRunning) return;
                this.phraseSamples = samples;
                this.phrase = updatedPhrase;
                this.emit({phraseFingerprint:computePhraseEventFingerprint(updatedPhrase)});
            });
        }
        if (!this.phraseRunning || !this.ctx) {
            return;
        }
        this.selectPatch(genome, slot);
        const now = this.ctx.currentTime;
        for (const voice of this.phraseVoices) {
            voice.morphToGenome?.(genome, now);
        }
        const phrase = this.phrase;
        const beatSec = phrase ? 60 / Math.max(40, phrase.bpm) : 0.625;
        const currentBeat = phrase
            ? Number(((Math.max(0, now - this.phraseOriginTime) / beatSec) % phrase.lengthBeats).toFixed(3))
            : 0;
        this.emit({
            listening: true,
            phrasePlaying: true,
            soundingSlot: slot,
            phraseBeat: currentBeat,
            phraseFingerprint: phrase ? computePhraseEventFingerprint(phrase) : this.status.phraseFingerprint,
            sourceLabel: `Phrase · ${slot === 'original' ? 'Original' : slot}`,
        });
    }

    /** Disposes all scheduled and sounding phrase preview voices cleanly to digital silence. */
    stopPhraseLoop(immediate = false) {
        this.phraseSampleLoads?.abort();
        this.phraseSampleLoads = null;
        this.phraseSamples.clear();
        if (this.phraseTimer !== null) {
            clearInterval(this.phraseTimer);
            this.phraseTimer = null;
        }
        const wasRunning = this.phraseRunning;
        this.phraseRunning = false;
        if (this.ctx) {
            const now = this.ctx.currentTime;
            for (const voice of this.phraseVoices) {
                voice.stopImmediate(now);
            }
        }
        this.phraseVoices.clear();
        if (wasRunning && !this.holdGraph && !this.oneShotCleanup) {
            this.emit({
                listening: false,
                phrasePlaying: false,
                soundingSlot: null,
                phraseBeat: immediate ? 0 : this.status.phraseBeat,
                sourceLabel: null,
            });
        } else if (wasRunning) {
            this.emit({ phrasePlaying: false });
        }
    }

    /** Plays a bounded single reference note or drum hit on request when a track has no phrase events. */
    async auditionReferenceHit(
        trackId: InstrumentType,
        genome: TrackGenome,
        slot: GrowSlotId,
        drumVoice: DrumKitVoice = 'snare',
        targetSampleToken?: string,
    ): Promise<AuditionResult> {
        if (trackId === 'drums') {
            this.stopPhraseLoop(true);
            this.stopHold(true);
            this.stopOneShot();
            const token = ++this.sessionToken;
            const unlockResult = await this.unlock();
            if (!unlockResult.ok || !this.ctx) return unlockResult;
            if (token !== this.sessionToken || !this.masterGain) return {ok:false};
            const ctx = this.ctx;
            const sound = targetSampleToken ?? ({kick:'bd', snare:'sd', hat:'hh', clap:'cp', perc:'perc'} as const)[drumVoice];
            const event: ComparisonPhraseEvent = {onsetBeats:0, durationBeats:0.7, sampleToken:sound, drumVoice, gain:0.8, velocity:0.92};
            const phrase: ComparisonPhrase = {id:'reference-drum', label:sound, sourceKind:'reference',trackId:'drums',
                targetSampleToken:sound, bpm:120, lengthBeats:1, events:[event]};
            const samples = await this.loadPhraseSamples(phrase);
            if (!samples || token !== this.sessionToken || !this.masterGain) return {ok:false};
            const now = this.ctx.currentTime + 0.01;
            this.selectPatch(genome, slot, undefined, undefined, true);
            const cleanup = () => stop?.(ctx.currentTime);
            const stop = scheduleGardenPhraseVoice(ctx, this.masterGain, now, 0.35, event, phrase,
                slot === 'original' ? undefined : gardenTimbreForGenome(genome), samples.get(event), 110,
                this.ensureNoiseBuffer(ctx), () => {
                    if (this.oneShotCleanup === cleanup) {
                        this.oneShotCleanup = null;
                        if (!this.holdGraph && !this.phraseRunning) this.emit({ listening: false, soundingSlot: null, sourceLabel: null });
                    }
                }, this.filterWheel, this.patchBus ?? undefined, this.patchRelease);
            if (!stop) return {ok:false};
            this.oneShotCleanup = cleanup;
            this.emit({
                audioState: 'running',
                listening: true,
                soundingSlot: slot,
                sourceLabel: `Reference ${targetSampleToken ?? drumVoice} · ${slot === 'original' ? 'Original' : slot}`,
            });
            return { ok: true };
        }
        return this.auditionOnce(genome, {
            noteName: defaultTestNoteForTrack(trackId),
            durationMs: 480,
            slot,
            sourceLabel: `Reference ${defaultTestNoteForTrack(trackId)} · ${slot === 'original' ? 'Original' : slot}`,
        });
    }

    stopAll(immediate = false) {
        this.stopPhraseLoop(immediate);
        this.stopOneShot();
        this.stopHold(immediate);
        if (immediate) this.patchBus?.clearTail();
    }

    dispose() {
        this.stopAll(true);
        this.filterWheel.clearVoices();
        this.patchBus?.dispose();
        this.patchBus = null;
        this.prewarmedKits.clear();
        if (this.ctx && this.ctx.state !== 'closed') {
            void this.ctx.close().catch(() => {});
        }
        this.ctx = null;
        this.masterGain = null;
        this.compressor = null;
        this.noiseBuffer = null;
        this.listeners.clear();
    }
}

export function createGardenAuditionEngine(): GardenAuditionEngine {
    return new GardenAuditionEngine();
}
