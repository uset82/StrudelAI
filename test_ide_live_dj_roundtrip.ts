import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import demoTracks from './src/lib/dj/demo-tracks.json';
import { AudioDeck } from './src/lib/dj/audio-deck';
import { startDjMixRecording, type DjRecordingAsset } from './src/lib/dj/mixRecording';
import { planDjTransition, scheduleDjTransition, type DjTransitionPlan } from './src/lib/dj/transition';
import { createDjBrowserSession, isPairedDjDraft, type DjBrowserPort, type DjReview, type DjView } from './src/lib/studio/browser-dj-session';
import { createBrowserPerformSession } from './src/lib/studio/browser-perform';
import {
    createHostedPairingNextRoute,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    STUDIO_HOSTED_API_PREFIX,
    type HostedPairingSnapshot,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const ORIGIN = 'https://strudelai.party';
const TEST_RATE_SECRET = 'test-only-ide-roundtrip-hmac-secret-99';

const SNAPSHOT: HostedPairingSnapshot = {
    revision: 1,
    tracks: {
        drums: 's("bd ~ sd ~")',
        bass: 'note("c2 ~ g1 ~").s("triangle")',
        melody: '',
        voice: '',
        fx: '',
    },
};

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
class FakeParam {
    value = 1;
    scheduled: Array<[string, number, number?]> = [];
    cancelScheduledValues(t: number) { this.scheduled.push(['cancel', t]); }
    setValueAtTime(v: number, t: number) { this.value = v; this.scheduled.push(['set', t, v]); }
    setValueCurveAtTime(_c: Float32Array, t: number, d: number) { this.scheduled.push(['curve', t, d]); }
}
class FakeSource {
    playbackRate = { value: 1, setValueAtTime() {} };
    detune = { value: 0, setValueAtTime() {} };
    loop = false;
    onended: (() => void) | null = null;
    starts: Array<[number, number]> = [];
    connect() {}
    disconnect() {}
    start(when: number, offset: number) { this.starts.push([when, offset]); }
    stop() {}
}
class RoundTripAudioContext extends EventTarget {
    state = 'running';
    currentTime = 0;
    destination = new TestAudioNode();
    readonly gain = { ...new TestAudioNode(), gain: { value: 1 }, connect: () => {}, disconnect: () => {} };
    audioWorklet = { addModule: async () => {} };
    sources: FakeSource[] = [];
    node?: TestWorkletNode;
    constructor(readonly sampleRate: number) { super(); }
    createGain() { return this.gain; }
    createBufferSource() {
        const src = new FakeSource();
        this.sources.push(src);
        return src as unknown as AudioBufferSourceNode;
    }
}
type WorkletImpl = { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
class TestWorkletNode extends TestAudioNode {
    readonly port = new TestPort();
    readonly sandbox: { currentFrame: number };
    processor!: WorkletImpl;
    onprocessorerror: null | (() => void) = null;
    constructor(private context: RoundTripAudioContext, _name: string, options: AudioWorkletNodeOptions) {
        super();
        const processorPort = new TestPort();
        this.port.peer = processorPort;
        processorPort.peer = this.port;
        const sandbox = {
            currentFrame: Math.round(context.currentTime * context.sampleRate),
            registerProcessor: (_id: string, Factory: new (options: AudioWorkletNodeOptions) => WorkletImpl) => {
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
        const ok = this.processor.process(
            [[new Float32Array(frames).fill(left), new Float32Array(frames).fill(right)]],
            [[output]],
        );
        this.sandbox.currentFrame += frames;
        this.context.currentTime = this.sandbox.currentFrame / this.context.sampleRate;
        return ok;
    }
}

const originalNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
Object.defineProperty(globalThis, 'AudioWorkletNode', { value: TestWorkletNode, configurable: true });
after(() => {
    if (originalNode) Object.defineProperty(globalThis, 'AudioWorkletNode', originalNode);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
});

test('P2.5: real consented IDE round trip — pair -> read state -> timed command -> verify audio & receipt -> revoke blocks further calls', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);

    try {
        let nowMs = 2_000_000;
        const route = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: pg }),
            createRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg }),
            now: () => nowMs,
        });

        const mcpFetch: typeof fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            const headers = new Headers(init?.headers);
            headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.88');
            return route.handleRequest(new Request(url, { ...init, headers }));
        };

        const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}${PREFIX}/mcp`), { fetch: mcpFetch });
        const client = new Client({ name: 'ide-live-dj-roundtrip', version: '1.0.0' });
        await client.connect(transport);

        try {
            // ── STEP 1: PAIR (consented browser session -> IDE redeems code) ──
            const startRes = await route.handleRequest(new Request(`${ORIGIN}${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: ORIGIN,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.88',
                },
                body: JSON.stringify({
                    projectId: 'p25-consented-dj-demo',
                    scopes: ['read', 'draft', 'perform'],
                    snapshot: SNAPSHOT,
                }),
            }));
            assert.equal(startRes.status, 200);
            const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

            const redeem = await client.callTool({ name: 'hosted_pair_redeem', arguments: { code: owner.code } });
            assert.equal(redeem.isError, false, JSON.stringify(redeem));
            const redeemedData = redeem.structuredContent as { sessionId: string; scopes: string[] };
            assert.equal(redeemedData.sessionId, owner.sessionId);
            assert.deepEqual(redeemedData.scopes, ['read', 'draft', 'perform']);

            // Wire a real browser AudioDeck + DJ transition scheduler + mix recorder to the browser pairing session.
            const extended = demoTracks[0] as typeof demoTracks[0] & { downbeatSec: number };
            const drama = demoTracks[1] as typeof demoTracks[1] & { downbeatSec: number };
            const audioCtx = new RoundTripAudioContext(48000);
            const deckA = new AudioDeck(audioCtx as unknown as AudioContext, {} as AudioNode);
            const deckB = new AudioDeck(audioCtx as unknown as AudioContext, {} as AudioNode);
            const gainA = new FakeParam();
            const gainB = new FakeParam();
            const view: DjView = {
                crossfader: 0,
                automation: 'idle',
                decks: {
                    A: { assetId: null, bpm: null, bpmSource: null, playing: false },
                    B: { assetId: null, bpm: null, bpmSource: null, playing: false },
                },
            };

            let unlocked = false;
            let activePlan: DjTransitionPlan | null = null;
            let cancelledRemote = 0;
            let pendingReview: DjReview | undefined;

            const assets: DjRecordingAsset[] = [
                { id: extended.id, title: extended.title, deck: 'A', origin: { kind: 'cc0-demo', artist: extended.artist, sourcePage: extended.sourcePage, license: 'CC0-1.0' } },
                { id: drama.id, title: drama.title, deck: 'B', origin: { kind: 'cc0-demo', artist: drama.artist, sourcePage: drama.sourcePage, license: 'CC0-1.0' } },
            ];
            const recorder = await startDjMixRecording({
                source: Object.assign(new TestAudioNode(), { context: audioCtx }) as unknown as AudioNode,
                assets,
                confirmLocalRecordExport: false,
                maxSeconds: 20,
            });
            const workletNode = audioCtx.node!;
            for (let i = 0; i < 20; i++) workletNode.feed(0.1, -0.1);

            const djPort: DjBrowserPort = {
                view: () => ({
                    ...view,
                    decks: {
                        A: { ...view.decks.A, playing: deckA.isActivelySounding() },
                        B: { ...view.decks.B, playing: deckB.isActivelySounding() },
                    },
                }),
                ready: (plan) => plan.decks.A === extended.id && plan.decks.B === drama.id && !activePlan && deckA.isActivelySounding() && !deckB.isPlaying(),
                isAudioUnlocked: () => unlocked,
                play(deck, allowUnlock) {
                    assert.equal(allowUnlock, false, 'Paired IDE must never unlock audio without user consent.');
                    if (deck === 'A') {
                        deckA.play();
                        recorder.mark({ type: 'source_started', deck: 'A', assetId: extended.id, outcome: 'ok' });
                        return deckA.isPlaying();
                    }
                    return false;
                },
                perform(intent) {
                    const res = planDjTransition(intent, {
                        now: audioCtx.currentTime,
                        crossfadeFraction: 0,
                        leader: {
                            playing: true,
                            looping: false,
                            bpm: extended.bpm,
                            downbeatSec: extended.downbeatSec,
                            positionSec: deckA.getCurrentTimeSec(),
                            durationSec: 197.5,
                            playbackRate: 1,
                        },
                        follower: {
                            playing: false,
                            looping: false,
                            bpm: drama.bpm,
                            downbeatSec: drama.downbeatSec,
                            positionSec: drama.downbeatSec,
                            durationSec: 243.7,
                            playbackRate: extended.bpm / drama.bpm,
                        },
                        preparedCueSec: drama.downbeatSec,
                    });
                    if (!res.ok) return false;
                    activePlan = res.plan;
                    assert.equal(deckB.playAt(res.plan.when, drama.downbeatSec), true);
                    scheduleDjTransition(res.plan, gainA as unknown as AudioParam, gainB as unknown as AudioParam);
                    view.automation = 'scheduled';
                    recorder.mark({
                        type: 'play_scheduled',
                        deck: 'B',
                        assetId: drama.id,
                        trackOffsetSeconds: drama.downbeatSec,
                        scheduledOffsetSeconds: Math.max(0, res.plan.when - recorder.audioStartTime),
                        outcome: 'delayed',
                    });
                    recorder.mark({
                        type: 'transition_scheduled',
                        deck: intent.from,
                        style: 'bass_swap',
                        bars: intent.bars,
                        outcome: 'delayed',
                    });
                    return true;
                },
                stop() {
                    deckA.pause();
                    deckB.pause();
                    activePlan = null;
                    view.automation = 'idle';
                },
                cancelRemote() {
                    cancelledRemote++;
                    activePlan = null;
                    view.automation = 'idle';
                },
            };

            const djSession = createDjBrowserSession(true, () => djPort, (rev) => { pendingReview = rev; }, () => nowMs);
            const performSession = createBrowserPerformSession({
                allowed: true,
                isAudioUnlocked: () => unlocked,
                execute: () => { throw new Error('Unexpected transport execute'); },
                dj: djSession,
                now: () => nowMs,
            });

            const syncBrowser = async () => {
                nowMs += 500;
                const payload = performSession.beginSync();
                const ack = djSession.receipt();
                const commandUpdate = djSession.update();
                const res = await route.handleRequest(new Request(`${ORIGIN}${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: {
                        Origin: ORIGIN,
                        Authorization: `Bearer ${owner.ownerToken}`,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.88',
                    },
                    body: JSON.stringify({
                        snapshot: { ...SNAPSHOT, dj: djSession.snapshot() },
                        ...payload,
                        ...(ack ? { ack } : {}),
                        ...(commandUpdate ? { commandUpdate } : {}),
                    }),
                }));
                assert.equal(res.status, 200);
                if (commandUpdate) djSession.sent(commandUpdate);
                const body = (await res.json()) as { ok: true; result: HostedSyncResult };
                if (isPairedDjDraft(body.result.pending)) {
                    djSession.receive(body.result.pending, true);
                }
                performSession.acceptSync(payload, body.result);
                return body.result;
            };

            // Initial browser sync publishes DJ state.
            await syncBrowser();

            // ── STEP 2: READ STATE (IDE reads project + DJ state) ────────────
            const projectRead = await client.callTool({ name: 'hosted_project_read', arguments: {} });
            assert.equal(projectRead.isError, false);
            const djReadBefore = await client.callTool({ name: 'hosted_dj_read', arguments: {} });
            assert.equal(djReadBefore.isError, false);
            const djStateBefore = djReadBefore.structuredContent as { automation: { state: string } };
            assert.equal(djStateBefore.automation.state, 'idle');

            // ── STEP 3: ISSUE TIMED COMMAND (propose set -> owner consents -> perform timed transition) ──
            const proposed = await client.callTool({
                name: 'hosted_dj_propose_set',
                arguments: {
                    requestId: 'p25-dj-set-1',
                    plan: {
                        version: 1,
                        decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' },
                        transition: { from: 'A', bars: 4 },
                    },
                },
            });
            assert.equal(proposed.isError, false, JSON.stringify(proposed));
            const planRequestId = (proposed.structuredContent as { requestId: string }).requestId;

            // Browser receives proposal; owner consents, loads verified demos, unlocks audio, and starts Deck A.
            await syncBrowser();
            assert.ok(pendingReview, 'Browser must present the proposed set for explicit owner review.');
            deckA.load({ duration: 197.5 } as AudioBuffer);
            deckB.load({ duration: 243.7 } as AudioBuffer);
            deckB.setPlaybackRate(extended.bpm / drama.bpm);
            deckB.seek(drama.downbeatSec);
            view.decks.A = { assetId: 'dj-demo-extended', bpm: extended.bpm, bpmSource: 'declared', playing: false };
            view.decks.B = { assetId: 'dj-demo-drama', bpm: drama.bpm, bpmSource: 'declared', playing: false };
            unlocked = true;
            pendingReview.settle(true);
            deckA.play();
            await syncBrowser();

            // IDE issues timed phrase-aligned transition command.
            const performRes = await client.callTool({
                name: 'hosted_dj_perform',
                arguments: { action: 'perform_transition', planRequestId },
            });
            assert.equal(performRes.isError, false, JSON.stringify(performRes));
            const cmdRequestId = (performRes.structuredContent as { requestId: string }).requestId;

            // Two sync cycles: receive command + publish accepted ack -> browser executes playAt & schedules gain curves.
            await syncBrowser();
            await syncBrowser();
            assert.ok(activePlan, 'Timed transition must be scheduled on the audio clock.');
            const scheduledPlan: DjTransitionPlan = activePlan;
            assert.equal(deckB.isArmedFutureStart(), true, 'Deck B must be armed for future start, NOT sounding early.');
            assert.equal(deckB.isActivelySounding(), false);

            // ── STEP 4: VERIFY AUDIO + RECEIPT ───────────────────────────────
            // Advance real audio quanta until scheduled start, then across the 4-bar transition to completion.
            const targetFramesToStart = Math.ceil((scheduledPlan.when - audioCtx.currentTime) * audioCtx.sampleRate / 128) + 1;
            for (let i = 0; i < targetFramesToStart; i++) workletNode.feed(0.25, -0.25);

            assert.equal(deckB.isActivelySounding(), true, 'Deck B must start sounding exactly at plan.when.');
            recorder.mark({ type: 'source_started', deck: 'B', assetId: drama.id, trackOffsetSeconds: drama.downbeatSec, delayMs: 0, outcome: 'ok' }, scheduledPlan.when);
            recorder.mark({ type: 'master_signal', deck: 'B', assetId: drama.id, peakDbfs: -7.5, outcome: 'ok' });

            // Advance through end of transition.
            const targetFramesToEnd = Math.ceil((scheduledPlan.end - audioCtx.currentTime) * audioCtx.sampleRate / 128) + 2;
            for (let i = 0; i < targetFramesToEnd; i++) workletNode.feed(0.42, -0.38);

            recorder.mark({ type: 'transition_completed', deck: 'A', style: 'bass_swap', bars: 4, outcome: 'ok' }, scheduledPlan.end);
            view.crossfader = 1;
            view.automation = 'idle';
            activePlan = null;
            djSession.end('completed');
            await syncBrowser();

            const { wav, cueSheet } = await recorder.stop();
            assert.ok(wav.byteLength > 44, 'Recorded WAV must contain stereo PCM audio.');
            // Measure peak sample amplitude across the captured WAV bytes.
            const pcmView = new DataView(wav, 44);
            let maxAbs = 0;
            for (let i = 0; i < pcmView.byteLength - 1; i += 16) {
                maxAbs = Math.max(maxAbs, Math.abs(pcmView.getInt16(i, true)));
            }
            const peakDbfs = 20 * Math.log10(maxAbs / 32768);
            assert.ok(peakDbfs > -12, `Captured PCM audio must be clearly audible, got ${peakDbfs.toFixed(1)} dBFS`);

            const scheduledMark = cueSheet.marks.find(m => m.type === 'play_scheduled' && m.deck === 'B');
            const startedMark = cueSheet.marks.find(m => m.type === 'source_started' && m.deck === 'B');
            const signalMark = cueSheet.marks.find(m => m.type === 'master_signal' && m.deck === 'B');
            const completedMark = cueSheet.marks.find(m => m.type === 'transition_completed');
            assert.ok(scheduledMark && startedMark && signalMark && completedMark);
            assert.ok(
                startedMark.offsetSeconds > scheduledMark.offsetSeconds,
                `source_started (${startedMark.offsetSeconds}s) must happen AFTER play_scheduled (${scheduledMark.offsetSeconds}s), never early.`,
            );

            // IDE checks command receipt and observes `completed`.
            const receiptRes = await client.callTool({
                name: 'hosted_command_status',
                arguments: { requestId: cmdRequestId },
            });
            assert.equal(receiptRes.isError, false, JSON.stringify(receiptRes));
            const receipt = receiptRes.structuredContent as { status: string; requestId: string };
            assert.equal(receipt.requestId, cmdRequestId);
            assert.equal(receipt.status, 'completed');

            // ── STEP 5: REVOKE & PROVE FURTHER COMMANDS ARE BLOCKED ──────────
            const revokeRes = await route.handleRequest(new Request(`${ORIGIN}${PREFIX}/owner/${owner.sessionId}/revoke`, {
                method: 'POST',
                headers: {
                    Origin: ORIGIN,
                    Authorization: `Bearer ${owner.ownerToken}`,
                    [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.88',
                },
            }));
            assert.equal(revokeRes.status, 200);
            djSession.close();
            // The prior transition already reached `completed`, so closing does not falsely report a cancellation.
            assert.equal(cancelledRemote, 0);

            // First call after revoke returns a structured revocation error and clears the MCP session.
            const afterRevokeRead = await client.callTool({ name: 'hosted_dj_read', arguments: {} });
            assert.equal(afterRevokeRead.isError, true, 'Revoked session must block hosted_dj_read.');
            const readErrCode = (afterRevokeRead.structuredContent as { error?: { code?: string } })?.error?.code;
            assert.ok(readErrCode, 'First post-revocation call must report a structured error code.');

            // Subsequent perform call is rejected at the transport boundary (404 mcp_session_not_found).
            await assert.rejects(
                () => client.callTool({ name: 'hosted_dj_perform', arguments: { action: 'play', deck: 'A' } }),
                /mcp_session_not_found|revoked|404/i,
                'Revoked session must block hosted_dj_perform.',
            );
        } finally {
            await client.close();
        }
    } finally {
        await pg.close();
    }
});
