import type { SsnnGeneKind } from './genes';

export const SSNN_REFERENCE_MAX_SECONDS = 2;
export const SSNN_FIT_SAMPLE_RATE = 22050;
const ENVELOPE_HOP = Math.round(SSNN_FIT_SAMPLE_RATE * 0.004);

export interface SsnnReferenceAnalysis {
    kind: SsnnGeneKind;
    duration: number;
    peak: number;
    rms: number;
    centroid: number;
    attackMs: number;
    decayMs: number;
    pitchHz: number | null;
    pitchConfidence: number;
}

export const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

function cleanAndResample(input: Float32Array, rate: number) {
    if (!(input instanceof Float32Array) || !Number.isFinite(rate) || rate < 8000 || rate > 192000) {
        throw new Error('This reference audio has an unsupported format.');
    }
    if (input.length < Math.round(rate * 0.03)) {
        throw new Error('Select at least 30 ms of audio.');
    }
    if (input.length > Math.round(rate * SSNN_REFERENCE_MAX_SECONDS) + 1) {
        throw new Error('Select at most two seconds of audio.');
    }
    let offset = 0;
    for (const sample of input) {
        if (!Number.isFinite(sample)) throw new Error('This reference contains invalid samples.');
        offset += sample;
    }
    const dc = offset / input.length;
    const stride = rate / SSNN_FIT_SAMPLE_RATE;
    const output = new Float32Array(Math.max(1, Math.round(input.length / stride)));
    for (let i = 0; i < output.length; i++) {
        const start = i * stride;
        const index = Math.floor(start);
        if (stride <= 1) {
            const next = input[Math.min(index + 1, input.length - 1)];
            output[i] = input[index] + (next - input[index]) * (start - index) - dc;
            continue;
        }
        // Average each source interval before decimating to suppress foldover.
        const end = Math.min(start + stride, input.length);
        let sum = 0;
        for (let j = index; j < end; j++) {
            sum += input[j] * (Math.min(j + 1, end) - Math.max(j, start));
        }
        output[i] = sum / (end - start) - dc;
    }
    return output;
}

function readEnvelope(samples: Float32Array) {
    const values = new Float32Array(Math.ceil(samples.length / ENVELOPE_HOP));
    let peak = 0;
    let peakFrame = 0;
    let total = 0;
    for (let frame = 0; frame < values.length; frame++) {
        const start = frame * ENVELOPE_HOP;
        const end = Math.min(start + ENVELOPE_HOP, samples.length);
        let power = 0;
        for (let index = start; index < end; index++) power += samples[index] ** 2;
        total += power;
        const rms = Math.sqrt(power / (end - start));
        values[frame] = rms;
        if (rms > peak) {
            peak = rms;
            peakFrame = frame;
        }
    }
    if (peak > 0) for (let frame = 0; frame < values.length; frame++) values[frame] /= peak;
    const onset = Math.max(0, values.findIndex(level => level >= 0.035));
    const attack = Math.max(0, values.findIndex(level => level >= 0.85) - onset);
    let tail = peakFrame;
    for (let frame = peakFrame; frame < values.length; frame++) {
        if (values[frame] >= 0.18) tail = frame;
    }
    const msPerFrame = ENVELOPE_HOP * 1000 / SSNN_FIT_SAMPLE_RATE;
    return {
        values, onset, peak,
        rms: Math.sqrt(total / samples.length),
        attackMs: attack * msPerFrame,
        decayMs: (tail - peakFrame) * msPerFrame,
    };
}

interface Pitch {
    hz: number;
    confidence: number;
}

/** A normalized difference curve favors the first strong period over octave multiples. */
function readPitchWindow(samples: Float32Array, seconds: number, width = 0.12, expectedHz?: number): Pitch | null {
    const stride = 3;
    const rate = SSNN_FIT_SAMPLE_RATE / stride;
    const start = Math.floor(Math.max(0, seconds) * SSNN_FIT_SAMPLE_RATE);
    const size = Math.min(Math.floor(width * rate), Math.floor((samples.length - start) / stride));
    const minLag = Math.max(2, Math.floor(rate / Math.min(3400, expectedHz ? expectedHz * 2.2 : 3400)));
    const maxLag = Math.min(Math.floor(size / 2), Math.ceil(rate / Math.max(24, expectedHz ? expectedHz / 2.2 : 24)));
    if (maxLag < minLag + 2) return null;
    const frame = new Float32Array(size);
    for (let i = 0; i < size; i++) {
        const offset = start + i * stride;
        frame[i] = (samples[offset] + samples[offset + 1] + samples[offset + 2]) / 3;
    }
    const difference = new Float32Array(maxLag + 1);
    const sizeForAllLags = size - maxLag;
    let totalDifference = 0;
    for (let lag = 1; lag <= maxLag; lag++) {
        let sum = 0;
        for (let index = 0; index < sizeForAllLags; index++) sum += (frame[index] - frame[index + lag]) ** 2;
        totalDifference += sum;
        difference[lag] = totalDifference > 1e-10 ? sum * lag / totalDifference : 1;
    }
    let selected = -1;
    let lowest = 1;
    for (let lag = minLag; lag < maxLag; lag++) {
        if (difference[lag] < lowest) {
            selected = lag;
            lowest = difference[lag];
        }
        if (difference[lag] < 0.18) {
            while (lag + 1 < maxLag && difference[lag + 1] < difference[lag]) lag++;
            selected = lag;
            lowest = difference[lag];
            break;
        }
    }
    if (selected < 0 || lowest > 0.40) return null;
    const previous = difference[selected - 1];
    const next = difference[selected + 1];
    const curvature = previous - 2 * lowest + next;
    const correction = curvature > 1e-8 ? Math.max(-0.5, Math.min(0.5, (previous - next) / (2 * curvature))) : 0;
    return { hz: rate / (selected + correction), confidence: clampUnit(1 - lowest) };
}

function pitchAgreement(first: Pitch, second: Pitch) {
    return Math.abs(Math.log2(first.hz / second.hz)) < 0.06;
}

function measureReferencePitch(samples: Float32Array, duration: number) {
    const estimates = [0.02, duration * 0.26, duration * 0.48]
        .map(start => readPitchWindow(samples, start))
        .filter((pitch): pitch is Pitch => pitch !== null);
    if (!estimates.length) return null;
    const best = estimates.reduce((chosen, estimate) =>
        estimate.confidence > chosen.confidence ? estimate : chosen);
    const aligned = estimates.filter(estimate => pitchAgreement(best, estimate));
    const confidence = best.confidence * (0.55 + 0.45 * aligned.length / estimates.length);
    return { hz: aligned.reduce((total, pitch) => total + pitch.hz, 0) / aligned.length, confidence };
}

const SPECTRAL_BANDS = 30;
const MIN_BAND_HZ = 32;
const MAX_BAND_HZ = SSNN_FIT_SAMPLE_RATE / 2;
const logBandSpan = Math.log(MAX_BAND_HZ / MIN_BAND_HZ);

function createSpectrumMeasure(size: number) {
    const real = new Float64Array(size);
    const imaginary = new Float64Array(size);
    const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
    const binBands = Array.from({ length: size / 2 }, (_, index) => {
        const hz = index * SSNN_FIT_SAMPLE_RATE / size;
        return (SPECTRAL_BANDS - 1) * clampUnit(Math.log(Math.max(MIN_BAND_HZ, hz) / MIN_BAND_HZ) / logBandSpan);
    });
    return (samples: Float32Array, center: number) => {
        imaginary.fill(0);
        const offset = Math.round(center * SSNN_FIT_SAMPLE_RATE) - size / 2;
        for (let i = 0, reverse = 0; i < size; i++) {
            real[reverse] = (samples[offset + i] ?? 0) * window[i];
            let bit = size >> 1;
            while (reverse & bit) {
                reverse ^= bit;
                bit >>= 1;
            }
            reverse ^= bit;
        }
        for (let span = 2; span <= size; span *= 2) {
            const half = span / 2;
            const theta = -2 * Math.PI / span;
            const stepReal = Math.cos(theta);
            const stepImaginary = Math.sin(theta);
            for (let base = 0; base < size; base += span) {
                let phaseReal = 1;
                let phaseImaginary = 0;
                for (let lower = base; lower < base + half; lower++) {
                    const upper = lower + half;
                    const re = real[upper] * phaseReal - imaginary[upper] * phaseImaginary;
                    const im = real[upper] * phaseImaginary + imaginary[upper] * phaseReal;
                    real[upper] = real[lower] - re;
                    imaginary[upper] = imaginary[lower] - im;
                    real[lower] += re;
                    imaginary[lower] += im;
                    const next = phaseReal * stepReal - phaseImaginary * stepImaginary;
                    phaseImaginary = phaseReal * stepImaginary + phaseImaginary * stepReal;
                    phaseReal = next;
                }
            }
        }
        const bands = new Float64Array(SPECTRAL_BANDS);
        let energy = 0;
        let centroid = 0;
        for (let bin = 1; bin < size / 2; bin++) {
            const power = real[bin] ** 2 + imaginary[bin] ** 2;
            const band = binBands[bin];
            const lower = Math.floor(band);
            const fraction = band - lower;
            bands[lower] += (1 - fraction) * power;
            if (lower + 1 < bands.length) bands[lower + 1] += fraction * power;
            energy += power;
            centroid += power * bin * SSNN_FIT_SAMPLE_RATE / size;
        }
        let total = 0;
        for (let i = 0; i < bands.length; i++) {
            bands[i] = bands[i] ** 0.72;
            total += bands[i];
        }
        if (total > 0) {
            for (let i = 0; i < bands.length; i++) bands[i] = Math.sqrt(bands[i] / total);
        }
        return { bands, energy, centroid: energy > 0 ? centroid / energy : 0 };
    };
}

interface Similarity {
    spectral: number;
    envelope: number;
    pitch: number | null;
}

function envelopeSimilarity(target: ReturnType<typeof readEnvelope>, candidate: ReturnType<typeof readEnvelope>) {
    if (candidate.peak < 1e-5) return 0;
    let error = 0;
    let weight = 0;
    for (let i = 0; i < target.values.length; i++) {
        const expected = Math.sqrt(target.values[i]);
        const actual = Math.sqrt(candidate.values[i] ?? 0);
        const importance = 0.18 + Math.max(expected, actual);
        error += importance * Math.abs(expected - actual);
        weight += importance;
    }
    const attackError = Math.abs(Math.log((1 + target.attackMs) / (1 + candidate.attackMs))) / 3;
    const decayError = Math.abs(Math.log((12 + target.decayMs) / (12 + candidate.decayMs))) / 3;
    return clampUnit(1 - 0.84 * error / weight - 0.08 * clampUnit(attackError) - 0.08 * clampUnit(decayError));
}

export function prepareSsnnReference(input: Float32Array, sampleRate: number, kind: SsnnGeneKind) {
    const pcm = cleanAndResample(input, sampleRate);
    let peak = 0;
    for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
    const untrimmed = readEnvelope(pcm);
    if (peak < 1e-4 || untrimmed.rms < 1e-5) throw new Error('The selected audio is silent.');

    const samples = pcm.subarray(untrimmed.onset * ENVELOPE_HOP);
    const duration = samples.length / SSNN_FIT_SAMPLE_RATE;
    const envelope = readEnvelope(samples);
    const measureShort = createSpectrumMeasure(256);
    const measureLong = createSpectrumMeasure(2048);
    const windows = [
        { center: Math.min(0.009, duration * 0.12), measure: measureShort },
        { center: Math.min(0.027, duration * 0.26), measure: measureShort },
        { center: Math.min(0.054, duration * 0.40), measure: measureShort },
        { center: Math.min(0.063, duration * 0.45), measure: measureLong },
        { center: duration * 0.48, measure: measureLong },
        { center: duration * 0.78, measure: measureLong },
    ].map(({ center, measure }, i) => {
        const reference = measure(samples, center);
        const frame = Math.min(envelope.values.length - 1, Math.floor(center * SSNN_FIT_SAMPLE_RATE / ENVELOPE_HOP));
        const weight = Math.sqrt(envelope.values[frame]) * (i < 3 ? (kind === 'drum' ? 1.15 : 0.7) : 1.2);
        return { center, measure, reference, weight };
    });
    const pitch = kind === 'pitched' ? measureReferencePitch(samples, duration) : null;
    const bodyPitch = kind === 'drum' ? readPitchWindow(samples, Math.min(0.04, duration * 0.2), 0.09) : pitch;
    const attackPitch = kind === 'drum' ? readPitchWindow(samples, 0, 0.045) : null;
    const weight = windows.reduce((sum, window) => sum + window.weight, 0) || 1;
    const analysis: SsnnReferenceAnalysis = {
        kind, duration: input.length / sampleRate, peak, rms: envelope.rms,
        centroid: windows.reduce((sum, window) => sum + window.reference.centroid * window.weight, 0) / weight,
        attackMs: envelope.attackMs,
        decayMs: envelope.decayMs,
        pitchHz: pitch && pitch.confidence >= 0.7 ? pitch.hz : null,
        pitchConfidence: pitch?.confidence ?? 0,
    };

    function compare(candidate: Float32Array, rootHz?: number): Similarity {
        let distance = 0;
        for (const window of windows) {
            if (window.weight <= 1e-5) continue;
            const candidateSpectrum = window.measure(candidate, window.center);
            let sum = 0;
            for (let band = 0; band < SPECTRAL_BANDS; band++) {
                sum += (window.reference.bands[band] - candidateSpectrum.bands[band]) ** 2;
            }
            distance += window.weight * Math.sqrt(sum * 0.5);
        }
        const candidateEnvelope = readEnvelope(candidate);
        let pitchScore: number | null = null;
        if (kind === 'pitched' && rootHz) {
            const active = Math.min(0.06, Math.max(0.012, duration * 0.14));
            const measured = readPitchWindow(candidate, active, 0.12, rootHz);
            const octaves = measured ? Math.abs(Math.log2(measured.hz / rootHz)) : 1;
            pitchScore = measured ? Math.exp(-9 * octaves) * (0.85 + 0.15 * measured.confidence) : 0;
        }
        return { spectral: clampUnit(1 - distance / weight), envelope: envelopeSimilarity(envelope, candidateEnvelope), pitch: pitchScore };
    }

    let zeroCrossings = 0;
    for (let i = 1; i < samples.length; i++) if ((samples[i] >= 0) !== (samples[i - 1] >= 0)) zeroCrossings++;
    return {
        comparisonSeconds: duration,
        analysis,
        sustain: envelope.values[Math.round((envelope.values.length - 1) * 0.49)] ?? 0,
        zeroCrossingRate: zeroCrossings / samples.length,
        bodyPitch,
        attackPitch,
        compare,
    };
}

export function analyzeSsnnReference(samples: Float32Array, sampleRate: number, kind: SsnnGeneKind) {
    return prepareSsnnReference(samples, sampleRate, kind).analysis;
}
