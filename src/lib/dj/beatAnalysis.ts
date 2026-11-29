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
