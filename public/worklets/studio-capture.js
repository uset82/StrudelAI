/* global AudioWorkletProcessor, currentFrame, registerProcessor */

const blockFrames = 4096;

class StudioCapture extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
        super();
        this.startFrame = processorOptions.startFrame;
        this.remaining = processorOptions.frames;
        this.offset = 0;
        this.buffers = this.allocate();
    }

    allocate() {
        return [new Float32Array(blockFrames), new Float32Array(blockFrames)];
    }

    process([input], [output]) {
        const frames = output[0].length;
        let index = Math.max(0, this.startFrame - currentFrame);
        while (index < frames && this.remaining > 0) {
            const length = Math.min(frames - index, this.remaining, blockFrames - this.offset);
            this.buffers.forEach((buffer, channel) => {
                if (input[channel]) buffer.set(input[channel].subarray(index, index + length), this.offset);
            });
            this.offset += length;
            this.remaining -= length;
            index += length;
            if (this.offset === blockFrames || this.remaining === 0) {
                this.port.postMessage({
                    buffers: this.buffers,
                    frames: this.offset,
                    done: this.remaining === 0,
                }, this.buffers.map((buffer) => buffer.buffer));
                if (this.remaining === 0) return false;
                this.buffers = this.allocate();
                this.offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('aether-studio-capture', StudioCapture);
