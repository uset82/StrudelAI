import { decodeSsnnReference } from './genePreviewAudio';
import { SSNN_TRIM_MIN_SECONDS } from './referenceTrim';

const MAX_CLIP_SECONDS = 12;
const WAV_SCAN_BYTES = 2 * 1024 * 1024;
const MAX_NATIVE_BYTES = 128 * 1024 * 1024;
const MAX_DECODED_BYTES = 192 * 1024 * 1024;
const MAX_NATIVE_SECONDS = 15 * 60;
const MAX_ACTIVITY_BINS = 360_000;
const WAVEFORM_BINS = 640;
const NATIVE_LIMIT_MESSAGE = 'This recording is too large to decode in the browser. Open it as an uncompressed WAV to trim it here.';

export type SsnnAudioReference = {
    name: string;
    duration: number;
    peaks: Float32Array;
    activity: Float32Array;
    activityStep: number;
    readClip(start: number, end: number): Promise<{ samples: Float32Array; sampleRate: number }>;
};

type Samples = (frame: number, channel: number) => number;
type WaveFormat = {
    sampleRate: number;
    channels: number;
    frameBytes: number;
    makeReader(view: DataView): Samples;
};
type WaveSource = WaveFormat & { dataStart: number; frames: number };

function readFourCC(view: DataView, offset: number) {
    return String.fromCharCode(...Array.from({ length: 4 }, (_, index) => view.getUint8(offset + index)));
}

function boundedSample(value: number) {
    return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

function decodeWaveFormat(view: DataView): WaveFormat | undefined {
    if (view.byteLength < 16) return;
    let encoding = view.getUint16(0, true);
    const channels = view.getUint16(2, true);
    const sampleRate = view.getUint32(4, true);
    const frameBytes = view.getUint16(12, true);
    const bits = view.getUint16(14, true);
    if (encoding === 0xfffe && view.byteLength >= 40 && view.getUint16(16, true) >= 22) {
        const waveSubtypeGuid = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
        if (!waveSubtypeGuid.every((byte, index) => view.getUint8(26 + index) === byte)) return;
        encoding = view.getUint16(24, true);
    }
    const bytes = bits / 8;
    if (channels < 1 || channels > 32 || sampleRate < 8000 || sampleRate > 384_000 || frameBytes !== bytes * channels) return;

    let read: (view: DataView, offset: number) => number;
    if (encoding === 1 && bits === 8) read = (data, at) => (data.getUint8(at) - 128) / 128;
    else if (encoding === 1 && bits === 16) read = (data, at) => data.getInt16(at, true) / 32768;
    else if (encoding === 1 && bits === 24) read = (data, at) => (
        (data.getUint16(at, true) | (data.getInt8(at + 2) << 16)) / 8388608
    );
    else if (encoding === 1 && bits === 32) read = (data, at) => data.getInt32(at, true) / 2147483648;
    else if (encoding === 3 && bits === 32) read = (data, at) => boundedSample(data.getFloat32(at, true));
    else if (encoding === 3 && bits === 64) read = (data, at) => boundedSample(data.getFloat64(at, true));
    else return;

    return { sampleRate, channels, frameBytes, makeReader: data => (frame, channel) => read(data, frame * frameBytes + channel * bytes) };
}

async function readWaveSource(file: File, signal?: AbortSignal): Promise<WaveSource | undefined> {
    const header = new DataView(await file.slice(0, 12).arrayBuffer());
    if (header.byteLength < 12 || readFourCC(header, 0) !== 'RIFF' || readFourCC(header, 8) !== 'WAVE') return;
    const limit = Math.min(file.size, header.getUint32(4, true) + 8);
    let format: WaveFormat | undefined;
    let dataStart = 0;
    let dataBytes = 0;
    for (let offset = 12; offset + 8 <= limit;) {
        signal?.throwIfAborted();
        const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer());
        const id = readFourCC(chunk, 0);
        const size = chunk.getUint32(4, true);
        const content = offset + 8;
        if (content + size > limit) throw new Error('This audio file could not be opened because its WAV data is incomplete.');
        if (id === 'fmt ') {
            format = decodeWaveFormat(new DataView(await file.slice(content, content + Math.min(size, 40)).arrayBuffer()));
            if (!format) return;
        } else if (id === 'data' && !dataStart) {
            dataStart = content;
            dataBytes = size;
        }
        if (format && dataStart) return { ...format, dataStart, frames: Math.floor(dataBytes / format.frameBytes) };
        offset = content + size + (size % 2);
    }
}

function createEnvelope(frames: number, sampleRate: number, channels: number) {
    const activityFrames = Math.max(Math.round(sampleRate * 0.01), Math.ceil(frames / MAX_ACTIVITY_BINS));
    const activity = new Float32Array(Math.ceil(frames / activityFrames));
    const counts = new Uint32Array(activity.length);
    const stride = Math.max(1, Math.floor(sampleRate / 6000));
    const peaks = new Float32Array(Math.min(WAVEFORM_BINS, Math.ceil(frames / stride)));

    function add(read: Samples, offset: number, length: number) {
        const first = (stride - offset % stride) % stride;
        for (let step = first; step < length; step += stride) {
            // Rotate the sampled phase so the scan cannot repeatedly land on the same zero crossing.
            const phase = Math.floor((offset + step) / stride) % stride;
            const frame = Math.min(length - 1, step + phase);
            let amplitude = Math.abs(read(frame, 0));
            for (let channel = 1; channel < channels; channel++) amplitude = Math.max(amplitude, Math.abs(read(frame, channel)));
            const position = offset + frame;
            const bin = Math.floor(position / activityFrames);
            activity[bin] += amplitude * amplitude;
            counts[bin]++;
            const overview = Math.floor(position * peaks.length / frames);
            peaks[overview] = Math.max(peaks[overview], amplitude);
        }
    }

    return {
        add,
        summarize() {
            for (let index = 0; index < activity.length; index++) activity[index] = Math.sqrt(activity[index] / Math.max(1, counts[index]));
            return { peaks, activity, activityStep: activityFrames / sampleRate };
        },
    };
}

function validateDuration(frames: number, sampleRate: number) {
    if (frames < Math.round(SSNN_TRIM_MIN_SECONDS * sampleRate)) throw new Error('The reference needs at least 30 ms of audio.');
    return frames / sampleRate;
}

function clipFrames(start: number, end: number, frames: number, sampleRate: number) {
    const duration = frames / sampleRate;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= end || start >= duration || end - start > MAX_CLIP_SECONDS) {
        throw new Error('Choose an audio region up to 12 seconds.');
    }
    // Round the requested length independently so selection never loses a frame to the start position.
    const length = Math.max(1, Math.round((Math.min(duration, end) - start) * sampleRate));
    return { first: Math.min(frames - length, Math.round(start * sampleRate)), length };
}

function mixClip(read: Samples, frames: number, channels: number, inputRate: number) {
    const stride = Math.ceil(inputRate / 96_000);
    const sampleRate = inputRate / stride;
    const samples = new Float32Array(Math.ceil(frames / stride));
    const powers = new Float64Array(channels);
    let averagePower = 0;
    const readAverage = (frame: number, channel: number) => {
        let sum = 0;
        let count = 0;
        for (; count < stride && frame + count < frames; count++) sum += read(frame + count, channel);
        return sum / count;
    };
    for (let index = 0; index < samples.length; index++) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel++) {
            const sample = readAverage(index * stride, channel);
            sum += sample;
            powers[channel] += sample * sample;
        }
        const mixed = sum / channels;
        samples[index] = mixed;
        averagePower += mixed * mixed;
    }
    let strongest = 0;
    for (let channel = 1; channel < channels; channel++) if (powers[channel] > powers[strongest]) strongest = channel;
    // Keep strongly anti-phase stereo references from vanishing in the mono matcher.
    if (averagePower * channels ** 2 < powers[strongest] * 0.08) {
        for (let index = 0; index < samples.length; index++) samples[index] = readAverage(index * stride, strongest);
    }
    return { samples, sampleRate };
}

async function openWave(file: File, wave: WaveSource, signal?: AbortSignal): Promise<SsnnAudioReference> {
    const { dataStart, frames, sampleRate, frameBytes, channels, makeReader } = wave;
    const duration = validateDuration(frames, sampleRate);
    const envelope = createEnvelope(frames, sampleRate, channels);
    const stride = Math.ceil(sampleRate / 96_000);
    const batchFrames = Math.floor(WAV_SCAN_BYTES / frameBytes / stride) * stride;
    async function readFrames(first: number, length: number, scanSignal?: AbortSignal) {
        scanSignal?.throwIfAborted();
        const start = dataStart + first * frameBytes;
        const bytes = await file.slice(start, start + length * frameBytes).arrayBuffer();
        scanSignal?.throwIfAborted();
        return makeReader(new DataView(bytes));
    }
    for (let first = 0; first < frames; first += batchFrames) {
        const length = Math.min(batchFrames, frames - first);
        envelope.add(await readFrames(first, length, signal), first, length);
    }
    return {
        name: file.name,
        duration,
        ...envelope.summarize(),
        async readClip(start, end) {
            const { first, length } = clipFrames(start, end, frames, sampleRate);
            if (length <= batchFrames) return mixClip(await readFrames(first, length), length, channels, sampleRate);
            const samples = new Float32Array(Math.ceil(length / stride));
            for (let offset = 0; offset < length; offset += batchFrames) {
                const batch = Math.min(batchFrames, length - offset);
                const mixed = mixClip(await readFrames(first + offset, batch), batch, channels, sampleRate);
                samples.set(mixed.samples, offset / stride);
            }
            return { samples, sampleRate: sampleRate / stride };
        },
    };
}

async function nativeDuration(file: File, signal?: AbortSignal) {
    if (typeof Audio !== 'function') return undefined;
    const probe = new Audio();
    const source = URL.createObjectURL(file);
    try {
        return await new Promise<number | undefined>(resolve => {
            const finish = () => {
                window.clearTimeout(timeout);
                signal?.removeEventListener('abort', finish);
                resolve(Number.isFinite(probe.duration) ? probe.duration : undefined);
            };
            const timeout = window.setTimeout(finish, 1500);
            probe.onloadedmetadata = finish;
            probe.onerror = finish;
            signal?.addEventListener('abort', finish, { once: true });
            probe.preload = 'metadata';
            probe.src = source;
        });
    } finally {
        probe.onloadedmetadata = null;
        probe.onerror = null;
        probe.removeAttribute('src');
        probe.load();
        URL.revokeObjectURL(source);
    }
}

async function openDecoded(file: File, signal?: AbortSignal): Promise<SsnnAudioReference> {
    if (file.size > MAX_NATIVE_BYTES || (await nativeDuration(file, signal) ?? 0) > MAX_NATIVE_SECONDS) {
        throw new Error(NATIVE_LIMIT_MESSAGE);
    }
    signal?.throwIfAborted();
    const bytes = await file.arrayBuffer();
    signal?.throwIfAborted();
    let buffer: AudioBuffer;
    try {
        buffer = await decodeSsnnReference(bytes);
    } catch {
        throw new Error('This audio file could not be opened. Try an uncompressed WAV file.');
    }
    signal?.throwIfAborted();
    const { sampleRate, length: frames, numberOfChannels } = buffer;
    const duration = validateDuration(frames, sampleRate);
    if (duration > MAX_NATIVE_SECONDS || frames * numberOfChannels * Float32Array.BYTES_PER_ELEMENT > MAX_DECODED_BYTES) {
        throw new Error(NATIVE_LIMIT_MESSAGE);
    }
    const channels = Array.from({ length: numberOfChannels }, (_, index) => buffer.getChannelData(index));
    const read: Samples = (frame, channel) => boundedSample(channels[channel][frame]);
    const envelope = createEnvelope(frames, sampleRate, numberOfChannels);
    envelope.add(read, 0, frames);
    return {
        name: file.name,
        duration,
        ...envelope.summarize(),
        async readClip(start, end) {
            const { first, length } = clipFrames(start, end, frames, sampleRate);
            return mixClip((frame, channel) => read(first + frame, channel), length, numberOfChannels, sampleRate);
        },
    };
}

export async function openSsnnAudioReference(file: File, signal?: AbortSignal): Promise<SsnnAudioReference> {
    signal?.throwIfAborted();
    const wave = await readWaveSource(file, signal);
    return wave ? openWave(file, wave, signal) : openDecoded(file, signal);
}
