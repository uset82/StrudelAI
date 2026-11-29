import type { InstrumentType } from '@/types/sonic';
import { pcmToWav, type PcmCapture } from './pcmMeasurement';
import { getStudioMasterOutput, getStudioStemOutput, STUDIO_ORBITS } from './studioMeter';

type CaptureSource = InstrumentType | 'master';
export type StudioCaptureResult = Partial<Record<CaptureSource, PcmCapture | null>>;
const loadedWorklets = new WeakMap<AudioContext, Promise<void>>();
const sourceNames: CaptureSource[] = ['master', ...Object.keys(STUDIO_ORBITS) as InstrumentType[]];

function loadWorklet(context: AudioContext) {
    let worklet = loadedWorklets.get(context);
    if (!worklet) {
        worklet = context.audioWorklet.addModule('/worklets/studio-capture.js').catch((error: unknown) => {
            loadedWorklets.delete(context);
            throw error;
        });
        loadedWorklets.set(context, worklet);
    }
    return worklet;
}

async function captureSource(source: AudioNode, context: AudioContext, startFrame: number, frames: number): Promise<PcmCapture> {
    const node = new AudioWorkletNode(context, 'aether-studio-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCountMode: 'explicit',
        channelCount: 2,
        outputChannelCount: [1],
        processorOptions: { startFrame, frames },
    });
    const channels = [new Float32Array(frames), new Float32Array(frames)];
    const sink = context.createGain();
    sink.gain.value = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let offset = 0;

    try {
        const result = new Promise<PcmCapture>((resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Studio audio capture timed out.')), 4000 + frames / context.sampleRate * 1000);
            node.onprocessorerror = () => reject(new Error('Studio audio capture stopped.'));
            node.port.onmessage = ({ data }: MessageEvent<{ buffers: Float32Array[]; frames: number; done: boolean }>) => {
                for (let channel = 0; channel < channels.length; channel++) {
                    channels[channel].set(data.buffers[channel].subarray(0, data.frames), offset);
                }
                offset += data.frames;
                if (data.done) resolve({ sampleRate: context.sampleRate, channels });
            };
        });
        source.connect(node);
        node.connect(sink);
        sink.connect(context.destination);
        return await result;
    } finally {
        clearTimeout(timeout);
        source.disconnect(node);
        node.disconnect();
        sink.disconnect();
        node.port.close();
    }
}

// Captures post-effects PCM from the active playback graph at one shared
// start frame. An orbit that has never played is explicitly unavailable.
export async function captureStudioAudio(seconds: number, names: readonly CaptureSource[] = sourceNames): Promise<StudioCaptureResult> {
    if (!Number.isFinite(seconds) || seconds < 0.1 || seconds > 64) {
        throw new Error('Choose a capture length from 0.1 to 64 seconds.');
    }
    const master = getStudioMasterOutput();
    const context = master?.context as AudioContext | undefined;
    if (!context?.audioWorklet || context.state !== 'running') {
        throw new Error('Start studio playback to capture audio.');
    }
    await loadWorklet(context);
    const startFrame = Math.ceil((context.currentTime + 0.25) * context.sampleRate);
    const frames = Math.round(seconds * context.sampleRate);
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
        const source = name === 'master' ? master : getStudioStemOutput(name);
        return [name, source ? await captureSource(source, context, startFrame, frames) : null];
    })));
}

export async function downloadStudioAudio(seconds: number) {
    const captures = await captureStudioAudio(seconds);
    for (const [name, capture] of Object.entries(captures)) {
        if (!capture) continue;
        const url = URL.createObjectURL(new Blob([pcmToWav(capture)], { type: 'audio/wav' }));
        const download = document.createElement('a');
        download.href = url;
        download.download = `aether-${name}.wav`;
        download.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    return captures;
}
