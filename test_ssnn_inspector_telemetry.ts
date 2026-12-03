import assert from 'node:assert/strict';
import test from 'node:test';
import { SSNN_LAYERS, SSNN_NEURONS_PER_LAYER, SSNN_TOTAL_NEURONS } from './src/lib/ssnn/engine';
import { layerCurves, neuronPositions, pointOnLayer, readNetworkSelection } from './src/lib/ssnn/networkTelemetry';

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

test('SSNN inspector maps every layer and neuron into stable points', () => {
    assert.equal(layerCurves.length, SSNN_LAYERS);
    assert.equal(neuronPositions.length, SSNN_TOTAL_NEURONS);
    assert.equal(new Set(neuronPositions.map(position => position.join(','))).size, SSNN_TOTAL_NEURONS);
    for (let layer = 0; layer < SSNN_LAYERS; layer++) {
        assert.deepEqual(pointOnLayer(layer, 0), layerCurves[layer][0]);
        assert.deepEqual(pointOnLayer(layer, 1), layerCurves[layer][3]);
    }
});
