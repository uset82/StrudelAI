import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    describeBeforeAfterDelta, Ears, fohBandsOf, momentOf, SPECTRUM,
} from '@/lib/audio/ears';
import { gatedLoudness, toReading } from '@/lib/audio/loudness';
import {
    CH3_MEASUREMENT_POINTS, MEASUREMENT_POINT_DESCRIPTIONS, isCh3MeasurementPoint,
    sampleMeterTapsLabeled, snapshotTapLevelsLabeled,
} from '@/lib/audio/studioMixerLevels';
import { labelSpeakerHealth, separateMeasurementPoints } from '@/lib/audio/studioMeter';
import { compareDualPoint } from '@/lib/audio/studioAudioQa';
import {
    approximateTruePeakDbfs, countClippedSamples, decodeWavCapture, detectPcmClicks,
    measurePcmLevel, measurePcmQa, measurePumpingDb, pcmToWav,
} from '@/lib/audio/pcmMeasurement';
import { captureModeFor, SpeakerHealthTracker, speakerHealthReport } from '@/lib/audio/speakerHealth';
import {
    createCuePreviewSession, isCuePreviewIsolated, verifyCuePreviewIsolation,
} from '@/lib/dj/preListenRender';
import { mixerSnapshotSchema } from '@/lib/studio/mixerPlan';

// ── Deterministic signal helpers (no AudioContext / Worker created) ──────────

function spectrumOf(samples: Float32Array) {
    const size = samples.length, re = new Float64Array(size), im = new Float64Array(size), bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        let place = 0;
        for (let bit = 0, rest = i; bit < bits; bit++, rest >>= 1) place = place << 1 | rest & 1;
        re[place] = samples[i] * (.42 - .5 * Math.cos(2 * Math.PI * i / size) + .08 * Math.cos(4 * Math.PI * i / size));
    }
    for (let length = 2; length <= size; length *= 2) for (let step = 0; step < length / 2; step++) {
        const cos = Math.cos(-2 * Math.PI * step / length), sin = Math.sin(-2 * Math.PI * step / length);
        for (let i = step; i < size; i += length) {
            const j = i + length / 2, a = re[j] * cos - im[j] * sin, b = re[j] * sin + im[j] * cos;
            re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b;
        }
    }
    return Float32Array.from({ length: size / 2 }, (_, i) => 20 * Math.log10(Math.hypot(re[i], im[i]) / size));
}

const side = (samples: Float32Array) => ({ samples, spectrum: spectrumOf(samples) });
const toneSamples = (hz: number, level: number, rate = 48_000, from = 0) =>
    Float32Array.from({ length: SPECTRUM }, (_, i) => level * Math.sin(2 * Math.PI * hz * (from + i) / rate));
const moment = (hz: number, level: number, rate = 48_000) => {
    const samples = toneSamples(hz, level, rate);
    return momentOf([side(samples), side(samples)], rate);
};
const SILENT = momentOf([side(new Float32Array(SPECTRUM)), side(new Float32Array(SPECTRUM))], 48_000);

function pcmTone(frames: number, hz: number, level: number, rate = 48_000, from = 0) {
    return Float32Array.from({ length: frames }, (_, i) => level * Math.sin(2 * Math.PI * hz * (from + i) / rate));
}
function pcmSidechain(frames: number, rate = 48_000, bpm = 124) {
    const beatFrames = Math.round(rate * 60 / bpm);
    return Float32Array.from({ length: frames }, (_, i) => {
        const phase = (i % beatFrames) / beatFrames;
        const duck = phase < 0.18 ? 0.15 : 1;
        return 0.7 * duck * Math.sin(2 * Math.PI * 55 * i / rate);
    });
}

type Frame = { t: number; silent: boolean };

/** Deterministic frame stream at 124 BPM / 100 ms ticks across a full musical phrase. */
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

function feedTracker(gapsMs: readonly number[], captureMode: 'off' | 'wav' | 'wav_video', loadWork?: (frame: number) => void) {
    const tracker = new SpeakerHealthTracker({ bpm: 124, tickMs: 100 });
    tracker.setCaptureMode(captureMode);
    const frames = phraseFrames(gapsMs);
    frames.forEach((frame, index) => {
        loadWork?.(index);
        tracker.frame(frame.silent, frame.t);
    });
    tracker.end();
    return tracker.report();
}

// ── CH3.02: four measurement points, v1 wire shapes untouched ────────────────

test('CH3.02: four canonical measurement points stay separate and labeled', () => {
    assert.deepEqual([...CH3_MEASUREMENT_POINTS], [
        'internal_mix', 'master_post_limiter', 'speaker_output_timing', 'decoded_capture',
    ]);
    for (const point of CH3_MEASUREMENT_POINTS) {
        assert.equal(isCh3MeasurementPoint(point), true);
        assert.ok(MEASUREMENT_POINT_DESCRIPTIONS[point].length > 20);
    }
    assert.equal(isCh3MeasurementPoint('later_mastering'), false);
    const labeled = [
        { measurementPoint: 'internal_mix', value: 1 },
        { measurementPoint: 'master_post_limiter', value: 2 },
        { measurementPoint: 'speaker_output_timing', value: 3 },
        { measurementPoint: 'decoded_capture', value: 4 },
        { measurementPoint: 'later_mastering', value: 5 },
    ];
    const buckets = separateMeasurementPoints(labeled);
    assert.deepEqual(buckets.internal_mix, [{ measurementPoint: 'internal_mix', value: 1 }]);
    assert.deepEqual(buckets.master_post_limiter, [{ measurementPoint: 'master_post_limiter', value: 2 }]);
    assert.deepEqual(buckets.speaker_output_timing, [{ measurementPoint: 'speaker_output_timing', value: 3 }]);
    assert.deepEqual(buckets.decoded_capture, [{ measurementPoint: 'decoded_capture', value: 4 }]);
    assert.equal(labelSpeakerHealth(speakerHealthReport({ underrunCount: 2 })).measurementPoint, 'speaker_output_timing');
});

test('CH3.02: v1 strictObject Hearing/SoundReading and mixer levels shapes are unchanged', () => {
    const reading = toReading(-14, 0.5, [0.1, 0.05, 0.01]);
    assert.deepEqual(Object.keys(reading).sort(), ['high', 'loudness', 'low', 'mid', 'peak']);
    const ears = new Ears();
    for (let i = 0; i < 20; i++) ears.add(moment(110, 0.5), { bass: moment(110, 0.5) });
    const v1 = ears.read()!;
    assert.equal('meta' in v1, false);
    assert.equal('bands' in v1.mix, false);
    assert.equal(ears.readLabeled()!.meta.tapPoint, 'pre_limiter');
    assert.equal(ears.readV3()!.meta.tapPoint, 'pre_limiter');
    const levels = snapshotTapLevelsLabeled(undefined, () => undefined, 'internal_mix');
    assert.equal(levels.master.meta.measurementPoint, 'internal_mix');
    assert.equal(levels.master.peakDbfs, null);
    const strictLevels = { master: { peakDbfs: -1.2, rmsDbfs: -14 }, tracks: { bass: { peakDbfs: -3, rmsDbfs: -16 } } };
    assert.equal(mixerSnapshotSchema.safeParse({
        revision: 1, bpm: 124,
        tracks: {
            drums: { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } },
            bass: { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } },
            melody: { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } },
            voice: { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } },
            fx: { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } },
        },
        levels: strictLevels,
    }).success, true, 'v1 strictObject mixer level snapshot still parses');
});

// ── CH3.03–CH3.04: reproducible gaps vs 1-/2-beat rests across capture modes ─

test('CH3.03: controlled-load gap categories reproduce identically across all capture modes', () => {
    const modes = ['off', 'wav', 'wav_video'] as const;
    for (const mode of modes) assert.equal(captureModeFor({ recording: mode !== 'off', video: mode === 'wav_video' }), mode);
    const scenarios = [
        { name: 'two-beat and one-beat intentional rests', gaps: [1000, 500], underruns: 0, rests: 2, totalMs: 0 },
        { name: 'Silent Night Shift release 2 x 53 ms? split 53 + 80 ms', gaps: [53, 80], underruns: 2, rests: 0, totalMs: 133 },
        { name: 'Silent Night Shift take-1 80 ms gap', gaps: [80], underruns: 1, rests: 0, totalMs: 80 },
        { name: 'controlled 250 ms gap plus 2200 ms stall', gaps: [250, 2200], underruns: 2, rests: 0, totalMs: 2450 },
    ];
    for (const scenario of scenarios) {
        const reports = modes.map((mode) => feedTracker(scenario.gaps, mode));
        for (const report of reports) {
            assert.equal(report.underrunCount, scenario.underruns, `${scenario.name}: underrunCount`);
            assert.equal(report.intentionalRestCount, scenario.rests, `${scenario.name}: intentionalRestCount`);
            assert.ok(Math.abs(report.underrunTotalMs - scenario.totalMs) <= 100,
                `${scenario.name}: totalMs ${report.underrunTotalMs} vs ${scenario.totalMs}`);
        }
        assert.equal(new Set(reports.map((r) => `${r.underrunCount}:${r.intentionalRestCount}:${r.status}`)).size, 1,
            `${scenario.name}: capture mode must not change classification`);
        assert.deepEqual(reports.map((r) => r.captureMode), [...modes]);
    }
    const stalled = feedTracker([2200], 'wav_video');
    assert.equal(stalled.status, 'stalled');
});

test('CH3.04: detector separates declared/beat-aligned rests from real underruns and reports ongoing stalls', () => {
    const declared = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
    declared.frame(false, 0);
    declared.declareRest(2);
    for (let t = 100; t <= 900; t += 100) declared.frame(true, t); // 900 ms declared 2-beat rest
    declared.frame(false, 1000);
    assert.deepEqual([declared.report().intentionalRestCount, declared.report().underrunCount], [1, 0]);

    // Off-beat 700 ms gap at 120 BPM (500 ms/beat) is >100 ms away from both a
    // 1-beat (500 ms) and 2-beat (1000 ms) rest and was not declared.
    const gap = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
    gap.frame(false, 0);
    for (let t = 100; t <= 700; t += 100) gap.frame(true, t);
    gap.frame(false, 800);
    assert.equal(gap.report().underrunCount, 1);
    assert.equal(gap.report().underrunTotalMs, 700);

    // A stall is visible before sound returns.
    const stall = new SpeakerHealthTracker({ bpm: 120, tickMs: 100 });
    stall.frame(false, 0);
    for (let t = 100; t <= 2700; t += 100) stall.frame(true, t);
    assert.equal(stall.report().status, 'stalled');
    assert.equal(stall.report().underrunCount, 1);
    stall.frame(false, 2800);
    assert.equal(stall.report().underrunCount, 1);
});

// ── CH3.05: hot-path allocation / CPU audit ──────────────────────────────────

test('CH3.05: hot-path analysis and detector stay within frame budget under controlled load', () => {
    const tracker = new SpeakerHealthTracker({ bpm: 124, tickMs: 100 });
    const ears = new Ears();
    const beat = moment(55, 0.5);
    const bass = moment(110, 0.5);
    const fakeTap = {
        context: { state: 'running', sampleRate: 48_000 },
        fftSize: 256,
        getFloatTimeDomainData: (out: Float32Array) => out.set(pcmTone(256, 110, 0.2)),
    } as unknown as AnalyserNode;
    const heapBefore = typeof process !== 'undefined' && process.memoryUsage ? process.memoryUsage().heapUsed : 0;
    const start = performance.now();
    const ticks = 300;
    for (let tick = 0; tick < ticks; tick++) {
        tracker.frame(tick % 97 === 0, tick * 100);
        ears.add(beat, { bass });
        sampleMeterTapsLabeled([fakeTap, fakeTap], 'master_post_limiter', ['left', 'right']);
        // Controlled additional load: 2000 arithmetic ops per tick.
        let sink = 0;
        for (let i = 0; i < 2000; i++) sink += Math.sin(i * 0.001);
        assert.ok(Number.isFinite(sink));
    }
    const msPerTick = (performance.now() - start) / ticks;
    const heapDeltaKiB = typeof process !== 'undefined' && process.memoryUsage
        ? Math.max(0, process.memoryUsage().heapUsed - heapBefore) / 1024
        : 0;
    const kibPerTick = heapDeltaKiB / ticks;
    assert.ok(msPerTick < 10, `hot path must stay under 10% of one 100 ms tick, measured ${msPerTick.toFixed(3)} ms/tick`);
    assert.ok(kibPerTick < 64, `hot path allocation must stay bounded, measured ${kibPerTick.toFixed(1)} KiB/tick`);
});

// ── CH3.07: Midnight section comparison ──────────────────────────────────────

function midnightSection(subLevel: number, bassLevel: number, totalLevel: number, ticks = 80) {
    const ears = new Ears();
    const rate = 48_000;
    const mix = (() => {
        const samples = new Float32Array(SPECTRUM);
        for (let i = 0; i < SPECTRUM; i++) {
            samples[i] = subLevel * Math.sin(2 * Math.PI * 45 * i / rate)
                + totalLevel * Math.sin(2 * Math.PI * 110 * i / rate)
                + 0.02 * Math.sin(2 * Math.PI * 2000 * i / rate);
        }
        return momentOf([side(samples), side(samples)], rate);
    })();
    const bass = bassLevel > 0 ? moment(110, bassLevel) : SILENT;
    for (let tick = 0; tick < ticks; tick++) ears.add(mix, { bass });
    return ears.readV3()!;
}

test('CH3.07: Midnight take-1 sub collapse warns, release does not, breakdown never false-warns', () => {
    const take1 = midnightSection(0.005, 0.5, 0.7);
    const release = midnightSection(0.7, 0.5, 0.7);
    const breakdown = midnightSection(0.005, 0, 0.05);
    assert.equal(take1.subBassCollapseWarning, true, 'active bass with -39 dB sub must warn');
    assert.ok(take1.mix.bands.sub < release.mix.bands.sub - 15, 'take-1 sub <60 Hz is far weaker than release');
    assert.equal(release.subBassCollapseWarning, false, '-5.9 dB sub with active bass is healthy');
    assert.equal(breakdown.subBassCollapseWarning, false, 'intentional breakdown must not warn');
    assert.deepEqual(breakdown.meta.silentStems, ['bass']);
    assert.deepEqual(take1.meta.silentStems, []);
});

// ── CH3.08: dual-point loudness / peak / clipping / click / pumping ───────────

test('CH3.08: decoded WAV matches live master on round-trip and exposes clipping, clicks and pumping', () => {
    const rate = 48_000;
    const frames = rate * 2;
    const live = pcmSidechain(frames, rate, 124);
    const liveCapture = { sampleRate: rate, channels: [live, live] };
    const wavBytes = pcmToWav(liveCapture);
    const decoded = decodeWavCapture(wavBytes);
    assert.equal(decoded.sampleRate, rate);
    assert.equal(decoded.channels.length, 2);
    assert.equal(decoded.channels[0].length, frames);
    const matched = compareDualPoint(liveCapture, wavBytes);
    assert.equal(matched.measurementPoints[0], 'master_post_limiter');
    assert.equal(matched.decodedCapture.measurementPoint, 'decoded_capture');
    assert.equal(matched.passed, true, JSON.stringify(matched.checks));
    assert.ok(Math.abs(matched.deltas.levelDb) < 0.1);
    assert.ok(Math.abs(matched.deltas.peakDb) < 0.1);
    assert.ok((matched.liveMaster.pumpingDb ?? 0) > 3, 'sidechained master has measurable pumping');
    assert.ok(measurePumpingDb([pcmTone(frames, 220, 0.5, rate)], rate)! < 1, 'steady tone has no pumping');

    // Intersample true peak can exceed sampled peak.
    const alt = Float32Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? 0.9 : -0.9));
    assert.ok(approximateTruePeakDbfs([alt]) >= measurePcmLevel([alt]).peakDbfs - 0.01);

    // A broken recorder/decoded WAV that clips and clicks is separated from a clean live master.
    const dirty = Float32Array.from(live, (sample, i) => {
        if (i === 1000 || i === 4000) return 1.0;
        return Math.min(1, sample * 1.4);
    });
    const dirtyWav = pcmToWav({ sampleRate: rate, channels: [dirty, dirty] });
    assert.ok(countClippedSamples([dirty]) > 0);
    assert.ok(detectPcmClicks([dirty]).clickCount > 0);
    const failed = compareDualPoint(liveCapture, dirtyWav);
    assert.equal(failed.checks.noClipping, false);
    assert.equal(failed.checks.decodedPeakWithinCeiling, false);
    assert.equal(failed.passed, false);
    assert.equal(measurePcmQa({ sampleRate: rate, channels: [live, live] }).clippedSamples, 0);
});

// ── CH3.09: isolated-signal cue preview proof ────────────────────────────────

test('CH3.09: AI cue preview is non-silent in isolation with exactly 0.0 (-Infinity dBFS) master bleed', async () => {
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
            const data = pcmTone(this.length, 220, 0.5, this.sampleRate);
            return { sampleRate: this.sampleRate, length: this.length, numberOfChannels: 2,
                getChannelData: () => data };
        }
    }
    const originalOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
    Object.defineProperty(globalThis, 'OfflineAudioContext', { value: OfflineCtx, configurable: true });
    const urls = new Set<string>();
    const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (() => { const url = 'blob:ch309/1'; urls.add(url); return url; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => { urls.delete(url); }) as typeof URL.revokeObjectURL;
    try {
        const liveMasterContext = { state: 'running' };
        const liveMaster = { context: liveMasterContext } as unknown as AudioNode;
        const previewNode = new OfflineNode() as unknown as AudioNode;
        assert.equal(isCuePreviewIsolated(previewNode, liveMaster), true);
        assert.equal(isCuePreviewIsolated(liveMaster, liveMaster), false);
        const probe = () => -Infinity; // audience master stays silent throughout
        const deck = { name: 'CC0 Probe', buffer: null, bpm: 120, downbeatSec: 0, positionSec: 0 };
        const report = await verifyCuePreviewIsolation(
            { target: 'A', bars: 2, deckA: deck, deckB: deck, cueId: 'cue-ch309' },
            { liveMaster, previewNode, readMasterPeakDbfs: probe },
        );
        assert.equal(report.cueId, 'cue-ch309');
        assert.equal(report.isolatedGraph, true);
        assert.ok((report.previewPeakDbfs ?? -Infinity) > -10, 'isolated preview buffer is non-silent');
        assert.equal(report.masterPeakBeforeDbfs, -Infinity);
        assert.equal(report.masterPeakAfterDbfs, -Infinity);
        assert.equal(report.masterBleed, 0);
        assert.equal(report.masterBleedDbfs, -Infinity);
        assert.equal(report.objectUrlsRevoked, 1);
        assert.equal(urls.size, 0);
        assert.equal(report.passed, true);
        // A shared context would fail the isolation check.
        const shared = createCuePreviewSession({ liveMaster });
        assert.equal(isCuePreviewIsolated(liveMaster, liveMaster), false);
        assert.equal(shared.revokeAll(), 0);
    } finally {
        if (originalOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', originalOffline);
        else Reflect.deleteProperty(globalThis, 'OfflineAudioContext');
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
    }
});

// ── CH3.10: 2-bar before/after feedback ──────────────────────────────────────

test('CH3.10: 2-bar before/after delta reports part, bar, uncertainty, coverage and stale flag', () => {
    const ears = new Ears();
    const quiet = moment(45, 0.01);
    const loud = moment(45, 0.6);
    const quietBass = moment(45, 0.01);
    const loudBass = moment(45, 0.6);
    const barMs = 1000; // 10 ticks (100 ms) per bar -> 2 bars = 20 ticks
    for (let tick = 0; tick < 20; tick++) ears.add(quiet, { bass: quietBass });
    ears.markCue({ requestId: 'req-37', affectedPart: 'bass', actualBar: 37, barMs });
    for (let tick = 0; tick < 40; tick++) ears.add(loud, { bass: loudBass });
    const v3 = ears.readV3()!;
    assert.ok(v3.beforeAfterDelta, '2-bar before/after delta exists');
    assert.equal(v3.beforeAfterDelta!.requestId, 'req-37');
    assert.equal(v3.beforeAfterDelta!.affectedPart, 'bass');
    assert.equal(v3.beforeAfterDelta!.actualBar, 37);
    assert.ok(v3.beforeAfterDelta!.deltaLufs > 10, `bass rose: ${v3.beforeAfterDelta!.deltaLufs}`);
    assert.ok(v3.beforeAfterDelta!.deltaSubDb > 10, `sub rose: ${v3.beforeAfterDelta!.deltaSubDb}`);
    assert.equal(v3.beforeAfterDelta!.uncertainty, 'low');
    const described = describeBeforeAfterDelta(v3)!;
    assert.equal(described.coverageRatio, v3.meta.coverageRatio);
    assert.equal(described.sampleAgeMs, v3.meta.ageMs);

    ears.setStaleDuringReconnect(true);
    const stale = ears.readV3()!;
    assert.equal(stale.beforeAfterDelta!.staleDuringReconnect, true);
    assert.equal(stale.meta.staleDuringReconnect, true);

    // Deck-only moves stay high uncertainty because Ears cannot isolate a file deck from the mix tap.
    const deckEars = new Ears();
    for (let tick = 0; tick < 20; tick++) deckEars.add(quiet, {});
    deckEars.markCue({ affectedPart: 'deck_a', actualBar: 41, barMs });
    for (let tick = 0; tick < 20; tick++) deckEars.add(loud, {});
    assert.equal(deckEars.readV3()!.beforeAfterDelta!.uncertainty, 'high');
    assert.equal(fohBandsOf([loud]).sub > fohBandsOf([quiet]).sub, true);
    assert.ok(gatedLoudness([1, 1, 1, 1]) > -10);
});
