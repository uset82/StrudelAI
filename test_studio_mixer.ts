import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SonicSessionState, TrackState } from './src/types/sonic';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { applyStudioMixerOperations, getMixerSnapshot, mixerPlanSchema, mixerSnapshotSchema } from './src/lib/studio/mixerPlan';

const track = (id: TrackState['id'], patch: Partial<TrackState> = {}): TrackState =>
    ({ id, name: id, muted: false, volume: 1, pattern: 's("sine")', ...patch });
const session = (): SonicSessionState => ({
    bpm: 120, scale: 'E major', isPlaying: false, useArrangement: true,
    tracks: {
        drums: track('drums', { muted: true }), bass: track('bass', { volume: 1.3, fx: { lpf: 0.2 } }),
        melody: track('melody', { solo: true }), voice: track('voice'), fx: track('fx'),
    },
});

const proposal = {
    baseRevision: 9,
    operations: [
        { type: 'set_tempo', bpm: 132 },
        { type: 'set_gain', trackId: 'bass', gain: 0.72 },
        { type: 'set_mute', trackId: 'voice', muted: true },
        { type: 'set_solo', trackId: 'bass', solo: true },
        { type: 'set_fx', trackId: 'bass', effect: 'delay', value: 0.3 },
        { type: 'set_fx', trackId: 'bass', effect: 'distortion', value: 0.2 },
    ],
} as const;

test('offline mixer planning only describes bounded operations for browser approval', () => {
    const project = createStudioProject({ drums: 's("bd sd")' });
    const reply = dispatchStudioCommand(project, 'mixer_plan_edit', proposal);
    assert.ok(reply.ok);
    assert.equal(reply.project, project);
    assert.deepEqual(reply.result, { plan: { ...proposal, version: 1 }, browserApprovalRequired: true });
    assert.equal(STUDIO_TOOLS.find(({ id }) => id === 'mixer_plan_edit')?.mutates, false);
    for (const invalid of [
        { ...proposal, baseRevision: -1 },
        { ...proposal, operations: [] },
        { ...proposal, operations: Array(13).fill({ type: 'set_gain', trackId: 'bass', gain: 1 }) },
        { ...proposal, operations: [{ type: 'set_tempo', bpm: 40.5 }] },
        { ...proposal, operations: [{ type: 'set_tempo', bpm: 241 }] },
        { ...proposal, operations: [{ type: 'set_gain', trackId: 'bass', gain: 1.3 }] },
        { ...proposal, operations: [{ type: 'set_solo', trackId: 'master', solo: true }] },
        { ...proposal, operations: [{ type: 'set_fx', trackId: 'voice', effect: 'osc', value: 0.5 }] },
        { ...proposal, operations: [{ type: 'set_fx', trackId: 'voice', effect: 'lpf', value: 0.5, isPlaying: true }] },
        { ...proposal, operations: [{ type: 'set_pattern', trackId: 'voice', source: 's("sine")' }] },
        { ...proposal, play: true },
    ]) {
        const refused = dispatchStudioCommand(project, 'mixer_plan_edit', invalid);
        assert.ok(!refused.ok && refused.error.code === 'invalid_input');
        assert.equal(refused.project, project);
    }
});

test('applying a mixer plan is immutable and does not change transport, patterns or unrelated channels', () => {
    const original = session();
    const originalCopy = structuredClone(original);
    const plan = mixerPlanSchema.parse({ ...proposal, version: 1 });
    const next = applyStudioMixerOperations(original, plan.operations);
    assert.equal(next.bpm, 132);
    assert.equal(next.scale, original.scale);
    assert.equal(next.useArrangement, true);
    assert.equal(next.isPlaying, false);
    assert.deepEqual(original, originalCopy);
    assert.equal(next.tracks.drums, original.tracks.drums);
    assert.equal(next.tracks.melody, original.tracks.melody, 'Solo does not clear other solo flags.');
    assert.equal(next.tracks.fx, original.tracks.fx);
    assert.equal(next.tracks.voice.muted, true);
    assert.deepEqual(next.tracks.bass, {
        ...original.tracks.bass, solo: true, volume: 0.72, fx: { lpf: 0.2, delay: 0.3, distortion: 0.2 },
    });
    assert.deepEqual(Object.values(next.tracks).map(({ pattern }) => pattern), Object.values(original.tracks).map(({ pattern }) => pattern));
    assert.equal(applyStudioMixerOperations(next, plan.operations), next, 'Repeating the same edits is a no-op.');
    assert.equal(applyStudioMixerOperations(original, [{ type: 'set_fx', trackId: 'fx', effect: 'pitch', value: 0.5 }]), original);
    const playing = { ...original, isPlaying: true };
    assert.equal(applyStudioMixerOperations(playing, plan.operations).isPlaying, true);
});

test('mixer projection detaches scalar settings, normalizes bypass defaults, and refuses extra wire fields', () => {
    const original = session();
    const snapshot = getMixerSnapshot(original, 9);
    assert.ok(snapshot);
    assert.deepEqual(Object.keys(snapshot).sort(), ['bpm', 'revision', 'tracks']);
    assert.deepEqual(snapshot.tracks.bass, {
        gain: 1.3, muted: false, solo: false,
        fx: { lpf: 0.2, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 },
    });
    assert.equal(snapshot.tracks.melody.solo, true);
    assert.ok(!mixerSnapshotSchema.safeParse({ ...snapshot, isPlaying: true }).success);
    assert.ok(!mixerSnapshotSchema.safeParse({ ...snapshot, tracks: {
        ...snapshot.tracks, bass: { ...snapshot.tracks.bass, pattern: 's("bd")' },
    } }).success);
    snapshot.tracks.bass.fx.lpf = 1;
    assert.equal(original.tracks.bass.fx?.lpf, 0.2);
});
