/**
 * DJ4.05–DJ4.18 — WorkBuddy Wave 1 regression suite (WB-W1).
 *
 * Covers:
 *  - DJ4.05–06  PerformanceTimeline: monotonic clock, meter-aware bar deltas (4/4, 3/4, 7/8),
 *               tempo glides, missing observations, rejected intents / retries.
 *  - DJ4.07–08  Hosted sync: scheduled -> applied for startup perform/take_control, per-item
 *               `commandUpdateResults[]` (HTTP 200) so a rejected receipt never blocks the
 *               sliding `expiresAt` lease renewal, reconnect state (nextSafeBar / leadTimeMs /
 *               sampleReadiness / controllerState).
 *  - DJ4.09–12  Browser early-move arm-or-reject (`earliestSafeBar`, `retryAfterMs`), 30 s / 60 s
 *               lease boundaries, exactly-once execution, duplicated / delayed / out-of-order
 *               receipts, mid-transition disconnect/reconnect and revocation during reconnect.
 *  - DJ4.13–15  Ears v3: 4-band FOH split (45 / 110 / 170 Hz + silent probes), metadata,
 *               2-bar before/after cue delta, Midnight sub-bass collapse without false alarms
 *               on breakdowns.
 *  - DJ4.16     SpeakerHealthTracker: intentional 1/2-beat rests vs real underruns, capture mode.
 *  - DJ4.17–18  Regressions: `.duck()` obeys live fader rides, vowel make-up gain keeps chord
 *               variance <= 3 dB, VCSL `packTuning` accuracy, clean-filename CC0 fallbacks for
 *               the 22 comma-blocked VCSL banks plus `vcsl_sd` / `vcsl_rim`.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

import {
    createHostedPairingHttpHandler,
    FileHostedPairingStore,
    HostedPairingService,
    migrateHostedPairingPostgres,
    PostgresHostedPairingStore,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedCommandReceipt,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedPairingStore,
    type HostedRedeemResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
    type HostedTakeStatus,
} from './src/lib/studio/hosted';
import {
    BROWSER_PERFORM_LEAD_MS,
    createBrowserPerformSession,
    type BrowserMusicalClock,
    type BrowserPerformActivity,
} from './src/lib/studio/browser-perform';
import { PerformanceTimeline, createPerformanceTimeline } from './src/lib/studio/performanceTimeline';
import { Ears, fohBandsOf, momentOf, SPECTRUM } from './src/lib/audio/ears';
import { captureModeFor, INTENTIONAL_REST_BEATS, SpeakerHealthTracker, speakerHealthReport } from './src/lib/audio/speakerHealth';
import {
    browserUrl,
    CLEAN_FILENAME_FALLBACKS,
    CLEAN_FILENAME_FALLBACK_TOKEN,
    cleanFilenameFallback,
    getAllCuratedDrumSampleBanks,
    hasCommaPath,
    VCSL_COMMA_TOKENS,
} from './src/lib/audio/githubDrumCatalog';
import { readTuning, takeFor, takesOf } from './src/lib/audio/packInstruments';
import { PACK_TUNING } from './src/lib/audio/packTuning';
import { packSoundTakes } from './src/lib/audio/soundPackCatalog';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const PROD_ORIGIN = 'https://strudelai.netlify.app';

const SNAPSHOT: HostedPairingSnapshot = {
    revision: 3,
    tracks: {
        drums: 's("bd sd bd sd")',
        bass: 'note("e2 e2 g2 a2").s("triangle")',
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    },
};

const HEARING_SAMPLE = {
    seconds: 4,
    key: 'C major',
    mix: { loudness: -12, peak: -3, low: -9, mid: -15, high: -20 },
    stems: {},
    dropouts: 0,
    notes: [],
};

function takeSnapshot(take: Partial<HostedTakeStatus> = {}, base: HostedPairingSnapshot = SNAPSHOT): HostedPairingSnapshot {
    return {
        ...base,
        takeStatus: {
            takeId: 'take-w1',
            state: 'running',
            bar: 1,
            endBar: 64,
            bpm: 120,
            phrase: 1,
            beatInBar: 1,
            section: 'intro',
            recording: false,
            elapsedSeconds: 0,
            nextCues: [],
            ledgerTail: [],
            levels: null,
            ...take,
        },
    };
}

interface BackendHarness {
    name: string;
    openStore: () => HostedPairingStore;
    cleanup: () => Promise<void>;
}

async function createFileHarness(): Promise<BackendHarness> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-dj4-workbuddy-'));
    const filePath = join(dir, 'hosted-pairing-store.json');
    return {
        name: 'FileHostedPairingStore',
        openStore: () => new FileHostedPairingStore({ filePath }),
        cleanup: async () => {
            await rm(dir, { recursive: true, force: true });
        },
    };
}

async function createPGliteHarness(): Promise<BackendHarness> {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    return {
        name: 'PostgresHostedPairingStore (PGlite)',
        openStore: () => new PostgresHostedPairingStore({ sql: pg }),
        cleanup: async () => {
            await pg.close();
        },
    };
}

async function withEachBackend(run: (harness: BackendHarness) => Promise<void>): Promise<void> {
    for (const factory of [createFileHarness, createPGliteHarness]) {
        const harness = await factory();
        try {
            await run(harness);
        } finally {
            await harness.cleanup();
        }
    }
}

type Handler = { handleRequest(request: Request): Promise<Response> };

async function callJson<T>(
    handler: Handler,
    path: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; payload: HostedApiEnvelope<T>; text: string }> {
    const hasBody = init?.body !== undefined;
    const response = await handler.handleRequest(
        new Request(`https://strudelai.netlify.app${PREFIX}${path}`, {
            method: init?.method ?? (hasBody ? 'POST' : 'GET'),
            headers: {
                ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
                ...init?.headers,
            },
            ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
        }),
    );
    const text = await response.text();
    return { status: response.status, payload: JSON.parse(text) as HostedApiEnvelope<T>, text };
}

async function pairSession(handler: Handler, scopes: HostedPairingScope[], projectId: string, snapshot: HostedPairingSnapshot = SNAPSHOT) {
    const start = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
        headers: { Origin: PROD_ORIGIN },
        body: { projectId, scopes, snapshot },
    });
    assert.equal(start.status, 200, start.text);
    assert.ok(start.payload.ok);
    const owner = start.payload.result;
    const redeem = await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: owner.code } });
    assert.equal(redeem.status, 200, redeem.text);
    assert.ok(redeem.payload.ok);
    const client = redeem.payload.result;
    return {
        owner,
        client,
        ownerHeaders: { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` },
        ideHeaders: { Authorization: `Bearer ${client.token}` },
    };
}

type Paired = Awaited<ReturnType<typeof pairSession>>;

function clientOf(handler: Handler, paired: Paired, snapshot: HostedPairingSnapshot = SNAPSHOT) {
    const sync = (extra: object = {}, body: HostedPairingSnapshot = snapshot) =>
        callJson<HostedSyncResult>(handler, `/owner/${paired.owner.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: body, ...extra },
        });
    const submit = (requestId: string, command: Record<string, unknown>) =>
        callJson<HostedCommandReceipt>(handler, `/sessions/${paired.client.sessionId}/commands`, {
            headers: paired.ideHeaders,
            body: { requestId, command },
        });
    const status = (requestId: string) =>
        callJson<HostedCommandReceipt>(handler, `/sessions/${paired.client.sessionId}/commands/${requestId}`, {
            headers: paired.ideHeaders,
        });
    return { sync, submit, status };
}

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.05–06: PerformanceTimeline
// ─────────────────────────────────────────────────────────────────────────────

test('DJ4.05–06 performance timeline: monotonic timestamps, meter-aware bar deltas, tempo glides and explicit missing observations', () => {
    // 4/4 at 120 BPM: one bar = 2 000 ms.
    let t = 1_000;
    const tl = new PerformanceTimeline({ now: () => t, bpm: 120, meter: '4/4' });
    const first = tl.record('pairing');
    assert.equal(first.atMs, 1_000);
    assert.equal(first.bar, null, 'no position observed yet');
    assert.equal(first.deltaMs, null);
    assert.equal(first.deltaBars, null);
    assert.equal(first.missingObservation, true, 'the first hop has no earlier observation');

    tl.syncPosition({ atMs: 1_000, bar: 1, beat: 1 });
    t = 3_000;
    const second = tl.record('audio_unlock');
    assert.equal(second.deltaMs, 2_000);
    assert.ok(Math.abs((second.deltaBars ?? NaN) - 1) < 1e-9, '2 000 ms at 120 BPM in 4/4 is one bar');
    assert.equal(second.bar, 2);
    assert.ok(Math.abs((second.beat ?? NaN) - 1) < 1e-9);
    assert.equal(second.meter, '4/4');
    assert.equal(second.missingObservation, undefined);
    assert.ok(second.atMs >= first.atMs, 'timestamps are non-decreasing');

    // A declared gap is never reported as a 0 delta.
    t = 5_000;
    const gap = tl.record('sample_ready', { missingObservation: true });
    assert.equal(gap.deltaMs, null);
    assert.equal(gap.deltaBars, null);
    assert.equal(gap.missingObservation, true);

    // A regressed clock is clamped and marked unmeasured.
    t = 4_000;
    const regressed = tl.record('bar_1');
    assert.equal(regressed.atMs, 5_000, 'timestamp clamps to the last observed time');
    assert.equal(regressed.missingObservation, true);
    assert.equal(regressed.deltaMs, null);
    assert.match(regressed.note ?? '', /regressed/i);
    t = 6_000;
    const afterRegression = tl.record('cmd_received', { requestId: 'cmd-1' });
    assert.equal(afterRegression.deltaMs, 1_000, 'the hop after a clamped event measures from the clamped timestamp');
    assert.ok(Math.abs((afterRegression.deltaBars ?? NaN) - 0.5) < 1e-9);

    // 3/4: one bar = 1 500 ms at 120 BPM.
    const waltz = new PerformanceTimeline({ bpm: 120, meter: '3/4' });
    assert.ok(Math.abs(waltz.barsBetween(0, 1_500) - 1) < 1e-9, '3/4 bar is 3 quarters');
    assert.ok(Math.abs(waltz.barsBetween(0, 2_000) - 4 / 3) < 1e-9);

    // 7/8: one bar = 1 750 ms at 120 BPM (3.5 quarters).
    const seven = new PerformanceTimeline({ bpm: 120, meter: '7/8' });
    assert.ok(Math.abs(seven.barsBetween(0, 1_750) - 1) < 1e-9, '7/8 bar is 3.5 quarters');
    seven.syncPosition({ atMs: 0, bar: 1, beat: 1 });
    const atBarTwo = seven.positionAt(1_750);
    assert.equal(atBarTwo.bar, 2);
    assert.ok(Math.abs((atBarTwo.beat ?? NaN) - 1) < 1e-9);
    const midBar = seven.positionAt(875);
    assert.equal(midBar.bar, 1);
    assert.ok(Math.abs((midBar.beat ?? NaN) - 2.75) < 1e-9, 'half of 7/8 is 1.75 quarter beats after beat 1');

    // Linear tempo glide 120 -> 180 over 10 s: quarters = (120 + 180) / 2 * (10 / 60) = 25 => 6.25 bars in 4/4.
    const glide = new PerformanceTimeline({ bpm: 120, meter: '4/4' });
    glide.syncPosition({ atMs: 0, bar: 1, beat: 1 });
    glide.glideTempo({ atMs: 0, toMs: 10_000, bpm: 180 });
    assert.ok(Math.abs(glide.barsBetween(0, 10_000) - 6.25) < 1e-9, `glide integral, got ${glide.barsBetween(0, 10_000)}`);
    assert.ok(Math.abs(glide.bpmAt(5_000) - 150) < 1e-9);
    assert.ok(Math.abs(glide.bpmAt(12_000) - 180) < 1e-9, 'after the glide the tempo holds');
    const atGlideEnd = glide.positionAt(10_000);
    assert.equal(atGlideEnd.bar, 7);
    assert.ok(Math.abs((atGlideEnd.beat ?? NaN) - 2) < 1e-9);

    // Cutting a glide short keeps the BPM it had reached.
    const cut = new PerformanceTimeline({ bpm: 120, meter: '4/4' });
    cut.glideTempo({ atMs: 0, toMs: 10_000, bpm: 180 });
    cut.setTempo({ atMs: 5_000, bpm: 140 });
    assert.ok(Math.abs(cut.bpmAt(4_999) - 150) < 0.01);
    assert.equal(cut.bpmAt(5_000), 140);
    const expected = ((120 + 150) / 2) * (5 / 60) / 4 + 140 * (5 / 60) / 4;
    assert.ok(Math.abs(cut.barsBetween(0, 10_000) - expected) < 1e-9, 'no bar time is lost or invented when a glide is cut');

    // Intents: executed, rejected/postponed and abandoned moves are all kept with reasons.
    tl.noteIntent({ id: 'intent-1', intendedBar: 4, action: 'cue_arm', status: 'executed' });
    tl.recordRejectedMove({ intendedBar: 5, action: 'cue_arm', reason: 'late', relatedRequestId: 'cmd-1' });
    tl.noteIntent({ id: 'intent-3', intendedBar: 5, beat: 3, action: 'cue_arm', status: 'abandoned', reason: 'user_override', relatedRequestId: 'cmd-1' });
    tl.record('cmd_armed', { requestId: 'cmd-1' });
    tl.record('cmd_received', { requestId: 'cmd-1' }); // retry of the same request id
    tl.record('control_disconnected');
    tl.record('control_restored');
    tl.record('revoked');

    const summary = tl.summary();
    assert.equal(summary.intentCount, 3);
    assert.equal(summary.rejectedIntentCount, 2, 'postponed + abandoned');
    assert.equal(summary.retryCount, 1, 'cmd_received twice for cmd-1 is one retry');
    assert.equal(summary.missingObservationCount, 3, 'first hop, declared gap and regressed clock');
    assert.equal(summary.eventCount, tl.snapshot().length);
    assert.ok(summary.durationMs > 0);
    assert.ok(summary.barSpan > 0);
    assert.ok(!summary.missingMilestones.includes('revoked'));
    assert.ok(summary.missingMilestones.includes('audible_verified'));

    const json = tl.toJSON();
    assert.equal(json.events.length, summary.eventCount);
    assert.equal(json.intents.length, 3);
    // Snapshot copies are detached from the live log.
    json.events[0].atMs = -1;
    assert.notEqual(tl.snapshot()[0].atMs, -1);

    // The ring buffer keeps the newest events.
    const ring = createPerformanceTimeline({ now: () => 0, maxEvents: 3 });
    for (let i = 0; i < 5; i += 1) ring.record('cmd_received', { atMs: i * 10, requestId: `c-${i}` });
    assert.equal(ring.snapshot().length, 3);
    assert.deepEqual(ring.snapshot().map((e) => e.requestId), ['c-2', 'c-3', 'c-4']);
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.07–08: hosted sync resilience
// ─────────────────────────────────────────────────────────────────────────────

test('DJ4.07–08 hosted sync: scheduled->applied for startup perform/take_control, per-item commandUpdateResults, lease renewal survives rejected receipts, reconnect fields', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_000_000;
        const service = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });
        const paired = await pairSession(handler, ['read', 'draft', 'perform', 'control'], 'wb-w1-main');
        const { sync, submit, status } = clientOf(handler, paired);

        // ── Startup perform: delivered, acked `scheduled`, then reported `applied` directly.
        const perf = await submit('perf-1', { type: 'perform', targetBar: 4, source: 's("bd*4")' });
        assert.equal(perf.status, 200, perf.text);
        assert.ok(perf.payload.ok && perf.payload.result.status === 'pending');

        const delivered = await sync();
        assert.equal(delivered.status, 200, delivered.text);
        assert.ok(delivered.payload.ok);
        assert.equal(delivered.payload.result.command?.requestId, 'perf-1');
        assert.equal(delivered.payload.result.command?.ttlMs, 10_000);
        // DJ4.08 reconnect fields are present on every owner sync.
        const r0 = delivered.payload.result;
        assert.equal(typeof r0.nextSafeBar, 'number');
        assert.equal(r0.leadTimeMs, 1_000);
        assert.equal(typeof r0.leadTimeBars, 'number');
        assert.ok(r0.sampleReadiness === 'unknown' || r0.sampleReadiness === 'ready' || r0.sampleReadiness === 'warming' || r0.sampleReadiness === 'degraded');
        assert.ok(r0.reconnect);
        assert.equal(r0.reconnect?.nextSafeBar, r0.nextSafeBar);
        assert.equal(r0.reconnect?.controllerState, r0.controllerState);
        assert.equal(r0.controllerState, 'ai_active', 'control scope without expiry is active AI control');

        now += 200;
        const acked = await sync({ commandAck: { requestId: 'perf-1', status: 'scheduled' } });
        assert.equal(acked.status, 200, acked.text);
        assert.ok(acked.payload.ok);
        assert.deepEqual(acked.payload.result.commandAckResult, { requestId: 'perf-1', accepted: true });
        assert.equal(acked.payload.result.command, null, 'a scheduled command is not re-delivered');

        now += 1_500;
        const applied = await sync({ commandUpdate: { requestId: 'perf-1', status: 'applied', actualBar: 4 } });
        assert.equal(applied.status, 200, applied.text);
        assert.ok(applied.payload.ok);
        assert.deepEqual(applied.payload.result.commandUpdateResults, [{ requestId: 'perf-1', accepted: true, status: 'applied' }]);
        const perfStatus = await status('perf-1');
        assert.ok(perfStatus.payload.ok);
        assert.equal(perfStatus.payload.result.status, 'applied');
        assert.equal(perfStatus.payload.result.actualBar, 4);

        // Duplicate receipt: the same `applied` update is idempotent, not a conflict.
        now += 100;
        const duplicate = await sync({ commandUpdate: { requestId: 'perf-1', status: 'applied', actualBar: 4 } });
        assert.equal(duplicate.status, 200, duplicate.text);
        assert.ok(duplicate.payload.ok);
        assert.deepEqual(duplicate.payload.result.commandUpdateResults, [{ requestId: 'perf-1', accepted: true, status: 'applied' }]);
        const afterDuplicate = await status('perf-1');
        assert.ok(afterDuplicate.payload.ok);
        assert.equal(afterDuplicate.payload.result.status, 'applied');

        // A late / impossible transition is rejected per item with HTTP 200, never 409.
        const invalid = await sync({ commandUpdate: { requestId: 'perf-1', status: 'completed' } });
        assert.equal(invalid.status, 200, 'a rejected receipt must not fail the sync');
        assert.ok(invalid.payload.ok);
        assert.equal(invalid.payload.result.commandUpdateResults?.[0].accepted, false);
        assert.equal(invalid.payload.result.commandUpdateResults?.[0].errorCode, 'invalid_ack');
        assert.ok((invalid.payload.result.commandUpdateResults?.[0].reason ?? '').length > 0);
        const afterInvalid = await status('perf-1');
        assert.ok(afterInvalid.payload.ok);
        assert.equal(afterInvalid.payload.result.status, 'applied');

        // ── Startup take_control (go_back): ack + applied in the SAME sync is coherent.
        const take = await submit('tc-1', { type: 'take_control', action: 'go_back' });
        assert.equal(take.status, 200, take.text);
        const takeDelivered = await sync();
        assert.ok(takeDelivered.payload.ok);
        assert.equal(takeDelivered.payload.result.command?.requestId, 'tc-1');
        now += 300;
        const takeApplied = await sync({
            commandAck: { requestId: 'tc-1', status: 'scheduled' },
            commandUpdate: { requestId: 'tc-1', status: 'applied', actualBar: 2 },
        });
        assert.equal(takeApplied.status, 200, takeApplied.text);
        assert.ok(takeApplied.payload.ok);
        assert.deepEqual(takeApplied.payload.result.commandAckResult, { requestId: 'tc-1', accepted: true });
        assert.deepEqual(takeApplied.payload.result.commandUpdateResults, [{ requestId: 'tc-1', accepted: true, status: 'applied' }]);
        const takeStatus = await status('tc-1');
        assert.ok(takeStatus.payload.ok);
        assert.equal(takeStatus.payload.result.status, 'applied');
        assert.equal(takeStatus.payload.result.actualBar, 2);

        // ── Per-item isolation inside one batch: valid item applies, invalid items are reported.
        const third = await submit('perf-3', { type: 'perform', targetBar: 6, source: 's("bd sd")' });
        assert.equal(third.status, 200, third.text);
        assert.ok((await sync()).payload.ok);
        now += 300;
        assert.ok((await sync({ commandAck: { requestId: 'perf-3', status: 'scheduled' } })).payload.ok);
        now += 300;
        const batch = await sync({
            commandUpdates: [
                { requestId: 'perf-3', status: 'applied', actualBar: 6 },
                { requestId: 'ghost', status: 'applied', actualBar: 1 },
                { requestId: 'perf-1', status: 'cancelled', reason: 'stopped' },
            ],
        });
        assert.equal(batch.status, 200, batch.text);
        assert.ok(batch.payload.ok);
        const results = batch.payload.result.commandUpdateResults ?? [];
        assert.equal(results.length, 3);
        assert.deepEqual(results[0], { requestId: 'perf-3', accepted: true, status: 'applied' });
        assert.equal(results[1].requestId, 'ghost');
        assert.equal(results[1].accepted, false);
        assert.equal(results[1].errorCode, 'invalid_ack');
        assert.equal(results[2].requestId, 'perf-1');
        assert.equal(results[2].accepted, false, 'applied -> cancelled is not a valid transition');
        const thirdStatus = await status('perf-3');
        assert.ok(thirdStatus.payload.ok);
        assert.equal(thirdStatus.payload.result.status, 'applied');
        assert.equal(thirdStatus.payload.result.actualBar, 6);

        // ── P0 regression: rejected receipts must not block lease renewal.
        now += 20_000; // 20 s since the last sync; still inside the 30 s browser lease
        const renewed = await sync({
            commandUpdate: { requestId: 'not-a-command', status: 'applied', actualBar: 1 },
        });
        assert.equal(renewed.status, 200, 'unknown command receipt is HTTP 200 with accepted:false');
        assert.ok(renewed.payload.ok);
        assert.equal(renewed.payload.result.commandUpdateResults?.[0].accepted, false);
        assert.equal(renewed.payload.result.expiresAt, now + 20 * 60_000, 'expiresAt slides with this sync');
        assert.equal(renewed.payload.result.paired, true);

        // 29 s later the browser lease is measured from the rejected-receipt sync, so the session lives.
        now += 29_000;
        const stillAlive = await sync();
        assert.equal(stillAlive.status, 200, 'a rejected receipt earlier must not have prevented lastBrowserSyncAt renewal');
        assert.ok(stillAlive.payload.ok);
        assert.equal(stillAlive.payload.result.paired, true);
        assert.equal(stillAlive.payload.result.expiresAt, now + 20 * 60_000);
        assert.equal(stillAlive.payload.result.controllerState, 'ai_active');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.08: reconnect state across cold / warm / failed-sample startups
// ─────────────────────────────────────────────────────────────────────────────

test('DJ4.08 reconnect state: cold, warm and failed-sample startups, meter-aware nextSafeBar and controller ownership', async () => {
    const harness = await createFileHarness();
    try {
        let now = 2_000_000;
        const service = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });
        const paired = await pairSession(handler, ['read', 'draft', 'perform'], 'wb-w1-reconnect');
        const { sync } = clientOf(handler, paired);

        // Cold start: idle, no hearing yet -> unknown readiness, bar 1 beat 1 -> next safe bar 2.
        const cold = await sync({}, takeSnapshot({ state: 'idle', bar: 1, beatInBar: 1 }));
        assert.ok(cold.payload.ok);
        assert.equal(cold.payload.result.sampleReadiness, 'unknown');
        assert.equal(cold.payload.result.nextSafeBar, 2);
        assert.equal(cold.payload.result.leadTimeBars, 1);
        assert.equal(cold.payload.result.leadTimeMs, 1_000);
        assert.equal(cold.payload.result.controllerState, 'idle');
        assert.equal(cold.payload.result.reconnect?.bar, 1);
        assert.equal(cold.payload.result.reconnect?.beat, 1);
        assert.equal(cold.payload.result.reconnect?.bpm, 120);
        assert.equal(cold.payload.result.reconnect?.meter, '4/4');

        // Warming samples (blocked start): readiness 'warming'.
        const warming = await sync({}, takeSnapshot({ state: 'idle', bar: 1, beatInBar: 1, startBlockedReason: 'Samples are still warming up.' }));
        assert.ok(warming.payload.ok);
        assert.equal(warming.payload.result.sampleReadiness, 'warming');
        assert.equal(warming.payload.result.nextSafeBar, 2);

        // Failed samples (blocked start): readiness 'degraded'.
        const failed = await sync({}, takeSnapshot({ state: 'idle', bar: 1, beatInBar: 1, startBlockedReason: '3 samples failed to load: kalimba, steinway' }));
        assert.ok(failed.payload.ok);
        assert.equal(failed.payload.result.sampleReadiness, 'degraded');

        // Idle with a hearing reading is ready.
        const idleHeard = await sync({}, takeSnapshot({ state: 'idle', bar: 1, beatInBar: 1, hearing: HEARING_SAMPLE }));
        assert.ok(idleHeard.payload.ok);
        assert.equal(idleHeard.payload.result.sampleReadiness, 'ready');

        // Warm running take: bar 3 beat 3 at 120 BPM in 4/4 -> exactly 1 000 ms left in the bar, still safe for bar 4.
        const warmEdge = await sync({}, takeSnapshot({ state: 'running', bar: 3, beatInBar: 3 }));
        assert.ok(warmEdge.payload.ok);
        assert.equal(warmEdge.payload.result.sampleReadiness, 'ready');
        assert.equal(warmEdge.payload.result.nextSafeBar, 4);
        assert.equal(warmEdge.payload.result.leadTimeBars, 1);

        // Bar 3 beat 4 -> 500 ms left < lead -> next safe bar is 5 (2 bars ahead).
        const lateBar = await sync({}, takeSnapshot({ state: 'running', bar: 3, beatInBar: 4 }));
        assert.ok(lateBar.payload.ok);
        assert.equal(lateBar.payload.result.nextSafeBar, 5);
        assert.equal(lateBar.payload.result.leadTimeBars, 2);

        // Meter-aware: 3/4 at 120 BPM is 1 500 ms per bar; beat 2 leaves 1 000 ms (safe), beat 3 leaves 500 ms (skip a bar).
        const waltzSafe = await sync({}, takeSnapshot({ state: 'running', bar: 3, beatInBar: 2, meter: '3/4' }));
        assert.ok(waltzSafe.payload.ok);
        assert.equal(waltzSafe.payload.result.nextSafeBar, 4);
        assert.equal(waltzSafe.payload.result.reconnect?.meter, '3/4');
        const waltzLate = await sync({}, takeSnapshot({ state: 'running', bar: 3, beatInBar: 3, meter: '3/4' }));
        assert.ok(waltzLate.payload.ok);
        assert.equal(waltzLate.payload.result.nextSafeBar, 5);
        assert.equal(waltzLate.payload.result.leadTimeBars, 2);

        // Tempo-aware: 60 BPM in 4/4 is 4 000 ms per bar; beat 4 leaves 1 000 ms (safe).
        const slow = await sync({}, takeSnapshot({ state: 'running', bar: 2, beatInBar: 4, bpm: 60 }));
        assert.ok(slow.payload.ok);
        assert.equal(slow.payload.result.nextSafeBar, 3);
        assert.equal(slow.payload.result.leadTimeBars, 1);

        // Tail counts as ready; ended does not.
        const tail = await sync({}, takeSnapshot({ state: 'tail', bar: 4, beatInBar: 2 }));
        assert.ok(tail.payload.ok);
        assert.equal(tail.payload.result.sampleReadiness, 'ready');
        const ended = await sync({}, takeSnapshot({ state: 'ended', bar: 4, beatInBar: 2 }));
        assert.ok(ended.payload.ok);
        assert.equal(ended.payload.result.sampleReadiness, 'unknown');

        // Controller ownership: no control scope -> idle while syncing, disconnected_holding after > half the 30 s lease.
        now += 10_000;
        const fresh = await sync();
        assert.ok(fresh.payload.ok);
        assert.equal(fresh.payload.result.controllerState, 'idle');
        now += 16_000; // 16 s > browserLeaseMs / 2 (15 s)
        const holding = await sync();
        assert.ok(holding.payload.ok);
        assert.equal(holding.payload.result.controllerState, 'disconnected_holding');
        assert.equal(holding.payload.result.reconnect?.controllerState, 'disconnected_holding');
        now += 5_000;
        const back = await sync();
        assert.ok(back.payload.ok);
        assert.equal(back.payload.result.controllerState, 'idle', 'a prompt sync clears disconnected_holding');
    } finally {
        await harness.cleanup();
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.09–10: deterministic early-move arm-or-reject in browser-perform
// ─────────────────────────────────────────────────────────────────────────────

interface ClockBox {
    clock: BrowserMusicalClock | null;
}

function makePerformBrowser(clockRef: ClockBox, now: () => number) {
    const activity: BrowserPerformActivity[] = [];
    const executed: string[] = [];
    const session = createBrowserPerformSession({
        allowed: true,
        isAudioUnlocked: () => true,
        execute: () => true,
        performer: {
            check: (command) => ({ ok: true, targetBar: command.targetBar ?? 5 }),
            execute: (_command, requestId) => {
                executed.push(requestId);
                return true;
            },
        },
        takeControl: {
            check: (command) => ({ ok: true, targetBar: command.bars ?? 4 }),
            execute: (_command, requestId) => {
                executed.push(requestId);
                return true;
            },
        },
        onAction: (event) => activity.push(event),
        now,
        musicalClock: () => clockRef.clock,
    });
    return { session, activity, executed };
}

function performDelivery(requestId: string, targetBar: number, ttlMs = 10_000) {
    return { requestId, command: { type: 'perform', targetBar, source: 's("bd sd")' }, ttlMs };
}

function deliverPerform(browser: ReturnType<typeof makePerformBrowser>, requestId: string, targetBar: number) {
    const attempt = browser.session.beginSync();
    browser.session.acceptSync(attempt, { paired: true, command: performDelivery(requestId, targetBar) });
    return attempt;
}

test('DJ4.09–10 browser early-move: moves before/at/after Bar 1 and inside the lead window are armed or rejected deterministically with earliestSafeBar + retryAfterMs', () => {
    assert.equal(BROWSER_PERFORM_LEAD_MS, 1_000);
    let now = 0;
    const clockRef: ClockBox = { clock: null };
    const cases: Array<{
        name: string;
        clock: BrowserMusicalClock;
        targetBar: number;
        expect: 'armed' | 'late';
        earliestSafeBar: number;
        retryAfterMs?: number;
    }> = [
        { name: 'before bar 1 (bar 0 beat 1), target bar 1', clock: { bar: 0, beat: 1, bpm: 120 }, targetBar: 1, expect: 'armed', earliestSafeBar: 1 },
        { name: 'at bar 1 beat 1, target bar 1 has already begun', clock: { bar: 1, beat: 1, bpm: 120 }, targetBar: 1, expect: 'late', earliestSafeBar: 2, retryAfterMs: 0 },
        { name: 'after bar 1 (bar 2 beat 2), target bar 1 is in the past', clock: { bar: 2, beat: 2, bpm: 120 }, targetBar: 1, expect: 'late', earliestSafeBar: 3, retryAfterMs: 0 },
        { name: 'bar 3 beat 1, target bar 4 (2 000 ms lead)', clock: { bar: 3, beat: 1, bpm: 120 }, targetBar: 4, expect: 'armed', earliestSafeBar: 4 },
        { name: 'bar 3 beat 3, target bar 4 (exactly 1 000 ms lead)', clock: { bar: 3, beat: 3, bpm: 120 }, targetBar: 4, expect: 'armed', earliestSafeBar: 4 },
        { name: 'bar 3 beat 3.5, target bar 4 (750 ms lead)', clock: { bar: 3, beat: 3.5, bpm: 120 }, targetBar: 4, expect: 'late', earliestSafeBar: 5, retryAfterMs: 750 },
        { name: 'bar 3 beat 3.5, target bar 5 (safe retry target)', clock: { bar: 3, beat: 3.5, bpm: 120 }, targetBar: 5, expect: 'armed', earliestSafeBar: 5 },
        { name: 'bar 3 beat 4, target bar 4 (500 ms lead)', clock: { bar: 3, beat: 4, bpm: 120 }, targetBar: 4, expect: 'late', earliestSafeBar: 5, retryAfterMs: 500 },
        { name: 'bar 3 beat 4.75, target bar 4 (125 ms lead)', clock: { bar: 3, beat: 4.75, bpm: 120 }, targetBar: 4, expect: 'late', earliestSafeBar: 5, retryAfterMs: 125 },
        { name: '3/4 bar 3 beat 2, target bar 4 (exactly 1 000 ms lead)', clock: { bar: 3, beat: 2, bpm: 120, meter: '3/4' }, targetBar: 4, expect: 'armed', earliestSafeBar: 4 },
        { name: '3/4 bar 3 beat 3, target bar 4 (500 ms lead)', clock: { bar: 3, beat: 3, bpm: 120, meter: '3/4' }, targetBar: 4, expect: 'late', earliestSafeBar: 5, retryAfterMs: 500 },
        { name: '7/8 bar 3 beat 2.5, target bar 4 (exactly 1 000 ms lead)', clock: { bar: 3, beat: 2.5, bpm: 120, meter: '7/8' }, targetBar: 4, expect: 'armed', earliestSafeBar: 4 },
        { name: '7/8 bar 3 beat 3, target bar 4 (750 ms lead)', clock: { bar: 3, beat: 3, bpm: 120, meter: '7/8' }, targetBar: 4, expect: 'late', earliestSafeBar: 5, retryAfterMs: 750 },
        { name: '60 BPM bar 2 beat 4, target bar 3 (exactly 1 000 ms lead)', clock: { bar: 2, beat: 4, bpm: 60 }, targetBar: 3, expect: 'armed', earliestSafeBar: 3 },
        { name: '60 BPM bar 2 beat 4.5, target bar 3 (500 ms lead)', clock: { bar: 2, beat: 4.5, bpm: 60 }, targetBar: 3, expect: 'late', earliestSafeBar: 4, retryAfterMs: 500 },
    ];

    cases.forEach((entry, index) => {
        clockRef.clock = entry.clock;
        const browser = makePerformBrowser(clockRef, () => now);
        assert.equal(browser.session.earliestSafeBar(), entry.earliestSafeBar, `${entry.name}: earliestSafeBar()`);
        const requestId = `early-${index}`;
        deliverPerform(browser, requestId, entry.targetBar);
        const attempt = browser.session.beginSync();
        const ack = attempt.commandAck;
        assert.ok(ack, `${entry.name}: ack must be queued`);
        if (entry.expect === 'armed') {
            assert.deepEqual(ack, { requestId, status: 'armed', targetBar: entry.targetBar }, entry.name);
            assert.equal(browser.session.earlyMove(requestId), undefined, `${entry.name}: no early-move detail when armed`);
            browser.session.acceptSync(attempt, { paired: true, commandAckResult: { requestId, accepted: true } });
            assert.deepEqual(browser.executed, [requestId], `${entry.name}: armed move executes exactly once`);
            assert.equal(browser.activity.at(-1)?.status, 'executed', entry.name);
        } else {
            assert.deepEqual(ack, { requestId, status: 'rejected', reason: 'late' }, entry.name);
            assert.deepEqual(
                browser.session.earlyMove(requestId),
                { earliestSafeBar: entry.earliestSafeBar, retryAfterMs: entry.retryAfterMs, reason: 'late' },
                `${entry.name}: earlyMove()`,
            );
            browser.session.acceptSync(attempt, { paired: true, commandAckResult: { requestId, accepted: true } });
            assert.deepEqual(browser.executed, [], `${entry.name}: rejected move never executes`);
            const last = browser.activity.at(-1);
            assert.equal(last?.status, 'rejected', entry.name);
            assert.equal(last?.status === 'rejected' ? last.reason : undefined, 'late', entry.name);
            const earlyMove = last?.status === 'rejected' ? last.earlyMove : undefined;
            assert.deepEqual(
                earlyMove,
                { earliestSafeBar: entry.earliestSafeBar, retryAfterMs: entry.retryAfterMs, reason: 'late' },
                `${entry.name}: onAction carries the early-move detail`,
            );
        }
    });

    // take_control moves go through the same gate.
    now = 0;
    clockRef.clock = { bar: 3, beat: 4.5, bpm: 120 };
    const take = makePerformBrowser(clockRef, () => now);
    const takeDeliverAttempt = take.session.beginSync();
    take.session.acceptSync(takeDeliverAttempt, {
        paired: true,
        command: { requestId: 'tc-early', command: { type: 'take_control', action: 'go_back', bars: 4 }, ttlMs: 10_000 },
    });
    const takeAckAttempt = take.session.beginSync();
    assert.deepEqual(takeAckAttempt.commandAck, { requestId: 'tc-early', status: 'rejected', reason: 'late' });
    assert.deepEqual(take.session.earlyMove('tc-early'), { earliestSafeBar: 5, retryAfterMs: 250, reason: 'late' });
    take.session.acceptSync(takeAckAttempt, { paired: true, commandAckResult: { requestId: 'tc-early', accepted: true } });
    assert.deepEqual(take.executed, []);
    const takeRejected = take.activity.at(-1);
    assert.equal(takeRejected?.status === 'rejected' ? takeRejected.reason : undefined, 'late');
    assert.deepEqual(takeRejected?.status === 'rejected' ? takeRejected.earlyMove : undefined, { earliestSafeBar: 5, retryAfterMs: 250, reason: 'late' });

    // A take_control move with a safe bar is armed.
    clockRef.clock = { bar: 3, beat: 1, bpm: 120 };
    const safeTake = makePerformBrowser(clockRef, () => now);
    const safeDeliverAttempt = safeTake.session.beginSync();
    safeTake.session.acceptSync(safeDeliverAttempt, {
        paired: true,
        command: { requestId: 'tc-safe', command: { type: 'take_control', action: 'go_back', bars: 5 }, ttlMs: 10_000 },
    });
    const safeAckAttempt = safeTake.session.beginSync();
    assert.deepEqual(safeAckAttempt.commandAck, { requestId: 'tc-safe', status: 'armed', targetBar: 5 });
    safeTake.session.acceptSync(safeAckAttempt, { paired: true, commandAckResult: { requestId: 'tc-safe', accepted: true } });
    assert.deepEqual(safeTake.executed, ['tc-safe']);

    // Without a musical clock the gate is not applied (legacy behaviour is preserved).
    clockRef.clock = null;
    const noClock = makePerformBrowser(clockRef, () => now);
    assert.equal(noClock.session.earliestSafeBar(), null);
    deliverPerform(noClock, 'legacy', 1);
    const legacyAttempt = noClock.session.beginSync();
    assert.deepEqual(legacyAttempt.commandAck, { requestId: 'legacy', status: 'armed', targetBar: 1 });
    assert.equal(noClock.session.earlyMove('legacy'), undefined);
    noClock.session.acceptSync(legacyAttempt, { paired: true, commandAckResult: { requestId: 'legacy', accepted: true } });
    assert.deepEqual(noClock.executed, ['legacy']);

    // A port that itself answers `late` with a detail has it carried through (retryAfterMs rounded up).
    clockRef.clock = null;
    const portLateActivity: BrowserPerformActivity[] = [];
    const portLate = createBrowserPerformSession({
        allowed: true,
        isAudioUnlocked: () => true,
        execute: () => true,
        performer: {
            check: () => ({ ok: false, reason: 'late', earliestSafeBar: 7, retryAfterMs: 333.2 }),
            execute: () => {
                throw new Error('must not execute a late move');
            },
        },
        onAction: (event) => portLateActivity.push(event),
        now: () => 0,
    });
    const portLateDeliver = portLate.beginSync();
    portLate.acceptSync(portLateDeliver, { paired: true, command: performDelivery('port-late', 6) });
    const portLateAck = portLate.beginSync();
    assert.deepEqual(portLateAck.commandAck, { requestId: 'port-late', status: 'rejected', reason: 'late' });
    assert.deepEqual(portLate.earlyMove('port-late'), { earliestSafeBar: 7, retryAfterMs: 334, reason: 'late' });
    portLate.acceptSync(portLateAck, { paired: true, commandAckResult: { requestId: 'port-late', accepted: true } });
    assert.equal(portLateActivity.at(-1)?.status, 'rejected');
    const portLateLast = portLateActivity.at(-1);
    assert.deepEqual(portLateLast?.status === 'rejected' ? portLateLast.earlyMove : undefined, { earliestSafeBar: 7, retryAfterMs: 334, reason: 'late' });
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.11–12: lease boundaries, exactly-once, receipts, disconnect/reconnect, revocation
// ─────────────────────────────────────────────────────────────────────────────

test('DJ4.11–12 30 s and 60 s lease boundaries, exactly-once execution and duplicate / delayed / out-of-order receipts (server + browser loop)', async () => {
    const harness = await createFileHarness();
    try {
        // ── 30 s default browser lease: alive at 29 999 ms, expired at exactly 30 000 ms.
        let now = 5_000_000;
        const service = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });
        const paired = await pairSession(handler, ['read', 'draft', 'perform', 'control'], 'wb-w1-lease30');
        const { sync, submit } = clientOf(handler, paired);
        const clockRef: ClockBox = { clock: { bar: 3, beat: 1, bpm: 120 } };
        const browser = makePerformBrowser(clockRef, () => now);

        const submitPerf = await submit('p-1', { type: 'perform', targetBar: 5, source: 's("bd sd")' });
        assert.equal(submitPerf.status, 200, submitPerf.text);

        // 1. Browser begins a sync and receives the command.
        const a1 = browser.session.beginSync();
        const s1 = await sync(a1 as Record<string, unknown>);
        assert.equal(s1.status, 200, s1.text);
        assert.ok(s1.payload.ok);
        assert.equal(s1.payload.result.command?.requestId, 'p-1');
        browser.session.acceptSync(a1, s1.payload.result);

        // 2. Next sync carries the armed ack; server accepts it and the move executes exactly once.
        now += 100;
        const a2 = browser.session.beginSync();
        assert.deepEqual(a2.commandAck, { requestId: 'p-1', status: 'armed', targetBar: 5 });
        const s2 = await sync(a2 as Record<string, unknown>);
        assert.equal(s2.status, 200, s2.text);
        assert.ok(s2.payload.ok);
        assert.deepEqual(s2.payload.result.commandAckResult, { requestId: 'p-1', accepted: true });
        assert.equal(s2.payload.result.command, null);
        browser.session.acceptSync(a2, s2.payload.result);
        assert.deepEqual(browser.executed, ['p-1'], 'armed move executes exactly once');
        assert.equal(browser.activity.at(-1)?.status, 'executed');

        // 3. Delayed duplicate of the same ack: rejected by the server and never re-executes.
        now += 100;
        const duplicate = await sync({ commandAck: a2.commandAck });
        assert.equal(duplicate.status, 200, duplicate.text);
        assert.ok(duplicate.payload.ok);
        assert.deepEqual(duplicate.payload.result.commandAckResult, { requestId: 'p-1', accepted: false });
        assert.equal(duplicate.payload.result.command, null);
        assert.deepEqual(browser.executed, ['p-1']);

        // 4. Out-of-order receipt: a stale `scheduled` ack arrives after the move was armed.
        now += 100;
        const staleAck = await sync({ commandAck: { requestId: 'p-1', status: 'scheduled' } });
        assert.equal(staleAck.status, 200, staleAck.text);
        assert.ok(staleAck.payload.ok);
        assert.deepEqual(staleAck.payload.result.commandAckResult, { requestId: 'p-1', accepted: false });
        assert.deepEqual(browser.executed, ['p-1']);

        // 5. Lease boundary from the last successful sync (30 000 ms default).
        now += 29_999;
        const alive = await sync();
        assert.equal(alive.status, 200, '29 999 ms after the last sync the lease is still alive');
        assert.ok(alive.payload.ok);
        assert.equal(alive.payload.result.paired, true);
        now += 30_000; // exactly browserLeaseMs after the sync above
        const expired = await sync();
        assert.equal(expired.status, 401, 'exactly 30 000 ms after the last sync the session is expired');
        assert.equal(expired.payload.ok, false);
        if (!expired.payload.ok) assert.equal(expired.payload.error.code, 'unauthorized');

        // A session that never synced expires at exactly 30 000 ms after pairing.
        const fresh = await pairSession(handler, ['read', 'draft', 'perform'], 'wb-w1-lease30-fresh');
        const freshClient = clientOf(handler, fresh);
        now += 30_000;
        const freshExpired = await freshClient.sync();
        assert.equal(freshExpired.status, 401);

        // ── 60 s configured lease: alive at 59 999 ms, expired at exactly 60 000 ms.
        let now60 = 9_000_000;
        const service60 = new HostedPairingService({ store: harness.openStore(), now: () => now60, browserLeaseMs: 60_000 });
        const handler60 = createHostedPairingHttpHandler(service60, { allowedOrigins: [PROD_ORIGIN] });
        const paired60 = await pairSession(handler60, ['read', 'draft', 'perform'], 'wb-w1-lease60');
        const c60 = clientOf(handler60, paired60);
        now60 += 59_999;
        const alive60 = await c60.sync();
        assert.equal(alive60.status, 200, '59 999 ms into a 60 s lease the session is alive');
        now60 += 60_000;
        const expired60 = await c60.sync();
        assert.equal(expired60.status, 401, 'exactly 60 000 ms after the last sync the 60 s lease expires');
    } finally {
        await harness.cleanup();
    }
});

test('DJ4.12 mid-transition disconnect/reconnect never double-executes, and revocation during reconnect closes the browser session', async () => {
    const harness = await createFileHarness();
    try {
        let now = 7_000_000;
        const service = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });
        const paired = await pairSession(handler, ['read', 'draft', 'perform', 'control'], 'wb-w1-reconnect-browser');
        const { sync, submit } = clientOf(handler, paired);
        const clockRef: ClockBox = { clock: { bar: 4, beat: 1, bpm: 120 } };
        const browser = makePerformBrowser(clockRef, () => now);

        assert.equal((await submit('p-2', { type: 'perform', targetBar: 5, source: 's("bd sd")' })).status, 200);

        // Deliver the command; the browser arms it and begins the ack sync.
        const a1 = browser.session.beginSync();
        const s1 = await sync(a1 as Record<string, unknown>);
        assert.ok(s1.payload.ok);
        browser.session.acceptSync(a1, s1.payload.result);
        const a2 = browser.session.beginSync();
        assert.deepEqual(a2.commandAck, { requestId: 'p-2', status: 'armed', targetBar: 5 });

        // The connection drops mid-transition before the ack reaches the server.
        browser.session.failSync(a2);
        assert.equal(browser.session.hasPendingAck(), false);
        assert.equal(browser.activity.at(-1)?.status, 'rejected');
        const dropped = browser.activity.at(-1);
        assert.equal(dropped?.status === 'rejected' ? dropped.reason : undefined, 'unconfirmed');
        assert.deepEqual(browser.executed, []);

        // Reconnect: the server still has the command pending, so it re-delivers it; the browser remembers
        // the request id and refuses to execute it a second time.
        now += 500;
        const a3 = browser.session.beginSync();
        const s3 = await sync(a3 as Record<string, unknown>);
        assert.equal(s3.status, 200, s3.text);
        assert.ok(s3.payload.ok);
        assert.equal(s3.payload.result.command?.requestId, 'p-2');
        browser.session.acceptSync(a3, s3.payload.result);
        assert.equal(browser.session.hasPendingAck(), false, 'a replayed request id is never re-acked or re-executed');
        assert.deepEqual(browser.executed, []);
        assert.equal(browser.activity.at(-1)?.status, 'rejected');

        // Once the 10 s command TTL passes the server stops delivering it.
        now += 10_000;
        const afterExpiry = await sync();
        assert.ok(afterExpiry.payload.ok);
        assert.equal(afterExpiry.payload.result.command, null);

        // ── Revocation during reconnect.
        assert.equal((await submit('p-3', { type: 'perform', targetBar: 6, source: 's("bd sd")' })).status, 200);
        now += 100;
        const a4 = browser.session.beginSync();
        const s4 = await sync(a4 as Record<string, unknown>);
        assert.ok(s4.payload.ok);
        assert.equal(s4.payload.result.command?.requestId, 'p-3');
        browser.session.acceptSync(a4, s4.payload.result);
        assert.equal(browser.session.hasPendingAck(), true);

        // The musician revokes the pairing while the browser is disconnected.
        const revoked = await callJson<{ revoked: true }>(handler, `/owner/${paired.owner.sessionId}/revoke`, {
            method: 'POST',
            headers: paired.ownerHeaders,
            body: {},
        });
        assert.equal(revoked.status, 200, revoked.text);
        const afterRevoke = await sync();
        assert.equal(afterRevoke.status, 401, 'the revoked pairing can no longer sync');

        // The browser learns the pairing is gone; the pending move is cleared, never executed.
        const a5 = browser.session.beginSync();
        assert.ok(a5.commandAck, 'the pending ack is still in flight when revocation arrives');
        browser.session.acceptSync(a5, { paired: false });
        assert.equal(browser.session.hasPendingAck(), false);
        assert.equal(browser.activity.at(-1)?.status, 'rejected');
        const revokedLast = browser.activity.at(-1);
        assert.equal(revokedLast?.status === 'rejected' ? revokedLast.reason : undefined, 'disconnected');
        assert.deepEqual(browser.executed, []);
        // A closed session neither acks nor accepts new deliveries.
        assert.deepEqual(browser.session.beginSync(), {});
        const closedAttempt = browser.session.beginSync();
        browser.session.acceptSync(closedAttempt, { paired: true, command: performDelivery('p-after-close', 7) });
        assert.equal(browser.session.hasPendingAck(), false);
        assert.deepEqual(browser.executed, []);
    } finally {
        await harness.cleanup();
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.13–15: Ears v3
// ─────────────────────────────────────────────────────────────────────────────

function spectrumOf(samples: Float32Array): Float32Array {
    const size = samples.length, re = new Float64Array(size), im = new Float64Array(size), bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
        let place = 0;
        for (let bit = 0, rest = i; bit < bits; bit++, rest >>= 1) place = (place << 1) | (rest & 1);
        re[place] = samples[i] * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / size) + 0.08 * Math.cos((4 * Math.PI * i) / size));
    }
    for (let length = 2; length <= size; length *= 2) {
        for (let step = 0; step < length / 2; step++) {
            const cos = Math.cos((-2 * Math.PI * step) / length);
            const sin = Math.sin((-2 * Math.PI * step) / length);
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
    return Float32Array.from({ length: size / 2 }, (_, i) => 20 * Math.log10(Math.max(1e-12, Math.hypot(re[i], im[i]) / size)));
}

const SAMPLE_RATE = 48_000;

function toneMoment(hz: number, level: number, rate = SAMPLE_RATE) {
    const samples = Float32Array.from({ length: SPECTRUM }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate));
    const side = { samples, spectrum: spectrumOf(samples) };
    return momentOf([side, side], rate);
}

const SILENT = toneMoment(45, 0);

test('DJ4.13–14 Ears v3: 4-band FOH split (45 / 110 / 170 Hz + silent probes), metadata and 2-bar before/after cue delta', () => {
    // Each probe lands in its own band; sub is strictly below 60 Hz, lowMid 60–200 Hz.
    const probe = (hz: number) => {
        const ears = new Ears();
        const moment = toneMoment(hz, 0.5);
        for (let i = 0; i < 20; i += 1) ears.add(moment, { bass: moment });
        const v3 = ears.readV3();
        assert.ok(v3, `readV3() must return a reading for ${hz} Hz`);
        return v3;
    };

    const sub = probe(45);
    assert.ok(sub.mix.bands.sub > -15, `45 Hz must sit in the sub band, got ${sub.mix.bands.sub}`);
    assert.ok(sub.mix.bands.lowMid < sub.mix.bands.sub - 10, `45 Hz must not leak into lowMid: ${sub.mix.bands.lowMid}`);
    assert.ok(sub.mix.bands.mid <= -60 && sub.mix.bands.high <= -60);

    const lowMid110 = probe(110);
    assert.ok(lowMid110.mix.bands.lowMid > -15, `110 Hz must sit in lowMid, got ${lowMid110.mix.bands.lowMid}`);
    assert.ok(lowMid110.mix.bands.sub < -50, `110 Hz must not count as sub, got ${lowMid110.mix.bands.sub}`);

    const lowMid170 = probe(170);
    assert.ok(lowMid170.mix.bands.lowMid > -15, `170 Hz must sit in lowMid, got ${lowMid170.mix.bands.lowMid}`);
    assert.ok(lowMid170.mix.bands.sub < -50, `170 Hz must not count as sub, got ${lowMid170.mix.bands.sub}`);
    assert.ok(lowMid170.mix.bands.lowMid > lowMid170.mix.bands.mid + 10);

    const mid = probe(1_000);
    assert.ok(mid.mix.bands.mid > -15 && mid.mix.bands.sub < -60 && mid.mix.bands.lowMid < -60);

    const high = probe(6_000);
    assert.ok(high.mix.bands.high > -15 && high.mix.bands.sub < -60 && high.mix.bands.lowMid < -60);

    // Silent probe: every band floors at -70 dB and the loudness is silence.
    const silent = new Ears();
    for (let i = 0; i < 20; i += 1) silent.add(SILENT, { bass: SILENT });
    const silentV3 = silent.readV3();
    assert.ok(silentV3);
    assert.deepEqual(silentV3.mix.bands, { sub: -70, lowMid: -70, mid: -70, high: -70 });
    assert.equal(silentV3.mix.loudness, -70);
    assert.deepEqual(silentV3.meta.silentStems, ['bass']);

    // Fewer than 10 moments: no reading yet.
    const tooFew = new Ears();
    tooFew.add(toneMoment(45, 0.5), {});
    assert.equal(tooFew.readV3(), null);

    // Metadata: tap point, window, coverage, age, missing samples and silent stems stay distinct.
    const ears = new Ears();
    const low = toneMoment(45, 0.5);
    const bassStem = toneMoment(100, 0.5);
    for (let i = 0; i < 40; i += 1) ears.add(low, { bass: bassStem, drums: SILENT });
    ears.setTapPoint('post_limiter_master');
    ears.setMissingSamples(['kalimba', 'kalimba', 'steinway', '']);
    ears.noteMissingSample('vcsl_sd');
    ears.setStaleDuringReconnect(true);
    ears.setSpeakerHealth(speakerHealthReport({ captureMode: 'wav', status: 'degraded', underrunCount: 2 }));
    const v3 = ears.readV3();
    assert.ok(v3);
    assert.equal(v3.meta.tapPoint, 'post_limiter_master');
    assert.equal(v3.meta.windowSec, 8);
    assert.equal(v3.meta.coverageRatio, 0.5, '40 of 80 frames of the 8 s window');
    assert.ok(v3.meta.ageMs >= 0 && v3.meta.ageMs < 5_000);
    assert.deepEqual(v3.meta.missingSamples, ['kalimba', 'steinway', 'vcsl_sd']);
    assert.deepEqual(v3.meta.silentStems, ['drums'], 'a loaded but resting stem is silent, never "missing"');
    assert.equal(v3.meta.staleDuringReconnect, true);
    assert.equal(v3.speakerHealth?.captureMode, 'wav');
    assert.equal(v3.speakerHealth?.underrunCount, 2);
    assert.ok((v3.mix.crestFactorDb ?? 0) > 0, 'crest factor is reported');

    // The v1 reading stays untouched and describeReading() adds the v3 detail around it.
    const v1 = ears.read();
    assert.ok(v1);
    assert.equal('bands' in v1.mix, false, 'SoundReading is unchanged for v1.3 wire compatibility');
    assert.equal('meta' in v1, false);
    const described = ears.describeReading(v1.mix);
    assert.ok(described);
    assert.equal(described.meta.tapPoint, 'post_limiter_master');
    assert.deepEqual(described.mix.bands, v3.mix.bands);
    assert.equal(described.mix.loudness, v1.mix.loudness);

    // fohBandsOf falls back to the legacy 3-band areas when a moment has no `foh` split.
    const legacy = fohBandsOf([{ peak: 0.1, areas: [1, 0, 0], octaves: [] }]);
    assert.equal(legacy.sub, -70);
    assert.equal(legacy.lowMid, 0);

    // 2-bar before/after delta: at 120 BPM a bar is 2 000 ms = 20 ticks; the window holds 40 ticks per side.
    const cueEars = new Ears();
    const loud = toneMoment(45, 0.5);
    const quiet = toneMoment(45, 0.1);
    for (let i = 0; i < 40; i += 1) cueEars.add(loud, { bass: loud });
    cueEars.markCue({ requestId: 'cue-1', affectedPart: 'bass', actualBar: 9, barMs: 2_000 });
    for (let i = 0; i < 40; i += 1) cueEars.add(quiet, { bass: quiet });
    const delta = cueEars.readV3()?.beforeAfterDelta;
    assert.ok(delta, 'a full 2-bar before and after window yields a delta');
    assert.equal(delta.requestId, 'cue-1');
    assert.equal(delta.affectedPart, 'bass');
    assert.equal(delta.actualBar, 9);
    assert.equal(delta.uncertainty, 'low', 'both windows are complete');
    assert.ok(Math.abs(delta.deltaLufs - -13.98) < 0.5, `-14 dB level change, got ${delta.deltaLufs}`);
    assert.ok(Math.abs(delta.deltaSubDb - -13.98) < 1.0, `-14 dB sub change, got ${delta.deltaSubDb}`);
    assert.equal(delta.staleDuringReconnect, undefined);

    // Deck changes cannot be isolated from the Ears mix tap: uncertainty is high.
    const deckEars = new Ears();
    for (let i = 0; i < 40; i += 1) deckEars.add(loud, { bass: loud });
    deckEars.markCue({ affectedPart: 'deck_a', actualBar: 4, barMs: 1_000 });
    for (let i = 0; i < 40; i += 1) deckEars.add(quiet, { bass: quiet });
    const deckDelta = deckEars.readV3()?.beforeAfterDelta;
    assert.ok(deckDelta);
    assert.equal(deckDelta.uncertainty, 'high');
    assert.ok(Math.abs(deckDelta.deltaLufs - -13.98) < 0.5, 'deck delta reads the whole mix');

    // A partial window (one bar before, two after) reports medium uncertainty; stale reconnect is carried through.
    const partial = new Ears();
    for (let i = 0; i < 20; i += 1) partial.add(loud, { bass: loud });
    partial.markCue({ affectedPart: 'master', actualBar: 4, barMs: 2_000, staleDuringReconnect: true });
    for (let i = 0; i < 40; i += 1) partial.add(quiet, { bass: quiet });
    const partialDelta = partial.readV3()?.beforeAfterDelta;
    assert.ok(partialDelta);
    assert.equal(partialDelta.uncertainty, 'medium');
    assert.equal(partialDelta.staleDuringReconnect, true);

    // Without enough frames after the cue there is no delta yet.
    const early = new Ears();
    for (let i = 0; i < 40; i += 1) early.add(loud, { bass: loud });
    early.markCue({ affectedPart: 'bass', actualBar: 4, barMs: 2_000 });
    for (let i = 0; i < 2; i += 1) early.add(quiet, { bass: quiet });
    assert.equal(early.readV3()?.beforeAfterDelta, undefined);
    early.clearCues();
    assert.equal(early.readV3()?.beforeAfterDelta, undefined);
});

test('DJ4.15 Ears v3 sub-bass collapse: warns when the <60 Hz band collapses under an active bass, never on breakdowns', () => {
    const subHeavy = toneMoment(50, 0.5); // <60 Hz content
    const bassOnly = toneMoment(100, 0.5); // bass still playing, no sub energy
    const bassStem = toneMoment(100, 0.5);

    // Midnight-style drop: the last second lost its sub while the bass stem kept playing.
    const collapse = new Ears();
    for (let i = 0; i < 30; i += 1) collapse.add(subHeavy, { bass: bassStem });
    for (let i = 0; i < 10; i += 1) collapse.add(bassOnly, { bass: bassStem });
    const collapseV3 = collapse.readV3();
    assert.ok(collapseV3);
    assert.equal(collapseV3.subBassCollapseWarning, true, 'active bass + collapsed sub must warn');
    assert.ok(collapseV3.mix.bands.sub > -30, 'the 8 s window still shows the earlier sub energy');
    assert.ok(collapseV3.mix.loudness > -45, 'the mix is still playing');

    // Healthy sub: no warning.
    const healthy = new Ears();
    for (let i = 0; i < 40; i += 1) healthy.add(subHeavy, { bass: bassStem });
    assert.equal(healthy.readV3()?.subBassCollapseWarning, false);

    // Breakdown: bass rests and the mix is quiet -> not a collapse.
    const breakdown = new Ears();
    for (let i = 0; i < 30; i += 1) breakdown.add(subHeavy, { bass: bassStem });
    for (let i = 0; i < 10; i += 1) breakdown.add(SILENT, { bass: SILENT });
    assert.equal(breakdown.readV3()?.subBassCollapseWarning, false, 'a breakdown must never raise the warning');

    // Breakdown variant: the bass stem is still active but the whole mix is quiet.
    const quietMix = new Ears();
    for (let i = 0; i < 30; i += 1) quietMix.add(subHeavy, { bass: bassStem });
    for (let i = 0; i < 10; i += 1) quietMix.add(SILENT, { bass: bassStem });
    const quietV3 = quietMix.readV3();
    assert.ok(quietV3);
    assert.equal(quietV3.subBassCollapseWarning, false, 'a quiet mix is a breakdown, not a collapse');

    // No bass stem at all: a mix that simply has no sub is not a collapse.
    const noBass = new Ears();
    for (let i = 0; i < 40; i += 1) noBass.add(bassOnly, {});
    assert.equal(noBass.readV3()?.subBassCollapseWarning, false);
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.16: speaker health
// ─────────────────────────────────────────────────────────────────────────────

function feedFrames(tracker: SpeakerHealthTracker, fromMs: number, toMs: number, stepMs: number, silent: boolean) {
    for (let t = fromMs; t <= toMs; t += stepMs) tracker.frame(silent, t);
}

test('DJ4.16 speaker health: 1- and 2-beat rests are intentional, real dropouts are counted, ongoing stalls are reported, capture modes', () => {
    assert.deepEqual([...INTENTIONAL_REST_BEATS], [1, 2]);
    assert.equal(captureModeFor({ recording: false, video: true }), 'off');
    assert.equal(captureModeFor({ recording: true, video: false }), 'wav');
    assert.equal(captureModeFor({ recording: true, video: true }), 'wav_video');
    assert.equal(captureModeFor({}), 'off');

    // At 120 BPM one beat is 500 ms; a 100 ms tick is the frame size.
    const beat = 500;

    // Silence before any sound is ever heard is not a dropout.
    const cold = new SpeakerHealthTracker({ bpm: 120 });
    feedFrames(cold, 0, 5_000, 100, true);
    assert.deepEqual(cold.report(), {
        underrunCount: 0,
        underrunTotalMs: 0,
        lastUnderrunAtMs: null,
        intentionalRestCount: 0,
        captureMode: 'off',
        latencyHintSec: 0.03,
        status: 'healthy',
    });

    // 1-beat rest: sound, 500 ms silence, sound.
    const oneBeat = new SpeakerHealthTracker({ bpm: 120 });
    oneBeat.sample(0.5, 0);
    feedFrames(oneBeat, 100, 500, 100, true);
    oneBeat.sample(0.5, 600);
    let report = oneBeat.report();
    assert.equal(report.underrunCount, 0);
    assert.equal(report.intentionalRestCount, 1);
    assert.equal(report.status, 'healthy');

    // 2-beat rest: 1 000 ms silence is still a rest.
    const twoBeats = new SpeakerHealthTracker({ bpm: 120 });
    twoBeats.sample(0.5, 0);
    feedFrames(twoBeats, 100, 1_000, 100, true);
    twoBeats.sample(0.5, 1_100);
    report = twoBeats.report();
    assert.equal(report.underrunCount, 0);
    assert.equal(report.intentionalRestCount, 1);
    assert.equal(report.status, 'healthy');

    // A 3-beat silence (1 500 ms) is a real underrun counted exactly once with its full duration.
    const underrun = new SpeakerHealthTracker({ bpm: 120 });
    underrun.sample(0.5, 0);
    feedFrames(underrun, 100, 1_500, 100, true);
    underrun.sample(0.5, 1_600);
    report = underrun.report();
    assert.equal(report.underrunCount, 1, 'the ongoing silence is counted once, not on every frame');
    assert.equal(report.underrunTotalMs, 1_500, 'duration is the exact time from silence start to sound return');
    assert.equal(report.lastUnderrunAtMs, 1_600);
    assert.equal(report.intentionalRestCount, 0);
    assert.equal(report.status, 'degraded');

    // A second, longer dropout pushes the total past 2 s -> stalled.
    feedFrames(underrun, 1_700, 2_600, 100, false);
    underrun.frame(true, 2_700);
    feedFrames(underrun, 2_800, 5_200, 100, true);
    underrun.sample(0.5, 5_300);
    report = underrun.report();
    assert.equal(report.underrunCount, 2);
    assert.equal(report.underrunTotalMs, 1_500 + 2_600);
    assert.equal(report.status, 'stalled', '>= 2 s of real underrun is stalled');

    // A declared musical rest (3 beats) is intentional even though it is longer than the default window.
    const declared = new SpeakerHealthTracker({ bpm: 60 }); // beat = 1 000 ms
    declared.declareRest(3);
    declared.sample(0.5, 0);
    declared.frame(true, 100);
    declared.frame(true, 1_100);
    declared.frame(true, 2_100);
    declared.sample(0.5, 3_100);
    report = declared.report();
    assert.equal(report.underrunCount, 0);
    assert.equal(report.intentionalRestCount, 1);

    // Ongoing silence: reported while it is still happening (stalled) and the total keeps growing.
    const ongoing = new SpeakerHealthTracker({ bpm: 120 });
    ongoing.sample(0.5, 0);
    feedFrames(ongoing, 100, 3_000, 100, true);
    report = ongoing.report();
    assert.equal(report.underrunCount, 1);
    assert.equal(report.underrunTotalMs, 2_900);
    assert.equal(report.status, 'stalled');
    ongoing.sample(0.5, 3_100);
    report = ongoing.report();
    assert.equal(report.underrunCount, 1, 'returning sound does not add a second count');
    assert.equal(report.underrunTotalMs, 3_000, 'the total extends to the exact return time');
    assert.equal(report.lastUnderrunAtMs, 3_100);
    assert.equal(report.status, 'stalled');

    // Ending a take with trailing silence is not a dropout.
    const tail = new SpeakerHealthTracker({ bpm: 120 });
    tail.sample(0.5, 0);
    tail.frame(true, 100);
    tail.end();
    assert.equal(tail.report().underrunCount, 0);
    assert.equal(tail.report().status, 'healthy');

    // Tempo changes move the rest window; capture mode and latency hint are surfaced.
    const tempo = new SpeakerHealthTracker({ bpm: 120 });
    tempo.setTempo(60); // one beat = 1 000 ms
    tempo.setCaptureMode('wav_video');
    tempo.setLatencyHintSec(0.05);
    tempo.sample(0.5, 0);
    tempo.frame(true, 100);
    tempo.frame(true, 1_100); // 1 000 ms silence is now exactly one beat
    tempo.sample(0.5, 1_200);
    report = tempo.report();
    assert.equal(report.underrunCount, 0);
    assert.equal(report.intentionalRestCount, 1);
    assert.equal(report.captureMode, 'wav_video');
    assert.equal(report.latencyHintSec, 0.05);

    // A regressed frame timestamp is ignored rather than corrupting the silence.
    const regress = new SpeakerHealthTracker({ bpm: 120 });
    regress.sample(0.5, 1_000);
    regress.frame(true, 1_100);
    regress.frame(false, 1_050);
    assert.equal(regress.report().underrunCount, 0);
    regress.sample(0.5, 1_600);
    assert.equal(regress.report().intentionalRestCount, 1);

    // reset() clears all counters.
    underrun.reset();
    assert.equal(underrun.report().underrunCount, 0);
    assert.equal(underrun.report().status, 'healthy');

    // speakerHealthReport() fills the contract defaults.
    assert.deepEqual(speakerHealthReport(), {
        underrunCount: 0,
        underrunTotalMs: 0,
        lastUnderrunAtMs: null,
        intentionalRestCount: 0,
        captureMode: 'off',
        latencyHintSec: 0.03,
        status: 'healthy',
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// DJ4.17–18: regressions (duck/fader, vowel gain, packTuning, clean fallbacks)
// ─────────────────────────────────────────────────────────────────────────────

test('DJ4.17 .duck() stays upstream of the live fader and the vowel make-up gain keeps chord variance within 3 dB', () => {
    const patchPath = resolve('tools/patch-superdough.mjs');
    const mixerPath = resolve('src/lib/audio/codePlaybackMixer.ts');
    const patchSource = readFileSync(patchPath, 'utf8');
    const mixerSource = readFileSync(mixerPath, 'utf8');

    // .duck() ramps the dedicated duckNode gain, never the output gain.
    assert.ok(
        patchSource.includes("'a = Math.max(o, 2e-3), d = this.output.gain;', 'a = Math.max(o, 2e-3), d = this.duckNode.gain;'"),
        'the patch must move the duck ramp from output.gain to duckNode.gain',
    );
    assert.ok(patchSource.includes('this.summingNode.connect(this.duckNode), this.duckNode.connect(this.output)'));
    // The code stem insert sits BETWEEN duckNode and output, so a live fader downstream of it cannot be bypassed.
    assert.ok(patchSource.includes('return orbit ? { from: orbit.duckNode, to: orbit.output } : null'));
    assert.ok(
        mixerSource.includes('const place: { from: AudioNode; to: AudioNode } | null = ensureCodeStemInsert(orbit);'),
        'CodePlaybackMixer must build the stem strip from the insert place',
    );
    assert.ok(mixerSource.includes('this.strips.set(stem, new ChannelStrip(master.context, place.from, place.to));'));
    // The live fader is programmed on the output node (downstream of duckNode).
    assert.ok(
        mixerSource.includes('programParam(output.node.gain, value, moves, now, { map: level => level * output.baseGain })'),
        'the volume fader must program output.node.gain',
    );

    const patchedPath = resolve('node_modules/superdough/dist/index.mjs');
    if (existsSync(patchedPath)) {
        const patched = readFileSync(patchedPath, 'utf8');
        assert.ok(patched.includes('d = this.duckNode.gain'), 'the installed superdough build must carry the duckNode ramp');
        assert.ok(!patched.includes('a = Math.max(o, 2e-3), d = this.output.gain'), 'the old output.gain duck ramp must be gone');
        assert.ok(patched.includes('return orbit ? { from: orbit.duckNode, to: orbit.output } : null'));
    }

    // The make-up gain function is extracted from the patch itself and applied to a sawtooth through the
    // formant bank: every note of a chord must come out within 3 dB of the others.
    const vowelArray = /const vowelGain = (\[[\s\S]*?\])\.join\('\\n'\);/.exec(patchSource);
    assert.ok(vowelArray, 'patch-superdough must define the vowelGain source');
    const vowelCode = new Function(`return ${vowelArray[1]}.join('\\n');`)() as string;
    const gainFn = new Function(`${vowelCode}; return aetherVowelGain;`)() as (letter: string, vowel: { freqs: number[]; gains: number[]; qs: number[] }, hz: number) => number;

    // SuperDough 1.2.6 formant tables (a, e, i, o, u).
    const vowels: Record<string, { freqs: number[]; gains: number[]; qs: number[] }> = {
        a: { freqs: [660, 1120, 2750, 3000, 3350], gains: [1, 0.5012, 0.0708, 0.0631, 0.0126], qs: [80, 90, 120, 130, 140] },
        e: { freqs: [440, 1800, 2700, 3000, 3300], gains: [1, 0.1995, 0.1259, 0.1, 0.1], qs: [70, 80, 100, 120, 120] },
        i: { freqs: [270, 1850, 2900, 3350, 3590], gains: [1, 0.0631, 0.0631, 0.0447, 0.0282], qs: [60, 90, 100, 120, 120] },
        o: { freqs: [570, 840, 2410, 3200, 3600], gains: [1, 0.1, 0.0794, 0.0501, 0.0316], qs: [80, 90, 120, 130, 140] },
        u: { freqs: [300, 870, 2250, 3200, 3500], gains: [1, 0.0631, 0.1, 0.0562, 0.0224], qs: [70, 80, 100, 120, 120] },
    };
    const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
    // Independent transfer-magnitude model of a sawtooth through the parallel formant bank.
    const filteredPower = (vowel: { freqs: number[]; gains: number[]; qs: number[] }, hz: number) => {
        let power = 0;
        for (let step = 0; step < 16; step += 1) {
            const pitch = hz * 2 ** ((0.13 * Math.sin((step * Math.PI) / 8)) / 12);
            for (let h = 1; h === 1 || h * pitch < 4500; h += 1) {
                let re = 0;
                let im = 0;
                for (let i = 0; i < 5; i += 1) {
                    const x = vowel.qs[i] * ((h * pitch) / vowel.freqs[i] - vowel.freqs[i] / (h * pitch));
                    const d = 1 + x * x;
                    re += vowel.gains[i] / d;
                    im -= (vowel.gains[i] * x) / d;
                }
                power += (re * re + im * im) / (h * h) / 16;
            }
        }
        return power;
    };

    let worstSpreadDb = 0;
    for (const [letter, vowel] of Object.entries(vowels)) {
        for (let root = 48; root <= 72; root += 1) {
            for (const chord of [[0, 4, 7], [0, 3, 7], [0, 4, 7, 11]]) {
                const levels = chord.map((semi) => {
                    const hz = midiToHz(root + semi);
                    const gain = gainFn(letter, vowel, hz);
                    assert.ok(gain >= 8 * 0.05 - 1e-9 && gain <= 8 * 20 + 1e-9, `gain ${gain} out of the clamp range`);
                    return 10 * Math.log10(gain * gain * filteredPower(vowel, hz) + 1e-12);
                });
                const spread = Math.max(...levels) - Math.min(...levels);
                worstSpreadDb = Math.max(worstSpreadDb, spread);
            }
        }
    }
    assert.ok(worstSpreadDb <= 3, `vowel chord variance must stay within 3 dB, worst was ${worstSpreadDb.toFixed(2)} dB`);
    // Unpitched material (drums/noise) still gets a bounded make-up gain.
    for (const vowel of Object.values(vowels)) {
        const unpitched = gainFn('a', vowel, 0);
        assert.ok(Number.isFinite(unpitched) && unpitched >= 8 * 0.05 - 1e-9 && unpitched <= 8 * 20 + 1e-9);
    }
});

test('DJ4.17–18 VCSL packTuning accuracy and clean-filename CC0 fallbacks for all 22 comma-blocked banks plus vcsl_sd / vcsl_rim', () => {
    const tuning = readTuning(PACK_TUNING);
    assert.ok(tuning.size > 70);
    const bankOf = (name: string) => Object.fromEntries([...tuning.get(name)!.keys()].map((note) => [note, [`${name}/${note}.wav`]]));
    const midiOf = (note: string) => {
        const match = /^([a-g])(#?)(-?\d)$/i.exec(note);
        assert.ok(match, `bad note ${note}`);
        const semis: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
        return semis[match[1].toLowerCase()] + (match[2] ? 1 : 0) + (Number(match[3]) + 1) * 12;
    };

    // Pack tuning accuracy: for every tuned comma-blocked instrument, takeFor lands the recording on the
    // written pitch (measured pitch + shift = requested MIDI note) and the file URL carries no comma.
    const tunedCommaTokens = VCSL_COMMA_TOKENS.filter((token) => tuning.has(token));
    assert.ok(tunedCommaTokens.length >= 14, `expected the tuned comma banks, got ${tunedCommaTokens.join(', ')}`);
    for (const token of tunedCommaTokens) {
        const takes = takesOf(bankOf(token), tuning.get(token));
        assert.ok(takes && takes.length >= 4, `${token} must expose tuned takes`);
        for (const note of ['c4', 'e4', 'g4']) {
            const take = takeFor(takes, { note });
            assert.ok(Math.abs(take.pitch + take.shift - midiOf(note)) < 0.2, `${token} ${note}: ${take.pitch} + ${take.shift} != ${midiOf(note)}`);
        }
    }
    // Known measurement: kalimba5/C3.wav really sounds like C4, so playing c4 uses it unshifted.
    const kalimbaTakes = takesOf(bankOf('kalimba5'), tuning.get('kalimba5'))!;
    const c4 = takeFor(kalimbaTakes, { note: 'c4' });
    assert.equal(c4.url, 'kalimba5/C3.wav');
    assert.ok(Math.abs(c4.shift) < 0.2);
    assert.equal(takeFor(kalimbaTakes, { note: 'c7' }).url, 'kalimba5/F4.wav', 'above the range: highest recording, faster');
    assert.ok(Math.abs(takeFor(takesOf(bankOf('kalimba5'), tuning.get('kalimba5'))!, { freq: 440 }).pitch + takeFor(takesOf(bankOf('kalimba5'), tuning.get('kalimba5'))!, { freq: 440 }).shift - 69) < 1e-9);

    // The 22 Chrome-blocked VCSL banks are exactly the comma-path set, each with a clean-filename CC0 fallback.
    assert.equal(VCSL_COMMA_TOKENS.length, 22);
    assert.equal(new Set(VCSL_COMMA_TOKENS).size, 22);
    for (const token of VCSL_COMMA_TOKENS) {
        const fallback = cleanFilenameFallback(token);
        assert.ok(fallback.length >= 1, `${token} needs at least one clean fallback`);
        for (const url of fallback) {
            assert.equal(hasCommaPath(url), false, `${token} fallback still has a comma: ${url}`);
            assert.equal(browserUrl(url), url, `${token} fallback must already be a clean URL: ${url}`);
            assert.match(url, /^https?:\/\/|^\/|^sounds\//, `${token} fallback should be a URL: ${url}`);
        }
        assert.ok(Object.prototype.hasOwnProperty.call(CLEAN_FILENAME_FALLBACKS, token), `${token} missing from CLEAN_FILENAME_FALLBACKS`);
    }

    // Tuned comma banks also name a clean-path VCSL token of the same family that is itself tuned.
    for (const token of tunedCommaTokens) {
        const cleanToken = CLEAN_FILENAME_FALLBACK_TOKEN[token];
        assert.ok(cleanToken, `${token} needs a clean-path tuned token`);
        assert.ok(tuning.has(cleanToken), `${token} -> ${cleanToken} is not in PACK_TUNING`);
        const cleanTakes = takesOf(bankOf(cleanToken), tuning.get(cleanToken))!;
        assert.ok(cleanTakes.length >= 4, `${cleanToken} must expose tuned takes`);
        for (const take of takesOf(bankOf(token), tuning.get(token))!) {
            const matched = takeFor(cleanTakes, { note: take.pitch });
            assert.equal(hasCommaPath(matched.url), false, `pitch-matched fallback for ${token} must be clean: ${matched.url}`);
            assert.ok(matched.url.startsWith(`${cleanToken}/`), `fallback take for ${token} should come from ${cleanToken}: ${matched.url}`);
            assert.ok(Math.abs(matched.pitch + matched.shift - take.pitch) < 0.2, 'the fallback plays the same measured pitch');
        }
    }
    // Every clean-path token names a real pack sound (tuned or percussion).
    for (const cleanToken of new Set(Object.values(CLEAN_FILENAME_FALLBACK_TOKEN))) {
        assert.ok(packSoundTakes(cleanToken), `${cleanToken} must be a pack sound`);
    }

    // Local aliases: `vcsl_sd` and `vcsl_rim` resolve to the clean snare fallbacks too.
    assert.deepEqual(cleanFilenameFallback('vcsl_sd'), CLEAN_FILENAME_FALLBACKS.snare_modern);
    assert.deepEqual(cleanFilenameFallback('vcsl_rim'), CLEAN_FILENAME_FALLBACKS.snare_rim);
    assert.equal(CLEAN_FILENAME_FALLBACKS.snare_rim.length, 1);
    assert.equal(hasCommaPath(CLEAN_FILENAME_FALLBACKS.snare_rim[0]), false);
    assert.deepEqual(cleanFilenameFallback('vcsl_steinway'), CLEAN_FILENAME_FALLBACKS.steinway);
    assert.deepEqual(cleanFilenameFallback('VCSL_Kalimba5'), CLEAN_FILENAME_FALLBACKS.kalimba5);
    assert.deepEqual(cleanFilenameFallback('not_an_instrument'), []);

    // No curated drum bank URL is a raw GitHub URL with a comma path (the Chrome-blocked shape).
    for (const { token, urls } of getAllCuratedDrumSampleBanks()) {
        for (const url of urls) {
            assert.ok(!/raw\.githubusercontent.*(,|%2C)/i.test(url), `${token}: ${url}`);
        }
    }
});
