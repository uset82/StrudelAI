import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
    createHostedPairingHttpHandler,
    createHostedPairingNextRoute,
    FileHostedPairingStore,
    HOSTED_PAIRING_DEFAULTS,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    HostedPairingService,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    parseHostedLocalServerArgs,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    startHostedLocalServer,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedCommandReceipt,
    type HostedDraftReceipt,
    type HostedPairingAuditEvent,
    type HostedPairingSnapshot,
    type HostedPairingStore,
    type HostedRedeemResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const PROD_ORIGIN = 'https://strudelai.netlify.app';
const LOCAL_ORIGIN = 'http://localhost:3000';
const TEST_RATE_SECRET = 'test-only-perform-hmac-secret-do-not-use-prod-99';

const SNAPSHOT_REV3: HostedPairingSnapshot = {
    revision: 3,
    tracks: {
        drums: 's("bd sd bd sd")',
        bass: 'note("e2 e2 g2 a2").s("triangle")',
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    },
};

const SNAPSHOT_REV4: HostedPairingSnapshot = {
    revision: 4,
    tracks: {
        drums: 's("bd sd bd sd")',
        bass: 'note("e2 g2").s("triangle")',
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    },
};

interface BackendHarness {
    name: string;
    openStore: () => HostedPairingStore;
    cleanup: () => Promise<void>;
}

async function createFileHarness(): Promise<BackendHarness> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-perform-'));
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

async function callJson<T>(
    handler: { handleRequest(request: Request): Promise<Response> },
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

test('perform scope enforcement, pending -> sync delivery with ttlMs (one at a time), scheduled/rejected acks, and user_action_required (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_000_000;
        const service = new HostedPairingService({
            store: harness.openStore(),
            now: () => now,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        // 1. Session WITHOUT `perform` scope (`read` + `draft` only):
        //    POST/GET /commands -> 403 insufficient_scope; sync keeps exact v1 response shape.
        const v1Start = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'no-perform', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(v1Start.status, 200);
        assert.ok(v1Start.payload.ok);
        const v1Owner = v1Start.payload.result;

        const v1Redeem = await callJson<HostedRedeemResult>(handler, '/pair/redeem', {
            body: { code: v1Owner.code },
        });
        assert.ok(v1Redeem.payload.ok);
        const v1Client = v1Redeem.payload.result;

        const deniedPost = await callJson<HostedCommandReceipt>(handler, `/sessions/${v1Client.sessionId}/commands`, {
            headers: { Authorization: `Bearer ${v1Client.token}` },
            body: { requestId: 'cmd-denied', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(deniedPost.status, 403, harness.name);
        assert.equal(deniedPost.payload.ok === false && deniedPost.payload.error.code, 'insufficient_scope');

        const deniedGet = await callJson<HostedCommandReceipt>(handler, `/sessions/${v1Client.sessionId}/commands/cmd-denied`, {
            headers: { Authorization: `Bearer ${v1Client.token}` },
        });
        assert.equal(deniedGet.status, 403, harness.name);
        assert.equal(deniedGet.payload.ok === false && deniedGet.payload.error.code, 'insufficient_scope');

        const v1Sync = await callJson<HostedSyncResult>(handler, `/owner/${v1Owner.sessionId}/sync`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${v1Owner.ownerToken}` },
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(v1Sync.payload.ok);
        assert.equal(v1Sync.payload.result.paired, true);
        assert.equal(v1Sync.payload.result.pending, null);
        assert.equal(typeof v1Sync.payload.result.expiresAt, 'number');

        // 2. Session WITH `perform` scope: start + stop queued, delivered ONE AT A TIME with ttlMs.
        const pStart = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'with-perform', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(pStart.status, 200);
        assert.ok(pStart.payload.ok);
        const owner = pStart.payload.result;

        const pRedeem = await callJson<HostedRedeemResult>(handler, '/pair/redeem', {
            body: { code: owner.code },
        });
        assert.ok(pRedeem.payload.ok);
        const client = pRedeem.payload.result;
        assert.deepEqual(client.scopes, ['read', 'draft', 'perform']);

        const ideHeaders = { Authorization: `Bearer ${client.token}` };
        const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        // Browser Origin header is rejected on IDE /commands routes (no CORS).
        const corsDenied = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: { Origin: PROD_ORIGIN, ...ideHeaders },
            body: { requestId: 'cmd-origin-reject', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(corsDenied.status, 403);
        assert.equal(corsDenied.payload.ok === false && corsDenied.payload.error.code, 'invalid_origin');

        // Empty perform sync returns command: null explicitly.
        const emptySync = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(emptySync.payload.ok);
        assert.equal(emptySync.payload.result.paired, true);
        assert.equal(emptySync.payload.result.pending, null);
        assert.equal(emptySync.payload.result.command, null);
        assert.equal(typeof emptySync.payload.result.expiresAt, 'number');

        // IDE submits two commands (`cmd-1` start, `cmd-2` stop). Default short TTL is 10 s.
        const cmd1 = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'cmd-1', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(cmd1.status, 200);
        assert.deepEqual(cmd1.payload, {
            ok: true,
            result: {
                requestId: 'cmd-1',
                status: 'pending',
                expiresAt: now + HOSTED_PAIRING_DEFAULTS.performCommandTtlMs,
            },
        });

        now += 1_000;
        const cmd2 = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'cmd-2', command: { type: 'transport', action: 'stop' } },
        });
        assert.equal(cmd2.status, 200);
        assert.ok(cmd2.payload.ok && cmd2.payload.result.status === 'pending');

        // Next sync at +2_500ms delivers ONLY cmd-1 (one at a time) with exact remaining ttlMs = 7_500ms.
        now += 1_500; // total +2_500ms since cmd-1 creation
        const sync1 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(sync1.status, 200);
        assert.ok(sync1.payload.ok);
        assert.equal(sync1.payload.result.paired, true);
        assert.equal(sync1.payload.result.pending, null);
        assert.deepEqual(sync1.payload.result.command, {
            requestId: 'cmd-1',
            command: { type: 'transport', action: 'start' },
            ttlMs: 7_500,
        });
        assert.equal(typeof sync1.payload.result.expiresAt, 'number');

        // Browser cannot ack undelivered cmd-2 yet -> accepted: false (and cmd-1 remains pending).
        const prematureAck = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-2', status: 'scheduled' },
            },
        });
        assert.equal(prematureAck.status, 200);
        assert.ok(prematureAck.payload.ok);
        assert.deepEqual(prematureAck.payload.result.commandAckResult, { requestId: 'cmd-2', accepted: false });
        assert.equal(prematureAck.payload.result.command?.requestId, 'cmd-1');

        // Browser acknowledges cmd-1 as `scheduled` -> accepted: true, AND next command (cmd-2) is delivered!
        now += 500;
        const ackCmd1 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-1', status: 'scheduled' },
            },
        });
        assert.equal(ackCmd1.status, 200);
        assert.ok(ackCmd1.payload.ok);
        assert.deepEqual(ackCmd1.payload.result.commandAckResult, { requestId: 'cmd-1', accepted: true });
        assert.deepEqual(ackCmd1.payload.result.command, {
            requestId: 'cmd-2',
            command: { type: 'transport', action: 'stop' },
            ttlMs: 8_000,
        });

        // Replaying the same `scheduled` commandAck for cmd-1 MUST return accepted: false (at-most-once execution!).
        const replayAckCmd1 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-1', status: 'scheduled' },
            },
        });
        assert.ok(replayAckCmd1.payload.ok);
        assert.deepEqual(replayAckCmd1.payload.result.commandAckResult, { requestId: 'cmd-1', accepted: false });

        // IDE reads cmd-1 -> `scheduled`.
        const statusCmd1 = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands/cmd-1`, {
            headers: ideHeaders,
        });
        assert.equal(statusCmd1.status, 200);
        assert.deepEqual(statusCmd1.payload, {
            ok: true,
            result: {
                requestId: 'cmd-1',
                status: 'scheduled',
                expiresAt: 1_010_000,
            },
        });

        // Browser rejects cmd-2 because audio is locked (`user_action_required`) -> accepted: true, never executed later.
        const rejectCmd2 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-2', status: 'rejected', reason: 'user_action_required' },
            },
        });
        assert.ok(rejectCmd2.payload.ok);
        assert.deepEqual(rejectCmd2.payload.result.commandAckResult, { requestId: 'cmd-2', accepted: true });
        assert.equal(rejectCmd2.payload.result.command, null);

        const statusCmd2 = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands/cmd-2`, {
            headers: ideHeaders,
        });
        assert.deepEqual(statusCmd2.payload, {
            ok: true,
            result: {
                requestId: 'cmd-2',
                status: 'rejected',
                expiresAt: 1_011_000,
                reason: 'user_action_required',
            },
        });

        // Even if the musician unlocks audio later, cmd-2 is never re-delivered and any late ack gets accepted: false.
        now += 1_000;
        const afterUnlockSync = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-2', status: 'scheduled' },
            },
        });
        assert.ok(afterUnlockSync.payload.ok);
        assert.equal(afterUnlockSync.payload.result.command, null);
        assert.deepEqual(afterUnlockSync.payload.result.commandAckResult, { requestId: 'cmd-2', accepted: false });

        // A perform-only session cannot read project or submit drafts (403 insufficient_scope).
        const onlyPerformStart = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'perform-only', scopes: ['perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(onlyPerformStart.payload.ok);
        const onlyPerformRedeem = await callJson<HostedRedeemResult>(handler, '/pair/redeem', {
            body: { code: onlyPerformStart.payload.result.code },
        });
        assert.ok(onlyPerformRedeem.payload.ok);
        const poClient = onlyPerformRedeem.payload.result;
        assert.equal(
            (await callJson(handler, `/sessions/${poClient.sessionId}/project`, { headers: { Authorization: `Bearer ${poClient.token}` } }))
                .status,
            403,
        );
        assert.equal(
            (
                await callJson(handler, `/sessions/${poClient.sessionId}/drafts`, {
                    headers: { Authorization: `Bearer ${poClient.token}` },
                    body: { requestId: 'd-1', trackId: 'bass', baseRevision: 3, source: 'note("e2").s("triangle")' },
                })
            ).status,
            403,
        );
    });
});

test('expired perform commands are never delivered, ack returns accepted:false, and browser offline > TTL but < lease reads expired (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 2_000_000;
        const service = new HostedPairingService({
            store: harness.openStore(),
            now: () => now,
            performCommandTtlMs: 10_000,
            browserLeaseMs: 30_000,
            sessionTtlMs: 120_000,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        const started = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'perform-expiry', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(started.payload.ok);
        const owner = started.payload.result;
        const redeemed = await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: owner.code } });
        assert.ok(redeemed.payload.ok);
        const client = redeemed.payload.result;

        const ideHeaders = { Authorization: `Bearer ${client.token}` };
        const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        // Case 1: Browser offline > command TTL (10 s) but < browser lease (30 s).
        now += 1_000; // t = +1_000
        const offlineCmd = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'cmd-offline-exp', command: { type: 'transport', action: 'start' } },
        });
        assert.ok(offlineCmd.payload.ok);
        assert.equal(offlineCmd.payload.result.status, 'pending');
        assert.equal(offlineCmd.payload.result.expiresAt, 2_011_000);

        // Advance to +15_000 (14 s after command > 10 s TTL, 15 s after last browser sync < 30 s lease).
        now += 14_000; // t = 2_015_000
        const reconnectSync = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(reconnectSync.status, 200, harness.name);
        assert.ok(reconnectSync.payload.ok);
        assert.equal(reconnectSync.payload.result.paired, true);
        assert.equal(reconnectSync.payload.result.pending, null);
        assert.equal(reconnectSync.payload.result.command, null);
        assert.equal(typeof reconnectSync.payload.result.expiresAt, 'number');

        // IDE reads `expired`, and retrying identical POST returns `expired` without reviving.
        const offlineStatus = await callJson<HostedCommandReceipt>(
            handler,
            `/sessions/${client.sessionId}/commands/cmd-offline-exp`,
            { headers: ideHeaders },
        );
        assert.deepEqual(offlineStatus.payload, {
            ok: true,
            result: { requestId: 'cmd-offline-exp', status: 'expired', expiresAt: 2_011_000 },
        });
        const retryExpired = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'cmd-offline-exp', command: { type: 'transport', action: 'start' } },
        });
        assert.deepEqual(retryExpired.payload, offlineStatus.payload);

        // Late ack for expired undelivered command returns accepted: false.
        const lateAck1 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-offline-exp', status: 'scheduled' },
            },
        });
        assert.equal(lateAck1.status, 200);
        assert.ok(lateAck1.payload.ok);
        assert.deepEqual(lateAck1.payload.result.commandAckResult, { requestId: 'cmd-offline-exp', accepted: false });

        // Case 2: Command delivered while fresh, then expires BEFORE browser's commandAck arrives.
        const inflightCmd = await callJson<HostedCommandReceipt>(handler, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'cmd-inflight-exp', command: { type: 'transport', action: 'stop' } },
        });
        assert.ok(inflightCmd.payload.ok);

        now += 2_000;
        const delivered = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(delivered.payload.ok);
        assert.equal(delivered.payload.result.command?.requestId, 'cmd-inflight-exp');
        assert.equal(delivered.payload.result.command?.ttlMs, 8_000);

        // Network stalls past TTL (+8_000ms reaches exact expiresAt).
        now += 8_000;
        const lateInflightAck = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-inflight-exp', status: 'scheduled' },
            },
        });
        assert.equal(lateInflightAck.status, 200);
        assert.ok(lateInflightAck.payload.ok);
        assert.equal(lateInflightAck.payload.result.command, null);
        assert.deepEqual(lateInflightAck.payload.result.commandAckResult, {
            requestId: 'cmd-inflight-exp',
            accepted: false,
        });

        // IDE confirms status is `expired`, never flipped to `scheduled`.
        const inflightStatus = await callJson<HostedCommandReceipt>(
            handler,
            `/sessions/${client.sessionId}/commands/cmd-inflight-exp`,
            { headers: ideHeaders },
        );
        assert.equal(inflightStatus.payload.ok && inflightStatus.payload.result.status, 'expired');
    });
});

test('revoking a session with a queued or delivered command guarantees it is never delivered and its ack is rejected (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 3_000_000;
        const service = new HostedPairingService({
            store: harness.openStore(),
            now: () => now,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        // Sub-case A: Revoke while command is queued (never delivered).
        const startA = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'revoke-queued-cmd', scopes: ['read', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(startA.payload.ok);
        const ownerA = startA.payload.result;
        const redeemA = await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: ownerA.code } });
        assert.ok(redeemA.payload.ok);
        const clientA = redeemA.payload.result;

        const queued = await callJson<HostedCommandReceipt>(handler, `/sessions/${clientA.sessionId}/commands`, {
            headers: { Authorization: `Bearer ${clientA.token}` },
            body: { requestId: 'cmd-rev-queued', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(queued.status, 200);

        const revokeA = await callJson(handler, `/owner/${ownerA.sessionId}/revoke`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
            body: {},
        });
        assert.equal(revokeA.status, 200);

        // Browser sync cannot receive the command, and commandAck is rejected with 401 unauthorized.
        const syncAfterRevokeA = await callJson(handler, `/owner/${ownerA.sessionId}/sync`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(syncAfterRevokeA.status, 401, harness.name);

        const ackAfterRevokeA = await callJson(handler, `/owner/${ownerA.sessionId}/sync`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-rev-queued', status: 'scheduled' },
            },
        });
        assert.equal(ackAfterRevokeA.status, 401, harness.name);

        // IDE reads/posts return 401 unauthorized even after reopening the store.
        const reopenedService = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const reopenedHandler = createHostedPairingHttpHandler(reopenedService, { allowedOrigins: [PROD_ORIGIN] });
        assert.equal(
            (
                await callJson(reopenedHandler, `/sessions/${clientA.sessionId}/commands/cmd-rev-queued`, {
                    headers: { Authorization: `Bearer ${clientA.token}` },
                })
            ).status,
            401,
        );

        // Sub-case B: Command delivered, THEN revoked before browser's commandAck arrives -> ack rejected with 401.
        const startB = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'revoke-delivered-cmd', scopes: ['perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(startB.payload.ok);
        const ownerB = startB.payload.result;
        const redeemB = await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: ownerB.code } });
        assert.ok(redeemB.payload.ok);
        const clientB = redeemB.payload.result;

        await callJson<HostedCommandReceipt>(handler, `/sessions/${clientB.sessionId}/commands`, {
            headers: { Authorization: `Bearer ${clientB.token}` },
            body: { requestId: 'cmd-rev-delivered', command: { type: 'transport', action: 'start' } },
        });
        const deliverB = await callJson<HostedSyncResult>(handler, `/owner/${ownerB.sessionId}/sync`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerB.ownerToken}` },
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(deliverB.payload.ok && deliverB.payload.result.command?.requestId === 'cmd-rev-delivered');

        await callJson(handler, `/owner/${ownerB.sessionId}/revoke`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerB.ownerToken}` },
            body: {},
        });

        now += 100;
        const lateAckAfterRevokeB = await callJson(handler, `/owner/${ownerB.sessionId}/sync`, {
            headers: { Origin: PROD_ORIGIN, Authorization: `Bearer ${ownerB.ownerToken}` },
            body: {
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'cmd-rev-delivered', status: 'scheduled' },
            },
        });
        assert.equal(lateAckAfterRevokeB.status, 401);
    });
});

test('deduplication across restarts, 409 request_conflict on different content, zero track/revision mutation, and full draft coexistence (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        const now = 4_000_000;
        const service1 = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler1 = createHostedPairingHttpHandler(service1, { allowedOrigins: [PROD_ORIGIN] });

        const started = await callJson<HostedStartPairingResult>(handler1, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'dedup-and-drafts', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(started.payload.ok);
        const owner = started.payload.result;
        const redeemed = await callJson<HostedRedeemResult>(handler1, '/pair/redeem', { body: { code: owner.code } });
        assert.ok(redeemed.payload.ok);
        const client = redeemed.payload.result;

        const ideHeaders = { Authorization: `Bearer ${client.token}` };
        const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        const startCmd = { requestId: 'play-01', command: { type: 'transport', action: 'start' } };
        const firstSubmit = await callJson<HostedCommandReceipt>(handler1, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: startCmd,
        });
        assert.equal(firstSubmit.status, 200);
        assert.ok(firstSubmit.payload.ok);
        const receipt = firstSubmit.payload.result;

        // Reopen store (simulate restart): identical retry deduplicates; conflicting action -> 409 request_conflict.
        const store2 = harness.openStore();
        const service2 = new HostedPairingService({ store: store2, now: () => now });
        const handler2 = createHostedPairingHttpHandler(service2, { allowedOrigins: [PROD_ORIGIN] });

        const retrySubmit = await callJson<HostedCommandReceipt>(handler2, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: startCmd,
        });
        assert.equal(retrySubmit.status, 200, harness.name);
        assert.deepEqual(retrySubmit.payload, { ok: true, result: receipt });

        const conflictSubmit = await callJson(handler2, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'play-01', command: { type: 'transport', action: 'stop' } },
        });
        assert.equal(conflictSubmit.status, 409, harness.name);
        assert.equal(conflictSubmit.payload.ok === false && conflictSubmit.payload.error.code, 'request_conflict');

        // Invalid command payloads are rejected with 400 invalid_input.
        const badAction = await callJson(handler2, `/sessions/${client.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'bad-1', command: { type: 'transport', action: 'pause' } },
        });
        assert.equal(badAction.status, 400);
        assert.equal(badAction.payload.ok === false && badAction.payload.error.code, 'invalid_input');

        const storedSession = await store2.getSession(owner.sessionId);
        assert.ok(storedSession);
        assert.deepEqual(Object.keys(storedSession.commands ?? {}), ['play-01']);

        // Simultaneously submit a v1 draft while perform command `play-01` is pending!
        const draftPayload = {
            requestId: 'bass-01',
            trackId: 'bass',
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };
        const draftSubmit = await callJson<HostedDraftReceipt>(handler2, `/sessions/${client.sessionId}/drafts`, {
            headers: ideHeaders,
            body: draftPayload,
        });
        assert.equal(draftSubmit.status, 200);
        assert.ok(draftSubmit.payload.ok && draftSubmit.payload.result.status === 'pending');

        // One browser sync delivers BOTH pending draft AND pending command independently!
        const combinedDeliver = await callJson<HostedSyncResult>(handler2, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(combinedDeliver.status, 200);
        assert.ok(combinedDeliver.payload.ok);
        assert.equal(combinedDeliver.payload.result.pending?.requestId, 'bass-01');
        assert.equal(combinedDeliver.payload.result.command?.requestId, 'play-01');

        // Browser acks BOTH draft (`staged`) and command (`scheduled`) without applying draft yet.
        const combinedAck = await callJson<HostedSyncResult>(handler2, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: SNAPSHOT_REV3,
                ack: { requestId: 'bass-01', status: 'staged' },
                commandAck: { requestId: 'play-01', status: 'scheduled' },
            },
        });
        assert.equal(combinedAck.status, 200);
        assert.ok(combinedAck.payload.ok);
        assert.equal(combinedAck.payload.result.paired, true);
        assert.equal(combinedAck.payload.result.pending, null);
        assert.equal(combinedAck.payload.result.command, null);
        assert.deepEqual(combinedAck.payload.result.commandAckResult, { requestId: 'play-01', accepted: true });
        assert.equal(typeof combinedAck.payload.result.expiresAt, 'number');

        // Neither the command nor the staged draft mutated tracks or revision!
        const projectBeforeApply = await callJson<HostedPairingSnapshot>(
            handler2,
            `/sessions/${client.sessionId}/project`,
            { headers: ideHeaders },
        );
        assert.deepEqual(projectBeforeApply.payload, { ok: true, result: SNAPSHOT_REV3 });

        // Verify both receipts independently.
        const draftStatus = await callJson<HostedDraftReceipt>(
            handler2,
            `/sessions/${client.sessionId}/requests/bass-01`,
            { headers: ideHeaders },
        );
        assert.equal(draftStatus.payload.ok && draftStatus.payload.result.status, 'staged');

        const cmdStatus = await callJson<HostedCommandReceipt>(
            handler2,
            `/sessions/${client.sessionId}/commands/play-01`,
            { headers: ideHeaders },
        );
        assert.equal(cmdStatus.payload.ok && cmdStatus.payload.result.status, 'scheduled');

        // Manual browser apply advances revision 3 -> 4 cleanly.
        await callJson<HostedSyncResult>(handler2, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: SNAPSHOT_REV4 },
        });
        const projectAfterApply = await callJson<HostedPairingSnapshot>(
            handler2,
            `/sessions/${client.sessionId}/project`,
            { headers: ideHeaders },
        );
        assert.deepEqual(projectAfterApply.payload, { ok: true, result: SNAPSHOT_REV4 });
    });
});

test('Next.js route enforces per-client HMAC rate limits and global backup cap on /commands, records redacted audit events, and handles concurrent CAS retries on real PGlite', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    try {
        const now = 5_000_000;
        const events: HostedPairingAuditEvent[] = [];
        const clientAIp = '203.0.113.40';
        const clientBIp = '198.51.100.41';
        const clientCIp = '2001:db8::42';

        const route = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: pg, maxCasRetries: 16 }),
            createRateLimiter: () =>
                new PostgresHostedRateLimiter({
                    sql: pg,
                    windowMs: 60_000,
                    limits: { agent_command: 2, agent_command_status: 2 },
                    globalLimits: { agent_command: 4, agent_command_status: 4 },
                    autoPrune: false,
                }),
            now: () => now,
            onEvent: (event) => events.push(event),
        });

        const startRes = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: clientBIp,
                },
                body: JSON.stringify({ projectId: 'pg-perform-rl', scopes: ['read', 'perform'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(startRes.status, 200);
        const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

        const redeemRes = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: clientBIp },
                body: JSON.stringify({ code: owner.code }),
            }),
        );
        assert.equal(redeemRes.status, 200);
        const client = ((await redeemRes.json()) as { ok: true; result: HostedRedeemResult }).result;

        const postCommand = (ip: string, requestId: string, action: 'start' | 'stop') =>
            route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/commands`, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${client.token}`,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: ip,
                    },
                    body: JSON.stringify({ requestId, command: { type: 'transport', action } }),
                }),
            );

        // 1. Client A exhausts its per-client agent_command limit (2) and gets 429 on 3rd & 4th calls.
        assert.equal((await postCommand(clientAIp, 'rl-a-1', 'start')).status, 200);
        assert.equal((await postCommand(clientAIp, 'rl-a-2', 'stop')).status, 200);
        const blockedA = await postCommand(clientAIp, 'rl-a-3', 'start');
        assert.equal(blockedA.status, 429);
        assert.equal((await blockedA.json()).error.code, 'rate_limited');
        assert.equal((await postCommand(clientAIp, 'rl-a-4', 'start')).status, 429);

        // 2. Client B is NOT blocked by Client A and uses its 2 allowed calls (global count = 4 of 4).
        assert.equal((await postCommand(clientBIp, 'rl-b-1', 'start')).status, 200);
        assert.equal((await postCommand(clientBIp, 'rl-b-2', 'stop')).status, 200);

        // 3. Client C hits the global backup cap (4) -> 429 rate_limited.
        const blockedGlobal = await postCommand(clientCIp, 'rl-c-1', 'start');
        assert.equal(blockedGlobal.status, 429);
        assert.equal((await blockedGlobal.json()).error.code, 'rate_limited');

        // 4. GET /commands/{requestId} is also per-client rate limited (Client A blocked -> Client B still works).
        const getCommand = (ip: string, requestId: string) =>
            route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/commands/${requestId}`, {
                    headers: { Authorization: `Bearer ${client.token}`, [NETLIFY_CLIENT_IP_HEADER]: ip },
                }),
            );
        assert.equal((await getCommand(clientAIp, 'rl-a-1')).status, 200);
        assert.equal((await getCommand(clientAIp, 'rl-a-1')).status, 200);
        assert.equal((await getCommand(clientAIp, 'rl-a-1')).status, 429);
        assert.equal((await getCommand(clientBIp, 'rl-b-1')).status, 200);

        // 5. Deliver & ack one command so all perform audit events are emitted.
        const sync1 = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    Authorization: `Bearer ${owner.ownerToken}`,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: clientBIp,
                },
                body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(sync1.status, 200);
        const sync2 = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    Authorization: `Bearer ${owner.ownerToken}`,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: clientBIp,
                },
                body: JSON.stringify({
                    snapshot: SNAPSHOT_REV3,
                    commandAck: { requestId: 'rl-a-1', status: 'scheduled' },
                }),
            }),
        );
        assert.equal(sync2.status, 200);

        // 6. Audit events contain command lifecycle records and ZERO tokens, pairing codes, secrets, or raw IPs!
        assert.ok(events.some((e) => e.event === 'command_submitted'));
        assert.ok(events.some((e) => e.event === 'command_status_read'));
        assert.ok(events.some((e) => e.event === 'command_delivered'));
        assert.ok(events.some((e) => e.event === 'command_acknowledged' && e.accepted === true));
        assert.ok(events.some((e) => e.event === 'rate_limited'));

        const serializedAudit = JSON.stringify(events);
        const rateRows = await pg.query('SELECT bucket_key FROM hosted_pairing_rate_limits');
        const serializedRateRows = JSON.stringify(rateRows.rows);
        for (const secret of [owner.ownerToken, owner.code, client.token, TEST_RATE_SECRET, clientAIp, clientBIp, clientCIp]) {
            assert.equal(serializedAudit.includes(secret), false, `Audit logs must never leak "${secret}"`);
            assert.equal(serializedRateRows.includes(secret), false, `Rate limit rows must never leak "${secret}"`);
        }

        // 7. Concurrent Promise.all identical command retries + conflict on real PGlite via CAS -> zero duplicates!
        const casService = new HostedPairingService({
            store: new PostgresHostedPairingStore({ sql: pg, maxCasRetries: 16 }),
            now: () => now,
        });
        const raceCmd = { requestId: 'cas-cmd-1', command: { type: 'transport', action: 'start' } };
        const settled = await Promise.allSettled([
            casService.submitCommand(client.sessionId, client.token, raceCmd),
            casService.submitCommand(client.sessionId, client.token, raceCmd),
            casService.submitCommand(client.sessionId, client.token, raceCmd),
            casService.submitCommand(client.sessionId, client.token, {
                requestId: 'cas-cmd-1',
                command: { type: 'transport', action: 'stop' },
            }),
        ]);
        const fulfilled = settled.filter((r) => r.status === 'fulfilled');
        assert.ok(fulfilled.length >= 1);
        const stored = await new PostgresHostedPairingStore({ sql: pg }).getSession(owner.sessionId);
        assert.ok(stored?.commands?.['cas-cmd-1']);
    } finally {
        await pg.close();
    }
});

test('local CLI server (server.ts) accepts v1.1 perform scope and commands over real loopback HTTP', async () => {
    const parsedArgs = parseHostedLocalServerArgs(['--port', '0', '--perform-command-ttl-ms', '5000']);
    assert.equal(parsedArgs.performCommandTtlMs, 5_000);

    const auditEvents: HostedPairingAuditEvent[] = [];
    const running = await startHostedLocalServer({
        port: 0,
        allowedOrigins: [LOCAL_ORIGIN],
        performCommandTtlMs: 5_000,
        onEvent: (event) => auditEvents.push(event),
    });

    try {
        const api = `${running.url}${running.prefix}`;
        const startRes = await fetch(`${api}/pair/start`, {
            method: 'POST',
            headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                projectId: 'local-cli-perform',
                scopes: ['read', 'draft', 'perform'],
                snapshot: SNAPSHOT_REV3,
            }),
        });
        assert.equal(startRes.status, 200);
        const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

        const redeemRes = await fetch(`${api}/pair/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: owner.code }),
        });
        assert.equal(redeemRes.status, 200);
        const client = ((await redeemRes.json()) as { ok: true; result: HostedRedeemResult }).result;
        assert.deepEqual(client.scopes, ['read', 'draft', 'perform']);

        const postCmd = await fetch(`${api}/sessions/${client.sessionId}/commands`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestId: 'local-start-1', command: { type: 'transport', action: 'start' } }),
        });
        assert.equal(postCmd.status, 200);
        const receipt = ((await postCmd.json()) as { ok: true; result: HostedCommandReceipt }).result;
        assert.equal(receipt.status, 'pending');

        const ownerHeaders = {
            Origin: LOCAL_ORIGIN,
            Authorization: `Bearer ${owner.ownerToken}`,
            'Content-Type': 'application/json',
        };
        const sync1 = await fetch(`${api}/owner/${owner.sessionId}/sync`, {
            method: 'POST',
            headers: ownerHeaders,
            body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
        });
        const sync1Body = (await sync1.json()) as { ok: true; result: HostedSyncResult };
        assert.equal(sync1Body.result.command?.requestId, 'local-start-1');
        assert.equal(
            sync1Body.result.command?.command.type === 'transport' ? sync1Body.result.command.command.action : undefined,
            'start',
        );
        assert.ok((sync1Body.result.command?.ttlMs ?? 0) > 0 && (sync1Body.result.command?.ttlMs ?? 0) <= 5_000);

        const sync2 = await fetch(`${api}/owner/${owner.sessionId}/sync`, {
            method: 'POST',
            headers: ownerHeaders,
            body: JSON.stringify({
                snapshot: SNAPSHOT_REV3,
                commandAck: { requestId: 'local-start-1', status: 'scheduled' },
            }),
        });
        const sync2Body = (await sync2.json()) as { ok: true; result: HostedSyncResult };
        assert.deepEqual(sync2Body.result.commandAckResult, { requestId: 'local-start-1', accepted: true });
        assert.equal(sync2Body.result.command, null);

        const getCmd = await fetch(`${api}/sessions/${client.sessionId}/commands/local-start-1`, {
            headers: { Authorization: `Bearer ${client.token}` },
        });
        assert.equal(getCmd.status, 200);
        assert.equal(((await getCmd.json()) as { ok: true; result: HostedCommandReceipt }).result.status, 'scheduled');

        // Audit logs on local CLI never contain secrets.
        const auditText = JSON.stringify(auditEvents);
        assert.equal(auditText.includes(owner.ownerToken), false);
        assert.equal(auditText.includes(owner.code), false);
        assert.equal(auditText.includes(client.token), false);
    } finally {
        await running.close();
    }
});

test('perform edge cases: legacy v1 persisted sessions without commands field, cross-session isolation, session-TTL clamping, 405/404 handling (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 6_000_000;
        const service = new HostedPairingService({
            store: harness.openStore(),
            now: () => now,
            sessionTtlMs: 12_000,
            performCommandTtlMs: 10_000,
            browserLeaseMs: 30_000,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        // 1. Legacy v1 session persisted without `commands` field reloads cleanly on both backends.
        const v1Start = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'legacy-v1', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(v1Start.payload.ok);
        const v1Stored = await harness.openStore().getSession(v1Start.payload.result.sessionId);
        assert.ok(v1Stored);
        assert.equal(v1Stored.commands, undefined, harness.name);

        // 2. Two independent perform sessions cannot access each other's /commands; owner token rejected on /commands.
        const startA = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'iso-a', scopes: ['perform'], snapshot: SNAPSHOT_REV3 },
        });
        const startB = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'iso-b', scopes: ['perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(startA.payload.ok && startB.payload.ok);
        const ownerA = startA.payload.result;
        const ownerB = startB.payload.result;
        const clientA = ((await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: ownerA.code } })).payload as {
            ok: true;
            result: HostedRedeemResult;
        }).result;
        const clientB = ((await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: ownerB.code } })).payload as {
            ok: true;
            result: HostedRedeemResult;
        }).result;

        assert.equal(
            (
                await callJson(handler, `/sessions/${clientB.sessionId}/commands`, {
                    headers: { Authorization: `Bearer ${clientA.token}` },
                    body: { requestId: 'cross-1', command: { type: 'transport', action: 'start' } },
                })
            ).status,
            401,
        );
        assert.equal(
            (
                await callJson(handler, `/sessions/${clientA.sessionId}/commands`, {
                    headers: { Authorization: `Bearer ${ownerA.ownerToken}` },
                    body: { requestId: 'owner-as-ide', command: { type: 'transport', action: 'start' } },
                })
            ).status,
            401,
        );

        // 3. Wrong HTTP methods return 405 with Allow header; missing command returns 404 request_not_found.
        const wrongPost = await handler.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${clientA.sessionId}/commands`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${clientA.token}` },
            }),
        );
        assert.equal(wrongPost.status, 405);
        assert.equal(wrongPost.headers.get('allow'), 'POST');

        const wrongGet = await handler.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${clientA.sessionId}/commands/missing-1`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json' },
                body: '{}',
            }),
        );
        assert.equal(wrongGet.status, 405);
        assert.equal(wrongGet.headers.get('allow'), 'GET');

        const missingCmd = await callJson(handler, `/sessions/${clientA.sessionId}/commands/does-not-exist`, {
            headers: { Authorization: `Bearer ${clientA.token}` },
        });
        assert.equal(missingCmd.status, 404);
        assert.equal(missingCmd.payload.ok === false && missingCmd.payload.error.code, 'request_not_found');

        // 4. Command expiresAt is clamped to session.expiresAt when session has less than performCommandTtlMs left.
        now += 9_000; // 3_000ms left before session expires at 6_012_000
        const clamped = await callJson<HostedCommandReceipt>(handler, `/sessions/${clientA.sessionId}/commands`, {
            headers: { Authorization: `Bearer ${clientA.token}` },
            body: { requestId: 'clamped-1', command: { type: 'transport', action: 'stop' } },
        });
        assert.equal(clamped.status, 200);
        assert.equal(clamped.payload.ok && clamped.payload.result.expiresAt, ownerA.expiresAt);
    });
});

test('Phase 5 (F-016 & F-017): sliding renewal capped at 4h, /renew, /reissue-code without ending session, and HTTP /pair/request -> decide -> claim (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 10_000_000;
        const service = new HostedPairingService({ store: harness.openStore(), now: () => now });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        // 1. Default code TTL is 5 minutes (300_000 ms).
        const started = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'long-set', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.equal(started.status, 200);
        assert.ok(started.payload.ok);
        const owner = started.payload.result;
        assert.equal(owner.pairExpiresAt, now + 5 * 60_000, harness.name);

        const redeemed = await callJson<HostedRedeemResult>(handler, '/pair/redeem', { body: { code: owner.code } });
        assert.ok(redeemed.payload.ok);
        const client1 = redeemed.payload.result;
        const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        // 2. Sliding renewal advances session expiry on sync + explicit /renew up to the 4h cap.
        // Simulate periodic browser sync heartbeats every 20 s for 15 minutes (keeping the 30 s lease alive).
        for (let step = 0; step < 45; step += 1) {
            now += 20_000;
            const hb = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: SNAPSHOT_REV3 },
            });
            assert.equal(hb.status, 200, harness.name);
        }
        const renew1 = await callJson<{ expiresAt: number; maxExpiresAt: number }>(handler, `/owner/${owner.sessionId}/renew`, {
            method: 'POST',
            headers: ownerHeaders,
            body: {},
        });
        assert.equal(renew1.status, 200, harness.name);
        assert.ok(renew1.payload.ok);
        assert.equal(renew1.payload.result.expiresAt, now + 20 * 60_000);
        assert.equal(renew1.payload.result.maxExpiresAt, 10_000_000 + 4 * 60 * 60_000);

        // 3. Reissue code keeps the same session alive and lets a new client redeem without ending session.
        const reissued = await callJson<{ code: string; pairExpiresAt: number; expiresAt: number }>(
            handler,
            `/owner/${owner.sessionId}/reissue-code`,
            { method: 'POST', headers: ownerHeaders, body: {} },
        );
        assert.equal(reissued.status, 200, harness.name);
        assert.ok(reissued.payload.ok);
        assert.notEqual(reissued.payload.result.code, owner.code);
        assert.equal(reissued.payload.result.pairExpiresAt, now + 5 * 60_000);

        const redeemed2 = await callJson<HostedRedeemResult>(handler, '/pair/redeem', {
            body: { code: reissued.payload.result.code },
        });
        assert.equal(redeemed2.status, 200, harness.name);
        assert.ok(redeemed2.payload.ok);
        assert.equal(redeemed2.payload.result.sessionId, owner.sessionId);
        assert.notEqual(redeemed2.payload.result.token, client1.token);

        // 4. F-017 HTTP pair/request -> owner/pair-requests -> decide(approve) -> claim (single-use).
        const pairReq = await callJson<{ requestId: string; phrase: string; claimToken: string; status: string }>(
            handler,
            '/pair/request',
            { body: { scopes: ['read', 'draft', 'perform'], clientLabel: 'Stdio IDE' } },
        );
        assert.equal(pairReq.status, 200, harness.name);
        assert.ok(pairReq.payload.ok);
        const { requestId, phrase, claimToken } = pairReq.payload.result;
        assert.match(phrase, /^[a-z]+-[a-z]+-[a-z]+$/);

        const pendingList = await callJson<{ requests: Array<{ requestId: string; phrase: string }> }>(
            handler,
            '/owner/pair-requests',
            { headers: { Origin: PROD_ORIGIN }, body: {} },
        );
        assert.equal(pendingList.status, 200);
        assert.ok(pendingList.payload.ok && pendingList.payload.result.requests.some((r) => r.requestId === requestId));

        const decided = await callJson(handler, `/owner/pair-requests/${requestId}/decide`, {
            headers: { Origin: PROD_ORIGIN },
            body: { decision: 'approve', sessionId: owner.sessionId, ownerToken: owner.ownerToken },
        });
        assert.equal(decided.status, 200, harness.name);

        const claimed = await callJson<{ status: string; sessionId: string; token: string; scopes: string[] }>(
            handler,
            `/pair/request/${requestId}/claim`,
            { method: 'POST', headers: { Authorization: `Bearer ${claimToken}` }, body: {} },
        );
        assert.equal(claimed.status, 200, harness.name);
        assert.ok(claimed.payload.ok && claimed.payload.result.status === 'approved');
        assert.equal(claimed.payload.result.sessionId, owner.sessionId);

        // Second claim with the same claimToken fails (single-use).
        const replayClaim = await callJson(handler, `/pair/request/${requestId}/claim`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${claimToken}` },
            body: {},
        });
        assert.equal(replayClaim.status, 401, harness.name);
    });
});

test('Live DJ v2: opt-in Performer mode (off by default), rate caps, tempo lock, controlExpiresAt, revoke-control, and sliding expiresAt (File & PGlite)', async () => {
    await withEachBackend(async (harness) => {
        let now = 5_000_000;
        const service = new HostedPairingService({
            store: harness.openStore(),
            now: () => now,
            sessionTtlMs: 20 * 60_000,
            maxSessionLifetimeMs: 4 * 60 * 60_000,
            browserLeaseMs: 120_000,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });

        // 1. IDE requests control + 10 min Performer mode, but musician approves WITHOUT grantControl -> control NOT granted!
        const reqNoOptIn = await callJson<{ requestId: string; phrase: string; claimToken: string }>(
            handler,
            '/pair/request',
            { body: { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 10, clientLabel: 'Claude Performer' } },
        );
        assert.equal(reqNoOptIn.status, 200, harness.name);
        assert.ok(reqNoOptIn.payload.ok);

        const startBase = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
            headers: { Origin: PROD_ORIGIN },
            body: { projectId: 'v2-perf', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 },
        });
        assert.ok(startBase.payload.ok);
        const owner = startBase.payload.result;
        const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        const approveNoOptIn = await callJson(handler, `/owner/pair-requests/${reqNoOptIn.payload.result.requestId}/decide`, {
            headers: { Origin: PROD_ORIGIN },
            body: { decision: 'approve', sessionId: owner.sessionId, ownerToken: owner.ownerToken },
        });
        assert.equal(approveNoOptIn.status, 200, harness.name);
        const claimedNoOptIn = await callJson<{ status: string; scopes: string[]; token: string; controlExpiresAt?: number | null }>(
            handler,
            `/pair/request/${reqNoOptIn.payload.result.requestId}/claim`,
            { method: 'POST', headers: { Authorization: `Bearer ${reqNoOptIn.payload.result.claimToken}` }, body: {} },
        );
        assert.ok(claimedNoOptIn.payload.ok && claimedNoOptIn.payload.result.status === 'approved');
        assert.equal(claimedNoOptIn.payload.result.scopes.includes('control'), false, `${harness.name}: control must stay off without opt-in`);

        // 2. Second request approved WITH explicit grantControl + performerMinutes: 5 -> grants control + controlExpiresAt!
        const reqOptIn = await callJson<{ requestId: string; phrase: string; claimToken: string }>(
            handler,
            '/pair/request',
            { body: { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 5, clientLabel: 'Claude Performer' } },
        );
        assert.ok(reqOptIn.payload.ok);
        const approveOptIn = await callJson(handler, `/owner/pair-requests/${reqOptIn.payload.result.requestId}/decide`, {
            headers: { Origin: PROD_ORIGIN },
            body: {
                decision: 'approve',
                sessionId: owner.sessionId,
                ownerToken: owner.ownerToken,
                grantControl: true,
                performerMinutes: 5,
            },
        });
        assert.equal(approveOptIn.status, 200, harness.name);
        const claimedOptIn = await callJson<{ status: string; sessionId: string; token: string; scopes: string[]; controlExpiresAt?: number | null }>(
            handler,
            `/pair/request/${reqOptIn.payload.result.requestId}/claim`,
            { method: 'POST', headers: { Authorization: `Bearer ${reqOptIn.payload.result.claimToken}` }, body: {} },
        );
        assert.ok(claimedOptIn.payload.ok && claimedOptIn.payload.result.status === 'approved');
        assert.equal(claimedOptIn.payload.result.scopes.includes('control'), true, harness.name);
        assert.equal(claimedOptIn.payload.result.controlExpiresAt, now + 5 * 60_000, harness.name);

        const ideHeaders = { Authorization: `Bearer ${claimedOptIn.payload.result.token}` };
        const runningTakeSnap = {
            ...SNAPSHOT_REV3,
            takeStatus: {
                takeId: 'take-perf-1',
                state: 'running',
                bar: 4,
                endBar: 64,
                bpm: 128,
                phrase: 1,
                beatInBar: 1,
                section: 'Intro',
                recording: false,
                elapsedSeconds: 7.5,
                nextCues: [],
                ledgerTail: [],
                levels: { peakDbfs: -6.2, rmsDbfs: -12.5 },
            },
        };
        const sync1 = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: runningTakeSnap },
        });
        assert.ok(sync1.payload.ok);
        assert.equal(sync1.payload.result.controlExpiresAt, now + 5 * 60_000);

        // 3. Performer mode rate caps: max 1 score change/bar. Inside a running take a tempo change needs its place.
        const perfScore1 = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders,
            body: {
                requestId: 'perf-score-1',
                command: { type: 'perform', targetBar: 9, source: 'stack(s("bd*4"), note("c2*4").s("triangle"))' },
            },
        });
        assert.equal(perfScore1.status, 200, harness.name);
        const perfScore2SameBar = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders,
            body: {
                requestId: 'perf-score-2',
                command: { type: 'perform', targetBar: 9, source: 'stack(s("bd*4"), note("g2*4").s("triangle"))' },
            },
        });
        assert.equal(perfScore2SameBar.status, 429, harness.name);
        assert.equal(perfScore2SameBar.payload.ok === false && perfScore2SameBar.payload.error.code, 'rate_cap_exceeded');

        const tempoDuringTake = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders,
            body: {
                requestId: 'perf-tempo-locked',
                command: { type: 'perform', bpm: 132 },
            },
        });
        assert.equal(tempoDuringTake.status, 409, harness.name);
        assert.equal(tempoDuringTake.payload.ok === false && tempoDuringTake.payload.error.code, 'tempo_locked');
        const tempoAtBar = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders,
            body: { requestId: 'perf-tempo-at-bar', command: { type: 'perform', targetBar: 13, bpm: 132, bpmBars: 4 } },
        });
        assert.equal(tempoAtBar.status, 200, harness.name);
        // A rehearsal changes nothing, so it may come before or after the bar's one score change. It needs a score.
        for (const [requestId, targetBar] of [['perf-rehearse-1', 9], ['perf-rehearse-2', 11]] as const) {
            const rehearsal = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
                headers: ideHeaders, body: { requestId, command: { type: 'perform', targetBar, rehearse: true, source: 'stack(s("bd*4"), note("g2*4").s("triangle"))' } },
            });
            assert.equal(rehearsal.status, 200, harness.name);
        }
        const armedAnyway = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders, body: { requestId: 'perf-anyway', command: { type: 'perform', targetBar: 11, anyway: true, edits: [{ trackId: 'drums', source: 's("bd*4").gain(2)' }] } },
        });
        assert.equal(armedAnyway.status, 200, harness.name);
        const nothingToRehearse = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders, body: { requestId: 'perf-rehearse-3', command: { type: 'perform', targetBar: 14, rehearse: true, operations: [{ type: 'set_mute', trackId: 'bass', muted: true }] } },
        });
        assert.equal(nothingToRehearse.status, 400, harness.name);

        // 3b. The limits count per bar, not per pairing: an AI can go on playing.
        const send = (requestId: string, command: object) => callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders, body: { requestId, command: { type: 'perform', ...command } },
        });
        const sync = async (takeStatus: object) => assert.ok((await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders, body: { snapshot: { ...runningTakeSnap, takeStatus: { ...runningTakeSnap.takeStatus, ...takeStatus } } },
        })).payload.ok, harness.name);
        const refused = async (requestId: string, command: object, longest: number) => {
            const { status, payload } = await send(requestId, command);
            assert.equal(status, 429, `${harness.name} ${requestId}`);
            assert.ok(!payload.ok && payload.error.code === 'rate_cap_exceeded' && payload.error.retryAfterMs! > 0 && payload.error.retryAfterMs! <= longest, `${requestId}: ${JSON.stringify(payload)}`);
        };
        const score = { source: 's("bd*4")' }, moves = (count: number) => ({ operations: Array.from({ length: count }, (_, i) => ({ type: 'set_gain', trackId: 'bass', gain: i / 10 })) });
        // At 128 BPM a bar lasts 1.875 seconds. Moves without a bar of their own count for that long.
        assert.equal((await send('perf-now-1', moves(8))).status, 200, harness.name);
        await refused('perf-now-2', moves(1), 1500);
        now += 1900;
        assert.equal((await send('perf-now-3', moves(8))).status, 200, harness.name);
        // Between takes there are no bar numbers.
        await sync({ state: 'ended', bar: 64, elapsedSeconds: 120 });
        now += 1900;
        for (const round of [1, 2, 3]) {
            assert.equal((await send(`perf-free-${round}`, score)).status, 200, `${harness.name} round ${round}`);
            now += 900;
            await refused(`perf-free-${round}-too-soon`, score, 976);
            now += 1000;
        }
        // The next take begins at bar 1 again, and bar 9 is free.
        now += 10_000;
        await sync({ takeId: 'take-perf-2', bar: 1, elapsedSeconds: 1 });
        assert.equal((await send('perf-second-take', { ...score, targetBar: 9 })).status, 200, harness.name);
        await refused('perf-second-take-again', { ...score, targetBar: 9 }, 1500);

        // 4. Stop AI (`POST /owner/{id}/revoke-control`) strips `control` while keeping session alive!
        const revoked = await callJson<{ controlRevoked: true; scopes: string[] }>(handler, `/owner/${owner.sessionId}/revoke-control`, {
            headers: ownerHeaders,
            body: {},
        });
        assert.equal(revoked.status, 200, harness.name);
        assert.ok(revoked.payload.ok && revoked.payload.result.controlRevoked === true);
        assert.equal(revoked.payload.result.scopes.includes('control'), false);
        assert.equal(revoked.payload.result.scopes.includes('read'), true);

        // Session still reads project, but `perform` command now fails with `insufficient_scope` + hint!
        const readAfterRevoke = await callJson<HostedPairingSnapshot>(handler, `/sessions/${owner.sessionId}/project`, {
            headers: ideHeaders,
        });
        assert.equal(readAfterRevoke.status, 200, harness.name);

        const perfAfterRevoke = await callJson<HostedCommandReceipt>(handler, `/sessions/${owner.sessionId}/commands`, {
            headers: ideHeaders,
            body: {
                requestId: 'perf-after-stop-ai',
                command: { type: 'perform', targetBar: 17, source: 's("bd*4")' },
            },
        });
        assert.equal(perfAfterRevoke.status, 403, harness.name);
        assert.equal(perfAfterRevoke.payload.ok === false && perfAfterRevoke.payload.error.code, 'insufficient_scope');
        assert.ok(perfAfterRevoke.payload.ok === false && typeof perfAfterRevoke.payload.error.hint === 'string');

        // 5. F-029: Browser sync returns slid expiresAt as time advances.
        now += 60_000;
        const slidSync = await callJson<HostedSyncResult>(handler, `/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: runningTakeSnap },
        });
        assert.ok(slidSync.payload.ok);
        assert.equal(slidSync.payload.result.expiresAt, now + 20 * 60_000, harness.name);
    });
});


