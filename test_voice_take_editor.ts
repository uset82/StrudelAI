import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editVoiceTake, renderTakeChannel, type VoiceTake } from './src/lib/voice-synthesizer/takeEdits';
import { commitCatalog, emptyDocument, stepHistory } from './src/lib/voice-synthesizer/voiceProject';

const id = crypto.randomUUID();
const take: VoiceTake = { id, sourceId: id, name: 'Vowel', source: 'recorded', from: 0, to: 8, frames: 8, sampleRate: 8, channels: 1, envelopes: [], revision: 0, createdAt: 0 };
const catalog = { takes: [take], selected: id };

test('trim and split preserve fades in source frames, clean source bytes and reversible catalog history', () => {
    const original = new Float32Array(8).fill(1);
    const faded = editVoiceTake(catalog, 'fade-in', null, 0);
    const split = editVoiceTake(faded, 'split', null, 0.5);
    const halves = split.takes.flatMap(t => [...renderTakeChannel(original, t)]);
    assert.deepEqual(halves, [...renderTakeChannel(original, faded.takes[0])]);
    assert.deepEqual([...original], Array(8).fill(1));
    assert.equal(split.takes[1].sourceId, id);
    assert.notEqual(split.takes[1].id, id);
    const trimmed = editVoiceTake(split, 'trim', [0.125, 0.375], 0);
    assert.deepEqual([...renderTakeChannel(original, trimmed.takes[0])], halves.slice(1, 3));
    const doc = commitCatalog(commitCatalog(emptyDocument(), split), trimmed);
    assert.deepEqual(stepHistory(doc, 'undo').catalog, split);
    assert.deepEqual(stepHistory(stepHistory(doc, 'undo'), 'redo').catalog, trimmed);
});
