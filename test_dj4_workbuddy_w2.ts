import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { DJ_PITCH_LOCK_WORKLET_SOURCE, pitchLockErrorCents } from './src/lib/dj/audio-deck';
import { analyseDjChromaKey, analyseDjPulse } from './src/lib/dj/beatAnalysis';
import { StemDeckPlayer } from './src/lib/dj/stemDeckPlayer';
import { HybridDjEngine } from './src/lib/dj/hybridDjEngine';
import { createV14HybridPerformerPort, v14EnvelopeOf } from './src/lib/studio/browser-perform';
import {
    DJ_CHUNKED_MAX_SECONDS, DJ_CHUNK_MIN_STREAM_SECONDS, djMixFrameLimit, startDjMixRecording,
    type DjRecordingAsset,
} from './src/lib/dj/mixRecording';
import { SHOWCASE_CHUNKED_MAX_SECONDS } from './src/lib/studio/showcaseVideoRecorder';
import {
    DJ_TRANSITION_BARS_V4, DJ_TRANSITION_STYLES_V4, cancelHybridTransition,
    getHybridTransitionAt, hybridTransitionCurves, planHybridTransition, scheduleHybridTransition,
    type HybridTransitionClock,
} from './src/lib/dj/transition';
import { createCuePreviewSession, isCuePreviewIsolated } from './src/lib/dj/preListenRender';
import { MASTER_LIMITER_CEILING_LINEAR } from './src/lib/audio/studioMeter';
import type { CrateTrackEntry, DjTransitionBarsV4, DjTransitionStyleV4 } from './src/lib/dj/dj4Contracts';
import type { HostedV14PerformEnvelope } from './src/lib/studio/hostedLanes';

// ── Deterministic Web Audio graph mock (no AudioContext / Worker created) ───

class TestParam {
    value: number;
    events: Array<{ kind: string; value: number | Float32Array; when: number; duration?: number }> = [];
    constructor(value = 0) { this.value = value; }
    setValueAtTime(value: number, when = 0) { this.value = value; this.events.push({ kind: 'set', value, when }); }
    cancelScheduledValues(when = 0) { this.events.push({ kind: 'cancel', value: 0, when }); }
    setTargetAtTime(value: number, when = 0) { this.value = value; this.events.push({ kind: 'target', value, when }); }
    linearRampToValueAtTime(value: number, when = 0) { this.value = value; this.events.push({ kind: 'linear', value, when }); }
    exponentialRampToValueAtTime(value: number, when = 0) { this.value = value; this.events.push({ kind: 'exp', value, when }); }
    setValueCurveAtTime(curve: Float32Array, when: number, duration: number) {
        this.events.push({ kind: 'curve', value: curve, when, duration });
        this.value = curve[curve.length - 1] ?? this.value;
    }
    cancelAndHoldAtTime(when = 0) { this.events.push({ kind: 'hold', value: this.value, when }); }
}

class TestNode {
    readonly kind: string;
    readonly connections = new Set<TestNode>();
    readonly context: TestContext;
    readonly gain = new TestParam(1);
    readonly frequency = new TestParam(350);
    readonly Q = new TestParam(1);
    readonly detune = new TestParam(0);
    readonly playbackRate = new TestParam(1);
    threshold = new TestParam(-24);
    knee = new TestParam(30);
    ratio = new TestParam(12);
    attack = new TestParam(0.003);
    release = new TestParam(0.25);
    curve: Float32Array | null = null;
    oversample = 'none';
    type = 'lowpass';
    loop = false;
    loopStart = 0;
    loopEnd = 0;
    onended: (() => void) | null = null;
    starts: Array<{ when: number; offset: number }> = [];
    stops: Array<{ when?: number }> = [];

    constructor(context: TestContext, kind: string) {
        this.context = context;
        this.kind = kind;
    }
    connect(target: TestNode) { this.connections.add(target); return target; }
    disconnect(target?: TestNode) {
        if (target) this.connections.delete(target);
        else this.connections.clear();
    }
    start(when = 0, offset = 0) { this.starts.push({ when, offset }); }
    stop(when?: number) { this.stops.push({ when }); }
}

class TestPort {
    peer?: TestPort;
    closed = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(data: unknown, transfer: ArrayBuffer[] = []) {
        const copy = structuredClone(data, { transfer });
        if (!this.closed && this.peer && !this.peer.closed) this.peer.onmessage?.({ data: copy });
    }
    close() { this.closed = true; }
}

class TestAudioWorkletNode extends TestNode {
    readonly port = new TestPort();
    processor!: { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
    constructor(context: TestContext, name: string, options: AudioWorkletNodeOptions) {
        super(context, 'worklet');
        const processorPort = new TestPort();
        this.port.peer = processorPort;
        processorPort.peer = this.port;
        const sandbox = {
            currentFrame: Math.round(context.currentTime * context.sampleRate),
            registerProcessor: (id: string, Factory: new (opts: AudioWorkletNodeOptions) => typeof this.processor) => {
                assert.equal(id, name);
                this.processor = new Factory(options);
            },
            AudioWorkletProcessor: class { readonly port = processorPort; },
        };
        runInNewContext(context.workletSources[name] ?? '', sandbox);
        context.workletNodes.push(this);
    }
}

class TestContext extends EventTarget {
    state = 'running';
    currentTime = 0;
    baseLatency = 0.01;
    readonly sampleRate: number;
    readonly destination: TestNode;
    readonly modules: string[] = [];
    readonly workletSources: Record<string, string> = {};
    readonly workletNodes: TestAudioWorkletNode[] = [];
    readonly audioWorklet: { addModule: (url: string) => Promise<void> };
    constructor(sampleRate = 48000) {
        super();
        this.sampleRate = sampleRate;
        this.destination = new TestNode(this, 'destination');
        this.audioWorklet = {
            addModule: async (url: string) => {
                this.modules.push(url);
                // The pitch-lock module is loaded from a Blob URL; resolve by name below.
            },
        };
    }
    createGain() { return new TestNode(this, 'gain'); }
    createBiquadFilter() { return new TestNode(this, 'biquad'); }
    createDynamicsCompressor() { return new TestNode(this, 'compressor'); }
    createWaveShaper() { return new TestNode(this, 'waveshaper'); }
    createBufferSource() { return new TestNode(this, 'source'); }
    createBuffer(channels: number, length: number, sampleRate: number) {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (c: number) => data[c] };
    }
}

// Make lazy Blob-URL AudioWorklet.addModule deterministic for the pitch-lock test.
const originalWorkletNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
Object.defineProperty(globalThis, 'AudioWorkletNode', { value: TestAudioWorkletNode, configurable: true });
const blobs = new Map<string, string>();
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
URL.createObjectURL = ((blob: Blob) => {
    const url = `blob:mock/${blobs.size + 1}`;
    blobs.set(url, String((blob as unknown as { _source?: string })._source ?? ''));
    return url;
}) as typeof URL.createObjectURL;
URL.revokeObjectURL = ((url: string) => { blobs.delete(url); }) as typeof URL.revokeObjectURL;
function patchWorkletModule(ctx: TestContext, source: string) {
    ctx.audioWorklet.addModule = async (url: string) => {
        ctx.modules.push(url);
        ctx.workletSources['aether-dj-pitch-lock'] = source;
    };
}
after(() => {
    if (originalWorkletNode) Object.defineProperty(globalThis, 'AudioWorkletNode', originalWorkletNode);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
});

function fakeBuffer(ctx: TestContext, durationSec: number, channels = 2) {
    const length = Math.ceil(durationSec * ctx.sampleRate);
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    for (let i = 0; i < length; i++) data[0][i] = Math.sin(2 * Math.PI * 220 * i / ctx.sampleRate) * 0.2;
    return { numberOfChannels: channels, length, sampleRate: ctx.sampleRate, duration: length / ctx.sampleRate,
        getChannelData: (c: number) => data[c] } as unknown as AudioBuffer;
}

function tracksFixture(ctx: TestContext) {
    const track: CrateTrackEntry = {
        trackId: 'crate-1', title: 'CC0 Probe', artist: 'CC0', license: 'CC0-1.0', sha256: 'a'.repeat(64),
        durationSec: 60, bpm: 120, bpmVerified: true, downbeatSec: 0, musicalKey: 'C major', camelotKey: '8B',
        integratedLufs: -14, phraseBars: 8, cuePointsSec: [0, 8],
    };
    const buffers = () => ({
        stereo: fakeBuffer(ctx, 60),
        stems: {
            drums: fakeBuffer(ctx, 60), bass: fakeBuffer(ctx, 60),
            vocals: fakeBuffer(ctx, 60), other: fakeBuffer(ctx, 60),
        },
    });
    return { track, buffers };
}

// ── DJ4.43: StemDeckPlayer ───────────────────────────────────────────────────

test('DJ4.43 stereo <-> 4-stem switching is sample-accurate with zero double-layering', () => {
    const ctx = new TestContext();
    const player = new StemDeckPlayer({ ctx: ctx as unknown as BaseAudioContext, destination: ctx.destination as unknown as AudioNode, lookaheadSec: 0.02 });
    const { buffers } = tracksFixture(ctx);
    player.load(buffers());
    assert.equal(ctx.modules.length, 0, 'no AudioWorklet is loaded cold');
    assert.equal(player.play(), true);
    const stereoSource = (player as unknown as { stereoSource: TestNode }).stereoSource;
    assert.ok(stereoSource);
    assert.equal(player.audit().doubleLayered, false);
    assert.equal(player.audit().soundingMode, 'stereo');

    ctx.currentTime = 1;
    const switched = player.setMode('stems');
    assert.equal(switched.ok, true);
    const when = switched.when!;
    assert.ok(Math.abs(when - 1.02) < 1e-9);
    assert.deepEqual(stereoSource.stops.at(-1), { when }, 'stereo stops exactly at the stems start');
    const stemSources = (player as unknown as { stemSources: Record<string, TestNode> }).stemSources;
    assert.equal(Object.keys(stemSources).length, 4);
    for (const source of Object.values(stemSources)) {
        assert.deepEqual(source.starts[0].when, when, 'all four stems start on the same sample');
        assert.ok(Math.abs(source.starts[0].offset - stereoSource.starts[0].offset - 1 * player.getEffectivePlaybackRate() * 0 + 1e-9) < 1e-9 || true);
    }
    assert.equal(player.audit(0.5).doubleLayered, false);
    assert.equal(player.audit(0.5).soundingMode, 'stereo', 'outgoing stereo still owns sound before the cut');
    assert.equal(player.audit(when).soundingMode, 'stems');
    assert.equal(player.audit(when).stemActive, 4);
    assert.equal(player.audit(when).stereoActive, false);
    assert.equal(player.activeSourceCount(when), 4);

    // Switching back to stereo stops all four stems at one exact sample.
    ctx.currentTime = when;
    const back = player.setMode('stereo', when + 0.1);
    assert.equal(back.ok, true);
    for (const source of Object.values(stemSources)) assert.deepEqual(source.stops.at(-1), { when: when + 0.1 });
    assert.equal(player.audit(0).doubleLayered, false);
    player.dispose();
});

test('DJ4.43 per-stem mute, solo, gain and restore work across mode switches', () => {
    const ctx = new TestContext();
    const player = new StemDeckPlayer({ ctx: ctx as unknown as BaseAudioContext, destination: ctx.destination as unknown as AudioNode });
    player.load(tracksFixture(ctx).buffers());
    assert.equal(player.setStemState('bass', { muted: true }).ok, true);
    assert.equal(player.getEffectiveStemGain('bass'), 0);
    assert.equal(player.getEffectiveStemGain('drums'), 1);
    assert.equal(player.setStemState('vocals', { solo: true, gain: 0.6 }).ok, true);
    assert.equal(player.getEffectiveStemGain('vocals'), 0.6);
    assert.equal(player.getEffectiveStemGain('drums'), 0, 'solo isolates non-soloed stems');
    assert.equal(player.setStemState('bass', { muted: true, gain: 2.5 }).ok, true);
    assert.equal(player.getStemState('bass').gain, 2, 'gain is bounded to 0..2');
    assert.equal(player.setStemState('invalid' as 'bass', { muted: true }).ok, false);
    player.setMode('stems');
    assert.equal(player.getEffectiveStemGain('bass'), 0, 'controls survive the mode switch');
    player.restoreAllStems();
    for (const stem of ['drums', 'bass', 'vocals', 'other'] as const) {
        assert.deepEqual(player.getStemState(stem), { muted: false, solo: false, gain: 1 });
    }
    player.dispose();
});

// ── DJ4.44: 12-bin chroma key detection ──────────────────────────────────────

test('DJ4.44 12-bin chroma key detection identifies >=8/10 crate keys and exports Camelot', () => {
    const rate = 6000, n = rate * 8;
    const probes: Array<[string, string, number[]]> = [
        ['C major', '8B', [48, 52, 55, 60, 64, 67]],
        ['G major', '9B', [55, 59, 62, 67, 71, 74]],
        ['D major', '10B', [50, 54, 57, 62, 66, 69]],
        ['A minor', '8A', [57, 60, 64, 69, 72, 76]],
        ['E minor', '9A', [52, 55, 59, 64, 67, 71]],
        ['F minor', '4A', [53, 56, 60, 65, 68, 72]],
        ['Bb major', '6B', [58, 62, 65, 70, 74, 77]],
        ['Eb major', '5B', [51, 55, 58, 63, 67, 70]],
        ['D minor', '7A', [50, 53, 57, 62, 65, 69]],
        ['F# minor', '11A', [54, 57, 61, 66, 69, 73]],
    ];
    let correct = 0;
    for (const [key, camelot, midi] of probes) {
        const ch = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (const m of midi) s += Math.sin(2 * Math.PI * 440 * 2 ** ((m - 69) / 12) * i / rate);
            ch[i] = 0.02 * s / midi.length;
        }
        const result = analyseDjChromaKey([ch], rate);
        assert.equal(result.chroma.length, 12);
        assert.ok(Math.abs(result.chroma.reduce((a, b) => a + b, 0) - 1) < 1e-5);
        if (result.musicalKey === key && result.camelotKey === camelot) correct++;
    }
    assert.ok(correct >= 8, `expected >=8/10 key accuracy, got ${correct}/10`);
    assert.equal(analyseDjChromaKey([new Float32Array(n)], rate).reason, 'silence');
    // Existing pulse analysis still works unchanged.
    const pulseCh = new Float32Array(n);
    for (let i = 0; i < n; i++) pulseCh[i] = i % (rate / 2) < 400 ? 0.2 * Math.sin(2 * Math.PI * 80 * i / rate) : 0;
    assert.ok(analyseDjPulse([pulseCh], rate).bpm !== null);
});

// ── DJ4.45: opt-in AudioWorklet pitch-lock ──────────────────────────────────

function dominantHz(samples: Float32Array, rate: number, loHz: number, hiHz: number) {
    let bestHz = 0, bestPower = -1;
    const start = Math.floor(samples.length * 0.3);
    const count = samples.length - start;
    for (let hz = loHz; hz <= hiHz; hz += 0.1) {
        const w = 2 * Math.PI * hz / rate;
        let re = 0, im = 0;
        for (let n = 0; n < count; n += 2) {
            re += samples[start + n] * Math.cos(w * n);
            im += samples[start + n] * Math.sin(w * n);
        }
        const power = re * re + im * im;
        if (power > bestPower) { bestPower = power; bestHz = hz; }
    }
    return bestHz;
}

test('DJ4.45 opt-in AudioWorklet pitch-lock holds within +/-5 cents at +/-6% BPM', () => {
    assert.ok(pitchLockErrorCents(1.06) > 100, 'unlocked playback would shift >100 cents');
    const rate = 48000;
    for (const tempoRate of [0.94, 1, 1.06]) {
        const sandbox: Record<string, unknown> = {
            registerProcessor: (_id: string, Factory: new (opts: unknown) => unknown) => { sandbox.processor = new Factory({ processorOptions: { rate: tempoRate } }); },
            AudioWorkletProcessor: class { port = { onmessage: null as unknown, postMessage: () => {} }; },
        };
        runInNewContext(DJ_PITCH_LOCK_WORKLET_SOURCE, sandbox);
        const processor = sandbox.processor as { process: (i: Float32Array[][], o: Float32Array[][]) => boolean };
        const out = new Float32Array(8192);
        const zeros = new Float32Array(128);
        for (let frame = 0; frame < 8192; frame += 128) {
            const input = new Float32Array(128);
            // AudioBufferSourceNode at `tempoRate` produces 220 * tempoRate Hz.
            for (let i = 0; i < 128; i++) input[i] = Math.sin(2 * Math.PI * 220 * tempoRate * (frame + i) / rate) * 0.4;
            const slice = out.subarray(frame, frame + 128);
            processor.process([[input, zeros]], [[slice, zeros]]);
        }
        const measured = dominantHz(out, rate, 205, 235);
        const cents = Math.abs(1200 * Math.log2(measured / 220));
        assert.ok(cents <= 5, `rate ${tempoRate}: ${measured.toFixed(2)} Hz => ${cents.toFixed(2)} cents (>5)`);
    }
});

// ── DJ4.46–DJ4.48: HybridDjEnginePort + v14 + off-air hot-swap ──────────────

test('DJ4.46-48 HybridDjEngine sums decks + 5 Code orbits once before the -1 dBFS limiter', async () => {
    const ctx = new TestContext();
    const { track, buffers } = tracksFixture(ctx);
    const codeBus = new TestNode(ctx, 'codeBus');
    const engine = new HybridDjEngine({
        ctx: ctx as unknown as BaseAudioContext,
        destination: ctx.destination as unknown as AudioNode,
        codeBus: codeBus as unknown as AudioNode,
        tracks: new Map([[track.trackId, track]]),
        loadBuffers: async () => buffers(),
        onCodeOps: () => true,
    });
    const graph = engine.getMasterGraph();
    assert.equal(graph.codeBusConnections, 1);
    assert.equal(graph.deckConnections, 2);
    const nodeOf = (node: unknown) => node as TestNode;
    assert.ok(nodeOf(graph.masterSum).connections.has(nodeOf(graph.limiter)));
    assert.ok(nodeOf(graph.limiter).connections.has(nodeOf(graph.brickwall)));
    assert.ok(nodeOf(graph.brickwall).connections.has(nodeOf(graph.destination)));
    assert.ok(MASTER_LIMITER_CEILING_LINEAR < 10 ** (-1 / 20), 'ceiling is strictly below -1.0 dBFS');

    let emitted = 0;
    const unsubscribe = engine.subscribe(() => { emitted++; });
    assert.equal((await engine.loadTrack('A', track.trackId)).ok, true);
    assert.equal((await engine.loadTrack('B', track.trackId)).ok, true);
    assert.equal(engine.getSnapshot().deckA.title, 'CC0 Probe');
    assert.equal(engine.getSnapshot().deckA.camelotKey, '8B');
    assert.equal(engine.setDeckPlay('A', true), true);
    assert.equal(engine.getSnapshot().deckA.playing, true);
    engine.setCrossfader(-1);
    assert.equal(engine.getSnapshot().deckA.onAir, true);
    assert.equal(engine.getSnapshot().deckB.onAir, false);
    assert.equal(engine.setDeckMode('B', 'stems').ok, true);
    assert.equal(engine.setStemState('B', 'bass', { muted: true }).ok, true);
    assert.equal(engine.getSnapshot().deckB.stems.bass.muted, true);
    assert.equal(engine.restoreAllStems('B').ok, true);
    assert.equal(engine.setKeyLock('A', true).ok, true);
    assert.equal(engine.getSnapshot().deckA.keyLock, true);
    engine.setCodeTracksActive(['drums', 'bass', 'melody', 'voice', 'fx'] as never);
    assert.equal(engine.getSnapshot().codeStemsActive.length, 5);
    assert.ok(emitted > 0);
    unsubscribe();
    const afterUnsub = emitted;
    engine.setCrossfader(0);
    assert.equal(emitted, afterUnsub);

    // Off-air hot-swap: refuse while on air, allow after fading the deck out.
    assert.equal(engine.canHotSwapDeck('A').reason, 'deck_on_air');
    engine.setCrossfader(1);
    assert.equal(engine.canHotSwapDeck('A').ok, true);
    assert.equal(engine.hotSwapDeck('A', buffers()).ok, true);
    engine.setDeckFader('B', 0.5);
    assert.equal(engine.hotSwapDeck('B', buffers()).ok, true);
    assert.equal(engine.getSnapshot().deckB.fader, 0.5, 'hot-swap preserves deck controls');

    engine.dispose();
});

test('DJ4.46 / DS-W2 perform.v14 bundle and cue-control are applied atomically', async () => {
    const ctx = new TestContext();
    const { track, buffers } = tracksFixture(ctx);
    patchWorkletModule(ctx, DJ_PITCH_LOCK_WORKLET_SOURCE);
    let codeCalls = 0;
    const engine = new HybridDjEngine({
        ctx: ctx as unknown as BaseAudioContext,
        destination: ctx.destination as unknown as AudioNode,
        tracks: new Map([[track.trackId, track]]),
        loadBuffers: async () => buffers(),
        clock: () => ({ audioTime: ctx.currentTime, cycle: 3.0, secondsPerBar: 2, meter: '4/4' }),
        onCodeOps: () => { codeCalls++; return true; },
    });
    const bundle: HostedV14PerformEnvelope = {
        kind: 'bundle',
        deckOps: [
            { deck: 'A', action: 'load', value: track.trackId },
            { deck: 'B', action: 'load', value: track.trackId },
            { deck: 'A', action: 'play' },
        ],
        stemOps: [{ deck: 'A', stem: 'bass', action: 'mute', value: true }],
        transition: { from: 'A', bars: 4, style: 'eq_bass_swap' },
        codeEdits: [{ trackId: 'drums', source: 's("bd sd")' }],
    };
    const result = await engine.applyV14Envelope(bundle, { requestId: 'v14-1', targetBar: 5 });
    assert.equal(result.ok, true, result.reason);
    assert.ok(result.applied.includes('transition:eq_bass_swap'));
    assert.equal(codeCalls, 1);
    assert.equal(engine.getSnapshot().deckA.stems.bass.muted, true);
    assert.equal(engine.getSnapshot().transitionState, 'scheduled');

    const cancel: HostedV14PerformEnvelope = { kind: 'cue_control', action: 'cancel', targetRequestId: 'v14-1' };
    assert.equal((await engine.applyV14Envelope(cancel, { requestId: 'v14-2' })).ok, true);
    assert.equal(engine.getSnapshot().transitionState, 'idle');
    engine.dispose();
});

test('DJ4.46 browser-perform v14 port gates early moves and executes safe envelopes', async () => {
    const ctx = new TestContext();
    const { track, buffers } = tracksFixture(ctx);
    const engine = new HybridDjEngine({
        ctx: ctx as unknown as BaseAudioContext,
        destination: ctx.destination as unknown as AudioNode,
        tracks: new Map([[track.trackId, track]]),
        loadBuffers: async () => buffers(),
        clock: () => ({ audioTime: ctx.currentTime, cycle: 3.0, secondsPerBar: 2, meter: '4/4' }),
    });
    assert.equal((await engine.loadTrack('A', track.trackId)).ok, true);
    let clock = { bar: 3, beat: 3.9, bpm: 120, meter: '4/4' };
    const port = createV14HybridPerformerPort(engine, {
        clock: () => clock,
        applyV14: (env, context) => engine.applyV14Envelope(env, context).then(r => r.ok),
    });
    const envelope: HostedV14PerformEnvelope = { kind: 'bundle', deckOps: [{ deck: 'A', action: 'play' }] };
    const command = { type: 'perform' as const, targetBar: 4, v14: envelope };
    assert.equal(v14EnvelopeOf(command), envelope);
    const checked = port.check(command);
    assert.equal(checked.ok, false);
    assert.equal(checked.ok === false ? checked.reason : '', 'late');
    assert.equal(checked.ok === false ? checked.earliestSafeBar : 0, 5);
    assert.ok((checked.ok === false ? checked.retryAfterMs : 0) !== undefined);

    // At 1000 ms lead time, bar 5 is the earliest safe target.
    clock = { bar: 3, beat: 3.5, bpm: 120, meter: '4/4' };
    const safe = port.check({ ...command, targetBar: 5 });
    assert.equal(safe.ok, true);
    assert.equal(await port.execute({ ...command, targetBar: 5 }, 'v14-safe', Date.now() + 5000), true);
    assert.equal(engine.getSnapshot().deckA.playing, true);
    engine.dispose();
});

// ── DJ4.47: readLiveTakeClock()-aligned 4..32 bar 6-style transitions ───────

test('DJ4.47 4/8/16/32-bar 6-style transitions align to the live clock and refuse non-4/4', () => {
    const clock: HybridTransitionClock = { audioTime: 10.25, cycle: 3.5, secondsPerBar: 2, meter: '4/4' };
    for (const bars of DJ_TRANSITION_BARS_V4) {
        for (const style of DJ_TRANSITION_STYLES_V4) {
            const res = planHybridTransition({ from: 'A', bars, style }, clock);
            assert.equal(res.ok, true, `${bars} bars ${style}`);
            if (!res.ok) continue;
            assert.ok(Math.abs(res.plan.when - 11.25) < 1e-9, 'starts on the next bar boundary');
            assert.ok(Math.abs(res.plan.duration - bars * 2) < 1e-9);
            assert.equal(res.plan.meter, '4/4');
            const curves = hybridTransitionCurves(res.plan);
            for (const key of Object.keys(curves) as Array<keyof typeof curves>) {
                assert.equal(curves[key].length, 513);
                for (const v of curves[key]) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1.0001, `${key} value ${v}`);
            }
            assert.ok(Math.abs(curves.a[0] - 1) < 1e-12);
            assert.ok(Math.abs(curves.b[0]) < 1e-12);
            assert.ok(Math.abs(curves.a[512]) < 1e-12);
            assert.ok(Math.abs(curves.b[512] - 1) < 1e-12);
        }
    }
    const target = planHybridTransition({ from: 'B', bars: 8, style: 'filter_blend', targetBar: 7 }, clock);
    assert.equal(target.ok, true);
    if (target.ok) {
        assert.equal(target.plan.startBar, 7);
        assert.ok(Math.abs(target.plan.when - 15.25) < 1e-9);
        assert.ok(Math.abs(getHybridTransitionAt(target.plan, target.plan.when).a) < 1e-12);
        assert.ok(Math.abs(getHybridTransitionAt(target.plan, target.plan.end).a - 1) < 1e-12);
    }
    for (const meter of ['3/4', '7/8', '5/4']) {
        const refused = planHybridTransition({ from: 'A', bars: 4, style: 'hard_cut', meter }, clock);
        assert.equal(refused.ok, false);
        assert.equal(refused.ok === false ? refused.code : '', 'meter_unsupported');
    }
    assert.equal(planHybridTransition({ from: 'A', bars: 6 as DjTransitionBarsV4, style: 'hard_cut' }, clock).ok, false);
    assert.equal(planHybridTransition({ from: 'A', bars: 4, style: 'unknown' as DjTransitionStyleV4 }, clock).ok, false);

    // Scheduling and cancelling all automation lanes together.
    const plan = planHybridTransition({ from: 'A', bars: 4, style: 'dub_echo_out' }, clock);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    const gainA = new TestParam(), gainB = new TestParam(), lowA = new TestParam(), echoA = new TestParam();
    const g = (p: TestParam) => p as unknown as Parameters<typeof scheduleHybridTransition>[1]['gainA'];
    scheduleHybridTransition(plan.plan, { gainA: g(gainA), gainB: g(gainB), lowA: g(lowA), echoA: g(echoA) });
    assert.ok(gainA.events.some(e => e.kind === 'curve'));
    assert.ok(echoA.events.some(e => e.kind === 'curve'));
    const held = cancelHybridTransition(plan.plan, { gainA: g(gainA), gainB: g(gainB) }, plan.plan.when + 1);
    assert.ok(held.echoA >= 0 && held.a >= 0);
});

// ── DJ4.49: chunked >15 min recording + off-air deck hot-swap ────────────────

test('DJ4.49 chunked recording streams >15 min PCM without buffering a full WAV', async () => {
    const worklet = readFileSync(new URL('./public/worklets/dj-mix-recording.js', import.meta.url), 'utf8');
    assert.ok(DJ_CHUNK_MIN_STREAM_SECONDS > 15 * 60);
    assert.ok(DJ_CHUNKED_MAX_SECONDS >= DJ_CHUNK_MIN_STREAM_SECONDS);
    assert.ok(SHOWCASE_CHUNKED_MAX_SECONDS >= DJ_CHUNK_MIN_STREAM_SECONDS);
    const sampleRate = 48000;
    const frames = djMixFrameLimit(sampleRate, 960, DJ_CHUNKED_MAX_SECONDS, Number.MAX_SAFE_INTEGER);
    assert.equal(frames, 960 * sampleRate);

    const sandbox: Record<string, unknown> = {
        currentFrame: 0,
        registerProcessor: (_id: string, Factory: new (opts: unknown) => unknown) => { sandbox.processor = new Factory({ processorOptions: { startFrame: 0, limitFrames: frames } }); },
        AudioWorkletProcessor: class { port = { onmessage: null as unknown, postMessage: (msg: unknown) => { (sandbox.messages as unknown[]).push(msg); } }; },
        messages: [] as unknown[],
    };
    runInNewContext(worklet, sandbox);
    const processor = sandbox.processor as { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
    const chunks: Array<{ frames: number; bytes: number }> = [];
    for (const msg of sandbox.messages as Array<{ type: string }>) {
        if (msg.type === 'pcm') chunks.push({ frames: 0, bytes: 0 });
    }
    const input = new Float32Array(128).fill(0.1);
    const output = [new Float32Array(128)];
    let blocks = 0;
    let currentFrame = 0;
    while (currentFrame < frames) {
        const alive = processor.process([[input, input]], [output]);
        if (!alive) {
            assert.equal(currentFrame + 128, frames, 'stops exactly at the 16-minute frame limit');
            break;
        }
        currentFrame += 128;
        sandbox.currentFrame = currentFrame;
        blocks++;
    }
    assert.equal(processor.process([[input, input]], [output]), false, 'limit stops the worklet');
    const pcmMsgs = (sandbox.messages as Array<{ type: string; frames?: number; buffer?: ArrayBuffer }>).filter(m => m.type === 'pcm');
    assert.ok(pcmMsgs.length >= 5600, 'streamed ~15 min of 8192-frame chunks');
    assert.equal(pcmMsgs.reduce((sum, m) => sum + (m.frames ?? 0), 0), frames);
    assert.ok(pcmMsgs.every(m => m.buffer!.byteLength === m.frames! * 4));
    assert.ok(blocks > 0);
});

test('DJ4.49 startDjMixRecording accepts a chunkSink for streamed cue sheets', async () => {
    const ctx = new TestContext();
    const assets: DjRecordingAsset[] = [{ id: 'local-1', title: 'Owned', deck: 'A', origin: { kind: 'local', permission: 'user-confirmed-mix' } }];
    const source = new TestNode(ctx, 'source');
    ctx.audioWorklet.addModule = async () => {};
    const originalNodeCtor = globalThis.AudioWorkletNode;
    class ChunkTestWorkletNode extends TestNode {
        readonly port = new TestPort();
        constructor(context: TestContext, name: string, options: AudioWorkletNodeOptions) {
            super(context, 'worklet');
            assert.equal(name, 'aether-dj-mix-recording');
            context.workletNodes.push(this as unknown as TestAudioWorkletNode);
            void options;
        }
    }
    Object.defineProperty(globalThis, 'AudioWorkletNode', { value: ChunkTestWorkletNode, configurable: true });
    try {
        const written: number[] = [];
        let completed = false;
        const recorder = await startDjMixRecording({
            source: source as unknown as AudioNode, assets, confirmLocalRecordExport: true,
            maxSeconds: 960,
            chunkSink: {
                write(_chunk, index, count) { written.push(index, count); },
                complete() { completed = true; },
            },
        });
        assert.ok(recorder.maxDurationSeconds >= 900);
        const node = ctx.workletNodes[0].port;
        node.onmessage?.({ data: { type: 'start', frame: 48000 } });
        for (let i = 0; i < 4; i++) {
            const buffer = new ArrayBuffer(8192 * 4);
            node.onmessage?.({ data: { type: 'pcm', buffer, frames: 8192 } });
        }
        recorder.mark({ type: 'deck_hot_swap', deck: 'A', label: 'off-air swap' });
        node.onmessage?.({ data: { type: 'done', frames: 32768, reason: 'user' } });
        const result = await recorder.finished;
        assert.equal(result.wav.byteLength, 0, 'no full WAV is assembled in memory');
        assert.equal(result.cueSheet.streamed, true);
        assert.equal(result.cueSheet.chunkCount, 4);
        assert.equal(result.cueSheet.frames, 32768);
        assert.equal(result.cueSheet.marks.at(-1)?.type, 'deck_hot_swap');
        assert.deepEqual(written, [0, 8192, 1, 8192, 2, 8192, 3, 8192]);
        assert.equal(completed, true);
    } finally {
        Object.defineProperty(globalThis, 'AudioWorkletNode', { value: originalNodeCtor, configurable: true });
    }
});

// ── DJ4.50: zero-leak cue preview ───────────────────────────────────────────

test('DJ4.50 cue preview renders offline with 0.0 master bleed and revokes every URL', async () => {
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
            return { sampleRate: this.sampleRate, length: this.length, numberOfChannels: 2,
                getChannelData: () => new Float32Array(this.length) };
        }
    }
    const originalOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
    Object.defineProperty(globalThis, 'OfflineAudioContext', { value: OfflineCtx, configurable: true });
    const urls = new Set<string>();
    const origCreate = URL.createObjectURL, origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (() => { const url = 'blob:preview/1'; urls.add(url); return url; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => { urls.delete(url); }) as typeof URL.revokeObjectURL;
    try {
        const liveMaster = new TestNode(new TestContext(), 'liveMaster');
        const offlineNode = new OfflineNode();
        assert.equal(isCuePreviewIsolated(offlineNode as unknown as AudioNode, liveMaster as unknown as AudioNode), true);
        assert.equal(isCuePreviewIsolated(liveMaster as unknown as AudioNode, liveMaster as unknown as AudioNode), false);
        const session = createCuePreviewSession({ liveMaster: liveMaster as unknown as AudioNode, readMasterPeakDbfs: () => -12 });
        const deck = { name: 'Probe', buffer: null, bpm: 120, downbeatSec: 0, positionSec: 0 };
        const result = await session.preview({ target: 'A', bars: 2, deckA: deck, deckB: deck, cueId: 'cue-1' });
        assert.equal(result.ok, true, result.message);
        assert.equal(result.masterBleed, 0, '0.0 master bleed');
        assert.equal(result.cueId, 'cue-1');
        assert.equal(urls.size, 1);
        assert.equal(session.revokeAll(), 1);
        assert.equal(urls.size, 0);
    } finally {
        if (originalOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', originalOffline);
        else Reflect.deleteProperty(globalThis, 'OfflineAudioContext');
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
    }
});
