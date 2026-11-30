import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getFactoryPresets } from './src/lib/ssnn/presets';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { sanitizeIncomingSsnnConfig } from './src/lib/ssnn/safeConfig';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS } from './src/lib/studio/commands';
import { buildStudioSsnnPreset, getSsnnSnapshot, listStudioSsnnPresets, ssnnSnapshotSchema } from './src/lib/studio/ssnnPlan';

test('seven engine sound parameters travel in a reviewed preset without enabling SSNN or its listener', () => {
    const overrides = { tau: 2, spectralShift: 3, qntRnd: 15, reson: 0.8, modDepth: 0.4, cfGain: 0.45, decayFact: 0.7 };
    const raw = { version: 1, presetId: 1, baseRevision: 0, overrides };
    const result = buildStudioSsnnPreset(raw);
    assert.ok(result.ok);
    assert.equal(result.preset.state.isEnabled, false);
    assert.equal(result.preset.state.specListen, false);
    for (const k of Object.keys(overrides) as (keyof typeof overrides)[]) assert.equal(result.preset.state[k], overrides[k]);
    for (const bad of [{ tau: 0 }, { spectralShift: 1.5 }, { qntRnd: 101 }, { reson: 5 }, { modDepth: -1 }, { cfGain: 3 }, { decayFact: 1.01 }])
        assert.equal(buildStudioSsnnPreset({ ...raw, overrides: bad }).ok, false);
});

test('SSNN factory listing and planning are detached and cannot modify track state or switch on audio', () => {
    const project = createStudioProject({ bass: 'note("e2")' });
    const listed = dispatchStudioCommand(project, 'ssnn_list_presets', {});
    assert.ok(listed.ok);
    assert.equal(listed.project, project);
    assert.deepEqual(listed.result.presets, [
        { id: 1, name: 'SSNN_factory' }, { id: 2, name: 'PulsesNPercs' }, { id: 3, name: 'LM12' },
    ]);
    const inputs = { presetId: 2, baseRevision: 27, overrides: { morph: 0.4, mgain: 0.65 } };
    const reply = dispatchStudioCommand(project, 'ssnn_plan_preset', inputs);
    assert.ok(reply.ok);
    assert.equal(reply.project, project);
    assert.deepEqual(reply.result, { plan: { ...inputs, version: 1 }, name: 'PulsesNPercs', browserApprovalRequired: true });
    assert.ok(STUDIO_TOOLS.filter(({ surface }) => surface === 'ssnn').every(({ mutates }) => !mutates));
    const catalog = listStudioSsnnPresets();
    catalog[0].name = 'pretend override';
    assert.equal(listStudioSsnnPresets()[0].name, 'SSNN_factory');
    const original = getFactoryPresets()[1].state;
    const before = structuredClone(original);
    const built = buildStudioSsnnPreset(reply.result.plan);
    assert.ok(built.ok);
    assert.equal(built.preset.state.morph, 0.4);
    assert.equal(built.preset.state.mgain, 0.65);
    assert.equal(built.preset.state.bernoulli, before.bernoulli);
    assert.equal(built.preset.state.isEnabled, false);
    assert.equal(built.preset.state.specListen, false);
    built.preset.state.columns[0].gain = 0.2;
    built.preset.state.freqs[0] = 30;
    built.preset.state.activeEngines.length = 0;
    assert.deepEqual(original, before);
});

test('SSNN plans reject runtime flags, out-of-range controls, malformed columns and non-factory IDs', () => {
    const project = createStudioProject();
    const options = { presetId: 3, baseRevision: 0 };
    const column = { activeEngine: 'fm', gain: 1.1, pan: -0.9, gainMod: false, pitchMod: true };
    const valid = { ...options, overrides: { columns: Array.from({ length: 4 }, () => ({ ...column })) } };
    assert.ok(dispatchStudioCommand(project, 'ssnn_plan_preset', valid).ok);
    const rerouted = buildStudioSsnnPreset({ ...valid, presetId: 1, version: 1 });
    assert.ok(rerouted.ok && rerouted.preset.state.activeEngines.includes('fm'));
    for (const invalid of [
        { ...options, override: {} },
        { ...options, presetId: 4 },
        { ...options, baseRevision: Number.MAX_SAFE_INTEGER + 1 },
        { ...options, overrides: { isEnabled: true } },
        { ...options, overrides: { specListen: true } },
        { ...options, overrides: { inputGain: 4 } },
        { ...options, overrides: { mgain: 1.51 } },
        { ...options, overrides: { morph: Number.POSITIVE_INFINITY } },
        { ...options, overrides: { columns: [column] } },
        { ...options, overrides: { columns: [column, { ...column, activeEngine: 'microphone' }, column, column] } },
        { ...options, overrides: { columns: [column, { ...column, pan: -1.01 }, column, column] } },
        { ...options, overrides: { columns: [column, { ...column, deviceId: 'fake' }, column, column] } },
    ]) {
        const reply = dispatchStudioCommand(project, 'ssnn_plan_preset', invalid);
        assert.ok(!reply.ok && reply.error.code === 'invalid_input');
        assert.equal(reply.project, project);
    }
});

test('snapshot allowlist exposes preset settings without any runtime flags or device routing', () => {
    const browser = { ...createDefaultSSNNState(), isEnabled: true, specListen: true };
    const snapshot = getSsnnSnapshot(browser, 5);
    assert.ok(snapshot);
    assert.deepEqual(Object.keys(snapshot).sort(), [
        'bernoulli', 'columns', 'decay', 'engines', 'mgain', 'morph', 'name', 'presetId', 'revision', 'wetDry',
    ]);
    assert.equal(snapshot.revision, 5);
    assert.equal(snapshot.presetId, 1);
    assert.ok(!ssnnSnapshotSchema.safeParse({ ...snapshot, specListen: true }).success);
    assert.ok(!ssnnSnapshotSchema.safeParse({ ...snapshot, routing: { device: 'fixture' } }).success);
    snapshot.columns[0].gain = 0.1;
    snapshot.engines.length = 0;
    assert.equal(browser.columns[0].gain, 0.8);
    assert.ok(browser.activeEngines.length > 0);
});

test('restored or server-supplied settings preserve local runtime permissions and reject malformed synth fields', () => {
    const defaults = createDefaultSSNNState();
    const columns = structuredClone(defaults.columns);
    const accepted = sanitizeIncomingSsnnConfig({
        isEnabled: true, specListen: true, workstationListen: true, routing: { deviceId: 'fixture' },
        mgain: 80, wetDry: 0.4, tau: 7, freqs: [0, 330, 440, 550], activeEngines: ['comb', 'comb'], columns,
    });
    assert.deepEqual(accepted, { wetDry: 0.4, tau: 7, activeEngines: ['comb'], columns });
    assert.equal(({ ...defaults, ...accepted }).isEnabled, false);
    assert.equal(({ ...defaults, ...accepted }).specListen, false);
    assert.equal(({ ...defaults, isEnabled: true, ...sanitizeIncomingSsnnConfig({ isEnabled: false }) }).isEnabled, true);
    columns[0].gain = 0.1;
    assert.equal(accepted.columns?.[0].gain, defaults.columns[0].gain);
    assert.deepEqual(sanitizeIncomingSsnnConfig({ columns: [null, null, null, null], inputGain: Infinity, tuningScale: 'bad value' }), {});
});
