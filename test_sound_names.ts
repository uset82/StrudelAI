import assert from 'node:assert/strict';
import test from 'node:test';
import { closestSound, missingSounds, noSoundCalled } from './src/lib/studio/soundNames';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { isPlayableSound } from './src/lib/studio/strudelVocabulary';

test('A mistyped or unknown name gets the sound that was probably meant', () => {
    const meant: Record<string, string> = {
        pianoo: 'piano', paino: 'piano', violinn: 'violin', celo: 'cello', glock: 'glockenspiel', vibra: 'vibraphone', trumpets: 'trumpet',
        electricpiano: 'electric_piano', guitar_nylon: 'nylon_guitar', harpsicord: 'harpsichord', steeldrum: 'steel_drums', gm_piano1: 'piano',
        superpiano: 'piano', sawtoth: 'sawtooth', kickk: 'kick', openhihat: 'oh', '808': 'RolandTR808_bd', tr909: 'RolandTR909_bd',
        RolandTR909_kick: 'RolandTR909_bd', linndrum_snare: 'LinnDrum_sd', bass: 'electric_bass', pad: 'gm_pad_warm',
    };
    for (const [name, sound] of Object.entries(meant)) {
        assert.ok(!isPlayableSound(name), `${name} is a real sound`);
        assert.equal(closestSound(name), sound, name);
        assert.ok(isPlayableSound(sound), `${sound} can play`);
    }
    assert.equal(noSoundCalled('pianoo'), 'No sound called pianoo. Did you mean piano?');
    assert.equal(noSoundCalled('qqqq'), 'No sound called qqqq.');
});

test('Unknown sounds are found where they are written, and nothing else is', () => {
    const code = `// s("nope")
stack(
  s("bd*2 <sd cpp>(3,8) ~ hh:3 RolandTR909_oh"),
  note("c4 nope").s('pianoo').struct("x*4").add("nope"),
  sound(\`violin
    fluute\`), /* s("nope") */ chord("Cm7").voicing().s("gm_pad_warm")
)`;
    assert.deepEqual(missingSounds(code).map(({ from, to }) => code.slice(from, to)), ['cpp', 'pianoo', 'fluute']);
    assert.deepEqual(missingSounds(code, name => name === 'cpp').map(({ name }) => name), ['pianoo', 'fluute']);
    assert.deepEqual(missingSounds('s("half a na'), [], 'An unfinished text is not judged');
    assert.deepEqual(missingSounds(`samples({ dog: 'dog.wav' }); s("dog")`), [], 'The score brings its own names');
});

test('The checker for AI-written code gives the same advice', () => {
    const checked = validateStrudelDraft('note("c4").s("pianoo")');
    assert.ok(!checked.ok);
    assert.match(checked.diagnostics[0].message, /No sound called pianoo\. Did you mean piano\?/);
});
