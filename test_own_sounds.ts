import assert from 'node:assert/strict';
import test from 'node:test';
import { loopBars, ownSoundLine, ownSoundName } from '@/lib/audio/ownSounds';
import { isOwnSound } from '@/lib/studio/strudelVocabulary';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';

test('a file name becomes a name that code and AI can use', () => {
    const names: Record<string, string> = {
        'Vocal Chop (final).wav': 'my_vocal_chop_final', 'Señal nº 3.MP3': 'my_senal_n_3', 'my_loop.flac': 'my_loop', '???.wav': 'my_sound', '音.wav': 'my_sound',
        'A very long name of a file from some sample pack 124 BPM Fmin.wav': 'my_a_very_long_name_of_a_file_fro',
    };
    for (const [file, name] of Object.entries(names)) {
        assert.equal(ownSoundName(file, () => false), name);
        assert.ok(isOwnSound(name), name);
        assert.equal(validateStrudelDraft(`s("${name}").loopAt(2)`).ok, true, name);
    }
    const taken = new Set(['my_loop', 'my_loop_2']);
    assert.equal(ownSoundName('Loop.wav', name => taken.has(name)), 'my_loop_3');
    assert.equal(validateStrudelDraft('s("mine_loop")').ok, false, 'Other unknown names are still refused');
});

test('a loop is recognised by its length or its name, anything else plays once', () => {
    assert.equal(loopBars(4), 2, '2 bars at 120');
    assert.equal(loopBars(240 * 4 / 174, 'roller 174bpm.wav'), 4, '4 bars at 174, as the name says');
    assert.equal(loopBars(240 * 4 / 174), 2, 'without a name the same length is 2 bars at 87');
    assert.equal(loopBars(240 / 92), 1, '1 bar at 92');
    assert.equal(loopBars(3.7), null, 'a phrase');
    assert.equal(loopBars(.4), null, 'a hit');
    assert.equal(loopBars(5.4, 'break_90bpm.mp3'), 2, 'the name says 90, and an MP3 is a little longer');
    assert.equal(loopBars(5, 'break 90 bpm.wav'), null, 'the name does not fit the length');
    assert.equal(ownSoundLine({ name: 'my_loop', bars: 2, seconds: 4, addedAt: 0 }), 's("my_loop").loopAt(2)');
    assert.equal(ownSoundLine({ name: 'my_hit', bars: null, seconds: .3, addedAt: 0 }), 's("my_hit")');
});
