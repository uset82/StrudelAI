import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import demoTracks from './src/lib/dj/demo-tracks.json';
import {
    classifyPlaybackSignal,
    detectHostAudioContext,
    formatAudioStartupSummary,
    getAudioStartupDiagnostics,
    recordAudioStartupDiagnostic,
    resetAudioStartupDiagnosticsForTest,
    resumeAudioContextBounded,
    shouldOfferOpenInBrowser,
    updateAudioStartupDiagnostic,
} from './src/lib/audio/audioStartupDiagnostics';
import { AudioDeck } from './src/lib/dj/audio-deck';
import { planDjPhaseAlignment } from './src/lib/dj/beatgrid';
import { startDjMixRecording, type DjRecordingAsset } from './src/lib/dj/mixRecording';
import { planDjTransition } from './src/lib/dj/transition';
import { getTransitionInvalidationReason } from './src/lib/dj/transitionRecovery';

// ── P0: Side-pane audio unlock diagnostics & fallback ────────────────────────

test('P0: host context detection distinguishes top-level, same-origin iframe, and cross-origin iframe', () => {
    const topWin = {} as { self: unknown; top: unknown };
    topWin.self = topWin;
    topWin.top = topWin;
    assert.equal(detectHostAudioContext(topWin as unknown as Window), 'top-level');

    const childWin = { self: {}, top: {} };
    assert.equal(detectHostAudioContext(childWin as unknown as Window), 'embedded');

    const crossOriginWin = {
        get self() { return this; },
        get top() { throw new DOMException('Blocked cross-origin frame', 'SecurityError'); },
    };
    assert.equal(detectHostAudioContext(crossOriginWin as unknown as Window), 'embedded');
});

test('P0: bounded AudioContext.resume fails fast when embedded host hangs resume() or stays suspended', async () => {
    const runningCtx = { state: 'running' as AudioContextState, resume: async () => {} };
    assert.deepEqual(await resumeAudioContextBounded(runningCtx, { timeoutMs: 50 }), {
        state: 'running',
        timedOut: false,
        error: null,
    });

    // Simulate a strict embedded pane whose AudioContext.resume() never settles.
    const hangingCtx = {
        state: 'suspended' as AudioContextState,
        resume: () => new Promise<void>(() => {}),
    };
    const timedOut = await resumeAudioContextBounded(hangingCtx, { timeoutMs: 35 });
    assert.equal(timedOut.state, 'suspended');
    assert.equal(timedOut.timedOut, true);
    assert.match(timedOut.error ?? '', /timed out/i);

    // Simulate a host where resume() resolves without error while state remains suspended.
    const silentRefusalCtx = {
        state: 'suspended' as AudioContextState,
        resume: async () => {},
    };
    const refused = await resumeAudioContextBounded(silentRefusalCtx, { timeoutMs: 50 });
    assert.equal(refused.state, 'suspended');
    assert.equal(refused.timedOut, false);
    assert.match(refused.error ?? '', /stayed "suspended"/);
});

test('P0: playback signal classifier separates confirmed audio, muted mixer, embedded silent block, and locked context', () => {
    assert.equal(classifyPlaybackSignal({
        contextState: 'running',
        sourceStarted: true,
        outputPeakDbfs: -8.2,
        mixerMuted: false,
        hostContext: 'embedded',
    }), 'signal_confirmed');

    assert.equal(classifyPlaybackSignal({
        contextState: 'running',
        sourceStarted: true,
        outputPeakDbfs: -96,
        mixerMuted: true,
        hostContext: 'top-level',
    }), 'muted_by_mixer');

    assert.equal(classifyPlaybackSignal({
        contextState: 'running',
        sourceStarted: true,
        outputPeakDbfs: -96,
        mixerMuted: false,
        hostContext: 'embedded',
    }), 'silent_host_blocked');

    assert.equal(classifyPlaybackSignal({
        contextState: 'suspended',
        sourceStarted: false,
        outputPeakDbfs: null,
        mixerMuted: false,
        hostContext: 'embedded',
    }), 'context_locked');
});

test('P0: Open in browser fallback is offered for blocked embedded panes and never for healthy sessions or top-level Chrome', () => {
    resetAudioStartupDiagnosticsForTest();
    const blockedEmbedded = recordAudioStartupDiagnostic({
        source: 'dj',
        action: 'enable_dj_audio',
        hostContext: 'embedded',
        userActivationActive: true,
        userActivationEver: true,
        contextStateBefore: 'suspended',
        contextStateAfter: 'suspended',
        resumeTimedOut: true,
        sourceStarted: false,
        outputPeakDbfs: null,
        signalStatus: 'context_locked',
        blockedByHost: true,
        error: 'AudioContext.resume() timed out.',
    });
    assert.equal(shouldOfferOpenInBrowser(blockedEmbedded), true);
    assert.match(formatAudioStartupSummary(blockedEmbedded), /Open in browser/i);

    const healthyEmbedded = updateAudioStartupDiagnostic(blockedEmbedded.attemptId, {
        contextStateAfter: 'running',
        resumeTimedOut: false,
        sourceStarted: true,
        outputPeakDbfs: -11.4,
        signalStatus: 'signal_confirmed',
        blockedByHost: false,
        error: null,
    });
    assert.ok(healthyEmbedded);
    assert.equal(shouldOfferOpenInBrowser(healthyEmbedded), false);

    const blockedTopLevel = recordAudioStartupDiagnostic({
        source: 'dj',
        action: 'play_deck_A',
        hostContext: 'top-level',
        userActivationActive: false,
        userActivationEver: false,
        contextStateBefore: 'suspended',
        contextStateAfter: 'suspended',
        resumeTimedOut: false,
        sourceStarted: false,
        outputPeakDbfs: null,
        signalStatus: 'context_locked',
        blockedByHost: false,
        error: 'Gesture required.',
    });
    assert.equal(shouldOfferOpenInBrowser(blockedTopLevel), false);
    assert.equal(getAudioStartupDiagnostics().length, 2);
});

// ── P1.1: Trustworthy playback receipts & cue sheets ─────────────────────────

test('P1.1: AudioDeck separates armed future start from actively sounding playback (no premature 3.69s early start)', () => {
    const clock = {
        currentTime: 10,
        createBufferSource: () => ({
            playbackRate: { value: 1, setValueAtTime() {} },
            detune: { value: 0, setValueAtTime() {} },
            loop: false,
            onended: null,
            connect() {},
            disconnect() {},
            start() {},
            stop() {},
        }),
    };
    const deck = new AudioDeck(clock as unknown as AudioContext, {} as AudioNode);
    deck.load({ duration: 200 } as AudioBuffer);
    assert.equal(deck.playAt(13.69, 0.007), true);
    assert.equal(deck.isArmedFutureStart(), true);
    assert.equal(deck.isActivelySounding(), false);
    assert.equal(deck.getScheduledStartTime(), 13.69);

    clock.currentTime = 12.0;
    assert.equal(deck.isArmedFutureStart(), true);
    assert.equal(deck.isActivelySounding(), false);

    clock.currentTime = 13.69;
    assert.equal(deck.isArmedFutureStart(), false);
    assert.equal(deck.isActivelySounding(), true);
    assert.equal(deck.getScheduledStartTime(), null);
});

const workletSource = readFileSync(new URL('./public/worklets/dj-mix-recording.js', import.meta.url), 'utf8');
class TestPort {
    peer?: TestPort;
    closed = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(data: unknown, transfer: ArrayBuffer[] = []) {
        const message = structuredClone(data, { transfer });
        if (!this.closed && this.peer && !this.peer.closed) this.peer.onmessage?.({ data: message });
    }
    close() { this.closed = true; }
}
class TestAudioNode {
    connections = new Set<unknown>();
    connect(target: unknown) { this.connections.add(target); }
    disconnect(target?: unknown) { if (target) this.connections.delete(target); else this.connections.clear(); }
}
class TestContext extends EventTarget {
    state = 'running';
    currentTime = 0;
    destination = new TestAudioNode();
    readonly gain = { ...new TestAudioNode(), gain: { value: 1 }, connect: () => {}, disconnect: () => {} };
    audioWorklet = { addModule: async () => {} };
    node?: TestAudioWorkletNode;
    constructor(readonly sampleRate: number) { super(); }
    createGain() { return this.gain; }
}
type TestWorklet = { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
class TestAudioWorkletNode extends TestAudioNode {
    readonly port = new TestPort();
    readonly sandbox: { currentFrame: number };
    processor!: TestWorklet;
    onprocessorerror: null | (() => void) = null;
    constructor(private context: TestContext, _name: string, options: AudioWorkletNodeOptions) {
        super();
        const processorPort = new TestPort();
        this.port.peer = processorPort;
        processorPort.peer = this.port;
        const sandbox = {
            currentFrame: Math.round(context.currentTime * context.sampleRate),
            registerProcessor: (_id: string, Factory: new (options: AudioWorkletNodeOptions) => TestWorklet) => {
                this.processor = new Factory(options);
            },
            AudioWorkletProcessor: class { readonly port = processorPort; },
        };
        this.sandbox = sandbox;
        runInNewContext(workletSource, sandbox);
        context.node = this;
    }
    feed(left: number, right: number, frames = 128) {
        const output = new Float32Array(frames);
        const result = this.processor.process(
            [[new Float32Array(frames).fill(left), new Float32Array(frames).fill(right)]],
            [[output]],
        );
        this.sandbox.currentFrame += frames;
        this.context.currentTime = this.sandbox.currentFrame / this.context.sampleRate;
        return result;
    }
}

const originalNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
Object.defineProperty(globalThis, 'AudioWorkletNode', { value: TestAudioWorkletNode, configurable: true });
after(() => {
    if (originalNode) Object.defineProperty(globalThis, 'AudioWorkletNode', originalNode);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
});

const cc0Assets: DjRecordingAsset[] = demoTracks.map(({ id, title, artist, sourcePage }, index) => ({
    id, title, deck: index ? 'B' : 'A', origin: { kind: 'cc0-demo', artist, sourcePage, license: 'CC0-1.0' },
}));

test('P1.1: exported cue sheet assigns monotonic eventIds and distinguishes delayed start, muted deck, and failed start', async () => {
    const context = new TestContext(48000);
    const source = Object.assign(new TestAudioNode(), { context }) as unknown as AudioNode;
    const recorder = await startDjMixRecording({
        source,
        assets: cc0Assets,
        confirmLocalRecordExport: false,
        maxSeconds: 1,
    });
    const node = context.node!;
    for (let i = 0; i < 24; i++) node.feed(0.2, -0.2);

    // 1) Delayed start (scheduled ahead, then started at exact audio time, then master signal verified)
    const scheduledTime = context.currentTime + 0.08;
    recorder.mark({ type: 'play_scheduled', deck: 'B', assetId: cc0Assets[1].id, scheduledOffsetSeconds: 0.08, delayMs: 80, outcome: 'delayed' });
    recorder.mark({ type: 'transition_scheduled', deck: 'A', style: 'bass_swap', bars: 8, scheduledOffsetSeconds: 0.08, outcome: 'delayed' });
    for (let i = 0; i < 30; i++) node.feed(0.3, -0.3);
    recorder.mark({ type: 'source_started', deck: 'B', assetId: cc0Assets[1].id, trackOffsetSeconds: 0.007, delayMs: 0, outcome: 'ok' }, scheduledTime);
    recorder.mark({ type: 'master_signal', deck: 'B', assetId: cc0Assets[1].id, peakDbfs: -6.4, outcome: 'ok' });

    // 2) Muted deck (started, but crossfader/fader muted output)
    recorder.mark({ type: 'play_requested', deck: 'A', assetId: cc0Assets[0].id });
    recorder.mark({ type: 'source_started', deck: 'A', assetId: cc0Assets[0].id, outcome: 'ok' });
    recorder.mark({ type: 'muted_signal', deck: 'A', assetId: cc0Assets[0].id, peakDbfs: -96, outcome: 'muted', reason: 'Crossfader on Deck B' });

    // 3) Failed start (requested, failed unlock — NO source_started)
    recorder.mark({ type: 'play_requested', deck: 'A', assetId: cc0Assets[0].id });
    recorder.mark({ type: 'play_failed', deck: 'A', assetId: cc0Assets[0].id, outcome: 'failed', reason: 'AudioContext stayed suspended' });

    // 4) Performance moves: pad, eq, fx, transition cancellation & recovery
    recorder.mark({ type: 'pad', deck: 'A', padMode: 'hotcue', padIndex: 1, label: 'set', trackOffsetSeconds: 12.5 });
    recorder.mark({ type: 'eq', deck: 'A', control: 'kill_low', value: 1 });
    recorder.mark({ type: 'fx', deck: 'B', control: 'reverb', value: 0.65 });
    recorder.mark({ type: 'transition_cancelled', deck: 'A', style: 'bass_swap', bars: 8, reason: 'Manual crossfader move.' });
    recorder.mark({ type: 'transition_recovery', deck: 'A', style: 'bass_swap', recovery: 'restore' });

    for (let i = 0; i < 16; i++) node.feed(0.2, -0.2);
    const { cueSheet } = await recorder.stop();

    assert.equal(cueSheet.marks.length, 14);
    assert.deepEqual(
        cueSheet.marks.map(m => m.eventId),
        Array.from({ length: 14 }, (_, i) => `ev-${String(i + 1).padStart(4, '0')}`),
    );
    const byType = (type: string) => cueSheet.marks.find(m => m.type === type);
    assert.equal(byType('play_scheduled')?.outcome, 'delayed');
    assert.equal(byType('master_signal')?.outcome, 'ok');
    assert.equal(byType('master_signal')?.peakDbfs, -6.4);
    assert.equal(byType('muted_signal')?.outcome, 'muted');
    assert.equal(byType('play_failed')?.outcome, 'failed');
    assert.match(byType('play_failed')?.reason ?? '', /suspended/);
    assert.equal(byType('transition_scheduled')?.style, 'bass_swap');
    assert.equal(byType('pad')?.padMode, 'hotcue');
    assert.equal(byType('eq')?.control, 'kill_low');
    assert.equal(byType('fx')?.control, 'reverb');
    assert.equal(byType('transition_recovery')?.recovery, 'restore');
});

// ── P1.2: Transition resilience & predictable recovery ───────────────────────

test('P1.2: setting unused hot cues, toggling FX pads, and non-owned FX sends do NOT cancel Bass Swap', () => {
    assert.equal(getTransitionInvalidationReason({ kind: 'set_hotcue', deck: 'A', slot: 1 }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'set_hotcue', deck: 'B', slot: 2 }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'fx_pad_toggle', deck: 'A', fx: 'reverb' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'fx_pad_toggle', deck: 'B', fx: 'echo' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'sampler_pad', deck: 'A' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'cue_reference', deck: 'B' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'fx_send', deck: 'A', fx: 'reverb' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'fx_send', deck: 'A', fx: 'flanger' }, 'echo_out', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'filter', deck: 'A' }, 'bass_swap', 'A'), null);
    assert.equal(getTransitionInvalidationReason({ kind: 'kill_low', deck: 'A' }, 'smooth_blend', 'A'), null);
});

test('P1.2: deliberate invalidating edits cancel with clear, specific explanations', () => {
    assert.match(getTransitionInvalidationReason({ kind: 'crossfader' }, 'bass_swap', 'A') ?? '', /crossfader/i);
    assert.match(getTransitionInvalidationReason({ kind: 'channel_fader', deck: 'B' }, 'bass_swap', 'A') ?? '', /Deck B fader/i);
    assert.match(getTransitionInvalidationReason({ kind: 'kill_low', deck: 'A' }, 'bass_swap', 'A') ?? '', /Low Kill.*Bass Swap/i);
    assert.match(getTransitionInvalidationReason({ kind: 'filter', deck: 'B' }, 'filter_sweep', 'A') ?? '', /Filter.*Filter Sweep/i);
    assert.match(getTransitionInvalidationReason({ kind: 'fx_send', deck: 'A', fx: 'echo' }, 'echo_out', 'A') ?? '', /echo.*Echo Out/i);
    assert.match(getTransitionInvalidationReason({ kind: 'recall_hotcue', deck: 'A', slot: 0 }, 'bass_swap', 'A') ?? '', /recalled Hot Cue 1/i);
    assert.match(getTransitionInvalidationReason({ kind: 'stop_deck', deck: 'A' }, 'bass_swap', 'A') ?? '', /Deck A.*stopped/i);
});

// ── P1.3: Verified demo beat grids ───────────────────────────────────────────

test('P1.3: bundled demo tracks ship with verified downbeats and immediately plan phrase-aligned transitions', () => {
    const extended = demoTracks.find(t => t.id === 'dj-demo-extended') as typeof demoTracks[number] & { downbeatSec?: number; gridVerified?: boolean };
    const drama = demoTracks.find(t => t.id === 'dj-demo-drama') as typeof demoTracks[number] & { downbeatSec?: number; gridVerified?: boolean };
    assert.ok(extended && drama);
    assert.equal(extended.gridVerified, true);
    assert.equal(drama.gridVerified, true);
    assert.equal(extended.downbeatSec, 1);
    assert.equal(drama.downbeatSec, 0.007);

    // Fresh session: Extended plays on Deck A, Drama is prepared at verified cue 1 matched to 120 BPM.
    const planned = planDjTransition(
        { version: 1, from: 'A', bars: 8 },
        {
            now: 10,
            crossfadeFraction: 0,
            leader: {
                playing: true,
                looping: false,
                bpm: extended.bpm,
                downbeatSec: extended.downbeatSec!,
                positionSec: 5.2,
                durationSec: 197.5,
                playbackRate: 1,
            },
            follower: {
                playing: false,
                looping: false,
                bpm: drama.bpm,
                downbeatSec: drama.downbeatSec!,
                positionSec: drama.downbeatSec!,
                durationSec: 243.7,
                playbackRate: extended.bpm / drama.bpm,
            },
            preparedCueSec: drama.downbeatSec!,
        },
    );
    assert.equal(planned.ok, true, JSON.stringify(planned));
    if (planned.ok) {
        assert.equal(planned.plan.followerBarAligned, true);
        assert.equal(planned.plan.leaderBar, 9);
        assert.equal(planned.plan.duration, 16);
    }

    // Both decks playing simultaneously can also phase-align immediately with Beat Match.
    const phase = planDjPhaseAlignment(
        10,
        { bpm: extended.bpm, downbeatSec: extended.downbeatSec!, positionSec: 5.2, durationSec: 197.5, playbackRate: 1 },
        { bpm: drama.bpm, downbeatSec: drama.downbeatSec!, positionSec: 4.1, durationSec: 243.7, playbackRate: extended.bpm / drama.bpm },
    );
    assert.ok(phase, 'Verified demo grids must phase-align without manual grid guessing.');
});

// ── P2.4: Recording load restrictions & queue UI contract ────────────────────

test('P2.4: DJMixerView disables Load A/B during recording, explains why before click, and offers Queue after recording', () => {
    const mixerSrc = readFileSync(new URL('./src/components/DJMixerView.tsx', import.meta.url), 'utf8');
    assert.match(mixerSrc, /disabled=\{recordingActive\}/);
    assert.match(mixerSrc, /data-dj-recording-load-notice="true"/);
    assert.match(mixerSrc, /data-dj-queue-load-a="true"/);
    assert.match(mixerSrc, /data-dj-queue-load-b="true"/);
    assert.match(mixerSrc, /Queue A \(after rec\)/);
    assert.match(mixerSrc, /Queue B \(after rec\)/);
    assert.match(mixerSrc, /pendingAssignQueuedRef\.current\?\.\(deck, entry\.source\)/);
    const recPanelSrc = readFileSync(new URL('./src/components/DJRecordingPanel.tsx', import.meta.url), 'utf8');
    assert.match(recPanelSrc, /onRecorderSinkRef\.current\?\.\(null\);\s*\}, \[\]\);/, 'Recording unmount cleanup must never depend on callback props.');
});
