import { measurePcmLevel } from './pcmMeasurement';
import type { InstrumentType } from '../../types/sonic';
import type { StudioMixerSnapshot } from '../studio/mixerPlan';

const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

/** Samples existing taps only: never constructs an analyser or starts an AudioContext. */
export function sampleMeterTaps(taps?: readonly AnalyserNode[]) {
    if (!taps?.length || taps.some(tap => tap.context.state !== 'running')) return;
    const channels = taps.map(tap => {
        let data = buffers.get(tap);
        if (!data || data.length !== tap.fftSize) {
            data = new Float32Array(tap.fftSize);
            buffers.set(tap, data);
        }
        tap.getFloatTimeDomainData(data);
        return data;
    });
    if (channels.some(channel => channel.some(sample => !Number.isFinite(sample)))) return;
    return measurePcmLevel(channels);
}

export function snapshotTapLevels(master: readonly AnalyserNode[] | undefined,
    stemTaps: (track: InstrumentType) => readonly AnalyserNode[] | undefined): StudioMixerSnapshot['levels'] {
    const mix = sampleMeterTaps(master);
    if (!mix) return;
    const db = ({ peakDbfs, rmsDbfs }: NonNullable<ReturnType<typeof sampleMeterTaps>>) => ({ peakDbfs, rmsDbfs });
    const tracks: NonNullable<StudioMixerSnapshot['levels']>['tracks'] = {};
    for (const id of ['drums', 'bass', 'melody', 'voice', 'fx'] as const) {
        const measured = sampleMeterTaps(stemTaps(id));
        if (measured) tracks[id] = db(measured);
    }
    return { master: db(mix), ...(Object.keys(tracks).length ? { tracks } : {}) };
}
