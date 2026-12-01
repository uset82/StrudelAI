import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildGardenSoundReview, captureGardenControls, editGardenSound, projectGardenEvent } from './src/lib/studio/gardenSoundEdit';
import { createGardenTake } from './src/lib/studio/gardenPhraseCapture';
import type { GardenTarget, GardenTimbre } from './src/lib/studio/gardenComparison';

const bass: GardenTarget = { trackId: 'bass' };
const snare: GardenTarget = { trackId: 'drums', drumVoice: 'sd' };
const timbre: GardenTimbre = { synth: 'triangle', cutoffHz: 1375, resonance: 2, attack: 0.007, decay: 0.22 };
let fixtureScope: Record<string, unknown>;

before(async () => {
    const core = await import('@strudel/core');
    const { miniAllStrings, mini } = await import('@strudel/mini');
    miniAllStrings();
    fixtureScope = { s: core.s, note: core.note, m: mini, stack: core.stack, chooseCycles: core.chooseCycles };
});

function edit(source: string, target = bass, sound = timbre) {
    const result = editGardenSound(source, target, sound);
    assert.equal(result.status, 'edited');
    return result.source;
}

interface TestHap {
    whole: { begin: number; end: number };
    value: Record<string, unknown>;
}

// Only test-owned fixtures pass through this playback-free Strudel scheduler.
function queryFixture(source: string) {
    const expression = source.replace(/^\s*expr:/, '');
    const pattern = runInNewContext(expression, fixtureScope, { timeout: 3000 });
    return (pattern.queryArc(0, 4) as TestHap[]).map(hap => ({
        begin: Number(hap.whole.begin), end: Number(hap.whole.end), ...hap.value,
    } as Record<string, unknown>));
}

test('hand-written bass retains its exact source, varying notes, rests, durations and accents', () => {
    const body = "note(m('c2 ~ [eb2 g2] <c3 db3>')).s('square').slow(2)\n  .gain('<0.8 0.32>').velocity('.55 .9').pan(.4)";
    const original = 'expr:' + body + ' // keep my swing';
    const changed = edit(original);
    assert.ok(changed.startsWith('expr:' + body));
    assert.ok(changed.endsWith(' // keep my swing'));
    const oldEvents = queryFixture(original);
    assert.ok(oldEvents.length >= 6);
    const expected = oldEvents.map(event => ({
        ...event, s: 'triangle', cutoff: 1375, resonance: 2, attack: 0.007, decay: 0.22,
    }));
    assert.deepEqual(queryFixture(changed), expected);
    assert.equal(edit(changed), changed);
});

test('an expression driving live pitch remains live across cycles and Apply', () => {
    const original = "note(chooseCycles('c2', 'd2', 'eb2', 'g2')).s('sine').fast(4).gain(.4)";
    const changed = edit(original);
    assert.ok(changed.startsWith(original));
    const phrase = (code: string) => queryFixture(code).map(({ begin, end, note, gain }) => ({ begin, end, note, gain }));
    assert.deepEqual(phrase(changed), phrase(original));
    assert.ok(new Set(phrase(changed).map(e => e.note)).size > 1);
});

test('a named kit voice alone changes, including layered and indexed hits', () => {
    const original = "expr:stack(s('bd ~ sd:2 sd:1').gain('.9 .3 .75 .4'), s('hh*8').pan(.2), s('sd2*2').gain(.1))";
    const changed = edit(original, snare);
    assert.ok(changed.startsWith(original));
    const oldEvents = queryFixture(original);
    assert.ok(oldEvents.some(event => event.s === 'sd' && event.n === 2));
    assert.deepEqual(queryFixture(changed), oldEvents.map(event => event.s === 'sd'
        ? { ...event, cutoff: 1375, resonance: 2, attack: 0.007, decay: 0.22 } : event));
    const hats: GardenTarget = { trackId: 'drums', drumVoice: 'hh' };
    const withHat = edit(changed, hats, { ...timbre, cutoffHz: 9000 });
    const newSnare = edit(withHat, snare, { ...timbre, cutoffHz: 940 });
    assert.equal((newSnare.match(/withValue/g) ?? []).length, 2);
    assert.equal(edit(newSnare, snare, { ...timbre, cutoffHz: 940 }), newSnare);
    assert.deepEqual(queryFixture(newSnare), queryFixture(withHat).map(event => event.s === 'sd' ? { ...event, cutoff: 940 } : event));
});

test('legacy bare mini patterns retain the original note or hit sequence', () => {
    const changed = edit('c2 ~ [eb2 g2] c3');
    assert.ok(changed.startsWith('expr:note(m("c2 ~ [eb2 g2] c3"))'));
    assert.equal(queryFixture(changed).length, 16);
    const drumPattern = edit('bd ~ sd:3 hh', snare);
    assert.deepEqual(queryFixture(drumPattern).filter(e => e.s === 'sd').map(e => e.n), [3, 3, 3, 3]);
});

test('ambiguous targets, statements, invalid inputs, dynamic kit IDs and external outputs require review', () => {
    for (const code of ['myLiveBass', 'note(', 'const a = note("c3"); a', 'note("a2").midi()', '', 'note("a2"); note("a3")',
        'note("a2").lpf(sine.range(300, 1000))', 'note("a2").s("<sine triangle>")']) {
        assert.equal(editGardenSound(code, bass, timbre).status, 'review');
    }
    for (const [code, target] of [
        ["s('bd sd')", { trackId: 'drums' }],
        ["s('bd sd2')", snare],
        ["s('sd').s('hh')", snare],
        ['s(getCurrentKit())', snare],
        ["s('sd')", { trackId: 'bass', drumVoice: 'sd' }],
    ] as const) assert.equal(editGardenSound(code, target, timbre).status, 'review');
    for (const invalid of [{ cutoffHz: NaN }, { resonance: Infinity }, { attack: -1 }, { synth: "sine').gain(0)//" }]) {
        assert.equal(editGardenSound("note('a2')", bass, { ...timbre, ...invalid }).status, 'review');
    }
});

test('a separate review draft is auditionable without substituting a captured phrase into the original', () => {
    for (const [target, key, value] of [[bass, 'note', 'c3'], [snare, 's', 'sd']] as const) {
        const result = buildGardenSoundReview(target, timbre);
        assert.equal(result.status, 'edited');
        assert.ok(queryFixture(result.source).every(event => event[key] === value && event.cutoff === 1375));
    }
});

test('audition data equals applied Strudel events with dry mix, envelope, pan, velocity and protected kit hits', () => {
    const melodic = "note('c2 [eb2 g2] ~ db3').s('sawtooth').sustain(.3).release(.19).pan(.17).gain(.46).velocity(.77).dry(.85).lpq(3)";
    const kit = "stack(s('bd ~ sd:3 sd:1').gain(.43).pan(.31), s('hh*4').gain(.2).velocity(.65)).room(.18).dry(.7)";
    for (const [source, target] of [[melodic, bass], [kit, snare]] as const) {
        const capture = createGardenTake(target.trackId, 120, 0);
        const originalHits = queryFixture(source).filter(hit => Number(hit.begin) < capture.end);
        for (const hit of originalHits) {
            const { begin, end, ...value } = hit;
            capture.add({ whole: { begin: Number(begin) }, duration: Number(end) - Number(begin), value });
        }
        const phrase = capture.finish('capture');
        assert.ok(phrase);
        const onsetOrder = (a: Record<string, unknown>, b: Record<string, unknown>) => Number(a.begin) - Number(b.begin);
        const expectedHits = (rows: Record<string, unknown>[]) => rows.sort(onsetOrder).map(hit => ({
            gain: 0.8, velocity: 1, ...hit,
        }));
        for (const [sound, expected] of [[undefined, originalHits], [timbre, queryFixture(edit(source, target)).filter(hit => Number(hit.begin) < capture.end)]] as const) {
            const audible: Record<string, unknown>[] = phrase.events.map(event => ({
                begin: event.onset, end: event.onset + event.duration, ...projectGardenEvent(event, target, sound),
            }));
            assert.deepEqual(audible, expectedHits(expected));
        }
    }
});

test('frozen audition controls omit routing, functions, channel selection and non-finite values', () => {
    const value = { orbit: 2, duckorbit: 1, analyze: 'other', source: () => {}, channels: [1, 2], drive: NaN,
        ftype: 'ladder', cutoff: 870, ir: 'external/path', release: 0.04, vowel: 'a', pan: .8 };
    const controls = captureGardenControls(value);
    assert.deepEqual(controls, { ftype: 'ladder', cutoff: 870, release: .04, vowel: 'a', pan: .8 });
    assert.ok(Object.isFrozen(controls));
});
