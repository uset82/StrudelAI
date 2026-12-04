/* global AudioWorkletProcessor, sampleRate, registerProcessor */
import createNoise from './vendor/denoise.mjs';

class MicNoiseReduction extends AudioWorkletProcessor {
    constructor({ processorOptions: { channels, amount } }) {
        super();
        if (sampleRate !== 48000) throw new Error('RNNoise monitor requires 48 kHz.');
        this.wasm = createNoise(); this.amount = amount; this.at = 0; this.running = true;
        this.frames = Array.from({ length: channels }, () => ({
            state: this.wasm._rnnoise_create(0), ptr: this.wasm._malloc(1920),
            previous: new Float32Array(480), input: new Float32Array(480), output: new Float32Array(480),
        }));
        this.port.onmessage = () => {
            for (const f of this.frames) { this.wasm._rnnoise_destroy(f.state); this.wasm._free(f.ptr); }
            this.running = false;
        };
    }
    process(inputs, outputs) {
        if (!this.running) return false;
        const pcm = inputs[0], out = outputs[0];
        for (let i = 0; i < out[0].length; i++) {
            for (let ch = 0; ch < out.length; ch++) {
                const f = this.frames[ch];
                f.input[this.at] = (pcm[ch] ?? pcm[0])?.[i] || 0;
                out[ch][i] = f.output[this.at];
            }
            if (++this.at === 480) {
                this.at = 0;
                for (const f of this.frames) {
                    const frame = this.wasm.HEAPF32.subarray(f.ptr / 4, f.ptr / 4 + 480);
                    for (let k = 0; k < 480; k++) frame[k] = f.input[k] * 32768;
                    this.wasm._rnnoise_process_frame(f.state, f.ptr, f.ptr);
                    for (let k = 0; k < 480; k++) f.output[k] = f.previous[k] + this.amount * (frame[k] / 32768 - f.previous[k]);
                    f.previous.set(f.input);
                }
            }
        }
        return true;
    }
}
registerProcessor('voice-headphone-denoise', MicNoiseReduction);
