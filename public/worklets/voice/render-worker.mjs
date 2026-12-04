// This worker owns its transferred buffers and is terminated when a render is cancelled.
export async function reduceNoise(channels, amount) {
    const { default: createNoise } = await import('./vendor/denoise.mjs');
    const wasm = createNoise();
    const ptr = wasm._malloc(480 * 4);
    try {
        for (const pcm of channels) {
            const state = wasm._rnnoise_create(0);
            try {
                // RNNoise's WOLA overlap delays its output by one 10 ms frame.
                for (let start = 0; start < pcm.length + 480; start += 480) {
                    const frame = wasm.HEAPF32.subarray(ptr / 4, ptr / 4 + 480);
                    for (let i = 0; i < 480; i++) frame[i] = (pcm[start + i] || 0) * 32768;
                    wasm._rnnoise_process_frame(state, ptr, ptr);
                    if (start >= 480) {
                        const out = start - 480;
                        for (let i = 0; i < Math.min(480, pcm.length - out); i++) pcm[out + i] += amount * (frame[i] / 32768 - pcm[out + i]);
                    }
                }
            } finally { wasm._rnnoise_destroy(state); }
        }
    } finally { wasm._free(ptr); }
}

if (typeof self !== 'undefined') self.onmessage = async ({ data: { channels, rate, settings } }) => {
    try {
        if (settings.denoise > 0) {
            if (rate !== 48000) throw new Error('Denoising requires decoded 48 kHz samples.');
            await reduceNoise(channels, settings.denoise);
        }
        const changed = settings.pitch || settings.speed !== 1 || settings.formant || settings.correction || settings.harmony;
        const output = changed ? await (await import('./pitch.mjs')).renderPitch(channels, rate, settings) : channels;
        self.postMessage({ channels: output }, output.map(pcm => pcm.buffer));
    } catch (error) { self.postMessage({ error: String(error.message || error) }); }
};
