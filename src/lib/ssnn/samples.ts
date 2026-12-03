const FACTORY_SAMPLES = {
    granular: { path: '/audio/ssnn/kalimba-a4.wav', sourceHz: 861.57 },
    tape: { path: '/audio/ssnn/vibraphone-a4.wav', sourceHz: 879.76 },
} as const;

export type SampleEngine = keyof typeof FACTORY_SAMPLES;
export interface PitchedSample {
    buffer: AudioBuffer;
    sourceHz: number;
}

const sampleBytes = new Map<SampleEngine, Promise<ArrayBuffer>>();

function getSampleBytes(engine: SampleEngine) {
    let request = sampleBytes.get(engine);
    if (!request) {
        request = fetch(FACTORY_SAMPLES[engine].path, { signal: AbortSignal.timeout(5000) }).then(response => {
            if (!response.ok) throw new Error(`SSNN sample returned HTTP ${response.status}`);
            return response.arrayBuffer();
        }).catch(error => {
            sampleBytes.delete(engine);
            throw error;
        });
        sampleBytes.set(engine, request);
    }
    return request;
}

export async function decodeSsnnFactorySample(ctx: BaseAudioContext, engine: SampleEngine): Promise<PitchedSample> {
    const bytes = await getSampleBytes(engine);
    return { buffer: await ctx.decodeAudioData(bytes.slice(0)), sourceHz: FACTORY_SAMPLES[engine].sourceHz };
}

export function createSsnnFallbackSample(ctx: BaseAudioContext, engine: SampleEngine): PitchedSample {
    const sourceHz = 440;
    const duration = engine === 'granular' ? 0.42 : 0.9;
    const { sampleRate } = ctx;
    const buffer = ctx.createBuffer(1, Math.floor(sampleRate * duration), sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
        const t = i / sampleRate;
        const phase = 2 * Math.PI * sourceHz * t;
        const attack = Math.min(1, t / 0.015);
        const shape = engine === 'granular'
            ? Math.sin(phase) + 0.25 * Math.sin(phase * 2.68) * Math.exp(-15 * t)
            : Math.sin(phase + 0.09 * Math.sin(t * 300)) + 0.16 * Math.sin(phase * 3);
        samples[i] = 0.6 * attack * shape * Math.exp(-4.5 * t / duration);
    }
    return { buffer, sourceHz };
}
