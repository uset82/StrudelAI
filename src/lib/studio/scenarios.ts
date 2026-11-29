import { z } from 'zod';
import type { SonicSessionState, TrackState } from '../../types/sonic';
import { measurePcmLevel, measurePcmSpectrum } from '../audio/pcmMeasurement';
import { planDjTransition, type DjTransitionTimeline } from '../dj/transition';
import { buildStudioDjSetPlan } from './djSetPlan';
import { applyStudioMixerOperations, mixerPlanSchema } from './mixerPlan';
import { planStudioDjTransition } from './transitionPlan';

export const studioScenarioIdSchema = z.enum(['bass-edit-undo', 'mixer-edit-undo', 'dj-set-plan', 'dj-phrase-timing', 'pcm-calibration']);
export type StudioScenarioId = z.infer<typeof studioScenarioIdSchema>;
const catalog: Record<StudioScenarioId, { description: string; coverage: string[] }> = {
    'bass-edit-undo': {
        description: 'Validate, stage, apply and undo a bass edit in a disposable project.',
        coverage: ['Strudel validation', 'track scope', 'undo'],
    },
    'mixer-edit-undo': {
        description: 'Apply and reverse bounded controls without starting playback or editing the five parts.',
        coverage: ['mixer state', 'transport isolation', 'inverse edit'],
    },
    'dj-set-plan': {
        description: 'Prepare a set from two bundled CC0 tracks without loading media or operating decks.',
        coverage: ['catalog metadata', 'set planning', 'confirmation boundary'],
    },
    'dj-phrase-timing': {
        description: 'Plan an eight-bar transition on fixed deck clocks, then reject unaligned decks.',
        coverage: ['next-bar timing', 'phrase duration', 'mismatched grids'],
    },
    'pcm-calibration': {
        description: 'Measure a synthetic 1 kHz tone and silence in memory, without opening an audio device.',
        coverage: ['peak and RMS dBFS', 'FFT peak frequency', 'silence'],
    },
};

export function listStudioScenarios() {
    return studioScenarioIdSchema.options.map((scenarioId) => ({
        scenarioId, scenarioVersion: 1 as const, description: catalog[scenarioId].description,
        coverage: [...catalog[scenarioId].coverage], browserAudio: 'not_tested' as const,
    }));
}

type Metrics = Record<string, number | null>;
type Check = (condition: boolean, label: string) => void;
type BassFixture = () => { checks: readonly string[] } | null;
export type StudioScenarioReport = {
    scenarioId: StudioScenarioId; scenarioVersion: 1; projectVersion: 1;
    status: 'passed' | 'failed'; checks: string[]; diagnostics: string[];
    audio: { status: 'skipped' | 'measured'; reason: string }; browserAudio: 'not_tested';
    metrics?: Metrics;
};

function runMixer(check: Check) {
    const track = (id: TrackState['id'], pattern: string): TrackState => ({ id, name: id, pattern, volume: 1, muted: false });
    const state: SonicSessionState = {
        bpm: 120, isPlaying: false, scale: 'C minor', tracks: {
            drums: track('drums', 's("bd sd")'), bass: track('bass', 'note("c2")'),
            melody: track('melody', 'note("eb4")'), voice: track('voice', 's("sine")'), fx: track('fx', 's("noise")'),
        },
    };
    const before = JSON.stringify(state);
    const plan = mixerPlanSchema.parse({ version: 1, baseRevision: 0, operations: [
        { type: 'set_tempo', bpm: 126 }, { type: 'set_gain', trackId: 'bass', gain: 0.6 }, { type: 'set_mute', trackId: 'voice', muted: true },
    ] });
    const next = applyStudioMixerOperations(state, plan.operations);
    check(next.bpm === 126 && next.tracks.bass.volume === 0.6 && next.tracks.voice.muted, 'tempo, bass gain and voice mute applied');
    check(!next.isPlaying && Object.values(state.tracks).every(t => t.pattern === next.tracks[t.id].pattern), 'transport stays stopped and all five parts keep their source');
    check(JSON.stringify(state) === before, 'original session is immutable');
    const restored = applyStudioMixerOperations(next, [
        { type: 'set_tempo', bpm: state.bpm }, { type: 'set_gain', trackId: 'bass', gain: state.tracks.bass.volume },
        { type: 'set_mute', trackId: 'voice', muted: state.tracks.voice.muted },
    ]);
    check(JSON.stringify(restored) === before, 'inverse edits restore the complete mixer fixture');
}

function runSet(check: Check) {
    const fixture = { version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } } as const;
    const before = JSON.stringify(fixture);
    const result = buildStudioDjSetPlan(fixture);
    check(result.ok && result.tracks.A.id === fixture.decks.A && result.tracks.B.id === fixture.decks.B &&
        [result.tracks.A, result.tracks.B].every(t => t.license === 'CC0-1.0' && !('path' in t) && !('sourceFile' in t)),
    'two distinct CC0 fixture tracks resolve to catalog metadata only');
    if (result.ok) {
        const preview = planStudioDjTransition(result.plan.transition);
        check(preview.from === 'A' && preview.to === 'B' && preview.bars === 8 && preview.confirmationRequired && preview.playback === 'not_performed',
            'set describes an A-to-B transition requiring browser confirmation, with no playback');
    }
    check(!buildStudioDjSetPlan({ ...fixture, decks: { ...fixture.decks, B: 'unlisted' } }).ok, 'unlisted media is not accepted');
    check(JSON.stringify(fixture) === before, 'set planner leaves input fixture unchanged');
}

function runPhrase(check: Check): Metrics | undefined {
    const leader: DjTransitionTimeline = { playing: true, looping: false, bpm: 120, downbeatSec: 0, positionSec: 2.75, durationSec: 120, playbackRate: 1 };
    const follower = { ...leader, bpm: 128, playbackRate: 120 / 128, downbeatSec: 0.2, positionSec: 0.2 + 2.75 * (120 / 128) };
    const clock = { now: 6, crossfadeFraction: 0, leader, follower };
    const intent = { version: 1, from: 'A', bars: 8 } as const;
    const result = planDjTransition(intent, clock);
    check(result.ok, 'planner accepts rate-matched fixture decks');
    const offset = planDjTransition(intent, { ...clock, follower: { ...follower, positionSec: follower.positionSec + 0.1 } });
    check(!offset.ok && offset.code === 'phase_mismatch', 'planner refuses an off-beat follower');
    if (!result.ok) return;
    const { when, duration, end, leaderBar, followerBarAligned, startFraction, endFraction } = result.plan;
    check(when === 7.25 && leaderBar === 3 && followerBarAligned, 'starts on the next shared bar at clock 7.25 s');
    check(duration === 16 && end === 23.25 && startFraction === 0 && endFraction === 1, 'eight 4/4 bars at 120 BPM end on deck B after 16 s');
    return { startSec: when, durationSec: duration, endSec: end, leaderBar };
}

function runPcm(check: Check): Metrics {
    const sampleRate = 48000, toneHz = 1000, fftSize = 4096;
    const tone = Float32Array.from({ length: sampleRate / 5 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * toneHz * i / sampleRate));
    const channels = [tone, tone.map(value => -value)];
    const { peakDbfs, rmsDbfs } = measurePcmLevel(channels);
    const { peakFrequencyHz } = measurePcmSpectrum({ sampleRate, channels }, fftSize);
    const silence = { channels: [new Float32Array(fftSize)], sampleRate };
    const floor = measurePcmLevel(silence.channels);
    check(Math.abs(peakDbfs + 6.0206) < 0.01, 'half-scale stereo sine peak is −6.02 dBFS');
    check(Math.abs(rmsDbfs + 9.0309) < 0.01, 'opposite-polarity channels retain −9.03 dBFS RMS');
    check(peakFrequencyHz !== null && Math.abs(peakFrequencyHz - toneHz) <= sampleRate / (2 * fftSize), '1 kHz tone resolves to the nearest FFT bin');
    check(floor.peakDbfs === -120 && floor.rmsDbfs === -120 && measurePcmSpectrum(silence, fftSize).peakFrequencyHz === null,
        'silence reaches the −120 dBFS floor with no detected pitch');
    return { sampleRate, toneHz, peakDbfs, rmsDbfs, peakFrequencyHz, silenceDbfs: floor.peakDbfs };
}

/** Checked-in fixtures only: never read a live project or execute caller-supplied code. */
export function runStudioScenario(scenarioId: StudioScenarioId, runBassEditUndo: BassFixture): StudioScenarioReport {
    const checks: string[] = [], diagnostics: string[] = [];
    const check: Check = (ok, label) => { (ok ? checks : diagnostics).push(label); };
    let metrics: Metrics | undefined;
    try {
        switch (scenarioId) {
            case 'bass-edit-undo': {
                const result = runBassEditUndo();
                if (result?.checks.length) checks.push(...result.checks);
                else diagnostics.push('Bass validation, staged edit, scoped apply or undo failed.');
                break;
            }
            case 'mixer-edit-undo': runMixer(check); break;
            case 'dj-set-plan': runSet(check); break;
            case 'dj-phrase-timing': metrics = runPhrase(check); break;
            case 'pcm-calibration': metrics = runPcm(check); break;
            default: diagnostics.push('Unknown studio scenario.');
        }
    } catch {
        // Do not return arbitrary exception text (local paths, project content, tokens).
        diagnostics.push('The offline fixture could not complete.');
    }
    return {
        scenarioId, scenarioVersion: 1, projectVersion: 1, status: diagnostics.length ? 'failed' : 'passed', checks, diagnostics,
        browserAudio: 'not_tested',
        audio: scenarioId === 'pcm-calibration' && metrics
            ? { status: 'measured', reason: 'Synthetic PCM measured in memory; browser audio not tested.' }
            : { status: 'skipped', reason: 'Local command test; browser audio not tested.' },
        ...(metrics ? { metrics } : {}),
    };
}
