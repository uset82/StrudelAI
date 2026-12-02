export const DJ_SAMPLER_LABELS = ['Kick', 'Snare', 'Hi-hat', 'Clap'] as const;

const RECORDINGS = ['kick-accent-1', 'snare-accent-1', 'hat-accent-1'] as const;

function makeClap(context: BaseAudioContext) {
    const duration = 0.24;
    const buffer = context.createBuffer(1, Math.ceil(duration * context.sampleRate), context.sampleRate);
    const samples = buffer.getChannelData(0);
    let seed = 27183;
    let smoothNoise = 0;
    let bassNoise = 0;
    const smoothStep = 1 - Math.exp(-2 * Math.PI * 4200 / context.sampleRate);
    const bassStep = 1 - Math.exp(-2 * Math.PI * 850 / context.sampleRate);
    for (let frame = 0; frame < samples.length; frame++) {
        const time = frame / context.sampleRate;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const noise = seed / 2147483648 - 1;
        smoothNoise += (noise - smoothNoise) * smoothStep;
        bassNoise += (smoothNoise - bassNoise) * bassStep;
        const burst = time < 0.024 ? Math.exp(-(time % 0.008) / 0.002) : 0;
        const tail = time >= 0.02 ? 0.8 * Math.exp(-(time - 0.02) / 0.041) : 0;
        samples[frame] = (smoothNoise - bassNoise) * (burst + tail) * Math.min(time / 0.001, 1);
    }
    return buffer;
}

export function createDjSamplerBank(context: BaseAudioContext) {
    const buffers = new Map<number, Promise<AudioBuffer>>();
    return (index: number): Promise<AudioBuffer> => {
        const pending = buffers.get(index);
        if (pending) return pending;

        const name = RECORDINGS[index];
        if (!name && index !== DJ_SAMPLER_LABELS.length - 1) return Promise.reject(new Error('Unknown sampler pad.'));

        const load = name
            ? fetch(`/studio-sounds/rock-v1/${name}.wav`).then(async response => {
                if (!response.ok) throw new Error(`${DJ_SAMPLER_LABELS[index]} could not load.`);
                return context.decodeAudioData(await response.arrayBuffer());
            })
            : Promise.resolve(makeClap(context));
        const cached = load.catch(error => {
            buffers.delete(index);
            throw error;
        });
        buffers.set(index, cached);
        return cached;
    };
}

/**
 * A bank shares decoded percussion across both decks. Each deck has its own
 * voices so stopping or retriggering a pad cannot affect the other deck.
 */
export function createDjDeckSampler(
    input: GainNode,
    load: ReturnType<typeof createDjSamplerBank>,
    onActive: (index: number, active: boolean) => void,
) {
    const { context } = input;
    const mix = context.createGain();
    mix.gain.value = 0.42;
    mix.connect(input);
    const voices = new Map<number, AudioBufferSourceNode>();
    const pending = new Map<number, symbol>();

    const stop = (index: number) => {
        pending.delete(index);
        const voice = voices.get(index);
        if (!voice) return;
        voices.delete(index);
        voice.onended = null;
        voice.stop();
        voice.disconnect();
        onActive(index, false);
    };

    const stopAll = () => {
        pending.clear();
        for (const index of voices.keys()) stop(index);
    };

    return {
        stopAll,
        dispose: () => {
            stopAll();
            mix.disconnect();
        },
        async trigger(index: number) {
            const request = Symbol();
            pending.set(index, request);
            let buffer: AudioBuffer;
            try {
                buffer = await load(index);
            } catch (error) {
                if (pending.get(index) !== request) return;
                pending.delete(index);
                throw error;
            }
            if (pending.get(index) !== request) return;
            stop(index);
            const voice = context.createBufferSource();
            voice.buffer = buffer;
            voice.connect(mix);
            voice.onended = () => {
                voice.disconnect();
                if (voices.get(index) !== voice) return;
                voices.delete(index);
                onActive(index, false);
            };
            voice.start();
            voices.set(index, voice);
            onActive(index, true);
        },
    };
}
