import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    resolveOledGardenKey,
    rootSemitoneOfKey,
    transposeOledScoreToKey,
    tryTransposeOledScoreToKey,
} from './src/lib/audio/oledScoreEdits';
import { dottedEighthDelaySec } from './src/lib/audio/workstationMasterBus';

const ALL_12_PETALS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const EXPECTED_PC: Record<(typeof ALL_12_PETALS)[number], number> = {
    C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11,
};

test('all 12 Garden key petals map to their own pitch class and preserve the score scale type', () => {
    const subviewsSrc = readFileSync(new URL('./src/components/oled/OledSubViews.tsx', import.meta.url), 'utf8');
    const block = /GARDEN_KEY_MAP[^{]*\{([\s\S]*?)\n\};/.exec(subviewsSrc)?.[1] ?? '';
    const entries = [...block.matchAll(/'?([A-G][#b]?)'?:\s*'([^']+)'/g)];
    assert.equal(entries.length, 12, 'GARDEN_KEY_MAP must define all 12 chromatic petals');

    for (const [petal, pc] of Object.entries(EXPECTED_PC) as Array<[(typeof ALL_12_PETALS)[number], number]>) {
        const mapped = entries.find(([ , key ]) => key === petal)?.[2];
        assert.ok(mapped, `Missing petal ${petal} in GARDEN_KEY_MAP`);
        assert.equal(rootSemitoneOfKey(mapped), pc, `GARDEN_KEY_MAP[${petal}]="${mapped}" has wrong pitch class`);

        // Preserves scale mode from current key (minor, dorian, phrygian, major)
        assert.equal(resolveOledGardenKey(petal, 'C minor'), `${petal} minor`);
        assert.equal(resolveOledGardenKey(petal, 'D dorian'), `${petal} dorian`);
        assert.equal(resolveOledGardenKey(petal, 'E phrygian'), `${petal} phrygian`);
        assert.equal(resolveOledGardenKey(petal, 'G major'), `${petal} major`);
    }
});

test('all 12 petals transpose note(...), .scale(...), and chord(...) together while leaving drums untouched', () => {
    const mixedScore = [
        '// drums',
        '$: s("bd*4, hh*8")',
        '// bass',
        '$: note("c2 eb2 g2").s("sawtooth")',
        '// melody',
        '$: n("0 2 4").scale("C4:minor").s("triangle")',
        '// voice',
        '$: chord("<Cm7 Fm7 G7 Cm7>").voicing().s("rhodes")',
    ].join('\n');

    for (const petal of ALL_12_PETALS) {
        const targetKey = resolveOledGardenKey(petal, 'C minor', mixedScore);
        const res = tryTransposeOledScoreToKey(mixedScore, 'C minor', targetKey);
        assert.equal(res.ok, true, `Expected ${petal} (${targetKey}) transposition to succeed`);
        const out = res.code;

        // Drums line stays byte-for-byte intact
        assert.ok(out.includes('$: s("bd*4, hh*8")'), `Drums changed on ${petal}`);

        // Bass first note pitch class equals petal pitch class, intervals +3 and +7 preserved
        const bassMatch = /note\("([a-g][#b]?)(-?\d)\s+([a-g][#b]?)(-?\d)\s+([a-g][#b]?)(-?\d)"\)/.exec(out);
        assert.ok(bassMatch, `Bass note() missing for ${petal}: ${out}`);
        const midiOf = (p: string, o: string) => (Number(o) + 1) * 12 + rootSemitoneOfKey(p);
        const m1 = midiOf(bassMatch[1], bassMatch[2]);
        const m2 = midiOf(bassMatch[3], bassMatch[4]);
        const m3 = midiOf(bassMatch[5], bassMatch[6]);
        assert.equal(((m1 % 12) + 12) % 12, EXPECTED_PC[petal], `Bass root pitch class mismatch for ${petal}`);
        assert.equal(m2 - m1, 3, `Minor third interval lost for ${petal}`);
        assert.equal(m3 - m1, 7, `Perfect fifth interval lost for ${petal}`);

        // Melody .scale(...) root moved to exact petal root and kept :minor
        const scaleMatch = /\.scale\("([A-G][#b]?)([0-8]):minor"\)/.exec(out);
        assert.ok(scaleMatch, `Melody .scale() missing for ${petal}: ${out}`);
        assert.equal(rootSemitoneOfKey(scaleMatch[1]), EXPECTED_PC[petal], `Melody .scale() root mismatch for ${petal}`);
        assert.equal(scaleMatch[1], petal, `Melody .scale() spelling should match petal ${petal}, got ${scaleMatch[1]}`);

        // Chords moved to exact petal root and fourth/fifth degrees
        const chordMatch = /chord\("<([A-G][#b]?)m7\s+([A-G][#b]?)m7\s+([A-G][#b]?)7\s+([A-G][#b]?)m7>"\)/.exec(out);
        assert.ok(chordMatch, `Voice chord() missing for ${petal}: ${out}`);
        assert.equal(rootSemitoneOfKey(chordMatch[1]), EXPECTED_PC[petal], `Tonic chord root mismatch for ${petal}`);
        assert.equal(rootSemitoneOfKey(chordMatch[2]), (EXPECTED_PC[petal] + 5) % 12, `iv chord root mismatch for ${petal}`);
        assert.equal(rootSemitoneOfKey(chordMatch[3]), (EXPECTED_PC[petal] + 7) % 12, `V7 chord root mismatch for ${petal}`);
    }
});

test('workstation stack(...) with multi-scale mini-notation and .add(note(12)) transposes cleanly', () => {
    const stackScore = `stack(
  // drums
  s("aether_rock_kick ~ aether_rock_snare ~").gain(0.65),
  // bass
  n("<0 2 3 0>").scale("<D2:hijaz!4 D2:bayati!4>").s("double_bass").add(note(12)).gain(0.7),
  // melody
  note("<[d4 f4 a4@2] [c4 d4]>").s("rhodes").gain(0.5)
)`;
    const moved = transposeOledScoreToKey(stackScore, 'D hijaz', 'G hijaz');
    assert.ok(moved.includes('.scale("<G2:hijaz!4 G2:bayati!4>")'), moved);
    assert.ok(moved.includes('.add(note(12))'), 'Relative octave offset .add(note(12)) must stay intact');
    assert.ok(moved.includes('note("<[g4 bb4 d5@2] [f4 g4]>")'), moved);
});

test('unmovable scores stay completely untouched and report a clear reason for the display', () => {
    const cases = [
        {
            name: 'raw freq() in Hz',
            score: 'stack(\n  // bass\n  freq("110 165 220").s("sawtooth")\n)',
        },
        {
            name: 'computed signal in note()',
            score: 'stack(\n  // melody\n  note(sine.range(48, 72)).s("sine")\n)',
        },
        {
            name: 'numeric MIDI literals in note()',
            score: 'stack(\n  // bass\n  note("36 39 43").s("sawtooth")\n)',
        },
        {
            name: 'unscaled n() on tonal instrument',
            score: 'stack(\n  // melody\n  n("0 2 4 7").s("piano")\n)',
        },
        {
            name: 'drums-only score with no tonal stems',
            score: 'stack(\n  // drums\n  s("bd*4, hh*8")\n)',
        },
    ];

    for (const { name, score } of cases) {
        const res = tryTransposeOledScoreToKey(score, 'C minor', 'F minor');
        assert.equal(res.ok, false, `Expected ${name} to refuse transposition`);
        assert.equal(res.code, score, `Score must remain untouched for ${name}`);
        if (!res.ok) {
            assert.ok(res.reason.length > 10, `Expected display explanation for ${name}`);
        }
        assert.equal(transposeOledScoreToKey(score, 'C minor', 'F minor'), score);
    }
});

test('dottedEighthDelaySec follows tempo instead of fixed 0.3125 s', () => {
    assert.equal(dottedEighthDelaySec(90), 0.5);
    assert.equal(dottedEighthDelaySec(120), 0.375);
    assert.equal(dottedEighthDelaySec(144), 0.3125);
});
