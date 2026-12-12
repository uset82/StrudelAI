import { getStudioMasterAnalyser } from '@/lib/audio/studioMeter';
import { hasStemPattern } from '@/lib/audio/workstationScore';
import { useWorkstationStore, WORKSTATION_STEMS } from '@/store/useWorkstationStore';

export type DjBenchmarkFeatureTag =
    | 'transport_play'
    | 'tempo_change'
    | 'key_change'
    | 'stem_dynamics'
    | 'fx_modulation'
    | 'live_code_eval'
    | 'workspace_switch'
    | 'clean_outro_stop';

export interface DjBenchmarkSample {
    tSec: number;
    workspace: string;
    isPlaying: boolean;
    rmsDbfs: number;
    peakDbfs: number;
    activeStemCount: number;
    bpm: number;
    musicalKey: string;
    hasValidationError: boolean;
}

export interface DjBenchmarkEvent {
    tSec: number;
    tag: DjBenchmarkFeatureTag;
    detail: string;
}

export interface DjBenchmarkScorecard {
    totalScore: number;
    grade: 'S' | 'A' | 'B' | 'C' | 'D';
    durationSec: number;
    targetDurationSec: number;
    axes: {
        continuity: { score: number; max: 25; audibleRatio: number; dropouts: number };
        headroom: { score: number; max: 20; meanRmsDbfs: number; maxPeakDbfs: number; clippingFrames: number };
        musicalArc: { score: number; max: 25; phasesCompleted: string[] };
        featureBreadth: { score: number; max: 15; featuresUsed: DjBenchmarkFeatureTag[] };
        actionEfficiency: { score: number; max: 15; eventCount: number; errorFrames: number };
    };
}

export interface DjBenchmarkHandle {
    active: boolean;
    startedAtMs: number;
    targetDurationSec: number;
    getElapsedSec: () => number;
    getLatestSample: () => DjBenchmarkSample | null;
    getSamples: () => readonly DjBenchmarkSample[];
    getEvents: () => readonly DjBenchmarkEvent[];
    getScorecard: () => DjBenchmarkScorecard;
    reset: (targetDurationSec?: number) => void;
    exportReport: () => {
        benchmarkVersion: '1.0.0';
        capturedAt: string;
        scorecard: DjBenchmarkScorecard;
        events: readonly DjBenchmarkEvent[];
        sampleCount: number;
    };
}

declare global {
    interface Window {
        __STRUDEL_BENCHMARK__?: DjBenchmarkHandle;
    }
}

export function isDjBenchmarkEnabled(search?: string): boolean {
    const raw = search ?? (typeof window !== 'undefined' ? window.location.search : '');
    if (!raw) return false;
    try {
        const val = new URLSearchParams(raw).get('benchmark');
        return val === '1' || val === 'true';
    } catch {
        return false;
    }
}

function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

/**
 * Pure deterministic 100-point 5-axis evaluator for a Live AI DJ performance.
 */
export function scoreDjBenchmarkSession(
    samples: readonly DjBenchmarkSample[],
    events: readonly DjBenchmarkEvent[],
    targetDurationSec = 120,
): DjBenchmarkScorecard {
    const durationSec = samples.length > 0 ? samples[samples.length - 1].tSec : 0;
    const featureSet = new Set<DjBenchmarkFeatureTag>(events.map((e) => e.tag));

    // Axis 1: Musical Continuity & Zero-Dropout Uptime (25 pts)
    const firstAudibleIdx = samples.findIndex((s) => s.rmsDbfs > -48 || s.isPlaying);
    const activeWindow = firstAudibleIdx >= 0 ? samples.slice(firstAudibleIdx) : [];
    // Exclude final 4s if clean_outro_stop occurred so clean endings aren't penalized as dead air.
    const stopEvent = [...events].reverse().find((e) => e.tag === 'clean_outro_stop');
    const scoredWindow = stopEvent
        ? activeWindow.filter((s) => s.tSec <= stopEvent.tSec)
        : activeWindow;
    const audibleFrames = scoredWindow.filter((s) => s.rmsDbfs > -48).length;
    const audibleRatio = scoredWindow.length > 0 ? audibleFrames / scoredWindow.length : 0;
    let dropouts = 0;
    let silentRun = 0;
    for (const s of scoredWindow) {
        if (s.rmsDbfs <= -50) {
            silentRun += 1;
            if (silentRun === 6) dropouts += 1; // >= 1.5s unintentional dead air at 4 Hz
        } else {
            silentRun = 0;
        }
    }
    const durationCoverage = clamp(durationSec / Math.max(15, targetDurationSec * 0.85), 0, 1);
    const continuityRaw = audibleRatio * 21 * durationCoverage + (audibleFrames > 0 ? Math.max(0, 4 - dropouts * 2) : 0);
    const continuityScore = Number(clamp(continuityRaw, 0, 25).toFixed(1));

    // Axis 2: Mix Headroom & Gain Discipline (20 pts)
    const audibleSamples = samples.filter((s) => s.rmsDbfs > -60);
    const meanRmsDbfs = audibleSamples.length > 0
        ? Number((audibleSamples.reduce((acc, s) => acc + s.rmsDbfs, 0) / audibleSamples.length).toFixed(2))
        : -120;
    const maxPeakDbfs = audibleSamples.length > 0
        ? Number(Math.max(...audibleSamples.map((s) => s.peakDbfs)).toFixed(2))
        : -120;
    const clippingFrames = audibleSamples.filter((s) => s.peakDbfs >= -0.5).length;
    let headroomScore = 0;
    if (audibleSamples.length > 0) {
        // Sweet spot mean RMS: -24 dBFS to -7 dBFS
        const sweetSpotPenalty = meanRmsDbfs < -24
            ? Math.min(10, (-24 - meanRmsDbfs) * 0.5)
            : meanRmsDbfs > -6
              ? Math.min(10, (meanRmsDbfs + 6) * 1.8)
              : 0;
        const clipPenalty = Math.min(12, clippingFrames * 1.5);
        headroomScore = Number(clamp(20 - sweetSpotPenalty - clipPenalty, 0, 20).toFixed(1));
    }

    // Axis 3: Structural Arc & Live Progression (25 pts)
    const phasesCompleted: string[] = [];
    if (featureSet.has('transport_play') && audibleSamples.length > 0) phasesCompleted.push('ignition');
    if (featureSet.has('tempo_change') || featureSet.has('key_change')) phasesCompleted.push('tempo_or_key_sculpt');
    if (featureSet.has('stem_dynamics') || featureSet.has('fx_modulation')) phasesCompleted.push('live_mix_or_breakdown');
    if (featureSet.has('live_code_eval')) phasesCompleted.push('live_code_or_ai_drop');
    if (featureSet.has('clean_outro_stop')) phasesCompleted.push('clean_outro');
    const musicalArcScore = Number(clamp(phasesCompleted.length * 5, 0, 25).toFixed(1));

    // Axis 4: Multi-Surface Feature Breadth (15 pts)
    const featuresUsed = Array.from(featureSet);
    const featureBreadthScore = Number(clamp((featuresUsed.length / 7) * 15, 0, 15).toFixed(1));

    // Axis 5: Action Efficiency & Error Recovery (15 pts)
    const errorFrames = samples.filter((s) => s.hasValidationError).length;
    const errorRatio = samples.length > 0 ? errorFrames / samples.length : 0;
    const actionBase = events.length >= 6 ? 15 : (events.length / 6) * 15;
    const actionEfficiencyScore = Number(clamp(actionBase - errorRatio * 15, 0, 15).toFixed(1));

    const totalScore = Number(
        (
            continuityScore +
            headroomScore +
            musicalArcScore +
            featureBreadthScore +
            actionEfficiencyScore
        ).toFixed(1),
    );
    const grade: DjBenchmarkScorecard['grade'] =
        totalScore >= 88 ? 'S' : totalScore >= 75 ? 'A' : totalScore >= 60 ? 'B' : totalScore >= 45 ? 'C' : 'D';

    return {
        totalScore,
        grade,
        durationSec: Number(durationSec.toFixed(1)),
        targetDurationSec,
        axes: {
            continuity: { score: continuityScore, max: 25, audibleRatio: Number(audibleRatio.toFixed(3)), dropouts },
            headroom: { score: headroomScore, max: 20, meanRmsDbfs, maxPeakDbfs, clippingFrames },
            musicalArc: { score: musicalArcScore, max: 25, phasesCompleted },
            featureBreadth: { score: featureBreadthScore, max: 15, featuresUsed },
            actionEfficiency: { score: actionEfficiencyScore, max: 15, eventCount: events.length, errorFrames },
        },
    };
}

function currentWorkspaceName(): string {
    if (typeof window === 'undefined') return 'home';
    const hash = window.location.hash.replace(/^#/, '');
    const m = /^studio=([a-z0-9_-]+)/i.exec(hash);
    return m ? m[1].toLowerCase() : 'home';
}

function measureMasterDbfs(): { rmsDbfs: number; peakDbfs: number } {
    const analyser = getStudioMasterAnalyser();
    if (!analyser || analyser.context.state !== 'running') {
        return { rmsDbfs: -120, peakDbfs: -120 };
    }
    const buf = new Float32Array(Math.min(1024, analyser.fftSize));
    analyser.getFloatTimeDomainData(buf);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < buf.length; i += 1) {
        const v = buf[i];
        sumSq += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, buf.length));
    return {
        rmsDbfs: rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -120,
        peakDbfs: peak > 1e-6 ? Number((20 * Math.log10(peak)).toFixed(1)) : -120,
    };
}

export function startDjBenchmarkCollector(initialTargetSec = 120): { handle: DjBenchmarkHandle; stop: () => void } {
    let startedAtMs = performance.now();
    let targetDurationSec = initialTargetSec;
    const samples: DjBenchmarkSample[] = [];
    const events: DjBenchmarkEvent[] = [];

    const initWs = useWorkstationStore.getState();
    let prevPlaying = initWs.isPlaying;
    let prevBpm = initWs.bpm;
    let prevKey = initWs.musicalKey;
    let prevAppliedCode = initWs.appliedCode;
    let prevKnobsJson = JSON.stringify(initWs.knobs) + ':' + initWs.pitchRatio;
    let prevMuteSoloJson = JSON.stringify(initWs.stemMuted) + ':' + JSON.stringify(initWs.stemSolo);
    let prevWorkspace = currentWorkspaceName();
    let hadActivePlayback = initWs.isPlaying;

    const recordEvent = (tag: DjBenchmarkFeatureTag, detail: string, tSec: number) => {
        const lastSame = [...events].reverse().find((e) => e.tag === tag);
        if (lastSame && tSec - lastSame.tSec < 0.75 && lastSame.detail === detail) return;
        events.push({ tSec: Number(tSec.toFixed(2)), tag, detail });
    };

    const sampleTick = () => {
        const tSec = (performance.now() - startedAtMs) / 1000;
        const ws = useWorkstationStore.getState();
        const workspace = currentWorkspaceName();
        const { rmsDbfs, peakDbfs } = measureMasterDbfs();
        const anyAudible = rmsDbfs > -48;
        const isPlaying = ws.isPlaying || anyAudible;

        const hasSolo = WORKSTATION_STEMS.some((s) => ws.stemSolo[s]);
        const activeStemCount = WORKSTATION_STEMS.filter(
            (s) => hasStemPattern(ws.tracks[s]) && !ws.stemMuted[s] && (!hasSolo || ws.stemSolo[s]),
        ).length;

        if (!prevPlaying && isPlaying) {
            hadActivePlayback = true;
            recordEvent('transport_play', `Started playback in ${workspace}`, tSec);
        } else if (prevPlaying && !ws.isPlaying && hadActivePlayback && tSec >= 10) {
            recordEvent('clean_outro_stop', `Stopped transport at ${tSec.toFixed(1)}s`, tSec);
        }
        prevPlaying = isPlaying;

        if (ws.bpm !== prevBpm) {
            recordEvent('tempo_change', `BPM ${prevBpm} -> ${ws.bpm}`, tSec);
            prevBpm = ws.bpm;
        }
        if (ws.musicalKey !== prevKey) {
            recordEvent('key_change', `Key ${prevKey} -> ${ws.musicalKey}`, tSec);
            prevKey = ws.musicalKey;
        }
        if (ws.appliedCode !== prevAppliedCode) {
            recordEvent('live_code_eval', `Evaluated updated Strudel score (${activeStemCount} stems)`, tSec);
            prevAppliedCode = ws.appliedCode;
        }
        const knobsJson = JSON.stringify(ws.knobs) + ':' + ws.pitchRatio;
        if (knobsJson !== prevKnobsJson) {
            recordEvent('fx_modulation', 'Adjusted hardware FX knob or pitch fader', tSec);
            prevKnobsJson = knobsJson;
        }
        const muteSoloJson = JSON.stringify(ws.stemMuted) + ':' + JSON.stringify(ws.stemSolo);
        if (muteSoloJson !== prevMuteSoloJson) {
            recordEvent('stem_dynamics', `Stem mute/solo updated (${activeStemCount} active)`, tSec);
            prevMuteSoloJson = muteSoloJson;
        }
        if (workspace !== prevWorkspace) {
            recordEvent('workspace_switch', `Switched ${prevWorkspace} -> ${workspace}`, tSec);
            prevWorkspace = workspace;
        }

        samples.push({
            tSec: Number(tSec.toFixed(2)),
            workspace,
            isPlaying,
            rmsDbfs,
            peakDbfs,
            activeStemCount,
            bpm: ws.bpm,
            musicalKey: ws.musicalKey,
            hasValidationError: Boolean(ws.validationError),
        });
        if (samples.length > 2400) samples.shift(); // Cap at 10 minutes @ 4 Hz
    };

    sampleTick();
    const timer = window.setInterval(sampleTick, 250);

    const handle: DjBenchmarkHandle = {
        active: true,
        get startedAtMs() {
            return startedAtMs;
        },
        get targetDurationSec() {
            return targetDurationSec;
        },
        getElapsedSec: () => Number(((performance.now() - startedAtMs) / 1000).toFixed(1)),
        getLatestSample: () => (samples.length > 0 ? samples[samples.length - 1] : null),
        getSamples: () => samples,
        getEvents: () => events,
        getScorecard: () => scoreDjBenchmarkSession(samples, events, targetDurationSec),
        reset: (nextTargetSec = 120) => {
            startedAtMs = performance.now();
            targetDurationSec = nextTargetSec;
            samples.length = 0;
            events.length = 0;
            hadActivePlayback = useWorkstationStore.getState().isPlaying;
            sampleTick();
        },
        exportReport: () => ({
            benchmarkVersion: '1.0.0',
            capturedAt: new Date().toISOString(),
            scorecard: scoreDjBenchmarkSession(samples, events, targetDurationSec),
            events: [...events],
            sampleCount: samples.length,
        }),
    };

    window.__STRUDEL_BENCHMARK__ = handle;

    return {
        handle,
        stop: () => {
            window.clearInterval(timer);
            if (window.__STRUDEL_BENCHMARK__ === handle) {
                delete window.__STRUDEL_BENCHMARK__;
            }
        },
    };
}
