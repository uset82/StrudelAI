import { decodeWavCapture, measurePcmLevel, measurePcmQa, measurePcmSpectrum, pcmToWav, type PcmCapture, type PcmQaReading } from './pcmMeasurement';
import { captureStudioAudio, downloadStudioAudio } from './studioCapture';
import { STUDIO_SOUNDS, STUDIO_SOUND_DEMOS, type StudioSoundId } from './studioSoundCatalog';
import type { TrackMap } from '@/lib/music/genreTemplates';
import type { MeterReadingMetadata } from './studioMixerLevels';

async function playFixture(bpm: number, tracks: Partial<TrackMap>) {
    const { updateStrudel } = await import('@/lib/strudel/engine');
    const roles = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
    const [drums, bass, melody, voice, fx] = roles.map((id) => ({
        id, name: id, pattern: tracks[id] ? `expr:${tracks[id]}` : '', muted: false, volume: 1,
    }));
    await updateStrudel({ bpm, scale: 'E minor', isPlaying: true, tracks: { drums, bass, melody, voice, fx } });
}

/** CH3.02/CH3.08: a decoded recording reading with its own measurement point and metadata. */
export interface DecodedCaptureReading extends PcmQaReading {
    measurementPoint: 'decoded_capture';
    meta: MeterReadingMetadata;
    spectrum: ReturnType<typeof measurePcmSpectrum>;
}

export interface DualPointComparison {
    measurementPoints: ['master_post_limiter', 'decoded_capture'];
    liveMaster: PcmQaReading & { measurementPoint: 'master_post_limiter'; meta: MeterReadingMetadata };
    decodedCapture: DecodedCaptureReading;
    deltas: {
        levelDb: number;
        peakDb: number;
        truePeakDb: number;
        clippedSamples: number;
        clicks: number;
        pumpingDb: number | null;
    };
    checks: {
        masterPeakWithinCeiling: boolean;
        decodedPeakWithinCeiling: boolean;
        noClipping: boolean;
        levelMatch: boolean;
        peakMatch: boolean;
        noExtraClicks: boolean;
    };
    passed: boolean;
    note: string;
}

function captureMeta(sampleRate: number, frames: number, channels: number, status: MeterReadingMetadata['status']): MeterReadingMetadata {
    return {
        measurementPoint: 'decoded_capture',
        windowSec: sampleRate > 0 ? Number((frames / sampleRate).toFixed(3)) : 0,
        ageMs: null,
        coverageRatio: status === 'missing_observation' ? 0 : 1,
        sampleCount: status === 'missing_observation' ? 0 : channels,
        expectedSamples: channels,
        status,
        missingSamples: status === 'missing_observation' ? ['capture:unavailable'] : [],
        silentChannels: [],
    };
}

/** CH3.08: compare live master post-limiter against the decoded WAV recording on one scale. */
export function compareDualPoint(
    liveMaster: PcmCapture,
    decoded: PcmCapture | ArrayBuffer | Uint8Array,
    options: { ceilingDbfs?: number; maxLevelDeltaDb?: number; maxPeakDeltaDb?: number } = {},
): DualPointComparison {
    const ceiling = options.ceilingDbfs ?? -1.0;
    const maxLevelDelta = options.maxLevelDeltaDb ?? 1.0;
    const maxPeakDelta = options.maxPeakDeltaDb ?? 1.0;
    const decodedCapture: PcmCapture = typeof decoded === 'object' && decoded !== null && 'channels' in decoded && 'sampleRate' in decoded
        ? decoded as PcmCapture
        : decodeWavCapture(decoded as ArrayBuffer | Uint8Array);
    const live = measurePcmQa(liveMaster);
    const decodedQa = measurePcmQa(decodedCapture);
    const deltas = {
        levelDb: Number((decodedQa.rmsDbfs - live.rmsDbfs).toFixed(2)),
        peakDb: Number((decodedQa.peakDbfs - live.peakDbfs).toFixed(2)),
        truePeakDb: Number((decodedQa.approximateTruePeakDbfs - live.approximateTruePeakDbfs).toFixed(2)),
        clippedSamples: decodedQa.clippedSamples - live.clippedSamples,
        clicks: decodedQa.clickCount - live.clickCount,
        pumpingDb: live.pumpingDb !== null && decodedQa.pumpingDb !== null
            ? Number((decodedQa.pumpingDb - live.pumpingDb).toFixed(1))
            : null,
    };
    const checks = {
        masterPeakWithinCeiling: live.approximateTruePeakDbfs <= ceiling,
        decodedPeakWithinCeiling: decodedQa.approximateTruePeakDbfs <= ceiling,
        noClipping: live.clippedSamples === 0 && decodedQa.clippedSamples === 0,
        levelMatch: Math.abs(deltas.levelDb) <= maxLevelDelta,
        peakMatch: Math.abs(deltas.peakDb) <= maxPeakDelta,
        noExtraClicks: decodedQa.clickCount <= live.clickCount,
    };
    return {
        measurementPoints: ['master_post_limiter', 'decoded_capture'],
        liveMaster: {
            ...live,
            measurementPoint: 'master_post_limiter',
            meta: {
                measurementPoint: 'master_post_limiter',
                windowSec: live.sampleRate > 0 ? Number((live.frames / live.sampleRate).toFixed(3)) : 0,
                ageMs: null,
                coverageRatio: 1,
                sampleCount: live.channels,
                expectedSamples: live.channels,
                status: 'measured',
                missingSamples: [],
                silentChannels: [],
            },
        },
        decodedCapture: {
            ...decodedQa,
            measurementPoint: 'decoded_capture',
            meta: captureMeta(decodedCapture.sampleRate, decodedQa.frames, decodedQa.channels, 'measured'),
            spectrum: measurePcmSpectrum(decodedCapture),
        },
        deltas,
        checks,
        passed: Object.values(checks).every(Boolean),
        note: 'True peak is a 4x linearly oversampled estimate, not ITU-R BS.1770-4 gated true peak. Later mastering stays out of technical scoring.',
    };
}

const studioAudioQa = {
    capture: captureStudioAudio,
    download: downloadStudioAudio,
    wav: pcmToWav,
    playFixture,
    audition(id: StudioSoundId) {
        return playFixture(120, { [STUDIO_SOUNDS[id].role]: STUDIO_SOUND_DEMOS[id] });
    },
    async report(...args: Parameters<typeof captureStudioAudio>) {
        const captures = await captureStudioAudio(...args);
        return Object.fromEntries(Object.entries(captures).map(([name, capture]) => [
            name,
            capture ? {
                status: 'measured',
                sampleRate: capture.sampleRate,
                frames: capture.channels[0].length,
                ...measurePcmLevel(capture.channels),
                ...measurePcmSpectrum(capture),
            } : { status: 'unavailable' },
        ]));
    },
    /** CH3.02: decoded-capture readings with measurement point, window, age and coverage. */
    async reportLabeled(...args: Parameters<typeof captureStudioAudio>) {
        const captures = await captureStudioAudio(...args);
        return Object.fromEntries(Object.entries(captures).map(([name, capture]) => [
            name,
            capture ? {
                measurementPoint: 'decoded_capture' as const,
                status: 'measured' as const,
                ...measurePcmQa(capture),
                meta: captureMeta(capture.sampleRate, capture.channels[0].length, capture.channels.length, 'measured'),
                spectrum: measurePcmSpectrum(capture),
            } : {
                measurementPoint: 'decoded_capture' as const,
                status: 'missing_observation' as const,
                meta: captureMeta(0, 0, 0, 'missing_observation'),
            },
        ]));
    },
    compareDualPoint,
};

declare global {
    interface Window {
        aetherAudioQA?: typeof studioAudioQa;
    }
}

export function attachStudioAudioQa() {
    window.aetherAudioQA = studioAudioQa;
}
