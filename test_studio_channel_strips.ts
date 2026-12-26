import assert from 'node:assert/strict';
import test from 'node:test';
import { armMove, levelAt, planLevel, settledLevel, takeBackMoves, type ControlMove } from './src/lib/audio/controlMoves';
import { cueOperations, operationChanges, operationCues, operationStrips, trimRamps, withRamps, type LiveMixOperation } from './src/lib/studio/liveMixMoves';
import { hostedPerformCommandSchema, hostedSetlistCueSchema, hostedTakeStatusSchema, type HostedSetlistCue } from './src/lib/studio/hostedLanes';
import { parseStoredLiveSetlist } from './src/lib/studio/liveSetlist';
import { channelToneSchema } from './src/lib/studio/mixerPlan';
import { controlRange, isMixValue, mixTone } from './src/lib/studio/stripControls';

/** Arm several moves on a control that rests at `value`, all from time 0. */
const arm = (value: number, moves: Parameters<typeof armMove>[2][]) =>
    moves.reduce<ControlMove[]>((armed, move) => armMove(value, armed, move, 0).moves, []);

test('a control jumps, glides and goes back on the audio clock', () => {
    const build = arm(1, [{ id: 'build', from: .2, to: .8, start: 10, end: 14 }]);
    assert.deepEqual([9.9, 10, 12, 14, 20].map(at => Number(levelAt(1, build, at).toFixed(3))), [1, .2, .5, .8, .8]);
    const kill = arm(1, [{ id: 'kill', from: 0, to: 0, start: 4, end: 4, until: 6 }]);
    assert.deepEqual([3.99, 4, 5.99, 6].map(at => levelAt(1, kill, at)), [1, 0, 0, 1]);
    // It goes back to where the move before it left the control, not to where the control stands now.
    const after = arm(1, [{ id: 'down', from: .3, to: .3, start: 2, end: 2 }, { id: 'throw', from: .9, to: .9, start: 4, end: 4, until: 5 }]);
    assert.equal(levelAt(1, after, 5.5), .3);
});

test('two moves never share one control at the same time, and a new move wins where another goes back', () => {
    const ramp = { id: 'a', from: 0, to: 1, start: 10, end: 14 };
    for (const other of [{ id: 'b', from: 0, to: 0, start: 12, end: 12 }, { id: 'b', from: 1, to: 0, start: 13, end: 16 }, { id: 'b', from: 0, to: 0, start: 9, end: 9, until: 11 }]) {
        assert.throws(() => arm(1, [ramp, other]), /already has another move/);
    }
    assert.throws(() => arm(1, [{ id: 'a', from: 0, to: 0, start: 4, end: 4 }, { id: 'b', from: 1, to: 1, start: 4, end: 4 }]), /already has another move/);
    assert.throws(() => arm(1, [{ id: 'a', from: 0, to: 0, start: 4, end: 4, until: 8 }, { id: 'b', from: .5, to: .5, start: 6, end: 6 }]), /already has another move/);
    assert.throws(() => arm(1, [{ id: 'a', from: 0, to: 1, start: 4, end: 8, until: 6 }]), /has to arrive/);
    // The echo throw ends on the beat where the next move starts, whichever was armed first.
    const one = { id: 'throw', from: 1, to: 1, start: 4, end: 4, until: 5 }, two = { id: 'next', from: .5, to: .5, start: 5, end: 5 };
    for (const order of [[one, two], [two, one]]) assert.equal(levelAt(0, arm(0, order), 5.1), .5);
    assert.equal(arm(1, [ramp, { id: 'b', from: 1, to: 0, start: 14, end: 16 }]).length, 2, 'moves may touch');
});

test('a move that is taken back leaves the control where it is, or lets go of it', () => {
    const build = arm(1, [{ id: 'build', from: 0, to: 1, start: 0, end: 4 }]);
    assert.deepEqual(takeBackMoves(1, build, 1, 'build'), { value: .25, moves: [] });
    const held = arm(1, [{ id: 'cut', from: 0, to: 0, start: 2, end: 2, until: 6 }]);
    assert.equal(takeBackMoves(1, held, 3, 'cut').value, 1, 'a cut that is taken back opens again');
    assert.equal(takeBackMoves(1, held, 1, 'cut').value, 1);
    assert.ok(held.every(move => move.cancelled));
    // Stopping in the middle: a ramp finishes, a held control goes home, what has not begun is dropped.
    assert.equal(settledLevel(build, 1), 1);
    assert.equal(settledLevel(arm(1, [{ id: 'cut', from: 0, to: 0, start: 2, end: 2, until: 6 }]), 3), 1);
    assert.equal(settledLevel(arm(1, [{ id: 'later', from: 0, to: 0, start: 9, end: 9 }]), 3), undefined);
});

test('a plan that is interrupted knows where it would have been', () => {
    const moves = arm(1, [
        { id: 'rise', from: .2, to: 1, start: 10, end: 20 }, { id: 'cut', from: 0, to: 0, start: 30, end: 30, until: 32 }, { id: 'last', from: .5, to: .5, start: 40, end: 40 },
    ]);
    const round = ({ value, ...rest }: ReturnType<typeof planLevel>) => ({ value: Number(value.toFixed(3)), ...rest });
    assert.deepEqual(round(planLevel(1, moves, 5)), { value: 1 });
    assert.deepEqual(round(planLevel(1, moves, 15)), { value: .6, to: 1, end: 20 }, 'in the middle of a ramp it goes on to the end');
    assert.deepEqual(round(planLevel(1, moves, 25)), { value: 1 });
    assert.deepEqual(round(planLevel(1, moves, 31)), { value: 1 }, 'what is only held for a while is let go');
    assert.deepEqual(round(planLevel(1, moves, 40)), { value: 1 }, 'a move at that very moment comes on top');
    assert.deepEqual(round(planLevel(1, moves, 41)), { value: .5 });
});

const swap: LiveMixOperation = { type: 'set_strip', trackId: 'bass', control: 'low', value: 0 };
const build: LiveMixOperation = { type: 'set_strip', trackId: 'master', control: 'filter', from: -.9, value: 0, durationBars: 8 };
const place = { id: 'c1', bar: 16, label: 'Move' };

test('approved AI cues become the setlist on screen', () => {
    const cue = { ...place, kind: 'mixer', beat: 4, forBeats: 1, operations: [swap, build, { type: 'set_mute', trackId: 'drums', muted: true }] } as HostedSetlistCue;
    const cues = operationCues(cue, cueOperations(cue, () => 1), () => 1);
    assert.deepEqual(cues, [
        { ...place, beat: 4, forBeats: 1, id: 'c1-bass-low', kind: 'ramp', track: 'bass', control: 'low', from: 0, to: 0, bars: 0 },
        { ...place, beat: 4, forBeats: 1, id: 'c1-master-filter', kind: 'ramp', track: 'master', control: 'filter', from: -.9, to: 0, bars: 8 },
        { ...place, beat: 4, forBeats: 1, id: 'c1-drums-mute', kind: 'gate', track: 'drums', control: 'mute', enabled: true },
    ]);
    // A ramp without a start begins where the control stands.
    const open = { ...place, kind: 'mixer', operations: [{ type: 'set_strip', trackId: 'bass', control: 'low', value: 1, durationBars: 2 }] } as HostedSetlistCue;
    assert.equal(operationCues(open, cueOperations(open, () => 1), (channel, control) => channel === 'bass' && control === 'low' ? .1 : 1)[0].kind === 'ramp'
        && (operationCues(open, cueOperations(open, () => 1), () => .1)[0] as { from: number }).from, .1);
    const { cues: stored } = parseStoredLiveSetlist(JSON.stringify({ bars: 32, tailSeconds: 0, sectionsText: '', cues: [
        ...cues, { ...cues[0], id: 'wrong-value', from: 3 }, { ...cues[0], id: 'wrong-name', control: 'pan' },
        { ...cues[0], id: 'gliding-stutter', control: 'stutter', from: 0, to: .25, bars: 2 }, { ...cues[2], id: 'no-master-mute', track: 'master' },
    ] }));
    assert.deepEqual(stored.map(cue => cue.id).sort(), cues.map(cue => cue.id).sort(), 'a saved setlist keeps these moves and drops impossible ones');
});

test('a fade goes to the gain that the operation sets', () => {
    // This used to end at full volume whatever the operation said.
    const ops = withRamps([{ type: 'set_gain', trackId: 'bass', gain: .25 }], [{ trackId: 'bass', from: 1, durationBars: 4 }], () => 1);
    assert.deepEqual(ops, [{ type: 'set_gain', trackId: 'bass', gain: .25, from: 1, durationBars: 4 }]);
    assert.deepEqual(withRamps([], [{ trackId: 'fx', from: 0, durationBars: 2 }], () => .6), [{ type: 'set_gain', trackId: 'fx', gain: .6, from: 0, durationBars: 2 }]);
    assert.equal((trimRamps([build], 3)[0] as { durationBars: number }).durationBars, 3);
    assert.deepEqual(operationChanges([swap, ...ops]), [{ track: 'bass', kind: 'lowTo', value: 0 }, { track: 'bass', kind: 'gainTo', value: .25 }]);
    assert.deepEqual(operationStrips([swap, ...ops, build]), { bass: { low: 0, volume: .25 }, master: { filter: 0 } });
});

test('the official tool moves every control of a strip and refuses values that do not exist', () => {
    const ok = (operation: object, kind = 'perform') => kind === 'perform'
        ? hostedPerformCommandSchema.safeParse({ type: 'perform', targetBar: 16, operations: [operation] }).success
        : hostedSetlistCueSchema.safeParse({ ...place, kind: 'mixer', operations: [operation] }).success;
    const op = { type: 'set_strip', trackId: 'bass', control: 'low', value: 0 };
    for (const good of [op, build, { ...op, control: 'stutter', value: .25 }, { ...op, control: 'filter', value: -1 }, { ...op, trackId: 'master', control: 'volume', value: .5 }]) {
        assert.ok(ok(good) && ok(good, 'cue'), JSON.stringify(good));
    }
    for (const wrong of [
        { ...op, value: 2.5 }, { ...op, value: -.1 }, { ...op, from: 3 }, { ...op, control: 'pan' }, { ...op, trackId: 'reverb' }, { ...op, control: 'stutter', value: .3 },
        { ...op, control: 'stutter', value: .25, durationBars: 1 }, { ...op, control: 'echo', value: -1 }, { type: 'set_mute', trackId: 'master', muted: true },
    ]) assert.ok(!ok(wrong) && !ok(wrong, 'cue'), JSON.stringify(wrong));
    assert.ok(isMixValue('stutter', 0) && !isMixValue('low', NaN) && controlRange('volume').max >= 1);
});

test('the assistant hears which controls are away from rest, and nothing about the others', () => {
    const rest = { volume: 1, low: 1, mid: 1, high: 1, filter: 0, echo: 0, reverb: 0, stutter: 0 };
    assert.deepEqual(mixTone(() => rest), {});
    const tone = mixTone(channel => ({ bass: { ...rest, volume: .4, low: 0 }, master: { ...rest, volume: .8, filter: -.45678 } } as Record<string, typeof rest>)[channel]);
    // Stem faders are already in the report; the master has no place of its own there.
    assert.deepEqual(tone, { bass: { low: 0 }, master: { volume: .8, filter: -.457 } });
    assert.ok(channelToneSchema.safeParse(tone).success);
    assert.ok(!channelToneSchema.safeParse({ bass: { low: 7 } }).success);
    assert.ok(hostedTakeStatusSchema.shape.mix.safeParse({ master: 1, stems: { drums: 1, bass: 1, melody: 1, voice: 1, fx: 1 }, muted: [], soloed: [], tone }).success);
});
