export interface PcmCapture {
    sampleRate: number;
    channels: readonly Float32Array[];
}

export const SILENCE_FLOOR_DBFS = -120;

export function amplitudeToDbfs(amplitude: number): number {
    return amplitude > 0 ? Math.max(SILENCE_FLOOR_DBFS, 20 * Math.log10(amplitude)) : SILENCE_FLOOR_DBFS;
}

export function measurePcmLevel(channels: readonly Float32Array[]) {
    let peak = 0;
    let power = 0;
    let count = 0;
    for (const channel of channels) {
        for (const sample of channel) {
            peak = Math.max(peak, Math.abs(sample));
            power += sample * sample;
        }
        count += channel.length;
    }
    const rms = count > 0 ? Math.sqrt(power / count) : 0;
    return { rms, peakDbfs: amplitudeToDbfs(peak), rmsDbfs: amplitudeToDbfs(rms) };
}

export function frequencyAtBin(bin: number, sampleRate: number, fftSize: number) {
    return bin * sampleRate / fftSize;
}

// Coherent gain for the Web Audio AnalyserNode's Blackman window. The
// one-sided amplitude adds the negative-frequency half except at DC.
export function analyserBinToDbfs(db: number, bin: number) {
    const blackmanGain = 0.42;
    return Number.isFinite(db) ? db + 20 * Math.log10((bin === 0 ? 1 : 2) / blackmanGain) : SILENCE_FLOOR_DBFS;
}

export function normalizeSpectrumDb(db: number, min: number, max: number) {
    return Math.max(0, Math.min(1, (db - min) / (max - min)));
}

function addWindowedPower(buffer: Float32Array, offset: number, power: Float64Array) {
    const size = power.length * 2;
    const real = new Float64Array(size);
    const imaginary = new Float64Array(size);
    for (let sample = 0, reverse = 0; sample < size; sample++) {
        const hann = 0.5 - 0.5 * Math.cos(2 * Math.PI * sample / size);
        real[reverse] = (buffer[offset + sample] ?? 0) * hann;
        let bit = size >> 1;
        for (; (reverse & bit) !== 0; bit >>= 1) reverse ^= bit;
        reverse ^= bit;
    }
    for (let span = 2; span <= size; span *= 2) {
        const half = span / 2;
        const angle = -2 * Math.PI / span;
        const stepReal = Math.cos(angle);
        const stepImaginary = Math.sin(angle);
        for (let base = 0; base < size; base += span) {
            let phaseReal = 1;
            let phaseImaginary = 0;
            for (let index = base; index < base + half; index++) {
                const upper = index + half;
                const rotatedReal = real[upper] * phaseReal - imaginary[upper] * phaseImaginary;
                const rotatedImaginary = real[upper] * phaseImaginary + imaginary[upper] * phaseReal;
                real[upper] = real[index] - rotatedReal;
                imaginary[upper] = imaginary[index] - rotatedImaginary;
                real[index] += rotatedReal;
                imaginary[index] += rotatedImaginary;
                const nextReal = phaseReal * stepReal - phaseImaginary * stepImaginary;
                phaseImaginary = phaseReal * stepImaginary + phaseImaginary * stepReal;
                phaseReal = nextReal;
            }
        }
    }
    for (let bin = 0; bin < power.length; bin++) {
        power[bin] += real[bin] ** 2 + imaginary[bin] ** 2;
    }
}

export function measurePcmSpectrum({ channels, sampleRate }: PcmCapture, fftSize = 4096) {
    if (!Number.isInteger(fftSize) || fftSize < 2 || (fftSize & (fftSize - 1)) !== 0) {
        throw new Error('FFT size must be a power of two.');
    }
    const power = new Float64Array(fftSize / 2);
    for (const channel of channels) {
        for (let offset = 0; offset < channel.length; offset += fftSize) {
            addWindowedPower(channel, offset, power);
        }
    }

    let total = 0;
    let centroid = 0;
    let bass = 0;
    let mid = 0;
    let high = 0;
    let peakBin = 0;
    for (let bin = 1; bin < power.length; bin++) {
        const hz = frequencyAtBin(bin, sampleRate, fftSize);
        const energy = power[bin];
        if (energy > power[peakBin] || peakBin === 0) peakBin = bin;
        total += energy;
        centroid += energy * hz;
        if (hz < 250) bass += energy;
        else if (hz < 4000) mid += energy;
        else high += energy;
    }
    return {
        peakFrequencyHz: total > 0 ? frequencyAtBin(peakBin, sampleRate, fftSize) : null,
        spectralCentroid: total > 0 ? centroid / total : 0,
        bassEnergy: total > 0 ? bass / total : 0,
        midEnergy: total > 0 ? mid / total : 0,
        highEnergy: total > 0 ? high / total : 0,
    };
}

/** CH3.02/CH3.08: decode a 16-bit PCM RIFF/WAVE capture back to float channels. */
export function decodeWavCapture(input: ArrayBuffer | Uint8Array): PcmCapture {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    if (bytes.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
        throw new Error('Not a RIFF/WAVE capture.');
    }
    let format = 0;
    let channelCount = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataBytes = 0;
    for (let offset = 12; offset + 8 <= bytes.byteLength;) {
        const chunk = tag(offset);
        const size = view.getUint32(offset + 4, true);
        if (chunk === 'fmt ' && offset + 8 + 16 <= bytes.byteLength) {
            format = view.getUint16(offset + 8, true);
            channelCount = view.getUint16(offset + 10, true);
            sampleRate = view.getUint32(offset + 12, true);
            bitsPerSample = view.getUint16(offset + 22, true);
        } else if (chunk === 'data') {
            dataOffset = offset + 8;
            dataBytes = size;
            break;
        }
        offset += 8 + size + (size & 1);
    }
    if (format !== 1 || bitsPerSample !== 16 || channelCount < 1 || channelCount > 2 || sampleRate <= 0 || dataOffset < 0) {
        throw new Error('Unsupported WAV capture: expected 1-2 channel 16-bit PCM.');
    }
    const frameSize = channelCount * 2;
    const frames = Math.floor(Math.min(dataBytes, bytes.byteLength - dataOffset) / frameSize);
    const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
    for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channelCount; channel++) {
            const sample = view.getInt16(dataOffset + frame * frameSize + channel * 2, true);
            channels[channel][frame] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
        }
    }
    return { sampleRate, channels };
}

/** CH3.08: inter-sample peak estimate using linear oversampling (4x by default). */
export function approximateTruePeakDbfs(channels: readonly Float32Array[], oversample = 4): number {
    const factor = Math.max(1, Math.min(16, Math.trunc(oversample)));
    let peak = 0;
    for (const channel of channels) {
        for (let i = 0; i < channel.length; i++) {
            const a = channel[i];
            const b = i + 1 < channel.length ? channel[i + 1] : a;
            const lo = Math.min(a, b);
            const hi = Math.max(a, b);
            peak = Math.max(peak, Math.abs(a), Math.abs(b));
            // Interpolated samples stay between a and b; take the extremum with larger magnitude.
            if (Math.abs(lo) > Math.abs(hi)) peak = Math.max(peak, Math.abs(lo));
            for (let k = 1; k < factor; k++) {
                const value = a + (b - a) * (k / factor);
                peak = Math.max(peak, Math.abs(value));
            }
        }
    }
    return amplitudeToDbfs(peak);
}

/** CH3.08: count samples at or above the clipping threshold (default -0.008 dBFS). */
export function countClippedSamples(channels: readonly Float32Array[], threshold = 0.999): number {
    let count = 0;
    for (const channel of channels) for (const sample of channel) if (Math.abs(sample) >= threshold) count++;
    return count;
}

/** CH3.08: isolated single-sample discontinuities (clicks), not musical transients. */
export function detectPcmClicks(channels: readonly Float32Array[], threshold = 0.75) {
    let clickCount = 0;
    let maxAdjacentDelta = 0;
    for (const channel of channels) {
        for (let i = 1; i < channel.length; i++) {
            const delta = Math.abs(channel[i] - channel[i - 1]);
            if (delta > maxAdjacentDelta) maxAdjacentDelta = delta;
            if (delta <= threshold) continue;
            const before = i > 1 ? Math.abs(channel[i - 1] - channel[i - 2]) : 0;
            const after = i + 1 < channel.length ? Math.abs(channel[i + 1] - channel[i]) : 0;
            if (before < delta * 0.25 && after < delta * 0.25) clickCount++;
        }
    }
    return { clickCount, maxAdjacentDelta: Number(maxAdjacentDelta.toFixed(4)) };
}

/** CH3.08: p95-to-p10 broadband envelope swing (dB) over short windows, used to compare pumping. */
export function measurePumpingDb(channels: readonly Float32Array[], sampleRate: number, windowMs = 21): number | null {
    const windowFrames = Math.max(1, Math.round(sampleRate * windowMs / 1000));
    const envelopes: number[] = [];
    for (const channel of channels) {
        for (let offset = 0; offset + windowFrames <= channel.length; offset += windowFrames) {
            let sq = 0;
            for (let i = offset; i < offset + windowFrames; i++) sq += channel[i] * channel[i];
            const rms = Math.sqrt(sq / windowFrames);
            if (rms > 1e-4) envelopes.push(rms);
        }
    }
    if (envelopes.length < 8) return null;
    const sorted = [...envelopes].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    const p10 = sorted[Math.max(0, Math.floor(sorted.length * 0.1))];
    if (!(p95 > 1e-4)) return null;
    return Number(Math.max(0, 20 * Math.log10(p95 / Math.max(p10, p95 * 1e-2))).toFixed(1));
}

export interface PcmQaReading {
    frames: number;
    sampleRate: number;
    channels: number;
    peakDbfs: number;
    rmsDbfs: number;
    approximateTruePeakDbfs: number;
    clippedSamples: number;
    clickCount: number;
    maxAdjacentDelta: number;
    pumpingDb: number | null;
}

/** CH3.08: complete dual-point QA metrics from one PCM capture. */
export function measurePcmQa(capture: PcmCapture): PcmQaReading {
    const level = measurePcmLevel(capture.channels);
    const { clickCount, maxAdjacentDelta } = detectPcmClicks(capture.channels);
    return {
        frames: capture.channels[0]?.length ?? 0,
        sampleRate: capture.sampleRate,
        channels: capture.channels.length,
        peakDbfs: level.peakDbfs,
        rmsDbfs: level.rmsDbfs,
        approximateTruePeakDbfs: approximateTruePeakDbfs(capture.channels),
        clippedSamples: countClippedSamples(capture.channels),
        clickCount,
        maxAdjacentDelta,
        pumpingDb: measurePumpingDb(capture.channels, capture.sampleRate),
    };
}

export function pcmToWav({ channels, sampleRate }: PcmCapture) {
    const frames = channels[0]?.length ?? 0;
    const frameSize = channels.length * 2;
    const bytes = new ArrayBuffer(44 + frames * frameSize);
    const wav = new DataView(bytes);
    function tag(offset: number, label: string) {
        Array.from(label).forEach((character, i) => wav.setUint8(offset + i, character.charCodeAt(0)));
    }
    tag(0, 'RIFF');
    wav.setUint32(4, bytes.byteLength - 8, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, channels.length, true);
    wav.setUint32(24, sampleRate, true);
    wav.setUint32(28, sampleRate * frameSize, true);
    wav.setUint16(32, frameSize, true);
    wav.setUint16(34, 16, true);
    tag(36, 'data');
    wav.setUint32(40, bytes.byteLength - 44, true);
    let offset = 44;
    for (let frame = 0; frame < frames; frame++) {
        for (const channel of channels) {
            const sample = Math.max(-1, Math.min(1, channel[frame] ?? 0));
            wav.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
            offset += 2;
        }
    }
    return bytes;
}
