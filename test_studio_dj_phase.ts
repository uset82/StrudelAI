import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AudioDeck } from './src/lib/dj/audio-deck';
import { keepBeat, nearestBeat, parseDjBeatgrid, planDjPhaseAlignment, type DjPhaseTimeline } from './src/lib/dj/beatgrid';

const near = (actual: number, expected: number, tolerance = 1e-8) => {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

test('beatgrid import validates fields instead of rounding or guessing', () => {
    assert.deepEqual(parseDjBeatgrid({ bpm: 128, downbeatMs: 230 }, 200), { bpm: 128, downbeatSec: 0.23 });
    assert.deepEqual(parseDjBeatgrid({ bpm: 130 }, 200), { bpm: 130, downbeatSec: null });
    assert.deepEqual(parseDjBeatgrid({ downbeat: 0 }, 200), { bpm: null, downbeatSec: 0 });
    for (const wrong of [{ bpm: 300 }, { bpm: '130' }, { downbeatSec: 200 }, { bpm: 130, downbeatSec: -1 }, { downbeatSec: Infinity }, {}]) {
        assert.equal(parseDjBeatgrid(wrong, 200), null);
    }
});

const leader: DjPhaseTimeline = { bpm: 120, downbeatSec: 0.14, positionSec: 25.4, durationSec: 200, playbackRate: 1 };
const follower: DjPhaseTimeline = { bpm: 130, downbeatSec: 0.9, positionSec: 26.4, durationSec: 240, playbackRate: 120 / 130 };

test('phase planner projects to an exact future grid pair for equivalent tempos', () => {
    const now = 9;
    const plan = planDjPhaseAlignment(now, leader, follower);
    assert.ok(plan);
    assert.ok(plan.when >= now + 0.060);
    near((leader.positionSec + (plan.when - now) * leader.playbackRate - leader.downbeatSec) * leader.bpm / 60, plan.leaderBeatIndex);
    near((plan.followerOffsetSec - follower.downbeatSec) * follower.bpm / 60, plan.followerBeatIndex);
    for (const rate of [44_100, 48_000]) {
        for (let i = 0; i <= 32 * 4; i++) {
            const leadInstant = plan.when + i * (60 / leader.bpm) / leader.playbackRate;
            const followInstant = plan.when + i * (60 / follower.bpm) / follower.playbackRate;
            near(Math.round(leadInstant * rate), Math.round(followInstant * rate), 1);
        }
    }
});

test('phase planner refuses mismatched tempos, end of track or unsafe distant downbeat', () => {
    assert.equal(planDjPhaseAlignment(9, leader, { ...follower, playbackRate: 1 }), null);
    assert.equal(planDjPhaseAlignment(9, { ...leader, durationSec: 25.43 }, follower), null);
    assert.equal(planDjPhaseAlignment(9, { ...leader, positionSec: 0, downbeatSec: 5 }, follower), null);
    assert.equal(planDjPhaseAlignment(9, leader, { ...follower, positionSec: 0, downbeatSec: 5 }), null);
});

class FakeParam {
    value = 0;
    setValueAtTime(value: number) { this.value = value; }
}

class FakeSource {
    playbackRate = new FakeParam();
    detune = new FakeParam();
    onended: (() => void) | null = null;
    disconnected = false;
    starts: [number, number][] = [];
    stops: (number | undefined)[] = [];
    connect() {}
    disconnect() { this.disconnected = true; }
    start(at: number, offset: number) { this.starts.push([at, offset]); }
    stop(at?: number) { this.stops.push(at); }
}

const fixture = () => {
    let ended = 0;
    const sources: FakeSource[] = [];
    const clock = {
        currentTime: 10,
        createBufferSource: () => { const source = new FakeSource(); sources.push(source); return source; },
    };
    const deck = new AudioDeck(clock as unknown as AudioContext, {} as AudioNode, () => { ended += 1; });
    deck.load({ duration: 100 } as AudioBuffer);
    deck.play();
    return { deck, clock, sources, ended: () => ended };
};

test('source starts and stops at the same audio-clock deadline, not a JS timer', () => {
    const { deck, clock, sources, ended } = fixture();
    assert.equal(deck.scheduleSeek(10.001, 3.25), false);
    assert.equal(deck.scheduleSeek(10.25, 3.25), true);
    assert.equal(deck.scheduleSeek(10.3, 5), false);
    assert.deepEqual(sources[0].stops, [10.25]);
    assert.deepEqual(sources[1].starts, [[10.25, 3.25]]);
    clock.currentTime = 10.2;
    near(deck.getCurrentTimeSec(), 0.2);
    clock.currentTime = 10.3;
    sources[0].onended?.();
    near(deck.getCurrentTimeSec(), 3.3);
    assert.equal(ended(), 0);
    assert.equal(sources[0].disconnected, true);
    sources[1].onended?.();
    assert.equal(ended(), 1);
});

test('stopping or manually editing prevents a scheduled source from restarting', () => {
    const first = fixture();
    assert.equal(first.deck.scheduleSeek(10.25, 3.25), true);
    first.clock.currentTime = 10.1;
    first.deck.pause();
    assert.equal(first.sources[1].disconnected, true);
    first.clock.currentTime = 10.4;
    assert.equal(first.deck.isPlaying(), false);
    near(first.deck.getCurrentTimeSec(), 0.1);

    const second = fixture();
    assert.equal(second.deck.scheduleSeek(10.25, 3.25), true);
    second.clock.currentTime = 10.1;
    second.deck.setPlaybackRate(1.5);
    assert.equal(second.sources[1].disconnected, true);
    assert.equal(second.sources.length, 3);
    near(second.sources[2].starts[0][1], 0.1);
    second.clock.currentTime = 10.4;
    near(second.deck.getCurrentTimeSec(), 0.55);
});

test('position tracks detune as well as source playbackRate without jumping on updates', () => {
    const { deck, clock } = fixture();
    clock.currentTime = 11;
    deck.setDetuneCents(1200);
    near(deck.getCurrentTimeSec(), 1);
    near(deck.getEffectivePlaybackRate(), 2);
    clock.currentTime = 12;
    near(deck.getCurrentTimeSec(), 3);
    deck.setPlaybackRate(0.5);
    near(deck.getCurrentTimeSec(), 3);
    clock.currentTime = 13;
    near(deck.getCurrentTimeSec(), 4);
});

test('prepared source and fade can share one future clock instant; Stop disarms the source', () => {
    const { deck, clock, sources, ended } = fixture();
    deck.pause();
    assert.equal(deck.playAt(clock.currentTime, 2), false);
    assert.equal(deck.playAt(15, 3), true);
    assert.deepEqual(sources[1].starts, [[15, 3]]);
    assert.equal(deck.playAt(15, 3), false);
    deck.play();
    assert.equal(sources.length, 2, 'synchronizing UI state does not create a second source');
    near(deck.getCurrentTimeSec(), 3);
    deck.stop();
    assert.equal(sources[1].disconnected, true);
    clock.currentTime = 20;
    assert.equal(deck.isPlaying(), false);
    assert.equal(ended(), 0);
});

test('a jump keeps the count: pressed late or early, it lands just as far from the cue', () => {
    near(keepBeat(120, 10.02, 40), 40.02);
    near(keepBeat(120, 9.98, 40), 39.98);
    // A cue between two beats stays the nearest place on the count.
    near(keepBeat(120, 10, 40.2), 40);
    near(keepBeat(120, 10, 40.3), 40.5);
    near(keepBeat(120, 9.9, 0), .4, 1e-9);
    near(nearestBeat(120, .14, 10.2), 10.14);
    near(nearestBeat(120, .14, .02), .14);
    near(nearestBeat(120, 1.4, .02), .4);
});

test('hot cues in any order, beat jumps and moved loops never lose the beat', () => {
    const { deck, clock, sources } = fixture();
    const phase = () => (deck.getCurrentTimeSec() * 2 + 1e-9) % 1, counted = () => (clock.currentTime * 2 + 1e-9) % 1;
    for (const [at, cue] of [[12.31, 40], [12.95, 8], [13.02, 63.5], [14.777, 8], [15.5, 20]]) {
        clock.currentTime = at;
        assert.ok(deck.jump(position => keepBeat(120, position, cue)));
        const started = sources.at(-1)!.starts[0], stopped = sources.at(-2)!.stops.at(-1);
        assert.equal(started[0], stopped, 'The new place starts when the old one stops');
        assert.ok(Math.abs(started[1] - cue) <= .25 + 1e-9);
        clock.currentTime = at + .1;
        near(phase(), counted(), 1e-6);
    }
    // 16 beats ahead at 120 BPM are 8 seconds, and a running loop moves along.
    deck.setLoop({ enabled: true, startSec: 20, endSec: 22 });
    clock.currentTime = 16.1;
    const before = deck.getCurrentTimeSec(), moved = deck.jump(position => position + 8, { moveLoop: true });
    assert.deepEqual(moved?.loop, { enabled: true, startSec: 28, endSec: 30 });
    clock.currentTime = 16.2;
    near(deck.getCurrentTimeSec(), before + 8.1, 1e-6);
    // A cue outside the loop leaves it. A jump past the end does nothing.
    assert.equal(deck.jump(() => 50)?.loop.enabled, false);
    clock.currentTime = 16.3;
    const here = deck.getCurrentTimeSec();
    assert.equal(deck.jump(position => position + 60), null);
    near(deck.getCurrentTimeSec(), here, 1e-6);
    // A deck that stands still starts exactly on its cue.
    deck.pause();
    assert.equal(deck.jump(() => 33.3)?.offsetSec, 33.3);
    near(deck.getCurrentTimeSec(), 33.3);
});
