import assert from 'node:assert/strict';
import test from 'node:test';
import {
    CHAMPIONSHIP_ROUND_WEIGHTS,
    DJ_STEM_IDS,
    DJ_TRANSITION_BARS_V4,
    DJ_TRANSITION_STYLES_V4,
    computeAdaptiveRoundScore,
    computeOverallChampionshipScore,
} from './src/lib/dj/dj4Contracts';

test('DJ4 contract constants define 4 stems, 4..32 transition bars, and 6 transition styles', () => {
    assert.deepEqual([...DJ_STEM_IDS], ['drums', 'bass', 'vocals', 'other']);
    assert.deepEqual([...DJ_TRANSITION_BARS_V4], [4, 8, 16, 32]);
    assert.equal(DJ_TRANSITION_STYLES_V4.length, 6);
    assert.equal(CHAMPIONSHIP_ROUND_WEIGHTS.perfect_set.listening, 0.7);
    assert.equal(CHAMPIONSHIP_ROUND_WEIGHTS.live_challenge.listening, 0.5);
    assert.equal(CHAMPIONSHIP_ROUND_WEIGHTS.recovery_challenge.listening, 0.4);
});

test('Adaptive championship math: 90 listening / 70 technical -> 84, 80, 78 -> 80.67 overall; 100/100 -> 100', () => {
    const r1 = computeAdaptiveRoundScore('perfect_set', 90, 70);
    const r2 = computeAdaptiveRoundScore('live_challenge', 90, 70);
    const r3 = computeAdaptiveRoundScore('recovery_challenge', 90, 70);
    assert.equal(r1, 84);
    assert.equal(r2, 80);
    assert.equal(r3, 78);

    const overall = computeOverallChampionshipScore({
        perfect_set: r1,
        live_challenge: r2,
        recovery_challenge: r3,
    });
    assert.ok(overall !== null);
    assert.equal(overall.displayed, '80.67');

    const p1 = computeAdaptiveRoundScore('perfect_set', 100, 100);
    const p2 = computeAdaptiveRoundScore('live_challenge', 100, 100);
    const p3 = computeAdaptiveRoundScore('recovery_challenge', 100, 100);
    assert.equal(p1, 100);
    assert.equal(p2, 100);
    assert.equal(p3, 100);
    assert.equal(
        computeOverallChampionshipScore({ perfect_set: p1, live_challenge: p2, recovery_challenge: p3 })?.displayed,
        '100.00',
    );
});

test('Missing listening or technical evidence returns null (held, never converted to zero)', () => {
    assert.equal(computeAdaptiveRoundScore('perfect_set', null, 85), null);
    assert.equal(computeAdaptiveRoundScore('live_challenge', 92, null), null);
    assert.equal(
        computeOverallChampionshipScore({ perfect_set: 84, live_challenge: null, recovery_challenge: 78 }),
        null,
    );
});
