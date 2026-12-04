import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editVoiceTake, renderTakeChannel, type VoiceTake } from './src/lib/voice-synthesizer/takeEdits';
import { commitCatalog, emptyDocument, parseVoiceBundle, stepHistory } from './src/lib/voice-synthesizer/voiceProject';
import { placeVoiceAsset } from './src/lib/voice-synthesizer/voiceArrange';
import { dispatchArrangementCommand } from './src/lib/arrangement/commands';
import { createDefaultArrangement } from './src/lib/arrangement/sessionSync';
import { exportArrangementProjectJson, parseArrangementProjectJson } from './src/lib/arrangement/arrangementExport';
import { buildArrangementCode } from './src/lib/strudel/engine';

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

test('placed media retains its seconds offset across split, tempo changes and serialized import', () => {
    const arrangement = createDefaultArrangement();
    const token = 'vocal_' + id.replaceAll('-', '');
    const printed = placeVoiceAsset(arrangement, { id: token, name: 'Vowel', duration: 5, peaks: [0, 0.8] }, 1);
    const clip = printed.groups.flatMap(g => g.lanes).flatMap(l => l.clips).find(c => c.audioAssetId === token)!;
    assert.equal(clip.startBar, 1);
    const result = dispatchArrangementCommand(printed, { type: 'split_clip', clipId: clip.id, splitBar: 2, rightClipId: 'right' });
    assert.ok(result.ok);
    const right = result.arrangement.groups.flatMap(g => g.lanes).flatMap(l => l.clips).find(c => c.id === 'right')!;
    assert.equal(right.sourceOffsetSeconds, 2);
    const file = parseArrangementProjectJson(exportArrangementProjectJson({ ...result.arrangement, bpm: 60 }, 'Vowel'));
    assert.ok(file.ok);
    assert.match(buildArrangementCode(file.arrangement), /0\.40000000/);
    assert.throws(() => placeVoiceAsset(arrangement, { id: token, name: 'Vowel', duration: 10, peaks: [] }, 255), /256-bar/);
});

test('a short or oversized portable header cannot allocate or import media', async () => {
    await assert.rejects(parseVoiceBundle(new Blob(['invalid!'])), /portable Voice/);
    await assert.rejects(parseVoiceBundle(new Blob(['AETHV001', new Uint8Array([255,255,255,255])])), /header/);
});
