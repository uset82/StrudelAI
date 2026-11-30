export type DeckLoop = {
    enabled: boolean;
    startSec: number;
    endSec: number;
};

function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

export class AudioDeck {
    private readonly ctx: AudioContext;
    private destination: AudioNode;
    private buffer: AudioBuffer | null = null;
    private source: AudioBufferSourceNode | null = null;
    private pendingSeek: { source: AudioBufferSourceNode; when: number; offset: number } | null = null;

    private startTimeSec = 0;
    private offsetSec = 0;
    private rate = 1;
    private detuneCents = 0;
    private loop: DeckLoop = { enabled: false, startSec: 0, endSec: 0 };

    constructor(ctx: AudioContext, destination: AudioNode, private readonly onTrackEnded?: () => void) {
        this.ctx = ctx;
        this.destination = destination;
    }

    setDestination(destination: AudioNode) {
        this.destination = destination;
    }

    load(buffer: AudioBuffer | null) {
        this.stop();
        this.buffer = buffer;
        this.offsetSec = 0;
        this.loop = {
            enabled: false,
            startSec: 0,
            endSec: buffer?.duration ?? 0,
        };
    }

    isLoaded() {
        return Boolean(this.buffer);
    }

    isPlaying() {
        this.promoteScheduledSeek();
        return Boolean(this.source || this.pendingSeek);
    }

    getDurationSec() {
        return this.buffer?.duration ?? 0;
    }

    getEffectivePlaybackRate() {
        return this.rate * 2 ** (this.detuneCents / 1200);
    }

    getRateMultiplierFromPitch() {
        return 2 ** (this.detuneCents / 1200);
    }

    isLooping() {
        return this.loop.enabled;
    }

    hasScheduledSeek() {
        this.promoteScheduledSeek();
        return Boolean(this.pendingSeek);
    }

    getCurrentTimeSec(now = this.ctx.currentTime) {
        this.promoteScheduledSeek(now);
        return this.positionAt(now);
    }

    private positionAt(now: number) {
        const buf = this.buffer;
        if (!buf) return 0;

        if (!this.source) {
            return clamp(this.offsetSec, 0, buf.duration);
        }

        const elapsed = Math.max(0, now - this.startTimeSec);
        let pos = this.offsetSec + elapsed * this.getEffectivePlaybackRate();

        if (this.loop.enabled && this.loop.endSec > this.loop.startSec) {
            const loopLen = this.loop.endSec - this.loop.startSec;
            if (loopLen > 0 && pos >= this.loop.endSec) {
                pos = this.loop.startSec + ((pos - this.loop.startSec) % loopLen);
            }
        }

        return clamp(pos, 0, buf.duration);
    }

    seek(sec: number) {
        const buf = this.buffer;
        if (!buf) return;
        const next = clamp(sec, 0, buf.duration);

        if (!this.isPlaying()) {
            this.offsetSec = next;
            return;
        }

        this.stopSource();
        this.offsetSec = next;
        this.play();
    }

    /** Schedule a replacement source on the audio clock; no timer drives the cut. */
    scheduleSeek(when: number, offsetSec: number) {
        this.promoteScheduledSeek();
        if (!this.source || !this.buffer || this.pendingSeek || this.loop.enabled ||
            !Number.isFinite(when) || when < this.ctx.currentTime + 0.010 ||
            !Number.isFinite(offsetSec) || offsetSec < 0 || offsetSec >= this.buffer.duration) return false;
        const replacement = this.startSource(when, offsetSec);
        if (!replacement) return false;
        this.pendingSeek = { source: replacement, when, offset: offsetSec };
        this.source.stop(when);
        return true;
    }

    /** Manual edits cancel a pending phase jump without changing the current position. */
    cancelScheduledSeek() {
        this.promoteScheduledSeek();
        if (!this.pendingSeek) return false;
        const offset = this.positionAt(this.ctx.currentTime);
        const wasPlaying = Boolean(this.source);
        this.stopSource();
        this.offsetSec = offset;
        if (wasPlaying) this.play();
        return true;
    }

    setPlaybackRate(rate: number) {
        const next = clamp(rate, 0.25, 4);
        if (Math.abs(next - this.rate) < 0.000001) return;
        this.cancelScheduledSeek();

        if (this.source) {
            const now = this.ctx.currentTime;
            const pos = this.positionAt(now);
            this.offsetSec = pos;
            this.startTimeSec = now;
            this.source.playbackRate.setValueAtTime(next, now);
        }

        this.rate = next;
    }

    setDetuneCents(cents: number) {
        if (Math.abs(cents - this.detuneCents) < 0.000001) return;
        this.cancelScheduledSeek();
        if (this.source) {
            const now = this.ctx.currentTime;
            this.offsetSec = this.positionAt(now);
            this.startTimeSec = now;
            this.source.detune.setValueAtTime(cents, now);
        }
        this.detuneCents = cents;
    }

    setLoop(loop: DeckLoop) {
        this.cancelScheduledSeek();
        const buf = this.buffer;
        if (!buf) {
            this.loop = { ...loop };
            return;
        }

        const next: DeckLoop = {
            enabled: Boolean(loop.enabled),
            startSec: clamp(loop.startSec, 0, buf.duration),
            endSec: clamp(loop.endSec, 0, buf.duration),
        };
        if (next.endSec <= next.startSec) {
            next.enabled = false;
        }

        if (this.source) {
            const now = this.ctx.currentTime;
            this.offsetSec = this.positionAt(now);
            this.startTimeSec = now;
        }
        this.loop = next;

        if (this.source) {
            this.source.loop = next.enabled;
            if (next.enabled) {
                this.source.loopStart = next.startSec;
                this.source.loopEnd = next.endSec;
            }
        }
    }

    play() {
        if (this.isPlaying()) return;
        const when = this.ctx.currentTime;
        this.source = this.startSource(when, this.offsetSec);
        this.startTimeSec = when;
    }

    /** Arm a stopped file once on the audio clock. pause()/stop() also disarm future starts. */
    playAt(when: number, offset: number) {
        if (!this.buffer || this.isPlaying() || !Number.isFinite(when) || when <= this.ctx.currentTime ||
            !Number.isFinite(offset) || offset < 0 || offset >= this.buffer.duration) return false;
        this.source = this.startSource(when, offset);
        this.startTimeSec = when;
        this.offsetSec = offset;
        return this.source !== null;
    }

    private startSource(when: number, offset: number) {
        const buf = this.buffer;
        if (!buf) return null;

        const source = this.ctx.createBufferSource();
        source.buffer = buf;
        source.playbackRate.value = this.rate;
        source.detune.value = this.detuneCents;
        source.loop = this.loop.enabled;
        if (this.loop.enabled) {
            source.loopStart = this.loop.startSec;
            source.loopEnd = this.loop.endSec;
        }

        source.connect(this.destination);
        source.onended = () => {
            source.disconnect();
            this.promoteScheduledSeek();
            if (this.source !== source) return;
            this.source = null;
            this.startTimeSec = 0;
            if (!this.pendingSeek) {
                this.offsetSec = 0;
                this.onTrackEnded?.();
            }
        };

        source.start(when, offset);
        return source;
    }

    pause() {
        if (!this.isPlaying()) return;
        this.offsetSec = this.getCurrentTimeSec();
        this.stopSource();
    }

    stop() {
        this.stopSource();
        this.offsetSec = 0;
    }

    private releaseSource(node: AudioBufferSourceNode) {
        try {
            node.onended = null;
        } catch { /* ignore */ }
        try {
            node.stop();
        } catch { /* ignore */ }
        try {
            node.disconnect();
        } catch { /* ignore */ }
    }

    private promoteScheduledSeek(now = this.ctx.currentTime) {
        if (!this.pendingSeek || now < this.pendingSeek.when) return;
        this.source = this.pendingSeek.source;
        this.startTimeSec = this.pendingSeek.when;
        this.offsetSec = this.pendingSeek.offset;
        this.pendingSeek = null;
    }

    private stopSource() {
        this.promoteScheduledSeek();
        if (this.pendingSeek) this.releaseSource(this.pendingSeek.source);
        if (this.source) this.releaseSource(this.source);
        this.pendingSeek = null;
        this.source = null;
        this.startTimeSec = 0;
    }
}

