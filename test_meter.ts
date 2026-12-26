import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedPerformCommandSchema } from './src/lib/studio/hostedLanes';
import { cueLength, isCueBeat } from './src/lib/studio/liveSetlist';
import { LiveTake, type LiveBoundary, type LiveTiming } from './src/lib/studio/liveTake';
import { meterOf, METERS, quartersIn, setBarBeats, withMeter } from './src/lib/strudel/meter';
import { bpmToCps, cpsToBpm } from './src/lib/strudel/tempoMap';

const score = 'stack(\n  // DRUMS\n  s("bd*3")\n)';

test('one line at the top of the code sets the meter', () => {
    assert.equal(meterOf(score), '4/4');
    assert.equal(meterOf('// METER 3/4\n' + score), '3/4');
    assert.equal(meterOf('// meter 07 / 8 the odd one\r\n' + score), '7/8');
    assert.equal(meterOf('// STYLE waltz\n// METER 6/8\n' + score), '6/8');
    // A word that only begins like it is an ordinary comment.
    assert.equal(meterOf('// METERS away\n' + score), '4/4');
});

test('a meter that the studio cannot count is an error, not 4/4', () => {
    for (const wrong of ['3/9', '0/4', '9/4', 'waltz', '', '7']) assert.equal(meterOf(`// METER ${wrong}\n${score}`), null, wrong);
});

test('the menu writes the line and takes it out again', () => {
    for (const meter of METERS) {
        const code = withMeter(score, meter);
        assert.equal(meterOf(code), meter);
        assert.equal(withMeter(code, '4/4'), score);
        assert.equal(meterOf(withMeter(code, '5/4')), '5/4');
    }
});

test('the tempo counts quarter notes, so a bar is as long as its meter says', () => {
    assert.deepEqual(['4/4', '3/4', '6/8', '7/8', '12/8', '5/16'].map(quartersIn), [4, 3, 3, 3.5, 6, 1.25]);
    try {
        for (const [meter, seconds] of [['4/4', 2], ['3/4', 1.5], ['7/8', 1.75], ['5/4', 2.5]] as const) {
            setBarBeats(quartersIn(meter));
            assert.ok(Math.abs(1 / bpmToCps(120) - seconds) < 1e-9, meter);
            assert.ok(Math.abs(cpsToBpm(bpmToCps(97)) - 97) < 1e-9, meter);
        }
    } finally { setBarBeats(4); }
});

test('a beat can be as late as the longest bar', () => {
    assert.deepEqual([1, 4.75, 8.75, 9, .75, 2.1].map(beat => isCueBeat(beat)), [true, true, true, false, false, false]);
    assert.equal(isCueBeat(4, 3), false);
    assert.equal(isCueBeat(3.75, 3), true);
    assert.equal(hostedPerformCommandSchema.safeParse({ type: 'perform', targetBar: 3, beat: 5.5, operations: [{ type: 'set_mute', trackId: 'drums', muted: true }] }).success, true);
    assert.equal(hostedPerformCommandSchema.safeParse({ type: 'perform', targetBar: 3, beat: 9, operations: [{ type: 'set_mute', trackId: 'drums', muted: true }] }).success, false);
});

/** A take of 8 bars at 120 BPM that begins at second 10, with a clock that a test turns by hand. */
function takeIn(meter: string) {
    setBarBeats(quartersIn(meter));
    const bar = quartersIn(meter) / 2;
    let time = 10;
    const take = new LiveTake({ clock: () => ({ audioTime: time, cycle: time / bar, secondsPerBar: bar, scheduledThrough: (time + .2) / bar }) });
    const { takeId } = take.begin({ bars: 8, bpm: 120, sections: [{ bar: 1, name: 'Intro' }], tailSeconds: 0 });
    const placed: LiveBoundary[] = [];
    const arm = (requestId: string, timing: Partial<LiveTiming>, targetBar?: number) => take.arm({
        requestId, label: requestId, targetBar, timing: { takeId, afterBar: 0, quantize: 'next_bar', ...timing },
        changes: [{ track: 'drums', kind: 'mute', value: 1 }], prepare: at => { placed.push(at); },
    });
    arm('second bar', {}, 2);
    const start = placed.pop()!.cycle - 1;
    return {
        take, placed, arm,
        /** Turns the clock to this many bars after the start. */
        go: (bars: number) => { time = (start + bars) * bar; take.tick(); },
        seconds: (at: LiveBoundary) => at.audioTime - start * bar,
        end: () => { take.dispose(); setBarBeats(4); },
    };
}

test('a waltz counts three beats, and a cue lands on them', () => {
    const f = takeIn('3/4');
    try {
        assert.equal(f.arm('cut', { beat: 3, forBeats: 1 }, 3).status, 'armed');
        assert.equal(f.placed.length, 1);
        // Two bars of 1.5 seconds and two beats of half a second.
        assert.ok(Math.abs(f.seconds(f.placed[0]) - 4) < 1e-6);
        assert.ok(Math.abs(f.placed[0].until! - f.placed[0].audioTime - .5) < 1e-6);
        assert.deepEqual([1, 3, 4, 6].map(cueLength), ['for 1 beat', 'for 1 bar', 'for 4 beats', 'for 2 bars']);
        const missing = f.arm('four', { beat: 4 }, 5);
        assert.equal(missing.status, 'expired');
        assert.match(missing.reason ?? '', /has no beat 4\. It counts 3 quarter notes/);
        f.go(1.7);
        assert.deepEqual([f.take.snapshot().bar, f.take.snapshot().beatInBar], [2, 3]);
    } finally { f.end(); }
});

test('the last beat of a 7/8 bar is a short one, and the next beat is the next bar', () => {
    const f = takeIn('7/8');
    try {
        const { arm, go, placed } = f, next = (id: string) => arm(id, { quantize: 'next_beat' });
        // Beat 3 begins at 2/3.5 of the bar, beat 4 at 3/3.5.
        go(1.3);
        assert.deepEqual([next('a').targetBar, placed[0].beat], [2, 3]);
        go(1.6);
        assert.deepEqual([next('b').targetBar, placed[1].beat], [2, 4]);
        go(1.86);
        assert.deepEqual([next('c').targetBar, placed[2].beat ?? 1], [3, 1]);
        go(2.95);
        assert.deepEqual([f.take.snapshot().bar, f.take.snapshot().beatInBar], [3, 4]);
    } finally { f.end(); }
});
