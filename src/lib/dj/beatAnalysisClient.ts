import { DJ_ANALYSIS_MAX_SECONDS, DJ_ANALYSIS_TARGET_RATE, type DjBeatAnalysis } from './beatAnalysis';

const abortError = () => new DOMException('Beat analysis was cancelled.', 'AbortError');

/** Copy at most 72 seconds of decimated PCM into a same-origin worker. No network requests. */
export async function analyseDjBeatgrid(buffer: AudioBuffer, { signal }: { signal?: AbortSignal } = {}): Promise<DjBeatAnalysis> {
    if (signal?.aborted) throw abortError();
    const stride = Math.max(1, Math.ceil(buffer.sampleRate / DJ_ANALYSIS_TARGET_RATE));
    const frames = Math.min(buffer.length, Math.floor(buffer.sampleRate * DJ_ANALYSIS_MAX_SECONDS));
    const decimated = Math.floor(frames / stride);
    const channels = Array.from({ length: Math.min(buffer.numberOfChannels, 2) }, (_, channel) => {
        const source = buffer.getChannelData(channel);
        const copy = new Float32Array(decimated);
        // Average the sample group; simple anti-aliasing, sufficient for the pulse envelope.
        for (let i = 0; i < decimated; i++) {
            let sum = 0;
            for (let j = 0; j < stride; j++) sum += source[i * stride + j];
            copy[i] = sum / stride;
        }
        return copy;
    });
    if (signal?.aborted) throw abortError();
    const worker = new Worker(new URL('./beatAnalysis.worker.ts', import.meta.url), { type: 'module' });
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', abort);
            worker.terminate();
        };
        const abort = () => { cleanup(); reject(abortError()); };
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error('Beat analysis took too long. Try a shorter recording.'));
        }, 15_000);
        signal?.addEventListener('abort', abort, { once: true });
        worker.onmessage = event => { cleanup(); resolve(event.data as DjBeatAnalysis); };
        const handleFailure = () => { cleanup(); reject(new Error('The browser could not analyze this audio.')); };
        worker.onerror = handleFailure;
        worker.onmessageerror = handleFailure;
        try {
            worker.postMessage({ sampleRate: buffer.sampleRate / stride, channels }, channels.map(channel => channel.buffer));
        } catch (error) {
            cleanup();
            reject(error);
        }
    });
}
