import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@strudel/core';
import { miniAllStrings } from '@strudel/mini';
import { validateStrudelCode } from './src/agents/StrudelCodeAudioValidationAgent';
import { looksLikeSafeStrudelTrack } from './src/lib/music/strudelValidation';
import { homeSoundSuggestions, suggestedHomeEdit } from './src/lib/studio/homeSoundEdits';
import { tonal } from './src/lib/strudel/harmony';

// The studio reads every string as a pattern and offers these functions to its scores by name.
miniAllStrings();
Object.assign(globalThis, core, tonal);

type Hap = { value: { note?: string | number }; whole: { begin: number }; hasOnset(): boolean };
type Score = { queryArc(from: number, to: number): Hap[] };
async function notes(code: string, bars = 1) {
    const { pattern } = await core.evaluate(code) as { pattern: Score };
    return pattern.queryArc(0, bars).filter(hap => hap.hasOnset())
        .sort((a, b) => a.whole.begin - b.whole.begin).map(hap => hap.value.note).join(' ');
}

test('scale degrees play the notes of the scale', async () => {
    assert.equal(await notes('n("0 2 4 7").scale("F:minor")'), 'F3 Ab3 C4 F4');
    assert.equal(await notes('n("0 1 2 3 4 5").scale("A:minor:pentatonic")'), 'A3 C4 D4 E4 G4 A4');
    assert.equal(await notes('n("0 -1").scale("F#4:major")'), 'F#4 E#4');
    assert.equal(await notes('n("0 2 4").scale("<C:major D:minor>")', 2), 'C3 E3 G3 D3 F3 A3');
});

test('a scale may be written with spaces', async () => {
    assert.equal(await notes(`n("0 2 4").scale('C4 minor')`), 'C4 Eb4 G4');
    assert.equal(await notes('n("0 1 2").scale("A minor pentatonic")'), 'A3 C4 D4');
});

test('written notes move into the scale', async () => {
    assert.equal(await notes('note("c4 eb4 g4").scale("C:minor")'), 'C4 Eb4 G4');
    assert.equal(await notes('note("c4 e4 g4").scale("C:minor")'), 'C4 F4 G4');
});

test('patterns transpose by semitones or by steps of their scale', async () => {
    assert.equal(await notes('note("c3 e3").transpose("<0 7>")', 2), 'C3 E3 G3 B3');
    assert.equal(await notes('n("0 2 4").scale("C:major").scaleTranspose(1)'), 'D3 F3 A3');
});

test('chord symbols become voicings and bass notes', async () => {
    assert.equal(await notes('chord("<Am7 Dm7>").voicing()', 2), 'A3 C4 E4 G4 C5 F3 C4 D4 F4 C5');
    assert.equal(await notes('n("0 1 2").chord("C").voicing()'), '52 60 64', 'E3, C4, E4: up through the voicing');
    assert.equal(await notes('chord("<Am7 F>").rootNotes(2)', 2), 'A2 F2');
});

test('chords play in every common spelling', async () => {
    const pairs = [['C^7', 'Cmaj7'], ['C^9', 'Cmaj9'], ['C-7', 'Cmin7'], ['C-^7', 'CmMaj7'], ['Bo', 'Bdim'], ['Bo7', 'Bdim7'],
        ['Fsus', 'Fsus4'], ['F2', 'Fsus2'], ['G7sus', 'G7sus4'], ['Bm7b5', 'Bmin7b5'], ['C', 'Cmaj'], ['Cm', 'Cmin']];
    for (const [symbol, spelling] of pairs) {
        const expected = await notes(`chord("${symbol}").voicing()`);
        assert.ok(expected.split(' ').length >= 3, symbol + ' plays ' + expected);
        assert.equal(await notes(`chord("${spelling}").voicing()`), expected, spelling);
    }
});

test("the chat's warm chords follow the song's key", async () => {
    const idea = homeSoundSuggestions(null, '')[2];
    const played = async (musicalKey: string) => {
        const edit = suggestedHomeEdit(idea, {
            code: '', appliedCode: '', activeTakeId: null, bpm: 120, bars: 4, musicalKey,
            tracks: { drums: '', bass: '', melody: '', voice: '', fx: '' },
        } as Parameters<typeof suggestedHomeEdit>[1]);
        return notes(edit!.sound);
    };
    assert.equal(await played('F minor'), 'F3 Ab3 C4 Ab3 C4 Eb4');
    assert.equal(await played('A minor pentatonic'), 'A3 D4 G4 D4 G4 C5');
    assert.equal(await played('N/A'), 'C3 Eb3 G3 Eb3 G3 Bb3');
});

test('the checks on generated music accept scales and chords', async () => {
    for (const code of ['n("0 2 4").scale("F:minor").s("piano")', 'chord("<Am7 Dm7>").voicing().s("piano")']) {
        assert.ok(looksLikeSafeStrudelTrack(code), code);
        assert.equal((await validateStrudelCode(code)).approved, true, code);
    }
});
