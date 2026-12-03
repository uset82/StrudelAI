import { SSNN_NEURONS_PER_LAYER, SSNN_TOTAL_NEURONS, type SSNNEngine } from './engine';

export type NeuronSample = { voltage: number; threshold: number; fired: boolean };
export type NeuronTrace = { index: number; samples: NeuronSample[] };
export type NeuralTick = {
    spikes: number[];
    strengths: Float32Array;
    visualSpikes: Float32Array;
    observation?: NeuronTrace;
};

/** Visual intensity is the engine's decaying display value, independent of emitted audio. */
export type SsnnTelemetryFrame = {
    activity: ArrayLike<number>;
    spikes: readonly number[];
    trace?: NeuronTrace;
};

export function stepNeuralTick(engine: SSNNEngine, spectrum?: Float32Array, observedNeuron = -1): NeuralTick {
    const { updateRate, balanceTh } = engine.getState();
    const steps = Math.max(1, Math.min(8, Math.round(updateRate)));
    const spikes: number[] = [];
    const strengths = new Float32Array(SSNN_TOTAL_NEURONS);
    const observing = Number.isInteger(observedNeuron) && observedNeuron >= 0 && observedNeuron < SSNN_TOTAL_NEURONS;
    const observation: NeuronTrace | undefined = observing ? { index: observedNeuron, samples: [] } : undefined;
    for (let step = 0; step < steps; step++) {
        for (const index of engine.step(spectrum, observedNeuron)) {
            spikes.push(index);
            strengths[index] = Math.max(strengths[index], engine.spikeStrengths[index]);
        }
        observation?.samples.push({
            voltage: engine.observedPotential,
            threshold: balanceTh,
            fired: engine.spikes[observedNeuron] === 1,
        });
    }
    return { spikes, strengths, visualSpikes: engine.visualSpikes, observation };
}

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

export const specimenPath = '/models/ssnn/neural-specimen';
export type SpecimenAnchors = {
    points: Position[];
    uv: Array<readonly [number, number]>;
    camera: { position: Position; target: Position; width: number; height: number };
};

export function isSpecimenAnchors(value: unknown): value is SpecimenAnchors {
    if (typeof value !== 'object' || value === null) return false;
    const { points, uv, camera } = value as SpecimenAnchors;
    const isVector = (point: unknown, size: number) =>
        Array.isArray(point) && point.length === size && point.every(Number.isFinite);
    return Array.isArray(points) && points.length === SSNN_TOTAL_NEURONS && points.every(point => isVector(point, 3))
        && Array.isArray(uv) && uv.length === SSNN_TOTAL_NEURONS && uv.every(point => isVector(point, 2))
        && Boolean(camera && isVector(camera.position, 3) && isVector(camera.target, 3)
            && Number.isFinite(camera.width) && camera.width > 0 && Number.isFinite(camera.height) && camera.height > 0);
}
