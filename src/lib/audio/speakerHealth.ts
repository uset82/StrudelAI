/**
 * DJ4.16: Speaker health — separates real hardware underruns from intentional musical rests.
 *
 * A silence is an intentional rest when it lasts one or two beats (within one frame) or was
 * declared with `declareRest(beats)`. Any other silence after music has been heard is a real
 * underrun and is counted with its duration. The tracker never opens an audio context; the
 * caller feeds it levels or silent frames.
 */

import type { SpeakerHealthReport } from '@/lib/dj/dj4Contracts';

export type CaptureMode = SpeakerHealthReport['captureMode'];

export interface SpeakerHealthOptions {
    /** Monotonic clock in ms. Defaults to `performance.now()`. */
    now?: () => number;
    /** Expected output latency hint in seconds (matches superdough's `AUDIO_BUFFER_SECONDS`). */
    latencyHintSec?: number;
    /** Tempo used to measure one beat in ms. Defaults to 120 BPM. */
    bpm?: number;
    /** Frame length in ms; the tolerance for "lasts exactly 1 or 2 beats". Defaults to 100 ms. */
    tickMs?: number;
    /** Linear level at or below which a frame counts as silent. Defaults to 1e-4. */
    silenceThreshold?: number;
}

const DEFAULT_LATENCY_HINT_SEC = 0.03;
const DEFAULT_TICK_MS = 100;
const DEFAULT_BPM = 120;
const DEFAULT_SILENCE = 1e-4;

/** 1-beat and 2-beat rests are intentional; anything else is an underrun. */
export const INTENTIONAL_REST_BEATS = [1, 2] as const;

export class SpeakerHealthTracker {
    private readonly clock: () => number;
    private readonly tickMs: number;
    private readonly silenceThreshold: number;
    private latencyHintSec: number;
    private bpm: number;
    private captureMode: CaptureMode = 'off';

    private underrunCount = 0;
    private underrunTotalMs = 0;
    private lastUnderrunAtMs: number | null = null;
    private intentionalRestCount = 0;

    private heardSound = false;
    private silentSinceMs: number | null = null;
    private silentFrames = 0;
    private declaredRestMs = 0;
    private lastFrameAtMs: number | null = null;
    private countedOngoing = false;
    private ongoingCountedMs = 0;

    constructor(options: SpeakerHealthOptions = {}) {
        this.clock = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
        this.tickMs = Math.max(1, options.tickMs ?? DEFAULT_TICK_MS);
        this.silenceThreshold = options.silenceThreshold ?? DEFAULT_SILENCE;
        this.latencyHintSec = options.latencyHintSec ?? DEFAULT_LATENCY_HINT_SEC;
        this.bpm = Math.max(20, Math.min(400, options.bpm ?? DEFAULT_BPM));
    }

    setTempo(bpm: number): void {
        if (Number.isFinite(bpm) && bpm > 0) this.bpm = Math.max(20, Math.min(400, bpm));
    }

    setLatencyHintSec(sec: number): void {
        if (Number.isFinite(sec) && sec >= 0) this.latencyHintSec = sec;
    }

    setCaptureMode(mode: CaptureMode): void {
        this.captureMode = mode;
    }

    /** Declare that the next `beats` (1 or 2) of silence are a musical rest, not a dropout. */
    declareRest(beats: number): void {
        if (!Number.isFinite(beats) || beats <= 0) return;
        const beatMs = 60_000 / this.bpm;
        this.declaredRestMs = Math.max(this.declaredRestMs, beats * beatMs);
    }

    /** Feed a linear level (RMS or peak). At or below the threshold the frame is silent. */
    sample(level: number, atMs?: number): void {
        this.frame(!(level > this.silenceThreshold), atMs);
    }

    /** Feed an explicit frame state. */
    frame(silent: boolean, atMs?: number): void {
        const at = atMs ?? this.clock();
        if (this.lastFrameAtMs !== null && at < this.lastFrameAtMs) return;
        this.lastFrameAtMs = at;
        if (silent) {
            if (!this.heardSound) return; // nothing has played yet: not a dropout
            if (this.silentSinceMs === null) {
                this.silentSinceMs = at;
                this.silentFrames = 0;
                this.countedOngoing = false;
                this.ongoingCountedMs = 0;
            }
            this.silentFrames += 1;
            // A silence that has outlasted a 2-beat rest is already a real underrun. It is counted
            // once and its duration is kept up to date until sound returns.
            if (this.silenceDurationMs(at) > this.restWindowMs()) {
                this.countOngoing(at);
            }
            return;
        }
        // Sound is back: close the silence and classify it.
        if (this.silentSinceMs !== null) {
            const durationMs = Math.max(0, at - this.silentSinceMs);
            const wasCounted = this.countedOngoing;
            const countedMs = this.ongoingCountedMs;
            this.silentSinceMs = null;
            this.silentFrames = 0;
            this.countedOngoing = false;
            this.ongoingCountedMs = 0;
            if (wasCounted) {
                // Extend the ongoing estimate to the exact moment sound returned.
                this.underrunTotalMs = Math.max(0, this.underrunTotalMs - countedMs + durationMs);
                this.lastUnderrunAtMs = at;
            }
            if (!wasCounted) this.classifySilence(durationMs, at);
        }
        this.heardSound = true;
        this.declaredRestMs = Math.max(0, this.declaredRestMs - this.tickMs);
    }

    /** Close observation (e.g. take ended): ongoing silence is not counted as a dropout. */
    end(): void {
        if (this.silentSinceMs !== null && !this.countedOngoing) {
            // A finished take's tail silence is not a dropout.
            this.silentSinceMs = null;
            this.silentFrames = 0;
        }
    }

    reset(): void {
        this.underrunCount = 0;
        this.underrunTotalMs = 0;
        this.lastUnderrunAtMs = null;
        this.intentionalRestCount = 0;
        this.heardSound = false;
        this.silentSinceMs = null;
        this.silentFrames = 0;
        this.declaredRestMs = 0;
        this.lastFrameAtMs = null;
        this.countedOngoing = false;
        this.ongoingCountedMs = 0;
    }

    report(): SpeakerHealthReport {
        const beatMs = 60_000 / this.bpm;
        const twoBeats = beatMs * Math.max(...INTENTIONAL_REST_BEATS);
        const ongoingMs = this.silentSinceMs !== null ? Math.max(0, (this.lastFrameAtMs ?? this.clock()) - this.silentSinceMs) : 0;
        const stalled = (this.countedOngoing && ongoingMs >= twoBeats) || this.underrunTotalMs >= 2_000;
        return {
            underrunCount: this.underrunCount,
            underrunTotalMs: Math.round(this.underrunTotalMs),
            lastUnderrunAtMs: this.lastUnderrunAtMs,
            intentionalRestCount: this.intentionalRestCount,
            captureMode: this.captureMode,
            latencyHintSec: this.latencyHintSec,
            status: stalled ? 'stalled' : this.underrunCount > 0 ? 'degraded' : 'healthy',
        };
    }

    private beatMs(): number {
        return 60_000 / this.bpm;
    }

    /** Longest silence that still counts as an intentional 1- or 2-beat rest. */
    private restWindowMs(): number {
        const beatMs = this.beatMs();
        return Math.max(...INTENTIONAL_REST_BEATS) * beatMs + this.tickMs;
    }

    private silenceDurationMs(atMs: number): number {
        return this.silentSinceMs === null ? 0 : Math.max(0, atMs - this.silentSinceMs);
    }

    private isIntentionalRest(durationMs: number): boolean {
        const beatMs = this.beatMs();
        const tolerance = this.tickMs;
        const beatAligned = INTENTIONAL_REST_BEATS.some((beats) => Math.abs(durationMs - beats * beatMs) <= tolerance);
        return beatAligned || (this.declaredRestMs > 0 && durationMs <= this.declaredRestMs + tolerance);
    }

    private classifySilence(durationMs: number, endedAtMs: number): void {
        if (this.isIntentionalRest(durationMs)) {
            this.intentionalRestCount += 1;
            this.declaredRestMs = Math.max(0, this.declaredRestMs - durationMs);
            return;
        }
        this.underrunCount += 1;
        this.underrunTotalMs += durationMs;
        this.lastUnderrunAtMs = endedAtMs;
    }

    private countOngoing(atMs: number): void {
        // Already counted as it happened; keep the total up to date until sound returns.
        if (this.silentSinceMs === null) return;
        const durationMs = Math.max(0, atMs - this.silentSinceMs);
        if (!this.countedOngoing) {
            this.underrunCount += 1;
            this.lastUnderrunAtMs = atMs;
            this.countedOngoing = true;
            this.ongoingCountedMs = durationMs;
            this.underrunTotalMs += durationMs;
        } else {
            // Replace the previous ongoing estimate with the latest duration.
            this.underrunTotalMs = Math.max(0, this.underrunTotalMs - this.ongoingCountedMs + durationMs);
            this.ongoingCountedMs = durationMs;
            this.lastUnderrunAtMs = atMs;
        }
    }
}

/** Convenience: build a report for a capture mode without starting a tracker. */
export function speakerHealthReport(overrides: Partial<SpeakerHealthReport> = {}): SpeakerHealthReport {
    return {
        underrunCount: 0,
        underrunTotalMs: 0,
        lastUnderrunAtMs: null,
        intentionalRestCount: 0,
        captureMode: 'off',
        latencyHintSec: DEFAULT_LATENCY_HINT_SEC,
        status: 'healthy',
        ...overrides,
    };
}

/** Choose the recording capture mode from the browser's flags. */
export function captureModeFor(options: { recording?: boolean; video?: boolean }): CaptureMode {
    if (!options.recording) return 'off';
    return options.video ? 'wav_video' : 'wav';
}
