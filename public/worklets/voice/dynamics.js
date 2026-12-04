/* global AudioWorkletProcessor, sampleRate, registerProcessor */
class VoiceDynamics extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
        super();
        const { compression, deEss, ceilingDb, width } = processorOptions;
        this.compression = compression; this.deEss = deEss;
        this.width = width * 2;
        this.ceiling = 10 ** (ceilingDb / 20);
        this.alpha = 1 - Math.exp(-2 * Math.PI * 5500 / sampleRate);
        this.attack = Math.exp(-1 / (0.004 * sampleRate)); this.release = Math.exp(-1 / (0.09 * sampleRate));
        this.lowL = 0; this.lowR = 0; this.envelope = 0; this.sibilance = 0;
        this.running = true; this.port.onmessage = () => { this.running = false; };
    }
    process(inputs, outputs) {
        const [left, right] = inputs[0], [outL, outR] = outputs[0];
        for (let i = 0; i < outL.length; i++) {
            const l = left?.[i] || 0, r = right?.[i] ?? l;
            this.lowL += this.alpha * (l - this.lowL); this.lowR += this.alpha * (r - this.lowR);
            const hiL = l - this.lowL, hiR = r - this.lowR;
            const high = Math.max(Math.abs(hiL), Math.abs(hiR));
            this.sibilance = Math.max(high, this.sibilance * this.release);
            const ess = this.deEss * Math.max(0, 1 - 0.038 / Math.max(1e-9, this.sibilance));
            const dl = l - ess * hiL, dr = r - ess * hiR;
            const mid = (dl + dr) * 0.5, side = (dl - dr) * 0.5 * this.width;
            const peak = Math.max(Math.abs(mid + side), Math.abs(mid - side));
            const smoothing = peak > this.envelope ? this.attack : this.release;
            this.envelope = peak + smoothing * (this.envelope - peak);
            const compressor = this.compression && this.envelope > 0.18
                ? (0.18 / this.envelope) ** (0.8 * this.compression) : 1;
            const gain = Math.min(compressor, this.ceiling / Math.max(peak, 1e-9));
            outL[i] = (mid + side) * gain; outR[i] = (mid - side) * gain;
        }
        return this.running;
    }
}
registerProcessor('voice-dynamics', VoiceDynamics);
