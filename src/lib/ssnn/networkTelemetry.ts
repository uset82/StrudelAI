import { SSNN_LAYERS, SSNN_NEURONS_PER_LAYER } from './engine';

/** Visual intensity is the engine's decaying display value, independent of emitted audio. */
export type SsnnTelemetryFrame = {
    activity: ArrayLike<number>;
    spikes: readonly number[];
};

export function readNetworkSelection(frame: SsnnTelemetryFrame | null, layer: number, neuron?: number) {
    if (!frame) return { activity: 0, spikes: 0 };

    const first = layer * SSNN_NEURONS_PER_LAYER + (neuron ?? 0);
    const count = neuron === undefined ? SSNN_NEURONS_PER_LAYER : 1;
    const last = first + count;
    let intensity = 0;
    let spikes = 0;

    for (let index = first; index < last; index++) intensity += frame.activity[index] ?? 0;
    for (const index of frame.spikes) if (index >= first && index < last) spikes++;

    return { activity: intensity / count, spikes };
}

type Position = readonly [number, number, number];

/** The curves group layers for display. They do not represent measured synaptic connections. */
export const layerCurves = Array.from({ length: SSNN_LAYERS }, (_, layer) => {
    const side = layer < SSNN_LAYERS / 2 ? -1 : 1;
    const index = layer % 16;
    const span = index / 15;
    const reach = side * (1.65 + span * 3.8);
    const rise = Math.sin(index * 2.4 + side) * (1.65 - 0.65 * span);
    const depth = Math.cos(index * 1.86) * (0.75 + 0.9 * span);

    return [
        [0.13 * side, -0.2, 0],
        [side * (0.65 + span * 1.4), 0.18 - rise * 0.3, -depth * 0.25],
        [reach * 0.72, rise * 1.1 + 0.33 * Math.sin(index), depth * 0.8],
        [reach, rise, depth],
    ] satisfies Position[];
});

export function pointOnLayer(layer: number, t: number): Position {
    const [start, first, second, end] = layerCurves[layer];
    const s = 1 - t;
    const at = (axis: 0 | 1 | 2) => s * s * s * start[axis] + 3 * s * s * t * first[axis]
        + 3 * s * t * t * second[axis] + t * t * t * end[axis];
    return [at(0), at(1), at(2)];
}

export const neuronPositions = layerCurves.flatMap((_, layer) => (
    Array.from({ length: SSNN_NEURONS_PER_LAYER }, (_, neuron): Position => {
        const distance = neuron / (SSNN_NEURONS_PER_LAYER - 1);
        const [x, y, z] = pointOnLayer(layer, 0.34 + distance * 0.66);
        const spread = 0.045 + distance * 0.14;
        const angle = neuron * 2.399963 + layer * 0.5;
        return [x, y + Math.sin(angle) * spread, z + Math.cos(angle) * spread];
    })
));
