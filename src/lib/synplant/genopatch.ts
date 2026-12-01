import { InstrumentType } from '@/types/sonic';
import { MutationDepth, TrackGenome, defaultFx, hashSeed, normalizeSeedKey } from './genome';

export interface AudioFeatures {
    rms: number;
    centroid: number;
    zcr: number;
    duration: number;
    peak?: number;
    attackMs?: number;
    decayMs?: number;
    pluckiness?: number;
    estimatedPitchHz?: number;
    estimatedNote?: string;
}

export interface GenopatchCandidate {
    id: string;
    label: string;
    subtitle: string;
    genome: TrackGenome;
    depth: MutationDepth | 'source';
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const roundTo = (v: number, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

function hzToNoteName(hz: number): string {
    if (!Number.isFinite(hz) || hz < 28 || hz > 4200) return 'C2';
    const midi = Math.round(69 + 12 * Math.log2(hz / 440));
    const clampedMidi = clamp(midi, 24, 96);
    const note = NOTE_NAMES[((clampedMidi % 12) + 12) % 12];
    const octave = Math.floor(clampedMidi / 12) - 1;
    return `${note}${octave}`;
}

/** Estimate fundamental frequency via normalized autocorrelation on the active body window. */
function estimatePitchHz(channel: Float32Array, sampleRate: number, startIdx: number): number {
    const winLen = Math.min(2048, channel.length - startIdx);
    if (winLen < 512) return 65.41;
    const minLag = Math.max(16, Math.floor(sampleRate / 900));
    const maxLag = Math.min(Math.floor(winLen / 2), Math.floor(sampleRate / 45));
    if (maxLag <= minLag) return 65.41;

    let bestLag = minLag;
    let bestCorr = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
        let num = 0;
        let denA = 0;
        let denB = 0;
        const limit = winLen - lag;
        for (let i = 0; i < limit; i += 2) {
            const a = channel[startIdx + i];
            const b = channel[startIdx + i + lag];
            num += a * b;
            denA += a * a;
            denB += b * b;
        }
        const denom = Math.sqrt(denA * denB);
        const corr = denom > 1e-8 ? num / denom : 0;
        if (corr > bestCorr) {
            bestCorr = corr;
            bestLag = lag;
        }
    }
    if (bestCorr < 0.25) return 65.41;
    return sampleRate / bestLag;
}

/** Lightweight spectral + transient analysis for short samples (no external deps). */
export function extractAudioFeaturesFromSamples(channel: Float32Array, sampleRate: number): AudioFeatures {
    const len = channel.length;
    if (len === 0 || sampleRate <= 0) {
        return {
            rms: 0,
            centroid: 0,
            zcr: 0,
            duration: 0,
            peak: 0,
            attackMs: 0,
            decayMs: 0,
            pluckiness: 0,
            estimatedPitchHz: 65.41,
            estimatedNote: 'C2',
        };
    }

    let sumSq = 0;
    let peak = 0;
    let peakIndex = 0;
    let crossings = 0;
    for (let i = 0; i < len; i++) {
        const x = channel[i];
        const abs = Math.abs(x);
        sumSq += x * x;
        if (abs > peak) {
            peak = abs;
            peakIndex = i;
        }
        if (i > 0 && ((channel[i - 1] >= 0 && x < 0) || (channel[i - 1] < 0 && x >= 0))) {
            crossings++;
        }
    }
    const rms = Math.sqrt(sumSq / len);
    const zcr = crossings / len;

    // Envelope in 2ms hops for attack & decay measurement
    const hop = Math.max(16, Math.round(sampleRate * 0.002));
    const envFrames = Math.max(1, Math.floor(len / hop));
    const env = new Float32Array(envFrames);
    let envPeak = 0;
    let envPeakFrame = 0;
    for (let f = 0; f < envFrames; f++) {
        let localPeak = 0;
        const base = f * hop;
        const end = Math.min(len, base + hop);
        for (let i = base; i < end; i++) {
            const a = Math.abs(channel[i]);
            if (a > localPeak) localPeak = a;
        }
        env[f] = localPeak;
        if (localPeak > envPeak) {
            envPeak = localPeak;
            envPeakFrame = f;
        }
    }

    let onsetFrame = 0;
    for (let f = 0; f <= envPeakFrame; f++) {
        if (env[f] >= envPeak * 0.1) {
            onsetFrame = f;
            break;
        }
    }
    let ninetyFrame = envPeakFrame;
    for (let f = onsetFrame; f <= envPeakFrame; f++) {
        if (env[f] >= envPeak * 0.9) {
            ninetyFrame = f;
            break;
        }
    }
    const attackMs = Math.max(1, ((ninetyFrame - onsetFrame) * hop / sampleRate) * 1000);

    let decayFrame = envFrames - 1;
    for (let f = envPeakFrame; f < envFrames; f++) {
        if (env[f] <= envPeak * 0.22) {
            decayFrame = f;
            break;
        }
    }
    const decayMs = Math.max(20, ((decayFrame - envPeakFrame) * hop / sampleRate) * 1000);

    const crest = rms > 1e-6 ? peak / rms : 1;
    const attackScore = clamp(1 - attackMs / 35, 0, 1);
    const decayScore = clamp(1 - (decayMs - 60) / 700, 0, 1);
    const crestScore = clamp((crest - 1.5) / 3.5, 0, 1);
    const pluckiness = roundTo(clamp(attackScore * 0.5 + decayScore * 0.3 + crestScore * 0.2, 0, 1), 3);

    // Center DFT window near the active transient/body (right after peak onset) rather than silent tail.
    const N = 1024;
    const bodyStart = clamp(peakIndex + Math.min(128, Math.floor(len * 0.05)), 0, Math.max(0, len - N));
    const windowed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
        windowed[i] = (channel[bodyStart + i] || 0) * w;
    }

    let magSum = 0;
    let weightedSum = 0;
    for (let k = 0; k < N / 2; k++) {
        let re = 0;
        let im = 0;
        for (let n = 0; n < N; n++) {
            const phase = (2 * Math.PI * k * n) / N;
            re += windowed[n] * Math.cos(phase);
            im -= windowed[n] * Math.sin(phase);
        }
        const mag = Math.sqrt(re * re + im * im);
        const freq = (k * sampleRate) / N;
        magSum += mag;
        weightedSum += freq * mag;
    }
    const centroid = magSum > 0 ? weightedSum / magSum : 0;
    const estimatedPitchHz = roundTo(estimatePitchHz(channel, sampleRate, bodyStart), 2);
    const estimatedNote = hzToNoteName(estimatedPitchHz);

    return {
        rms: roundTo(rms, 4),
        centroid: roundTo(centroid, 1),
        zcr: roundTo(zcr, 5),
        duration: roundTo(len / sampleRate, 3),
        peak: roundTo(peak, 4),
        attackMs: roundTo(attackMs, 1),
        decayMs: roundTo(decayMs, 1),
        pluckiness,
        estimatedPitchHz,
        estimatedNote,
    };
}

export function extractAudioFeatures(buffer: AudioBuffer): AudioFeatures {
    return extractAudioFeaturesFromSamples(buffer.getChannelData(0), buffer.sampleRate);
}

function buildRoleNotes(trackId: InstrumentType, rootNote: string, variant: number): string {
    const clean = rootNote.toLowerCase();
    if (trackId === 'bass') {
        const patterns = [
            `${clean} ~ ${clean} ~ g1 ~ ${clean} ~`,
            `${clean} ~ g1 ${clean} ~ ~ eb2 ~`,
            `${clean} ${clean} ~ g1 ~ eb2 ~ bb1`,
            `${clean} ~ eb2 ~ g1 ~ bb1 ${clean}`,
        ];
        return patterns[variant % patterns.length];
    }
    if (trackId === 'drums') {
        const patterns = [
            'c2 ~ c2 ~ c2 ~ c2 ~',
            'c2 ~ c3 c2 ~ c2 ~ c3',
            'c2*2 ~ c3 ~ c2 ~ c3*2 ~',
            'c2 ~ ~ c2 c3 ~ c2 ~',
        ];
        return patterns[variant % patterns.length];
    }
    const melodic = [
        'c4 ~ eb4 ~ g4 ~ bb4 ~',
        'c4 eb4 ~ g4 ~ f4 eb4 ~',
        'g4 ~ eb4 ~ c4 ~ d4 ~',
        'c4 ~ g4 bb4 ~ g4 eb4 ~',
    ];
    return melodic[variant % melodic.length];
}

export function genomeFromAudioFeatures(
    trackId: InstrumentType,
    feats: AudioFeatures,
    seedLabel = 'sample'
): TrackGenome {
    const brightness = clamp(feats.centroid / 4200, 0, 1);
    const noisiness = clamp(feats.zcr * 10, 0, 1);
    const loudness = clamp(feats.rms * 3.2, 0, 1);
    const pluck = clamp(feats.pluckiness ?? 0.5, 0, 1);

    const attackSec = clamp(((feats.attackMs ?? 8) / 1000), 0.003, pluck > 0.5 ? 0.012 : 0.08);
    const decaySec = clamp(((feats.decayMs ?? 240) / 1000), 0.1, 0.9);
    const rootNote = feats.estimatedNote ?? (trackId === 'bass' ? 'C2' : 'C4');
    const seedKey = normalizeSeedKey(`geno-${seedLabel}-${Math.round(feats.centroid)}-${Math.round(feats.attackMs ?? 8)}`);
    const fp = hashSeed(`${seedKey}|${trackId}`).toString(36);

    const synth =
        noisiness > 0.55 && (trackId === 'drums' || trackId === 'fx')
            ? 'pink'
            : brightness < 0.22
                ? 'triangle'
                : brightness < 0.55
                    ? 'sawtooth'
                    : 'square';

    const density =
        trackId === 'drums'
            ? brightness > 0.6 ? 8 : 4
            : pluck > 0.55 ? 4 : 2;

    return {
        id: `geno_${trackId}_${fp}_a`,
        seedKey,
        trackId,
        notes: buildRoleNotes(trackId, rootNote, 0),
        synth,
        vowel: brightness > 0.5 ? 'e' : brightness > 0.25 ? 'a' : 'o',
        fx: defaultFx(trackId),
        slow: roundTo(clamp(1 + (1 - pluck) * 1.4, 0.75, 4), 2),
        gain: roundTo(clamp(0.55 + loudness * 0.35, 0.45, 0.95), 2),
        lpf: roundTo(clamp(0.82 - brightness * 0.58, 0.14, 0.86), 3),
        room: roundTo(clamp(0.08 + (1 - pluck) * 0.32, 0.05, 0.55), 3),
        delay: roundTo(clamp(0.04 + brightness * 0.24, 0.02, 0.45), 3),
        density,
        spice: roundTo(clamp(0.24 + noisiness * 0.35 + brightness * 0.28, 0.15, 0.85), 3),
        attack: roundTo(attackSec, 4),
        decay: roundTo(decaySec, 3),
        resonance: roundTo(clamp(2.0 + pluck * 3.8 + brightness * 2.2, 1.2, 8.5), 2),
        detune: roundTo(clamp(3 + brightness * 8, 2, 16), 2),
        fmDepth: roundTo(clamp(0.12 + pluck * 0.26 + noisiness * 0.2, 0.06, 0.55), 3),
        fmRatio: trackId === 'bass' ? 2 : 3,
    };
}

export function genomeFromAudio(trackId: InstrumentType, buffer: AudioBuffer, seedLabel = 'sample'): TrackGenome {
    return genomeFromAudioFeatures(trackId, extractAudioFeatures(buffer), seedLabel);
}

/**
 * Deterministically generate 4 distinct, playable candidate strands inspired by an imported sample,
 * preserving its attack/pluck character while spanning warm, matched, bright, and FM-rich timbres.
 */
export function generateGenopatchCandidatesFromFeatures(
    trackId: InstrumentType,
    feats: AudioFeatures,
    seedLabel = 'sample'
): GenopatchCandidate[] {
    const base = genomeFromAudioFeatures(trackId, feats, seedLabel);
    const rootNote = feats.estimatedNote ?? (trackId === 'bass' ? 'C2' : 'C4');
    const pluckAttack = clamp(base.attack ?? 0.006, 0.003, 0.012);
    const baseDecay = clamp(base.decay ?? 0.24, 0.12, 0.75);

    const strandA: TrackGenome = {
        ...base,
        id: `${base.id}_source`,
        seedKey: `${base.seedKey}-a`,
    };

    const strandB: TrackGenome = {
        ...base,
        id: `${base.id}_warm`,
        seedKey: `${base.seedKey}-b`,
        notes: buildRoleNotes(trackId, rootNote, 1),
        synth: 'triangle',
        vowel: 'o',
        lpf: roundTo(clamp(base.lpf + 0.18, 0.35, 0.88), 3),
        spice: roundTo(clamp(base.spice * 0.65, 0.1, 0.5), 3),
        room: roundTo(clamp(base.room + 0.1, 0.08, 0.55), 3),
        delay: roundTo(clamp(base.delay * 0.6, 0.02, 0.25), 3),
        attack: roundTo(clamp(pluckAttack * 1.25, 0.004, 0.015), 4),
        decay: roundTo(clamp(baseDecay * 0.82, 0.1, 0.55), 3),
        resonance: roundTo(clamp((base.resonance ?? 3) * 0.72, 1.2, 4.5), 2),
        detune: 3.5,
        fmDepth: roundTo(clamp((base.fmDepth ?? 0.2) * 0.55, 0.05, 0.22), 3),
        fmRatio: 1,
    };

    const strandC: TrackGenome = {
        ...base,
        id: `${base.id}_bright`,
        seedKey: `${base.seedKey}-c`,
        notes: buildRoleNotes(trackId, rootNote, 2),
        synth: 'sawtooth',
        vowel: 'e',
        lpf: roundTo(clamp(base.lpf - 0.24, 0.08, 0.52), 3),
        spice: roundTo(clamp(base.spice + 0.22, 0.42, 0.86), 3),
        room: roundTo(clamp(base.room * 0.8, 0.04, 0.35), 3),
        delay: roundTo(clamp(base.delay + 0.12, 0.08, 0.48), 3),
        attack: roundTo(clamp(pluckAttack * 0.75, 0.002, 0.008), 4),
        decay: roundTo(clamp(baseDecay * 0.95, 0.12, 0.65), 3),
        resonance: roundTo(clamp((base.resonance ?? 3.5) + 3.2, 4.8, 10.5), 2),
        detune: 11.5,
        fmDepth: roundTo(clamp((base.fmDepth ?? 0.22) + 0.18, 0.26, 0.62), 3),
        fmRatio: 2,
    };

    const strandD: TrackGenome = {
        ...base,
        id: `${base.id}_harmonic`,
        seedKey: `${base.seedKey}-d`,
        notes: buildRoleNotes(trackId, rootNote, 3),
        synth: 'square',
        vowel: 'i',
        lpf: roundTo(clamp(base.lpf - 0.14, 0.12, 0.62), 3),
        spice: roundTo(clamp(base.spice + 0.34, 0.58, 0.94), 3),
        room: roundTo(clamp(base.room + 0.22, 0.15, 0.68), 3),
        delay: roundTo(clamp(base.delay + 0.22, 0.14, 0.62), 3),
        attack: roundTo(clamp(pluckAttack * 0.9, 0.003, 0.01), 4),
        decay: roundTo(clamp(baseDecay * 1.15, 0.15, 0.85), 3),
        resonance: roundTo(clamp((base.resonance ?? 4) + 4.4, 6.2, 12.2), 2),
        detune: 19.5,
        fmDepth: roundTo(clamp((base.fmDepth ?? 0.25) + 0.34, 0.42, 0.82), 3),
        fmRatio: 3,
    };

    return [
        { id: strandA.id, label: 'Strand A', subtitle: 'Matched pluck', genome: strandA, depth: 'source' },
        { id: strandB.id, label: 'Strand B', subtitle: 'Warm wood body', genome: strandB, depth: 'gentle' },
        { id: strandC.id, label: 'Strand C', subtitle: 'Bright resonant bite', genome: strandC, depth: 'wild' },
        { id: strandD.id, label: 'Strand D', subtitle: 'Harmonic FM pluck', genome: strandD, depth: 'chaos' },
    ];
}

export function generateGenopatchCandidates(
    trackId: InstrumentType,
    buffer: AudioBuffer,
    seedLabel = 'sample'
): { features: AudioFeatures; candidates: GenopatchCandidate[] } {
    const features = extractAudioFeatures(buffer);
    const candidates = generateGenopatchCandidatesFromFeatures(trackId, features, seedLabel);
    return { features, candidates };
}

/**
 * Pure deterministic plucked-bass waveform synthesizer (Karplus-Strong + sub fundamental)
 * used for reproducible Genopatch fixtures and tests.
 */
export function synthesizePluckedBassSamples(
    sampleRate = 48000,
    durationSec = 0.72,
    fundamentalHz = 65.41 // C2
): Float32Array {
    const length = Math.max(1024, Math.round(sampleRate * durationSec));
    const out = new Float32Array(length);
    const period = Math.max(16, Math.round(sampleRate / fundamentalHz));
    const delayLine = new Float32Array(period);

    // Deterministic burst excitation for crisp plucked string attack
    let state = 0x517cc1b7;
    for (let i = 0; i < period; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const noise = (state / 0xffffffff) * 2 - 1;
        const harmonic = Math.sin((2 * Math.PI * i) / period) * 0.55 + Math.sin((4 * Math.PI * i) / period) * 0.28;
        delayLine[i] = clamp(noise * 0.65 + harmonic * 0.55, -1, 1);
    }

    let ptr = 0;
    let prev = 0;
    for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const cur = delayLine[ptr];
        const next = delayLine[(ptr + 1) % period];
        // Karplus-Strong low-pass damping gives natural bright pluck -> warm sustain decay
        const filtered = 0.992 * (0.5 * (cur + next));
        delayLine[ptr] = filtered;
        ptr = (ptr + 1) % period;

        // Reinforce C2 sub fundamental + short crisp pick click in first 4ms
        const sub = Math.sin(2 * Math.PI * fundamentalHz * t) * Math.exp(-t * 3.8) * 0.35;
        const attackEnv = Math.min(1, t / 0.003);
        const fadeOut = t > durationSec - 0.04 ? Math.max(0, (durationSec - t) / 0.04) : 1;
        const body = (cur * 0.72 + prev * 0.1 + sub) * attackEnv * fadeOut;
        prev = cur;
        out[i] = clamp(body * 0.68, -0.78, 0.78);
    }
    return out;
}
