import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { buildStudioDjSetPlan, listStudioDjTracks } from './src/lib/studio/djSetPlan';
import { parseDjLocalAction } from './src/lib/studio/djChat';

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
