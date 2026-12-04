/* global AudioWorkletProcessor, sampleRate, registerProcessor */
import { makePitchVoice, correctionFor, voicedMidi } from './pitch.mjs';

class HeadphonePitch extends AudioWorkletProcessor {
    constructor({ processorOptions: { settings, channels } }) {
        super();
        this.s = settings; this.history = new Float32Array(2048); this.cursor = 0;
        this.window = new Float32Array(2048); this.correction = 0; this.running = true;
        this.port.onmessage = () => { this.running = false; };
        Promise.all(Array.from({ length: settings.harmony > 0 ? 2 : 1 }, () => makePitchVoice(channels, sampleRate, 2048, true))).then(voices => {
            this.voices = voices; this.port.postMessage({ latency: voices[0].latency / sampleRate });
        }).catch(error => this.port.postMessage({ error: String(error) }));
    }
    process(inputs, outputs) {
        if (!this.running) return false;
        const pcm = inputs[0], dest = outputs[0], frames = dest[0]?.length ?? 0;
        if (!pcm[0] || !this.voices) return true;
        const s = this.s;
        if (s.correction) {
            for (const sample of pcm[0]) this.history[this.cursor++ % 2048] = sample;
            if (this.cursor % 1024 < frames) {
                const at = this.cursor % 2048;
                this.window.set(this.history.subarray(at)); this.window.set(this.history.subarray(0, at), 2048 - at);
                const midi = voicedMidi(this.window, 2048, sampleRate);
                this.correction += 0.5 * (correctionFor(midi, s) - this.correction);
            }
        }
        for (let v = 0; v < this.voices.length; v++) {
            const voice = this.voices[v];
            for (let c = 0; c < dest.length; c++) voice.input[c].set(pcm[c] ?? pcm[0]);
            voice.run(frames, frames, s.pitch + this.correction + (v ? s.harmonyInterval : 0), s.formant);
            const gain = (v ? s.harmony : 1) / (1 + s.harmony);
            for (let c = 0; c < dest.length; c++) for (let i = 0; i < frames; i++) dest[c][i] += gain * voice.output[c][i];
        }
        return true;
    }
}
registerProcessor('voice-headphone-pitch', HeadphonePitch);
