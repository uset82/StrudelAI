import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { OrthographicCamera, Vector3 } from 'three';
import { createDefaultSSNNState, SSNNEngine, SSNN_NEURONS_PER_LAYER, SSNN_TOTAL_NEURONS } from './src/lib/ssnn/engine';
import { isSpecimenAnchors, readNetworkSelection, stepNeuralTick } from './src/lib/ssnn/networkTelemetry';
import { readNetworkBurst } from './src/lib/ssnn/networkBurst';

test('SSNN inspector reads real activity and events from the selected engine range', () => {
    const layer = 18;
    const first = layer * SSNN_NEURONS_PER_LAYER;
    const activity = new Float32Array(SSNN_TOTAL_NEURONS);
    activity[first - 1] = 1;
    activity[first] = 0.75;
    activity[first + 29] = 0.25;
    activity[first + 30] = 1;
    const frame = { activity, spikes: [first - 1, first, first, first + 29, first + 30] };

    assert.deepEqual(readNetworkSelection(frame, layer), { activity: 1 / SSNN_NEURONS_PER_LAYER, spikes: 3 });
    assert.deepEqual(readNetworkSelection(frame, layer, 0), { activity: 0.75, spikes: 2 });
    assert.deepEqual(readNetworkSelection(frame, layer, 29), { activity: 0.25, spikes: 1 });
    assert.deepEqual(readNetworkSelection(null, layer, 29), { activity: 0, spikes: 0 });
});

test('a visual burst needs distinct firing neurons and samples across the whole cohort', () => {
    const activity = new Float32Array(SSNN_TOTAL_NEURONS).fill(1);
    assert.equal(readNetworkBurst({ activity, spikes: [] }), null);
    assert.equal(readNetworkBurst({ activity, spikes: Array(100).fill(18) }), null);
    assert.equal(readNetworkBurst({ activity, spikes: [0, 1, 2, 3, 4, 5, 6, -1, SSNN_TOTAL_NEURONS] }), null);

    const spikes = Array.from({ length: 80 }, (_, index) => index * 12).reverse();
    const burst = readNetworkBurst({ activity, spikes });
    assert.ok(burst);
    assert.equal(burst.energy, 1);
    assert.equal(burst.neurons.length, 24);
    assert.equal(burst.neurons[0], 0);
    assert.equal(burst.neurons.at(-1), 948);
    assert.ok(burst.neurons.every(index => spikes.includes(index)));
});

test('the Blender poster and 3D specimen share each of the 960 neuron locations', () => {
    const anchors: unknown = JSON.parse(readFileSync('public/models/ssnn/neural-specimen-anchors.json', 'utf8'));
    assert.ok(isSpecimenAnchors(anchors));
    const { width, height, target, position } = anchors.camera;
    const camera = new OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.01, 5);
    camera.position.set(...position);
    camera.lookAt(new Vector3(...target));
    camera.updateMatrixWorld();
    for (const [index, coordinates] of anchors.points.entries()) {
        const projected = new Vector3(...coordinates).project(camera);
        const [u, v] = anchors.uv[index];
        assert.ok(Math.abs((projected.x + 1) / 2 - u) < 0.001);
        assert.ok(Math.abs((1 - projected.y) / 2 - v) < 0.001);
    }
    assert.equal(new Set(anchors.points.map(point => point.join(','))).size, SSNN_TOTAL_NEURONS);
});

test('the selected neuron trace exposes its real pre-fire voltage and records the reset', () => {
    const engine = new SSNNEngine({ ...createDefaultSSNNState(), bernoulli: 0, updateRate: 2 });
    const spectrum = new Float32Array(SSNN_NEURONS_PER_LAYER);
    spectrum[0] = 0.65;
    const fired = stepNeuralTick(engine, spectrum, 0);
    assert.equal(fired.observation?.index, 0);
    assert.equal(fired.observation?.samples.length, 2);
    assert.ok(fired.observation?.samples.every(sample => sample.fired && sample.voltage > sample.threshold));
    assert.ok(fired.strengths[0] > 0 && fired.strengths[0] < 1);
    assert.equal(engine.potentials[0], 0);
    const quiet = stepNeuralTick(engine, undefined, 0);
    assert.ok(quiet.observation?.samples.every(sample => !sample.fired && sample.voltage === 0));
    assert.equal(quiet.strengths[0], 0);
});
