import { DEFAULT_EFFECT_SETTINGS, type VoiceEffectSettings } from './types';
import { createVoiceEffects, voiceTailSeconds, type RenderAmbience } from './effectsChain';

export const VOICE_FILE_LIMIT = 256 * 1024 * 1024;
export const VOICE_SECONDS_LIMIT = 600;
export const VOICE_RENDER_RATE = 48_000;

export function pcmWavHeader(samples: number, channels: number, rate: number) {
    const bytes = samples * channels * 2;
    const view = new DataView(new ArrayBuffer(44));
    const ascii = (at: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
    ascii(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
    view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
    ascii(36, 'data'); view.setUint32(40, bytes, true);
    return view.buffer;
}

/** Encode directly into bounded chunks without a second, full-length interleaved float buffer. */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    const parts: BlobPart[] = [pcmWavHeader(buffer.length, channels.length, buffer.sampleRate)];
    for (let start = 0; start < buffer.length; start += 16384) {
        const count = Math.min(16384, buffer.length - start);
        const chunk = new DataView(new ArrayBuffer(count * channels.length * 2));
        for (let i = 0; i < count; i++) {
            for (let ch = 0; ch < channels.length; ch++) {
                const value = Math.max(-1, Math.min(1, channels[ch][start + i]));
                chunk.setInt16((i * channels.length + ch) * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
            }
        }
        parts.push(chunk.buffer);
    }
    return new Blob(parts, { type: 'audio/wav' });
}

export async function decodeVoiceClip(blob: Blob) {
    if (blob.size === 0 || blob.size > VOICE_FILE_LIMIT) throw new Error('Select a nonempty audio clip no larger than 256 MiB.');
    const decoder = new OfflineAudioContext(1, 1, VOICE_RENDER_RATE);
    const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
    if (audio.numberOfChannels > 2 || !Number.isFinite(audio.duration) || audio.duration <= 0 || audio.duration > VOICE_SECONDS_LIMIT) {
        throw new Error('Select a mono or stereo audio clip up to ten minutes long.');
    }
    return audio;
}

function prepareVoice(source: AudioBuffer, settings: VoiceEffectSettings, signal?: AbortSignal) {
    if (!settings.pitch && settings.speed === 1 && !settings.formant && !settings.correction && !settings.harmony && !settings.denoise) return Promise.resolve(source);
    return new Promise<AudioBuffer>((resolve, reject) => {
        const worker = new Worker('/worklets/voice/render-worker.mjs', { type: 'module' });
        const dispose = () => { signal?.removeEventListener('abort', cancel); worker.terminate(); };
        const cancel = () => { dispose(); reject(new DOMException('Render cancelled.', 'AbortError')); };
        if (signal?.aborted) { cancel(); return; }
        signal?.addEventListener('abort', cancel, { once: true });
        worker.onerror = e => { dispose(); reject(new Error(e.message || 'Vocal processor could not start.')); };
        worker.onmessage = ({ data }: MessageEvent<{ error?: string; channels: Float32Array<ArrayBuffer>[] }>) => {
            dispose();
            if (data.error) { reject(new Error(data.error)); return; }
            try {
                const result = new AudioBuffer({ numberOfChannels: data.channels.length, length: data.channels[0].length, sampleRate: source.sampleRate });
                data.channels.forEach((channel, i) => result.copyToChannel(channel, i));
                resolve(result);
            } catch (error) { reject(error); }
        };
        const channels = Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c).slice());
        worker.postMessage({ channels, settings, rate: source.sampleRate }, channels.map(channel => channel.buffer));
    });
}

export interface VoiceRenderOptions { signal?: AbortSignal; ambience?: RenderAmbience }

/** Preview, WAV and Strudel registration share the exact same processed samples. */
export async function renderVoiceBuffer(input: Blob | AudioBuffer, settings: VoiceEffectSettings, options: VoiceRenderOptions = {}): Promise<AudioBuffer> {
    const { signal, ambience } = options;
    signal?.throwIfAborted();
    const effects = { ...DEFAULT_EFFECT_SETTINGS, ...settings };
    const decoded = input instanceof Blob ? await decodeVoiceClip(input) : input;
    signal?.throwIfAborted();
    const source = await prepareVoice(decoded, effects, signal);
    signal?.throwIfAborted();
    const duration = source.duration + voiceTailSeconds(effects);
    const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * source.sampleRate)), source.sampleRate);
    const rack = await createVoiceEffects(context, effects, context.destination, ambience);
    try {
        signal?.throwIfAborted();
        const play = context.createBufferSource();
        play.buffer = source; play.connect(rack.input);
        rack.start(0, source.duration); play.start();
        const rendered = await context.startRendering();
        signal?.throwIfAborted();
        return rendered;
    } finally { rack.dispose(); }
}

export async function renderProcessedAudio(input: Blob | AudioBuffer, settings: VoiceEffectSettings, options?: VoiceRenderOptions): Promise<Blob> {
    return audioBufferToWav(await renderVoiceBuffer(input, settings, options));
}

export function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
