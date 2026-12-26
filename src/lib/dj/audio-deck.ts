import type { DjScratchControllerHandle } from './turntableScratchEngine';

const MAX_JOG_BEND = 0.08;
const MAX_FALLBACK_VELOCITY = 4.0;
const SCRATCH_FACTORY_KEY = '__aetherCreateDjScratchController';

export type DeckLoop = {
    enabled: boolean;
    startSec: number;
    endSec: number;
};

function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

function createFallbackScratchHandle(): DjScratchControllerHandle {
    let buffer: AudioBuffer | null = null;
    let scratching = false;
    let positionSec = 0;
    let velocity = 0;
    return {
        setDestination() {},
        setBuffer(next) {
            buffer = next;
            positionSec = 0;
            velocity = 0;
        },
        isScratching() {
            return scratching;
        },
        getPositionSec() {
            return buffer ? clamp(positionSec, 0, buffer.duration) : 0;
        },
        beginScratch(initialPositionSec) {
            scratching = true;
            velocity = 0;
            positionSec = buffer ? clamp(initialPositionSec, 0, buffer.duration) : 0;
        },
        scrubByDeltaSeconds(deltaSec, dtSec) {
            if (!scratching) return positionSec;
            const duration = buffer?.duration ?? 0;
            velocity = clamp(deltaSec / Math.max(0.004, dtSec), -MAX_FALLBACK_VELOCITY, MAX_FALLBACK_VELOCITY);
            positionSec = clamp(positionSec + deltaSec, 0, duration);
            return positionSec;
        },
        endScratch() {
            scratching = false;
            const finalPos = clamp(positionSec + velocity * 0.004, 0, buffer?.duration ?? 0);
            positionSec = finalPos;
            velocity = 0;
            return finalPos;
        },
        triggerSpinback(startPosSec, onComplete) {
            const duration = buffer?.duration ?? 0;
            positionSec = clamp(startPosSec - 1.1, 0, duration);
            scratching = false;
            velocity = 0;
            onComplete(positionSec);
        },
        cancelSpinback() {},
        dispose() {
            scratching = false;
        },
    };
}

export class AudioDeck {
    private readonly ctx: AudioContext;
    private destination: AudioNode;
    private buffer: AudioBuffer | null = null;
    private source: AudioBufferSourceNode | null = null;
    private pendingSeek: { source: AudioBufferSourceNode; when: number; offset: number } | null = null;
    private scratchController: DjScratchControllerHandle | null = null;
    private resumeAfterScratch = false;

    private startTimeSec = 0;
    private offsetSec = 0;
    private rate = 1;
    private jogBend = 0;
    private detuneCents = 0;
    private loop: DeckLoop = { enabled: false, startSec: 0, endSec: 0 };

    constructor(ctx: AudioContext, destination: AudioNode, private readonly onTrackEnded?: () => void) {
        this.ctx = ctx;
        this.destination = destination;
    }

    attachScratchController(controller: DjScratchControllerHandle) {
        this.scratchController?.dispose();
        this.scratchController = controller;
        if (this.buffer) controller.setBuffer(this.buffer);
    }

    private ensureScratchController(): DjScratchControllerHandle {
        if (!this.scratchController) {
            const factory = (globalThis as Record<string, unknown>)[SCRATCH_FACTORY_KEY] as
                | ((ctx: AudioContext, destination: AudioNode) => DjScratchControllerHandle)
                | undefined;
            this.scratchController = factory
                ? factory(this.ctx, this.destination)
                : createFallbackScratchHandle();
            if (this.buffer) this.scratchController.setBuffer(this.buffer);
        }
        return this.scratchController;
    }

    setDestination(destination: AudioNode) {
        this.destination = destination;
        this.scratchController?.setDestination(destination);
    }

    load(buffer: AudioBuffer | null) {
        this.stop();
        this.buffer = buffer;
        this.offsetSec = 0;
        this.jogBend = 0;
        this.scratchController?.setBuffer(buffer);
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
        return Boolean(this.source || this.pendingSeek || (this.scratchController?.isScratching() && this.resumeAfterScratch));
    }

    /** True when playAt() armed a future start on the Web Audio clock that has not yet begun sounding. */
    isArmedFutureStart(now = this.ctx.currentTime) {
        this.promoteScheduledSeek(now);
        return Boolean(this.source && this.startTimeSec > now + 1e-4);
    }

    /** True only when the audio buffer source is actually sounding at `now` (never while merely armed for later). */
    isActivelySounding(now = this.ctx.currentTime) {
        this.promoteScheduledSeek(now);
        return Boolean(
            (this.source && this.startTimeSec <= now + 1e-4) ||
            (this.scratchController?.isScratching() && this.resumeAfterScratch),
        );
    }

    /** Returns the scheduled AudioContext start time when armed via playAt(), otherwise null. */
    getScheduledStartTime(now = this.ctx.currentTime): number | null {
        return this.isArmedFutureStart(now) ? this.startTimeSec : null;
    }

    isScratching() {
        return Boolean(this.scratchController?.isScratching());
    }

    getBuffer() {
        return this.buffer;
    }

    getDurationSec() {
        return this.buffer?.duration ?? 0;
    }

    private getSourceRate() {
        return clamp(this.rate * (1 + this.jogBend), 0.25, 4);
    }

    getJogBend() {
        return this.jogBend;
    }

    getEffectivePlaybackRate() {
        return this.getSourceRate() * 2 ** (this.detuneCents / 1200);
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

        if (this.scratchController?.isScratching()) {
            return this.scratchController.getPositionSec();
        }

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

    /**
     * Jump without losing time: the new place starts on the audio clock at the moment the old one stops.
     * `target` gets the track position of that moment and gives the new one. A running loop moves along or is left
     * when the jump leads out of it. Null when the jump, or the moved loop, would leave the track.
     */
    jump(target: (positionSec: number) => number, { moveLoop = false } = {}): { offsetSec: number; loop: DeckLoop } | null {
        this.cancelScheduledSeek();
        const buf = this.buffer;
        if (!buf || this.isScratching()) return null;
        // The sound card is fed one buffer ahead: a cut inside that buffer would come too late.
        const sounding = this.isActivelySounding(), when = this.ctx.currentTime + Math.max(0.012, (this.ctx.baseLatency || 0) + 0.005);
        const from = this.positionAt(sounding ? when : this.ctx.currentTime), offsetSec = target(from);
        if (!(offsetSec >= 0 && offsetSec < buf.duration)) return null;
        let loop = this.loop;
        if (loop.enabled && moveLoop) {
            loop = { enabled: true, startSec: loop.startSec + offsetSec - from, endSec: loop.endSec + offsetSec - from };
            if (loop.startSec < 0 || loop.endSec > buf.duration) return null;
        } else if (loop.enabled && (offsetSec < loop.startSec || offsetSec >= loop.endSec)) loop = { ...loop, enabled: false };
        this.loop = loop;
        if (!sounding) this.seek(offsetSec);
        else {
            const replacement = this.startSource(when, offsetSec);
            if (!replacement) return null;
            this.pendingSeek = { source: replacement, when, offset: offsetSec };
            this.source!.stop(when);
        }
        return { offsetSec, loop };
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
            this.source.playbackRate.setValueAtTime(clamp(next * (1 + this.jogBend), 0.25, 4), now);
        }

        this.rate = next;
    }

    /** Temporary CDJ outer-rim pitch bend (-0.08 .. +0.08) without stopping playback. */
    setJogBend(bendRatio: number) {
        const next = clamp(bendRatio, -MAX_JOG_BEND, MAX_JOG_BEND);
        if (Math.abs(next - this.jogBend) < 0.0001) return;
        this.cancelScheduledSeek();

        if (this.source) {
            const now = this.ctx.currentTime;
            this.offsetSec = this.positionAt(now);
            this.startTimeSec = now;
            this.source.playbackRate.setValueAtTime(clamp(this.rate * (1 + next), 0.25, 4), now);
        }
        this.jogBend = next;
    }

    /** Touching the vinyl platter face holds playback and switches to bidirectional scratch. */
    beginScratch() {
        if (!this.buffer || this.scratchController?.isScratching()) return;
        this.cancelScheduledSeek();
        const pos = this.getCurrentTimeSec();
        const wasPlaying = Boolean(this.source);
        this.stopSource();
        this.offsetSec = pos;
        this.resumeAfterScratch = wasPlaying;
        this.ensureScratchController().beginScratch(pos);
    }

    /** Scrub vinyl forward (+) or backward (-) by deltaSec over dtSec. */
    scrubScratch(deltaSec: number, dtSec: number) {
        if (!this.buffer) return 0;
        if (!this.scratchController?.isScratching()) {
            this.beginScratch();
        }
        const nextPos = this.ensureScratchController().scrubByDeltaSeconds(deltaSec, dtSec);
        this.offsetSec = nextPos;
        return nextPos;
    }

    /** Release the vinyl platter and smoothly resume forward motor playback if previously playing. */
    endScratch() {
        if (!this.scratchController?.isScratching()) return this.getCurrentTimeSec();
        const landed = this.scratchController.endScratch();
        this.offsetSec = landed;
        const shouldResume = this.resumeAfterScratch;
        this.resumeAfterScratch = false;
        if (shouldResume && this.buffer && landed < this.buffer.duration - 0.005) {
            this.play();
        }
        return landed;
    }

    /** Rapid counter-clockwise backspin gesture with smooth friction decay. */
    spinback(onLanded?: (positionSec: number) => void) {
        if (!this.buffer) return;
        const startPos = this.getCurrentTimeSec();
        const wasPlaying = Boolean(this.source);
        this.stopSource();
        this.resumeAfterScratch = false;
        this.ensureScratchController().triggerSpinback(startPos, (landed) => {
            this.offsetSec = landed;
            if (wasPlaying && landed < (this.buffer?.duration ?? 0) - 0.01) {
                this.play();
            }
            onLanded?.(landed);
        });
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
        source.playbackRate.value = this.getSourceRate();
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
        if (this.scratchController?.isScratching()) {
            this.resumeAfterScratch = false;
            this.offsetSec = this.scratchController.endScratch();
            return;
        }
        if (!this.isPlaying()) return;
        this.offsetSec = this.getCurrentTimeSec();
        this.stopSource();
    }

    stop() {
        if (this.scratchController?.isScratching()) {
            this.resumeAfterScratch = false;
            this.scratchController.endScratch();
        }
        this.scratchController?.cancelSpinback();
        this.stopSource();
        this.offsetSec = 0;
        this.jogBend = 0;
    }

    dispose() {
        this.stop();
        this.scratchController?.dispose();
        this.scratchController = null;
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

