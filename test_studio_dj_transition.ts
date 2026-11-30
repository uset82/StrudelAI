import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    cancelDjTransition, djTransitionCurves, djTransitionGains, getDjTransitionFraction,
    planDjTransition, scheduleDjTransition, type DjTransitionIntent, type DjTransitionPlan,
    type DjTransitionTimeline,
} from './src/lib/dj/transition';

const lead: DjTransitionTimeline = {
    playing: true, looping: false, bpm: 120, downbeatSec: 0.25, positionSec: 0.75, durationSec: 200, playbackRate: 1,
};
const follow: DjTransitionTimeline = {
    playing: true, looping: false, bpm: 130, downbeatSec: 0.75, positionSec: 0.75 + 0.5 * 120 / 130, durationSec: 200, playbackRate: 120 / 130,
};
const now = 10;
const intent: DjTransitionIntent = { version: 1, from: 'A', bars: 8 };
const state = { now, crossfadeFraction: 0, leader: lead, follower: follow };
const near = (actual: number, expected: number, epsilon = 1e-6) => {
    assert(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
};

function successfulPlan(from: DjTransitionIntent['from'] = 'A', fraction = 0): DjTransitionPlan {
    const result = planDjTransition({ ...intent, from }, { ...state, crossfadeFraction: fraction });
    assert(result.ok, JSON.stringify(result));
    return result.plan;
}

test('eight-bar fade previews the next leader bar from shared-clock positions', () => {
    const plan = successfulPlan();
    near(plan.when, 11.5);
    near(plan.duration, 16);
    near(plan.end, 27.5);
    assert.equal(plan.leaderBar, 2);
    assert.equal(plan.followerBarAligned, true);
    assert.equal(plan.beatsPerBar, 4);
    assert.equal(plan.startFraction, 0);
    assert.equal(plan.endFraction, 1);
    assert.equal(plan.intent.version, 1);

    const tooSoon = planDjTransition(intent, {
        ...state,
        leader: { ...lead, positionSec: 2.24 },
        follower: { ...follow, positionSec: 0.75 + (2.24 - 0.25) * 120 / 130 },
    });
    assert(tooSoon.ok);
    assert.equal(tooSoon.plan.leaderBar, 3);
    near(tooSoon.plan.when, 12.01);
});

test('reports beat-aligned tracks whose four-beat bar phases differ', () => {
    const result = planDjTransition(intent, {
        ...state, follower: { ...follow, positionSec: follow.positionSec + 60 / follow.bpm },
    });
    assert(result.ok);
    assert.equal(result.plan.followerBarAligned, false);
});

test('prepared cue enters on the next eight-bar phrase; only the leader advances before it', () => {
    const follower = { ...follow, playing: false, positionSec: 0, durationSec: 17 };
    const result = planDjTransition(intent, { ...state, follower, preparedCueSec: follow.downbeatSec });
    assert(result.ok);
    assert.equal(result.plan.leaderBar, 9);
    near(result.plan.when, now + 15.5);
    near(result.plan.duration, 16);
    assert.equal(result.plan.followerBarAligned, true);
    for (const cue of [NaN, -1, 17, 0.95]) {
        assert.equal(planDjTransition(intent, { ...state, follower, preparedCueSec: cue }).ok, false);
    }
    assert.equal(planDjTransition(intent, { ...state, preparedCueSec: 0.75 }).ok, false);
});

test('refuses unknown grids, inactive decks, loops, mismatches and insufficient remaining audio', () => {
    const options: [Parameters<typeof planDjTransition>[1], string][] = [
        [{ ...state, follower: { ...follow, playing: false } }, 'not_playing'],
        [{ ...state, follower: { ...follow, looping: true } }, 'looping'],
        [{ ...state, leader: { ...lead, bpm: NaN } }, 'grid_unknown'],
        [{ ...state, leader: { ...lead, downbeatSec: 20 } }, 'no_bar'],
        [{ ...state, follower: { ...follow, playbackRate: 1 } }, 'tempo_mismatch'],
        [{ ...state, follower: { ...follow, positionSec: follow.positionSec + 0.02 } }, 'phase_mismatch'],
        [{ ...state, follower: { ...follow, durationSec: 4 } }, 'not_enough_audio'],
        [{ ...state, crossfadeFraction: 1 }, 'already_at_destination'],
    ];
    for (const [input, code] of options) {
        const result = planDjTransition(intent, input);
        assert.equal(result.ok ? undefined : result.code, code);
    }
    assert.equal(planDjTransition({ ...intent, bars: 6 as 4 }, state).ok, false);
});

test('gain curves use exact endpoints, quadrature at center and reverse to A', () => {
    const plan = successfulPlan();
    const { a, b } = djTransitionCurves(plan);
    assert.equal(a[0], 1);
    assert.equal(b[0], 0);
    assert.equal(a.at(-1), 0);
    assert.equal(b.at(-1), 1);
    near(a[256], Math.SQRT1_2);
    near(b[256], Math.SQRT1_2);
    for (let i = 0; i < a.length; i++) near(a[i] ** 2 + b[i] ** 2, 1);

    const reverse = successfulPlan('B', 0.8);
    near(getDjTransitionFraction(reverse, now), 0.8);
    near(getDjTransitionFraction(reverse, reverse.when + reverse.duration / 2), 0.4);
    assert.equal(getDjTransitionFraction(reverse, reverse.end + 1), 0);
    const scaled = djTransitionCurves(reverse, 0.4, 0.3);
    near(scaled.a[0], 0.4 * djTransitionGains(0.8).a);
    near(scaled.b[0], 0.3 * djTransitionGains(0.8).b);
});

function makeGain(mode: 'normal' | 'unsupported-hold' | 'fail-curve' = 'normal') {
    const calls: (string | number)[][] = [];
    const api = {
        cancelScheduledValues: (time: number) => calls.push(['cancel', time]),
        setValueAtTime: (value: number, time: number) => calls.push(['set', value, time]),
        setValueCurveAtTime: (curve: Float32Array, time: number, duration: number) => {
            calls.push(['curve', time, duration, curve[0], curve.at(-1) ?? -1]);
            if (mode === 'fail-curve') throw new Error('Failed second lane');
        },
        cancelAndHoldAtTime: (time: number) => {
            if (mode === 'unsupported-hold') throw new Error('No hold support');
            calls.push(['hold', time]);
        },
    } as unknown as AudioParam;
    return { api, calls };
}

test('schedules both gain lanes at the same future time and rolls back partial failures', () => {
    const plan = successfulPlan();
    const a = makeGain();
    const b = makeGain();
    scheduleDjTransition(plan, a.api, b.api);
    assert.deepEqual(a.calls, [['cancel', 11.5], ['curve', 11.5, 16, 1, 0]]);
    assert.deepEqual(b.calls, [['cancel', 11.5], ['curve', 11.5, 16, 0, 1]]);

    const broken = makeGain('fail-curve');
    assert.throws(() => scheduleDjTransition(plan, a.api, broken.api), /Failed second lane/);
    assert.deepEqual(a.calls.at(-1), ['cancel', 11.5]);
    assert.deepEqual(broken.calls.at(-1), ['cancel', 11.5]);
});

test('cancel before the fade stops all future curves; mid-fade holds its current blend', () => {
    const plan = successfulPlan();
    const a = makeGain();
    const b = makeGain('unsupported-hold');
    const held = plan.when + plan.duration / 2;
    assert.equal(cancelDjTransition(plan, a.api, b.api, held), 0.5);
    assert.deepEqual(a.calls, [['hold', held]]);
    assert.deepEqual(b.calls[0], ['cancel', plan.when]);
    assert.equal(b.calls[1][0], 'set');
    near(Number(b.calls[1][1]), Math.SQRT1_2);
    assert.equal(b.calls[1][2], held);

    const pendingA = makeGain();
    const pendingB = makeGain();
    assert.equal(cancelDjTransition(plan, pendingA.api, pendingB.api, now), 0);
    assert.deepEqual(pendingA.calls, [['cancel', now], ['set', 1, now]]);
    assert.deepEqual(pendingB.calls, [['cancel', now], ['set', 0, now]]);
});
