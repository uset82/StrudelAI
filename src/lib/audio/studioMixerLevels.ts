import { measurePcmLevel } from './pcmMeasurement';
import type { InstrumentType } from '../../types/sonic';
import type { StudioMixerSnapshot } from '../studio/mixerPlan';
import type { FohTapPoint } from '../dj/dj4Contracts';

const buffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();
const lastSampleAt = new WeakMap<AnalyserNode, number>();

/** CH3.01: every labeled reading carries where, over what window, how old, and how complete it is. */
export type MeterReadingStatus = 'measured' | 'silent' | 'missing_observation';
export type MeterMeasurementPoint =
    | FohTapPoint
    | 'internal_mix'
    | 'master_post_limiter'
    | 'code_orbit'
    | 'code_stem';

/**
 * CH3.02: the four canonical measurement points. Every reading carries one of these labels;
 * later mastering is never merged into technical scoring.
 */
export const CH3_MEASUREMENT_POINTS = [
    'internal_mix',
    'master_post_limiter',
    'speaker_output_timing',
    'decoded_capture',
] as const;
export type Ch3MeasurementPoint = (typeof CH3_MEASUREMENT_POINTS)[number];

export const MEASUREMENT_POINT_DESCRIPTIONS: Record<Ch3MeasurementPoint, string> = {
    internal_mix: 'Pre-limiter Code/DJ internal mix and stems; useful for balance, never for audience loudness.',
    master_post_limiter: 'Live stereo master after the -1 dBFS brickwall limiter; the technical scoring reference.',
    speaker_output_timing: 'Speaker-clock timing and underrun/rest classification; separates hardware stalls from musical rests.',
    decoded_capture: 'Decoded WAV recording of the audience master; checked against live master, never replaced by later mastering.',
};

export function isCh3MeasurementPoint(value: unknown): value is Ch3MeasurementPoint {
    return typeof value === 'string' && (CH3_MEASUREMENT_POINTS as readonly string[]).includes(value);
}

export interface MeterReadingMetadata {
    measurementPoint: MeterMeasurementPoint;
    /** Time window spanned by the PCM sample buffer, in seconds. */
    windowSec: number;
    /** Age of the newest valid sample in milliseconds; null when no sample was ever read. */
    ageMs: number | null;
    /** Fraction (0..1) of expected taps/samples with valid audio frames. */
    coverageRatio: number;
    /** Number of taps with valid, finite samples. */
    sampleCount: number;
    /** Number of taps expected for this reading. */
    expectedSamples: number;
    /** Distinguishes a missing observation from a valid silent channel. */
    status: MeterReadingStatus;
    /** Missing/failed taps or sample tokens; never conflated with silent channels. */
    missingSamples: string[];
    /** Valid taps whose samples are all zero (intentional rest or muted channel). */
    silentChannels: string[];
}

export interface LabeledLevelReading {
    /** null for a missing observation; never 0. */
    peakDbfs: number | null;
    /** null for a missing observation; never 0. */
    rmsDbfs: number | null;
    meta: MeterReadingMetadata;
}

export interface LabeledTapSnapshot {
    master: LabeledLevelReading;
    tracks: Partial<Record<InstrumentType, LabeledLevelReading>>;
    meta: MeterReadingMetadata;
}

const METER_TRACKS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;

function clockNow(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function emptyReading(measurementPoint: MeterMeasurementPoint, expectedSamples: number, missingSamples: string[], windowSec = 0): LabeledLevelReading {
    return {
        peakDbfs: null,
        rmsDbfs: null,
        meta: {
            measurementPoint,
            windowSec,
            ageMs: null,
            coverageRatio: 0,
            sampleCount: 0,
            expectedSamples,
            status: 'missing_observation',
            missingSamples,
            silentChannels: [],
        },
    };
}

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

/**
 * CH3.01: same sampling path as `sampleMeterTaps`, but returns a labeled reading even when
 * taps are missing or silent. A missing tap is `status: "missing_observation"` with null
 * levels; a running tap with zero samples is `status: "silent"` with real -120 dBFS levels.
 */
export function sampleMeterTapsLabeled(
    taps: readonly AnalyserNode[] | undefined,
    measurementPoint: MeterMeasurementPoint = 'internal_mix',
    channelNames?: readonly string[],
): LabeledLevelReading {
    const expected = taps?.length ?? 0;
    const names = channelNames ?? taps?.map((_, i) => `channel_${i}`) ?? [];
    if (!taps?.length) return emptyReading(measurementPoint, expected, ['tap:missing']);
    const suspended = taps.filter(tap => tap.context.state !== 'running');
    if (suspended.length) {
        return emptyReading(measurementPoint, expected, suspended.map((_, i) => `tap:suspended:${i}`));
    }
    const channels = taps.map(tap => {
        let data = buffers.get(tap);
        if (!data || data.length !== tap.fftSize) {
            data = new Float32Array(tap.fftSize);
            buffers.set(tap, data);
        }
        tap.getFloatTimeDomainData(data);
        return data;
    });
    if (channels.some(channel => channel.some(sample => !Number.isFinite(sample)))) {
        return emptyReading(measurementPoint, expected, ['tap:non_finite'], channels[0].length / Math.max(1, taps[0].context.sampleRate));
    }
    const now = clockNow();
    for (const tap of taps) lastSampleAt.set(tap, now);
    const newest = Math.max(...taps.map(tap => lastSampleAt.get(tap) ?? now));
    const level = measurePcmLevel(channels);
    const silentChannels = channels
        .map((channel, i) => channel.every(sample => sample === 0) ? (names[i] ?? `channel_${i}`) : null)
        .filter((name): name is string => name !== null);
    const windowSec = channels[0].length / Math.max(1, taps[0].context.sampleRate);
    return {
        peakDbfs: level.peakDbfs,
        rmsDbfs: level.rmsDbfs,
        meta: {
            measurementPoint,
            windowSec,
            ageMs: Math.max(0, Math.round(now - newest)),
            coverageRatio: 1,
            sampleCount: channels.length,
            expectedSamples: expected,
            status: silentChannels.length === channels.length ? 'silent' : 'measured',
            missingSamples: [],
            silentChannels,
        },
    };
}

export function snapshotTapLevels(master: readonly AnalyserNode[] | undefined,
    stemTaps: (track: InstrumentType) => readonly AnalyserNode[] | undefined): StudioMixerSnapshot['levels'] {
    const mix = sampleMeterTaps(master);
    if (!mix) return;
    const db = ({ peakDbfs, rmsDbfs }: NonNullable<ReturnType<typeof sampleMeterTaps>>) => ({ peakDbfs, rmsDbfs });
    const tracks: NonNullable<StudioMixerSnapshot['levels']>['tracks'] = {};
    for (const id of METER_TRACKS) {
        const measured = sampleMeterTaps(stemTaps(id));
        if (measured) tracks[id] = db(measured);
    }
    return { master: db(mix), ...(Object.keys(tracks).length ? { tracks } : {}) };
}

/**
 * CH3.01: labeled snapshot of the master and all five stems. Coverage counts how many of
 * the six expected readings were valid; absent stems are listed in `missingSamples` and
 * never reported as silent channels.
 */
export function snapshotTapLevelsLabeled(
    master: readonly AnalyserNode[] | undefined,
    stemTaps: (track: InstrumentType) => readonly AnalyserNode[] | undefined,
    measurementPoint: MeterMeasurementPoint = 'internal_mix',
): LabeledTapSnapshot {
    const masterReading = sampleMeterTapsLabeled(master, measurementPoint, ['left', 'right']);
    const tracks: Partial<Record<InstrumentType, LabeledLevelReading>> = {};
    const missingSamples = [...masterReading.meta.missingSamples.map((s) => `master:${s}`)];
    const silentChannels = masterReading.meta.silentChannels.map((s) => `master:${s}`);
    let valid = masterReading.meta.status === 'missing_observation' ? 0 : 1;
    for (const id of METER_TRACKS) {
        const reading = sampleMeterTapsLabeled(stemTaps(id), measurementPoint, ['left', 'right']);
        if (reading.meta.status === 'missing_observation') {
            missingSamples.push(`track:${id}:${reading.meta.missingSamples.join(',') || 'missing'}`);
        } else {
            tracks[id] = reading;
            valid++;
            for (const channel of reading.meta.silentChannels) silentChannels.push(`track:${id}:${channel}`);
        }
    }
    const expected = METER_TRACKS.length + 1;
    const status: MeterReadingStatus = valid === 0 ? 'missing_observation' : silentChannels.length === valid * 2 ? 'silent' : 'measured';
    const newest = [masterReading.meta.ageMs, ...Object.values(tracks).map((r) => r.meta.ageMs)]
        .filter((age): age is number => age !== null);
    const windowSec = Math.max(masterReading.meta.windowSec, ...Object.values(tracks).map((r) => r.meta.windowSec));
    return {
        master: masterReading,
        tracks,
        meta: {
            measurementPoint,
            windowSec,
            ageMs: newest.length ? Math.min(...newest) : null,
            coverageRatio: Math.round((valid / expected) * 1000) / 1000,
            sampleCount: valid,
            expectedSamples: expected,
            status,
            missingSamples,
            silentChannels,
        },
    };
}
