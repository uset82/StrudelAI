/**
 * DJ4.05–06: Common monotonic performance timeline.
 *
 * One ordered log shared by browser, service and tests. Every milestone carries a monotonic
 * timestamp (ms), the musical position it was observed at, and deltas from the previous
 * observation in both milliseconds and meter-aware bars. Tempo glides are integrated exactly
 * (linear BPM ramp) instead of assuming a constant bar length. An unmeasured hop is marked
 * `missingObservation: true` with `null` deltas — it is never silently reported as `0`.
 */

import {
    PERFORMANCE_TIMELINE_MILESTONES,
    type PerformanceTimelineEvent,
    type PerformanceTimelineMilestone,
    type PerformerIntentNote,
} from '@/lib/dj/dj4Contracts';
import { quartersIn } from '../strudel/meter';

export interface MusicalPosition {
    /** 1-based bar number, or null until a position has been observed. */
    bar: number | null;
    /** 1-based beat inside the bar (quarter-note units, fractional allowed). Null when bar is null. */
    beat: number | null;
    meter: string;
    bpm: number;
}

export interface TimelineRecordOptions {
    /** Explicit monotonic timestamp. Defaults to the injected clock. Clamped so the log never goes backwards. */
    atMs?: number;
    /** Musical position at the event. Defaults to the position derived from the tempo/position model. */
    bar?: number;
    beat?: number;
    requestId?: string;
    note?: string;
    /** Caller knows the hop from the previous observation was not measured: deltas stay null. */
    missingObservation?: boolean;
    /** Measure deltas against a specific earlier event instead of the previous one. */
    fromEventId?: string;
}

export interface PerformanceTimelineOptions {
    /** Monotonic clock in milliseconds. Defaults to `performance.now()`. */
    now?: () => number;
    meter?: string;
    bpm?: number;
    /** Ring buffer cap; oldest events are dropped first. Defaults to 2048. */
    maxEvents?: number;
}

export interface PerformanceTimelineSummary {
    eventCount: number;
    intentCount: number;
    durationMs: number;
    barSpan: number;
    missingObservationCount: number;
    missingMilestones: PerformanceTimelineMilestone[];
    rejectedIntentCount: number;
    retryCount: number;
}

interface TempoSegment {
    startMs: number;
    /** End of a linear ramp; null means the segment holds its BPM forever. */
    endMs: number | null;
    bpmStart: number;
    bpmEnd: number;
    meter: string;
}

interface PositionAnchor {
    atMs: number;
    barPosition: number;
    meter: string;
}

const DEFAULT_BPM = 120;
const DEFAULT_METER = '4/4';

function finiteOr(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampBpm(bpm: number): number {
    return Math.min(400, Math.max(20, bpm));
}

/**
 * Monotonic, meter-aware performance timeline.
 *
 * Musical position is `anchor.barPosition + barsBetween(anchor.atMs, atMs)`, where
 * `barsBetween` integrates the tempo segments. A bar is one Strudel cycle: its length in
 * milliseconds is `(60_000 / bpm) * quartersIn(meter)` — 3 quarters in 3/4, 3.5 in 7/8.
 */
export class PerformanceTimeline {
    private readonly clock: () => number;
    private readonly maxEvents: number;
    private readonly segments: TempoSegment[] = [];
    private events: PerformanceTimelineEvent[] = [];
    private intents: PerformerIntentNote[] = [];
    private anchor: PositionAnchor | null = null;
    private lastAtMs: number | null = null;
    private sequence = 0;
    private missingObservationCount = 0;

    constructor(options: PerformanceTimelineOptions = {}) {
        this.clock = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
        this.maxEvents = Math.max(1, Math.trunc(options.maxEvents ?? 2048));
        const meter = options.meter ?? DEFAULT_METER;
        const bpm = clampBpm(finiteOr(options.bpm, DEFAULT_BPM));
        this.segments.push({ startMs: -Infinity, endMs: null, bpmStart: bpm, bpmEnd: bpm, meter });
    }

    /** Current monotonic time on this timeline's clock. */
    now(): number {
        return this.clock();
    }

    /** The active meter. */
    get meter(): string {
        return this.segmentAt(this.clock()).meter;
    }

    /** BPM at the given monotonic timestamp (interpolated inside a glide). */
    bpmAt(atMs: number): number {
        return this.bpmOf(this.segmentAt(atMs), atMs);
    }

    /**
     * A constant tempo from `atMs` on. If the previous segment was gliding, the ramp stops at
     * `atMs` with the BPM it had reached there, so no bar time is lost or invented.
     */
    setTempo(input: { atMs?: number; bpm: number; meter?: string }): void {
        const atMs = finiteOr(input.atMs, this.clock());
        const bpm = clampBpm(input.bpm);
        const current = this.segmentAt(atMs);
        const meter = input.meter ?? current.meter;
        this.closeAt(atMs);
        this.segments.push({ startMs: atMs, endMs: null, bpmStart: bpm, bpmEnd: bpm, meter });
        if (this.anchor && this.anchor.meter !== meter) {
            // Keep bar continuity across a meter change: re-anchor the current bar position.
            const position = this.positionAt(atMs);
            this.anchor = {
                atMs,
                barPosition: (position.bar ?? 0) + this.fractionInBar(atMs, current.meter),
                meter,
            };
        }
    }

    /**
     * Linear tempo ramp from the BPM at `atMs` to `bpm` at `toMs`, then constant. Linear in
     * BPM means quarters elapsed over the ramp are the exact integral `(bpmA + bpmB) / 2 * dt`.
     */
    glideTempo(input: { atMs?: number; toMs: number; bpm: number; meter?: string }): void {
        const atMs = finiteOr(input.atMs, this.clock());
        const toMs = Math.max(atMs, input.toMs);
        const target = clampBpm(input.bpm);
        const current = this.segmentAt(atMs);
        const startBpm = this.bpmOf(current, atMs);
        const meter = input.meter ?? current.meter;
        this.closeAt(atMs);
        this.segments.push({ startMs: atMs, endMs: toMs, bpmStart: startBpm, bpmEnd: target, meter });
        this.segments.push({ startMs: toMs, endMs: null, bpmStart: target, bpmEnd: target, meter });
    }

    /** Observe the musical position (bar/beat) at a monotonic timestamp. */
    syncPosition(input: { atMs?: number; bar: number; beat?: number; meter?: string; bpm?: number }): void {
        const atMs = finiteOr(input.atMs, this.clock());
        const meter = input.meter ?? this.segmentAt(atMs).meter;
        if (input.bpm !== undefined) {
            this.setTempo({ atMs, bpm: input.bpm, meter });
        }
        const quarters = quartersIn(meter);
        const beat = finiteOr(input.beat, 1);
        this.anchor = {
            atMs,
            barPosition: input.bar + (beat - 1) / quarters,
            meter,
        };
    }

    /** Musical position at a timestamp. `bar`/`beat` are null until `syncPosition` has been called. */
    positionAt(atMs: number = this.clock()): MusicalPosition {
        const segment = this.segmentAt(atMs);
        const bpm = this.bpmOf(segment, atMs);
        if (!this.anchor) {
            return { bar: null, beat: null, meter: segment.meter, bpm };
        }
        const barPosition = this.anchor.barPosition + this.barsBetween(this.anchor.atMs, atMs);
        const bar = Math.floor(barPosition + 1e-9);
        const quarters = quartersIn(segment.meter);
        const beat = 1 + (barPosition - bar) * quarters;
        return { bar, beat, meter: segment.meter, bpm };
    }

    /**
     * Meter-aware bars elapsed between two monotonic timestamps. Integrates each tempo segment
     * (including linear glides) and divides quarters by the meter's quarters per bar.
     */
    barsBetween(fromMs: number, toMs: number): number {
        if (!(toMs > fromMs)) return 0;
        const points = new Set<number>([fromMs, toMs]);
        for (const segment of this.segments) {
            if (segment.startMs > fromMs && segment.startMs < toMs) points.add(segment.startMs);
            if (segment.endMs !== null && segment.endMs > fromMs && segment.endMs < toMs) points.add(segment.endMs);
        }
        const ordered = [...points].sort((a, b) => a - b);
        let bars = 0;
        for (let i = 0; i < ordered.length - 1; i += 1) {
            const a = ordered[i];
            const b = ordered[i + 1];
            if (b <= a) continue;
            const segment = this.segmentAt((a + b) / 2);
            const quarters = ((this.bpmOf(segment, a) + this.bpmOf(segment, b)) / 2) * ((b - a) / 60_000);
            bars += quarters / quartersIn(segment.meter);
        }
        return bars;
    }

    /**
     * Append a milestone. Timestamps are clamped to be non-decreasing; a clock that went
     * backwards marks the hop as a missing observation rather than inventing a delta.
     */
    record(milestone: PerformanceTimelineMilestone, options: TimelineRecordOptions = {}): PerformanceTimelineEvent {
        const rawAt = finiteOr(options.atMs, this.clock());
        const previous = this.events[this.events.length - 1];
        let atMs = rawAt;
        let regressed = false;
        if (this.lastAtMs !== null && rawAt < this.lastAtMs) {
            atMs = this.lastAtMs;
            regressed = true;
        }
        this.lastAtMs = atMs;

        const position = this.positionAt(atMs);
        const meter = position.meter;
        const bpm = position.bpm;
        const bar = options.bar ?? position.bar;
        const beat = options.beat ?? (options.bar === undefined ? position.beat : 1);

        const reference = options.fromEventId !== undefined
            ? this.events.find((event) => event.id === options.fromEventId)
            : previous;
        // A hop with no earlier observation (the first event, a named reference that is not in
        // the log, a caller-declared gap, or a regressed clock) stays unmeasured: null deltas.
        const unmeasured = Boolean(options.missingObservation) || regressed || reference === undefined;

        const deltaMs = unmeasured ? null : atMs - reference!.atMs;
        const deltaBars = unmeasured ? null : this.barsBetween(reference!.atMs, atMs);
        if (unmeasured) this.missingObservationCount += 1;

        const event: PerformanceTimelineEvent = {
            id: `tl_${++this.sequence}`,
            milestone,
            atMs,
            bar,
            beat,
            meter,
            bpm,
            ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
            deltaMs,
            deltaBars,
            ...(unmeasured ? { missingObservation: true } : {}),
            ...(options.note !== undefined ? { note: options.note } : regressed ? { note: 'clock regressed; timestamp clamped' } : {}),
        };
        this.events.push(event);
        if (this.events.length > this.maxEvents) {
            this.events = this.events.slice(this.events.length - this.maxEvents);
        }
        return event;
    }

    /** Record an intended performer action (executed, postponed, or abandoned) with its reason. */
    noteIntent(note: PerformerIntentNote): PerformerIntentNote {
        const copy: PerformerIntentNote = { ...note };
        this.intents.push(copy);
        if (this.intents.length > this.maxEvents) {
            this.intents = this.intents.slice(this.intents.length - this.maxEvents);
        }
        return copy;
    }

    /** Convenience: record a rejected / postponed move and its reason in one call. */
    recordRejectedMove(input: {
        id?: string;
        intendedBar: number;
        beat?: number;
        action: string;
        reason: string;
        relatedRequestId?: string;
        status?: 'postponed' | 'abandoned';
    }): PerformerIntentNote {
        return this.noteIntent({
            id: input.id ?? `intent_${this.intents.length + 1}`,
            intendedBar: input.intendedBar,
            ...(input.beat !== undefined ? { beat: input.beat } : {}),
            action: input.action,
            status: input.status ?? 'postponed',
            reason: input.reason,
            ...(input.relatedRequestId !== undefined ? { relatedRequestId: input.relatedRequestId } : {}),
        });
    }

    /** Ordered copy of every recorded milestone. */
    snapshot(): PerformanceTimelineEvent[] {
        return this.events.map((event) => ({ ...event }));
    }

    /** Ordered copy of every performer intent note. */
    intentNotes(): PerformerIntentNote[] {
        return this.intents.map((intent) => ({ ...intent }));
    }

    summary(): PerformanceTimelineSummary {
        const first = this.events[0];
        const last = this.events[this.events.length - 1];
        const present = new Set(this.events.map((event) => event.milestone));
        const retries = new Map<string, number>();
        for (const event of this.events) {
            if (event.requestId === undefined) continue;
            // A retry is the same request id received again; arming/scheduling it is normal progress.
            if (event.milestone === 'cmd_received') {
                retries.set(event.requestId, (retries.get(event.requestId) ?? 0) + 1);
            }
        }
        let retryCount = 0;
        for (const count of retries.values()) retryCount += Math.max(0, count - 1);
        return {
            eventCount: this.events.length,
            intentCount: this.intents.length,
            durationMs: first && last ? last.atMs - first.atMs : 0,
            barSpan: first && last ? this.barsBetween(first.atMs, last.atMs) : 0,
            missingObservationCount: this.missingObservationCount,
            missingMilestones: PERFORMANCE_TIMELINE_MILESTONES.filter((milestone) => !present.has(milestone)),
            rejectedIntentCount: this.intents.filter((intent) => intent.status !== 'executed').length,
            retryCount,
        };
    }

    /** Plain JSON shape for handoff files and tests. */
    toJSON(): { events: PerformanceTimelineEvent[]; intents: PerformerIntentNote[] } {
        return { events: this.snapshot(), intents: this.intentNotes() };
    }

    private segmentAt(atMs: number): TempoSegment {
        let found = this.segments[0];
        for (const segment of this.segments) {
            if (segment.startMs <= atMs) found = segment;
            else break;
        }
        return found;
    }

    private bpmOf(segment: TempoSegment, atMs: number): number {
        if (segment.endMs === null || atMs <= segment.startMs) return segment.bpmStart;
        if (atMs >= segment.endMs) return segment.bpmEnd;
        const t = (atMs - segment.startMs) / (segment.endMs - segment.startMs);
        return segment.bpmStart + (segment.bpmEnd - segment.bpmStart) * t;
    }

    /** Stop the currently open glide at `atMs` with the BPM it reached there. */
    private closeAt(atMs: number): void {
        // Drop anything scheduled to start after `atMs` (e.g. the constant tail after a glide that is cut short).
        while (this.segments.length > 1 && this.segments[this.segments.length - 1].startMs >= atMs) {
            this.segments.pop();
        }
        const open = this.segments[this.segments.length - 1];
        if (!open) return;
        if (open.endMs !== null && open.endMs > atMs) {
            const reached = this.bpmOf(open, atMs);
            open.endMs = atMs;
            open.bpmEnd = reached;
        }
    }

    private fractionInBar(atMs: number, meter: string): number {
        if (!this.anchor) return 0;
        const barPosition = this.anchor.barPosition + this.barsBetween(this.anchor.atMs, atMs);
        return barPosition - Math.floor(barPosition + 1e-9);
    }
}

/** Build a timeline from plain data (e.g. a handoff JSON). */
export function createPerformanceTimeline(options?: PerformanceTimelineOptions): PerformanceTimeline {
    return new PerformanceTimeline(options);
}
