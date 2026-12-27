// Antigravity Gate-2 Integration verification suite (DJ4.67–DJ4.72).
//   npx tsx --test test_dj4_agy_gate2.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildStudioCrateShare,
    createStudioHybridBridge,
    sanitizeHearingV3ForWire,
    SEASON1_CC0_CRATE_MANIFEST,
    SEASON1_CC0_CRATE_V1,
    synthesizeCrateStemBuffers,
} from './src/lib/dj/dj4Integration/studioHybridBridge';
import { browseCrate } from './src/lib/dj/crateManifest';
import {
    hearingV3SummarySchema,
    hostedHybridMasterSnapshotSchema,
    type HostedV14PerformEnvelope,
} from './src/lib/studio/hostedLanes';
import { MASTER_LIMITER_CEILING_LINEAR } from './src/lib/audio/studioMeter';

class FakeAudioParam {
    value = 1;
    setValueAtTime(v: number) {
        this.value = v;
    }
    linearRampToValueAtTime(v: number) {
        this.value = v;
    }
    setTargetAtTime(v: number) {
        this.value = v;
    }
    setValueCurveAtTime(values: Float32Array) {
        if (values.length > 0) this.value = values[values.length - 1]!;
    }
    cancelScheduledValues() {}
    cancelAndHoldAtTime() {}
}

class FakeAudioNode {
    readonly context: FakeAudioContext;
    connected = new Set<unknown>();
    constructor(context: FakeAudioContext) {
        this.context = context;
    }
    connect(dest: unknown) {
        this.connected.add(dest);
        return dest;
    }
    disconnect(dest?: unknown) {
        if (dest) this.connected.delete(dest);
        else this.connected.clear();
    }
}

class FakeGainNode extends FakeAudioNode {
    readonly gain = new FakeAudioParam();
}

class FakeBiquadFilterNode extends FakeAudioNode {
    type = 'peaking';
    readonly frequency = new FakeAudioParam();
    readonly Q = new FakeAudioParam();
    readonly gain = new FakeAudioParam();
}

class FakeDynamicsCompressorNode extends FakeAudioNode {
    readonly threshold = new FakeAudioParam();
    readonly knee = new FakeAudioParam();
    readonly ratio = new FakeAudioParam();
    readonly attack = new FakeAudioParam();
    readonly release = new FakeAudioParam();
}

class FakeWaveShaperNode extends FakeAudioNode {
    curve: Float32Array | null = null;
    oversample: OverSampleType = 'none';
}

class FakeAudioBuffer {
    readonly numberOfChannels: number;
    readonly length: number;
    readonly sampleRate: number;
    readonly duration: number;
    private readonly channels: Float32Array[];

    constructor(numberOfChannels: number, length: number, sampleRate: number) {
        this.numberOfChannels = numberOfChannels;
        this.length = length;
        this.sampleRate = sampleRate;
        this.duration = length / sampleRate;
        this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(channel: number): Float32Array {
        return this.channels[channel]!;
    }
}

class FakeBufferSourceNode extends FakeAudioNode {
    buffer: FakeAudioBuffer | null = null;
    loop = false;
    loopStart = 0;
    loopEnd = 0;
    readonly playbackRate = new FakeAudioParam();
    readonly detune = new FakeAudioParam();
    started = false;
    stopped = false;
    onended: (() => void) | null = null;

    start() {
        this.started = true;
    }
    stop() {
        this.stopped = true;
    }
}

class FakeAudioContext {
    state: AudioContextState = 'running';
    sampleRate = 48_000;
    currentTime = 4.0;
    baseLatency = 0.01;
    readonly destination: FakeAudioNode;

    constructor() {
        this.destination = new FakeAudioNode(this);
    }
    createGain() {
        return new FakeGainNode(this);
    }
    createBiquadFilter() {
        return new FakeBiquadFilterNode(this);
    }
    createDynamicsCompressor() {
        return new FakeDynamicsCompressorNode(this);
    }
    createWaveShaper() {
        return new FakeWaveShaperNode(this);
    }
    createBuffer(channels: number, length: number, sampleRate: number) {
        return new FakeAudioBuffer(channels, length, sampleRate);
    }
    createBufferSource() {
        return new FakeBufferSourceNode(this);
    }
}

test('DJ4.67-68 Gate-2 StudioHybridBridge allocates zero cold audio nodes before unlock and matches hostedHybridMasterSnapshotSchema', () => {
    let peekCalls = 0;
    const bridge = createStudioHybridBridge({
        peekMasterOutput: () => {
            peekCalls += 1;
            return null;
        },
    });
    assert.equal(peekCalls, 0, 'constructing bridge must not touch audio');
    assert.equal(bridge.hasLoadedCrateTrack(), false);

    // Pre-unlock control staging updates snapshot without touching AudioContext
    assert.equal(bridge.setDeckMode('A', 'stems').ok, true);
    assert.equal(bridge.setKeyLock('A', true).ok, true);
    assert.equal(bridge.setStemState('A', 'bass', { muted: true }).ok, true);
    bridge.setCrossfader(0.35);
    assert.equal(peekCalls, 0, 'staging controls before unlock must not touch audio');

    const hosted = bridge.readHostedSnapshot({
        codeStemsActive: ['drums', 'bass'],
        recordingActive: true,
        recordingElapsedSec: 12.5,
    });
    const parsed = hostedHybridMasterSnapshotSchema.safeParse(hosted);
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues));
    assert.equal(hosted.crossfader, 0.35);
    assert.equal(hosted.deckA.mode, 'stems');
    assert.equal(hosted.deckA.keyLock, true);
    assert.equal(hosted.deckA.stems.bass.muted, true);
    assert.deepEqual(hosted.codeStemsActive, ['drums', 'bass']);
    assert.equal(hosted.recordingActive, true);
    bridge.dispose();
});

test('DJ4.68 Gate-2 crate sharing is off by default and permissioned with zero local paths when Performer mode is active', () => {
    assert.equal(SEASON1_CC0_CRATE_V1.tracks.length, 4);
    assert.equal(buildStudioCrateShare(false, 'OpenCode'), undefined, 'Performer mode off shares nothing');

    const shared = buildStudioCrateShare(true, 'OpenCode (DeepSeek)');
    assert.ok(shared);
    const browsed = browseCrate(SEASON1_CC0_CRATE_MANIFEST, shared.grant, Date.parse('2026-12-27T12:00:00Z'));
    assert.equal(browsed.ok, true);
    if (browsed.ok) {
        assert.equal(browsed.noLocalPaths, true);
        assert.equal(browsed.tracks.length, 4);
        assert.equal(browsed.tracks[0]?.trackId, 'trk_fd53f75d4739174d');
        assert.deepEqual(browsed.tracks[0]?.stems, ['drums', 'bass', 'vocals', 'other']);
    }
});

test('DJ4.69-70 Gate-2 4-stem synthesizer has zero residual stereo drift and executes atomic v1.4 bundles + instant revocation', async () => {
    const ctx = new FakeAudioContext();
    const masterGain = ctx.createGain();
    let limiterEnsured = 0;

    const trackA = SEASON1_CC0_CRATE_V1.tracks[0]!;
    const trackB = SEASON1_CC0_CRATE_V1.tracks[1]!;
    const synth = synthesizeCrateStemBuffers(ctx as unknown as BaseAudioContext, trackA);
    assert.ok(synth.stereo);
    assert.ok(synth.stems.drums && synth.stems.bass && synth.stems.vocals && synth.stems.other);

    // Verify stereo buffer equals exact sample-by-sample sum of 4 stems (zero double-layer residual drift)
    const sL = synth.stereo.getChannelData(0);
    const dL = synth.stems.drums.getChannelData(0);
    const bL = synth.stems.bass.getChannelData(0);
    const vL = synth.stems.vocals.getChannelData(0);
    const oL = synth.stems.other.getChannelData(0);
    let maxDiff = 0;
    let peakLinear = 0;
    for (let i = 0; i < Math.min(4800, sL.length); i += 1) {
        const sum = dL[i]! + bL[i]! + vL[i]! + oL[i]!;
        maxDiff = Math.max(maxDiff, Math.abs(sL[i]! - sum));
        peakLinear = Math.max(peakLinear, Math.abs(sL[i]!));
    }
    assert.ok(maxDiff < 1e-6, `expected 0 residual drift, got ${maxDiff}`);
    assert.ok(peakLinear > 0.1 && peakLinear <= MASTER_LIMITER_CEILING_LINEAR, `peak ${peakLinear} within -1 dBFS ceiling`);

    const bridge = createStudioHybridBridge({
        peekMasterOutput: () => masterGain as unknown as AudioNode,
        ensureLimiter: () => {
            limiterEnsured += 1;
            return masterGain as unknown as AudioNode;
        },
        // 0-based cycle 15.25 = 1-based Bar 16 Beat 2 (1.45s ahead of Bar 17 at 124 BPM)
        clock: () => ({ audioTime: 4.0, cycle: 15.25, bar: 16, beat: 2, bpm: 124, meter: '4/4' }),
    });

    const bundle: HostedV14PerformEnvelope = {
        kind: 'bundle',
        deckOps: [
            { deck: 'A', action: 'load', value: trackA.trackId },
            { deck: 'B', action: 'load', value: trackB.trackId },
            { deck: 'A', action: 'mode', value: 'stems' },
            { deck: 'A', action: 'play' },
        ],
        stemOps: [
            { deck: 'A', stem: 'bass', action: 'gain', value: 0.9 },
            { deck: 'A', stem: 'vocals', action: 'solo', value: true },
        ],
        transition: {
            from: 'A',
            bars: 8,
            style: 'eq_bass_swap',
        },
    };

    const preloaded = await bridge.preloadBundleTracks(bundle);
    assert.equal(preloaded.ok, true);
    assert.equal(limiterEnsured, 1, 'master -1 dBFS brickwall limiter ensured on attach');
    assert.equal(bridge.hasLoadedCrateTrack(), true);

    const runtimeRes = await bridge.applyV14DeckAndStemOps(
        {
            kind: 'bundle',
            deckOps: [
                { deck: 'A', action: 'mode', value: 'stems' },
                { deck: 'A', action: 'play' },
            ],
            stemOps: bundle.stemOps,
            transition: bundle.transition,
        },
        { requestId: 'bundle-bar-17', targetBar: 17 },
    );
    assert.equal(runtimeRes.ok, true, runtimeRes.reason);

    const snap = bridge.readHostedSnapshot({
        codeStemsActive: ['drums', 'melody'],
        recordingActive: true,
        recordingElapsedSec: 32,
    });
    assert.equal(hostedHybridMasterSnapshotSchema.safeParse(snap).success, true);
    assert.equal(snap.deckA.trackId, trackA.trackId);
    assert.equal(snap.deckB.trackId, trackB.trackId);
    assert.equal(snap.deckA.mode, 'stems');
    assert.equal(snap.deckA.playing, true);
    assert.equal(snap.deckA.stems.vocals.solo, true);
    assert.notEqual(snap.transitionState, 'idle');

    // Instant Stop AI / revocation stops decks and cancels transition
    bridge.revokeRemoteControl();
    const afterRevoke = bridge.getSnapshot();
    assert.equal(afterRevoke.deckA.playing, false);
    assert.equal(afterRevoke.deckB.playing, false);
    assert.equal(afterRevoke.transitionState, 'idle');

    // Non-4/4 meter (7/8) is deterministically refused on hybrid transitions
    const nonFourFour = bridge.scheduleHybridTransition({
        from: 'A',
        bars: 8,
        style: 'filter_blend',
        targetBar: 17,
        meter: '7/8',
    });
    assert.equal(nonFourFour.ok, false);
    assert.match(String(nonFourFour.reason ?? ''), /4\/4|7\/8|meter/i);
    bridge.dispose();
});

test('DJ4.68 Gate-2 sanitizeHearingV3ForWire strips postLimiter extra keys so z.strictObject never 400s on sync', () => {
    const rawWithExtraPostLimiterKey = {
        mix: {
            loudness: -13.4,
            peak: -1.6,
            low: -16.2,
            mid: -14.8,
            high: -22.1,
            crestFactorDb: 11.8,
            bands: { sub: -18.4, lowMid: -14.9, mid: -15.1, high: -22.3 },
        },
        // StudioEars.readV3() sets postLimiter = post.mix (which carries crestFactorDb)
        postLimiter: {
            loudness: -13.5,
            peak: -1.08,
            low: -16.3,
            mid: -14.9,
            high: -22.2,
            crestFactorDb: 12.4,
            bands: { sub: -18.5, lowMid: -15.0, mid: -15.2, high: -22.4 },
        },
        meta: {
            tapPoint: 'pre_limiter' as const,
            windowSec: 8,
            ageMs: 42,
            coverageRatio: 1,
            missingSamples: [],
            silentStems: ['voice' as const],
        },
        subBassCollapseWarning: false,
    };
    const sanitized = sanitizeHearingV3ForWire(rawWithExtraPostLimiterKey);
    const parsed = hearingV3SummarySchema.safeParse(sanitized);
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues));
});

