import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INSTRUMENT_NAMES, INSTRUMENTS } from './src/lib/audio/instrumentCatalog';
import { PACK_SOUNDS } from './src/lib/audio/soundPackCatalog';
import { allSounds, findSounds, sampleNotes, SOUND_TYPES, soundExample } from './src/lib/studio/soundFinder';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';

test('every sound in the finder plays, on notes in its range', () => {
    const names = new Set(allSounds().map(({ name }) => name));
    for (const sound of allSounds()) {
        const checked = validateStrudelDraft(soundExample(sound));
        assert.ok(checked.ok, `${soundExample(sound)}: ${!checked.ok && checked.diagnostics[0].message}`);
        if (!sound.range) continue;
        const [low, high] = sound.range, notes = sampleNotes(sound);
        assert.ok(low < high && notes.length >= 2 && notes.every(note => note >= low && note <= high), `${sound.name}: ${notes} in ${sound.range}`);
    }
    // Instruments and pack sounds that the finder forgot. A second name for the same instrument is fine.
    const files = new Set([...names].map(name => INSTRUMENTS.get(name)?.file));
    assert.deepEqual([...INSTRUMENTS].filter(([, { file }]) => !files.has(file)).map(([name]) => name), []);
    assert.deepEqual(INSTRUMENT_NAMES.filter(name => findSounds(name, { limit: 1 })[0]?.name !== name), []);
    assert.deepEqual(PACK_SOUNDS.filter(name => !findSounds(name, { limit: 6 }).some(found => found.name === name || found.name === 'vcsl_' + name)), []);
});

test('it finds sounds by type, mood, drum machine, language and with a typing mistake', () => {
    const first = (query: string, type?: typeof SOUND_TYPES[number]) => findSounds(query, { type, limit: 3 }).map(({ name }) => name);
    for (const [query, name] of [
        ['808 kick', 'RolandTR808_bd'], ['909 clap', 'RolandTR909_cp'], ['warm pad', 'gm_pad_warm'], ['rhodes', 'epiano'], ['vinyl', 'crackle'], ['jungle', 'break_jungle'],
        ['sad strings', 'violin'], ['bajo eléctrico', 'bass_guitar'], ['trompeta', 'trumpet'], ['vilin', 'violin'], ['Hi-Hat', 'hh'], ['spanish guitar', 'nylon_guitar'], ['upright bass', 'double_bass'], ['chiptune', 'z_square'],
    ]) assert.ok(first(query).includes(name), `${query}: ${first(query)}`);
    assert.deepEqual(findSounds('qqqqqqqqqqqq'), []);
    assert.ok(findSounds('soft', { type: 'wind', limit: 40 }).every(({ type }) => type === 'wind'));
    assert.ok(SOUND_TYPES.every(type => findSounds('', { type }).length > 0));
});
