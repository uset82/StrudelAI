import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    createHostedPairingHttpServer,
    FileHostedPairingStore,
    HostedPairingService,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedDraftReceipt,
    type HostedPairingSnapshot,
    type HostedPairingStore,
    type HostedRedeemResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const LOCAL_ORIGIN = 'http://localhost:3000';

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

async function withTempStorePath<T>(run: (storePath: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-t05-'));
    const storePath = join(dir, 'hosted-pairing-store.json');
    try {
        return await run(storePath);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function fetchJson<T>(
    baseUrl: string,
    path: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; payload: HostedApiEnvelope<T> }> {
    const hasBody = init?.body !== undefined;
    const res = await fetch(`${baseUrl}${path}`, {
        method: init?.method ?? (hasBody ? 'POST' : 'GET'),
        headers: {
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...init?.headers,
        },
        ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, payload: (await res.json()) as HostedApiEnvelope<T> };
}

test('T05-1: IDE disconnects mid-POST /drafts (both post-commit drop and mid-body abort) and retries with same requestId -> strictly one draft and one outcome', async () => {
    await withTempStorePath(async (storePath) => {
        const backingStore = new FileHostedPairingStore({ filePath: storePath });

        // Sub-case A: Network drops AFTER durable commit, BEFORE the HTTP response reaches the IDE.
        let dropNextDraftResponse = false;
        let commitHookFired = false;
        let activeSocketToDrop: IncomingMessage['socket'] | null = null;

        const instrumentedStore: HostedPairingStore = {
            createSession: (session, opts) => backingStore.createSession(session, opts),
            getSession: (id) => backingStore.getSession(id),
            redeemByCodeHash: (hash, mutate) => backingStore.redeemByCodeHash(hash, mutate),
            pruneExpired: (opts) => backingStore.pruneExpired(opts),
            updateSession: async (id, mutate) => {
                const result = await backingStore.updateSession(id, mutate);
                if (dropNextDraftResponse) {
                    dropNextDraftResponse = false;
                    commitHookFired = true;
                    // Simulate TCP link loss right after durable persistence, before HTTP response flushes.
                    activeSocketToDrop?.destroy();
                }
                return result;
            },
        };

        const service = new HostedPairingService({ store: instrumentedStore });
        const innerServer = createHostedPairingHttpServer(service, { allowedOrigins: [LOCAL_ORIGIN] });
        // Wrap with a thin TCP listener reference so we can deterministically drop the in-flight socket.
        const proxyServer = createServer((req: IncomingMessage, res: ServerResponse) => {
            if (req.method === 'POST' && req.url?.endsWith('/drafts') && dropNextDraftResponse) {
                activeSocketToDrop = req.socket;
            }
            innerServer.emit('request', req, res);
        });

        proxyServer.listen(0, '127.0.0.1');
        await once(proxyServer, 'listening');
        const address = proxyServer.address();
        assert.ok(address && typeof address === 'object');
        const baseUrl = `http://127.0.0.1:${address.port}`;

        try {
            const started = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_ORIGIN },
                body: { projectId: 't05-disconnect', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 },
            });
            assert.ok(started.payload.ok);
            const owner = started.payload.result;

            const redeemed = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: owner.code },
            });
            assert.ok(redeemed.payload.ok);
            const client = redeemed.payload.result;

            const ideHeaders = { Authorization: `Bearer ${client.token}` };
            const ownerHeaders = { Origin: LOCAL_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

            // --- Sub-case B first: raw TCP socket aborts mid-body BEFORE valid JSON arrives ---
            await new Promise<void>((resolve, reject) => {
                const socket = connect({ host: '127.0.0.1', port: address.port }, () => {
                    const partialBody = '{"requestId":"bass-01","trackId":"bass"';
                    socket.write(
                        [
                            `POST ${PREFIX}/sessions/${client.sessionId}/drafts HTTP/1.1`,
                            `Host: 127.0.0.1:${address.port}`,
                            `Authorization: Bearer ${client.token}`,
                            'Content-Type: application/json',
                            'Content-Length: 180',
                            '',
                            partialBody,
                        ].join('\r\n'),
                        () => {
                            // Abruptly sever socket mid-upload before the remaining bytes arrive.
                            socket.destroy();
                            resolve();
                        },
                    );
                });
                socket.on('error', reject);
            });

            // Wait briefly and confirm NO partial draft was created.
            await new Promise((r) => setTimeout(r, 80));
            const storedAfterPartial = await backingStore.getSession(owner.sessionId);
            assert.ok(storedAfterPartial);
            assert.deepEqual(Object.keys(storedAfterPartial.requests), []);

            // --- Sub-case A: POST /drafts commits durably, then socket drops before response arrives ---
            const draft = {
                requestId: 'bass-01',
                trackId: 'bass' as const,
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            };
            dropNextDraftResponse = true;
            await assert.rejects(
                () =>
                    fetch(`${baseUrl}${PREFIX}/sessions/${client.sessionId}/drafts`, {
                        method: 'POST',
                        headers: { ...ideHeaders, 'Content-Type': 'application/json' },
                        body: JSON.stringify(draft),
                    }),
                'Expected network failure when connection drops mid-response.',
            );
            assert.equal(commitHookFired, true, 'Draft must have committed before socket dropped.');

            // IDE retries the exact same requestId -> receives original pending receipt with NO duplicate.
            const retry = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: draft },
            );
            assert.equal(retry.status, 200);
            assert.ok(retry.payload.ok);
            assert.equal(retry.payload.result.requestId, 'bass-01');
            assert.equal(retry.payload.result.status, 'pending');

            const storedAfterRetry = await backingStore.getSession(owner.sessionId);
            assert.ok(storedAfterRetry);
            assert.deepEqual(Object.keys(storedAfterRetry.requests), ['bass-01']);

            // Browser receives the draft once and acknowledges `staged` -> one final outcome.
            const sync1 = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: SNAPSHOT_REV3 },
            });
            assert.ok(sync1.payload.ok);
            assert.equal(sync1.payload.result.pending?.requestId, 'bass-01');

            const sync2 = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: SNAPSHOT_REV3, ack: { requestId: 'bass-01', status: 'staged' } },
            });
            assert.ok(sync2.payload.ok);
            assert.equal(sync2.payload.result.paired, true);
            assert.equal(sync2.payload.result.pending, null);
            assert.equal(typeof sync2.payload.result.expiresAt, 'number');

            const status = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/requests/bass-01`,
                { headers: ideHeaders },
            );
            assert.ok(status.payload.ok);
            assert.equal(status.payload.result.status, 'staged');
            assert.equal(status.payload.result.expiresAt, retry.payload.result.expiresAt);
        } finally {
            proxyServer.closeAllConnections();
            await new Promise<void>((resolve, reject) => proxyServer.close((err) => (err ? reject(err) : resolve())));
        }
    });
});

test('T05-2: revoking a session while a draft is queued guarantees the browser never receives it (including across restart)', async () => {
    await withTempStorePath(async (storePath) => {
        const service1 = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: storePath }) });
        const server1 = createHostedPairingHttpServer(service1, { allowedOrigins: [LOCAL_ORIGIN] });
        server1.listen(0, '127.0.0.1');
        await once(server1, 'listening');
        const addr1 = server1.address();
        assert.ok(addr1 && typeof addr1 === 'object');
        const baseUrl1 = `http://127.0.0.1:${addr1.port}`;

        let owner!: HostedStartPairingResult;
        let client!: HostedRedeemResult;
        const draft = {
            requestId: 'bass-queued-revoke',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };

        try {
            const started = await fetchJson<HostedStartPairingResult>(baseUrl1, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_ORIGIN },
                body: { projectId: 't05-revoke-queued', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 },
            });
            assert.ok(started.payload.ok);
            owner = started.payload.result;

            const redeemed = await fetchJson<HostedRedeemResult>(baseUrl1, `${PREFIX}/pair/redeem`, {
                body: { code: owner.code },
            });
            assert.ok(redeemed.payload.ok);
            client = redeemed.payload.result;

            // IDE queues draft while browser has not polled yet (`delivered: false`).
            const queued = await fetchJson<HostedDraftReceipt>(
                baseUrl1,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: { Authorization: `Bearer ${client.token}` }, body: draft },
            );
            assert.equal(queued.status, 200);
            assert.ok(queued.payload.ok && queued.payload.result.status === 'pending');

            // Browser revokes before polling.
            const revoked = await fetchJson(baseUrl1, `${PREFIX}/owner/${owner.sessionId}/revoke`, {
                headers: { Origin: LOCAL_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` },
                body: {},
            });
            assert.equal(revoked.status, 200);
            assert.deepEqual(revoked.payload, { ok: true, result: { revoked: true } });

            // Subsequent browser sync MUST NOT receive the queued draft; returns 401 unauthorized.
            const syncAfterRevoke = await fetchJson<HostedSyncResult>(
                baseUrl1,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                {
                    headers: { Origin: LOCAL_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` },
                    body: { snapshot: SNAPSHOT_REV3 },
                },
            );
            assert.equal(syncAfterRevoke.status, 401);
            assert.equal(syncAfterRevoke.payload.ok === false && syncAfterRevoke.payload.error.code, 'unauthorized');

            // IDE cannot read, re-submit, or inspect the revoked request.
            const ideHeaders = { Authorization: `Bearer ${client.token}` };
            assert.equal((await fetchJson(baseUrl1, `${PREFIX}/sessions/${client.sessionId}/project`, { headers: ideHeaders })).status, 401);
            assert.equal(
                (await fetchJson(baseUrl1, `${PREFIX}/sessions/${client.sessionId}/requests/${draft.requestId}`, { headers: ideHeaders })).status,
                401,
            );
        } finally {
            server1.closeAllConnections();
            await new Promise<void>((resolve, reject) => server1.close((err) => (err ? reject(err) : resolve())));
        }

        // Restart server over the same file store: queued draft remains permanently erased.
        const store2 = new FileHostedPairingStore({ filePath: storePath });
        assert.equal(await store2.getSession(owner.sessionId), null);
        const service2 = new HostedPairingService({ store: store2 });
        const server2 = createHostedPairingHttpServer(service2, { allowedOrigins: [LOCAL_ORIGIN] });
        server2.listen(0, '127.0.0.1');
        await once(server2, 'listening');
        const addr2 = server2.address();
        assert.ok(addr2 && typeof addr2 === 'object');
        const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

        try {
            const syncAfterRestart = await fetchJson(baseUrl2, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                headers: { Origin: LOCAL_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` },
                body: { snapshot: SNAPSHOT_REV3 },
            });
            assert.equal(syncAfterRestart.status, 401);
        } finally {
            server2.closeAllConnections();
            await new Promise<void>((resolve, reject) => server2.close((err) => (err ? reject(err) : resolve())));
        }
    });
});

test('T05-3: browser disconnected until draft expires never receives it on reconnect and request reads expired', async () => {
    await withTempStorePath(async (storePath) => {
        let now = 500_000;
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({
            store,
            now: () => now,
            sessionTtlMs: 60_000,
            pairTtlMs: 10_000,
            commandTtlMs: 100,
            browserLeaseMs: 500,
        });
        const server = createHostedPairingHttpServer(service, { allowedOrigins: [LOCAL_ORIGIN] });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        try {
            const started = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_ORIGIN },
                body: { projectId: 't05-browser-offline-expiry', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 },
            });
            assert.ok(started.payload.ok);
            const owner = started.payload.result;

            const redeemed = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: owner.code },
            });
            assert.ok(redeemed.payload.ok);
            const client = redeemed.payload.result;

            const ideHeaders = { Authorization: `Bearer ${client.token}` };
            const ownerHeaders = { Origin: LOCAL_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

            const expiredDraft = {
                requestId: 'bass-expired-offline',
                trackId: 'bass' as const,
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            };
            const submitted = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: expiredDraft },
            );
            assert.equal(submitted.status, 200);
            assert.ok(submitted.payload.ok);
            assert.equal(submitted.payload.result.status, 'pending');
            assert.equal(submitted.payload.result.expiresAt, 500_100);

            // Browser stays disconnected past draft expiry (+150ms), still inside browserLeaseMs (500ms).
            now += 150;

            // Browser reconnects and syncs -> MUST NOT receive the expired draft!
            const reconnectSync = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                { headers: ownerHeaders, body: { snapshot: SNAPSHOT_REV3 } },
            );
            assert.equal(reconnectSync.status, 200);
            assert.equal(reconnectSync.status, 200);
            assert.ok(reconnectSync.payload.ok);
            assert.equal(reconnectSync.payload.result.paired, true);
            assert.equal(reconnectSync.payload.result.pending, null);
            assert.equal(typeof reconnectSync.payload.result.expiresAt, 'number');

            // IDE reads request status -> "expired".
            const statusAfterReconnect = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/requests/${expiredDraft.requestId}`,
                { headers: ideHeaders },
            );
            assert.equal(statusAfterReconnect.status, 200);
            assert.deepEqual(statusAfterReconnect.payload, {
                ok: true,
                result: { requestId: expiredDraft.requestId, status: 'expired', expiresAt: 500_100 },
            });

            // Retrying the same requestId never revives it; a fresh requestId can proceed normally.
            const retryExpired = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: expiredDraft },
            );
            assert.equal(retryExpired.status, 200);
            assert.equal(retryExpired.payload.ok && retryExpired.payload.result.status, 'expired');

            const freshDraft = { ...expiredDraft, requestId: 'bass-after-expiry' };
            const freshSubmit = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: freshDraft },
            );
            assert.equal(freshSubmit.status, 200);
            assert.equal(freshSubmit.payload.ok && freshSubmit.payload.result.status, 'pending');

            // If the browser disconnects longer than browserLeaseMs (500ms), session expires cleanly -> 401.
            now += 501;
            const lateReconnect = await fetchJson(baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: SNAPSHOT_REV3 },
            });
            assert.equal(lateReconnect.status, 401);
            assert.equal(lateReconnect.payload.ok === false && lateReconnect.payload.error.code, 'unauthorized');
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
        }
    });
});
