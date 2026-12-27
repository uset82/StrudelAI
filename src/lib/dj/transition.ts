import type { DjPhaseTimeline } from './beatgrid';
import { DJ_TRANSITION_BARS_V4, DJ_TRANSITION_STYLES_V4, type DjTransitionBarsV4, type DjTransitionStyleV4 } from './dj4Contracts';

export { DJ_TRANSITION_BARS_V4, DJ_TRANSITION_STYLES_V4 };
export type { DjTransitionBarsV4, DjTransitionStyleV4 };

export const DJ_TRANSITION_BARS = [4, 8, 16] as const;
export const DJ_TRANSITION_BEATS_PER_BAR = 4;
const LOOKAHEAD_SECONDS = 0.080;
const MAX_PHASE_ERROR_SECONDS = 0.010;
const CURVE_STEPS = 512;

export interface DjTransitionIntent {
    version: 1;
    from: 'A' | 'B';
    bars: typeof DJ_TRANSITION_BARS[number];
}

export interface DjTransitionPlan {
    intent: DjTransitionIntent;
    when: number;
    duration: number;
    end: number;
    /** Zero is all A; one is all B. */
    startFraction: number;
    endFraction: number;
    leaderBar: number;
    followerBarAligned: boolean;
    beatsPerBar: typeof DJ_TRANSITION_BEATS_PER_BAR;
}

export type DjTransitionTimeline = DjPhaseTimeline & {
    playing: boolean;
    looping: boolean;
};

type ErrorCode = 'invalid' | 'not_playing' | 'looping' | 'grid_unknown' | 'already_at_destination' |
    'tempo_mismatch' | 'phase_mismatch' | 'no_bar' | 'not_enough_audio' |
    'meter_unsupported' | 'unsupported_style' | 'unsupported_bars';
type PlanResult = { ok: true; plan: DjTransitionPlan } | { ok: false; code: ErrorCode; message: string };

type TransitionState = {
    now: number;
    crossfadeFraction: number;
    leader: DjTransitionTimeline;
    follower: DjTransitionTimeline;
    /** A prepared, stopped follower starts exactly at this cue on an eight-bar phrase. */
    preparedCueSec?: number;
};

type GainLane = Pick<AudioParam, 'cancelScheduledValues' | 'setValueAtTime' | 'setValueCurveAtTime'> &
    Partial<Pick<AudioParam, 'cancelAndHoldAtTime'>>;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const failure = (code: ErrorCode, message: string): PlanResult => ({ ok: false, code, message });

function isTimelineValid(t: DjTransitionTimeline) {
    return Number.isFinite(t.bpm) && t.bpm > 0 && Number.isFinite(t.playbackRate) && t.playbackRate > 0 &&
        Number.isFinite(t.durationSec) && t.durationSec > 0 &&
        Number.isFinite(t.downbeatSec) && t.downbeatSec >= 0 && t.downbeatSec < t.durationSec &&
        Number.isFinite(t.positionSec) && t.positionSec >= 0 && t.positionSec < t.durationSec;
}

/** Read-only preview. Resolve it again with the current audio clock immediately before scheduling. */
export function planDjTransition(intent: DjTransitionIntent, state: TransitionState): PlanResult {
    const { now, leader, follower, crossfadeFraction } = state;
    if (intent.version !== 1 || (intent.from !== 'A' && intent.from !== 'B') || !DJ_TRANSITION_BARS.includes(intent.bars) ||
        !Number.isFinite(now) || now < 0 || !Number.isFinite(crossfadeFraction) || crossfadeFraction < 0 || crossfadeFraction > 1) {
        return failure('invalid', 'Choose a valid leader, transition length and fader position.');
    }
    const cue = state.preparedCueSec;
    if (!leader.playing || (cue === undefined ? !follower.playing : follower.playing)) {
        return failure('not_playing', 'Play the leader and either prepare a stopped follower at cue 1 or play both decks.');
    }
    if (leader.looping || follower.looping) return failure('looping', 'Exit deck loops before scheduling a transition.');
    if (!isTimelineValid(leader) || !isTimelineValid(follower)) return failure('grid_unknown', 'Set BPM and downbeat on both file decks first.');
    const endFraction = intent.from === 'A' ? 1 : 0;
    if (Math.abs(endFraction - crossfadeFraction) < 1e-4) {
        return failure('already_at_destination', 'The crossfader is already on the destination deck.');
    }

    const leaderBeatOnClock = 60 / (leader.bpm * leader.playbackRate);
    const followerBeatOnClock = 60 / (follower.bpm * follower.playbackRate);
    const leaderBarOnClock = leaderBeatOnClock * DJ_TRANSITION_BEATS_PER_BAR;
    const beatCount = intent.bars * DJ_TRANSITION_BEATS_PER_BAR;
    const duration = beatCount * leaderBeatOnClock;
    const drift = beatCount * (followerBeatOnClock - leaderBeatOnClock);
    if (!Number.isFinite(duration) || !Number.isFinite(drift) || Math.abs(drift) > MAX_PHASE_ERROR_SECONDS) {
        return failure('tempo_mismatch', 'Match the decks’ effective tempos before scheduling the fade.');
    }

    const leaderBarInMedia = leaderBarOnClock * leader.playbackRate;
    const earliestBarAtMedia = leader.positionSec + LOOKAHEAD_SECONDS * leader.playbackRate;
    const phraseBars = cue === undefined ? 1 : 8;
    if (cue !== undefined && (!Number.isFinite(cue) || cue < 0 || cue >= follower.durationSec)) {
        return failure('grid_unknown', 'Set a valid cue 1 within the follower recording.');
    }
    const barIndex = phraseBars * Math.max(0, Math.ceil((earliestBarAtMedia - leader.downbeatSec) / (leaderBarInMedia * phraseBars)));
    const wait = (leader.downbeatSec + barIndex * leaderBarInMedia - leader.positionSec) / leader.playbackRate;
    if (wait < LOOKAHEAD_SECONDS - 1e-8 || wait > leaderBarOnClock * phraseBars + LOOKAHEAD_SECONDS + 1e-8) {
        return failure('no_bar', 'The leader’s next usable bar is not available soon enough.');
    }
    if (leader.positionSec + (wait + duration) * leader.playbackRate > leader.durationSec + 1e-8 ||
        (cue ?? follower.positionSec + wait * follower.playbackRate) + duration * follower.playbackRate > follower.durationSec + 1e-8) {
        return failure('not_enough_audio', 'There is not enough audio left on both decks for this transition.');
    }

    const elapsedFollowerBeatClock = ((cue ?? follower.positionSec) - follower.downbeatSec) / follower.playbackRate + (cue === undefined ? wait : 0);
    const followerBeatIndex = Math.max(0, Math.round(elapsedFollowerBeatClock / followerBeatOnClock));
    const startError = followerBeatIndex * followerBeatOnClock - elapsedFollowerBeatClock;
    if (Math.max(Math.abs(startError), Math.abs(startError + drift)) > MAX_PHASE_ERROR_SECONDS) {
        return failure('phase_mismatch', 'Use Beat Match to align the two file grids before fading.');
    }

    const when = now + wait;
    const plan: DjTransitionPlan = {
        intent: { ...intent },
        when,
        duration,
        end: when + duration,
        startFraction: crossfadeFraction,
        endFraction,
        leaderBar: barIndex + 1,
        followerBarAligned: followerBeatIndex % DJ_TRANSITION_BEATS_PER_BAR === 0,
        beatsPerBar: DJ_TRANSITION_BEATS_PER_BAR,
    };
    return { ok: true, plan };
}

export function getDjTransitionFraction(plan: DjTransitionPlan, clockSeconds: number) {
    const progress = clamp01((clockSeconds - plan.when) / plan.duration);
    return plan.startFraction + (plan.endFraction - plan.startFraction) * progress;
}

export function djTransitionGains(fraction: number) {
    const position = clamp01(fraction);
    return {
        a: position === 1 ? 0 : Math.cos(position * Math.PI / 2),
        b: position === 0 ? 0 : Math.sin(position * Math.PI / 2),
    };
}

/** A constant-power pan law; channels may still clip if their inputs are already too loud. */
export function djTransitionCurves(plan: DjTransitionPlan, scaleA = 1, scaleB = 1) {
    if (!Number.isFinite(scaleA) || scaleA < 0 || !Number.isFinite(scaleB) || scaleB < 0) throw new RangeError('Invalid deck gain scale.');
    const a = new Float32Array(CURVE_STEPS + 1);
    const b = new Float32Array(CURVE_STEPS + 1);
    for (let i = 0; i <= CURVE_STEPS; i++) {
        const fraction = plan.startFraction + (plan.endFraction - plan.startFraction) * (i / CURVE_STEPS);
        const gains = djTransitionGains(fraction);
        a[i] = scaleA * gains.a;
        b[i] = scaleB * gains.b;
    }
    return { a, b };
}

export function scheduleDjTransition(plan: DjTransitionPlan, gainA: GainLane, gainB: GainLane, scaleA = 1, scaleB = 1) {
    const curves = djTransitionCurves(plan, scaleA, scaleB);
    gainA.cancelScheduledValues(plan.when);
    gainB.cancelScheduledValues(plan.when);
    try {
        gainA.setValueCurveAtTime(curves.a, plan.when, plan.duration);
        gainB.setValueCurveAtTime(curves.b, plan.when, plan.duration);
    } catch (error) {
        // Never leave a one-sided transition running if the other lane refuses the curve.
        gainA.cancelScheduledValues(plan.when);
        gainB.cancelScheduledValues(plan.when);
        throw error;
    }
}

export function cancelDjTransition(plan: DjTransitionPlan, gainA: GainLane, gainB: GainLane, now: number, scaleA = 1, scaleB = 1) {
    const fraction = getDjTransitionFraction(plan, now);
    const gains = djTransitionGains(fraction);
    const cancel = (gain: GainLane, heldValue: number) => {
        if (now >= plan.when && now < plan.end && gain.cancelAndHoldAtTime) {
            try {
                gain.cancelAndHoldAtTime(now);
                return;
            } catch {
                // Some Web Audio hosts do not hold an in-flight curve; replace this curve and latch its current value.
            }
        }
        gain.cancelScheduledValues(Math.min(now, plan.when));
        gain.setValueAtTime(heldValue, now);
    };
    cancel(gainA, gains.a * scaleA);
    cancel(gainB, gains.b * scaleB);
    return fraction;
}

// ── DJ4.47: readLiveTakeClock()-aligned 4..32-bar, 6-style hybrid transitions ─

/** Minimal clock shape supplied by `readLiveTakeClock()`; `cycle` is a 1-bar (4/4) position. */
export interface HybridTransitionClock {
    audioTime: number;
    cycle?: number;
    bar?: number;
    beat?: number;
    secondsPerBar?: number;
    bpm?: number;
    meter?: string;
}

export interface HybridTransitionIntent {
    from: 'A' | 'B';
    bars: DjTransitionBarsV4;
    style: DjTransitionStyleV4;
    /** Absolute 1-based bar to start on; defaults to the next safe bar on the live clock. */
    targetBar?: number;
    meter?: string;
}

export interface HybridTransitionCurves {
    /** Deck gain curves, equal-power except `hard_cut`. */
    a: Float32Array;
    b: Float32Array;
    /** Low-EQ isolator curves (0..1). */
    lowA: Float32Array;
    lowB: Float32Array;
    /** Filter knob curves (0..1, 0.5 = bypass). */
    filterA: Float32Array;
    filterB: Float32Array;
    /** Dub echo send on the outgoing deck (0..1). */
    echoA: Float32Array;
    /** Loop-roll / spinback gate on the outgoing deck (0..1). */
    rollA: Float32Array;
    spinbackA: Float32Array;
}

export interface HybridTransitionPlan {
    intent: HybridTransitionIntent;
    when: number;
    duration: number;
    end: number;
    startBar: number;
    endBar: number;
    meter: '4/4';
    secondsPerBar: number;
    curves: HybridTransitionCurves;
}

type HybridResult = { ok: true; plan: HybridTransitionPlan } | { ok: false; code: ErrorCode; message: string };

const hybridFailure = (code: ErrorCode, message: string): HybridResult => ({ ok: false, code, message });
const smooth = (p: number) => p * p * (3 - 2 * p);

/** Pure style curves; `progress` is 0..1 over the full transition. Zero side effects. */
export function hybridTransitionStyleAt(style: DjTransitionStyleV4, progress: number, from: 'A' | 'B') {
    const p = clamp01(progress);
    if (!DJ_TRANSITION_STYLES_V4.includes(style)) throw new RangeError(`Unsupported transition style: ${style}`);
    // Work in A->B orientation and mirror at the end for B->A.
    const forward = from === 'A' ? p : 1 - p;
    let a = Math.cos(forward * Math.PI / 2);
    let b = Math.sin(forward * Math.PI / 2);
    let lowA = a === 0 ? 0 : 1;
    let lowB = b === 0 ? 0 : 1;
    let filterA = 0.5;
    let filterB = 0.5;
    let echoA = 0;
    let rollA = 0;
    let spinbackA = 0;

    switch (style) {
        case 'eq_bass_swap':
            lowA = forward < 0.5 ? 1 - smooth(forward / 0.5) * 0.92 : 0.08;
            lowB = forward < 0.5 ? 0.08 : 0.08 + smooth((forward - 0.5) / 0.5) * 0.92;
            break;
        case 'filter_blend':
            filterA = 0.5 - smooth(clamp01(forward * 1.6)) * 0.42;
            filterB = 0.08 + smooth(clamp01((forward - 0.15) / 0.85)) * 0.42;
            break;
        case 'dub_echo_out':
            echoA = forward > 0.55 ? smooth((forward - 0.55) / 0.45) * 0.78 : 0;
            a *= forward > 0.55 ? 1 - 0.45 * ((forward - 0.55) / 0.45) : 1;
            break;
        case 'hard_cut':
            // Exact sample-accurate cut at the phrase midpoint; 8 ms edge prevents a DC click.
            a = forward < 0.5 ? 1 : 0;
            b = forward < 0.5 ? 0 : 1;
            break;
        case 'loop_roll_build':
            rollA = forward > 0.5 ? 0.5 + 0.5 * Math.sin(forward * Math.PI * 32) : 0;
            b = forward > 0.5 ? smooth((forward - 0.5) / 0.5) : 0;
            a = forward > 0.5 ? 1 - b : 1;
            break;
        case 'spinback':
            spinbackA = forward > 0.65 ? smooth((forward - 0.65) / 0.35) : 0;
            a = forward > 0.65 ? (1 - spinbackA) : 1;
            b = forward > 0.35 ? smooth((forward - 0.35) / 0.65) : 0;
            break;
    }
    // `forward` already reverses the A/B direction for a B->A transition;
    // returning a/b directly keeps a = deck A gain and b = deck B gain.
    return { a, b, lowA, lowB, filterA, filterB, echoA, rollA, spinbackA };
}

export function hybridTransitionCurves(plan: HybridTransitionPlan, steps = CURVE_STEPS): HybridTransitionCurves {
    const out: HybridTransitionCurves = {
        a: new Float32Array(steps + 1), b: new Float32Array(steps + 1),
        lowA: new Float32Array(steps + 1), lowB: new Float32Array(steps + 1),
        filterA: new Float32Array(steps + 1), filterB: new Float32Array(steps + 1),
        echoA: new Float32Array(steps + 1), rollA: new Float32Array(steps + 1),
        spinbackA: new Float32Array(steps + 1),
    };
    for (let i = 0; i <= steps; i++) {
        const state = hybridTransitionStyleAt(plan.intent.style, i / steps, plan.intent.from);
        for (const key of Object.keys(out) as Array<keyof HybridTransitionCurves>) out[key][i] = state[key];
    }
    // Exact phrase endpoints (no residual equal-power rounding drift).
    const first = hybridTransitionStyleAt(plan.intent.style, 0, plan.intent.from);
    const last = hybridTransitionStyleAt(plan.intent.style, 1, plan.intent.from);
    for (const key of Object.keys(out) as Array<keyof HybridTransitionCurves>) {
        out[key][0] = first[key];
        out[key][steps] = last[key];
    }
    return out;
}

/**
 * Align a 4/8/16/32-bar transition to the next bar boundary of `readLiveTakeClock()`.
 * Refuses non-4/4 meters outright — 7/8 and 3/4 transitions must never be improvised
 * on a four-beat crossfade grid.
 */
export function planHybridTransition(intent: HybridTransitionIntent, clock: HybridTransitionClock): HybridResult {
    const meter = intent.meter ?? clock.meter ?? '4/4';
    if (meter !== '4/4') {
        return hybridFailure('meter_unsupported', `Hybrid transitions require 4/4; ${meter} is not supported.`);
    }
    if (!intent || (intent.from !== 'A' && intent.from !== 'B') ||
        !(DJ_TRANSITION_BARS_V4 as readonly number[]).includes(intent.bars)) {
        return hybridFailure('unsupported_bars', 'Choose deck A or B and a 4, 8, 16 or 32-bar transition.');
    }
    if (!DJ_TRANSITION_STYLES_V4.includes(intent.style)) {
        return hybridFailure('unsupported_style', `Unknown transition style: ${String(intent.style)}`);
    }
    const secondsPerBar = clock.secondsPerBar ?? (clock.bpm && clock.bpm > 0 ? 240 / clock.bpm : NaN);
    if (!Number.isFinite(clock.audioTime) || clock.audioTime < 0 || !Number.isFinite(secondsPerBar) || secondsPerBar <= 0) {
        return hybridFailure('grid_unknown', 'The live take clock has no bar grid yet.');
    }
    const currentBar = clock.cycle !== undefined ? Math.floor(clock.cycle) + 1 : clock.bar ?? 1;
    const elapsedInBar = clock.cycle !== undefined
        ? (clock.cycle - Math.floor(clock.cycle)) * secondsPerBar
        : clamp01(((clock.beat ?? 1) - 1) / DJ_TRANSITION_BEATS_PER_BAR) * secondsPerBar;
    const nextBarTime = clock.audioTime + Math.max(0, secondsPerBar - elapsedInBar);
    const startBar = intent.targetBar ?? currentBar + 1;
    if (!Number.isInteger(startBar) || startBar < 1) {
        return hybridFailure('invalid', 'The target bar must be a positive integer.');
    }
    const when = nextBarTime + (startBar - (currentBar + 1)) * secondsPerBar;
    if (when < clock.audioTime + LOOKAHEAD_SECONDS) {
        return hybridFailure('no_bar', 'The next bar is too close to schedule a transition safely.');
    }
    const duration = intent.bars * secondsPerBar;
    const plan: HybridTransitionPlan = {
        intent: { ...intent, meter: '4/4' },
        when,
        duration,
        end: when + duration,
        startBar,
        endBar: startBar + intent.bars,
        meter: '4/4',
        secondsPerBar,
        curves: { a: new Float32Array(0), b: new Float32Array(0), lowA: new Float32Array(0), lowB: new Float32Array(0),
            filterA: new Float32Array(0), filterB: new Float32Array(0), echoA: new Float32Array(0), rollA: new Float32Array(0), spinbackA: new Float32Array(0) },
    };
    plan.curves = hybridTransitionCurves(plan);
    return { ok: true, plan };
}

export function getHybridTransitionAt(plan: HybridTransitionPlan, atAudioTime: number) {
    return hybridTransitionStyleAt(plan.intent.style, (atAudioTime - plan.when) / plan.duration, plan.intent.from);
}

export type HybridTransitionLanes = {
    gainA: GainLane;
    gainB: GainLane;
    lowA?: GainLane;
    lowB?: GainLane;
    filterA?: GainLane;
    filterB?: GainLane;
    echoA?: GainLane;
    rollA?: GainLane;
    spinbackA?: GainLane;
};

/** Schedule all style curves together; roll back every touched lane if any curve fails. */
export function scheduleHybridTransition(plan: HybridTransitionPlan, lanes: HybridTransitionLanes, scaleA = 1, scaleB = 1) {
    const bindings: Array<[GainLane | undefined, Float32Array]> = [
        [lanes.gainA, plan.curves.a.map(v => v * scaleA)],
        [lanes.gainB, plan.curves.b.map(v => v * scaleB)],
        [lanes.lowA, plan.curves.lowA],
        [lanes.lowB, plan.curves.lowB],
        [lanes.filterA, plan.curves.filterA],
        [lanes.filterB, plan.curves.filterB],
        [lanes.echoA, plan.curves.echoA],
        [lanes.rollA, plan.curves.rollA],
        [lanes.spinbackA, plan.curves.spinbackA],
    ];
    const touched: GainLane[] = [];
    try {
        for (const [lane, curve] of bindings) {
            if (!lane) continue;
            lane.cancelScheduledValues(plan.when);
            lane.setValueCurveAtTime(curve, plan.when, plan.duration);
            touched.push(lane);
        }
    } catch (error) {
        for (const lane of touched) lane.cancelScheduledValues(plan.when);
        throw error;
    }
}

export function cancelHybridTransition(plan: HybridTransitionPlan, lanes: HybridTransitionLanes, now: number, scaleA = 1, scaleB = 1) {
    const state = getHybridTransitionAt(plan, now);
    const hold = (lane: GainLane | undefined, value: number) => {
        if (!lane) return;
        if (now >= plan.when && now < plan.end && lane.cancelAndHoldAtTime) {
            try { lane.cancelAndHoldAtTime(now); return; } catch { /* fall through */ }
        }
        lane.cancelScheduledValues(Math.min(now, plan.when));
        lane.setValueAtTime(value, now);
    };
    hold(lanes.gainA, state.a * scaleA);
    hold(lanes.gainB, state.b * scaleB);
    hold(lanes.lowA, state.lowA);
    hold(lanes.lowB, state.lowB);
    hold(lanes.filterA, state.filterA);
    hold(lanes.filterB, state.filterB);
    hold(lanes.echoA, state.echoA);
    hold(lanes.rollA, state.rollA);
    hold(lanes.spinbackA, state.spinbackA);
    return state;
}
