import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { request as httpRequest, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import {
    createHostedPairingHttpHandler,
    createHostedPairingHttpServer,
    FileHostedPairingStore,
    FixedWindowRateLimiter,
    HostedPairingError,
    HostedPairingService,
    parseHostedLocalServerArgs,
    startHostedLocalServer,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedDraftReceipt,
    type HostedPairingAuditEvent,
    type HostedPairingSnapshot,
    type HostedRedeemResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const execFileAsync = promisify(execFile);

const BROWSER_ORIGIN = 'https://studio.strudelai.example';
const PREVIEW_ORIGIN = 'https://preview-42--studio.strudelai.example';
const LOCAL_BROWSER_ORIGIN = 'http://localhost:3000';
const PREFIX = STUDIO_HOSTED_API_PREFIX; // '/api/studio/v1'

function buildSnapshot(revision: number, bass: string, drums = 's("bd sd bd sd")'): HostedPairingSnapshot {
    const base = createStudioProject({
        drums,
        bass,
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    });
    return { revision, tracks: base.tracks };
}

async function withTempStorePath<T>(run: (storePath: string, dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-pairing-'));
    const storePath = join(dir, 'hosted-pairing-store.json');
    try {
        return await run(storePath, dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function startNodeServer(
    service: HostedPairingService,
    options: Parameters<typeof createHostedPairingHttpServer>[1],
): Promise<{ server: Server; baseUrl: string; close: () => Promise<void> }> {
    const server = createHostedPairingHttpServer(service, options);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const close = async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    };
    return { server, baseUrl, close };
}

async function fetchJson<T>(
    baseUrl: string,
    path: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; headers: Headers; payload: HostedApiEnvelope<T> }> {
    const hasBody = init?.body !== undefined;
    const response = await fetch(`${baseUrl}${path}`, {
        method: init?.method ?? (hasBody ? 'POST' : 'GET'),
        headers: {
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...init?.headers,
        },
        ...(hasBody ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) } : {}),
    });
    const payload = (await response.json()) as HostedApiEnvelope<T>;
    return { status: response.status, headers: response.headers, payload };
}

function expectHostedCode(code: string, status?: number) {
    return (error: unknown): boolean =>
        error instanceof HostedPairingError &&
        error.code === code &&
        (status === undefined || error.status === status);
}

test('first goal end-to-end on /api/studio/v1: read bass, submit draft -> pending, stage != applied, manual apply -> revision 4', async () => {
    await withTempStorePath(async (storePath) => {
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({ store });
        const { baseUrl, close } = await startNodeServer(service, {
            allowedOrigins: [LOCAL_BROWSER_ORIGIN],
        });

        try {
            const snapshotRev3 = buildSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
            const proposedDraft = {
                requestId: 'bass-01',
                trackId: 'bass' as const,
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            };

            // 1. Browser creates one-time pairing session at revision 3.
            const started = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { projectId: 'rock-groove', scopes: ['read', 'draft'], snapshot: snapshotRev3 },
            });
            assert.equal(started.status, 200);
            assert.equal(started.headers.get('cache-control'), 'no-store');
            assert.equal(started.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(started.headers.get('referrer-policy'), 'no-referrer');
            assert.equal(started.payload.ok, true);
            if (!started.payload.ok) throw new Error('Expected pair start success');
            const owner = started.payload.result;

            // 2. IDE redeems one-time code. Reusing the code fails with 401.
            const redeemed = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: owner.code },
            });
            assert.equal(redeemed.status, 200);
            assert.equal(redeemed.payload.ok, true);
            if (!redeemed.payload.ok) throw new Error('Expected redeem success');
            const client = redeemed.payload.result;
            assert.equal(client.sessionId, owner.sessionId);
            assert.deepEqual(client.scopes, ['read', 'draft']);

            const secondRedeem = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: owner.code },
            });
            assert.equal(secondRedeem.status, 401);
            assert.equal(secondRedeem.payload.ok, false);
            if (secondRedeem.payload.ok) throw new Error('Expected single-use code rejection');
            assert.equal(secondRedeem.payload.error.code, 'invalid_pair_code');

            const ideHeaders = { Authorization: `Bearer ${client.token}` };
            const ownerHeaders = { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

            // 3. Authorized IDE reads the project and inspects the bass track.
            const projectRead = await fetchJson<HostedPairingSnapshot>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/project`,
                { headers: ideHeaders },
            );
            assert.equal(projectRead.status, 200);
            assert.deepEqual(projectRead.payload, { ok: true, result: snapshotRev3 });

            // 4. Authorized IDE proposes a bass draft at revision 3 -> returns pending; bass unchanged.
            const submitted = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: proposedDraft },
            );
            assert.equal(submitted.status, 200);
            assert.equal(submitted.payload.ok, true);
            if (!submitted.payload.ok) throw new Error('Expected pending draft receipt');
            assert.equal(submitted.payload.result.requestId, 'bass-01');
            assert.equal(submitted.payload.result.status, 'pending');
            const originalReceipt = submitted.payload.result;

            // Verify bass did NOT change while pending.
            const whilePendingRead = await fetchJson<HostedPairingSnapshot>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/project`,
                { headers: ideHeaders },
            );
            assert.deepEqual(whilePendingRead.payload, { ok: true, result: snapshotRev3 });

            // 5. Shared contract error checks:
            // 5a. Identical retry returns exact same receipt with no duplicate.
            const retryIdentical = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: proposedDraft },
            );
            assert.equal(retryIdentical.status, 200);
            assert.deepEqual(retryIdentical.payload, { ok: true, result: originalReceipt });

            // 5b. Same requestId with different content -> 409 request_conflict.
            const conflictPayload = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: { ...proposedDraft, source: 'note("e2 a2").s("triangle")' } },
            );
            assert.equal(conflictPayload.status, 409);
            assert.equal(conflictPayload.payload.ok, false);
            if (conflictPayload.payload.ok) throw new Error('Expected request_conflict');
            assert.equal(conflictPayload.payload.error.code, 'request_conflict');

            // 5c. Old revision with a new requestId -> 409 revision_conflict.
            const staleRevision = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/drafts`,
                { headers: ideHeaders, body: { ...proposedDraft, requestId: 'bass-stale', baseRevision: 2 } },
            );
            assert.equal(staleRevision.status, 409);
            assert.equal(staleRevision.payload.ok, false);
            if (staleRevision.payload.ok) throw new Error('Expected revision_conflict');
            assert.equal(staleRevision.payload.error.code, 'revision_conflict');

            // 5d. Browser cannot ack before draft delivery.
            const earlyAck = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev3, ack: { requestId: 'bass-01', status: 'staged' } },
                },
            );
            assert.equal(earlyAck.status, 409);
            assert.equal(earlyAck.payload.ok, false);
            if (earlyAck.payload.ok) throw new Error('Expected invalid_ack');
            assert.equal(earlyAck.payload.error.code, 'invalid_ack');

            // 6. Browser sync delivers the pending draft for human review.
            const poll = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                { headers: ownerHeaders, body: { snapshot: snapshotRev3 } },
            );
            assert.equal(poll.status, 200);
            assert.equal(poll.payload.ok, true);
            if (!poll.payload.ok) throw new Error('Expected sync result');
            assert.equal(poll.payload.result.paired, true);
            assert.deepEqual(poll.payload.result.pending, {
                ...proposedDraft,
                expiresAt: originalReceipt.expiresAt,
            });

            // 7. Browser stages the draft locally (WITHOUT applying!) and sends ack `staged`.
            const browserProject = { ...createStudioProject(snapshotRev3.tracks), revision: 3 };
            const stagedLocal = dispatchStudioCommand(browserProject, 'code_patch', proposedDraft);
            assert.equal(stagedLocal.ok, true);
            assert.deepEqual(stagedLocal.project.tracks, snapshotRev3.tracks);
            assert.equal(stagedLocal.project.revision, 3);

            const ackStaged = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev3, ack: { requestId: 'bass-01', status: 'staged' } },
                },
            );
            assert.equal(ackStaged.status, 200);
            assert.ok(ackStaged.payload.ok);
            assert.equal(ackStaged.payload.result.paired, true);
            assert.equal(ackStaged.payload.result.pending, null);
            assert.equal(typeof ackStaged.payload.result.expiresAt, 'number');

            // Retrying the same browser ack is idempotent.
            const ackRetry = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev3, ack: { requestId: 'bass-01', status: 'staged' } },
                },
            );
            assert.equal(ackRetry.status, 200);
            assert.ok(ackRetry.payload.ok);
            assert.equal(ackRetry.payload.result.paired, true);
            assert.equal(ackRetry.payload.result.pending, null);
            assert.equal(typeof ackRetry.payload.result.expiresAt, 'number');

            // 8. IDE checks request status -> `staged`, and confirms snapshot is STILL revision 3 (not applied!).
            const reqStatus = await fetchJson<HostedDraftReceipt>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/requests/bass-01`,
                { headers: ideHeaders },
            );
            assert.equal(reqStatus.status, 200);
            assert.deepEqual(reqStatus.payload, {
                ok: true,
                result: { requestId: 'bass-01', status: 'staged', expiresAt: originalReceipt.expiresAt },
            });

            const afterStageRead = await fetchJson<HostedPairingSnapshot>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/project`,
                { headers: ideHeaders },
            );
            assert.deepEqual(
                afterStageRead.payload,
                { ok: true, result: snapshotRev3 },
                'staged must mean received for review, never applied',
            );

            // 9. Musician manually applies draft in the browser -> revision 4, only bass changes.
            assert.ok(stagedLocal.project.draft);
            const appliedLocal = dispatchStudioCommand(stagedLocal.project, 'code_apply', {
                draftId: stagedLocal.project.draft.id,
                baseRevision: 3,
            });
            assert.equal(appliedLocal.ok, true);
            assert.equal(appliedLocal.project.revision, 4);
            const snapshotRev4: HostedPairingSnapshot = {
                revision: appliedLocal.project.revision,
                tracks: appliedLocal.project.tracks,
            };

            const syncRev4 = await fetchJson<HostedSyncResult>(
                baseUrl,
                `${PREFIX}/owner/${owner.sessionId}/sync`,
                { headers: ownerHeaders, body: { snapshot: snapshotRev4 } },
            );
            assert.equal(syncRev4.status, 200);

            // 10. IDE verifies the new revision via a fresh GET /project.
            const afterApplyRead = await fetchJson<HostedPairingSnapshot>(
                baseUrl,
                `${PREFIX}/sessions/${client.sessionId}/project`,
                { headers: ideHeaders },
            );
            assert.equal(afterApplyRead.status, 200);
            assert.deepEqual(afterApplyRead.payload, { ok: true, result: snapshotRev4 });
            assert.equal(afterApplyRead.payload.ok && afterApplyRead.payload.result.revision, 4);
            assert.equal(afterApplyRead.payload.ok && afterApplyRead.payload.result.tracks.drums, snapshotRev3.tracks.drums);
            assert.equal(afterApplyRead.payload.ok && afterApplyRead.payload.result.tracks.melody, snapshotRev3.tracks.melody);

            // 11. On-disk store never persists plaintext tokens or pair codes.
            const rawDisk = await readFile(storePath, 'utf8');
            assert.equal(rawDisk.includes(owner.ownerToken), false, 'ownerToken must never be stored in plaintext');
            assert.equal(rawDisk.includes(owner.code), false, 'pair code must never be stored in plaintext');
            assert.equal(rawDisk.includes(client.token), false, 'client token must never be stored in plaintext');
        } finally {
            await close();
        }
    });
});

test('strict isolation between two projects, owner/client role separation, and scope enforcement', async () => {
    await withTempStorePath(async (storePath) => {
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({ store });
        const { baseUrl, close } = await startNodeServer(service, {
            allowedOrigins: [LOCAL_BROWSER_ORIGIN],
        });

        try {
            const projectASnap = buildSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")', 's("bd sd")');
            const projectBSnap = buildSnapshot(7, 'note("c2 c2 eb2 g2").s("sawtooth")', 's("bd hh sd hh")');

            const startA = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { projectId: 'project-alpha', scopes: ['read', 'draft'], snapshot: projectASnap },
            });
            const startB = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { projectId: 'project-beta', scopes: ['read', 'draft'], snapshot: projectBSnap },
            });
            const startReadOnly = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { projectId: 'project-readonly', scopes: ['read'], snapshot: projectASnap },
            });
            const startDraftOnly = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { projectId: 'project-draftonly', scopes: ['draft'], snapshot: projectASnap },
            });

            assert.ok(startA.payload.ok && startB.payload.ok && startReadOnly.payload.ok && startDraftOnly.payload.ok);
            const ownerA = startA.payload.result;
            const ownerB = startB.payload.result;
            const ownerReadOnly = startReadOnly.payload.result;
            const ownerDraftOnly = startDraftOnly.payload.result;

            const redeemA = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, { body: { code: ownerA.code } });
            const redeemB = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, { body: { code: ownerB.code } });
            const redeemReadOnly = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: ownerReadOnly.code },
            });
            const redeemDraftOnly = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: ownerDraftOnly.code },
            });
            assert.ok(redeemA.payload.ok && redeemB.payload.ok && redeemReadOnly.payload.ok && redeemDraftOnly.payload.ok);

            const clientA = redeemA.payload.result;
            const clientB = redeemB.payload.result;
            const reader = redeemReadOnly.payload.result;
            const drafter = redeemDraftOnly.payload.result;

            const draftA = { requestId: 'bass-01', trackId: 'bass', baseRevision: 3, source: 'note("e2 g2").s("triangle")' };
            const draftB = { requestId: 'bass-01', trackId: 'bass', baseRevision: 7, source: 'note("c2 g2").s("sawtooth")' };

            // Project A and Project B read only their own state.
            const readA = await fetchJson<HostedPairingSnapshot>(baseUrl, `${PREFIX}/sessions/${clientA.sessionId}/project`, {
                headers: { Authorization: `Bearer ${clientA.token}` },
            });
            const readB = await fetchJson<HostedPairingSnapshot>(baseUrl, `${PREFIX}/sessions/${clientB.sessionId}/project`, {
                headers: { Authorization: `Bearer ${clientB.token}` },
            });
            assert.deepEqual(readA.payload, { ok: true, result: projectASnap });
            assert.deepEqual(readB.payload, { ok: true, result: projectBSnap });

            // Cross-project reads, drafts, status checks, syncs, and revokes are denied with 401.
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientB.sessionId}/project`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientB.sessionId}/drafts`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                        body: draftB,
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/owner/${ownerB.sessionId}/sync`, {
                        headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
                        body: { snapshot: projectBSnap },
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/owner/${ownerB.sessionId}/revoke`, {
                        headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
                        body: {},
                    })
                ).status,
                401,
            );

            // Owner token cannot call IDE routes; IDE token cannot call owner routes.
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${ownerA.sessionId}/project`, {
                        headers: { Authorization: `Bearer ${ownerA.ownerToken}` },
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/owner/${ownerA.sessionId}/sync`, {
                        headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${clientA.token}` },
                        body: { snapshot: projectASnap },
                    })
                ).status,
                401,
            );

            // Scope enforcement: 403 insufficient_scope.
            const readerDraft = await fetchJson(baseUrl, `${PREFIX}/sessions/${reader.sessionId}/drafts`, {
                headers: { Authorization: `Bearer ${reader.token}` },
                body: draftA,
            });
            assert.equal(readerDraft.status, 403);
            assert.equal(readerDraft.payload.ok === false && readerDraft.payload.error.code, 'insufficient_scope');

            const readerStatus = await fetchJson(baseUrl, `${PREFIX}/sessions/${reader.sessionId}/requests/bass-01`, {
                headers: { Authorization: `Bearer ${reader.token}` },
            });
            assert.equal(readerStatus.status, 403);
            assert.equal(readerStatus.payload.ok === false && readerStatus.payload.error.code, 'insufficient_scope');

            const drafterRead = await fetchJson(baseUrl, `${PREFIX}/sessions/${drafter.sessionId}/project`, {
                headers: { Authorization: `Bearer ${drafter.token}` },
            });
            assert.equal(drafterRead.status, 403);
            assert.equal(drafterRead.payload.ok === false && drafterRead.payload.error.code, 'insufficient_scope');

            // Submitting requestId `bass-01` in Project A does NOT affect Project B.
            const subA = await fetchJson<HostedDraftReceipt>(baseUrl, `${PREFIX}/sessions/${clientA.sessionId}/drafts`, {
                headers: { Authorization: `Bearer ${clientA.token}` },
                body: draftA,
            });
            assert.equal(subA.status, 200);

            // Project B browser sync sees no pending draft from Project A.
            const syncBEmpty = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${ownerB.sessionId}/sync`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerB.ownerToken}` },
                body: { snapshot: projectBSnap },
            });
            assert.ok(syncBEmpty.payload.ok);
            assert.equal(syncBEmpty.payload.result.paired, true);
            assert.equal(syncBEmpty.payload.result.pending, null);
            assert.equal(typeof syncBEmpty.payload.result.expiresAt, 'number');

            // Project B can independently submit its own `bass-01` with different content & revision!
            const subB = await fetchJson<HostedDraftReceipt>(baseUrl, `${PREFIX}/sessions/${clientB.sessionId}/drafts`, {
                headers: { Authorization: `Bearer ${clientB.token}` },
                body: draftB,
            });
            assert.equal(subB.status, 200);

            // Cross-session status check for `bass-01` is denied with 401.
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientB.sessionId}/requests/bass-01`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                    })
                ).status,
                401,
            );

            // Revoking Project A leaves Project B untouched and functional.
            const revokeA = await fetchJson(baseUrl, `${PREFIX}/owner/${ownerA.sessionId}/revoke`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
                body: {},
            });
            assert.equal(revokeA.status, 200);
            assert.deepEqual(revokeA.payload, { ok: true, result: { revoked: true } });

            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientA.sessionId}/project`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientA.sessionId}/drafts`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                        body: draftA,
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/sessions/${clientA.sessionId}/requests/bass-01`, {
                        headers: { Authorization: `Bearer ${clientA.token}` },
                    })
                ).status,
                401,
            );
            assert.equal(
                (
                    await fetchJson(baseUrl, `${PREFIX}/owner/${ownerA.sessionId}/sync`, {
                        headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerA.ownerToken}` },
                        body: { snapshot: projectASnap },
                    })
                ).status,
                401,
            );

            // Project B still delivers and acknowledges its draft cleanly.
            const syncBDeliver = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${ownerB.sessionId}/sync`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${ownerB.ownerToken}` },
                body: { snapshot: projectBSnap },
            });
            assert.equal(syncBDeliver.payload.ok, true);
            if (!syncBDeliver.payload.ok) throw new Error('Expected Project B delivery');
            assert.ok(syncBDeliver.payload.result.pending && !('kind' in syncBDeliver.payload.result.pending));
            assert.equal(syncBDeliver.payload.result.pending.source, draftB.source);
            assert.equal(syncBDeliver.payload.result.pending.baseRevision, 7);
        } finally {
            await close();
        }
    });
});

test('service restart over the same durable file store preserves revision, deduplication, in-flight delivery, and revocation (including cross-process check)', async () => {
    await withTempStorePath(async (storePath, dir) => {
        const snapshotRev3 = buildSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
        const snapshotRev4 = buildSnapshot(4, 'expr:note("e2 g2").s("triangle")');
        const draft1 = {
            requestId: 'bass-01',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };
        const draft2 = {
            requestId: 'bass-02',
            trackId: 'bass' as const,
            baseRevision: 4,
            source: 'note("e2 g2 b2 d3").s("triangle")',
        };

        let owner!: HostedStartPairingResult;
        let client!: HostedRedeemResult;
        let draft1Receipt!: HostedDraftReceipt;
        let revokedOwner!: HostedStartPairingResult;
        let revokedClient!: HostedRedeemResult;

        // --- Instance 1: pair, submit draft1 (pending), create and revoke a second session ---
        {
            const service1 = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: storePath }) });
            const srv1 = await startNodeServer(service1, { allowedOrigins: [LOCAL_BROWSER_ORIGIN] });
            try {
                const startRes = await fetchJson<HostedStartPairingResult>(srv1.baseUrl, `${PREFIX}/pair/start`, {
                    headers: { Origin: LOCAL_BROWSER_ORIGIN },
                    body: { projectId: 'restart-project', scopes: ['read', 'draft'], snapshot: snapshotRev3 },
                });
                assert.ok(startRes.payload.ok);
                owner = startRes.payload.result;

                const redeemRes = await fetchJson<HostedRedeemResult>(srv1.baseUrl, `${PREFIX}/pair/redeem`, {
                    body: { code: owner.code },
                });
                assert.ok(redeemRes.payload.ok);
                client = redeemRes.payload.result;

                const submitRes = await fetchJson<HostedDraftReceipt>(
                    srv1.baseUrl,
                    `${PREFIX}/sessions/${client.sessionId}/drafts`,
                    { headers: { Authorization: `Bearer ${client.token}` }, body: draft1 },
                );
                assert.ok(submitRes.payload.ok);
                assert.equal(submitRes.payload.result.status, 'pending');
                draft1Receipt = submitRes.payload.result;

                // Start, redeem, and revoke another session before restart.
                const startRev = await fetchJson<HostedStartPairingResult>(srv1.baseUrl, `${PREFIX}/pair/start`, {
                    headers: { Origin: LOCAL_BROWSER_ORIGIN },
                    body: { projectId: 'revoked-before-restart', scopes: ['read'], snapshot: snapshotRev3 },
                });
                assert.ok(startRev.payload.ok);
                revokedOwner = startRev.payload.result;
                const redeemRev = await fetchJson<HostedRedeemResult>(srv1.baseUrl, `${PREFIX}/pair/redeem`, {
                    body: { code: revokedOwner.code },
                });
                assert.ok(redeemRev.payload.ok);
                revokedClient = redeemRev.payload.result;
                const doRevoke = await fetchJson(srv1.baseUrl, `${PREFIX}/owner/${revokedOwner.sessionId}/revoke`, {
                    headers: { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${revokedOwner.ownerToken}` },
                    body: {},
                });
                assert.equal(doRevoke.status, 200);
            } finally {
                await srv1.close();
            }
        }

        // --- Instance 2 (fresh store, service, and HTTP server on the same file): deduplicate pending draft & deliver ---
        {
            const service2 = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: storePath }) });
            const srv2 = await startNodeServer(service2, { allowedOrigins: [LOCAL_BROWSER_ORIGIN] });
            try {
                const ideHeaders = { Authorization: `Bearer ${client.token}` };
                const ownerHeaders = { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

                // Revocation survived restart.
                assert.equal(
                    (
                        await fetchJson(srv2.baseUrl, `${PREFIX}/sessions/${revokedClient.sessionId}/project`, {
                            headers: { Authorization: `Bearer ${revokedClient.token}` },
                        })
                    ).status,
                    401,
                );

                // Single-use pairing code cannot be re-redeemed after restart.
                assert.equal(
                    (await fetchJson(srv2.baseUrl, `${PREFIX}/pair/redeem`, { body: { code: owner.code } })).status,
                    401,
                );

                // Identical retry of pending draft1 after restart returns exact same receipt (no duplicate!).
                const retryAfterRestart = await fetchJson<HostedDraftReceipt>(
                    srv2.baseUrl,
                    `${PREFIX}/sessions/${client.sessionId}/drafts`,
                    { headers: ideHeaders, body: draft1 },
                );
                assert.equal(retryAfterRestart.status, 200);
                assert.deepEqual(retryAfterRestart.payload, { ok: true, result: draft1Receipt });

                // Conflicting payload for bass-01 after restart returns 409 request_conflict.
                const conflictAfterRestart = await fetchJson(
                    srv2.baseUrl,
                    `${PREFIX}/sessions/${client.sessionId}/drafts`,
                    { headers: ideHeaders, body: { ...draft1, source: 'note("e2 b2").s("triangle")' } },
                );
                assert.equal(conflictAfterRestart.status, 409);
                assert.equal(conflictAfterRestart.payload.ok === false && conflictAfterRestart.payload.error.code, 'request_conflict');

                // Browser sync delivers bass-01.
                const deliver = await fetchJson<HostedSyncResult>(srv2.baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev3 },
                });
                assert.equal(deliver.payload.ok, true);
                if (!deliver.payload.ok) throw new Error('Expected delivery after restart');
                assert.equal(deliver.payload.result.pending?.requestId, 'bass-01');
            } finally {
                await srv2.close();
            }
        }

        // --- Instance 3 (restart BETWEEN delivery and browser ack!): ack staged, apply rev 4, enqueue draft2 ---
        {
            const service3 = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: storePath }) });
            const srv3 = await startNodeServer(service3, { allowedOrigins: [LOCAL_BROWSER_ORIGIN] });
            try {
                const ideHeaders = { Authorization: `Bearer ${client.token}` };
                const ownerHeaders = { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

                // `delivered: true` survived restart, so browser ack succeeds.
                const ack = await fetchJson<HostedSyncResult>(srv3.baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev3, ack: { requestId: 'bass-01', status: 'staged' } },
                });
                assert.equal(ack.status, 200);
                assert.ok(ack.payload.ok);
                assert.equal(ack.payload.result.paired, true);
                assert.equal(ack.payload.result.pending, null);
                assert.equal(typeof ack.payload.result.expiresAt, 'number');

                // Browser manually applies and syncs revision 4.
                const syncRev4 = await fetchJson<HostedSyncResult>(srv3.baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: snapshotRev4 },
                });
                assert.equal(syncRev4.status, 200);

                // Submit draft2 at revision 4 (will stay pending across OS process restart).
                const sub2 = await fetchJson<HostedDraftReceipt>(
                    srv3.baseUrl,
                    `${PREFIX}/sessions/${client.sessionId}/drafts`,
                    { headers: ideHeaders, body: draft2 },
                );
                assert.equal(sub2.status, 200);
                assert.equal(sub2.payload.ok && sub2.payload.result.status, 'pending');
            } finally {
                await srv3.close();
            }
        }

        // --- Instance 4: verify durability over HTTP from a completely separate Node OS process! ---
        const hostedIndexUrl = join(process.cwd(), 'src', 'lib', 'studio', 'hosted', 'index.ts').replace(/\\/g, '/');
        const childScriptPath = join(dir, 'verify-restart-child.ts');
        const childScript = `
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
    createHostedPairingHttpServer,
    FileHostedPairingStore,
    HostedPairingService,
    STUDIO_HOSTED_API_PREFIX,
} from '${hostedIndexUrl}';

const store = new FileHostedPairingStore({ filePath: process.env.TEST_STORE_PATH! });
const service = new HostedPairingService({ store });
const server = createHostedPairingHttpServer(service, { allowedOrigins: ['http://localhost:3000'] });

async function main() {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = \`http://127.0.0.1:\${addr.port}\`;
    const sessionId = process.env.TEST_SESSION_ID!;
    const token = process.env.TEST_CLIENT_TOKEN!;
    const headers = { Authorization: \`Bearer \${token}\`, 'Content-Type': 'application/json' };

    try {
        const projectRes = await fetch(\`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${sessionId}/project\`, {
            headers: { Authorization: \`Bearer \${token}\` },
        });
        assert.equal(projectRes.status, 200);
        const projectBody = await projectRes.json();
        assert.equal(projectBody.ok, true);
        assert.equal(projectBody.result.revision, 4);
        assert.equal(projectBody.result.tracks.bass, 'expr:note("e2 g2").s("triangle")');

        // Retry bass-01 (old baseRevision 3) deduplicates to staged instead of duplicating or failing.
        const dedup1Res = await fetch(\`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${sessionId}/drafts\`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                requestId: 'bass-01',
                trackId: 'bass',
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            }),
        });
        assert.equal(dedup1Res.status, 200);
        assert.equal((await dedup1Res.json()).result.status, 'staged');

        // Retry bass-02 deduplicates to pending.
        const dedup2Res = await fetch(\`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${sessionId}/drafts\`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                requestId: 'bass-02',
                trackId: 'bass',
                baseRevision: 4,
                source: 'note("e2 g2 b2 d3").s("triangle")',
            }),
        });
        assert.equal(dedup2Res.status, 200);
        assert.equal((await dedup2Res.json()).result.status, 'pending');

        // Stale revision 3 with a brand-new ID still yields 409 revision_conflict.
        const staleRes = await fetch(\`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${sessionId}/drafts\`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                requestId: 'bass-03-stale',
                trackId: 'bass',
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            }),
        });
        assert.equal(staleRes.status, 409);
        assert.equal((await staleRes.json()).error.code, 'revision_conflict');

        // Conflict on bass-01 still yields 409 request_conflict.
        const conflictRes = await fetch(\`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${sessionId}/drafts\`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                requestId: 'bass-01',
                trackId: 'bass',
                baseRevision: 3,
                source: 'note("e2 f2").s("triangle")',
            }),
        });
        assert.equal(conflictRes.status, 409);
        assert.equal((await conflictRes.json()).error.code, 'request_conflict');

        // Revoked session from instance 1 stays 401 across OS process restart.
        const revokedRes = await fetch(
            \`\${baseUrl}\${STUDIO_HOSTED_API_PREFIX}/sessions/\${process.env.TEST_REVOKED_SESSION_ID}/project\`,
            { headers: { Authorization: \`Bearer \${process.env.TEST_REVOKED_CLIENT_TOKEN}\` } },
        );
        assert.equal(revokedRes.status, 401);

        console.log('CROSS_PROCESS_OK');
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
`;
        await writeFile(childScriptPath, childScript, 'utf8');

        const tsxCliPath = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
        const { stdout } = await execFileAsync(
            process.execPath,
            [tsxCliPath, childScriptPath],
            {
                cwd: process.cwd(),
                env: {
                    ...process.env,
                    TEST_STORE_PATH: storePath,
                    TEST_SESSION_ID: client.sessionId,
                    TEST_CLIENT_TOKEN: client.token,
                    TEST_REVOKED_SESSION_ID: revokedClient.sessionId,
                    TEST_REVOKED_CLIENT_TOKEN: revokedClient.token,
                },
            },
        );
        assert.match(stdout, /CROSS_PROCESS_OK/);
    });
});

test('expiry, browser lease timeout, stale revision auto-rejection, browser rejection reason, and monotonic sync checks', async () => {
    await withTempStorePath(async (storePath) => {
        let now = 10_000;
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({
            store,
            now: () => now,
            sessionTtlMs: 1_000,
            pairTtlMs: 100,
            commandTtlMs: 50,
            browserLeaseMs: 200,
        });

        const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');
        const snap4 = buildSnapshot(4, 'note("g2").s("triangle")');
        const draft = { requestId: 'bass-01', trackId: 'bass' as const, baseRevision: 3, source: 'note("e2 g2").s("triangle")' };

        // 1. Expired pairing code cannot be redeemed.
        const stalePair = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read', 'draft'], snapshot: snap3 });
        now += 100;
        await assert.rejects(() => service.redeemPairing({ code: stalePair.code }), expectHostedCode('invalid_pair_code', 401));

        // 2. Revoking before redeem invalidates the code immediately.
        const revokedBeforeRedeem = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read'], snapshot: snap3 });
        await service.revokeSession(revokedBeforeRedeem.sessionId, BROWSER_ORIGIN, revokedBeforeRedeem.ownerToken);
        await assert.rejects(
            () => service.redeemPairing({ code: revokedBeforeRedeem.code }),
            expectHostedCode('invalid_pair_code', 401),
        );

        // 3. Pending draft expiry cannot be revived by retry or late browser ack.
        const owner = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read', 'draft'], snapshot: snap3 });
        const client = await service.redeemPairing({ code: owner.code });
        const receipt1 = await service.submitDraft(owner.sessionId, client.token, draft);
        assert.equal(receipt1.status, 'pending');
        const delivered = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap3 });
        assert.equal(delivered.pending?.requestId, 'bass-01');

        now += 50; // reaches receipt1.expiresAt
        assert.equal((await service.getRequestStatus(owner.sessionId, client.token, 'bass-01')).status, 'expired');
        // Late ack does not throw and does not flip expired -> staged.
        const lateAck = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, {
            snapshot: snap3,
            ack: { requestId: 'bass-01', status: 'staged' },
        });
        assert.equal(lateAck.paired, true);
        assert.equal(lateAck.pending, null);
        assert.equal(typeof lateAck.expiresAt, 'number');
        assert.equal((await service.getRequestStatus(owner.sessionId, client.token, 'bass-01')).status, 'expired');
        // Identical retry returns expired, never extends.
        assert.equal((await service.submitDraft(owner.sessionId, client.token, draft)).status, 'expired');

        // 4. Browser explicit rejection propagates status + reason.
        const draftReject = { ...draft, requestId: 'bass-reject' };
        await service.submitDraft(owner.sessionId, client.token, draftReject);
        assert.equal(
            (await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap3 })).pending?.requestId,
            'bass-reject',
        );
        await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, {
            snapshot: snap3,
            ack: { requestId: 'bass-reject', status: 'rejected', reason: 'Another draft is already open.' },
        });
        const rejectedReceipt = await service.getRequestStatus(owner.sessionId, client.token, 'bass-reject');
        assert.equal(rejectedReceipt.status, 'rejected');
        assert.equal(rejectedReceipt.reason, 'Another draft is already open.');

        // Cannot flip rejected -> staged.
        await assert.rejects(
            () =>
                service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, {
                    snapshot: snap3,
                    ack: { requestId: 'bass-reject', status: 'staged' },
                }),
            expectHostedCode('invalid_ack', 409),
        );

        // 5. Pending draft auto-rejected if browser advances revision before delivery.
        await service.submitDraft(owner.sessionId, client.token, { ...draft, requestId: 'bass-stale' });
        const syncAdvanced = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap4 });
        assert.equal(syncAdvanced.paired, true);
        assert.equal(syncAdvanced.pending, null);
        assert.equal(typeof syncAdvanced.expiresAt, 'number');
        assert.equal((await service.getRequestStatus(owner.sessionId, client.token, 'bass-stale')).status, 'rejected');

        // 6. Browser cannot roll back revision or mutate tracks at the same revision.
        await assert.rejects(
            () => service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap3 }),
            expectHostedCode('revision_conflict', 409),
        );
        await assert.rejects(
            () =>
                service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, {
                    snapshot: buildSnapshot(4, 'note("a2").s("triangle")'),
                }),
            expectHostedCode('revision_conflict', 409),
        );

        // 7. Browser lease timeout terminates pairing even if IDE keeps reading.
        now += 150;
        assert.equal((await service.getProject(owner.sessionId, client.token)).revision, 4);
        now += 50; // 200ms since last browser sync -> lease expired!
        await assert.rejects(() => service.getProject(owner.sessionId, client.token), expectHostedCode('unauthorized', 401));

        // 8. Absolute session TTL terminates pairing even with continuous browser heartbeats.
        const ttlOwner = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read'], snapshot: snap3 });
        const ttlClient = await service.redeemPairing({ code: ttlOwner.code });
        for (let step = 0; step < 5; step += 1) {
            now += 180;
            await service.syncBrowser(ttlOwner.sessionId, BROWSER_ORIGIN, ttlOwner.ownerToken, { snapshot: snap3 });
        }
        now = ttlOwner.expiresAt;
        await assert.rejects(() => service.getProject(ttlOwner.sessionId, ttlClient.token), expectHostedCode('unauthorized', 401));
    });
});

test('concurrent redeem allows at most one winner and concurrent identical draft retries produce no duplicates', async () => {
    await withTempStorePath(async (storePath) => {
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({ store });
        const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');
        const owner = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read', 'draft'], snapshot: snap3 });

        const redeemAttempts = await Promise.allSettled(
            Array.from({ length: 6 }, () => service.redeemPairing({ code: owner.code })),
        );
        const successes = redeemAttempts.filter((r): r is PromiseFulfilledResult<HostedRedeemResult> => r.status === 'fulfilled');
        const failures = redeemAttempts.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        assert.equal(successes.length, 1, 'Exactly one concurrent redeem must succeed');
        assert.equal(failures.length, 5);
        for (const failure of failures) {
            assert.ok(expectHostedCode('invalid_pair_code', 401)(failure.reason));
        }

        const client = successes[0].value;
        const draft = { requestId: 'bass-race', trackId: 'bass' as const, baseRevision: 3, source: 'note("e2 g2").s("triangle")' };
        const draftAttempts = await Promise.all(
            Array.from({ length: 5 }, () => service.submitDraft(owner.sessionId, client.token, draft)),
        );
        for (const receipt of draftAttempts) {
            assert.deepEqual(receipt, draftAttempts[0]);
        }

        const stored = await store.getSession(owner.sessionId);
        assert.ok(stored);
        assert.deepEqual(Object.keys(stored.requests), ['bass-race']);
    });
});

test('HTTP security: HTTPS enforcement, CORS isolation, origin binding, query-string credential rejection, validation, rate limiting, and redacted audit events', async () => {
    await withTempStorePath(async (storePath) => {
        let now = 50_000;
        const events: HostedPairingAuditEvent[] = [];
        const store = new FileHostedPairingStore({ filePath: storePath });
        const rateLimiter = new FixedWindowRateLimiter({
            windowMs: 60_000,
            limits: { pair_redeem: 2 },
        });
        const service = new HostedPairingService({
            store,
            now: () => now,
            rateLimiter,
            onEvent: (event) => events.push(event),
        });
        const handler = createHostedPairingHttpHandler(service, {
            allowedOrigins: [BROWSER_ORIGIN, PREVIEW_ORIGIN],
            getClientKey: () => 'client-test',
        });

        const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');
        const call = (url: string, init?: RequestInit) => handler.handleRequest(new Request(url, init));

        // 1. Plain HTTP rejected when handler is configured with https:// origins.
        const insecure = await call(`http://studio.strudelai.example${PREFIX}/pair/start`, {
            method: 'POST',
            headers: { Origin: BROWSER_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({ scopes: ['read'], snapshot: snap3 }),
        });
        assert.equal(insecure.status, 403);
        assert.equal((await insecure.json()).error.code, 'insecure_transport');

        // 2. Owner CORS preflight works ONLY for allowed origins and POST.
        const okPreflight = await call(`https://studio.strudelai.example${PREFIX}/pair/start`, {
            method: 'OPTIONS',
            headers: {
                Origin: BROWSER_ORIGIN,
                'Access-Control-Request-Method': 'POST',
                'Access-Control-Request-Headers': 'Authorization, Content-Type',
            },
        });
        assert.equal(okPreflight.status, 204);
        assert.equal(okPreflight.headers.get('access-control-allow-origin'), BROWSER_ORIGIN);
        assert.equal(okPreflight.headers.get('access-control-allow-methods'), 'POST');
        assert.equal(okPreflight.headers.get('access-control-allow-credentials'), null);

        const badPreflightOrigin = await call(`https://studio.strudelai.example${PREFIX}/pair/start`, {
            method: 'OPTIONS',
            headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
        });
        assert.equal(badPreflightOrigin.status, 403);
        assert.equal(badPreflightOrigin.headers.get('access-control-allow-origin'), null);

        const badPreflightMethod = await call(`https://studio.strudelai.example${PREFIX}/pair/start`, {
            method: 'OPTIONS',
            headers: { Origin: BROWSER_ORIGIN, 'Access-Control-Request-Method': 'GET' },
        });
        assert.equal(badPreflightMethod.status, 405);

        // 3. Start session from BROWSER_ORIGIN, verify PREVIEW_ORIGIN cannot sync or revoke it.
        const startRes = await call(`https://studio.strudelai.example${PREFIX}/pair/start`, {
            method: 'POST',
            headers: { Origin: BROWSER_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({ scopes: ['read', 'draft'], snapshot: snap3 }),
        });
        assert.equal(startRes.status, 200);
        const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

        const crossOriginSync = await call(`https://studio.strudelai.example${PREFIX}/owner/${owner.sessionId}/sync`, {
            method: 'POST',
            headers: {
                Origin: PREVIEW_ORIGIN,
                Authorization: `Bearer ${owner.ownerToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ snapshot: snap3 }),
        });
        assert.equal(crossOriginSync.status, 403);
        assert.equal(crossOriginSync.headers.get('access-control-allow-origin'), null);
        assert.equal((await crossOriginSync.json()).error.code, 'invalid_origin');

        // 4. Browser Origin header is rejected on ALL IDE routes (no CORS on agent routes).
        const browserRedeem = await call(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
            method: 'POST',
            headers: { Origin: BROWSER_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: owner.code }),
        });
        assert.equal(browserRedeem.status, 403);
        assert.equal(browserRedeem.headers.get('access-control-allow-origin'), null);

        // Redeem legitimately (attempt 1 of 2 allowed in window).
        const redeemRes = await call(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: owner.code }),
        });
        assert.equal(redeemRes.status, 200);
        const client = ((await redeemRes.json()) as { ok: true; result: HostedRedeemResult }).result;

        const browserProject = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/project`, {
            method: 'GET',
            headers: { Origin: BROWSER_ORIGIN, Authorization: `Bearer ${client.token}` },
        });
        assert.equal(browserProject.status, 403);
        assert.equal(browserProject.headers.get('access-control-allow-origin'), null);

        // 5. Query-string credentials are strictly rejected.
        const queryToken = await call(
            `https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/project?token=never-in-url`,
            { method: 'GET', headers: { Authorization: `Bearer ${client.token}` } },
        );
        assert.equal(queryToken.status, 400);
        assert.equal((await queryToken.json()).error.code, 'invalid_input');

        // 6. Content-Type, invalid JSON, disallowed fields, invalid Strudel draft, wrong HTTP method, and 404.
        const wrongContentType = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/drafts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'text/plain' },
            body: '{}',
        });
        assert.equal(wrongContentType.status, 415);
        assert.equal((await wrongContentType.json()).error.code, 'invalid_content_type');

        const badJson = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/drafts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
            body: '{broken',
        });
        assert.equal(badJson.status, 400);
        assert.equal((await badJson.json()).error.code, 'invalid_json');

        const unsafeDraft = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/drafts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                requestId: 'evil-01',
                trackId: 'bass',
                baseRevision: 3,
                source: 'fetch("https://evil.example")',
            }),
        });
        assert.equal(unsafeDraft.status, 422);
        assert.equal((await unsafeDraft.json()).error.code, 'invalid_draft');

        const extraField = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/drafts`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                requestId: 'extra-01',
                trackId: 'bass',
                baseRevision: 3,
                source: 'note("e2").s("triangle")',
                isPlaying: true,
            }),
        });
        assert.equal(extraField.status, 400);
        assert.equal((await extraField.json()).error.code, 'invalid_input');

        const wrongMethod = await call(`https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/project`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${client.token}` },
        });
        assert.equal(wrongMethod.status, 405);
        assert.equal(wrongMethod.headers.get('allow'), 'GET');

        const missingRequest = await call(
            `https://studio.strudelai.example${PREFIX}/sessions/${client.sessionId}/requests/does-not-exist`,
            { method: 'GET', headers: { Authorization: `Bearer ${client.token}` } },
        );
        assert.equal(missingRequest.status, 404);
        assert.equal((await missingRequest.json()).error.code, 'request_not_found');

        // 7. Rate limiter caps redeem attempts (2nd attempt -> 401 invalid_pair_code, 3rd -> 429 rate_limited).
        const badCode = 'AAAAAAAAAAAAAAAAAAAAAAAA';
        const attempt2 = await call(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: badCode }),
        });
        assert.equal(attempt2.status, 401);

        const attempt3 = await call(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: badCode }),
        });
        assert.equal(attempt3.status, 429);
        assert.equal((await attempt3.json()).error.code, 'rate_limited');

        // After rate-limit window elapses, redeem is allowed again.
        now += 60_001;
        const attemptAfterWindow = await call(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: badCode }),
        });
        assert.equal(attemptAfterWindow.status, 401);

        // 8. Audit events must never contain bearer tokens, owner tokens, or pairing codes.
        const serializedAudit = JSON.stringify(events);
        assert.equal(serializedAudit.includes(owner.ownerToken), false);
        assert.equal(serializedAudit.includes(owner.code), false);
        assert.equal(serializedAudit.includes(client.token), false);
        assert.ok(events.some((entry) => entry.event === 'pair_started'));
        assert.ok(events.some((entry) => entry.event === 'pair_redeemed'));
        assert.ok(events.some((entry) => entry.event === 'rate_limited'));
    });
});

test('constructor rejects wildcard or non-loopback plain HTTP allowedOrigins and body limits reject oversized payloads', async () => {
    await withTempStorePath(async (storePath) => {
        const service = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: storePath }) });
        assert.throws(() => createHostedPairingHttpHandler(service, { allowedOrigins: [] }));
        assert.throws(() => createHostedPairingHttpHandler(service, { allowedOrigins: ['*'] }));
        assert.throws(() => createHostedPairingHttpHandler(service, { allowedOrigins: ['http://strudelai.netlify.app'] }));
        assert.throws(() => createHostedPairingHttpHandler(service, { allowedOrigins: ['https://strudelai.netlify.app/path'] }));

        const handler = createHostedPairingHttpHandler(service, {
            allowedOrigins: [BROWSER_ORIGIN],
            agentBodyLimitBytes: 128,
        });
        const oversized = await handler.handleRequest(
            new Request(`https://studio.strudelai.example${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'A'.repeat(256) }),
            }),
        );
        assert.equal(oversized.status, 413);
        assert.equal((await oversized.json()).error.code, 'body_limit');
    });
});


test('delivered draft can be acknowledged alongside a local apply advancing revision 3 -> 4', async () => {
    await withTempStorePath(async (storePath) => {
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({ store });
        const snap3 = buildSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
        const owner = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read', 'draft'], snapshot: snap3 });
        const client = await service.redeemPairing({ code: owner.code });
        const draft = {
            requestId: 'bass-apply-ack',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };
        await service.submitDraft(owner.sessionId, client.token, draft);
        const delivered = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap3 });
        assert.equal(delivered.pending?.requestId, draft.requestId);

        const localProject = { ...createStudioProject(snap3.tracks), revision: 3 };
        const staged = dispatchStudioCommand(localProject, 'code_patch', draft);
        assert.ok(staged.ok && staged.project.draft);
        const applied = dispatchStudioCommand(staged.project, 'code_apply', {
            draftId: staged.project.draft.id,
            baseRevision: 3,
        });
        assert.ok(applied.ok);
        const snap4: HostedPairingSnapshot = { revision: applied.project.revision, tracks: applied.project.tracks };

        // Browser sends both the post-apply revision 4 snapshot and the `staged` ack in one sync.
        const ack = { requestId: draft.requestId, status: 'staged' as const };
        const syncAck1 = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap4, ack });
        assert.equal(syncAck1.paired, true);
        assert.equal(syncAck1.pending, null);
        assert.equal(typeof syncAck1.expiresAt, 'number');
        const syncAck2 = await service.syncBrowser(owner.sessionId, BROWSER_ORIGIN, owner.ownerToken, { snapshot: snap4, ack });
        assert.equal(syncAck2.paired, true);
        assert.equal(syncAck2.pending, null);
        assert.equal(typeof syncAck2.expiresAt, 'number');
        assert.equal((await service.getRequestStatus(owner.sessionId, client.token, draft.requestId)).status, 'staged');
        assert.deepEqual(await service.getProject(owner.sessionId, client.token), snap4);
    });
});

test('capacity limits, per-session request cap, pruneExpired, stale lock recovery, and corrupt store rejection', async () => {
    await withTempStorePath(async (storePath) => {
        let now = 20_000;
        const store = new FileHostedPairingStore({ filePath: storePath, staleLockMs: 500 });
        const service = new HostedPairingService({
            store,
            now: () => now,
            sessionTtlMs: 10_000,
            pairTtlMs: 1_000,
            browserLeaseMs: 1_000,
            maxActiveSessions: 2,
            maxRequestsPerSession: 2,
        });
        const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');

        // Fill capacity to 2 sessions; 3rd fails with 429 capacity.
        const s1 = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read', 'draft'], snapshot: snap3 });
        const c1 = await service.redeemPairing({ code: s1.code });
        await service.startPairing(BROWSER_ORIGIN, { scopes: ['read'], snapshot: snap3 });
        await assert.rejects(
            () => service.startPairing(BROWSER_ORIGIN, { scopes: ['read'], snapshot: snap3 }),
            expectHostedCode('capacity', 429),
        );

        // Enforce per-session request cap (2 requests max).
        for (const reqId of ['req-1', 'req-2']) {
            await service.submitDraft(s1.sessionId, c1.token, {
                requestId: reqId,
                trackId: 'bass',
                baseRevision: 3,
                source: 'note("e2 g2").s("triangle")',
            });
            await service.syncBrowser(s1.sessionId, BROWSER_ORIGIN, s1.ownerToken, { snapshot: snap3 });
            await service.syncBrowser(s1.sessionId, BROWSER_ORIGIN, s1.ownerToken, {
                snapshot: snap3,
                ack: { requestId: reqId, status: 'staged' },
            });
        }
        await assert.rejects(
            () =>
                service.submitDraft(s1.sessionId, c1.token, {
                    requestId: 'req-3',
                    trackId: 'bass',
                    baseRevision: 3,
                    source: 'note("e2 g2").s("triangle")',
                }),
            expectHostedCode('session_limit', 429),
        );

        // Once leases expire, pruneExpired removes expired sessions and capacity recovers.
        now += 1_000;
        assert.equal(await service.pruneExpired(), 2);
        const s3 = await service.startPairing(BROWSER_ORIGIN, { scopes: ['read'], snapshot: snap3 });
        assert.ok(s3.sessionId);

        // Stale lockfile left by a crashed process is automatically recovered.
        const lockPath = `${storePath}.lock`;
        await writeFile(lockPath, JSON.stringify({ pid: 999_999, at: 1 }), 'utf8');
        const oldDate = new Date(Date.now() - 5_000);
        await utimes(lockPath, oldDate, oldDate);
        const recovered = await store.getSession(s3.sessionId);
        assert.equal(recovered?.sessionId, s3.sessionId);

        // Corrupted store JSON fails loudly with 500 store_corrupt instead of silently wiping state.
        await writeFile(storePath, '{not-valid-json', 'utf8');
        await assert.rejects(() => store.getSession(s3.sessionId), expectHostedCode('store_corrupt', 500));
    });
});

test('trustProxyProto setting and Node HTTP edge cases (OPTIONS 204, traversal, empty JSON, lowercase headers, streaming body limit)', async () => {
    await withTempStorePath(async (storePath) => {
        const store = new FileHostedPairingStore({ filePath: storePath });
        const service = new HostedPairingService({ store });
        const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');

        // 1. trustProxyProto: false (default) ignores spoofed X-Forwarded-Proto: https.
        const untrustedHandler = createHostedPairingHttpHandler(service, {
            allowedOrigins: [BROWSER_ORIGIN],
        });
        const spoofed = await untrustedHandler.handleRequest(
            new Request(`http://internal.local${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: BROWSER_ORIGIN,
                    'Content-Type': 'application/json',
                    'X-Forwarded-Proto': 'https',
                },
                body: JSON.stringify({ scopes: ['read'], snapshot: snap3 }),
            }),
        );
        assert.equal(spoofed.status, 403);
        assert.equal((await spoofed.json()).error.code, 'insecure_transport');

        // 2. trustProxyProto: true accepts X-Forwarded-Proto: https and rejects http.
        const trustedHandler = createHostedPairingHttpHandler(service, {
            allowedOrigins: [BROWSER_ORIGIN],
            trustProxyProto: true,
        });
        const proxiedHttps = await trustedHandler.handleRequest(
            new Request(`http://internal.local${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: BROWSER_ORIGIN,
                    'Content-Type': 'application/json',
                    'X-Forwarded-Proto': 'https, http',
                },
                body: JSON.stringify({ scopes: ['read'], snapshot: snap3 }),
            }),
        );
        assert.equal(proxiedHttps.status, 200);

        const proxiedHttp = await trustedHandler.handleRequest(
            new Request(`http://internal.local${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: BROWSER_ORIGIN,
                    'Content-Type': 'application/json',
                    'X-Forwarded-Proto': 'http',
                },
                body: JSON.stringify({ scopes: ['read'], snapshot: snap3 }),
            }),
        );
        assert.equal(proxiedHttp.status, 403);

        // 3. Real TCP Node HTTP server checks.
        const srv = await startNodeServer(service, {
            allowedOrigins: [LOCAL_BROWSER_ORIGIN],
            ownerBodyLimitBytes: 16_384,
            agentBodyLimitBytes: 512,
        });
        try {
            // OPTIONS preflight returns 204 with empty body and exact CORS/PNA grant for allowed browser origin.
            const preflight = await fetch(`${srv.baseUrl}${PREFIX}/pair/start`, {
                method: 'OPTIONS',
                headers: {
                    Origin: LOCAL_BROWSER_ORIGIN,
                    'Access-Control-Request-Method': 'POST',
                    'Access-Control-Request-Headers': 'authorization, content-type',
                    'Access-Control-Request-Private-Network': 'true',
                },
            });
            assert.equal(preflight.status, 204);
            assert.equal(await preflight.text(), '');
            assert.equal(preflight.headers.get('access-control-allow-origin'), LOCAL_BROWSER_ORIGIN);
            assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

            // Disallowed origin or IDE route never receives CORS or Private-Network grants.
            const pnaDenied = await fetch(`${srv.baseUrl}${PREFIX}/pair/redeem`, {
                method: 'OPTIONS',
                headers: {
                    Origin: LOCAL_BROWSER_ORIGIN,
                    'Access-Control-Request-Method': 'POST',
                    'Access-Control-Request-Private-Network': 'true',
                },
            });
            assert.equal(pnaDenied.status, 403);
            assert.equal(pnaDenied.headers.get('access-control-allow-origin'), null);
            assert.equal(pnaDenied.headers.get('access-control-allow-private-network'), null);

            // Raw path traversal (`..` and `%2f`) rejected with 404 before URL normalization.
            const rawGet = (rawPath: string) =>
                new Promise<{ status: number; body: string }>((resolve, reject) => {
                    const url = new URL(srv.baseUrl);
                    const req = httpRequest(
                        { hostname: url.hostname, port: url.port, path: rawPath, method: 'GET' },
                        (res) => {
                            const chunks: Buffer[] = [];
                            res.on('data', (chunk: Buffer) => chunks.push(chunk));
                            res.on('end', () =>
                                resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
                            );
                        },
                    );
                    req.on('error', reject);
                    req.end();
                });

            const dotDot = await rawGet(`${PREFIX}/sessions/../pair/redeem`);
            assert.equal(dotDot.status, 404);
            assert.equal(JSON.parse(dotDot.body).error.code, 'not_found');

            const encodedSlash = await rawGet(`${PREFIX}/sessions/00000000-0000-4000-8000-000000000000%2fproject`);
            assert.equal(encodedSlash.status, 404);

            // Empty JSON body -> 400 invalid_json; oversized payload -> 413 body_limit.
            const emptyJson = await fetch(`${srv.baseUrl}${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '',
            });
            assert.equal(emptyJson.status, 400);
            assert.equal((await emptyJson.json()).error.code, 'invalid_json');

            const hugeBody = await fetch(`${srv.baseUrl}${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ code: 'A'.repeat(2_000) }),
            });
            assert.equal(hugeBody.status, 413);
            assert.equal((await hugeBody.json()).error.code, 'body_limit');

            // Lowercase headers (`authorization`, `content-type`) and `redirect: 'error'` match client convention.
            const started = await fetchJson<HostedStartPairingResult>(srv.baseUrl, `${PREFIX}/pair/start`, {
                headers: { origin: LOCAL_BROWSER_ORIGIN },
                body: { scopes: ['read', 'draft'], snapshot: snap3 },
            });
            assert.ok(started.payload.ok);
            const redeemed = await fetchJson<HostedRedeemResult>(srv.baseUrl, `${PREFIX}/pair/redeem`, {
                body: { code: started.payload.result.code },
            });
            assert.ok(redeemed.payload.ok);
            const readRes = await fetch(`${srv.baseUrl}${PREFIX}/sessions/${redeemed.payload.result.sessionId}/project`, {
                method: 'GET',
                headers: { authorization: `Bearer ${redeemed.payload.result.token}` },
                redirect: 'error',
                cache: 'no-store',
            });
            assert.equal(readRes.status, 200);
            assert.deepEqual(await readRes.json(), { ok: true, result: snap3 });
        } finally {
            await srv.close();
        }
    });
});


interface SpawnedCliServer {
    ready: {
        ready: true;
        url: string;
        prefix: string;
        allowedOrigins: string[];
        storePath: string;
        temporaryStore: boolean;
    };
    firstStdoutLine: string;
    getStderr(): string;
    stop(): Promise<void>;
}

async function spawnHostedCliServer(extraArgs: string[] = []): Promise<SpawnedCliServer> {
    const serverEntry = join(process.cwd(), 'src', 'lib', 'studio', 'hosted', 'server.ts');
    const child = spawn(process.execPath, ['--import', 'tsx', serverEntry, '--port', '0', '--json', ...extraArgs], {
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const stopChild = async () => {
        if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
        const escalation = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 3_000).unref();
        try {
            await closed;
        } finally {
            clearTimeout(escalation);
        }
    };

    let stdoutBuf = '';
    let stderrBuf = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderrBuf += chunk;
    });

    let firstStdoutLine = '';
    let ready: SpawnedCliServer['ready'];
    try {
        ready = await new Promise<SpawnedCliServer['ready']>((resolveReady, rejectReady) => {
            const timer = setTimeout(() => {
                rejectReady(new Error(`Timed out waiting for hosted CLI server readiness. stderr=${stderrBuf}`));
            }, 10_000);

            child.once('error', (err) => {
                clearTimeout(timer);
                rejectReady(err);
            });
            child.once('exit', (code, signal) => {
                clearTimeout(timer);
                rejectReady(new Error(`Hosted CLI server exited before readiness (${signal ?? code}). stderr=${stderrBuf}`));
            });
            child.stdout.setEncoding('utf8').on('data', function readReady(chunk: string) {
                stdoutBuf += chunk;
                const newline = stdoutBuf.indexOf('\n');
                if (newline === -1) return;
                child.stdout.off('data', readReady);
                clearTimeout(timer);
                firstStdoutLine = stdoutBuf.slice(0, newline).replace(/\r$/, '');
                try {
                    const frame = JSON.parse(firstStdoutLine) as SpawnedCliServer['ready'];
                    if (frame?.ready !== true || typeof frame.url !== 'string' || typeof frame.storePath !== 'string') {
                        throw new Error('Invalid readiness frame.');
                    }
                    resolveReady(frame);
                } catch {
                    rejectReady(
                        new Error(
                            `Hosted CLI --json stdout did not start with a valid JSON readiness line. First line: ${JSON.stringify(firstStdoutLine)}`,
                        ),
                    );
                }
            });
        });
    } catch (error) {
        await stopChild();
        throw error;
    }

    const stop = async () => {
        await stopChild();
        if (ready.temporaryStore) {
            await rm(dirname(ready.storePath), { recursive: true, force: true }).catch(() => {});
        }
    };

    return {
        ready,
        firstStdoutLine,
        getStderr: () => stderrBuf,
        stop,
    };
}

test('hosted CLI server --json prints valid readiness JSON on the very first stdout line with nothing before it', async () => {
    const cli = await spawnHostedCliServer();
    try {
        assert.ok(cli.firstStdoutLine.startsWith('{'), `First stdout line must begin with JSON object: ${cli.firstStdoutLine}`);
        const parsed = JSON.parse(cli.firstStdoutLine) as Record<string, unknown>;
        assert.equal(parsed.ready, true);
        assert.equal(parsed.prefix, PREFIX);
        assert.equal(typeof parsed.url, 'string');
        assert.equal(typeof parsed.storePath, 'string');
    } finally {
        await cli.stop();
    }
});

test('real localhost CLI server with temporary storage demonstrates pairing, read, draft submission, browser staging confirmation, and revocation', async () => {
    const cli = await spawnHostedCliServer(['--audit']);
    try {
        assert.equal(cli.ready.ready, true);
        assert.equal(cli.ready.prefix, PREFIX);
        assert.equal(cli.ready.temporaryStore, true);
        assert.match(cli.ready.url, /^http:\/\/127\.0\.0\.1:\d+$/);

        const baseUrl = cli.ready.url;
        const snapshotRev3 = buildSnapshot(3, 'note("e2 e2 g2 a2").s("triangle")');
        const bassDraft = {
            requestId: 'bass-01',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };

        // 1. Pairing: browser creates single-use code, IDE redeems it once.
        const started = await fetchJson<HostedStartPairingResult>(baseUrl, `${PREFIX}/pair/start`, {
            headers: { Origin: LOCAL_BROWSER_ORIGIN },
            body: { projectId: 'localhost-demo', scopes: ['read', 'draft'], snapshot: snapshotRev3 },
        });
        assert.equal(started.status, 200);
        assert.ok(started.payload.ok);
        const owner = started.payload.result;

        const redeemed = await fetchJson<HostedRedeemResult>(baseUrl, `${PREFIX}/pair/redeem`, {
            body: { code: owner.code },
        });
        assert.equal(redeemed.status, 200);
        assert.ok(redeemed.payload.ok);
        const client = redeemed.payload.result;

        const replayCode = await fetchJson(baseUrl, `${PREFIX}/pair/redeem`, { body: { code: owner.code } });
        assert.equal(replayCode.status, 401);
        assert.equal(replayCode.payload.ok === false && replayCode.payload.error.code, 'invalid_pair_code');

        const ideHeaders = { Authorization: `Bearer ${client.token}` };
        const ownerHeaders = { Origin: LOCAL_BROWSER_ORIGIN, Authorization: `Bearer ${owner.ownerToken}` };

        // 2. Read: authorized IDE reads project revision 3 and bass track.
        const readRes = await fetchJson<HostedPairingSnapshot>(baseUrl, `${PREFIX}/sessions/${client.sessionId}/project`, {
            headers: ideHeaders,
        });
        assert.equal(readRes.status, 200);
        assert.deepEqual(readRes.payload, { ok: true, result: snapshotRev3 });

        // 3. Submit draft: returns pending, deduplicates retry, leaves bass unchanged.
        const submitRes = await fetchJson<HostedDraftReceipt>(baseUrl, `${PREFIX}/sessions/${client.sessionId}/drafts`, {
            headers: ideHeaders,
            body: bassDraft,
        });
        assert.equal(submitRes.status, 200);
        assert.ok(submitRes.payload.ok);
        assert.equal(submitRes.payload.result.status, 'pending');

        const retryRes = await fetchJson<HostedDraftReceipt>(baseUrl, `${PREFIX}/sessions/${client.sessionId}/drafts`, {
            headers: ideHeaders,
            body: bassDraft,
        });
        assert.equal(retryRes.status, 200);
        assert.deepEqual(retryRes.payload, submitRes.payload);

        // 4. Browser delivery & staging confirmation (`staged` = received for review, not applied).
        const browserSync = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: snapshotRev3 },
        });
        assert.equal(browserSync.status, 200);
        assert.ok(browserSync.payload.ok);
        const syncedPending = browserSync.payload.result.pending;
        assert.ok(syncedPending && !('kind' in syncedPending));
        assert.equal(syncedPending.requestId, 'bass-01');
        assert.equal(syncedPending.source, bassDraft.source);

        const browserAck = await fetchJson<HostedSyncResult>(baseUrl, `${PREFIX}/owner/${owner.sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: snapshotRev3, ack: { requestId: 'bass-01', status: 'staged' } },
        });
        assert.equal(browserAck.status, 200);
        assert.ok(browserAck.payload.ok);
        assert.equal(browserAck.payload.result.paired, true);
        assert.equal(browserAck.payload.result.pending, null);
        assert.equal(typeof browserAck.payload.result.expiresAt, 'number');

        const statusRes = await fetchJson<HostedDraftReceipt>(
            baseUrl,
            `${PREFIX}/sessions/${client.sessionId}/requests/bass-01`,
            { headers: ideHeaders },
        );
        assert.equal(statusRes.status, 200);
        assert.ok(statusRes.payload.ok);
        assert.equal(statusRes.payload.result.status, 'staged');

        const projectStillRev3 = await fetchJson<HostedPairingSnapshot>(
            baseUrl,
            `${PREFIX}/sessions/${client.sessionId}/project`,
            { headers: ideHeaders },
        );
        assert.deepEqual(projectStillRev3.payload, { ok: true, result: snapshotRev3 });

        // 5. Revocation: browser revokes access; IDE immediately loses read, draft, and status access.
        const revokeRes = await fetchJson(baseUrl, `${PREFIX}/owner/${owner.sessionId}/revoke`, {
            headers: ownerHeaders,
            body: {},
        });
        assert.equal(revokeRes.status, 200);
        assert.deepEqual(revokeRes.payload, { ok: true, result: { revoked: true } });

        assert.equal(
            (await fetchJson(baseUrl, `${PREFIX}/sessions/${client.sessionId}/project`, { headers: ideHeaders })).status,
            401,
        );
        assert.equal(
            (
                await fetchJson(baseUrl, `${PREFIX}/sessions/${client.sessionId}/drafts`, {
                    headers: ideHeaders,
                    body: bassDraft,
                })
            ).status,
            401,
        );
        assert.equal(
            (await fetchJson(baseUrl, `${PREFIX}/sessions/${client.sessionId}/requests/bass-01`, { headers: ideHeaders }))
                .status,
            401,
        );

        // Audit stderr stream must never leak bearer tokens, owner tokens, or pair codes.
        const auditLog = cli.getStderr();
        assert.equal(auditLog.includes(owner.ownerToken), false);
        assert.equal(auditLog.includes(owner.code), false);
        assert.equal(auditLog.includes(client.token), false);
        assert.match(auditLog, /"event":"pair_started"/);
        assert.match(auditLog, /"event":"draft_acknowledged"/);
        assert.match(auditLog, /"event":"session_revoked"/);
    } finally {
        await cli.stop();
    }
});

test('local server argument validation, automatic temporary store cleanup on close, and restart persistence via --store', async () => {
    assert.throws(() => parseHostedLocalServerArgs(['--host', '0.0.0.0']), /loopback/);
    assert.throws(() => parseHostedLocalServerArgs(['--port', '70000']), /--port/);

    // Programmatic startHostedLocalServer creates a temporary store dir and removes it on close().
    const running = await startHostedLocalServer({ port: 0 });
    const tempDir = dirname(running.storePath);
    assert.equal(running.temporaryStore, true);
    const snap3 = buildSnapshot(3, 'note("e2").s("triangle")');
    const started = await fetchJson<HostedStartPairingResult>(running.url, `${PREFIX}/pair/start`, {
        headers: { Origin: LOCAL_BROWSER_ORIGIN },
        body: { scopes: ['read'], snapshot: snap3 },
    });
    assert.equal(started.status, 200);
    await stat(running.storePath);
    await running.close();
    await assert.rejects(() => stat(tempDir));

    // Real CLI process restarted on the same --store file preserves revision and deduplication.
    await withTempStorePath(async (storePath) => {
        const draft = {
            requestId: 'bass-01',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };
        let sessionId = '';
        let clientToken = '';
        let receiptExpiresAt = 0;

        const cli1 = await spawnHostedCliServer(['--store', storePath]);
        try {
            assert.equal(cli1.ready.temporaryStore, false);
            const s = await fetchJson<HostedStartPairingResult>(cli1.ready.url, `${PREFIX}/pair/start`, {
                headers: { Origin: LOCAL_BROWSER_ORIGIN },
                body: { scopes: ['read', 'draft'], snapshot: snap3 },
            });
            assert.ok(s.payload.ok);
            const r = await fetchJson<HostedRedeemResult>(cli1.ready.url, `${PREFIX}/pair/redeem`, {
                body: { code: s.payload.result.code },
            });
            assert.ok(r.payload.ok);
            sessionId = r.payload.result.sessionId;
            clientToken = r.payload.result.token;

            const d = await fetchJson<HostedDraftReceipt>(cli1.ready.url, `${PREFIX}/sessions/${sessionId}/drafts`, {
                headers: { Authorization: `Bearer ${clientToken}` },
                body: draft,
            });
            assert.ok(d.payload.ok);
            receiptExpiresAt = d.payload.result.expiresAt;
        } finally {
            await cli1.stop();
        }

        const cli2 = await spawnHostedCliServer(['--store', storePath]);
        try {
            const headers = { Authorization: `Bearer ${clientToken}` };
            const readAfterRestart = await fetchJson<HostedPairingSnapshot>(
                cli2.ready.url,
                `${PREFIX}/sessions/${sessionId}/project`,
                { headers },
            );
            assert.deepEqual(readAfterRestart.payload, { ok: true, result: snap3 });

            const dedupAfterRestart = await fetchJson<HostedDraftReceipt>(
                cli2.ready.url,
                `${PREFIX}/sessions/${sessionId}/drafts`,
                { headers, body: draft },
            );
            assert.deepEqual(dedupAfterRestart.payload, {
                ok: true,
                result: { requestId: 'bass-01', status: 'pending', expiresAt: receiptExpiresAt },
            });

            const conflictAfterRestart = await fetchJson(cli2.ready.url, `${PREFIX}/sessions/${sessionId}/drafts`, {
                headers,
                body: { ...draft, source: 'note("e2 b2").s("triangle")' },
            });
            assert.equal(conflictAfterRestart.status, 409);
            assert.equal(
                conflictAfterRestart.payload.ok === false && conflictAfterRestart.payload.error.code,
                'request_conflict',
            );
        } finally {
            await cli2.stop();
        }
    });
});
