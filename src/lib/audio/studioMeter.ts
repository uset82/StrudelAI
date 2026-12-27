import * as superdough from 'superdough';
import type { InstrumentType } from '@/types/sonic';
import type { SpeakerHealthReport } from '@/lib/dj/dj4Contracts';
import {
    sampleMeterTaps,
    sampleMeterTapsLabeled,
    snapshotTapLevels,
    snapshotTapLevelsLabeled,
    type LabeledLevelReading,
    type LabeledTapSnapshot,
    type MeterMeasurementPoint,
    type Ch3MeasurementPoint,
} from './studioMixerLevels';

export const STUDIO_ORBITS: Record<InstrumentType, number> = {
    drums: 11,
    bass: 12,
    melody: 13,
    voice: 14,
    fx: 15,
};

type StudioOutputAdapter = {
    getStudioAudioOutput?: () => GainNode;
    peekStudioAudioOutput?: () => GainNode | null;
    getStudioOrbitOutput?: (orbit: number) => GainNode | null;
};

const outputAdapter: StudioOutputAdapter = superdough;
const stereoTaps = new WeakMap<AnalyserNode, readonly [AnalyserNode, AnalyserNode]>();
const outputTaps = new WeakMap<AudioNode, AnalyserNode>();
const limitedOutputs = new WeakMap<GainNode, { compressor: DynamicsCompressorNode; clipper: WaveShaperNode; output: GainNode }>();
const postBusOutputs = new WeakMap<GainNode, AudioNode>();

/** Hard ceiling strictly below -1.0 dBFS (-1.08 dBFS ≈ 0.8831 linear) so even hot gain(5) signals never exceed -1 dBFS. */
export const MASTER_LIMITER_CEILING_LINEAR = Math.pow(10, -1.08 / 20);

export function createBrickwallShaperCurve(ceiling = MASTER_LIMITER_CEILING_LINEAR, samples = 4096): Float32Array<ArrayBuffer> {
    const curve = new Float32Array(new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT));
    const kneeStart = ceiling * 0.88;
    const kneeSpan = Math.max(1e-4, ceiling - kneeStart);
    for (let i = 0; i < samples; i++) {
        const x = (i * 2) / (samples - 1) - 1;
        const abs = Math.abs(x);
        let y: number;
        if (abs <= kneeStart) {
            y = abs;
        } else {
            // Smooth asymptotic saturation strictly bounded by `ceiling`.
            const excess = (abs - kneeStart) / kneeSpan;
            y = kneeStart + kneeSpan * Math.tanh(excess);
        }
        curve[i] = Math.sign(x) * Math.min(ceiling, y);
    }
    return curve;
}

/**
 * Lazily insert a brickwall -1 dBFS master limiter between Superdough's master GainNode
 * and AudioContext.destination. Never creates an AudioContext on cold load.
 */
export function ensureStudioMasterLimiter(source: GainNode | null = peekStudioMasterOutput()): GainNode | null {
    if (!source || source.context.state === 'closed') return null;
    const existing = limitedOutputs.get(source);
    if (existing) return existing.output;

    const ctx = source.context;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -2.2;
    compressor.knee.value = 1.5;
    compressor.ratio.value = 20;
    compressor.attack.value = 0.001;
    compressor.release.value = 0.06;

    const clipper = ctx.createWaveShaper();
    clipper.curve = createBrickwallShaperCurve(MASTER_LIMITER_CEILING_LINEAR);
    clipper.oversample = 'none';

    const output = ctx.createGain();
    output.gain.value = 1;

    try {
        source.disconnect(ctx.destination);
    } catch {
        // Already disconnected or running under a custom bus.
    }
    source.connect(compressor);
    compressor.connect(clipper);
    clipper.connect(output);
    output.connect(ctx.destination);

    limitedOutputs.set(source, { compressor, clipper, output });
    return output;
}

/** Register an alternate post-limiter bus output (e.g. WorkstationMasterBus) for unified metering and recording. */
export function registerStudioPostMasterNode(source: GainNode, postNode: AudioNode): void {
    const existing = limitedOutputs.get(source);
    if (existing) {
        try { source.disconnect(existing.compressor); } catch { /* ignore */ }
        try { existing.output.disconnect(); } catch { /* ignore */ }
        limitedOutputs.delete(source);
    }
    postBusOutputs.set(source, postNode);
}

export function getStudioMasterOutput() {
    if (typeof window === 'undefined') return null;
    return outputAdapter.getStudioAudioOutput?.() ?? null;
}

/** Read-only master tap that never initializes an AudioContext before user unlock. */
export function peekStudioMasterOutput() {
    if (typeof window === 'undefined') return null;
    if (typeof outputAdapter.peekStudioAudioOutput === 'function') {
        return outputAdapter.peekStudioAudioOutput();
    }
    return null;
}

export function getStudioOrbitOutput(orbit: number) {
    if (typeof window === 'undefined') return null;
    return outputAdapter.getStudioOrbitOutput?.(orbit) ?? null;
}

export function getStudioStemOutput(track: InstrumentType) {
    return getStudioOrbitOutput(STUDIO_ORBITS[track]);
}

function createAnalyser(context: BaseAudioContext) {
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0.5;
    analyser.minDecibels = -90;
    analyser.maxDecibels = 0;
    return analyser;
}

export function getOutputAnalyser(source: AudioNode) {
    const existing = outputTaps.get(source);
    if (existing) return existing;
    const ctx = source.context;
    const analyser = createAnalyser(ctx);
    const splitter = ctx.createChannelSplitter(2);
    const left = createAnalyser(ctx);
    const right = createAnalyser(ctx);
    source.connect(analyser);
    source.connect(splitter);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    stereoTaps.set(analyser, [left, right]);
    outputTaps.set(source, analyser);
    return analyser;
}

export function getStudioMasterAnalyser() {
    const source = peekStudioMasterOutput();
    if (!source || source.context.state === 'closed') return null;
    const postBus = postBusOutputs.get(source);
    if (postBus) return getOutputAnalyser(postBus);
    const limited = ensureStudioMasterLimiter(source);
    return getOutputAnalyser(limited ?? source);
}

export function getMeterChannels(analyser: AnalyserNode): readonly AnalyserNode[] {
    return stereoTaps.get(analyser) ?? [analyser];
}

export function readStudioOrbitLevel(orbit: number) {
    const source = getStudioOrbitOutput(orbit);
    if (!source || source.context.state !== 'running') return null;
    return sampleMeterTaps(getMeterChannels(getOutputAnalyser(source))) ?? null;
}

export function readStudioStemLevel(track: InstrumentType) {
    return readStudioOrbitLevel(STUDIO_ORBITS[track]);
}

/** Deferred snapshot read of the live master and any already-attached post-effects stems. */
export function readStudioMixerLevels(master: AnalyserNode | null) {
    return snapshotTapLevels(master ? stereoTaps.get(master) : undefined, track => {
        const source = getStudioStemOutput(track);
        const tap = source && outputTaps.get(source);
        return tap ? stereoTaps.get(tap) : undefined;
    });
}

/** CH3.01: labeled orbit reading with measurement point, window, age and coverage. */
export function readStudioOrbitLevelLabeled(orbit: number): LabeledLevelReading {
    const source = getStudioOrbitOutput(orbit);
    if (!source || source.context.state !== 'running') return sampleMeterTapsLabeled(undefined, 'code_orbit');
    return sampleMeterTapsLabeled(getMeterChannels(getOutputAnalyser(source)), 'code_orbit', ['left', 'right']);
}

/** CH3.01: labeled stem reading with measurement point, window, age and coverage. */
export function readStudioStemLevelLabeled(track: InstrumentType): LabeledLevelReading {
    return readStudioOrbitLevelLabeled(STUDIO_ORBITS[track]);
}

/**
 * CH3.01: labeled snapshot of the live master and attached stems. Pass
 * `measurementPoint: 'master_post_limiter'` when reading the post-limiter tap.
 */
export function readStudioMixerLevelsLabeled(
    master: AnalyserNode | null,
    measurementPoint: MeterMeasurementPoint = 'internal_mix',
): LabeledTapSnapshot {
    return snapshotTapLevelsLabeled(master ? stereoTaps.get(master) : undefined, track => {
        const source = getStudioStemOutput(track);
        const tap = source && outputTaps.get(source);
        return tap ? stereoTaps.get(tap) : undefined;
    }, measurementPoint);
}

/** CH3.02: label a speaker-clock health report without altering the frozen SpeakerHealthReport shape. */
export function labelSpeakerHealth(report: SpeakerHealthReport): SpeakerHealthReport & { measurementPoint: 'speaker_output_timing' } {
    return { ...report, measurementPoint: 'speaker_output_timing' };
}

/** CH3.02: a distinct bucket for each of the four measurement points; never merges later mastering into scoring. */
export function separateMeasurementPoints<T extends { measurementPoint?: unknown }>(
    readings: readonly T[],
): Record<Ch3MeasurementPoint, T[]> {
    const buckets: Record<Ch3MeasurementPoint, T[]> = {
        internal_mix: [],
        master_post_limiter: [],
        speaker_output_timing: [],
        decoded_capture: [],
    };
    for (const reading of readings) {
        if (reading.measurementPoint === 'internal_mix') buckets.internal_mix.push(reading);
        else if (reading.measurementPoint === 'master_post_limiter') buckets.master_post_limiter.push(reading);
        else if (reading.measurementPoint === 'speaker_output_timing') buckets.speaker_output_timing.push(reading);
        else if (reading.measurementPoint === 'decoded_capture') buckets.decoded_capture.push(reading);
    }
    return buckets;
}
