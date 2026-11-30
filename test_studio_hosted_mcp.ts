import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
    createHostedPairingNextRoute,
    FileHostedPairingStore,
    FixedWindowRateLimiter,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    STUDIO_HOSTED_API_PREFIX,
    type HostedPairingAuditEvent,
    type HostedPairingSnapshot,
    type HostedPairingStore,
    type HostedRateLimiter,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const PROD_ORIGIN = 'https://strudelai.netlify.app';
const TEST_RATE_SECRET = 'test-only-mcp-hmac-secret-do-not-use-in-prod-77';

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

test('official MCP SDK Client over Streamable HTTP initializes, lists 7 tools, redeems without leaking token, reads, stages draft, derives applied, and runs perform on PGlite', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    try {
        const now = 1_000_000;
        const capturedBodies: string[] = [];
        const capturedHeaders: string[] = [];

        const route = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: pg }),
            createRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg }),
            now: () => now,
        });

        const mcpFetch: typeof fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            const reqHeaders = new Headers(init?.headers);
            reqHeaders.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.70');
            const req = new Request(url, { ...init, headers: reqHeaders });
            const res = await route.handleRequest(req);
            const clone = res.clone();
            capturedBodies.push(await clone.text());
            const hdrObj: Record<string, string> = {};
            res.headers.forEach((value, key) => {
                hdrObj[key] = value;
            });
            capturedHeaders.push(JSON.stringify(hdrObj));
            return res;
        };

        const transport = new StreamableHTTPClientTransport(
            new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
            { fetch: mcpFetch },
        );
        const client = new Client({ name: 'studio-hosted-sdk-e1', version: '1.0.0' });

        await client.connect(transport);
        try {
            assert.equal(client.getServerVersion()?.name, 'strudel-studio-hosted');
            assert.ok(transport.sessionId && transport.sessionId.length === 43);

            // Verify raw MCP session ID is NEVER stored in plaintext in Postgres (only its SHA-256 hash).
            const mcpDbRows = await pg.query<{ mcp_session_hash: string; data: string }>(
                'SELECT mcp_session_hash, data FROM hosted_pairing_mcp_sessions',
            );
            assert.equal(mcpDbRows.rows.length, 1);
            assert.equal(JSON.stringify(mcpDbRows.rows).includes(transport.sessionId!), false);

            // tools/list returns the 7 expected tools.
            const { tools } = await client.listTools();
            assert.deepEqual(
                tools.map((t) => t.name),
                [
                    'hosted_pair_redeem',
                    'hosted_project_read',
                    'hosted_bass_read',
                    'hosted_draft_propose',
                    'hosted_request_status',
                    'hosted_transport',
                    'hosted_command_status',
                ],
            );

            // Unpaired tool calls fail with `isError: true` and `not_paired`.
            const prePair = await client.callTool({ name: 'hosted_bass_read', arguments: {} });
            assert.equal(prePair.isError, true);
            assert.equal(
                ((prePair.structuredContent as { error: { code: string } }).error).code,
                'not_paired',
            );

            // Browser starts a pairing session with read + draft + perform.
            const startRes = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                    method: 'POST',
                    headers: {
                        Origin: PROD_ORIGIN,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.70',
                    },
                    body: JSON.stringify({
                        projectId: 'mcp-e1a',
                        scopes: ['read', 'draft', 'perform'],
                        snapshot: SNAPSHOT_REV3,
                    }),
                }),
            );
            const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

            // Redeem via hosted MCP -> binds session, never exposes `token`.
            const redeemed = await client.callTool({
                name: 'hosted_pair_redeem',
                arguments: { code: owner.code },
            });
            assert.equal(redeemed.isError, false);
            const redeemStruct = redeemed.structuredContent as Record<string, unknown>;
            assert.equal(redeemStruct.sessionId, owner.sessionId);
            assert.deepEqual(redeemStruct.scopes, ['read', 'draft', 'perform']);
            assert.equal('token' in redeemStruct, false);

            // Read project and bass.
            const projectRes = await client.callTool({ name: 'hosted_project_read', arguments: {} });
            assert.equal(projectRes.isError, false);
            assert.deepEqual(projectRes.structuredContent, SNAPSHOT_REV3);

            const bassRes = await client.callTool({ name: 'hosted_bass_read', arguments: {} });
            assert.equal(bassRes.isError, false);
            assert.deepEqual(bassRes.structuredContent, {
                revision: 3,
                trackId: 'bass',
                source: SNAPSHOT_REV3.tracks.bass,
            });

            // Propose draft and verify applied derivation across normalized browser source (`expr:...`).
            const draft = {
                requestId: 'mcp-bass-1',
                trackId: 'bass',
                baseRevision: 3,
                source: "note('e2 g2').s('triangle')",
            };
            const proposed = await client.callTool({ name: 'hosted_draft_propose', arguments: draft });
            assert.equal(proposed.isError, false);
            assert.equal((proposed.structuredContent as { status: string }).status, 'pending');
            assert.equal('applied' in (proposed.structuredContent as Record<string, unknown>), false);

            const ownerHeaders = {
                Origin: PROD_ORIGIN,
                Authorization: `Bearer ${owner.ownerToken}`,
                'Content-Type': 'application/json',
                [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.70',
            };
            await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: ownerHeaders,
                    body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
                }),
            );
            await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: ownerHeaders,
                    body: JSON.stringify({ snapshot: SNAPSHOT_REV3, ack: { requestId: 'mcp-bass-1', status: 'staged' } }),
                }),
            );

            const stagedStatus = await client.callTool({
                name: 'hosted_request_status',
                arguments: { requestId: 'mcp-bass-1' },
            });
            assert.equal(stagedStatus.isError, false);
            assert.equal((stagedStatus.structuredContent as { status: string }).status, 'staged');
            assert.equal((stagedStatus.structuredContent as { applied: boolean }).applied, false);

            // Browser publishes normalized applied track (`expr:note(m("e2 g2")).s("triangle")`) at revision 4.
            const normalizedRev4: HostedPairingSnapshot = {
                revision: 4,
                tracks: { ...SNAPSHOT_REV3.tracks, bass: 'expr:note(m("e2 g2")).s("triangle")' },
            };
            await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: ownerHeaders,
                    body: JSON.stringify({ snapshot: normalizedRev4 }),
                }),
            );

            const appliedStatus = await client.callTool({
                name: 'hosted_request_status',
                arguments: { requestId: 'mcp-bass-1' },
            });
            assert.equal((appliedStatus.structuredContent as { applied: boolean }).applied, true);

            // Perform transport start + command status via MCP.
            const perfStart = await client.callTool({
                name: 'hosted_transport',
                arguments: { requestId: 'mcp-play-1', action: 'start' },
            });
            assert.equal(perfStart.isError, false);
            assert.equal((perfStart.structuredContent as { status: string }).status, 'pending');

            const deliverCmdRes = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: ownerHeaders,
                    body: JSON.stringify({ snapshot: normalizedRev4 }),
                }),
            );
            const deliverCmd = ((await deliverCmdRes.json()) as { ok: true; result: HostedSyncResult }).result;
            assert.equal(deliverCmd.command?.requestId, 'mcp-play-1');

            await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                    method: 'POST',
                    headers: ownerHeaders,
                    body: JSON.stringify({
                        snapshot: normalizedRev4,
                        commandAck: { requestId: 'mcp-play-1', status: 'scheduled' },
                    }),
                }),
            );

            const cmdStatus = await client.callTool({
                name: 'hosted_command_status',
                arguments: { requestId: 'mcp-play-1' },
            });
            assert.equal(cmdStatus.isError, false);
            assert.equal((cmdStatus.structuredContent as { status: string }).status, 'scheduled');

            // Confirm no `token` field or ownerToken/code ever appeared in ANY MCP HTTP response!
            const allMcpResponses = [...capturedBodies, ...capturedHeaders].join('\n');
            assert.equal(allMcpResponses.includes(owner.ownerToken), false);
            assert.equal(allMcpResponses.includes('"token"'), false);
        } finally {
            await transport.terminateSession().catch(() => {});
            await client.close();
        }
    } finally {
        await pg.close();
    }
});

test('hosted MCP lifecycle & security across File & PGlite: serverless stateless handoff, revocation & lease kill MCP session, unpaired expiry, Origin 403, flag-off 404, rate limit, and zero token leaks', async () => {
    // 1. Flag off -> 404 not_found on POST / GET / DELETE /api/studio/v1/mcp without touching any store.
    let factoryCalls = 0;
    const disabledRoute = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'production',
            NETLIFY: 'true',
            [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
        }),
        createDurableStore: () => {
            factoryCalls += 1;
            return null;
        },
    });
    for (const method of ['POST', 'GET', 'DELETE']) {
        const res = await disabledRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/mcp`, {
                method,
                headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
                ...(method === 'POST'
                    ? { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) }
                    : {}),
            }),
        );
        assert.equal(res.status, 404);
        assert.equal((await res.json()).error.code, 'not_found');
    }
    assert.equal(factoryCalls, 0);

    // 2. Run full lifecycle matrix on BOTH FileHostedPairingStore and PostgresHostedPairingStore (PGlite).
    const backends: Array<{
        name: string;
        setup: () => Promise<{
            openStore: () => HostedPairingStore;
            openRateLimiter: (limits?: { mcpInit?: number }) => HostedRateLimiter;
            readRawStorage: () => Promise<string>;
            cleanup: () => Promise<void>;
        }>;
    }> = [
        {
            name: 'FileHostedPairingStore',
            setup: async () => {
                const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-mcp-'));
                const filePath = join(dir, 'mcp-store.json');
                return {
                    openStore: () => new FileHostedPairingStore({ filePath }),
                    openRateLimiter: (limits) =>
                        new FixedWindowRateLimiter({
                            windowMs: 60_000,
                            ...(limits?.mcpInit ? { limits: { mcp_initialize: limits.mcpInit } } : {}),
                        }),
                    readRawStorage: () => readFile(filePath, 'utf8').catch(() => ''),
                    cleanup: () => rm(dir, { recursive: true, force: true }),
                };
            },
        },
        {
            name: 'PostgresHostedPairingStore (PGlite)',
            setup: async () => {
                const pg = new PGlite();
                await migrateHostedPairingPostgres(pg);
                return {
                    openStore: () => new PostgresHostedPairingStore({ sql: pg }),
                    openRateLimiter: (limits) =>
                        new PostgresHostedRateLimiter({
                            sql: pg,
                            windowMs: 60_000,
                            autoPrune: false,
                            ...(limits?.mcpInit ? { limits: { mcp_initialize: limits.mcpInit } } : {}),
                        }),
                    readRawStorage: async () => {
                        const s = await pg.query('SELECT * FROM hosted_pairing_sessions');
                        const m = await pg.query('SELECT * FROM hosted_pairing_mcp_sessions');
                        return JSON.stringify({ s: s.rows, m: m.rows });
                    },
                    cleanup: () => pg.close(),
                };
            },
        },
    ];

    for (const backend of backends) {
        const harness = await backend.setup();
        try {
            let now = 2_000_000;
            const auditEvents: HostedPairingAuditEvent[] = [];
            const allWireTraffic: string[] = [];

            // Helper creating a brand-new stateless Next route instance (simulates cold serverless invocation!).
            const makeRoute = (mcpInitLimit?: number) =>
                createHostedPairingNextRoute({
                    getEnv: () => ({
                        NODE_ENV: 'production',
                        NETLIFY: 'true',
                        [HOSTED_PAIRING_ENABLED_ENV]: '1',
                        [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                        [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
                    }),
                    createDurableStore: () => harness.openStore(),
                    createRateLimiter: () => harness.openRateLimiter(mcpInitLimit ? { mcpInit: mcpInitLimit } : undefined),
                    now: () => now,
                    onEvent: (event) => auditEvents.push(event),
                });

            // 2a. Browser Origin header on POST /mcp is rejected with 403 invalid_origin and no CORS headers.
            const originRes = await makeRoute().handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/mcp`, {
                    method: 'POST',
                    headers: {
                        Origin: PROD_ORIGIN,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.80',
                    },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
                }),
            );
            assert.equal(originRes.status, 403, backend.name);
            assert.equal(originRes.headers.get('access-control-allow-origin'), null);
            assert.equal((await originRes.json()).error.code, 'invalid_origin');

            // 2b. Unpaired MCP session expires after pairTtlMs (2 min = 120_000ms) -> subsequent SDK calls fail with 404.
            const makeSdkClient = (clientIp: string) => {
                const transport = new StreamableHTTPClientTransport(
                    new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
                    {
                        fetch: async (input, init) => {
                            const url = typeof input === 'string' ? input : input.toString();
                            const headers = new Headers(init?.headers);
                            headers.set(NETLIFY_CLIENT_IP_HEADER, clientIp);
                            // Route EVERY request through a fresh cold route instance to prove zero in-memory state!
                            const res = await makeRoute().handleRequest(new Request(url, { ...init, headers }));
                            allWireTraffic.push(await res.clone().text());
                            return res;
                        },
                    },
                );
                const client = new Client({ name: `sdk-${backend.name}`, version: '1.0.0' });
                return { client, transport };
            };

            const unpaired = makeSdkClient('203.0.113.81');
            await unpaired.client.connect(unpaired.transport);
            try {
                assert.equal((await unpaired.client.listTools()).tools.length, 7);
                now += 120_000; // reaches pairTtlMs expiry while still unpaired!
                await assert.rejects(
                    () => unpaired.client.listTools(),
                    (err) => err instanceof StreamableHTTPError && err.code === 404,
                    `Expired unpaired MCP session must fail with HTTP 404 (${backend.name})`,
                );
            } finally {
                await unpaired.client.close();
            }

            // 2c. Paired MCP session across cold serverless instances: perform rejection + revocation kills MCP session!
            const paired = makeSdkClient('203.0.113.82');
            await paired.client.connect(paired.transport);
            try {
                const startRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: {
                            Origin: PROD_ORIGIN,
                            'Content-Type': 'application/json',
                            [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.82',
                        },
                        body: JSON.stringify({
                            projectId: 'mcp-revoke-kill',
                            scopes: ['read', 'draft'], // intentionally NO `perform` scope here!
                            snapshot: SNAPSHOT_REV3,
                        }),
                    }),
                );
                const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

                const redeemOut = await paired.client.callTool({
                    name: 'hosted_pair_redeem',
                    arguments: { code: owner.code },
                });
                assert.equal(redeemOut.isError, false);

                // Calling `hosted_transport` without `perform` scope returns `isError: true` + `insufficient_scope`.
                const deniedPerf = await paired.client.callTool({
                    name: 'hosted_transport',
                    arguments: { action: 'start' },
                });
                assert.equal(deniedPerf.isError, true);
                assert.equal(
                    ((deniedPerf.structuredContent as { error: { code: string } }).error).code,
                    'insufficient_scope',
                );

                // Propose draft on cold instance #1, apply in browser, check `applied: true` on cold instance #2!
                await paired.client.callTool({
                    name: 'hosted_draft_propose',
                    arguments: {
                        requestId: 'serverless-d1',
                        trackId: 'bass',
                        baseRevision: 3,
                        source: 'note("c2 g2").s("triangle")',
                    },
                });
                const ownerHeaders = {
                    Origin: PROD_ORIGIN,
                    Authorization: `Bearer ${owner.ownerToken}`,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.82',
                };
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: {
                                revision: 4,
                                tracks: { ...SNAPSHOT_REV3.tracks, bass: 'expr:note(m("c2 g2")).s("triangle")' },
                            },
                            ack: { requestId: 'serverless-d1', status: 'staged' },
                        }),
                    }),
                );
                const serverlessStatus = await paired.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'serverless-d1' },
                });
                assert.equal((serverlessStatus.structuredContent as { applied: boolean }).applied, true);

                // Browser revokes the session -> first tool call returns `unauthorized` (`isError: true`) AND kills the MCP session!
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/revoke`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: '{}',
                    }),
                );

                const afterRevokeTool = await paired.client.callTool({
                    name: 'hosted_bass_read',
                    arguments: {},
                });
                assert.equal(afterRevokeTool.isError, true);
                assert.equal(
                    ((afterRevokeTool.structuredContent as { error: { code: string } }).error).code,
                    'unauthorized',
                );

                // Subsequent protocol or tool calls on that dead Mcp-Session-Id fail with HTTP 404 (cannot even re-pair!).
                await assert.rejects(
                    () => paired.client.listTools(),
                    (err) => err instanceof StreamableHTTPError && err.code === 404,
                );

                // 2d. Verify raw storage, audit events, and all wire responses contain ZERO tokens, codes, or raw MCP IDs!
                const rawStore = await harness.readRawStorage();
                const wireJoined = allWireTraffic.join('\n');
                const auditJoined = JSON.stringify(auditEvents);
                for (const secret of [owner.ownerToken, owner.code, paired.transport.sessionId!, unpaired.transport.sessionId!]) {
                    assert.equal(rawStore.includes(secret), false, `Store must never persist secret (${backend.name})`);
                    assert.equal(auditJoined.includes(secret), false, `Audit must never log secret (${backend.name})`);
                }
                assert.equal(wireJoined.includes(owner.ownerToken), false);
                assert.equal(wireJoined.includes(owner.code), false);
                assert.equal(wireJoined.includes('"token"'), false);
            } finally {
                await paired.client.close();
            }

            // 2e. Browser lease expiry also kills the paired MCP session, and initialize is rate-limited per client!
            const leaseClient = makeSdkClient('203.0.113.83');
            await leaseClient.client.connect(leaseClient.transport);
            try {
                const startLease = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: {
                            Origin: PROD_ORIGIN,
                            'Content-Type': 'application/json',
                            [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.83',
                        },
                        body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
                    }),
                );
                const leaseOwner = ((await startLease.json()) as { ok: true; result: HostedStartPairingResult }).result;
                await leaseClient.client.callTool({ name: 'hosted_pair_redeem', arguments: { code: leaseOwner.code } });

                now += 30_001; // browserLeaseMs (30_000ms) elapsed without sync!
                const afterLease = await leaseClient.client.callTool({ name: 'hosted_project_read', arguments: {} });
                assert.equal(afterLease.isError, true);
                assert.equal(((afterLease.structuredContent as { error: { code: string } }).error).code, 'unauthorized');
                await assert.rejects(
                    () => leaseClient.client.listTools(),
                    (err) => err instanceof StreamableHTTPError && err.code === 404,
                );
            } finally {
                await leaseClient.client.close();
            }

            // Per-client rate limit on `initialize`: 2nd init allowed, 3rd from same IP -> 429 rate_limited, other IP still works!
            const rlRoute = makeRoute(2);
            const postInit = (ip: string) =>
                rlRoute.handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/mcp`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: ip },
                        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
                    }),
                );
            assert.equal((await postInit('203.0.113.90')).status, 200);
            assert.equal((await postInit('203.0.113.90')).status, 200);
            assert.equal((await postInit('203.0.113.90')).status, 429);
            assert.equal((await postInit('198.51.100.91')).status, 200);
        } finally {
            await harness.cleanup();
        }
    }
});

