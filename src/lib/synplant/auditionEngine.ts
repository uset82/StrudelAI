import { InstrumentType } from '@/types/sonic';
import { TrackGenome, genomeCutoffHz, resolveTimbreGenes } from './genome';

const NOTE_SEMITONES: Record<string, number> = {
    C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5,
    'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11,
};

const BRANCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const VOWEL_FORMANTS: Record<string, [number, number]> = {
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

function synthToOscType(synth: string): OscillatorType {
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
    sourceLabel: string | null;
    unlockError: string | null;
    activeBranch: number | null;
    activeRadius: number | null;
    activeNote: string | null;
}

export interface AuditionResult {
    ok: boolean;
    error?: string;
}

interface ActiveHoldGraph {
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
    private ctx: AudioContext | null = null;
    private masterGain: GainNode | null = null;
    private compressor: DynamicsCompressorNode | null = null;
    private noiseBuffer: AudioBuffer | null = null;

    private holdGraph: ActiveHoldGraph | null = null;
    private holdIntent = false;
    private sessionToken = 0;
    private pendingHold: { genome: TrackGenome; branch: number; radius: number; noteName: string } | null = null;

    private oneShotCleanup: (() => void) | null = null;
    private oneShotTimer: ReturnType<typeof setTimeout> | null = null;

    private status: GardenAuditionStatus = {
        audioState: 'idle',
        listening: false,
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
            masterGain.gain.value = 0.72;
            const compressor = ctx.createDynamicsCompressor();
            compressor.threshold.value = -10;
            compressor.knee.value = 12;
            compressor.ratio.value = 6;
            compressor.attack.value = 0.003;
            compressor.release.value = 0.08;
            masterGain.connect(compressor);
            compressor.connect(ctx.destination);
            this.ctx = ctx;
            this.masterGain = masterGain;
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
        const { ctx, error } = this.ensureContextSync();
        if (!ctx) {
            this.emit({ audioState: 'blocked', listening: false, unlockError: error ?? 'Audio preview unavailable.' });
            return { ok: false, error };
        }
        try {
            if (ctx.state === 'suspended') {
                await ctx.resume();
            }
            if (ctx.state !== 'running') {
                const msg = 'Audio output stayed suspended. Check browser sound permissions and select Retry audio.';
                this.emit({ audioState: 'blocked', listening: false, unlockError: msg });
                return { ok: false, error: msg };
            }
            this.emit({ audioState: 'running', unlockError: null });
            return { ok: true };
        } catch (err) {
            const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
            const msg = `Audio output could not unlock${detail}. Check your device and select Retry audio.`;
            this.emit({ audioState: 'blocked', listening: false, unlockError: msg });
            return { ok: false, error: msg };
        }
    }

    async retryUnlock(): Promise<AuditionResult> {
        this.stopAll(true);
        if (this.ctx && this.ctx.state !== 'closed') {
            try {
                await this.ctx.close();
            } catch {
                // Ignore close failures on broken contexts.
            }
        }
        this.ctx = null;
        this.masterGain = null;
        this.compressor = null;
        this.noiseBuffer = null;
        return this.unlock();
    }

    private applyGenomeToHold(graph: ActiveHoldGraph, genome: TrackGenome, noteName: string, immediate = false) {
        const ctx = this.ctx;
        if (!ctx) return;
        const now = ctx.currentTime;
        const tau = immediate ? 0.005 : 0.022;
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

        const targetLevel = clamp(0.26 + genome.gain * 0.16, 0.24, 0.44);
        const wetLevel = clamp((genome.delay * 0.28 + genome.room * 0.16), 0.02, 0.32);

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
            graph.voiceEnv.gain.linearRampToValueAtTime(targetLevel, now + Math.min(0.035, Math.max(0.008, timbre.attack)));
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

    private mountHoldGraph(genome: TrackGenome, branch: number, radius: number, noteName: string) {
        if (!this.ctx || !this.masterGain) return;
        this.teardownHoldGraph(true);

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

        delayNode.delayTime.value = 0.085;
        delayFeedback.gain.value = 0.24;
        dryGain.gain.value = 0.88;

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

        voiceEnv.connect(this.masterGain);

        const graph: ActiveHoldGraph = {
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
            sourceLabel: `Branch ${branch + 1} (${noteName})`,
            unlockError: null,
            activeBranch: branch,
            activeRadius: radius,
            activeNote: noteName,
        });
    }

    private teardownHoldGraph(immediate = false) {
        const graph = this.holdGraph;
        this.holdGraph = null;
        if (!graph || !this.ctx) return;
        const ctx = this.ctx;
        const now = ctx.currentTime;
        const releaseSec = immediate ? 0.008 : 0.045;
        try {
            graph.voiceEnv.gain.cancelScheduledValues(now);
            graph.voiceEnv.gain.setValueAtTime(Math.max(0.0001, graph.voiceEnv.gain.value), now);
            graph.voiceEnv.gain.linearRampToValueAtTime(0, now + releaseSec);
            const stopAt = now + releaseSec + 0.015;
            graph.carrier.stop(stopAt);
            graph.subOsc.stop(stopAt);
            graph.fmOsc.stop(stopAt);
            graph.noiseSource.stop(stopAt);
            setTimeout(() => {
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
            }, Math.ceil((releaseSec + 0.04) * 1000));
        } catch {
            // Node already stopped.
        }
    }

    private stopOneShot() {
        if (this.oneShotTimer !== null) {
            clearTimeout(this.oneShotTimer);
            this.oneShotTimer = null;
        }
        const cleanup = this.oneShotCleanup;
        this.oneShotCleanup = null;
        if (cleanup) cleanup();
    }

    /** Begin continuous branch audition on pointer/touch down. */
    async startHold(
        genome: TrackGenome,
        options: { branch: number; radius: number; noteName?: string }
    ): Promise<AuditionResult> {
        this.stopOneShot();
        const token = ++this.sessionToken;
        const noteName = options.noteName ?? branchNoteName(options.branch, genome.trackId);
        this.holdIntent = true;
        this.pendingHold = { genome, branch: options.branch, radius: options.radius, noteName };

        const { ctx, error } = this.ensureContextSync();
        if (!ctx) {
            this.holdIntent = false;
            this.pendingHold = null;
            this.emit({ audioState: 'blocked', listening: false, unlockError: error ?? 'Audio preview unavailable.' });
            return { ok: false, error };
        }

        // Fast synchronous path when already unlocked so dragging starts with ~0ms latency.
        if (ctx.state === 'running') {
            this.mountHoldGraph(genome, options.branch, options.radius, noteName);
            return { ok: true };
        }

        const unlockResult = await this.unlock();
        if (!unlockResult.ok) {
            this.holdIntent = false;
            this.pendingHold = null;
            return unlockResult;
        }
        // Gesture ended or was canceled before audio finished unlocking.
        if (token !== this.sessionToken || !this.holdIntent || !this.pendingHold) {
            return { ok: true };
        }
        const latest = this.pendingHold;
        this.mountHoldGraph(latest.genome, latest.branch, latest.radius, latest.noteName);
        return { ok: true };
    }

    /** Smoothly morph the held voice while the user drags a branch. */
    updateHold(genome: TrackGenome, options: { branch: number; radius: number; noteName?: string }) {
        const noteName = options.noteName ?? branchNoteName(options.branch, genome.trackId);
        this.pendingHold = { genome, branch: options.branch, radius: options.radius, noteName };
        if (!this.holdGraph || !this.holdIntent) return;
        this.applyGenomeToHold(this.holdGraph, genome, noteName, false);
        this.emit({
            listening: true,
            sourceLabel: `Branch ${options.branch + 1} (${noteName})`,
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
        if (!this.oneShotCleanup) {
            this.emit({
                listening: false,
                sourceLabel: null,
                activeBranch: null,
                activeRadius: null,
                activeNote: null,
            });
        }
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
            plucked?: boolean;
            sourceLabel?: string;
            targetGain?: number;
        } = {}
    ): Promise<AuditionResult> {
        this.stopHold(true);
        this.stopOneShot();
        const token = ++this.sessionToken;

        const unlockResult = await this.unlock();
        if (!unlockResult.ok || !this.ctx || !this.masterGain) return unlockResult;
        if (token !== this.sessionToken) return { ok: true };

        const ctx = this.ctx;
        const now = ctx.currentTime;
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

        noiseSource.buffer = this.ensureNoiseBuffer(ctx);
        noiseSource.loop = true;
        // Brief pluck transient burst on plucked bass so attack is unmistakably tactile!
        const noisePeak = genome.synth === 'pink' ? 0.35 : plucked ? 0.22 : genome.trackId === 'drums' ? 0.26 : 0.04;
        noiseGain.gain.setValueAtTime(noisePeak, now);
        if (plucked) {
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
        }

        const cutoff = clamp(genomeCutoffHz(genome), 200, 11000);
        filter.type = 'lowpass';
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

        const peakGain = clamp(options.targetGain ?? 0.42, 0.15, 0.65);
        const attackSec = plucked ? clamp(timbre.attack, 0.002, 0.012) : clamp(timbre.attack, 0.008, 0.08);
        const releaseSec = 0.05;
        const holdEnd = Math.max(now + attackSec + 0.04, now + durationSec - releaseSec);

        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(peakGain, now + attackSec);
        if (plucked) {
            const decayTime = Math.min(durationSec - releaseSec, Math.max(0.12, timbre.decay));
            env.gain.exponentialRampToValueAtTime(peakGain * 0.18, now + attackSec + decayTime);
            env.gain.linearRampToValueAtTime(0, now + durationSec);
        } else {
            env.gain.setValueAtTime(peakGain, holdEnd);
            env.gain.linearRampToValueAtTime(0, now + durationSec);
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
        env.connect(this.masterGain);

        const stopAt = now + durationSec + 0.02;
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
            sourceLabel: options.sourceLabel ?? `${genome.synth} (${noteName})`,
            unlockError: null,
            activeNote: noteName,
        });

        this.oneShotTimer = setTimeout(() => {
            if (this.oneShotCleanup === cleanup) {
                this.oneShotCleanup = null;
                this.oneShotTimer = null;
                if (!this.holdGraph) {
                    this.emit({ listening: false, sourceLabel: null, activeNote: null });
                }
            }
        }, Math.ceil((durationSec + 0.04) * 1000));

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

    stopAll(immediate = false) {
        this.stopOneShot();
        this.stopHold(immediate);
    }

    dispose() {
        this.stopAll(true);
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
