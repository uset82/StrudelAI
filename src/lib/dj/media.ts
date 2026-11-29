export const DJ_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DJ_MAX_DECODED_BYTES = 112 * 1024 * 1024;
export const DJ_LIBRARY_MAX_BYTES = 256 * 1024 * 1024;
export const DJ_MAX_DURATION_SECONDS = 10 * 60;
export const DJ_FILE_DECODE_SAMPLE_RATE = 44_100;
export const DJ_FILE_ACCEPT = 'audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac';

export type DjFileOrigin =
    | { kind: 'cc0-demo'; artist: string; sourcePage: string; license: 'CC0-1.0' }
    | { kind: 'local'; permission: 'user-confirmed-mix'; catalogId?: string };

export function validateDjLocalFile(file: Pick<File, 'name' | 'size' | 'type'>, allowedToMix: boolean) {
    if (!allowedToMix) return 'Confirm that you have permission to mix this recording.';
    if (!Number.isFinite(file.size) || file.size <= 0) return 'The file is empty.';
    if (file.size > DJ_MAX_FILE_BYTES) return 'Choose an audio file up to 50 MiB.';
    if ((!file.type.startsWith('audio/') && file.type !== '' && file.type !== 'application/octet-stream' && file.type !== 'application/ogg')
        || !/\.(?:mp3|wav|flac|ogg|opus|m4a|aac)$/i.test(file.name)) {
        return 'Choose a supported audio file: MP3, WAV, FLAC, Ogg/Opus, M4A or AAC.';
    }
    return null;
}

export function hasDjAudioFileSignature(header: Uint8Array) {
    if (header.length < 12) return false;
    const text = (start: number, end: number) => String.fromCharCode(...header.subarray(start, end));
    const tag = text(0, 4);
    return (['RIFF', 'RIFX', 'RF64'].includes(tag) && text(8, 12) === 'WAVE') ||
        tag === 'fLaC' || tag === 'OggS' ||
        text(0, 3) === 'ID3' || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) ||
        text(4, 8) === 'ftyp';
}

export function djPcmBytes(buffer: Pick<AudioBuffer, 'length' | 'numberOfChannels'>) {
    return buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
}

export function validateDjDecodedAudio(buffer: Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'duration'>, libraryBytes: number) {
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.length <= 0) return 'This recording contains no playable audio.';
    if (buffer.duration > DJ_MAX_DURATION_SECONDS) return 'This recording is longer than 10 minutes.';
    if (buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2) return 'Choose a mono or stereo recording.';
    const bytes = djPcmBytes(buffer);
    if (bytes > DJ_MAX_DECODED_BYTES) return 'This recording is too large to decode for a deck. Try a shorter file.';
    if (libraryBytes + bytes > DJ_LIBRARY_MAX_BYTES) return 'The DJ library is out of audio memory. Remove an unused local recording first.';
    return null;
}

export function djWaveformPeaks(buffer: Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'getChannelData'>, requestedBins = 48): number[] {
    const bins = Math.min(buffer.length, Math.max(1, Math.min(512, Math.trunc(requestedBins))));
    if (!Number.isFinite(bins) || bins < 1) return [];
    const result = new Array<number>(bins).fill(0);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const pcm = buffer.getChannelData(channel);
        for (let bin = 0; bin < bins; bin++) {
            const start = Math.floor(bin * buffer.length / bins);
            const end = Math.floor((bin + 1) * buffer.length / bins);
            let peak = result[bin];
            for (let i = start; i < end; i++) {
                const magnitude = Math.abs(pcm[i]);
                if (Number.isFinite(magnitude) && magnitude > peak) peak = magnitude;
            }
            result[bin] = Math.min(1, peak);
        }
    }
    return result;
}
