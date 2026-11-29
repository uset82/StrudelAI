import { VoiceEffectSettings } from './types';

/**
 * Encodes an AudioBuffer into a standard 16-bit PCM WAV Blob.
 */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
    const numOfChan = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;
    
    let result;
    if (numOfChan === 2) {
        result = interleave(buffer.getChannelData(0), buffer.getChannelData(1));
    } else {
        result = buffer.getChannelData(0);
    }
    
    const bufferLength = result.length * 2;
    const bufferArray = new ArrayBuffer(44 + bufferLength);
    const view = new DataView(bufferArray);
    
    /* RIFF identifier */
    writeString(view, 0, 'RIFF');
    /* file length */
    view.setUint32(4, 36 + bufferLength, true);
    /* RIFF type */
    writeString(view, 8, 'WAVE');
    /* format chunk identifier */
    writeString(view, 12, 'fmt ');
    /* format chunk length */
    view.setUint32(16, 16, true);
    /* sample format (raw) */
    view.setUint16(20, format, true);
    /* channel count */
    view.setUint16(22, numOfChan, true);
    /* sample rate */
    view.setUint32(24, sampleRate, true);
    /* byte rate (sample rate * block align) */
    view.setUint32(28, sampleRate * numOfChan * (bitDepth / 8), true);
    /* block align (channel count * bytes per sample) */
    view.setUint16(32, numOfChan * (bitDepth / 8), true);
    /* bits per sample */
    view.setUint16(34, bitDepth, true);
    /* data chunk identifier */
    writeString(view, 36, 'data');
    /* data chunk length */
    view.setUint32(40, bufferLength, true);
    
    // Write audio samples
    floatTo16BitPCM(view, 44, result);
    
    return new Blob([bufferArray], { type: 'audio/wav' });
}

function interleave(inputL: Float32Array, inputR: Float32Array): Float32Array {
    const length = inputL.length + inputR.length;
    const result = new Float32Array(length);
    
    let index = 0;
    let inputIndex = 0;
    
    while (index < length) {
        result[index++] = inputL[inputIndex];
        result[index++] = inputR[inputIndex];
        inputIndex++;
    }
    return result;
}

function floatTo16BitPCM(output: DataView, offset: number, input: Float32Array) {
    for (let i = 0; i < input.length; i++, offset += 2) {
        const s = Math.max(-1, Math.min(1, input[i]));
        output.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
}

function writeString(view: DataView, offset: number, string: string) {
    for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
    }
}

export const VOICE_FILE_LIMIT = 12 * 1024 * 1024;
export const VOICE_SECONDS_LIMIT = 60;
const VOICE_RENDER_RATE = 48_000;

export async function decodeVoiceClip(blob: Blob) {
    if (blob.size === 0 || blob.size > VOICE_FILE_LIMIT) throw new Error('Select a nonempty audio clip no larger than 12 MiB.');
    const decoder = new OfflineAudioContext(1, 1, VOICE_RENDER_RATE);
    const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
    if (audio.numberOfChannels > 2 || !Number.isFinite(audio.duration) || audio.duration <= 0 || audio.duration > VOICE_SECONDS_LIMIT) {
        throw new Error('Select a mono or stereo audio clip up to 60 seconds long.');
    }
    return audio;
}

/** Preview, export, and sample registration render the same snapshot of the clip and settings. */
export async function renderVoiceBuffer(blob: Blob, settings: VoiceEffectSettings): Promise<AudioBuffer> {
    const source = await decodeVoiceClip(blob);
    const Tone = await import('tone');
    const tail = settings.reverb > 0 || settings.delay > 0 ? 1.8 : settings.pitch ? 0.1 : 0;
    const duration = source.duration / settings.speed + tail;
    const context = new Tone.OfflineContext(2, duration, VOICE_RENDER_RATE);
    const nodes: Array<{ dispose(): unknown }> = [];
    try {
        const player = new Tone.Player({ context, url: source, playbackRate: settings.speed });
        const highpassFilter = new Tone.Filter({ context, frequency: settings.lowCut, type: 'highpass' });
        const lowpassFilter = new Tone.Filter({ context, frequency: settings.highCut, type: 'lowpass' });
        const preMix = new Tone.Gain({ context });
        const dry = new Tone.Gain({ context, gain: 1 - settings.wetDry });
        const wet = new Tone.Gain({ context, gain: settings.wetDry });
        const output = new Tone.Gain({ context, gain: settings.gain });
        const limiter = new Tone.Limiter({ context, threshold: -1 });
        nodes.push(player, highpassFilter, lowpassFilter, preMix, dry, wet, output, limiter);
        const pitchShift = settings.pitch ? new Tone.PitchShift({ context, pitch: settings.pitch, windowSize: 0.05 }) : null;
        if (pitchShift) {
            nodes.push(pitchShift);
            player.chain(pitchShift, preMix);
        } else player.connect(preMix);
        preMix.chain(dry, output);
        preMix.chain(highpassFilter, lowpassFilter);
        const effects: Array<ToneAudioEffect> = [];
        if (settings.distortion > 0) effects.push(new Tone.Distortion({ context, distortion: 0.4 + settings.distortion * 0.6, wet: settings.distortion }));
        if (settings.bitcrusher > 0) {
            const crusher = new Tone.BitCrusher({ context, bits: Math.max(3, Math.round(16 - settings.bitcrusher * 13)) });
            crusher.wet.value = settings.bitcrusher;
            effects.push(crusher);
        }
        if (settings.chorus > 0) effects.push(new Tone.Chorus({ context, frequency: 1.5, delayTime: 3.5, depth: 0.7, wet: settings.chorus }).start(0));
        if (settings.tremolo > 0) effects.push(new Tone.Tremolo({ context, frequency: 5, depth: 0.75, wet: settings.tremolo }).start(0));
        if (settings.delay > 0) effects.push(new Tone.FeedbackDelay({ context, delayTime: 0.25, feedback: 0.3, wet: settings.delay }));
        const reverb = settings.reverb > 0 ? new Tone.Reverb({ context, decay: 1.5, wet: settings.reverb }) : null;
        if (reverb) effects.push(reverb);
        nodes.push(...effects);
        lowpassFilter.chain(...effects, wet, output);
        output.chain(limiter, context.destination);
        if (reverb) await reverb.ready;
        player.start(0);
        const result = (await context.render()).get();
        if (!result) throw new Error('No processed audio was rendered.');
        return result;
    } finally {
        for (const node of nodes.reverse()) node.dispose();
        context.dispose();
    }
}

type ToneAudioEffect = import('tone').ToneAudioNode;

export async function renderProcessedAudio(blob: Blob, settings: VoiceEffectSettings): Promise<Blob> {
    return audioBufferToWav(await renderVoiceBuffer(blob, settings));
}

/**
 * Triggers a browser file download.
 */
export function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
