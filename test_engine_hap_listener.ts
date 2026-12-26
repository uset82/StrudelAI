import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createScheduledHapFeed, toScheduledHapEvent, type ScheduledHapEvent } from './src/lib/strudel/scheduledHaps';

test('maps note names, MIDI numbers, frequencies and reserved orbits', () => {
    assert.deepEqual(toScheduledHapEvent({ note: 'c2', s: 'square', orbit: 12, gain: 0 }, 2.25, .5), {
        onset: 2.25, duration: .5, midi: 36, pitchClass: 0, sound: 'square', orbit: 12, track: 'bass', gain: 0,
    });
    for (const [note, midi, pitchClass] of [['eb2', 39, 3], [64, 64, 4], ['Db4', 61, 1], ['b-2', -1, 11]] as const) {
        const result = toScheduledHapEvent({ note }, 0, 1);
        assert.equal(result.midi, midi);
        assert.equal(result.pitchClass, pitchClass);
    }
    assert.equal(toScheduledHapEvent({ freq: 440 }, 0, 1).midi, 69);
    assert.equal(toScheduledHapEvent({ freq: 0 }, 0, 1).pitchClass, null);
    const drums = toScheduledHapEvent({ s: 'bd', orbit: 11 }, 0, 1);
    assert.equal(drums.track, 'drums');
    assert.equal(drums.midi, null);
    assert.equal(drums.gain, 1);
    assert.equal(toScheduledHapEvent({ orbit: 0 }, 0, 1).track, null);
    assert.equal(toScheduledHapEvent({}, 0, 1).track, null);
});

test('isolates listener exceptions and unsubscribes independent registrations', () => {
    const feed = createScheduledHapFeed();
    const seen: ScheduledHapEvent[] = [];
    const broken = feed.subscribe(() => { throw new Error('test visual renderer'); });
    const report = (event: ScheduledHapEvent) => seen.push(event);
    const first = feed.subscribe(report);
    const second = feed.subscribe(report);
    feed.publish({ note: 'eb2' }, 5, .125);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1]);
    first();
    first();
    feed.publish({ note: 'c2' }, 6, .125);
    assert.equal(seen.length, 3);
    broken();
    second();
    assert.equal(feed.active, false);
});

test('the idle feed never reads hap values', () => {
    const feed = createScheduledHapFeed();
    assert.equal(feed.active, false);
    const unreadable = new Proxy({}, { get() { assert.fail('Idle feed touched the hap'); } });
    feed.publish(unreadable, 0, 0);
    const engine = readFileSync(new URL('./src/lib/strudel/engine.ts', import.meta.url), 'utf8');
    assert.match(engine, /if \(scheduledHapFeed\.active\) scheduledHapFeed\.publish\(/);
    assert.equal(engine.split('scheduledHapFeed.publish(').length, 2, 'and there is no other place that publishes');
});

test('malformed scheduled values cannot interrupt the audio producer', () => {
    const feed = createScheduledHapFeed();
    let delivered = false;
    const stop = feed.subscribe(() => { delivered = true; });
    const unreadable = new Proxy({}, { get() { throw new Error('Unresolved value'); } });
    assert.doesNotThrow(() => feed.publish(unreadable, 0, 0));
    assert.equal(delivered, false);
    stop();
});
