// Applied-detection canonicalization against the REAL browser normalization.
// Reference pairs come from fixtures/generate-canonical-pairs.ts, which runs the
// actual validateStrudelDraft from src/lib/studio/strudelDraft.ts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { canonicalStudioSource, deriveApplied } from '../contract.mjs';

const fixturesDir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const { pairs, rejected } = JSON.parse(readFileSync(`${fixturesDir}canonical-pairs.json`, 'utf8'));

test('every reference pair: canonical(proposal) equals canonical(browser-stored form)', () => {
    assert.ok(Array.isArray(pairs) && pairs.length > 0, 'reference pairs must exist');
    for (const { input, stored } of pairs) {
        assert.equal(canonicalStudioSource(input), canonicalStudioSource(stored), input);
    }
});

test('the recorded parser rejections stay empty for the given inputs', () => {
    assert.deepEqual(rejected, [], 'a regeneration rejected inputs; update the canonicalization consciously');
});

test('canonicalization preserves what distinguishes proposals', () => {
    const distinct = [
        ['note("e2 g2")', 'note("e2 a2")'],
        ['.gain(0.7)', '.gain(0.8)'],
        ['s("bd")', 's("sd")'],
        ['.s("triangle")', '.s("sine")'],
    ];
    for (const [left, right] of distinct) {
        assert.notEqual(canonicalStudioSource(left), canonicalStudioSource(right), `${left} vs ${right}`);
    }
});

test('canonicalization converges the browser spellings: expr:, quotes, numbers, whitespace, m(), silence', () => {
    assert.equal(canonicalStudioSource("note('e2  g2').s('triangle').gain(0.70)"), 'note("e2  g2").s("triangle").gain(0.7)');
    assert.equal(canonicalStudioSource('expr:note(m("e2 g2")).s("triangle")'), canonicalStudioSource('note("e2 g2").s("triangle")'));
    assert.equal(canonicalStudioSource('stack( s("bd") ,  s("hh") );'), 'stack(s("bd"),s("hh"))');
    assert.equal(canonicalStudioSource('s("bd sd").gain(.5)'), 's("bd sd").gain(0.5)');
    assert.equal(canonicalStudioSource('  silence ;'), 's("~")');
});

test('canonicalStudioSource never throws on hostile or partial input', () => {
    for (const hostile of [undefined, null, 42, '', '   ', '))]{', 'note("unterminated', "m('a','b')", 'expr:expr:']) {
        assert.equal(typeof canonicalStudioSource(hostile), 'string', String(hostile));
    }
});

test('deriveApplied with the browser-stored form: true when the revision advanced, false otherwise, null when unknown', () => {
    const pair = pairs.find((candidate) => candidate.input === 'note("e2 g2").s("triangle")');
    assert.ok(pair, 'the bass reference pair must exist');
    const sent = { trackId: 'bass', baseRevision: 3, source: pair.input };

    assert.equal(deriveApplied(sent, { status: 'staged' }, { revision: 4, tracks: { bass: pair.stored } }), true, 'revision advanced + stored form matches');
    assert.equal(deriveApplied(sent, { status: 'pending' }, { revision: 4, tracks: { bass: pair.stored } }), true, 'pending counts too once the revision advanced');
    assert.equal(deriveApplied(sent, { status: 'staged' }, { revision: 3, tracks: { bass: pair.stored } }), false, 'the revision did not advance');
    assert.equal(deriveApplied(sent, { status: 'staged' }, { revision: 4, tracks: { bass: 'note("e2 a2").s("triangle")' } }), false, 'the published bass is a different proposal');
    assert.equal(deriveApplied(sent, { status: 'rejected' }, { revision: 4, tracks: { bass: pair.stored } }), false, 'terminal status never applies');
    assert.equal(deriveApplied(undefined, { status: 'staged' }, { revision: 4, tracks: { bass: pair.stored } }), null, 'unknown proposals never guess');
});

test('regression: staged bass + drums edit raising the revision still reports false', () => {
    const pair = pairs.find((candidate) => candidate.input === 'note("e2 g2").s("triangle")');
    const sent = { trackId: 'bass', baseRevision: 3, source: pair.input };
    // The musician edits the drums: the revision moves, the published bass keeps its OLD text.
    assert.equal(deriveApplied(sent, { status: 'staged' }, { revision: 4, tracks: { bass: 's("bd sd")' } }), false);
    assert.equal(deriveApplied(sent, { status: 'staged' }, { revision: 4, tracks: { bass: "note('e2 g2')" } }), false, 'a different bass stays false even after normalization');
});
