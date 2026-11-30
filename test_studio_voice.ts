import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { buildStudioVoicePreset, getVoiceSnapshot, listStudioVoicePresets, voiceSnapshotSchema } from './src/lib/studio/voicePlan';
import { voicePresets } from './src/lib/voice-synthesizer/presets';
import { AmbienceManager } from './src/lib/voice-synthesizer/ambience';

test('Voice ambience waits for an audition and never starts after the owner stops or leaves', async () => {
    let loads = 0, resumes = 0, started = 0, disposed = 0;
    class Node {
        gain = { value: 0 };
        connect() {}
        toDestination() { return this; }
        start() { started++; }
        dispose() { disposed++; }
    }
    const ready = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const tone = { Gain: Node, Noise: Node, Filter: Node, start: () => { resumes++; return resumed.promise; } };
    const manager = new AmbienceManager(async () => {
        loads++;
        await ready.promise;
        return tone as unknown as typeof import('tone');
    });
    manager.setVolume(0.1);
    await manager.start('none');
    assert.equal(loads, 0);
    const loading = manager.start('rain');
    manager.stop();
    ready.resolve();
    await loading;
    assert.equal(resumes, 0, 'a cancelled import never requests audio unlock');
    const resuming = manager.start('rain');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(resumes, 1);
    manager.stop();
    resumed.resolve();
    await resuming;
    assert.equal(started, 0, 'leaving during resume must not start a sound later');
    await manager.start('rain');
    assert.equal(manager.getActiveAmbience(), 'rain');
    assert.equal(started, 1);
    manager.stop();
    assert.equal(manager.getActiveAmbience(), 'none');
    assert.equal(disposed, 3);
});

test('chorus, bitcrusher and a silent ambience selection go through the same revisioned Voice review', () => {
    const project = createStudioProject();
    const input = { presetId: 'neutral', baseRevision: 4, overrides: { chorus: 0.35, bitcrusher: 0.5 },
        ambience: { type: 'rain', volume: 0.18 } };
    const result = dispatchStudioCommand(project, 'voice_plan_preset', input);
    assert.ok(result.ok);
    assert.equal(result.project, project);
    const preview = buildStudioVoicePreset(result.result.plan);
    assert.ok(preview.ok);
    assert.deepEqual(preview.plan.ambience, input.ambience);
    assert.equal(preview.preset.effects.chorus, 0.35);
    assert.equal(preview.preset.effects.bitcrusher, 0.5);
    for (const bad of [
        { ambience: { type: 'url', volume: 0.1 } }, { ambience: { type: 'rain', volume: 0.41 } },
        { ambience: { type: 'rain', volume: 0.15, autoplay: true } }, { overrides: { chorus: -1 } }, { overrides: { bitcrusher: 1.01 } },
    ]) assert.equal(buildStudioVoicePreset({ ...input, version: 1, ...bad }).ok, false);
});

test('Voice Lab lists its public presets and builds detached, ambience-free effect plans', () => {
    const project = createStudioProject({ voice: 'note("g4")' });
    const listed = dispatchStudioCommand(project, 'voice_list_presets', {});
    assert.ok(listed.ok);
    assert.equal(listed.project, project);
    assert.deepEqual(listed.result.presets, voicePresets.map(({ id, label }) => ({ id, label })));
    assert.ok(STUDIO_TOOLS.filter(({ surface }) => surface === 'voice').every(({ mutates }) => !mutates));
    const catalog = listStudioVoicePresets();
    catalog[0].label = 'temporary fixture';
    assert.equal(listStudioVoicePresets()[0].label, 'Neutral (Clean)');

    for (const known of voicePresets) {
        assert.ok(buildStudioVoicePreset({ version: 1, presetId: known.id, baseRevision: 0 }).ok, `${known.id} factory defaults fit tool limits`);
    }
    const original = voicePresets.find(({ id }) => id === 'robotic');
    assert.ok(original);
    assert.equal(original.ambience, 'mechanical_noise');
    const input = { presetId: 'robotic', baseRevision: 12, overrides: { pitch: -3, speed: 1.15, highCut: 7500 } };
    const reply = dispatchStudioCommand(project, 'voice_plan_preset', input);
    assert.ok(reply.ok);
    assert.equal(reply.project, project);
    assert.deepEqual(reply.result, { plan: { version: 1, ...input }, label: 'Robotic Voice', browserApprovalRequired: true });
    const before = structuredClone(original);
    const preview = buildStudioVoicePreset(reply.result.plan);
    assert.ok(preview.ok);
    assert.equal('ambience' in preview.preset, false);
    assert.equal(preview.preset.effects.pitch, -3);
    assert.equal(preview.preset.effects.speed, 1.15);
    assert.equal(preview.preset.effects.highCut, 7500);
    assert.equal(preview.preset.effects.chorus, original.effects.chorus);
    preview.preset.effects.chorus = 0.01;
    assert.deepEqual(original, before);
});

test('voice plan rejects text, asset, device, provider and unbounded effect settings', () => {
    const project = createStudioProject();
    const request = { presetId: 'robotic', baseRevision: 3 };
    for (const unsafe of [
        { ...request, presetId: 'custom-local' },
        { ...request, baseRevision: -1 },
        { ...request, text: 'hello' },
        { ...request, provider: 'browser_speech' },
        { ...request, clipId: 'audio' },
        { ...request, ambience: 'wind' },
        { ...request, play: true },
        { ...request, overrides: { record: true } },
        { ...request, overrides: { formant: 0 } },
        { ...request, overrides: { pitch: 12.01 } },
        { ...request, overrides: { speed: 0.4 } },
        { ...request, overrides: { reverb: 0.91 } },
        { ...request, overrides: { delay: 0.81 } },
        { ...request, overrides: { distortion: Infinity } },
        { ...request, overrides: { lowCut: 9000, highCut: 2500 } },
    ]) {
        const declined = dispatchStudioCommand(project, 'voice_plan_preset', unsafe);
        assert.ok(!declined.ok && declined.error.code === 'invalid_input');
        assert.equal(declined.project, project);
    }
});

test('Voice Lab snapshot reports only supported effects, even if local state has private fields', () => {
    const source = { ...voicePresets[0].effects, audioDevice: 'fixture', text: 'not published' };
    const snapshot = getVoiceSnapshot('neutral', source, 12);
    assert.ok(snapshot);
    assert.deepEqual(Object.keys(snapshot).sort(), ['effects', 'presetId', 'revision']);
    assert.deepEqual(Object.keys(snapshot.effects).sort(), ['delay', 'distortion', 'gain', 'highCut', 'lowCut', 'pitch', 'reverb', 'speed']);
    assert.ok(!voiceSnapshotSchema.safeParse({ ...snapshot, recording: true }).success);
    assert.ok(!voiceSnapshotSchema.safeParse({ ...snapshot, effects: { ...snapshot.effects, wetDry: 1 } }).success);
    assert.equal(getVoiceSnapshot('neutral', { ...source, lowCut: 9000 }, 12), undefined);
    snapshot.effects.gain = 0;
    assert.equal(source.gain, 1);
});
