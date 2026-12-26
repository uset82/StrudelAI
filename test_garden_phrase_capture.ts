import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@strudel/core';
import { m } from '@strudel/mini';
import {
    createGardenTake, isGardenRackOutput, markGardenRack, readGardenTrackPhrase, recordGardenPhrase,
    type GardenHap, type ScheduledGardenHap,
} from './src/lib/studio/gardenPhraseCapture';

test('stopped track reads both bars once without loading any audio device', () => {
    const source = 'expr:slowcat(note(m("d2 ~ a2 ~")).s("triangle").gain(0.6), note("f2").s("square").clip(0.5))';
    const phrase = readGardenTrackPhrase('bass', source, 98);
    assert.ok(phrase);
    assert.deepEqual([phrase.trackId, phrase.bpm, phrase.cycles, phrase.source], ['bass', 98, 2, 'track']);
    assert.deepEqual(phrase.events.map(e => [e.note, e.onset, e.duration, e.sound, e.gain, e.velocity]), [
        ['d2', 0, 0.25, 'triangle', 0.6, 1],
        ['a2', 0.5, 0.25, 'triangle', 0.6, 1],
        ['f2', 1, 0.5, 'square', 0.8, 1],
    ]);
    assert.ok(Object.isFrozen(phrase) && Object.isFrozen(phrase.events) && Object.isFrozen(phrase.events[0]));
});

test('bare notation keeps the PAT instrument and explicit sample indexes', () => {
    const drums = readGardenTrackPhrase('drums', 'bd:1 ~ sd:2 hh', 120);
    assert.deepEqual(drums?.events.map(e => [e.onset, e.sound, e.sampleIndex]), [
        [0, 'bd', 1], [0.5, 'sd', 2], [0.75, 'hh', undefined],
        [1, 'bd', 1], [1.5, 'sd', 2], [1.75, 'hh', undefined],
    ]);
    assert.equal(readGardenTrackPhrase('voice', 'c3 d3', 120)?.events[0].sound, 'sawtooth');
});

test('silence, unknown live code, and oversized sources leave the reference available', () => {
    for (const source of ['', 'silence', '~ ~', 's("~")', 's("bd").gain(0)', 's("bd").onTrigger(() => {})',
        'globalThis.__executed = true', 's("bd*999999")', 'a'.repeat(5000)]) {
        assert.equal(readGardenTrackPhrase('drums', source, 120), null, source.slice(0, 40));
    }
});

test('a stopped track with chance in it reads the take that bars 1 and 2 will play', () => {
    const phrase = readGardenTrackPhrase('drums', 's("hh*16").degradeBy(.5)', 120);
    const played = core.s(m('hh*16')).degradeBy(0.5).queryArc(0, 2).filter((hap: ScheduledGardenHap & {hasOnset(): boolean}) => hap.hasOnset());
    assert.ok(phrase && phrase.events.length > 4 && phrase.events.length < 28, `${phrase?.events.length} hits`);
    assert.deepEqual(phrase.events.map(e => e.onset), played.map((hap: ScheduledGardenHap) => hap.whole!.begin.valueOf()));
});

test('capture freezes one resolved chance take and excludes other orbits, other same-orbit layers and MIDI-only output', async () => {
    let armed = true;
    let cursor = 3.85;
    let listener: ((hap: GardenHap) => void) | null = null;
    const pending = recordGardenPhrase('drums', 120, new AbortController().signal, () => cursor, next => {
        listener = next;
        return () => { listener = null; };
    });
    const hits = core.s(m('hh:3*16')).degradeBy(0.5).velocity(0.7).gain(0.43).orbit(11);
    const otherTrack = core.note('d2').orbit(12);
    const external = core.s('cp').orbit(11).onTrigger(() => {}, true);
    const rack = markGardenRack(core.stack(hits, otherTrack, external), () => armed);
    const master = core.stack(rack, core.s('sd').orbit(11));
    let queries = 0;
    const selected: number[] = [];
    for (const [begin, end] of [[3.85, 4.4], [4.4, 5.51], [5.51, 6.02]]) {
        queries++;
        const haps: ScheduledGardenHap[] = master.queryArc(begin, end).filter((hap: {hasOnset(): boolean}) => hap.hasOnset());
        for (const hap of haps) {
            if (!isGardenRackOutput(hap, 11)) continue;
            assert.equal(hap.value.s, 'hh');
            const onset = hap.whole!.begin.valueOf();
            if (onset >= 4 && onset < 6) selected.push(onset - 4);
            listener!(hap);
        }
    }
    cursor = 6.02;
    const phrase = await pending;
    armed = false;
    assert.equal(listener, null);
    assert.ok(phrase && phrase.events.length > 0 && phrase.events.length < 32);
    for (const slot of ['Original', 'A', 'B', 'C']) {
        assert.deepEqual(phrase.events.map(e => e.onset), selected, slot);
        assert.ok(phrase.events.every(e => e.sound === 'hh' && e.sampleIndex === 3 && e.velocity === 0.7 && e.gain === 0.43));
    }
    assert.equal(queries, 3);
    assert.ok(master.queryArc(6, 7).every((hap: ScheduledGardenHap) => !isGardenRackOutput(hap, 11)));
});

test('capture discards a stopped clock, cancelled partial take or an empty take, and unsubscribes', async () => {
    const run = async (action: 'stop' | 'abort' | 'empty') => {
        const controller = new AbortController();
        let end: number | null = 0.5;
        let subscribed = false;
        const result = recordGardenPhrase('bass', 120, controller.signal, () => end, next => {
            subscribed = true;
            if (action !== 'empty') next({ whole: {begin: 1}, duration: 0.25, value: {note: 47} });
            return () => { subscribed = false; };
        });
        if (action === 'abort') controller.abort();
        end = action === 'stop' ? null : 3;
        assert.equal(await result, null);
        assert.equal(subscribed, false);
    };
    await Promise.all([run('stop'), run('abort'), run('empty')]);
    const failIfArmed = () => assert.fail('A stopped or already-cancelled capture must not subscribe');
    assert.equal(await recordGardenPhrase('bass', 120, new AbortController().signal, () => null, failIfArmed), null);
    assert.equal(await recordGardenPhrase('bass', 120, AbortSignal.abort(), () => 5, failIfArmed), null);
});

test('capture preserves chords, resolves banked hits, clips the final tail, and rejects an over-budget partial score', () => {
    const take = createGardenTake('melody', 128, 8);
    const add = (note: number, time: number) => take.add({whole: {begin: time}, duration: 1, value: {note, bank: 'kit', s: 'bd', n: 2}});
    add(62, 9.75);
    add(50, 8.125);
    add(53, 8.125);
    add(99, 10);
    assert.deepEqual(take.finish('capture')?.events.map(e => [e.note, e.onset, e.duration, e.sound, e.sampleIndex]), [
        [50, 0.125, 1, 'kit_bd', 2], [53, 0.125, 1, 'kit_bd', 2], [62, 1.75, 0.25, 'kit_bd', 2],
    ]);
    for (let i = 0; i < 257; i++) add(50, 8.125);
    assert.equal(take.finish('capture'), null);
});
