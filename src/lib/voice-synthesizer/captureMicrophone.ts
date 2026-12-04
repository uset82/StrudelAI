import { pcmWavHeader, VOICE_RENDER_RATE, VOICE_SECONDS_LIMIT } from './audioExport';
import { createVoiceEffects } from './effectsChain';
import { DEFAULT_EFFECT_SETTINGS, type VoiceEffectSettings } from './types';

export interface VoiceCapture {
    context: AudioContext;
    stream: MediaStream;
    source: MediaStreamAudioSourceNode;
    input: AnalyserNode;
    stop(): void;
    result: Promise<Blob>;
}

/** Only an explicit record gesture acquires a microphone. The recorded branch always contains dry PCM. */
export async function captureMicrophone(signal: AbortSignal, deviceId = ''): Promise<VoiceCapture> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone capture requires HTTPS or localhost.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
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

/** Headphone signal is parallel to the recorder. Aborting a monitor leaves capture intact. */
export async function startHeadphoneMonitor(capture: VoiceCapture, settings: VoiceEffectSettings, signal: AbortSignal) {
    const s = { ...DEFAULT_EFFECT_SETTINGS, ...settings };
    const { context, source } = capture;
    const channels = Math.min(2, capture.stream.getAudioTracks()[0]?.getSettings().channelCount ?? 1);
    const output = context.createAnalyser(); output.fftSize = 2048;
    const rack = await createVoiceEffects(context, s, output);
    const processors: AudioWorkletNode[] = [];
    const tap = context.createGain();
    const dispose = () => {
        try { source.disconnect(tap); } catch {}
        for (const p of processors) { p.port.postMessage('dispose'); p.disconnect(); }
        tap.disconnect(); output.disconnect(); rack.dispose();
    };
    try {
        let tail: AudioNode = tap;
        for (const [enabled, path, name] of [
            [s.denoise > 0, 'live-denoise', 'voice-headphone-denoise'],
            [Boolean(s.pitch || s.formant || s.correction || s.harmony), 'live', 'voice-headphone-pitch'],
        ] as const) {
            if (!enabled) continue;
            await context.audioWorklet.addModule(`/worklets/voice/${path}.mjs`);
            signal.throwIfAborted();
            const p = new AudioWorkletNode(context, name, { outputChannelCount: [channels], processorOptions: { settings: s, channels, amount: s.denoise } });
            processors.push(p); tail = tail.connect(p);
        }
        signal.throwIfAborted();
        tail.connect(rack.input); source.connect(tap); output.connect(context.destination); rack.start(context.currentTime);
        signal.addEventListener('abort', dispose, { once: true });
        return output;
    } catch (error) { dispose(); throw error; }
}
