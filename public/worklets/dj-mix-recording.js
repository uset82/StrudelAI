/* global AudioWorkletProcessor, currentFrame, registerProcessor */

const BLOCK_FRAMES = 8192;
const FRAME_BYTES = 4;

class DjMixRecording extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
        super();
        this.startFrame = processorOptions.startFrame;
        this.limitFrames = processorOptions.limitFrames;
        this.frames = 0;
        this.written = 0;
        this.done = false;
        this.block = new DataView(new ArrayBuffer(BLOCK_FRAMES * FRAME_BYTES));
        this.port.onmessage = ({ data }) => {
            if (data?.type === 'stop') this.finish('user');
        };
    }

    flush() {
        if (!this.written) return;
        const buffer = this.written === BLOCK_FRAMES
            ? this.block.buffer
            : this.block.buffer.slice(0, this.written * FRAME_BYTES);
        this.port.postMessage({ type: 'pcm', buffer, frames: this.written }, [buffer]);
        this.written = 0;
    }

    finish(reason) {
        if (this.done) return;
        this.done = true;
        this.flush();
        this.port.postMessage({ type: 'done', frames: this.frames, reason });
    }

    process([input], [output]) {
        if (this.done) return false;
        const blockSize = output[0]?.length ?? 0;
        const start = Math.max(0, this.startFrame - currentFrame);
        const count = Math.min(blockSize - start, this.limitFrames - this.frames);
        if (count <= 0) return true;
        if (this.frames === 0) this.port.postMessage({ type: 'start', frame: currentFrame + start });
        // Encode interleaved PCM directly on the worklet. Output channels stay silent.
        for (let i = start; i < start + count; i++) {
            for (let channel = 0; channel < 2; channel++) {
                const sample = Math.max(-1, Math.min(1, input[channel]?.[i] ?? 0));
                this.block.setInt16(this.written * FRAME_BYTES + channel * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
            }
            this.frames++;
            this.written++;
            if (this.written === BLOCK_FRAMES && this.frames < this.limitFrames) {
                this.flush();
                this.block = new DataView(new ArrayBuffer(BLOCK_FRAMES * FRAME_BYTES));
            }
        }
        if (this.frames === this.limitFrames) {
            this.finish('limit');
            return false;
        }
        return true;
    }
}

registerProcessor('aether-dj-mix-recording', DjMixRecording);
