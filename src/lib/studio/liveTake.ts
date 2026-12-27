import { barBeats } from '../strudel/meter';
import { cpsToBpm, cycleOf, timeOf, type MusicClock, type TempoStep } from '../strudel/tempoMap';

/** Cycle numbers use Strudel's clock. Bar 1 starts at `origin` in that clock. */
export type LiveClock = MusicClock & {
    scheduledThrough: number;
    alarm?: (audioTime: number, callback: () => void) => () => void;
};
/** The tempo jumps to `bpm`, or glides there over `bars`. */
export type LiveTempo = Omit<TempoStep, 'cycle'>;
export type LiveTiming = {
    takeId: string;
    afterBar: number;
    quantize: 'next_beat' | 'next_bar' | 'next_phrase';
    /** The place inside the bar: 1 is the downbeat, 4.5 the last off-beat. */
    beat?: number;
    /** Put the controls back after this many beats. */
    forBeats?: number;
};
export type LiveChange = { track: string; kind: string; value: string | number | boolean };
/** `until` is the audio time at which a move with a length goes back. */
export type LiveBoundary = { bar: number; beat?: number; cycle: number; audioTime: number; secondsPerBar: number; until?: number };
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 140);
/** Notes are planned ahead, mixer moves are not: they need only the time to reach the audio thread. */
const mixerLead = .03;

/** "bar 60", or "bar 60, beat 4" away from the downbeat. */
export function livePlace(bar: number, beat = 1) {
    return beat === 1 ? `bar ${bar}` : `bar ${bar}, beat ${beat}`;
}

/** The bar a timed move asks for. A move on the next beat may still land in the bar that plays now. */
export function plannedBar(timing: Pick<LiveTiming, 'afterBar' | 'quantize'>, currentBar = timing.afterBar) {
    const from = Math.max(currentBar, timing.afterBar);
    if (timing.quantize === 'next_beat') return Math.max(1, from);
    return timing.quantize === 'next_bar' ? from + 1 : Math.ceil(from / 8) * 8 + 1;
}
export type LiveReceipt = {
    requestId: string;
    status: 'armed' | 'applied' | 'expired';
    targetBar: number;
    beat?: number;
    plannedBar?: number;
    actualBar?: number;
    lateMs?: number;
    leadBars?: number;
    shiftedFromBar?: number;
    notice?: string;
    reason?: string;
};
export type LiveEntry = {
    requestId: string;
    label: string;
    bar: number;
    beat?: number;
    plannedBar?: number;
    lateMs?: number;
    seconds: number;
    changes: LiveChange[];
};
export type LiveCueStatus = {
    requestId: string;
    label: string;
    plannedBar: number;
    targetBar: number;
    beat?: number;
    actualBar?: number;
    lateMs?: number;
    leadBars: number;
    status: 'armed' | 'applied' | 'expired';
    reason?: string;
    notice?: string;
    changes: LiveChange[];
};
export type LiveTakeSnapshot = {
    takeId: string;
    bar: number;
    section: string;
    recording: boolean;
    state: 'idle' | 'running' | 'tail' | 'ended';
    endBar: number;
    elapsedSeconds: number;
    /** The tempo that the take began with. */
    bpm?: number;
    /** The tempo now. */
    tempo?: number;
    beatInBar?: number;
    phrase?: number;
    beatsToNextCue?: number | null;
    next: { requestId: string; label: string; targetBar: number; beat?: number; leadBars?: number } | null;
    cues?: LiveCueStatus[];
    ledger: LiveEntry[];
};
export type LiveAppliedCheck = boolean | {
    applied: boolean;
    committedAt?: number;
    error?: string;
};
export type LiveTakeCommand = {
    requestId: string;
    timing: LiveTiming;
    label: string;
    changes: LiveChange[];
    /** Explicit target bar override (e.g., pre-built setlist cues). */
    targetBar?: number;
    /** When true (UI panel "Next bar"), auto-shift a late bar to the next free bar instead of silently expiring (F-010). */
    autoAdvanceLateBar?: boolean;
    /** The move changes only the mixer, so it can still be made after the notes of its beat were planned. */
    mixerOnly?: boolean;
    /** The tempo changes from this place on. */
    tempo?: LiveTempo;
    prepare: (at: LiveBoundary, current: () => boolean) => void | Promise<void>;
    applied?: () => LiveAppliedCheck;
    cancel?: () => void;
};
type Armed = {
    command: LiveTakeCommand;
    boundary: LiveBoundary;
    ready: boolean;
    plannedBar: number;
    missedInitialCheck?: boolean;
};
type TakeConfig = {
    bars: number;
    bpm: number;
    sections: { bar: number; name: string }[];
    tailSeconds: number;
    onTail?: () => void;
    onEnd?: () => void;
    onTempoDrift?: (expectedBpm: number) => void;
};
export type LiveTakeTicker = {
    setInterval: (fn: () => void, ms?: number) => number;
    clearInterval: (id: number) => void;
};
type Options = {
    clock: () => LiveClock | null;
    persist?: (snap: LiveTakeSnapshot) => void;
    previous?: LiveTakeSnapshot;
    ticker?: () => LiveTakeTicker | null;
    /** Puts all tempo changes of the take, each at its cycle, on the clock. */
    planTempo?: (steps: TempoStep[]) => void;
};
const tempoOf = (clock: LiveClock) => Math.round(cpsToBpm(1 / clock.secondsPerBar) * 10) / 10;
/** The beat is written down only when it isn't the downbeat. */
const onBeat = (beat = 1) => beat === 1 ? {} : { beat };
const empty: LiveTakeSnapshot = {
    takeId: '', bar: 0, section: '', recording: false, state: 'idle',
    endBar: 0, elapsedSeconds: 0, next: null, cues: [], ledger: [],
};

export class LiveTake {
    private view: LiveTakeSnapshot;
    private listeners = new Set<() => void>();
    private receipts = new Map<string, LiveReceipt>();
    private cueMap = new Map<string, LiveCueStatus>();
    private pending = new Map<string, Armed>();
    /** The tempo changes of this take, made or armed, by request. */
    private tempo = new Map<string, TempoStep>();
    private timer?: ReturnType<typeof setInterval> | number;
    private activeTicker?: LiveTakeTicker;
    private cancelEnd?: () => void;
    private cancelTail?: () => void;
    private tailStarted = false;
    private config?: TakeConfig;
    private origin = 0;
    private downbeat = 0;
    private end = 0;

    constructor(private options: Options) {
        const last = options.previous;
        this.view = last?.takeId ? { ...last, recording: false, next: null, state: 'ended', cues: last.cues ?? [] } : { ...empty };
        for (const entry of this.view.ledger) {
            this.receipts.set(entry.requestId, {
                requestId: entry.requestId,
                status: 'applied',
                targetBar: entry.bar,
                plannedBar: entry.plannedBar ?? entry.bar,
                actualBar: entry.bar,
                leadBars: 0,
            });
            if (!this.cueMap.has(entry.requestId)) {
                this.cueMap.set(entry.requestId, {
                    requestId: entry.requestId,
                    label: entry.label,
                    plannedBar: entry.plannedBar ?? entry.bar,
                    targetBar: entry.bar,
                    actualBar: entry.bar,
                    leadBars: 0,
                    status: 'applied',
                    changes: entry.changes,
                });
            }
        }
        if (this.cueMap.size && (!this.view.cues || !this.view.cues.length)) {
            this.view = { ...this.view, cues: Array.from(this.cueMap.values()) };
        }
    }

    snapshot = () => this.view;
    originCycle = () => this.origin;
    shiftOriginTo(nextOrigin: number) {
        if (!this.config || !Number.isInteger(nextOrigin) || nextOrigin <= this.origin) return this.origin;
        const clock = this.options.clock();
        if (!clock) return this.origin;
        this.origin = nextOrigin;
        this.downbeat = timeOf(clock, this.origin);
        this.scheduleEnd(clock);
        return this.origin;
    }
    subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
    receipt = (id: string) => this.receipts.get(id);
    cues = () => Array.from(this.cueMap.values());

    /** Is there still time to hear a change at this place? */
    isAhead(bar: number, beat = 1) {
        const clock = this.options.clock();
        return Boolean(this.config && clock) && this.origin + bar - 1 + (beat - 1) / barBeats() > clock!.cycle;
    }

    /** Refuse tempo mutations during an active take instead of ending the take (F-004). */
    requestTempoChange(nextBpm: number): { ok: boolean; reason?: string } {
        if (!this.config) return { ok: true };
        if (Math.abs(nextBpm - this.config.bpm) < 0.01) return { ok: true };
        return {
            ok: false,
            reason: `The take began at ${this.config.bpm} BPM. To change the tempo now, arm a Tempo move in the take panel.`,
        };
    }

    /** Record final settled mix values on the take ledger (F-005). */
    recordFinalMix(finalMix: Partial<Record<string, number>>) {
        const entries = Object.entries(finalMix).filter(([, value]) => typeof value === 'number' && Number.isFinite(value));
        if (!entries.length) return;
        const changes: LiveChange[] = entries.map(([track, value]) => ({ track, kind: 'finalGain', value: value as number }));
        const bar = this.view.endBar || this.view.bar || 1;
        const seconds = this.view.elapsedSeconds;
        const requestId = globalThis.crypto.randomUUID();
        this.receipts.set(requestId, { requestId, status: 'applied', targetBar: bar, plannedBar: bar, actualBar: bar, leadBars: 0 });
        this.cueMap.set(requestId, {
            requestId,
            label: 'Ramps settled at take end',
            plannedBar: bar,
            targetBar: bar,
            actualBar: bar,
            leadBars: 0,
            status: 'applied',
            changes,
        });
        this.publish({
            ledger: [...this.view.ledger, { requestId, label: 'Ramps settled at take end', bar, plannedBar: bar, seconds, changes }],
            cues: Array.from(this.cueMap.values()),
        }, true);
    }

    /** Log a manual studio action only after its audio change was accepted. */
    confirmNow(label: string, changes: LiveChange[]) {
        if (!this.config || this.tailStarted || !changes.length) return;
        const clock = this.options.clock();
        if (!clock) return;
        const seconds = Math.max(0, clock.audioTime - this.downbeat);
        const bar = Math.max(1, Math.min(this.config.bars, Math.floor(clock.cycle - this.origin) + 1));
        const requestId = globalThis.crypto.randomUUID();
        this.receipts.set(requestId, { requestId, status: 'applied', targetBar: bar, plannedBar: bar, actualBar: bar, leadBars: 0 });
        this.cueMap.set(requestId, {
            requestId, label, plannedBar: bar, targetBar: bar, actualBar: bar, leadBars: 0, status: 'applied', changes,
        });
        this.publish({
            ledger: [...this.view.ledger, { requestId, label, bar, plannedBar: bar, seconds, changes }],
            cues: Array.from(this.cueMap.values()),
        }, true);
    }

    cancel(requestId: string, reason: string) {
        // An audio gate may already have sounded while its JS receipt observer was asleep.
        if (this.pending.has(requestId)) this.reconcileNow();
        return this.canTakeBack(requestId) ? this.expire(requestId, reason) : this.receipt(requestId);
    }

    /** Once notes are planned in a new tempo, that tempo comes. */
    private canTakeBack(requestId: string) {
        const item = this.pending.get(requestId);
        return Boolean(item) && !(item!.command.tempo && item!.boundary.cycle <= (this.options.clock()?.scheduledThrough ?? 0));
    }

    /** Put every tempo change on the clock. What is armed keeps its bar, so it moves to another moment. */
    private planTempo() {
        if (!this.config) return;
        this.options.planTempo?.([...this.tempo.values()]);
        const clock = this.options.clock();
        if (!clock) return;
        for (const { command, boundary } of this.pending.values()) Object.assign(boundary, this.momentsOf(clock, boundary.cycle, command.timing.forBeats));
        this.scheduleEnd(clock);
    }

    private momentsOf(clock: LiveClock, cycle: number, forBeats?: number) {
        return {
            audioTime: timeOf(clock, cycle),
            secondsPerBar: clock.map ? 1 / clock.map.cpsAt(cycle) : clock.secondsPerBar,
            ...(forBeats ? { until: timeOf(clock, cycle + forBeats / barBeats()) } : {}),
        };
    }

    private scheduleEnd(clock: LiveClock) {
        const { bars, tailSeconds } = this.config!;
        this.cancelTail?.();
        this.cancelEnd?.();
        this.end = timeOf(clock, this.origin + bars) + tailSeconds;
        this.cancelTail = clock.alarm?.(this.end - tailSeconds, this.startTail);
        this.cancelEnd = clock.alarm?.(this.end, () => {
            this.startTail();
            this.tick();
            if (!this.config) return;
            this.publish({ elapsedSeconds: this.end - this.downbeat });
            this.stop();
        });
    }

    /** The first bar whose downbeat can still be changed. */
    nextBar() {
        const clock = this.options.clock();
        return clock && this.config ? Math.floor(Math.max(clock.cycle, clock.scheduledThrough) - this.origin) + 2 : this.view.bar + 1;
    }

    /** Where the first armed change of the score after a bar will sound. */
    nextScore(afterBar: number) {
        return [...this.pending.values()]
            .filter(({ command, boundary }) => boundary.bar > afterBar && command.changes.some(change => change.kind === 'source'))
            .sort((a, b) => a.boundary.cycle - b.boundary.cycle)[0]?.boundary;
    }

    /** Take back everything that is armed before a moment, except tempo changes: what comes later needs them. A score whose first notes are already planned still plays. */
    cancelBefore(audioTime: number, reason: string) {
        this.reconcileNow();
        const planned = this.options.clock()?.scheduledThrough ?? 0;
        for (const [id, { command, boundary }] of [...this.pending]) {
            if (!command.tempo && boundary.audioTime < audioTime - .0005 && (command.mixerOnly || boundary.cycle > planned)) this.expire(id, reason);
        }
    }

    /** Cancel every currently armed cue (F-011 Clear cues). */
    cancelAll(reason = 'Cleared by performer.') {
        this.reconcileNow();
        const ids = Array.from(this.pending.keys()).filter(id => this.canTakeBack(id));
        for (const id of ids) this.expire(id, reason);
        return ids.length;
    }

    /** Cancel the earliest upcoming armed cue (Phase 6 Esc shortcut). */
    cancelNext(reason = 'Cancelled next cue.') {
        this.reconcileNow();
        const first = this.firstPending(({ command }) => this.canTakeBack(command.requestId));
        if (!first) return undefined;
        return this.expire(first.command.requestId, reason);
    }

    private firstPending(wanted: (item: Armed) => boolean = () => true) {
        return Array.from(this.pending.values()).filter(wanted).sort((a, b) => a.boundary.cycle - b.boundary.cycle)[0];
    }

    private publish(patch: Partial<LiveTakeSnapshot>, save = false) {
        this.view = { ...this.view, ...patch };
        this.listeners.forEach(fn => fn());
        if (save) this.options.persist?.(this.view);
    }

    private publishNext() {
        const next = this.nextCue(this.firstPending(), this.view.bar);
        this.publish({ next, cues: Array.from(this.cueMap.values()) }, true);
    }

    private nextCue(first: Armed | undefined, currentBar: number): LiveTakeSnapshot['next'] {
        return first ? {
            requestId: first.command.requestId,
            label: first.command.label,
            targetBar: first.boundary.bar,
            ...onBeat(first.boundary.beat),
            leadBars: Math.max(0, first.boundary.bar - currentBar),
        } : null;
    }

    begin(config: TakeConfig) {
        if (this.config) throw Error('A take is already running.');
        const clock = this.options.clock();
        if (!clock || !(clock.secondsPerBar > 0)) throw Error('Run the Code mix before starting a take.');
        if (!Number.isInteger(config.bars) || config.bars < 1 || config.bars > 4096 ||
            !Number.isFinite(config.tailSeconds) || config.tailSeconds < 0 || config.tailSeconds > 60) {
            throw Error('Choose 1–4096 bars and a tail of 0–60 seconds.');
        }
        // Capture the actual transport rate. All audio ramps and the take end share this mapping.
        if (!Number.isFinite(config.bpm) || Math.abs(cpsToBpm(1 / clock.secondsPerBar) - config.bpm) > .1) {
            throw Error('The take tempo must match the playing Code transport.');
        }
        this.origin = Math.ceil(Math.max(clock.cycle, clock.scheduledThrough));
        this.tailStarted = false;
        this.downbeat = timeOf(clock, this.origin);
        this.config = { ...config, sections: config.sections.slice().sort((a, b) => a.bar - b.bar) };
        this.receipts.clear();
        this.cueMap.clear();
        this.pending.clear();
        this.tempo.clear();
        this.publish({
            ...empty,
            takeId: globalThis.crypto.randomUUID(),
            state: 'running',
            endBar: config.bars,
            bpm: config.bpm,
            tempo: tempoOf(clock),
            bar: 0,
            beatInBar: 1,
            phrase: 1,
            beatsToNextCue: null,
            section: this.config.sections[0]?.name ?? '',
            cues: [],
            ledger: [],
        }, true);
        const ticker = this.options.ticker?.() ?? null;
        if (ticker) {
            this.activeTicker = ticker;
            this.timer = ticker.setInterval(this.tick, 60);
        } else {
            this.activeTicker = undefined;
            this.timer = setInterval(this.tick, 80);
        }
        this.scheduleEnd(clock);
        return this.view;
    }

    setRecording(recording: boolean) {
        if (recording !== this.view.recording) this.publish({ recording }, true);
    }

    private startTail = () => {
        if (!this.config || this.tailStarted) return;
        this.tailStarted = true;
        this.publish({ state: 'tail', bar: this.config.bars });
        this.config.onTail?.();
    };

    private expire(id: string, reason: string, actualBar?: number) {
        const receipt = this.receipts.get(id)!;
        if (receipt.status !== 'armed') return receipt;
        const item = this.pending.get(id);
        this.pending.delete(id);
        if (actualBar === undefined) {
            const clock = this.options.clock();
            actualBar = clock && this.config ? Math.max(0, Math.min(this.config.bars, Math.floor(clock.cycle - this.origin) + 1)) : this.view.bar;
        }
        const result: LiveReceipt = { ...receipt, status: 'expired', actualBar, reason };
        this.receipts.set(id, result);
        const existingCue = this.cueMap.get(id);
        if (existingCue) {
            this.cueMap.set(id, { ...existingCue, status: 'expired', actualBar, reason });
        }
        if (this.tempo.delete(id)) this.planTempo();
        try { item?.command.cancel?.(); } finally { this.publishNext(); }
        return result;
    }

    arm(command: LiveTakeCommand): LiveReceipt {
        const { requestId, timing } = command;
        const old = this.receipts.get(requestId);
        if (old) return old;
        let clock = this.options.clock();
        const currentBar = clock && this.config ? Math.max(0, Math.floor(clock.cycle - this.origin) + 1) : this.view.bar;
        const planned = command.targetBar ?? plannedBar(timing);
        let targetBar = planned;
        let beat = timing.beat ?? 1;
        let shiftedFromBar: number | undefined;
        let notice: string | undefined;

        const validBase = Boolean(
            this.config && clock && timing.takeId === this.view.takeId &&
            Number.isInteger(timing.afterBar) && timing.afterBar >= 0 &&
            (command.targetBar !== undefined || timing.afterBar <= currentBar)
        );
        const watermark = !clock ? 0 : command.mixerOnly
            ? cycleOf(clock, clock.audioTime + mixerLead)
            : Math.max(clock.cycle, clock.scheduledThrough);
        const placeOf = (bar: number) => this.origin + bar - 1 + (beat - 1) / barBeats();

        if (validBase && command.targetBar === undefined && timing.quantize === 'next_beat') {
            // Every bar counts its own beats, so the last beat of a 7/8 bar is a short one.
            const into = watermark - this.origin, bars = Math.max(0, Math.floor(into + 1e-6)), next = Math.floor((into - bars) * barBeats() + 1e-6) + 1;
            [targetBar, beat] = next < barBeats() ? [bars + 1, next + 1] : [bars + 2, 1];
        } else if (validBase && command.autoAdvanceLateBar && placeOf(targetBar) <= watermark) {
            const nextFreeBar = Math.max(targetBar + 1, Math.floor(watermark - placeOf(1)) + 2);
            if (nextFreeBar <= this.view.endBar) {
                shiftedFromBar = targetBar;
                targetBar = nextFreeBar;
                notice = `Too late for ${livePlace(shiftedFromBar, beat)}, armed for bar ${targetBar}.`;
            }
        }
        const plannedBarOfCue = timing.quantize === 'next_beat' && command.targetBar === undefined ? targetBar : planned;

        const leadBars = Math.max(0, targetBar - currentBar);
        this.receipts.set(requestId, {
            requestId,
            status: 'armed',
            targetBar,
            ...onBeat(beat),
            plannedBar: plannedBarOfCue,
            leadBars,
            ...(shiftedFromBar !== undefined ? { shiftedFromBar } : {}),
            ...(notice ? { notice } : {}),
        });
        this.cueMap.set(requestId, {
            requestId,
            label: command.label,
            plannedBar: plannedBarOfCue,
            targetBar,
            ...onBeat(beat),
            leadBars,
            status: 'armed',
            ...(notice ? { notice } : {}),
            changes: command.changes,
        });

        const cycle = placeOf(targetBar);
        const sameTempo = command.tempo && [...this.tempo.values()].some(step => step.cycle === cycle);
        const missingBeat = beat >= 1 + barBeats();
        if (!validBase || !clock || targetBar < 1 || targetBar > this.view.endBar || cycle <= watermark || missingBeat) {
            const reason = missingBeat ? `A bar of this take has no beat ${beat}. It counts ${barBeats()} quarter notes.` : targetBar > this.view.endBar
                ? `Bar ${targetBar} is beyond the end of this ${this.view.endBar}-bar take.`
                : `Too late for ${livePlace(targetBar, beat)}; that cycle was already scheduled.`;
            return this.expire(requestId, reason);
        }

        if (sameTempo) return this.expire(requestId, `Another tempo change is already armed for ${livePlace(targetBar, beat)}.`);
        if (command.tempo) {
            this.tempo.set(requestId, { cycle, ...command.tempo });
            this.planTempo();
            clock = this.options.clock() ?? clock;
        }
        const boundary: LiveBoundary = { bar: targetBar, ...onBeat(beat), cycle, ...this.momentsOf(clock, cycle, timing.forBeats) };
        const item: Armed = { command, boundary, ready: false, plannedBar: plannedBarOfCue };
        this.pending.set(requestId, item);
        this.publishNext();
        const current = () => this.pending.get(requestId) === item;
        try {
            const prepare = command.prepare(boundary, current);
            if (prepare) {
                void prepare.then(() => { item.ready = true; }, error => {
                    if (current()) this.expire(requestId, reasonOf(error));
                });
            } else {
                item.ready = true;
            }
        } catch (error) {
            return this.expire(requestId, reasonOf(error));
        }
        return this.receipts.get(requestId)!;
    }

    private reconcileNow() {
        const clock = this.options.clock();
        if (!clock || !this.config || !this.pending.size) return;
        const bar = Math.max(0, Math.min(this.config.bars, Math.floor(clock.cycle - this.origin) + 1));
        this.reconcile(clock, bar);
    }

    private reconcile(clock: LiveClock, bar: number) {
        let ledger = this.view.ledger;
        let changed = false;
        for (const [id, item] of [...this.pending].sort((a, b) => a[1].boundary.audioTime - b[1].boundary.audioTime)) {
            if (clock.audioTime < item.boundary.audioTime) continue;
            let confirmed = false;
            let committedAt: number | undefined;
            let explicitError: string | undefined;
            try {
                if (!item.ready) {
                    confirmed = false;
                } else if (!item.command.applied) {
                    confirmed = true;
                    committedAt = item.boundary.audioTime;
                } else {
                    const check = item.command.applied();
                    if (typeof check === 'boolean') {
                        confirmed = check;
                    } else {
                        confirmed = check.applied;
                        committedAt = check.committedAt;
                        explicitError = check.error;
                    }
                }
            } catch (error) {
                this.expire(id, reasonOf(error), bar);
                continue;
            }
            if (explicitError) {
                this.expire(id, explicitError.slice(0, 140), bar);
                continue;
            }
            if (!confirmed) {
                item.missedInitialCheck = true;
                // F-028: Expire only after 2 full bars with no engine commit (or explicit failure above).
                if (clock.cycle >= item.boundary.cycle + 2) {
                    this.expire(id, 'Engine did not confirm the change within 2 bars of its boundary.', bar);
                }
                continue;
            }
            this.pending.delete(id);
            const commitTime = committedAt !== undefined
                ? committedAt
                : (item.missedInitialCheck ? clock.audioTime : item.boundary.audioTime);
            const rawLateMs = Math.max(0, Math.round((commitTime - item.boundary.audioTime) * 1000));
            const maxBar = this.config?.bars ?? Math.max(bar, item.boundary.bar);
            const computedBar = Math.max(
                item.boundary.bar,
                Math.min(maxBar, Math.floor(cycleOf(clock, commitTime) - this.origin + 1e-6) + 1),
            );
            // Small tick-quantization jitter (<= 120 ms) on the planned bar counts as on-time (lateMs: 0).
            const lateMs = (computedBar > item.boundary.bar || rawLateMs > 120) ? rawLateMs : 0;
            const actualBar = lateMs > 0 ? computedBar : item.boundary.bar;
            // The log reads 13.5, not 13.499999999999996.
            const seconds = Number(Math.max(0, (lateMs > 0 ? commitTime : item.boundary.audioTime) - this.downbeat).toFixed(4));
            const prev = this.receipts.get(id);
            this.receipts.set(id, {
                ...prev,
                requestId: id,
                status: 'applied',
                targetBar: item.boundary.bar,
                ...onBeat(item.boundary.beat),
                plannedBar: item.plannedBar,
                actualBar,
                lateMs,
                leadBars: prev?.leadBars ?? 0,
            });
            const prevCue = this.cueMap.get(id);
            this.cueMap.set(id, {
                requestId: id,
                label: item.command.label,
                plannedBar: item.plannedBar,
                targetBar: item.boundary.bar,
                ...onBeat(item.boundary.beat),
                actualBar,
                lateMs,
                leadBars: prevCue?.leadBars ?? 0,
                status: 'applied',
                notice: prevCue?.notice,
                changes: item.command.changes,
            });
            ledger = [...ledger, {
                requestId: id,
                label: item.command.label,
                bar: actualBar,
                ...(lateMs > 0 ? {} : onBeat(item.boundary.beat)),
                plannedBar: item.plannedBar,
                lateMs,
                seconds,
                changes: item.command.changes,
            }];
            changed = true;
        }
        if (changed) {
            this.publish({ ledger, cues: Array.from(this.cueMap.values()) });
            this.publishNext();
        }
    }

    /** Public so tests can drive the same observer with a deterministic audio clock. */
    tick = () => {
        const session = this.config;
        if (!session) return;
        const clock = this.options.clock();
        if (!clock) {
            if (!this.tailStarted || !this.cancelEnd) this.stop();
            return;
        }
        if (!this.tempo.size && Math.abs(cpsToBpm(1 / clock.secondsPerBar) - session.bpm) > .1) {
            // F-004: refuse mid-take tempo changes instead of silently ending the take.
            session.onTempoDrift?.(session.bpm);
            return;
        }
        const elapsed = Math.max(0, clock.audioTime - this.downbeat);
        const rawBarProgress = clock.cycle - this.origin;
        const bar = Math.max(0, Math.min(session.bars, Math.floor(rawBarProgress) + 1));
        const beatInBar = rawBarProgress < 0 ? 1 : Math.min(Math.ceil(barBeats()), Math.floor((rawBarProgress - Math.floor(rawBarProgress)) * barBeats()) + 1);
        const phrase = bar <= 0 ? 1 : Math.floor((bar - 1) / 8) + 1;
        this.reconcile(clock, bar);
        const section = session.sections.filter(item => item.bar <= Math.max(1, bar)).at(-1)?.name ?? '';
        const firstPending = this.firstPending();
        const beatsToNextCue = firstPending
            ? Math.max(0, Math.ceil((firstPending.boundary.cycle - clock.cycle) * 4))
            : null;
        const nextState = clock.cycle >= this.origin + session.bars ? 'tail' : 'running';
        const nextCue = this.nextCue(firstPending, bar), tempo = tempoOf(clock);
        const v = this.view;
        const uiChanged =
            bar !== v.bar ||
            beatInBar !== v.beatInBar ||
            phrase !== v.phrase ||
            beatsToNextCue !== v.beatsToNextCue ||
            section !== v.section ||
            nextState !== v.state ||
            Math.floor(elapsed) !== Math.floor(v.elapsedSeconds) ||
            Math.round(tempo) !== Math.round(v.tempo ?? 0) ||
            (nextCue?.requestId ?? null) !== (v.next?.requestId ?? null) ||
            (nextCue?.leadBars ?? null) !== (v.next?.leadBars ?? null);
        if (uiChanged) {
            this.publish({
                bar,
                beatInBar,
                phrase,
                beatsToNextCue,
                section,
                elapsedSeconds: elapsed,
                tempo,
                state: nextState,
                next: nextCue,
            });
        }
        if (clock.audioTime >= this.end - session.tailSeconds) this.startTail();
        if (clock.audioTime >= this.end) this.stop();
    };

    stop() {
        if (!this.config) return;
        const { onEnd } = this.config;
        this.reconcileNow();
        this.config = undefined;
        if (this.timer !== undefined) {
            if (this.activeTicker && typeof this.timer === 'number') {
                this.activeTicker.clearInterval(this.timer);
            } else {
                clearInterval(this.timer as ReturnType<typeof setInterval>);
            }
            this.timer = undefined;
            this.activeTicker = undefined;
        }
        this.cancelTail?.();
        this.cancelTail = undefined;
        this.cancelEnd?.();
        this.cancelEnd = undefined;
        for (const id of Array.from(this.pending.keys())) this.expire(id, 'The take has ended.');
        this.publish({ state: 'ended', recording: false, next: null, beatsToNextCue: null, cues: Array.from(this.cueMap.values()) }, true);
        onEnd?.();
    }

    dispose() { this.stop(); this.listeners.clear(); }
}
