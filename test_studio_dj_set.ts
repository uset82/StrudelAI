import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { buildStudioDjSetPlan, listStudioDjTracks } from './src/lib/studio/djSetPlan';
import { parseDjLocalAction } from './src/lib/studio/djChat';
import { previewDjDeckEdits, type DjDeckEditState } from './src/lib/studio/djDeckEditPlan';
import { buildDjSourceLoopPlan, validateDjLoopDuration } from './src/lib/studio/djSourceLoopPlan';
import { listDjDownloads } from './src/lib/dj/downloadCatalog';

test('source/loop proposals contain IDs only, are read-only, and require musician approval', () => {
    const project = createStudioProject();
    const tool = STUDIO_TOOLS.find(t => t.id === 'dj_plan_source_loop');
    assert.equal(tool?.mutates, false);
    const loop = { startSec: 0, endSec: 4, enabled: true };
    for (const { id } of [...listStudioDjTracks(), ...listDjDownloads()]) {
        const input = { deck: 'B', sourceId: id, loop };
        const result = dispatchStudioCommand(project, 'dj_plan_source_loop', input);
        assert.ok(result.ok); assert.equal(result.project, project);
        assert.deepEqual(result.result, { plan: { version: 1, ...input }, browserApprovalRequired: true });
    }
    assert.ok(buildDjSourceLoopPlan({ version: 1, deck: 'A', sourceId: 'dj-demo-drama' }).ok);
    assert.ok(buildDjSourceLoopPlan({ version: 1, deck: 'A', loop: { ...loop, enabled: false } }).ok);
    for (const invalid of [
        {}, { sourceId: 'file.wav' }, { sourceId: 'https://example.invalid/media' }, { sourceId: 'local-asset-1' },
        { loop, play: true }, { loop: { ...loop, startSec: -1 } }, { loop: { ...loop, endSec: 0 } },
        { loop: { ...loop, endSec: Infinity } }, { loop: { ...loop, enabled: 'true' } },
        { loop: { ...loop, endSec: 0, enabled: false } },
    ]) {
        assert.equal(dispatchStudioCommand(project, 'dj_plan_source_loop', { deck: 'A', ...invalid }).ok, false);
    }
    assert.ok(validateDjLoopDuration(loop, 4));
    for (const duration of [0, 3.999, NaN, Infinity]) assert.equal(validateDjLoopDuration(loop, duration), false);
    assert.equal(validateDjLoopDuration({ ...loop, enabled: false }, 3.999), false);
});

test('cue/grid plan is review-only; resolving it is atomic, bounded by each local file, and detached', () => {
    const state: DjDeckEditState = {
        A: { assetKey: 'demo-a', bpm: 120, downbeatSec: null, durationSec: 8, cues: [null,null,null,null] },
        B: { assetKey: 'demo-b', bpm: 130, downbeatSec: null, durationSec: 12, cues: [null,2,null,null] },
    };
    const edits = [{ type: 'set_grid', deck: 'A', bpm: 126, downbeatSec: 0.5 }, { type: 'set_cue', deck: 'B', slot: 2, positionSec: null }];
    const project = createStudioProject(), reply = dispatchStudioCommand(project, 'dj_plan_deck_edits', { edits });
    assert.ok(reply.ok && reply.result.browserApprovalRequired); assert.equal(reply.project, project);
    const command = 'edit ' + JSON.stringify(reply.result.plan);
    assert.deepEqual(parseDjLocalAction(command), { type: 'edit', json: JSON.stringify(reply.result.plan) });
    const original = structuredClone(state), preview = previewDjDeckEdits(reply.result.plan, state);
    assert.ok(preview.ok); assert.deepEqual(preview.changed, ['A','B']); assert.equal(preview.after.A.bpm, 126);
    assert.equal(preview.after.B.cues[1], null); assert.deepEqual(state, original);
    for (const extra of [
        { type: 'set_cue', deck: 'B', slot: 3, positionSec: 12 },
        { type: 'set_cue', deck: 'B', slot: 0, positionSec: 0 },
        { type: 'set_grid', deck: 'B' }, { type: 'set_grid', deck: 'B', bpm: 241 },
        { type: 'set_cue', deck: 'A', slot: 1, positionSec: -1 },
        { type: 'set_grid', deck: 'A', downbeatSec: 1 },
        { type: 'play', deck: 'A' },
    ]) assert.equal(previewDjDeckEdits({ version: 1, edits: [...edits, extra] }, state).ok, false);
    assert.equal(previewDjDeckEdits(reply.result.plan, { ...state, B: { ...state.B, assetKey: null } }).ok, false);
    assert.equal(previewDjDeckEdits(reply.result.plan, { ...state, B: state.A }).ok, false);
    assert.deepEqual(state, original);
});

const decks = { A: 'dj-demo-extended', B: 'dj-demo-drama' } as const;
const transition = { from: 'A', bars: 8 } as const;
const input = { decks, transition };

test('DJ demo catalog reveals credits, authored BPM and license only', () => {
    const tracks = listStudioDjTracks();
    assert.deepEqual(tracks.map(({ id, bpm, license }) => ({ id, bpm, license })), [
        { id: decks.A, bpm: 120, license: 'CC0-1.0' }, { id: decks.B, bpm: 130, license: 'CC0-1.0' },
    ]);
    for (const track of tracks) {
        assert.deepEqual(Object.keys(track).sort(), ['artist', 'bpm', 'id', 'license', 'licenseUrl', 'sourcePage', 'title']);
        assert.equal(track.artist, 'Tricks & Traps');
        assert.ok(track.sourcePage && track.licenseUrl);
    }
    tracks[0].title = 'test';
    assert.equal(listStudioDjTracks()[0].title, 'Extended');
});

test('version 1 set previews are declarative, detached, and keep the current project untouched', () => {
    const original = createStudioProject({ drums: 's("bd sd")' });
    const listed = dispatchStudioCommand(original, 'dj_list_demo_tracks', {});
    assert.ok(listed.ok);
    assert.equal(listed.project, original);
    assert.deepEqual(listed.result, { tracks: listStudioDjTracks() });
    const planned = dispatchStudioCommand(original, 'dj_plan_set', input);
    assert.ok(planned.ok);
    assert.equal(planned.project, original);
    const [A, B] = listStudioDjTracks();
    assert.deepEqual(planned.result, { plan: { version: 1, ...input }, tracks: { A, B }, browserApprovalRequired: true });
    const swapped = buildStudioDjSetPlan({ version: 1, decks: { A: decks.B, B: decks.A }, transition: { from: 'B', bars: 16 } });
    assert.ok(swapped.ok);
    assert.deepEqual(swapped.tracks, { A: B, B: A });
    assert.ok(STUDIO_TOOLS.filter(({ id }) => id === 'dj_list_demo_tracks' || id === 'dj_plan_set').every(({ mutates }) => !mutates));
});

test('set planning rejects filenames, URLs, duplicate decks and playback control overrides', () => {
    const project = createStudioProject();
    for (const unsafe of [
        { ...input, decks: { A: decks.A, B: decks.A } },
        { ...input, decks: { ...decks, B: 'youtube:test' } },
        { ...input, decks: { ...decks, A: 'C:/music.mp3' } },
        { ...input, decks: { ...decks, B: 'https://example.invalid/audio.wav' } },
        { ...input, decks: { ...decks, url: 'https://example.invalid' } },
        { ...input, transition: { ...transition, bars: 32 } },
        { ...input, transition: { ...transition, from: 'C' } },
        { ...input, transition: { ...transition, startAt: 0 } },
        { ...input, play: true },
    ]) {
        const result = dispatchStudioCommand(project, 'dj_plan_set', unsafe);
        assert.ok(!result.ok && result.error.code === 'invalid_input');
        assert.equal(result.project, project);
    }
    assert.ok(!buildStudioDjSetPlan({ ...input, version: 2 }).ok);
});
test('the local chat accepts only explicit DJ actions, never performance hidden in a draft', () => {
    assert.deepEqual(parseDjLocalAction('show grids'), { type: 'grids' });
    assert.deepEqual(parseDjLocalAction('grid A 0.25'), { type: 'grid', deck: 'A', downbeatSec: 0.25 });
    assert.deepEqual(parseDjLocalAction('cue B at cue 1'), { type: 'cue', deck: 'B' });
    assert.deepEqual(parseDjLocalAction('play A'), { type: 'play', deck: 'A' });
    assert.deepEqual(parseDjLocalAction('preview 8 bars'), { type: 'preview' });
    assert.deepEqual(parseDjLocalAction('perform next phrase'), { type: 'perform' });
    assert.deepEqual(parseDjLocalAction('stop'), { type: 'stop' });
    assert.deepEqual(parseDjLocalAction('export'), { type: 'export' });
    for (const invalid of ['play A then perform', 'grid X 20', 'play https://example.invalid', '{"action":"play"}']) {
        assert.equal(parseDjLocalAction(invalid), null);
    }
});
