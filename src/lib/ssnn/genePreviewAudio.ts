const PREVIEW_RMS = 0.095;

export function normalizeSsnnAudition(samples: Float32Array<ArrayBufferLike>) {
    let power = 0;
    let peak = 0;
    for (const sample of samples) {
        power += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
    }
    const rms = Math.sqrt(power / Math.max(1, samples.length));
    return Math.min(PREVIEW_RMS / Math.max(rms, 0.0001), 0.9 / Math.max(peak, 0.0001), 4);
}

export function decodeSsnnReference(data: ArrayBuffer) {
    // Decoding a file does not open an output device or request audio playback.
    return new OfflineAudioContext(1, 1, 32000).decodeAudioData(data);
}

export function startSsnnAudition(
    context: AudioContext, samples: Float32Array<ArrayBufferLike>, sampleRate: number, onEnded?: () => void,
) {
    const buffer = context.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    const level = context.createGain();
    level.gain.value = normalizeSsnnAudition(samples);
    source.buffer = buffer;
    source.connect(level);
    level.connect(context.destination);
    source.onended = () => {
        source.disconnect();
        level.disconnect();
        onEnded?.();
    };
    source.start();
    return source;
}
