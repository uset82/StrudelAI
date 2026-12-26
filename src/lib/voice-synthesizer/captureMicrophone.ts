import { pcmWavHeader, VOICE_RENDER_RATE, VOICE_SECONDS_LIMIT } from './audioExport';

export interface VoiceCapture {
    context: AudioContext;
    stream: MediaStream;
    source: MediaStreamAudioSourceNode;
    input: AnalyserNode;
    stop(): void;
    result: Promise<Blob>;
}

/** Only an explicit record gesture acquires a microphone. The recorded branch always contains dry PCM. */
export async function captureMicrophone(signal: AbortSignal): Promise<VoiceCapture> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone capture requires HTTPS or localhost.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    } });
    let context: AudioContext | undefined;
    const release = () => {
        for (const track of stream.getTracks()) track.stop();
        if (context && context.state !== 'closed') void context.close().catch(() => {});
    };
    signal.addEventListener('abort', release, { once: true });
    try {
        signal.throwIfAborted();
        context = new AudioContext({ sampleRate: VOICE_RENDER_RATE, latencyHint: 'interactive' });
        await context.resume();
        await context.audioWorklet.addModule('/worklets/voice/capture.js');
        signal.throwIfAborted();
        const source = context.createMediaStreamSource(stream);
        const channels = Math.min(2, Math.max(1, stream.getAudioTracks()[0].getSettings().channelCount ?? 1));
        const recorder = new AudioWorkletNode(context, 'voice-dry-recorder', { processorOptions: { channels, seconds: VOICE_SECONDS_LIMIT } });
        const silence = context.createGain(); silence.gain.value = 0;
        const input = context.createAnalyser(); input.fftSize = 2048;
        source.connect(input); source.connect(recorder).connect(silence).connect(context.destination);
        const rate = context.sampleRate;
        const stop = () => recorder.port.postMessage('finish');
        const result = new Promise<Blob>((resolve, reject) => {
            const chunks: BlobPart[] = [];
            const track = stream.getAudioTracks()[0];
            const cleanup = () => {
                signal.removeEventListener('abort', abort); track.removeEventListener('ended', disconnected);
                recorder.port.onmessage = null; recorder.port.close(); recorder.disconnect(); source.disconnect(); input.disconnect(); silence.disconnect(); release();
            };
            const abort = () => { cleanup(); reject(new DOMException('Recording cancelled.', 'AbortError')); };
            const disconnected = () => stop(); // Keep the complete dry frames accumulated before unplugging.
            recorder.onprocessorerror = () => { cleanup(); reject(new Error('Audio capture stopped unexpectedly.')); };
            recorder.port.onmessage = ({ data }: MessageEvent<{ data?: Int16Array<ArrayBuffer>; frames?: number }>) => {
                if (data.data) { chunks.push(data.data.buffer); return; }
                if (data.frames === undefined) return;
                cleanup();
                if (data.frames === 0) reject(new Error('No microphone samples were recorded.'));
                else resolve(new Blob([pcmWavHeader(data.frames, channels, rate), ...chunks], { type: 'audio/wav' }));
            };
            track.addEventListener('ended', disconnected, { once: true });
            signal.addEventListener('abort', abort, { once: true });
        });
        return { context, stream, source, input, stop, result };
    } catch (error) { release(); throw error; }
    finally { signal.removeEventListener('abort', release); }
}
