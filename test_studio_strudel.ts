import assert from "node:assert/strict";
import * as core from "@strudel/core";
import { m } from "@strudel/mini";
import { STUDIO_SOUND_DEMOS } from "./src/lib/audio/studioSoundCatalog";
import { GENRE_TEMPLATES } from "./src/lib/music/genreTemplates";
import { applyStudioSineRange } from "./src/lib/studio/strudelDraftSignal";
import {
    interpretStrudelDraft,
    STUDIO_DRAFT_LIMITS,
    validateStrudelDraft,
    type StudioDraftRuntime,
} from "./src/lib/studio/strudelDraft";
import { sanitizeCodeForEval } from "./src/lib/strudel/engine";
import { soundsBetween, type SoundScore } from "./src/lib/strudel/scoreSounds";

type MusicPattern = ReturnType<typeof core.s>;
const inputPattern = (value: string | number) => typeof value === "string" ? m(value) : value;
const runtime: StudioDraftRuntime<MusicPattern> = {
    sound: (value) => core.s(m(value)),
    note: (value) => core.note(inputPattern(value)),
    index: (value) => core.n(inputPattern(value)),
    stack: (patterns) => core.stack(...patterns),
    slowcat: (patterns) => core.slowcat(...patterns),
    sineRange: applyStudioSineRange,
    method: (pattern, method, value) => pattern[method](
        method === "s" || method === "n" ? inputPattern(value) : value,
    ),
};

function accept(src: string) {
    const result = validateStrudelDraft(src);
    assert.ok(result.ok, `${src}: ${!result.ok && result.diagnostics[0].message}`);
    const again = validateStrudelDraft(result.code);
    assert.deepEqual(again, result, "The display code must round-trip to the same approved pattern.");
    return result;
}

function reject(src: string) {
    const result = validateStrudelDraft(src);
    assert.ok(!result.ok, src);
    assert.equal(result.diagnostics.length, 1);
    return result.diagnostics[0];
}

const bass = `// user note
expr:note(m('e1 ~ a1 b1')).s('aether_rock_bass').n('1 0').att(.003).rel(.09).lpf(1200).gain(.52);`;
const approved = accept(bass);
assert.equal(approved.code, 'note(m("e1 ~ a1 b1")).s("aether_rock_bass").n("1 0").att(0.003).rel(0.09).lpf(1200).gain(0.52)');
const events = interpretStrudelDraft(bass, runtime).queryArc(0, 1);
assert.equal(events.length, 3);
assert.equal(events[0].value.note, "e1");
assert.equal(events[0].value.s, "aether_rock_bass");
assert.equal(events[0].value.n, 1);
assert.equal(events[0].value.gain, 0.52);
assert.equal(events[2].value.note, "b1");

const fourBars = `slowcat(note("e1 e1 b1 ~").s("triangle"),
    note("e1 ~ g1 ~").s("triangle"),
    note("a1 a1 ~ ~").s("triangle"),
    note("b1 ~ d2 e2").s("triangle")).gain(0.5)`;
accept(fourBars);
assert.equal(interpretStrudelDraft(fourBars, runtime).queryArc(3, 4)[0].value.note, "b1");
assert.deepEqual(interpretStrudelDraft("silence", runtime).queryArc(0, 1), []);

const generatedFx = "s('pink').lpf(sine.range(600, 7500).slow(4)).gain(sine.range(0.03, 0.16).slow(4)).room(0.32)";
const stagedFx = interpretStrudelDraft(accept(generatedFx).code, runtime).queryArc(0, 4);
const expectedFx = core.s(m("pink")).lpf(core.sine.range(600, 7500).slow(4))
    .gain(core.sine.range(0.03, 0.16).slow(4)).room(0.32).queryArc(0, 4);
assert.deepEqual(stagedFx, expectedFx);
assert.ok(new Set(stagedFx.map(({value}: {value: {gain: number}}) => value.gain)).size > 1);

for (const source of [
    ...Object.values(STUDIO_SOUND_DEMOS),
    ...Object.values(GENRE_TEMPLATES.salsa.tracks).filter((code): code is string => Boolean(code)),
    'sound("[bd sd, hh*4]").gain(0.75)',
    's("bd!2 sd").pan(-0.5)',
    'note("<e1 [a1 b1]> g1/2 ~").s("sawtooth").decay(0.16)',
    'note(m("g1*4")).s("sine").penv(30).pdec(0.045).patt(0.001).att(0.001).decay(0.18).sustain(0).rel(0.04).gain(0.72)',
    'note("36 c#2 db2 f#1 127").s("square").vowel("a")',
    'stack(s("bd*2"), s("~ sd")).fast(2)',
    's("RolandTR909_hh*16").gain(0.2)',
    'n(1).s("bd")',
]) {
    accept(source);
    assert.ok(interpretStrudelDraft(source, runtime).queryArc(0, 1).length > 0);
}

for (const source of [
    "", "note", "()", 's("")', 's("aether_rock_kick:4")', 's("aether_rock_unknown")',
    's("not_an_instrument")', 's("https://example.com/test.wav")', 's("bd:1:2")',
    's("bd*0")', 's("bd*99")', 's("bd/0")', 's("bd*2*3")', 's("[[[bd*8]*8]*8]")',
    's("[bd,]")', 's("bd,sd")', 's("[bd <sd]")', 's("[bd")', 's("bd []")',
    'note("g2 c11")', 'note(128)', 'n(33).s("sd")', 's("bd").n("0 32")',
    's("bd").bank("RolandTR909")', 's("bd").orbit(16)', 's("bd").gain(2)',
    's("bd").fast(8).fast(8).fast(8)', 's("bd").delayfeedback(1)',
    's("bd").slow(-1)', 's("bd").slow(0.12500001)', 's("bd").gain(.8).vowel("x")',
    'note("c4").fm(32)', 'note("c4").fmh(0)', 'note("c4").fmdecay(5)', 'note("c4").fmsustain(2)',
    's("pink").gain(sine.range(0, 3).slow(4))', 's("pink").lpf(sine.range(10, 7000).slow(4))',
    's("pink").gain(sine.range(0, 1).slow(0))', 's("pink").fast(sine.range(1, 4).slow(4))',
    's("pink").gain(sine.range(0, 1).slow(4).fast(3))', 's("pink").gain(sine.range(0, other()).slow(4))',
    's("pink")' + '.gain(sine.range(0, 1).slow(4))'.repeat(16),
    's("bd"); s("sd")', 's("bd").gain(other())', 's(`bd`)',
    's("bd").room(1) /*', 'note("a1").s("triangle").lpf(sine.range(300, 500))',
    "s(" + '"bd"'.repeat(STUDIO_DRAFT_LIMITS.sourceLength),
    'stack('.repeat(8) + 's("bd")' + ')'.repeat(8),
]) reject(source);

assert.deepEqual(reject('s("bd")\n  .bank("RolandTR909")'), {
    line: 2, column: 4, message: "This method isn’t available in Studio drafts.",
});
assert.deepEqual(reject('s("bd invalid")').column, 7);
let constructed = false;
assert.throws(() => interpretStrudelDraft('s("bd"); s("sd")', {
    ...runtime, sound: () => { constructed = true; },
}));
assert.equal(constructed, false, "Invalid input must never reach the trusted pattern runtime.");

// F-002: real drum samples survive evaluation when loaded; synth fallback applies only on failure.
const real909 = sanitizeCodeForEval('stack(s("RolandTR909_bd*4"), s("~ cp"), s("hh*8"))', () => {}, { drumSamplesLoaded: true });
assert.ok(real909.includes('RolandTR909_bd*4'), `Expected RolandTR909_bd to survive eval: ${real909}`);
assert.ok(!real909.includes('square*4'), `Real drums must not be rewritten to synth square: ${real909}`);
const realBd = sanitizeCodeForEval('s("bd*4").gain(0.8)', () => {}, { drumSamplesLoaded: true });
assert.ok(realBd.includes('s("bd*4")'), `Expected s("bd*4") to survive eval: ${realBd}`);
const synthFallback = sanitizeCodeForEval('s("RolandTR909_bd*4")', () => {}, { drumSamplesLoaded: false });
assert.ok(!synthFallback.includes('RolandTR909_bd'), `Expected synth fallback when samples are unloaded: ${synthFallback}`);

// The sounds a take loads before bar 1: each variant, pitch and bank once, in the bars it plays.
async function checkScoreSounds() {
    const score = core.stack(
        core.s(m("RolandTR909_bd*4")),
        core.s(m("<hh:1 cp>")),
        core.note(m("<c3 c5>*2")).s("marimba"),
        core.s(m("~ - rim")).bank("RolandTR808"),
        core.note(m("a1")).s("sawtooth"),
    ) as unknown as SoundScore;
    const names = async (from: number, to: number) => (await soundsBetween(score, from, to))
        .map(({ s, n, note }) => [s, n, note].filter(part => part !== undefined).join(" ")).sort();
    assert.deepEqual(await names(0, 2), [
        "RolandTR808_rim", "RolandTR909_bd", "cp", "hh 1", "marimba c3", "marimba c5", "sawtooth a1",
    ]);
    assert.ok(!(await names(0, 1)).includes("cp"), "Bar 1 does not wait for a sound of bar 2.");
    assert.deepEqual(await names(3, 3), []);
}
void checkScoreSounds();

console.log("Studio Strudel drafts: parser, bounded mini-notation, diagnostics, drum sample preservation, and real Strudel pattern queries passed.");
