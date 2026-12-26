import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedPerformCommandSchema, hostedSetlistCueSchema } from './src/lib/studio/hostedLanes';
import { isValidSetlistCue, tempoChanges, tempoLabel } from './src/lib/studio/liveSetlist';
import { LiveTake, type LiveBoundary, type LiveTempo } from './src/lib/studio/liveTake';
import { bpmToCps, cpsToBpm, cycleOf, lengthOf, TempoMap, timeOf } from './src/lib/strudel/tempoMap';

const near = (actual: number, expected: number, off = 1e-9) => assert.ok(Math.abs(actual - expected) <= off, `${actual} is not ${expected}`);
/** Bar 1 is cycle 0 and sounds at second 10. At 120 BPM a bar lasts two seconds. */
const at120 = () => TempoMap.steady(0, 10, bpmToCps(120));

test('a steady tempo is a straight line', () => {
    const map = at120();
    near(map.timeAt(4), 18);
    near(map.cycleAt(18), 4);
    near(map.timeAt(-1), 8);
    near(cpsToBpm(map.cpsAt(100)), 120);
});

test('a jump keeps every bar number and shortens the bars after it', () => {
    const map = at120().plan(0, [{ cycle: 4, bpm: 240 }]);
    near(map.timeAt(4), 18);
    near(map.timeAt(6), 20);
    near(map.cycleAt(20), 6);
    near(cpsToBpm(map.cpsAt(3.99)), 120);
    near(cpsToBpm(map.cpsAt(4)), 240);
});

test('a glide changes the tempo by the same amount in every bar and ends exactly on the goal', () => {
    const map = TempoMap.steady(0, 0, bpmToCps(128)).plan(0, [{ cycle: 8, bpm: 174, bars: 8 }]);
    near(cpsToBpm(map.cpsAt(8)), 128);
    near(cpsToBpm(map.cpsAt(12)), 151);
    assert.equal(map.cpsAt(16), bpmToCps(174));
    // Adding up very short steps gives the same time as the formula.
    let seconds = map.timeAt(8);
    const step = 1e-4;
    for (let i = 0; i < 8 / step; i++) seconds += step / map.cpsAt(8 + (i + .5) * step);
    near(map.timeAt(16), seconds, 1e-7);
    near(map.timeAt(17) - map.timeAt(16), 240 / 174);
    for (const cycle of [0, 7.9, 8, 8.001, 11.3, 15.999, 16, 40]) near(map.cycleAt(map.timeAt(cycle)), cycle);
});

test('slowing down works the same way', () => {
    const map = TempoMap.steady(0, 0, bpmToCps(174)).plan(0, [{ cycle: 2, bpm: 70, bars: 4 }]);
    near(cpsToBpm(map.cpsAt(4)), 122);
    near(cpsToBpm(map.cpsAt(6)), 70);
    for (const cycle of [2.5, 5.75, 9]) near(map.cycleAt(map.timeAt(cycle)), cycle);
});

test('a new plan leaves the past alone, also in the middle of a glide', () => {
    const glide = { cycle: 4, bpm: 180, bars: 8 }, first = at120().plan(0, [glide]);
    const same = first.plan(7, [glide]), more = first.plan(7, [glide, { cycle: 14, bpm: 90 }]), without = first.plan(7, []);
    for (const cycle of [0, 4, 5.5, 7]) for (const map of [same, more, without]) near(map.timeAt(cycle), first.timeAt(cycle));
    // The glide goes on in the same line.
    for (const cycle of [8, 11, 12, 13]) for (const map of [same, more]) near(map.timeAt(cycle), first.timeAt(cycle));
    near(cpsToBpm(more.cpsAt(14)), 90);
    // Taken out of the list, it stops where it was.
    near(cpsToBpm(without.cpsAt(20)), 120 + 60 * 3 / 8);
});

test('the next change cuts a glide short', () => {
    const map = at120().plan(0, [{ cycle: 0, bpm: 200, bars: 8 }, { cycle: 4, bpm: 100 }]);
    near(cpsToBpm(map.cpsAt(3.999999)), 160, 1e-4);
    near(cpsToBpm(map.cpsAt(4)), 100);
    near(cpsToBpm(map.cpsAt(9)), 100);
    const late = at120().plan(6, [{ cycle: 0, bpm: 200, bars: 8 }, { cycle: 4, bpm: 100, bars: 4 }]);
    near(cpsToBpm(late.cpsAt(8)), 100);
});

test('the points between which the tempo is a line: one per bar of a glide', () => {
    const map = at120().plan(0, [{ cycle: 2, bpm: 180, bars: 2.5 }, { cycle: 8, bpm: 90 }]);
    const points = map.points(11);
    assert.deepEqual(points.map(({ cps, glides }) => [Math.round(cpsToBpm(cps)), glides]),
        [[120, false], [120, false], [144, true], [168, true], [180, true], [180, false], [90, false]]);
    near(points[0].time, 11);
    near(points[2].time, map.timeAt(3));
    near(points.at(-1)!.time, map.timeAt(8));
    // From the middle of the glide on.
    assert.deepEqual(map.points(map.timeAt(3.5)).map(({ cps }) => Math.round(cpsToBpm(cps))), [156, 168, 180, 180, 90]);
});

test('no beats last exactly no time, so a stutter that is off stays off', () => {
    let traces = 0;
    for (const bpm of [84, 128, 174, 200]) for (const begin of [1.3, 2.8213, 5.8827]) {
        const clocks = [
            { cycle: 0, audioTime: begin, secondsPerBar: 240 / bpm },
            { cycle: 0, audioTime: begin, secondsPerBar: 240 / bpm, map: TempoMap.steady(0, begin, bpmToCps(bpm)) },
        ];
        // The audio clock moves in blocks of 128 samples.
        for (const clock of clocks) for (let block = 0; block < 400; block++) {
            const at = (Math.ceil(begin * 375) + block * 97) / 375;
            if (timeOf(clock, cycleOf(clock, at)) !== at) traces++;
            assert.equal(lengthOf(clock, 0, at), 0);
            assert.ok(Math.abs(lengthOf(clock, .25, at) - 60 / bpm) < 1e-9);
        }
    }
    assert.ok(traces > 100, 'Worked out there and back, it would often leave a trace');
});

test('a clock without a map still knows its bars', () => {
    const clock = { cycle: 3, audioTime: 100, secondsPerBar: 2 };
    near(timeOf(clock, 5), 104);
    near(cycleOf(clock, 99), 2.5);
    const map = at120().plan(0, [{ cycle: 4, bpm: 240 }]).later(.05);
    near(timeOf({ ...clock, map }, 6), 20.05);
    near(cycleOf({ ...clock, map }, 20.05), 6);
});

/** A take of 32 bars at 120 BPM whose clock really follows its tempo plan. Bar 1 is cycle 11 and sounds at second 22. */
function tempoTake() {
    let now = 20.1, map = TempoMap.steady(0, 0, bpmToCps(120));
    const alarms = new Set<number>(), planned = () => map.cycleAt(now + .2);
    const take = new LiveTake({
        clock: () => {
            const cycle = map.cycleAt(now);
            return { cycle, scheduledThrough: planned(), audioTime: now, secondsPerBar: 1 / map.cpsAt(cycle), map,
                alarm: at => { alarms.add(at); return () => { alarms.delete(at); }; } };
        },
        planTempo: steps => { map = map.plan(planned(), steps); },
    });
    const { takeId } = take.begin({ bars: 32, bpm: 120, sections: [], tailSeconds: 2 });
    const places = new Map<string, LiveBoundary>();
    const arm = (requestId: string, targetBar: number, options: { tempo?: LiveTempo; beat?: number; forBeats?: number } = {}) => take.arm({
        requestId, targetBar, label: requestId, changes: [], tempo: options.tempo, mixerOnly: !options.tempo,
        timing: { takeId, afterBar: 0, quantize: 'next_bar', beat: options.beat, forBeats: options.forBeats },
        prepare: at => { places.set(requestId, at); },
    });
    return { take, arm, alarms, at: (id: string) => places.get(id)!, map: () => map,
        /** Let the clock run in the steps of the studio's own timer. */
        run(until: number) { while (now < until && take.snapshot().state !== 'ended') { now += .07; take.tick(); } } };
}

test('every armed cue keeps its bar when the tempo plan changes, whatever the order in which they were armed', () => {
    const f = tempoTake();
    try {
        f.arm('before', 5);
        f.arm('inside', 13);
        f.arm('cut', 20, { beat: 4, forBeats: 1 });
        near(f.at('cut').audioTime, 22 + 19.75 * 2);
        f.arm('up', 9, { tempo: { bpm: 174, bars: 8 } });
        f.arm('after', 25);
        for (const [id, cycle] of [['before', 15], ['up', 19], ['inside', 23], ['cut', 30.75], ['after', 35]] as const) {
            near(f.at(id).audioTime, f.map().timeAt(cycle));
        }
        near(f.at('before').audioTime, 30);
        near(cpsToBpm(1 / f.at('inside').secondsPerBar), 147);
        near(f.at('cut').until! - f.at('cut').audioTime, 60 / 174);
        // The recording ends on the last bar of the new plan, and only there.
        near(Math.max(...f.alarms), f.map().timeAt(43) + 2);
        assert.equal(f.alarms.size, 2);
        f.run(200);
        const { ledger, state } = f.take.snapshot();
        assert.equal(state, 'ended');
        assert.deepEqual(ledger.map(({ requestId, bar, lateMs }) => [requestId, bar, lateMs]), [['before', 5, 0], ['up', 9, 0], ['inside', 13, 0], ['cut', 20, 0], ['after', 25, 0]]);
        for (const { requestId, seconds } of ledger) near(seconds, f.at(requestId).audioTime - 22, 1e-4);
    } finally { f.take.dispose(); }
});

test('the take shows the tempo of the moment and is not disturbed by its own plan', () => {
    const f = tempoTake();
    try {
        f.arm('up', 3, { tempo: { bpm: 180, bars: 4 } });
        f.arm('down', 9, { tempo: { bpm: 90 } });
        assert.equal(f.take.snapshot().tempo, 120);
        f.run(f.map().timeAt(15));
        near(f.take.snapshot().tempo!, 150, 1);
        f.run(f.map().timeAt(18));
        assert.equal(f.take.snapshot().tempo, 180);
        f.run(f.map().timeAt(20));
        assert.equal(f.take.snapshot().tempo, 90);
        assert.equal(f.take.snapshot().bpm, 120);
    } finally { f.take.dispose(); }
});

test('taking a tempo change back brings every later cue back to its old moment', () => {
    const f = tempoTake();
    try {
        f.arm('late', 17);
        f.arm('up', 9, { tempo: { bpm: 180 } });
        near(f.at('late').audioTime, 22 + 8 * 2 + 8 * 240 / 180);
        assert.equal(f.take.cancel('up', 'Not now.')?.status, 'expired');
        near(f.at('late').audioTime, 22 + 16 * 2);
        near(Math.max(...f.alarms), 22 + 32 * 2 + 2);
    } finally { f.take.dispose(); }
});

test('a tempo change whose notes are planned already comes, and a way back to the loop keeps the plan', () => {
    const f = tempoTake();
    try {
        f.arm('up', 3, { tempo: { bpm: 180 } });
        f.arm('move', 6);
        f.arm('down', 9, { tempo: { bpm: 90 } });
        f.take.cancelBefore(Infinity, 'Back to the loop.');
        assert.deepEqual(['up', 'move', 'down'].map(id => f.take.receipt(id)?.status), ['armed', 'expired', 'armed']);
        // Bar 3 sounds at second 26, and notes are planned .2 seconds ahead.
        f.run(25.85);
        assert.equal(f.take.cancel('up', 'Too late.')?.status, 'armed');
        assert.equal(f.take.cancelAll(), 1);
        f.run(27);
        assert.deepEqual(['up', 'down'].map(id => f.take.receipt(id)?.status), ['applied', 'expired']);
        near(cpsToBpm(f.map().cpsAt(100)), 180);
    } finally { f.take.dispose(); }
});

test('two tempo changes can not share a place', () => {
    const f = tempoTake();
    try {
        f.arm('one', 5, { tempo: { bpm: 180 } });
        assert.match(f.arm('two', 5, { tempo: { bpm: 90 } }).reason ?? '', /Another tempo change is already armed for bar 5/);
        assert.equal(f.arm('three', 5, { beat: 2, tempo: { bpm: 90 } }).status, 'armed');
        near(cpsToBpm(f.map().cpsAt(15.1)), 180);
    } finally { f.take.dispose(); }
});

test('setlists and AI tools take a tempo cue, and refuse one without a tempo', () => {
    const cue = { id: 'up', bar: 49, label: 'Up', kind: 'tempo', bpm: 174, bars: 8 };
    assert.ok(isValidSetlistCue(cue));
    for (const wrong of [{ bpm: 300 }, { bpm: undefined }, { bpm: 120.5 }, { bars: -1 }, { bars: undefined }, { forBeats: 1 }]) assert.ok(!isValidSetlistCue({ ...cue, ...wrong }), JSON.stringify(wrong));
    assert.equal(tempoLabel(cue), 'Tempo to 174 BPM over 8 bars');
    assert.equal(tempoLabel({ bpm: 90 }), 'Tempo to 90 BPM');
    assert.deepEqual(tempoChanges({ bpm: 90, bars: 0 }), [{ track: 'tempo', kind: 'bpm', value: 90 }]);
    const plan = { id: 'up', bar: 49, label: 'Up', kind: 'tempo', bpm: 174, durationBars: 8 };
    const planned = (value: object) => hostedSetlistCueSchema.safeParse(value).success;
    assert.ok(planned(plan));
    assert.ok(planned({ ...plan, durationBars: undefined, beat: 3 }));
    assert.ok(!planned({ ...plan, bpm: undefined }));
    assert.ok(!planned({ ...plan, kind: 'mixer' }));
    assert.ok(!planned({ ...plan, forBeats: 2 }));
    const perform = (value: object) => hostedPerformCommandSchema.safeParse({ type: 'perform', ...value }).success;
    assert.ok(perform({ targetBar: 49, bpm: 174, bpmBars: 8 }));
    assert.ok(perform({ bpm: 174 }));
    assert.ok(!perform({ targetBar: 49, bpmBars: 8, source: 's("bd")' }));
});
