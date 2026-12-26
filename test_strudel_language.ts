import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as core from '@strudel/core';
import * as mini from '@strudel/mini';
import { sanitizeCodeForEval } from './src/lib/strudel/engine';
import { rampSignals } from './src/lib/strudel/signals';
import { looksLikeSafeStrudelTrack } from './src/lib/music/strudelValidation';
import { checkCodeScore } from './src/lib/studio/codeMixerRouting';
import { checkAssistantEdit, validateEditorCode } from './src/lib/studio/editorBridge';
import { brokenSlotLimit } from './src/lib/studio/liveSetlist';
import { validatePerformerCode, validateSlotFillSource } from './src/lib/studio/liveSlotValidator';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { strudelDraftPattern } from './src/lib/studio/strudelDraftRuntime';
import {
    ARITHMETIC, GROUPS, HARMONY_FUNCTIONS, PATTERN_FUNCTIONS, SIGNALS, SOUND_CONTROLS, SOURCES, STRUDEL_GUIDE, TIMED_GROUPS, VALUE_FUNCTIONS,
    type ArgSpec, type NumberRange,
} from './src/lib/studio/strudelVocabulary';

type Hap = { hasOnset(): boolean; whole?: { begin: unknown; end: unknown }; part: { begin: unknown; end: unknown }; value: Record<string, unknown> };
type Playing = { queryArc(begin: number, end: number): Hap[] };

const refusal = (code: string) => {
    const checked = validateStrudelDraft(code);
    assert.ok(!checked.ok, `This should be refused: ${code}`);
    return checked.diagnostics[0];
};
const reachOf = (code: string) => {
    const checked = validateStrudelDraft(code);
    assert.ok(checked.ok, `${code}: ${!checked.ok && checked.diagnostics[0].message}`);
    return checked.reach;
};

test('every stem of a performed two-minute set passes', () => {
    // Redline, played on strudelai.party on 25 December 2026. The studio's assistants could not have written one of these stems before.
    const stems: { score: string; stem: string; code: string }[] = JSON.parse(readFileSync('docs/fixtures/strudel-language/redline-stems.json', 'utf8'));
    assert.equal(stems.length, 51);
    for (const { score, stem, code } of stems) {
        const checked = validateStrudelDraft(code);
        assert.ok(checked.ok, `${score} ${stem}: ${!checked.ok && checked.diagnostics[0].message}`);
        assert.ok(looksLikeSafeStrudelTrack(code) && validatePerformerCode(code).ok && validateEditorCode(code).ok, `${score} ${stem}`);
        assert.ok(strudelDraftPattern<Playing>(code).queryArc(0, 1));
    }
});

/** Code that tries to leave the music: into JavaScript, the page, the network or the rest of the studio. */
const HOSTILE = [
    's("bd").constructor("alert(1)")()', 's("bd")["constructor"]', 's("bd")["gain"](1)', '"bd"["constructor"]["constructor"]("return 1")()',
    's("bd").__proto__.gain(1)', 's("bd").every(2, x => x.constructor("return 1")())', 's("bd").every(2, x => x["gain"](1))',
    's("bd").every(2, x => x(x))', 's("bd").every(2, x => (y => y)(x))', 's("bd").every(2, x => { while (true) {} })', 's("bd").every(2, x => ({}))',
    's("bd").every(2, function (x) { return x })', 's("bd").every(2, (x = fetch("https://example.com")) => x)', 's("bd").every(2, ({ x }) => x)',
    's("bd").every(2, eval => eval("1"))', 's("bd").every(2, x => x.gain(window))', '(() => s("bd"))()',
    's("bd").withValue(x => fetch("https://example.com"))', 's("bd").fmap(x => x)', 's("bd").onTrigger(() => 1)', 's("bd").gain(ref(() => 9))',
    'fetch("https://example.com")', 'window.s("bd")', 'globalThis.s("bd")', 'document.cookie', 'import("https://example.com/x.js")', 'eval("1")',
    'Function("return 1")()', 'setTimeout("1", 0)', 'localStorage.getItem("x")', 'this.s("bd")', 's(window.name)', 's("bd").gain(location.href)',
    'new s("bd")', 'new Function("return 1")()', 's(`bd ${fetch("https://example.com")}`)', 's`bd`', 's("bd") || fetch("x")', 's("bd"); fetch("x")',
    's("bd")\nfetch("x")', 's(x = "bd")', 's("bd").gain(await 1)', 's("bd").every(2, async x => x)',
    'samples("https://example.com/x.json")', 's("bd").midi("port")', 's("bd").osc()', 's("bd").serial()', 's("bd").csound("x")', 's("bd").hydra()',
    'hush()', 'setcps(10)', 's("bd").cps(100)', 's("bd").log()', 's("bd").orbit(2)', 'initHydra()',
    's("bd").toString()', 's("bd").hasOwnProperty("x")', 's("bd").valueOf()', 'constructor("x")', '__proto__',
    's("bd") // ok\n.constructor("x")', 's("bd")/* ok */.constructor("x")',
];
/** Harmless in the editor, where people write what they like, but nothing that an assistant's stem may hold. */
const REFUSED = [
    's("bd").every(2, x => y => x)', 's("bd").every(2, (x, y) => x)', 's("bd").every(2, (...x) => x)', '(x => x)(s("bd"))',
    's("bd").every(2, gain => gain.rev())', 's("bd").every(2, s => s)', 's("bd").gain(true ? 1 : 2)', 's("bd").gain(typeof 1)',
    's("bd").gain(...[1])', 's("bd").gain([1])', 's("bd").gain(1e9)', 's("bd").gain(0x10)', 's("bd").gain(1n)', 's("bd").gain(/x/)', 's("bd")?.gain(1)',
    's?.("bd")', 's("b\\x64")', 's("bd\\u0064")', "s('bd\"')", 's("bd") <!-- x', '#!/bin/sh', 's("bd").g\u0430in(1)', '\u0455("bd")',
    's("https://example.com/x.wav")', 's("constructor")', 's("__proto__")', 's("toString")', 'note("constructor")', 's("bd").vowel("constructor")',
    'n("0").scale("C:constructor")', 'n("0").scale("__proto__:minor")', 'chord("C__proto__").voicing()', 's("bd").ftype("constructor")',
    's("bd").toString', 's.gain(1)', 'sine', '"bd"', '60', 'stack', 's()', 's("bd").gain()', 's("bd").rev(1)', 'chord("C")', 'note(sine.range(40, 60))',
];

test('hostile code is refused everywhere', () => {
    for (const code of [...HOSTILE, ...REFUSED]) {
        assert.ok(refusal(code).message.length > 10, code);
        assert.equal(looksLikeSafeStrudelTrack(code), false, code);
        assert.equal(validatePerformerCode(code).ok, false, code);
        assert.equal(validateSlotFillSource(code).ok, false, code);
        assert.throws(() => strudelDraftPattern(code), code);
        refusal(`stack(s("hh*8"), ${code})`);
    }
    refusal('s("bd"), s("sd")');
    for (const code of HOSTILE) {
        refusal(`s("hh*8").off(1/8, x => x.gain(${code}))`);
        assert.equal(validateEditorCode(code).ok, false, code);
        assert.equal(checkAssistantEdit('s("bd*4")', code).ok, false, code);
    }
});

/** Random Strudel out of the studio's own vocabulary. The same seed gives the same programs. */
function randomStrudel(seed: number) {
    const random = () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(all: readonly T[]): T => all[Math.floor(random() * all.length)];
    const several = (most: number, one: () => string, least = 0) => Array.from({ length: least + Math.floor(random() * (most - least + 1)) }, one);

    /** Mostly small numbers, so that the music stays short enough to compare. */
    const amount = ([low, high]: NumberRange, whole?: boolean) => {
        const from = Math.max(low, -4), to = Math.min(high, Math.max(low + 1, 6)), value = from + random() * (to - from);
        return whole || random() < .5 ? Math.min(Math.floor(high), Math.max(Math.ceil(low), Math.round(value))) : Number(value.toFixed(2));
    };
    const numbers = (range: NumberRange, whole?: boolean, moving?: boolean): string => {
        const one = () => amount(range, whole);
        const [low, high] = [one(), one()].sort((a, b) => a - b);
        return pick([
            `${one()}`, `${one()}`, `${one()}`, `"<${one()} ${one()}>"`, `"${one()} [${one()} ${one()}]"`, `"${one()}*2 ${one()}"`, `"<${one()} [${one()} ${one()}]>/2"`,
            `cat(${one()}, "${one()} ${one()}")`, `"${one()},${one()}"`,
            ...moving && !whole ? [`${pick([...SIGNALS.keys()].filter(name => !name.endsWith('2')))}.range(${low}, ${high}).slow(${pick([2, 4])})`, `sine2.range2(${low}, ${high})`] : [],
        ]);
    };
    const argument = (spec: ArgSpec, name: string, depth: number): string => {
        switch (spec.kind) {
            case 'change': return change(depth);
            case 'steps': return pick(['"x ~ x x"', '"1 0 1 1"', '"x*4"', '"<x ~> x"', '"x(3,8)"', 'rand.round().segment(4)']);
            case 'scale': return pick(['"C:minor"', '"<D:dorian F#3:major:pentatonic>"', '"A2:blues"']);
            case 'chord': return '"C"';
            case 'notes': return pick(['"c4"', '"<g3 c5>"', '60']);
            case 'words': return `"${pick(spec.words)}"`;
            case 'constant': return `${Number(random().toFixed(2))}`;
            case 'number': return /^(?:fast|slow|hurry|segment|seg|fastGap|loopAt|inside|outside)$/.test(name)
                ? pick(['2', '3', '4', '0.5', '1.5', '4/3', '"<1 2>"', '"2 4"', '"<2 [1 4]>"']) : numbers(spec.range, spec.whole, spec.moving);
        }
    };
    const call = (depth: number): string => {
        const kind = random();
        if (kind < .45) {
            const [name, { range, whole, words }] = pick([...SOUND_CONTROLS]);
            return `.${name}(${range && (!words || random() < .7) ? numbers(range, whole, true) : `"${pick(words!)}"`})`;
        }
        if (kind < .52) {
            const what = pick(['note', 'note', 'n', 'gain', 'speed', 'pan', 'velocity', 'postgain']);
            const by = /^(?:gain|velocity|postgain)$/.test(what) ? 'mul' : pick(['add', 'sub']);
            return `.${by}(${what}(${what === 'note' || what === 'n' ? numbers([-7, 12], true) : numbers([0, 1], false, true)}))`;
        }
        const [name, spec] = pick(kind < .6 ? [...HARMONY_FUNCTIONS] : [...PATTERN_FUNCTIONS]);
        const args = spec.args.map(each => argument(each, name, depth));
        if (spec.many && random() < .4) args.push(argument(spec.args[0], name, depth));
        if (spec.window) args.splice(0, 2, ...[random() * .5, .5 + random() * .5].map(edge => `${Number(edge.toFixed(2))}`));
        if (name.startsWith('euclid')) args.splice(0, 2, pick(['3', '5', '-3', '"<3 5>"', '"[3 5]"']), pick(['8', '16', '7']));
        return `.${name}(${args.join(', ')})`;
    };
    const change = (depth: number): string => {
        if (depth <= 0 || random() < .25) return pick(['rev', 'fast(2)', 'x => x.fast(2)', 'x => x.rev()', 'x => x', 'ply(2)', 'x => x.gain(.5)', 'add(note(12))']);
        const input = pick(['x', 'y', 'beat']);
        return `${input} => ${input}${several(2, () => call(depth - 1)).join('')}`;
    };
    const start = (depth: number): string => {
        const name = pick<string>([...GROUPS, ...TIMED_GROUPS]);
        if (depth > 0 && random() < .3) {
            const timed = (TIMED_GROUPS as readonly string[]).includes(name);
            return `${name}(${several(3, () => timed ? `[${pick(name === 'arrange' ? [1, 2, 3] : [1, 2, 3, 1.5])}, ${pattern(depth - 1)}]` : pattern(depth - 1), 1).join(', ')})`;
        }
        return pick([
            's("bd*4")', 's("bd ~ [sd sd] hh")', 's("hh*8, bd(3,8)")', 's("<bd [sd cp]>")', 's("bd? sd?0.3")', 's("{bd sd hh}%4")', 'silence', 'n(run(4)).s("hh")',
            'note("c2 eb2 g2")', 'note("0 7 12").add(note("<f1 db2>"))', 'note("c4,e4,g4").s("sawtooth")', 'freq("220 330")', 'note(irand(12).segment(8).add(48))',
            'n("0 2 4 6").scale("C:minor")', 'n("<0 [3 5]>*2").scale("<A:minor F:major>").s("piano")', 'm("0 2 4").add("<0 7>").scale("D:dorian").note()',
            'chord("<C^7 Am7>").voicing()', 'chord("<Dm7 G7>").rootNotes(2)',
        ]);
    };
    const pattern = (depth: number): string => start(depth) + several(4, () => call(depth)).join('');
    return () => pattern(2);
}

const round = (value: unknown) => Math.round(Number(value) * 1e6) / 1e6;
const described = (haps: readonly Hap[]) => haps.map(({ whole, part, value }) => JSON.stringify([whole && [round(whole.begin), round(whole.end)], round(part.begin), round(part.end), value],
    (_, inner) => typeof inner === 'number' ? round(inner) : inner)).sort();

test('whatever is accepted plays like the code itself, and stays within what the check promises', () => {
    mini.miniAllStrings();
    const scope = Object.entries({ ...core, ...mini, ...rampSignals } as Record<string, unknown>).filter(([name]) => name !== 'default');
    const run = (code: string): Playing => new Function(...scope.map(([name]) => name), `return (${code});`)(...scope.map(([, value]) => value));
    const print = console.log;
    let complaints: string[] = [];
    console.log = (...words) => { complaints.push(words.join(' ')); };
    try {
        const next = randomStrudel(Number(process.env.STRUDEL_SEED ?? 1));
        let accepted = 0, notes = 0;
        const total = Number(process.env.STRUDEL_PROGRAMS ?? 250);
        for (let i = 0; i < total; i++) {
            const code = next(), checked = validateStrudelDraft(code);
            if (!checked.ok) continue;
            accepted++;
            complaints = [];
            const { reach } = checked, pattern = strudelDraftPattern<Playing>(code);
            const bars = [0, 1, 2, 3].map(bar => pattern.queryArc(bar, bar + 1));
            for (const haps of bars) {
                const starting = haps.filter(hap => hap.hasOnset());
                notes += starting.length;
                assert.ok(starting.length <= 2 * reach.notesPerBar, `${starting.length} notes, promised ${reach.notesPerBar}: ${code}`);
                for (const { value } of starting) {
                    const loudness = Number(value.gain ?? .8) * Number(value.velocity ?? 1) * Number(value.postgain ?? 1);
                    assert.ok(loudness <= reach.loudness + 1e-6, `Loudness ${loudness}, promised ${reach.loudness}: ${code}`);
                }
            }
            const evaluated = run(sanitizeCodeForEval(code, () => {}, { drumSamplesLoaded: true }));
            assert.deepEqual([0, 1].map(bar => described(evaluated.queryArc(bar, bar + 1))), bars.slice(0, 2).map(described), code);
            assert.deepEqual(complaints, [], `Strudel complains about ${code}: ${complaints[0]}`);
            const again = validateStrudelDraft(checked.code);
            assert.ok(again.ok, checked.code);
            assert.deepEqual([again.code, again.reach], [checked.code, reach], code);
        }
        assert.ok(accepted > total / 2 && notes > total, `${accepted} accepted, ${notes} notes`);
    } finally {
        console.log = print;
    }
});

test('the promises are close for ordinary music', () => {
    for (const [code, notesPerBar, bars, loudness] of [
        ['s("bd*4")', 4, 1, .8],
        ['s("bd*4").gain("<.5 .9>")', 4, 1, .9],
        ['s("bd(3,8), hh*8, ~ cp")', 12, 1, .8],
        ['s("hh*8").fast("<1 1 2>")', 16, 3, .8],
        ['s("hh*8").every(4, x => x.fast(2))', 16, 4, .8],
        ['s("hh*8").sometimes(x => x.gain(1.2))', 8, 1, 1.2],
        ['s("bd*4").linger(1/4)', 4, 1, .8],
        ['s("hh*16").ribbon(3, 2)', 16, 2, .8],
        ['n("0 2 4 6").scale("C:minor").off(1/8, x => x.add(note(12)).velocity(.5))', 8, 1, .8],
        ['arrange([4, s("bd*4")], [8, s("bd*4, hh*8")])', 12, 12, .8],
        ['chord("<C Am F G>").voicing().struct("x ~ x x")', 15, 4, .8],
        ['s("bd").echo(4, 1/8, .5)', 4, 1, 1],
        ['s("cp").gain(1.2).velocity(1.5).postgain(1.5)', 1, 1, 2.7],
    ] as const) {
        const reach = reachOf(code);
        assert.deepEqual([reach.notesPerBar, reach.bars, round(reach.loudness)], [notesPerBar, bars, loudness], code);
    }
});

test('music that floods the audio engine, or keeps it busy for too long, is refused', () => {
    for (const code of ['s("bd*64").fast(4)', 's("hh*16").ply(16)', 's("hh*16").echo(16, .1, .5)', 's("hh*32").superimpose(fast(2), fast(4))', 's("hh*64").segment(8).chop(64)']) {
        assert.match(refusal(code).message, /plays up to \d+ notes in one bar\. A track can have 128\./, code);
    }
    // Few notes, but Strudel would work on one bar for seconds.
    for (const code of [
        `s("bd")${'.ribbon(0, 1/16)'.repeat(4)}`, `s("hh*8")${'.sometimes(x => x.gain(.5))'.repeat(12)}`, `s("hh")${'.superimpose(x => x.mask("0"))'.repeat(12)}`,
        `s("hh")${'.echo(8, .125, .5).mask("1 0 0 0 0 0 0 0")'.repeat(3)}`,
    ]) assert.match(refusal(code).message, /too long to work out/, code);
    assert.match(refusal('s("bd").gain(2).velocity(2)').message, /multiply to 4 here\. Keep them at 3 or less together\./);
});

test('music that would go silent without a word is refused with a way out', () => {
    for (const [code, advice] of [
        ['n("0 2").scale("A:minor").add(note(1)).scaleTranspose(1)', /right before it/],
        ['s("bd").transpose(2)', /transpose needs notes/],
        ['s("bd").scale("C:minor")', /A scale needs notes/],
        ['s("bd").pressBy(1)', /from 0 to 0\.95/],
        ['s("bd*4").struct(sine)', /\.segment\(8\)/],
        ['note(sine.range(40, 60))', /\.segment\(8\)/],
        ['chord("<C Am>")', /\.voicing\(\)/],
        ['chord("<Dm7 G7>").rootNotes(2).note()', /leave it out/],
        ['n("40 50")', /\.scale\("C:minor"\)/],
        ['s("bd").bank("RolandTR909")', /s\("RolandTR909_bd"\)/],
        ['s("bd").reverb(.5)', /room\(0\.4\)/],
        ['s("bd").s2("sd")', /isn’t available/],
        ['s("bd").euclid(9, 8)', /at least as many steps as hits/],
        ['s("bd").compress(.5, .5)', /has to come after its beginning/],
    ] as const) assert.match(refusal(code).message, advice, code);
});

test('a score is checked stem by stem, at the lines of the score', () => {
    const busy = 's("hh*16, bd*8").ply(4)';
    const score = (melody: string) => `stack(\n  // DRUMS\n  ${busy},\n  // BASS\n  note("c2*8").ply(8),\n  // MELODY\n  ${melody},\n  // VOICE\n  ${busy},\n  // FX\n  s("pink*8").ply(8)\n)`;
    // Five busy stems are fine together. As one stem they would play 320 notes in a bar.
    assert.deepEqual(checkCodeScore(score('n("0 2 4").scale("C:minor")')), []);
    assert.deepEqual(checkCodeScore(score('n("0 2 4")\n    .wobble(2)')), [{
        trackId: 'melody', diagnostics: [{ line: 8, column: 6, message: '“wobble” isn’t available in Studio drafts.' }],
    }]);
    const [{ diagnostics: [{ line, column }] }] = checkCodeScore(score('s("bd nothing")'));
    assert.deepEqual([line, column], [7, 9]);
    assert.deepEqual(checkCodeScore('s("bd").wobble(2)').map(({ trackId }) => trackId), [undefined]);
    assert.equal(validatePerformerCode(score(busy)).ok, true);
});

test('the limits of a co-pilot slot hold for patterns too', () => {
    const limits = { maxGain: 1, sounds: ['bd', 'hh'], maxEventsPerBar: 8 };
    const broken = (code: string) => brokenSlotLimit(reachOf(code), limits);
    assert.equal(broken('s("bd*4, hh*4").gain("<.5 .9>")'), null);
    assert.match(broken('s("bd").gain("<.5 2>")') ?? '', /^Gain 2 exceeds the slot maximum of 1\./);
    assert.match(broken('s("bd").gain(sine.range(0, 1.5))') ?? '', /^Gain 1\.5 /);
    assert.match(broken('s("bd").gain(.8).velocity(1.5)') ?? '', /^Gain 1\.2 /);
    assert.match(broken('s("<bd bd bd sd>")') ?? '', /“sd” is not in the slot's allowed sounds \(bd, hh\)/);
    assert.match(broken('s("hh*8").every(4, x => x.fast(2))') ?? '', /up to 16 notes in one bar\. The slot allows 8\./);
    assert.deepEqual(validateSlotFillSource('s("bd").gain("<.5 2>")', limits).ok, false);
    assert.deepEqual(validateSlotFillSource('s("bd*4").gain(.9)', limits), { ok: true });
});

test('ramps keep to their range before time zero, where .late() and .ribbon() play from', () => {
    for (const code of ['s("hh*8").gain(isaw.range(0, 1)).late(3)', 's("hh*8").gain(tri.slow(2)).ribbon(-3, 2)', 's("hh*8").gain(square.range(0, 1)).late(.7)']) {
        const gains = strudelDraftPattern<Playing>(code).queryArc(0, 2).map(({ value }) => Number(value.gain));
        assert.ok(gains.length >= 16 && gains.every(gain => gain >= 0 && gain <= 1), `${code}: ${gains}`);
    }
});

test('a text at the head of a call is a pattern, as on strudel.cc', () => {
    const clean = (code: string) => sanitizeCodeForEval(code, () => {}, { drumSamplesLoaded: true });
    assert.equal(clean('"0 2".add(7).note()'), 'm("0 2").add(7).note()');
    assert.equal(clean(`'0 2' .sub("1 2".fast(2))`), `m('0 2') .sub(m("1 2").fast(2))`);
    // JavaScript's own methods for texts, and a text that only looks like the head of a call.
    assert.equal(clean('s("a b".split(" ").join("~"))'), 's("a b".split(" ").join("~"))');
    assert.equal(clean('s("bd").gain(.5)'), 's("bd").gain(.5)');
    assert.equal(clean('s(`bd sd`)'), 's(`bd sd`)');
});

test('the guide for assistants names every function', () => {
    const names = [...SOURCES, ...GROUPS.slice(0, 4), 'arrange', 'timeCat', ...SOUND_CONTROLS.keys(), ...PATTERN_FUNCTIONS.keys(), ...HARMONY_FUNCTIONS.keys(),
        ...ARITHMETIC.slice(0, 3), ...VALUE_FUNCTIONS.filter(name => name === 'range' || name === 'floor')];
    const words = new Set(STRUDEL_GUIDE.match(/\w+/g));
    assert.deepEqual(names.filter(name => !words.has(name)), []);
    assert.ok(STRUDEL_GUIDE.length < 6000, `${STRUDEL_GUIDE.length} characters`);
});
