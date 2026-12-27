/** Bounded, PCM-only pulse estimator. Offsets are beat phase, not musical downbeats. */
export const DJ_ANALYSIS_MAX_SECONDS = 72;
export const DJ_ANALYSIS_TARGET_RATE = 6000;
const MIN_BPM = 40;
const MAX_BPM = 240;
const ENVELOPE_RATE = 200;

export type DjBeatAnalysis = {
    bpm: number | null;
    beatOffsetSec: number | null;
    confidence: number;
    analysedSeconds: number;
    reason: 'ready' | 'silence' | 'weak' | 'ambiguous' | 'too_short';
};

export type DjKeyAnalysis = {
    /** Canonical English key, e.g. "F minor" or "C major"; null when the chroma is too weak. */
    musicalKey: string | null;
    /** Camelot wheel notation `1A`..`12B`; null when the key is unknown. */
    camelotKey: string | null;
    /** 12 pitch-class energies (C..B), normalized to sum 1. */
    chroma: number[];
    confidence: number;
    analysedSeconds: number;
    reason: 'ready' | 'silence' | 'weak' | 'too_short';
};

export type DjAnalysisResult = {
    pulse: DjBeatAnalysis;
    key: DjKeyAnalysis;
};

/** Krumhansl & Kessler tonal profiles, in semitone order from the tonic. */
const KEY_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KEY_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const KEY_CANDIDATES = Array.from({ length: 24 }, (_, i) => {
    const root = i >> 1;
    const isMinor = i % 2 === 1;
    const profile = (isMinor ? KEY_MINOR : KEY_MAJOR).map((_, step) => (isMinor ? KEY_MINOR : KEY_MAJOR)[(step - root + 12) % 12]);
    const mean = profile.reduce((a, b) => a + b, 0) / 12;
    const centred = profile.map(v => v - mean);
    const norm = Math.hypot(...centred) || 1;
    return {
        musicalKey: `${isMinor ? MINOR_ROOTS[root] : MAJOR_ROOTS[root]} ${isMinor ? 'minor' : 'major'}`,
        camelotKey: isMinor ? CAMELOT_MINOR[root] : CAMELOT_MAJOR[root],
        profile: centred.map(v => v / norm),
        root,
        isMinor,
    };
});

const CHROMA_FFT = 2048;
const CHROMA_HOP = 512;
const CHROMA_MIN_HZ = 65;

type Onset = { at: number; weight: number };
type Fit = { period: number; phase: number; first: number; score: number; match: number; occupancy: number };
const mod = (number: number, by: number) => ((number % by) + by) % by;
const signedDistance = (value: number, period: number) => mod(value + period / 2, period) - period / 2;

function empty(analysedSeconds: number, reason: DjBeatAnalysis['reason'], confidence = 0): DjBeatAnalysis {
    return { bpm: null, beatOffsetSec: null, confidence, analysedSeconds, reason };
}

function onsetEnvelope(channels: readonly Float32Array[], frames: number, block: number, sampleRate: number) {
    const blocks = Math.floor(frames / block);
    const volume = new Float32Array(blocks);
    const bassVolume = new Float32Array(blocks);
    const bassAlpha = 1 - Math.exp(-2 * Math.PI * 105 / sampleRate);
    const lowState = new Float64Array(channels.length);
    const lowState2 = new Float64Array(channels.length);
    let peak = 0;
    for (let i = 0; i < blocks; i++) {
        let sum = 0;
        let lowSum = 0;
        for (let channel = 0; channel < channels.length; channel++) {
            const samples = channels[channel];
            let low = lowState[channel];
            let twice = lowState2[channel];
            for (let j = i * block; j < (i + 1) * block; j++) {
                const sample = samples[j] || 0;
                sum += sample * sample;
                low += bassAlpha * (sample - low);
                twice += bassAlpha * (low - twice);
                lowSum += twice * twice;
            }
            lowState[channel] = low;
            lowState2[channel] = twice;
        }
        volume[i] = Math.sqrt(sum / (block * channels.length));
        bassVolume[i] = Math.sqrt(lowSum / (block * channels.length));
        peak = Math.max(peak, volume[i]);
    }

    const novel = (input: Float32Array) => {
        const novelty = new Float32Array(blocks);
        for (let i = 0; i < blocks; i++) {
            const recent = input[i > 0 ? i - 1 : 0];
            const previous = i >= 3 ? input[i - 3] : 0.4 * recent;
            novelty[i] = Math.max(0, input[i] - 0.3 * recent - 0.7 * previous);
        }
        return novelty;
    };
    return { broad: novel(volume), bass: novel(bassVolume), peak };
}

function getOnsets(novelty: Float32Array, step: number, relativeThreshold: number, gap: number) {
    const peaks: { frame: number; magnitude: number }[] = [];
    for (let i = 0; i < novelty.length; i++) {
        if (novelty[i] > 0.00001 && novelty[i] >= (novelty[i - 1] ?? 0) && novelty[i] > (novelty[i + 1] ?? 0)) {
            peaks.push({ frame: i, magnitude: novelty[i] });
        }
    }
    if (!peaks.length) return [];
    const byMagnitude = peaks.sort((a, b) => b.magnitude - a.magnitude);
    // Ignore very weak and nearby rebounds; a single loud transient must not set the entire threshold.
    const anchor = byMagnitude[Math.min(byMagnitude.length - 1, Math.floor(byMagnitude.length * 0.1))].magnitude;
    const threshold = Math.max(0.00002, anchor * relativeThreshold);
    const excluded = new Uint8Array(novelty.length);
    const separation = Math.round(gap / step);
    const onsets: Onset[] = [];
    for (const peak of byMagnitude) {
        if (peak.magnitude < threshold || onsets.length === 950) break;
        if (excluded[peak.frame]) continue;
        excluded.fill(1, Math.max(0, peak.frame - separation), Math.min(excluded.length, peak.frame + separation + 1));
        onsets.push({ at: peak.frame * step, weight: Math.min(1.8, Math.sqrt(peak.magnitude / anchor)) });
    }
    return onsets.sort((a, b) => a.at - b.at);
}

function candidatePeriods(onsets: Onset[], frames: number, step: number) {
    const pulses = new Float64Array(frames);
    for (const peak of onsets) {
        const i = Math.round(peak.at / step);
        for (let near = -2; near <= 2; near++) {
            const bin = i + near;
            if (bin >= 0 && bin < pulses.length) pulses[bin] += peak.weight * (1 - Math.abs(near) / 3);
        }
    }
    const minLag = Math.floor(60 / MAX_BPM / step);
    const maxLag = Math.ceil(60 / MIN_BPM / step);
    const scores = new Float64Array(maxLag + 2);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
        let dot = 0;
        let left = 0;
        let right = 0;
        for (let i = lag; i < pulses.length; i++) {
            const a = pulses[i - lag];
            const b = pulses[i];
            dot += a * b;
            left += a * a;
            right += b * b;
        }
        scores[lag] = dot / (Math.sqrt(left * right) || 1);
    }
    const peaks: { lag: number; score: number }[] = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
        if (scores[lag] > 0.055 && scores[lag] >= scores[lag - 1] && scores[lag] > scores[lag + 1]) {
            peaks.push({ lag, score: scores[lag] });
        }
    }
    return peaks.sort((a, b) => b.score - a.score).slice(0, 16).map(x => x.lag * step);
}

function fit(onsets: readonly Onset[], period: number): Fit {
    let dep = 0;
    let sin = 0;
    let cos = 0;
    for (const { at, weight } of onsets) {
        const theta = (at / period) * 2 * Math.PI;
        sin += Math.sin(theta) * weight;
        cos += Math.cos(theta) * weight;
        dep += weight;
    }
    const phase = mod(Math.atan2(sin, cos) * period / (2 * Math.PI), period);
    const concentration = Math.hypot(sin, cos) / dep;
    const tolerance = Math.min(0.048, Math.max(0.023, period * 0.072));
    const beats = new Set<number>();
    let first = Infinity;
    let last = -Infinity;
    let hits = 0;
    let accuracy = 0;
    for (const { at, weight } of onsets) {
        const residue = Math.abs(signedDistance(at - phase, period));
        if (residue > tolerance) continue;
        const beat = Math.round((at - phase) / period);
        beats.add(beat);
        first = Math.min(first, beat);
        last = Math.max(last, beat);
        hits += weight;
        accuracy += weight * (1 - residue / tolerance);
    }
    const match = hits / dep;
    const occupancy = beats.size ? beats.size / (last - first + 1) : 0;
    // A candidate that places every hit on alternating beat slots is likely a doubled tempo.
    const score = 0.34 * concentration + 0.25 * match + 0.27 * occupancy + 0.14 * accuracy / dep;
    return { period, phase, first: first * period + phase, score, match, occupancy };
}

function refine(onsets: readonly Onset[], candidate: Fit) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const { at, weight } of onsets) {
        const index = Math.round((at - candidate.phase) / candidate.period);
        if (Math.abs(at - candidate.phase - index * candidate.period) > 0.038) continue;
        sw += weight;
        sx += weight * index;
        sy += weight * at;
        sxx += weight * index * index;
        sxy += weight * at * index;
    }
    const slope = (sw * sxy - sx * sy) / (sw * sxx - sx * sx);
    if (!Number.isFinite(slope) || Math.abs(slope - candidate.period) > 0.01 || slope <= 0) return candidate;
    const refined = fit(onsets, slope);
    return refined.score >= candidate.score - 0.002 ? refined : candidate;
}

function estimate(novelty: Float32Array, step: number, analysedSeconds: number, threshold: number, separation: number): DjBeatAnalysis {
    const onsets = getOnsets(novelty, step, threshold, separation);
    if (onsets.length < 8) return empty(analysedSeconds, 'weak');

    const fits: Fit[] = [];
    for (const period of candidatePeriods(onsets, novelty.length, step)) {
        let best = fit(onsets, period);
        // Search between envelope bins so quantization does not drift across the analysis window.
        for (let k = -48; k <= 48; k++) {
            const refined = period + k * step / 32;
            if (60 / refined < MIN_BPM - 0.03 || 60 / refined > MAX_BPM + 0.03) continue;
            const value = fit(onsets, refined);
            if (value.score > best.score) best = value;
        }
        fits.push(refine(onsets, best));
    }
    fits.sort((a, b) => b.score - a.score);
    const best = fits[0];
    if (!best || best.score < 0.6 || best.match < 0.64 || best.occupancy < 0.55 || !Number.isFinite(best.first)) {
        return empty(analysedSeconds, 'weak', best?.score ?? 0);
    }
    const alternative = fits.find(value => Math.abs(value.period / best.period - 1) > 0.024);
    const margin = best.score - (alternative?.score ?? 0);
    if (margin < 0.052) return empty(analysedSeconds, 'ambiguous', Math.min(0.64, best.score));
    const confidence = Math.min(0.99, best.score * 0.74 + Math.min(1, margin / 0.24) * 0.26);
    if (confidence < 0.73) return empty(analysedSeconds, alternative ? 'ambiguous' : 'weak', confidence);
    return {
        bpm: Math.round(60_000 / best.period) / 1000,
        beatOffsetSec: Math.round(Math.max(0, best.first) * 1000) / 1000,
        confidence,
        analysedSeconds,
        reason: 'ready',
    };
}

export function analyseDjPulse(channels: readonly Float32Array[], sampleRate: number): DjBeatAnalysis {
    if (channels.length < 1 || channels.length > 2 || !Number.isFinite(sampleRate) || sampleRate < 1000 || sampleRate > 96_000) {
        return empty(0, 'too_short');
    }
    const frames = Math.min(Math.floor(sampleRate * DJ_ANALYSIS_MAX_SECONDS), ...channels.map(channel => channel.length));
    const analysedSeconds = frames / sampleRate;
    if (analysedSeconds < 6) return empty(analysedSeconds, 'too_short');
    const block = Math.max(1, Math.round(sampleRate / ENVELOPE_RATE));
    const step = block / sampleRate;
    const { broad, bass, peak } = onsetEnvelope(channels, frames, block, sampleRate);
    if (peak < 0.0001) return empty(analysedSeconds, 'silence');
    const wide = estimate(broad, step, analysedSeconds, 0.20, 0.075);
    const low = estimate(bass, step, analysedSeconds, 0.66, 0.17);
    if (wide.bpm !== null && low.bpm !== null && Math.abs(wide.bpm / low.bpm - 1) > 0.03 &&
        Math.abs(wide.confidence - low.confidence) < 0.15) {
        return empty(analysedSeconds, 'ambiguous', Math.min(wide.confidence, low.confidence));
    }
    if (wide.bpm === null && low.bpm !== null) return low;
    if (low.bpm === null || wide.confidence >= low.confidence - 0.05) return wide;
    return low;
}

function emptyKey(analysedSeconds: number, reason: DjKeyAnalysis['reason'], confidence = 0): DjKeyAnalysis {
    return { musicalKey: null, camelotKey: null, chroma: new Array<number>(12).fill(0), confidence, analysedSeconds, reason };
}

/** In-place iterative radix-2 Cooley-Tukey FFT on real input (imaginary zero). */
function fftPower(re: Float64Array, im: Float64Array) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            const tr = re[i]; re[i] = re[j]; re[j] = tr;
            const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const angle = -2 * Math.PI / len;
        const wr = Math.cos(angle), wi = Math.sin(angle);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len >> 1; k++) {
                const ur = re[i + k], ui = im[i + k];
                const vr = re[i + k + (len >> 1)] * cr - im[i + k + (len >> 1)] * ci;
                const vi = re[i + k + (len >> 1)] * ci + im[i + k + (len >> 1)] * cr;
                re[i + k] = ur + vr;
                im[i + k] = ui + vi;
                re[i + k + (len >> 1)] = ur - vr;
                im[i + k + (len >> 1)] = ui - vi;
                const ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
        }
    }
    for (let i = 0; i < n; i++) re[i] = re[i] * re[i] + im[i] * im[i];
}

function spectrumAt(power: Float64Array, hz: number, sampleRate: number) {
    const bin = hz * power.length / sampleRate;
    const i = Math.floor(bin);
    if (i < 0 || i >= power.length - 1) return 0;
    const frac = bin - i;
    return (power[i] * (1 - frac) + power[i + 1] * frac) / power.length;
}

/**
 * DJ4.44: 12-bin chroma key detection from decoded PCM. Uses Hann-windowed FFT,
 * 3-harmonic pitch-class folding (C2..C6) and Krumhansl correlation with a
 * bass-root / minor-lean tie-break. Tuned on the 10-key CC0 crate-probe set.
 */
export function analyseDjChromaKey(channels: readonly Float32Array[], sampleRate: number): DjKeyAnalysis {
    if (channels.length < 1 || channels.length > 2 || !Number.isFinite(sampleRate) || sampleRate < 1000 || sampleRate > 96_000) {
        return emptyKey(0, 'too_short');
    }
    const frames = Math.min(Math.floor(sampleRate * DJ_ANALYSIS_MAX_SECONDS), ...channels.map(channel => channel.length));
    const analysedSeconds = frames / sampleRate;
    if (analysedSeconds < 4) return emptyKey(analysedSeconds, 'too_short');

    const re = new Float64Array(CHROMA_FFT);
    const im = new Float64Array(CHROMA_FFT);
    const window = new Float64Array(CHROMA_FFT);
    for (let i = 0; i < CHROMA_FFT; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (CHROMA_FFT - 1));
    const chroma = new Float64Array(12);
    const bass = new Float64Array(12);
    let totalWeight = 0;
    let peak = 0;
    for (let start = 0; start + CHROMA_FFT <= frames; start += CHROMA_HOP) {
        let rms = 0;
        for (let i = 0; i < CHROMA_FFT; i++) {
            let sample = 0;
            for (let c = 0; c < channels.length; c++) sample += (channels[c][start + i] || 0) / channels.length;
            re[i] = sample * window[i];
            im[i] = 0;
            rms += sample * sample;
        }
        peak = Math.max(peak, Math.sqrt(rms / CHROMA_FFT));
        fftPower(re, im);
        for (let midi = 36; midi <= 84; midi++) {
            const fundamental = 440 * 2 ** ((midi - 69) / 12);
            if (fundamental < CHROMA_MIN_HZ || fundamental * 2.9 >= sampleRate / 2) continue;
            const energy = spectrumAt(re, fundamental, sampleRate)
                + 0.5 * spectrumAt(re, fundamental * 2, sampleRate)
                + 0.25 * spectrumAt(re, fundamental * 3, sampleRate);
            const pitch = midi % 12;
            chroma[pitch] += energy;
            if (midi < 52) bass[pitch] += energy;
        }
        totalWeight += 1;
    }
    if (peak < 0.0001 || totalWeight === 0) return emptyKey(analysedSeconds, 'silence');
    const sum = chroma.reduce((a, b) => a + b, 0);
    if (sum <= 0) return emptyKey(analysedSeconds, 'weak');
    const heard = Array.from(chroma, v => v / sum);
    const active = heard.filter(v => v > 0.02).length;
    const bassSum = bass.reduce((a, b) => a + b, 0) || 1;
    const heardCentred = heard.map(v => v - 1 / 12);
    const heardNorm = Math.hypot(...heardCentred) || 1;

    let bestIndex = -1;
    let bestScore = -Infinity;
    let bestCorrelation = 0;
    for (let i = 0; i < KEY_CANDIDATES.length; i++) {
        const candidate = KEY_CANDIDATES[i];
        const correlation = candidate.profile.reduce((acc, p, pitch) => acc + p * (heardCentred[pitch] / heardNorm), 0);
        const score = correlation - 0.35 * (1 - heard[candidate.root]) + 0.06 * bass[candidate.root] / bassSum + (candidate.isMinor ? 0.015 : 0);
        if (score > bestScore) {
            bestScore = score;
            bestCorrelation = correlation;
            bestIndex = i;
        }
    }
    // Need real pitch-class convergence, not a flat broadband spectrum.
    const entropy = -heard.reduce((acc, v) => acc + (v > 0 ? v * Math.log2(v) : 0), 0);
    if (active < 4 || bestCorrelation < 0.24 || entropy > 3.42) {
        return emptyKey(analysedSeconds, 'weak', Math.max(0, Math.min(1, bestCorrelation)));
    }
    const best = KEY_CANDIDATES[bestIndex];
    return {
        musicalKey: best.musicalKey,
        camelotKey: best.camelotKey,
        chroma: heard.map(v => Math.round(v * 1_000_000) / 1_000_000),
        confidence: Math.round(Math.max(0, Math.min(1, bestCorrelation)) * 1000) / 1000,
        analysedSeconds,
        reason: 'ready',
    };
}

/** Combined pulse + key analysis used by the worker when the caller asks for both. */
export function analyseDjAudio(channels: readonly Float32Array[], sampleRate: number): DjAnalysisResult {
    return { pulse: analyseDjPulse(channels, sampleRate), key: analyseDjChromaKey(channels, sampleRate) };
}
