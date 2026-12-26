/** All display coordinates refer to the edited clip's source seconds. */
export interface VoiceDisplayAnalysis {
    columns: number;
    bins: number;
    nyquist: number;
    spectrum: Uint8Array;
    formants: Float32Array;
    peaks: Float32Array;
}

const FFT_SIZE = 512;
const BINS = FFT_SIZE / 2;
const ORDER = 14;

function fft(real: Float64Array, imag: Float64Array) {
    for (let i = 1, j = 0; i < real.length; i++) {
        let bit = real.length >> 1;
        while (j & bit) { j ^= bit; bit >>= 1; }
        j ^= bit;
        if (i < j) [real[i], real[j]] = [real[j], real[i]];
    }
    for (let length = 2; length <= real.length; length *= 2) {
        const step = -2 * Math.PI / length;
        for (let k = 0; k < length / 2; k++) {
            const cos = Math.cos(step * k), sin = Math.sin(step * k);
            for (let i = k; i < real.length; i += length) {
                const j = i + length / 2;
                const re = cos * real[j] - sin * imag[j];
                const im = sin * real[j] + cos * imag[j];
                real[j] = real[i] - re;
                imag[j] = imag[i] - im;
                real[i] += re;
                imag[i] += im;
            }
        }
    }
}

/** YIN-style voicing gate. Flat frication/noise has insufficient periodicity. */
function isVoiced(frame: Float64Array, rate: number) {
    const span = Math.floor(frame.length / 2);
    const first = Math.floor(rate / 500), last = Math.min(span - 1, Math.ceil(rate / 65));
    let total = 0;
    for (let lag = 1; lag <= last; lag++) {
        let difference = 0;
        for (let i = 0; i < span; i += 2) {
            const delta = frame[i] - frame[i + lag];
            difference += delta * delta;
        }
        total += difference;
        if (lag >= first && total > 1e-8 && difference * lag / total < 0.16) return true;
    }
    return false;
}

// Fit an all-pole vocal tract estimate using Levinson–Durbin recursion.
// Peaks are drawn only for voiced frames with separately resolved resonances.
function estimateFormants(frame: Float64Array, rate: number, output: Float32Array, offset: number) {
    if (!isVoiced(frame, rate)) return;
    const signal = new Float64Array(frame.length);
    for (let i = 1; i < frame.length; i++) {
        const hamming = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (frame.length - 1));
        signal[i] = (frame[i] - 0.96 * frame[i - 1]) * hamming;
    }
    const r = new Float64Array(ORDER + 1);
    for (let lag = 0; lag <= ORDER; lag++) {
        for (let i = lag; i < signal.length; i++) r[lag] += signal[i] * signal[i - lag];
    }
    let coefficients = new Float64Array(ORDER + 1);
    let residual = r[0] * 1.00001;
    coefficients[0] = 1;
    for (let order = 1; order <= ORDER; order++) {
        let sum = r[order];
        for (let i = 1; i < order; i++) sum += coefficients[i] * r[order - i];
        const reflection = -sum / residual;
        if (!Number.isFinite(reflection) || Math.abs(reflection) >= 1) return;
        const next = coefficients.slice();
        next[order] = reflection;
        for (let i = 1; i < order; i++) next[i] += reflection * coefficients[order - i];
        coefficients = next;
        residual *= 1 - reflection * reflection;
    }
    let previous = 0, before = 0, found = 0, lastFrequency = 0;
    for (let hz = 100; hz <= Math.min(4200, rate / 2 - 30); hz += 25) {
        let re = 0, im = 0;
        const omega = Math.PI * 2 * hz / rate;
        for (let j = 0; j < coefficients.length; j++) {
            re += coefficients[j] * Math.cos(j * omega);
            im -= coefficients[j] * Math.sin(j * omega);
        }
        const power = 1 / (re * re + im * im + 1e-12);
        const peak = hz - 25;
        if (previous > before && previous > power && peak > 200 && peak - lastFrequency > 240) {
            if (found === 0 && peak > 1150) return;
            output[offset + found++] = peak;
            lastFrequency = peak;
            if (found === 3) return;
        }
        before = previous;
        previous = power;
    }
}

export function analyzeVoiceDisplay(samples: Float32Array, rate: number): VoiceDisplayAnalysis {
    // An intentionally bounded overview for long takes. WaveSurfer retains the
    // underlying waveform at its full display decode rate at every zoom.
    const columns = Math.max(1, Math.min(4096, Math.ceil(samples.length / (rate * 0.014))));
    const spectrum = new Uint8Array(columns * BINS);
    const formants = new Float32Array(columns * 3);
    const peaks = new Float32Array(160);
    const real = new Float64Array(FFT_SIZE), imag = new Float64Array(FFT_SIZE);
    const frame = new Float64Array(FFT_SIZE);
    const hann = Float64Array.from(frame, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * 2 * i / (FFT_SIZE - 1)));
    for (let i = 0; i < samples.length; i++) {
        const bucket = Math.floor(i / samples.length * peaks.length);
        peaks[bucket] = Math.max(peaks[bucket], Math.abs(samples[i]));
    }
    for (let column = 0; column < columns; column++) {
        const start = Math.floor((column + 0.5) * samples.length / columns) - FFT_SIZE / 2;
        let energy = 0;
        for (let i = 0; i < FFT_SIZE; i++) {
            frame[i] = samples[start + i] ?? 0;
            energy += frame[i] ** 2;
            real[i] = frame[i] * hann[i];
        }
        if (energy / FFT_SIZE < 1e-8) continue;
        imag.fill(0);
        fft(real, imag);
        for (let bin = 0; bin < BINS; bin++) {
            const magnitude = 4 * Math.hypot(real[bin], imag[bin]) / FFT_SIZE;
            const db = 20 * Math.log10(Math.max(1e-8, magnitude));
            spectrum[column * BINS + bin] = Math.round(255 * Math.max(0, Math.min(1, (db + 75) / 75)));
        }
        if (energy / FFT_SIZE > 0.000022) estimateFormants(frame, rate, formants, column * 3);
    }
    return { columns, bins: BINS, nyquist: rate / 2, spectrum, formants, peaks };
}
