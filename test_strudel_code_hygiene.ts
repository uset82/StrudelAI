import assert from 'node:assert/strict';
import test from 'node:test';
import {
    cleanStrudelScore,
    cleanStrudelStem,
    countMiniNotationSteps,
    extractTopLevelStackItems,
    isDeadStrudelLayer,
    normalizeStrudelSurface,
} from './src/lib/studio/strudelCodeHygiene';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { checkAssistantEdit } from './src/lib/studio/editorBridge';

test('transcript regression: collapses nested stack(stack(...)), prunes 3 dead .gain(0.0) rest lines, deduplicates bass, and repairs 15->16 steps', () => {
    const bloatedTranscriptScore = `stack(
  // drums
  stack(s('vcsl_wood ~ vcsl_wood vcsl_wood ~ vcsl_wood ~ ~ vcsl_wood ~ vcsl_wood vcsl_wood ~ vcsl_wood ~ ~').slow(2).gain(0.15), s('~ vcsl_conga:1 vcsl_conga:0 ~ ~ vcsl_conga:1 vcsl_conga:0 vcsl_conga:0').gain(0.2), s('vcsl_cabasa:1 vcsl_cabasa:0').fast(4).gain(0.06)),
  // bass
  stack(
  stack(
  note(m('~ ~ g2 ~ ~ bb1 ~ ~ ~ ~ f2 ~ ~ c2 ~')).slow(2).s('aether_rock_bass').clip(2.7).rel(0.07).gain(0.28),
  note(m('~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~')).slow(2).s('aether_rock_bass').gain(0.0),
  note(m('~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~')).slow(2).s('aether_rock_bass').gain(0.0)
),
  note("c2 ~ [~ c2] c1").s("sine").release(0.16).gain(0.34),
  note(m('~ ~ g2 ~ ~ bb1 ~ ~ ~ ~ f2 ~ ~ c2 ~')).slow(2).s('aether_rock_bass').clip(2.7).rel(0.07).gain(0.22),
  note(m('~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~')).slow(2).s('aether_rock_bass').gain(0.0)
),
  // melody
  note(m('~ [g4,eb5] ~ c5 ~ [eb4,g4] ~ [d4,f4] bb4 ~ [d4,f4] ~ <bb4 d5> [f4,bb4] ~ [eb4,g4]')).slow(2).s('piano').fm(0.8).fmh(2).fmdecay(0.05).fmsustain(0).decay(0.14).sustain(0.18).rel(0.07).gain(0.19)
)`;

    const cleaned = cleanStrudelScore(bloatedTranscriptScore);
    assert.ok(!cleaned.includes('gain(0.0)'), 'must remove all .gain(0.0) silent dummy layers');
    assert.ok(!cleaned.includes('~ ~ ~ ~ ~ ~ ~ ~'), 'must remove all-rest dummy layers');

    // Extract the cleaned bass section and verify it has exactly 2 distinct layers (tumbao + sine sub), flat, 16 steps.
    const bassMatch = /\/\/ bass\n([\s\S]*?)\n {2}\/\/ melody/.exec(cleaned);
    assert.ok(bassMatch, 'must preserve // bass and // melody headers');
    const bassBody = bassMatch[1].trim().replace(/,$/, '');
    const items = extractTopLevelStackItems(bassBody);
    assert.equal(items.length, 2, `expected 2 flat bass layers, got: ${JSON.stringify(items)}`);
    assert.ok(!items.some(item => item.startsWith('stack(')), 'must flatten nested stack(...)');

    const tumbaoMini = /\bnote\(m\('([^']+)'\)\)/.exec(items[0])?.[1] ?? '';
    assert.equal(countMiniNotationSteps(tumbaoMini), 16, `15-step tumbao must repair to 16 steps, got "${tumbaoMini}"`);

    for (const item of items) {
        const valid = validateStrudelDraft(item);
        assert.ok(valid.ok, `layer must pass validateStrudelDraft: ${item}`);
    }
    assert.ok(checkAssistantEdit('', cleaned).ok, 'cleaned multi-stem score must pass editor validation');
});

test('preserves inner stack(...) when it carries an outer chained filter or effect', () => {
    const filteredGroup = `stack(stack(s("bd*4"), s("~ cp ~ cp")).lpf(900), s("hh*8").gain(0.2))`;
    const cleaned = cleanStrudelStem(filteredGroup);
    assert.ok(cleaned.includes('stack(s("bd*4"), s("~ cp ~ cp")).lpf(900)'));
    assert.equal(validateStrudelDraft(cleaned).ok, true);
});

test('normalizes LilyPond accidentals and unsupported method aliases into valid Studio Strudel', () => {
    const raw = '```js\nsetcpm(120);\nnote("c4 ees4 g4 bes4 fis4 aes3").s("piano").reverb(0.35).lowpass(2200).volume(0.5);\n```';
    const normalized = normalizeStrudelSurface(raw);
    assert.equal(normalized, 'note("c4 eb4 g4 bb4 f#4 ab3").s("piano").room(0.35).lpf(2200).gain(0.5)');
    const checked = validateStrudelDraft(cleanStrudelStem(raw));
    assert.equal(checked.ok, true);
});

test('leaves intentional 3/4, 6-step, and odd-factor polymeters untouched while repairing 7->8 and 15->16', () => {
    assert.equal(cleanStrudelStem('s("bd ~ bd bd ~ bd")'), 's("bd ~ bd bd ~ bd")');
    assert.equal(cleanStrudelStem('note("g2 ~ ~").slow(6).s("double_bass")'), 'note("g2 ~ ~").slow(6).s("double_bass")');
    assert.equal(cleanStrudelStem('s("bd ~ sd ~ bd ~ sd")'), 's("bd ~ sd ~ bd ~ sd ~")');
    assert.equal(isDeadStrudelLayer('note(m("~ ~ [~ ~] <~ ~>")).s("sine")'), true);
    assert.equal(isDeadStrudelLayer('s("bd ~ ~ ~").gain(0)'), true);
    assert.equal(isDeadStrudelLayer('s("bd ~ ~ ~").gain(0.4)'), false);
});
