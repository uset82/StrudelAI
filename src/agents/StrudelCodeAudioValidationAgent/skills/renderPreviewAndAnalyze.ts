import { measurePcmLevel, measurePcmSpectrum, type PcmCapture } from '@/lib/audio/pcmMeasurement';
import type { AudioAnalysisResult, ParsedStrudelIntent } from '../types';

const NOTE_NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];

export function hzToNoteName(hz: number): string {
    if (!Number.isFinite(hz) || hz <= 0) return 'unknown';
    const midi = Math.round(12 * Math.log2(hz / 440)) + 69;
    const octave = Math.floor(midi / 12) - 1;
    return `${NOTE_NAMES[(midi % 12 + 12) % 12]}${octave}`;
}

function detectOnsets({ channels, sampleRate }: PcmCapture, peakDbfs: number) {
    const frames = channels[0].length;
    const windowSize = Math.round(sampleRate / 100);
    let previousDbfs = -120;
    for (let start = 0; start + windowSize <= frames; start += windowSize) {
        const level = measurePcmLevel(channels.map((channel) => channel.subarray(start, start + windowSize))).rmsDbfs;
        if (level > -65 && level > peakDbfs - 30 && level - previousDbfs > 10) return true;
        previousDbfs = level;
    }
    return false;
}

async function detectFirstPitch({ channels, sampleRate }: PcmCapture) {
    try {
        const { default: pitchfinder } = await import('pitchfinder');
        const detect = pitchfinder.AMDF({ sampleRate });
        const frames = Math.round(sampleRate * 0.065);
        const stride = Math.round(sampleRate * 0.02);
        for (let start = 0; start + frames <= channels[0].length; start += stride) {
            for (const channel of channels) {
                const chunk = channel.subarray(start, start + frames);
                if (measurePcmLevel([chunk]).rmsDbfs < -48) continue;
                const hz = detect(chunk);
                if (hz !== null && Number.isFinite(hz) && hz > 0) return hz;
            }
        }
    } catch {
        // Pitch detection is optional. The measured PCM levels remain available.
    }
    return null;
}

// The caller supplies PCM from the requested preview's actual render or tap.
// A server-side code review cannot infer detected notes or levels from text.
export async function renderPreviewAndAnalyze(
    code: string,
    parsed: ParsedStrudelIntent,
    durationBars = 2,
    capture?: PcmCapture | null,
): Promise<AudioAnalysisResult> {
    // Kept for the validator's existing call signature. Measurements are
    // determined by the captured audio and its audio-clocked duration.
    void code;
    void durationBars;
    if (!capture || !Number.isFinite(capture.sampleRate) || capture.sampleRate <= 0 || !capture.channels[0]?.length) {
        return {
            captured: false, detectedNotes: [], fundamentalHz: null,
            frequencyProfile: null, hasOnsets: false, detectedBpm: null,
        };
    }

    const { rms, rmsDbfs, peakDbfs } = measurePcmLevel(capture.channels);
    const spectrum = measurePcmSpectrum(capture);
    const fundamentalHz = parsed.hasPitchedPattern ? await detectFirstPitch(capture) : null;
    return {
        captured: true,
        detectedNotes: fundamentalHz === null ? [] : [hzToNoteName(fundamentalHz)],
        fundamentalHz,
        frequencyProfile: { rms, rmsDbfs, peakDbfs, ...spectrum },
        hasOnsets: detectOnsets(capture, peakDbfs),
        detectedBpm: null,
    };
}
