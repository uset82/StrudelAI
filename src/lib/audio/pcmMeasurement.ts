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
