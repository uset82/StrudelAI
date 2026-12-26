/* global AudioWorkletProcessor, sampleRate, registerProcessor */
class DryPcmRecorder extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
        super();
        this.channels = processorOptions.channels; this.limit = processorOptions.seconds * sampleRate;
        this.chunk = new Int16Array(8192 * this.channels); this.at = 0; this.frames = 0; this.done = false;
        this.port.onmessage = () => this.finish();
    }
    flush() {
        if (!this.at) return;
        const data = this.at === this.chunk.length ? this.chunk : this.chunk.slice(0, this.at);
        this.port.postMessage({ data }, [data.buffer]); this.at = 0;
        this.chunk = new Int16Array(8192 * this.channels);
    }
    finish() {
        if (this.done) return;
        this.done = true; this.flush(); this.port.postMessage({ frames: this.frames });
    }
    process(inputs) {
        if (this.done) return false;
        const source = inputs[0];
        const count = Math.min(source[0]?.length ?? 0, this.limit - this.frames);
        for (let i = 0; i < count; i++) {
            for (let ch = 0; ch < this.channels; ch++) {
                const v = Math.max(-1, Math.min(1, (source[ch] ?? source[0])[i]));
                this.chunk[this.at++] = Math.round(v * (v < 0 ? 32768 : 32767));
            }
            if (this.at === this.chunk.length) this.flush();
        }
        this.frames += count;
        if (this.frames >= this.limit) this.finish();
        return !this.done;
    }
}
registerProcessor('voice-dry-recorder', DryPcmRecorder);
