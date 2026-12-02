import * as superdough from 'superdough';
import type { InstrumentType } from '@/types/sonic';
import { sampleMeterTaps, snapshotTapLevels } from './studioMixerLevels';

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
const outputTaps = new WeakMap<GainNode, AnalyserNode>();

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

export function getStudioStemOutput(track: InstrumentType) {
    if (typeof window === 'undefined') return null;
    return outputAdapter.getStudioOrbitOutput?.(STUDIO_ORBITS[track]) ?? null;
}

function createAnalyser(context: BaseAudioContext) {
    const analyser = context.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0.5;
    analyser.minDecibels = -90;
    analyser.maxDecibels = 0;
    return analyser;
}

function getOutputAnalyser(source: GainNode) {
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
    return source && source.context.state !== 'closed' ? getOutputAnalyser(source) : null;
}

export function getMeterChannels(analyser: AnalyserNode): readonly AnalyserNode[] {
    return stereoTaps.get(analyser) ?? [analyser];
}

export function readStudioStemLevel(track: InstrumentType) {
    const source = getStudioStemOutput(track);
    if (!source || source.context.state !== 'running') return null;
    return sampleMeterTaps(getMeterChannels(getOutputAnalyser(source))) ?? null;
}

/** Deferred snapshot read of the live master and any already-attached post-effects stems. */
export function readStudioMixerLevels(master: AnalyserNode | null) {
    return snapshotTapLevels(master ? stereoTaps.get(master) : undefined, track => {
        const source = getStudioStemOutput(track);
        const tap = source && outputTaps.get(source);
        return tap ? stereoTaps.get(tap) : undefined;
    });
}
