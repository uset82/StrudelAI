import type { DjPhaseTimeline } from './beatgrid';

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
    style?: 'smooth_blend' | 'bass_swap' | 'filter_sweep' | 'echo_out';
}

export type DjTransitionTimeline = DjPhaseTimeline & {
    playing: boolean;
    looping: boolean;
};

type ErrorCode = 'invalid' | 'not_playing' | 'looping' | 'grid_unknown' | 'already_at_destination' |
    'tempo_mismatch' | 'phase_mismatch' | 'no_bar' | 'not_enough_audio';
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
    if (!isTimelineValid(leader) || !isTimelineValid(follower)) return failure('grid_unknown', 'Set BPM and downbeat on both decks first.');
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
        return failure('phase_mismatch', 'Align both decks to the same beat before fading.');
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

/** A Strudel orbit's origin is cycle zero on Cyclist, including its playback latency. */
export function djPatternTimeline(
    cycle: number,
    secondsPerCycle: number,
    speed: number,
    playing: boolean,
): DjTransitionTimeline {
    return {
        bpm: 240 * speed / secondsPerCycle,
        downbeatSec: 0,
        durationSec: Number.MAX_SAFE_INTEGER,
        positionSec: cycle * secondsPerCycle,
        playbackRate: 1,
        playing,
        looping: false,
    };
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
