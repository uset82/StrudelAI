import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SonicSessionState, TrackState } from './src/types/sonic';
import { createStudioProject, dispatchStudioCommand, STUDIO_CAPABILITIES, STUDIO_TOOLS } from './src/lib/studio/commands';
import { applyStudioMixerOperations, getMixerSnapshot, mixerPlanSchema, mixerSnapshotSchema, normalizeStudioScale, parseStudioScaleRequest, restoreStudioMixerSettings } from './src/lib/studio/mixerPlan';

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
        { ...proposal, operations: [{ type: 'set_scale', scale: 'H major' }] },
        { ...proposal, operations: [{ type: 'set_scale', scale: 'D dorian\n' }] },
        { ...proposal, operations: [{ type: 'set_scale', scale: 'D dorian', isPlaying: true }] },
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
    assert.deepEqual(Object.keys(snapshot).sort(), ['bpm', 'revision', 'scale', 'tracks']);
    assert.equal(snapshot.scale, 'E major');
    assert.ok(mixerSnapshotSchema.safeParse({ ...snapshot, scale: undefined }).success, 'older snapshots still parse');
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

test('the Hub advertises scale drafts and scoped hosted transport, but not remote view changes', () => {
    const hub = STUDIO_CAPABILITIES.find(({ surface }) => surface === 'hub');
    const mixerTool = STUDIO_TOOLS.find(({ id }) => id === 'mixer_plan_edit');
    assert.ok(hub);
    const tools: readonly string[] = hub.tools;
    const pending: readonly string[] = hub.pending;
    assert.ok(tools.includes('mixer_plan_edit'));
    assert.ok(!pending.includes('scale control'));
    assert.ok(!pending.includes('transport control'));
    assert.ok(pending.includes('external view changes'));
    assert.deepEqual(hub.controls.find(({ id }) => id === 'hub.transport'), {
        id: 'hub.transport', label: 'transport control', status: 'covered', channels: ['hosted_pairing'],
        requiredScope: 'perform', audioUnlocked: true, protocolVersion: '1.1',
    });
    assert.ok(!STUDIO_TOOLS.some(({ id }) => /transport/.test(id)), 'portable tools must not expose live browser transport');
    assert.match(JSON.stringify(mixerTool?.inputSchema), /set_scale/);

    const project = createStudioProject({ drums: 's("bd sd")' });
    const changes = { baseRevision: 9, operations: [{ type: 'set_scale', scale: 'D dorian' }] };
    const result = dispatchStudioCommand(project, 'mixer_plan_edit', changes);
    assert.ok(result.ok);
    assert.equal(result.project, project);
    assert.equal(result.result.browserApprovalRequired, true);
});

test('scale-only Apply and Undo preserve every track source and transport', () => {
    const original = session();
    const input = mixerPlanSchema.parse({ version: 1, baseRevision: 9, operations: [{ type: 'set_scale', scale: 'B♭:DORIAN' }] });
    const applied = applyStudioMixerOperations(original, input.operations);
    assert.equal(applied.scale, 'Bb dorian');
    assert.equal(getMixerSnapshot(applied, 10)?.scale, 'Bb dorian');
    assert.equal(applied.isPlaying, false);
    assert.equal(applied.tracks, original.tracks);
    assert.equal(applied.bpm, original.bpm);
    assert.equal(applied.useArrangement, true);
    assert.equal(applyStudioMixerOperations(applied, input.operations), applied);
    assert.deepEqual(restoreStudioMixerSettings(applied, original), original);

    const current = { ...applied, isPlaying: true, tracks: { ...applied.tracks, fx: { ...applied.tracks.fx, pattern: 's("pink")' } } };
    const restoredAfterPlaying = restoreStudioMixerSettings(current, original);
    assert.equal(restoredAfterPlaying.isPlaying, true, 'Undo is not a transport action');
    assert.equal(restoredAfterPlaying.tracks.fx.pattern, 's("pink")', 'Undo does not roll back new track sources');
});

test('explicit chat commands recognize scale edits without swallowing music prompts', () => {
    for (const prompt of ['set the scale to d:DoRiAn', '/scale d:DoRiAn', 'Cambia la escala a d:DoRiAn.']) {
        assert.equal(normalizeStudioScale(parseStudioScaleRequest(prompt)), 'D dorian');
    }
    assert.equal(parseStudioScaleRequest('/scale'), '');
    for (const prompt of ['Generate a rock groove in C minor', 'What is the D dorian scale?', 'Play a D dorian riff']) {
        assert.equal(parseStudioScaleRequest(prompt), null);
    }
});
