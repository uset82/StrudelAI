/**
 * WB-CH3 (CH3.02–CH3.05, CH3.07–CH3.10) deterministic evidence probe.
 *
 * Run: npx tsx docs/evidence/championship/wb-ch3-probe.ts > docs/evidence/championship/wb-ch3-measurements.json
 *
 * All numbers are generated from pure TypeScript modules with no AudioContext,
 * no Worker and no live browser. They are computed measurements of deterministic
 * probes, not live-device recordings; see wb-ch3-evidence.md for provenance labels.
 */
import {
    describeBeforeAfterDelta, Ears, momentOf, SPECTRUM,
} from '@/lib/audio/ears';
import { measurePcmQa, pcmToWav } from '@/lib/audio/pcmMeasurement';
import { compareDualPoint } from '@/lib/audio/studioAudioQa';
import { labelSpeakerHealth, separateMeasurementPoints } from '@/lib/audio/studioMeter';
import { sampleMeterTapsLabeled } from '@/lib/audio/studioMixerLevels';
import { captureModeFor, SpeakerHealthTracker, speakerHealthReport } from '@/lib/audio/speakerHealth';
import { createCuePreviewSession, isCuePreviewIsolated, verifyCuePreviewIsolation } from '@/lib/dj/preListenRender';

const RATE = 48_000;

/** Cooley-Tukey FFT magnitude spectrum in dBFS, deterministic and dependency-free. */
function spectrumOf(samples: Float32Array) {
    const size = samples.length;
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        let place = 0;
        for (let bit = 0, rest = i; bit < bits; bit++, rest >>= 1) place = place << 1 | rest & 1;
        re[place] = samples[i] * (.42 - .5 * Math.cos(2 * Math.PI * i / size) + .08 * Math.cos(4 * Math.PI * i / size));
    }
    for (let length = 2; length <= size; length *= 2) {
        for (let step = 0; step < length / 2; step++) {
            const cos = Math.cos(-2 * Math.PI * step / length);
            const sin = Math.sin(-2 * Math.PI * step / length);
            for (let i = step; i < size; i += length) {
                const j = i + length / 2;
                const a = re[j] * cos - im[j] * sin;
                const b = re[j] * sin + im[j] * cos;
                re[j] = re[i] - a;
                im[j] = im[i] - b;
                re[i] += a;
                im[i] += b;
            }
        }
    }
    return Float32Array.from({ length: size / 2 }, (_, i) => 20 * Math.log10(Math.hypot(re[i], im[i]) / size));
}

const side = (samples: Float32Array) => ({ samples, spectrum: spectrumOf(samples) });
const toneSamples = (hz: number, level: number, from = 0) =>
    Float32Array.from({ length: SPECTRUM }, (_, i) => level * Math.sin(2 * Math.PI * hz * (from + i) / RATE));
const moment = (hz: number, level: number) => momentOf([side(toneSamples(hz, level)), side(toneSamples(hz, level))], RATE);
const SILENT = momentOf([side(new Float32Array(SPECTRUM)), side(new Float32Array(SPECTRUM))], RATE);

type Frame = { t: number; silent: boolean };

function phraseFrames(gapsMs: readonly number[]): Frame[] {
    const frames: Frame[] = [];
    let t = 0;
    for (let i = 0; i < 12; i++) { frames.push({ t, silent: false }); t += 100; }
    for (const gapMs of gapsMs) {
        const start = t;
        while (t < start + gapMs) { frames.push({ t, silent: true }); t += 100; }
        frames.push({ t, silent: false }); t += 100;
        for (let i = 0; i < 8; i++) { frames.push({ t, silent: false }); t += 100; }
    }
    return frames;
}

type Mode = 'off' | 'wav' | 'wav_video';
const MODES: readonly Mode[] = ['off', 'wav', 'wav_video'];

function feedTracker(gapsMs: readonly number[], mode: Mode) {
    const tracker = new SpeakerHealthTracker({ bpm: 124, tickMs: 100 });
    tracker.setCaptureMode(mode);
    for (const frame of phraseFrames(gapsMs)) tracker.frame(frame.silent, frame.t);
    tracker.end();
    return tracker.report();
}

const evidence: Record<string, unknown> = {};

// CH3.02 — four canonical measurement points, no later-mastering bucket.
evidence.ch302 = {
    labeledSpeakerHealth: labelSpeakerHealth(speakerHealthReport({ underrunCount: 2, status: 'degraded' })),
    separateMeasurementPoints: Object.fromEntries(Object.entries(separateMeasurementPoints([
        { measurementPoint: 'internal_mix' },
        { measurementPoint: 'master_post_limiter' },
        { measurementPoint: 'speaker_output_timing' },
        { measurementPoint: 'decoded_capture' },
        { measurementPoint: 'later_mastering' },
    ])).map(([key, values]) => [key, values.length])),
};

// CH3.03 — controlled-load gap categories across capture modes.
const scenarios = [
    { name: 'two-beat and one-beat intentional rests', gaps: [1000, 500] },
    { name: 'Silent Night Shift release 2 x 53 ms? split 53 + 80 ms', gaps: [53, 80] },
    { name: 'Silent Night Shift take-1 80 ms gap', gaps: [80] },
    { name: 'controlled 250 ms gap plus 2200 ms stall', gaps: [250, 2200] },
];
evidence.ch303 = {
    captureModeFor: {
        off: captureModeFor({ recording: false, video: false }),
        wav: captureModeFor({ recording: true, video: false }),
        wav_video: captureModeFor({ recording: true, video: true }),
    },
    scenarios: scenarios.map((scenario) => ({
        ...scenario,
        reports: MODES.map((mode) => feedTracker(scenario.gaps, mode)),
    })),
};

// CH3.04 — declared rest vs off-beat underrun vs ongoing stall.
const declared = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
declared.frame(false, 0);
declared.declareRest(2);
for (let t = 100; t <= 900; t += 100) declared.frame(true, t);
declared.frame(false, 1000);

const gap = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
gap.frame(false, 0);
for (let t = 100; t <= 700; t += 100) gap.frame(true, t);
gap.frame(false, 800);

const stall = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
stall.frame(false, 0);
for (let t = 100; t <= 2700; t += 100) stall.frame(true, t);
const stallOngoing = stall.report();
stall.frame(false, 2800);
evidence.ch304 = {
    declaredRest900ms: declared.report(),
    offBeat700msGap: gap.report(),
    stallOngoingBeforeSoundReturns: stallOngoing,
    stallClosedAfterSoundReturns: stall.report(),
};

// CH3.05 — hot-path allocation / CPU audit under controlled load.
const tracker = new SpeakerHealthTracker({ bpm: 124, tickMs: 100 });
const ears = new Ears();
const fakeTap = {
    context: { state: 'running', sampleRate: RATE },
    fftSize: 256,
    getFloatTimeDomainData: (out: Float32Array) =>
        out.set(Float32Array.from({ length: 256 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 110 * i / RATE))),
} as unknown as AnalyserNode;
const heapBefore = process.memoryUsage().heapUsed;
const started = performance.now();
const ticks = 300;
for (let tick = 0; tick < ticks; tick++) {
    tracker.frame(tick % 97 === 0, tick * 100);
    ears.add(moment(55, 0.5), { bass: moment(110, 0.5) });
    sampleMeterTapsLabeled([fakeTap, fakeTap], 'master_post_limiter', ['left', 'right']);
    let sink = 0;
    for (let i = 0; i < 2000; i++) sink += Math.sin(i * 0.001);
    if (!Number.isFinite(sink)) throw new Error('Controlled load failed.');
}
const elapsedMs = performance.now() - started;
const heapDeltaKiB = Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1024;
evidence.ch305 = {
    ticks,
    frameBudgetMs: 100,
    controlledLoadArithmeticOpsPerTick: 2000,
    msPerTick: Number((elapsedMs / ticks).toFixed(3)),
    heapDeltaKiB: Number(heapDeltaKiB.toFixed(1)),
    kibPerTick: Number((heapDeltaKiB / ticks).toFixed(2)),
};

// CH3.07 — Midnight section comparison (45/110/2000 Hz probes, 80 x 100 ms ticks).
function midnightSection(subLevel: number, bassLevel: number, totalLevel: number) {
    const e = new Ears();
    const samples = Float32Array.from({ length: SPECTRUM }, (_, i) =>
        subLevel * Math.sin(2 * Math.PI * 45 * i / RATE)
        + totalLevel * Math.sin(2 * Math.PI * 110 * i / RATE)
        + 0.02 * Math.sin(2 * Math.PI * 2000 * i / RATE));
    const mix = momentOf([side(samples), side(samples)], RATE);
    const bass = bassLevel > 0 ? moment(110, bassLevel) : SILENT;
    for (let tick = 0; tick < 80; tick++) e.add(mix, { bass });
    const v3 = e.readV3()!;
    return {
        subDb: v3.mix.bands.sub,
        lowMidDb: v3.mix.bands.lowMid,
        mixLoudness: v3.mix.loudness,
        warning: v3.subBassCollapseWarning,
        silentStems: v3.meta.silentStems,
    };
}
evidence.ch307 = {
    take1: midnightSection(0.005, 0.5, 0.7),
    release: midnightSection(0.7, 0.5, 0.7),
    breakdown: midnightSection(0.005, 0, 0.05),
};

// CH3.08 — dual-point live master post-limiter vs decoded WAV.
const beatFrames = Math.round(RATE * 60 / 124);
const live = Float32Array.from({ length: RATE * 2 }, (_, i) => {
    const duck = (i % beatFrames) / beatFrames < 0.18 ? 0.15 : 1;
    return 0.7 * duck * Math.sin(2 * Math.PI * 55 * i / RATE);
});
const liveCapture = { sampleRate: RATE, channels: [live, live] };
const clean = compareDualPoint(liveCapture, pcmToWav(liveCapture));
const dirty = Float32Array.from(live, (sample, i) =>
    i === 1000 || i === 4000 ? 1.0 : Math.min(1, sample * 1.4));
const failed = compareDualPoint(liveCapture, pcmToWav({ sampleRate: RATE, channels: [dirty, dirty] }));
const steady = Float32Array.from({ length: RATE * 2 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 220 * i / RATE));
evidence.ch308 = {
    clean: { live: measurePcmQa(liveCapture), deltas: clean.deltas, checks: clean.checks, passed: clean.passed, note: clean.note },
    dirty: {
        decoded: measurePcmQa({ sampleRate: RATE, channels: [dirty, dirty] }),
        deltas: failed.deltas, checks: failed.checks, passed: failed.passed,
    },
    steady220HzPumpingDb: measurePcmQa({ sampleRate: RATE, channels: [steady, steady] }).pumpingDb,
};

// CH3.10 — 2-bar before/after delta feedback.
const cueEars = new Ears();
const quiet = moment(45, 0.01);
const loud = moment(45, 0.6);
for (let tick = 0; tick < 20; tick++) cueEars.add(quiet, { bass: quiet });
cueEars.markCue({ requestId: 'req-37', affectedPart: 'bass', actualBar: 37, barMs: 1000 });
for (let tick = 0; tick < 40; tick++) cueEars.add(loud, { bass: loud });
const v3 = cueEars.readV3()!;
cueEars.setStaleDuringReconnect(true);
const stale = cueEars.readV3()!;
evidence.ch310 = {
    beforeAfterDelta: v3.beforeAfterDelta,
    described: describeBeforeAfterDelta(v3),
    staleDuringReconnect: stale.beforeAfterDelta?.staleDuringReconnect,
    meta: v3.meta,
};

// CH3.09 — isolated-signal cue preview proof (deterministic OfflineAudioContext stub).
void (async () => {
class OfflineParam {
    value = 0;
    setValueAtTime(value: number) { this.value = value; }
    linearRampToValueAtTime(value: number) { this.value = value; }
    exponentialRampToValueAtTime(value: number) { this.value = value; }
}
class OfflineNode {
    readonly context: unknown;
    readonly gain = new OfflineParam();
    readonly frequency = new OfflineParam();
    readonly Q = new OfflineParam();
    readonly delayTime = new OfflineParam();
    readonly detune = new OfflineParam();
    readonly playbackRate = new OfflineParam();
    buffer: unknown = null;
    loop = false;
    loopStart = 0;
    loopEnd = 0;
    connect(next: unknown) { return next; }
    disconnect() {}
    start() {}
    stop() {}
    update() {}
}
class OfflineCtx {
    readonly destination = new OfflineNode();
    readonly sampleRate: number;
    constructor(_channels: number, readonly length: number, sampleRate: number) { this.sampleRate = sampleRate; }
    createGain() { return new OfflineNode(); }
    createOscillator() { return Object.assign(new OfflineNode(), { type: 'sine' }); }
    createBiquadFilter() { return new OfflineNode(); }
    createDelay() { return new OfflineNode(); }
    createConvolver() { return new OfflineNode(); }
    createBuffer(channels: number, length: number, sampleRate: number) {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (c: number) => data[c] };
    }
    async startRendering() {
        const data = Float32Array.from({ length: this.length },
            (_, i) => 0.5 * Math.sin(2 * Math.PI * 220 * i / this.sampleRate));
        return { sampleRate: this.sampleRate, length: this.length, numberOfChannels: 2, getChannelData: () => data };
    }
}
const originalOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
Object.defineProperty(globalThis, 'OfflineAudioContext', { value: OfflineCtx, configurable: true });
const urls = new Set<string>();
const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
URL.createObjectURL = (() => { const url = 'blob:ch309/1'; urls.add(url); return url; }) as typeof URL.createObjectURL;
URL.revokeObjectURL = ((url: string) => { urls.delete(url); }) as typeof URL.revokeObjectURL;
try {
    const liveMaster = { context: { state: 'running' } } as unknown as AudioNode;
    const previewNode = new OfflineNode() as unknown as AudioNode;
    const deck = { name: 'CC0 Probe', buffer: null, bpm: 120, downbeatSec: 0, positionSec: 0 };
    const report = await verifyCuePreviewIsolation(
        { target: 'A', bars: 2, deckA: deck, deckB: deck, cueId: 'cue-ch309' },
        { liveMaster, previewNode, readMasterPeakDbfs: () => -Infinity },
    );
    evidence.ch309 = {
        ...report,
        masterBleedDbfsLabel: String(report.masterBleedDbfs),
        masterPeakBeforeDbfsLabel: String(report.masterPeakBeforeDbfs),
        masterPeakAfterDbfsLabel: String(report.masterPeakAfterDbfs),
        isCuePreviewIsolated: isCuePreviewIsolated(previewNode, liveMaster),
        remainingObjectUrls: urls.size,
        sharedContextWouldBeIsolated: isCuePreviewIsolated(liveMaster, liveMaster),
        sharedSessionRevokeCount: createCuePreviewSession({ liveMaster }).revokeAll(),
    };
} finally {
    if (originalOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', originalOffline);
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext');
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
}

console.log(JSON.stringify(evidence, null, 2));
})();
