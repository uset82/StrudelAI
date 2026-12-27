import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { arrangementSnapshotSchema } from './src/lib/studio/arrangementPlan';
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
import {
    HOSTED_LANES,
    HOSTED_LANE_UNAVAILABLE_CODES,
    HOSTED_V12_EXAMPLES,
    hostedDjSnapshotSchema,
    hostedPendingLaneItemSchema,
    hostedPendingMultiTrackDraftSchema,
    hostedPendingRangeDraftSchema,
} from './src/lib/studio/hostedLanes';
import { mixerSnapshotSchema } from './src/lib/studio/mixerPlan';
import { checkCodeScore } from './src/lib/studio/codeMixerRouting';
import { ssnnSnapshotSchema } from './src/lib/studio/ssnnPlan';
import { voiceSnapshotSchema } from './src/lib/studio/voicePlan';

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

            // tools/list returns the 24 expected tools (v1/v1.1 + v1.2 + Live DJ v1 + v2 tools).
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
                    'hosted_lane_propose',
                    'hosted_dj_read',
                    'hosted_dj_propose_set',
                    'hosted_dj_perform',
                    'hosted_multi_draft_propose',
                    'hosted_range_draft_propose',
                    'hosted_pair_request',
                    'hosted_take_status',
                    'hosted_setlist_propose',
                    'hosted_cue_arm',
                    'hosted_take_wait',
                    'hosted_slot_fill',
                    'hosted_perform',
                    'hosted_take_control',
                    'hosted_sound_search',
                    'hosted_style_guide',
                    'hosted_rehearse',
                    'hosted_help',
                    'hosted_studio_hud',
                    'hosted_crate_browse',
                    'hosted_cue_preview',
                    'hosted_deck_perform',
                    'hosted_bundle_schedule',
                    'hosted_cue_replace',
                    'hosted_cue_cancel',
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
                assert.equal((await unpaired.client.listTools()).tools.length, 32);
                // F-023: Unpaired MCP session outlives a 5-min pair request and expires at 15 min.
                now += 5 * 60_000;
                assert.equal((await unpaired.client.listTools()).tools.length, 32);
                now += 10 * 60_000; // reaches 15-min unpairedMcpTtlMs expiry while still unpaired!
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

test('v1.2 hosted MCP tools (hosted_lane_propose, hosted_dj_read, hosted_dj_propose_set, hosted_dj_perform) via official SDK Client on File & PGlite with zero token leaks', async () => {
    const ssnnState = createDefaultSSNNState();
    const mixerStrip = {
        gain: 0.8,
        muted: false,
        solo: false,
        fx: { lpf: 0.5, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 },
    };
    const v12Snapshot: HostedPairingSnapshot = {
        ...SNAPSHOT_REV3,
        arrangement: arrangementSnapshotSchema.parse({
            revision: 3,
            totalBars: 16,
            bpm: 124,
            timeSignature: { beats: 4, noteValue: 4 },
            loop: { startBar: 0, endBar: 8, enabled: false },
            lanes: [
                {
                    id: 'main-bass',
                    name: 'Bass',
                    type: 'bass',
                    clips: [{ id: 'opening', name: 'Bass line', startBar: 0, lengthBars: 4, muted: false }],
                },
            ],
            markers: [{ id: 'intro', name: 'Intro', bar: 0 }],
        }),
        ssnn: ssnnSnapshotSchema.parse({
            revision: 1,
            presetId: 1,
            name: 'SSNN_factory',
            engines: ssnnState.activeEngines,
            columns: ssnnState.columns,
            morph: ssnnState.morph,
            bernoulli: ssnnState.bernoulli,
            decay: ssnnState.decay,
            wetDry: ssnnState.wetDry,
            mgain: ssnnState.mgain,
        }),
        voice: voiceSnapshotSchema.parse({
            revision: 0,
            presetId: 'neutral',
            effects: { pitch: 0, speed: 1, lowCut: 60, highCut: 8000, distortion: 0, reverb: 0, delay: 0, gain: 1 },
        }),
        mixer: mixerSnapshotSchema.parse({
            revision: 5,
            bpm: 120,
            tracks: {
                drums: mixerStrip,
                bass: mixerStrip,
                melody: mixerStrip,
                voice: mixerStrip,
                fx: mixerStrip,
            },
        }),
        dj: structuredClone(HOSTED_V12_EXAMPLES.djSnapshot),
    };

    const backends: Array<{
        name: string;
        setup: () => Promise<{
            openStore: () => HostedPairingStore;
            openRateLimiter: () => HostedRateLimiter;
            readRawStorage: () => Promise<string>;
            cleanup: () => Promise<void>;
        }>;
    }> = [
        {
            name: 'FileHostedPairingStore',
            setup: async () => {
                const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-mcp-v12-'));
                const filePath = join(dir, 'mcp-v12-store.json');
                return {
                    openStore: () => new FileHostedPairingStore({ filePath }),
                    openRateLimiter: () => new FixedWindowRateLimiter({ windowMs: 60_000 }),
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
                    openRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg, windowMs: 60_000, autoPrune: false }),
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
            let now = 3_000_000;
            const capturedResponses: string[] = [];
            const capturedHeaders: string[] = [];
            const auditEvents: HostedPairingAuditEvent[] = [];

            const makeRoute = () =>
                createHostedPairingNextRoute({
                    getEnv: () => ({
                        NODE_ENV: 'production',
                        NETLIFY: 'true',
                        [HOSTED_PAIRING_ENABLED_ENV]: '1',
                        [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                        [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
                    }),
                    createDurableStore: () => harness.openStore(),
                    createRateLimiter: () => harness.openRateLimiter(),
                    now: () => now,
                    onEvent: (event) => auditEvents.push(event),
                });

            const makeSdkClient = (clientIp: string) => {
                const transport = new StreamableHTTPClientTransport(
                    new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
                    {
                        fetch: async (input, init) => {
                            const url = typeof input === 'string' ? input : input.toString();
                            const headers = new Headers(init?.headers);
                            headers.set(NETLIFY_CLIENT_IP_HEADER, clientIp);
                            const res = await makeRoute().handleRequest(new Request(url, { ...init, headers }));
                            capturedResponses.push(await res.clone().text());
                            const hdrObj: Record<string, string> = {};
                            res.headers.forEach((value, key) => {
                                hdrObj[key] = value;
                            });
                            capturedHeaders.push(JSON.stringify(hdrObj));
                            return res;
                        },
                    },
                );
                const client = new Client({ name: `sdk-v12-${backend.name}`, version: '1.0.0' });
                return { client, transport };
            };

            const startOwnerSession = async (
                scopes: Array<'read' | 'draft' | 'perform'>,
                snapshot: HostedPairingSnapshot,
                ownerIp: string,
            ) => {
                const startRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: {
                            Origin: PROD_ORIGIN,
                            'Content-Type': 'application/json',
                            [NETLIFY_CLIENT_IP_HEADER]: ownerIp,
                        },
                        body: JSON.stringify({ scopes, snapshot }),
                    }),
                );
                assert.equal(startRes.status, 200);
                return ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;
            };

            const syncOwner = async (
                owner: HostedStartPairingResult,
                ownerIp: string,
                body: Record<string, unknown>,
            ) => {
                const res = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: {
                            Origin: PROD_ORIGIN,
                            Authorization: `Bearer ${owner.ownerToken}`,
                            'Content-Type': 'application/json',
                            [NETLIFY_CLIENT_IP_HEADER]: ownerIp,
                        },
                        body: JSON.stringify(body),
                    }),
                );
                assert.equal(res.status, 200, `${backend.name}: sync failed`);
                return ((await res.json()) as { ok: true; result: HostedSyncResult }).result;
            };

            // 1. Unshared DJ & no-perform session checks: dj_unavailable, <lane>_unavailable, insufficient_scope.
            const unsharedClient = makeSdkClient('203.0.113.101');
            await unsharedClient.client.connect(unsharedClient.transport);
            const unsharedOwner = await startOwnerSession(['read', 'draft'], SNAPSHOT_REV3, '198.51.100.101');
            try {
                const redeemed = await unsharedClient.client.callTool({
                    name: 'hosted_pair_redeem',
                    arguments: { code: unsharedOwner.code },
                });
                assert.equal(redeemed.isError, false);

                const djReadFail = await unsharedClient.client.callTool({ name: 'hosted_dj_read', arguments: {} });
                assert.equal(djReadFail.isError, true);
                assert.equal(((djReadFail.structuredContent as { error: { code: string } }).error).code, 'dj_unavailable');

                for (const lane of HOSTED_LANES) {
                    const laneFail = await unsharedClient.client.callTool({
                        name: 'hosted_lane_propose',
                        arguments: { lane, plan: HOSTED_V12_EXAMPLES.laneRequests[lane].plan },
                    });
                    assert.equal(laneFail.isError, true, `${backend.name}: unshared ${lane}`);
                    assert.equal(
                        ((laneFail.structuredContent as { error: { code: string } }).error).code,
                        HOSTED_LANE_UNAVAILABLE_CODES[lane],
                    );
                }

                const djPerfDenied = await unsharedClient.client.callTool({
                    name: 'hosted_dj_perform',
                    arguments: { action: 'stop' },
                });
                assert.equal(djPerfDenied.isError, true);
                assert.equal(((djPerfDenied.structuredContent as { error: { code: string } }).error).code, 'insufficient_scope');
            } finally {
                await unsharedClient.client.close();
            }

            // 2. Full v1.2 session (read + draft + perform) with all 5 lanes shared.
            const fullClient = makeSdkClient('203.0.113.102');
            await fullClient.client.connect(fullClient.transport);
            const fullOwner = await startOwnerSession(['read', 'draft', 'perform'], v12Snapshot, '198.51.100.102');
            try {
                const redeemed = await fullClient.client.callTool({
                    name: 'hosted_pair_redeem',
                    arguments: { code: fullOwner.code },
                });
                assert.equal(redeemed.isError, false);

                // hosted_dj_read returns exact shared DJ snapshot matching hostedDjSnapshotSchema.
                const djRead = await fullClient.client.callTool({ name: 'hosted_dj_read', arguments: {} });
                assert.equal(djRead.isError, false, `${backend.name}: hosted_dj_read`);
                assert.deepEqual(hostedDjSnapshotSchema.parse(djRead.structuredContent), v12Snapshot.dj);

                // hosted_lane_propose works for every lane (testing auto-generated requestId AND explicit requestId + dedup/conflict).
                for (const lane of HOSTED_LANES) {
                    const plan = HOSTED_V12_EXAMPLES.laneRequests[lane].plan;
                    const res = await fullClient.client.callTool({
                        name: 'hosted_lane_propose',
                        arguments: { lane, plan },
                    });
                    assert.equal(res.isError, false, `${backend.name}: hosted_lane_propose ${lane}`);
                    const receipt = res.structuredContent as { requestId: string; status: string };
                    assert.equal(receipt.status, 'pending');
                    assert.ok(receipt.requestId.length > 0);

                    // Dedup with the returned requestId + conflict on different lane.
                    const dup = await fullClient.client.callTool({
                        name: 'hosted_lane_propose',
                        arguments: { lane, plan, requestId: receipt.requestId },
                    });
                    assert.equal(dup.isError, false);
                    assert.deepEqual(dup.structuredContent, res.structuredContent);

                    const conflictLane = lane === 'dj' ? 'mixer' : 'dj';
                    const conflict = await fullClient.client.callTool({
                        name: 'hosted_lane_propose',
                        arguments: {
                            lane: conflictLane,
                            plan: HOSTED_V12_EXAMPLES.laneRequests[conflictLane].plan,
                            requestId: receipt.requestId,
                        },
                    });
                    assert.equal(conflict.isError, true);
                    assert.equal(((conflict.structuredContent as { error: { code: string } }).error).code, 'request_conflict');

                    // Browser sync receives exact HostedPendingLaneItem and acknowledges staged.
                    now += 500;
                    const delivered = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                    const pendingItem = hostedPendingLaneItemSchema.parse(delivered.pending);
                    assert.equal(pendingItem.kind, lane);
                    assert.equal(pendingItem.requestId, receipt.requestId);

                    now += 500;
                    await syncOwner(fullOwner, '198.51.100.102', {
                        snapshot: v12Snapshot,
                        ack: { requestId: receipt.requestId, status: 'staged' },
                    });

                    const laneStatus = await fullClient.client.callTool({
                        name: 'hosted_request_status',
                        arguments: { requestId: receipt.requestId },
                    });
                    assert.equal(laneStatus.isError, false);
                    const laneStatusStruct = laneStatus.structuredContent as {
                        status: string;
                        kind: string;
                        applied: null;
                    };
                    assert.equal(laneStatusStruct.status, 'staged');
                    assert.equal(laneStatusStruct.kind, lane);
                    assert.equal(laneStatusStruct.applied, null);
                }

                // hosted_dj_propose_set: rejects non-bundled track and accepts valid DJ set plan.
                const invalidDjPlan = await fullClient.client.callTool({
                    name: 'hosted_dj_propose_set',
                    arguments: {
                        plan: {
                            version: 1,
                            decks: { A: 'user-local-file', B: 'dj-demo-drama' },
                            transition: { from: 'A', bars: 8 },
                        },
                    },
                });
                assert.equal(invalidDjPlan.isError, true);
                assert.equal(((invalidDjPlan.structuredContent as { error: { code: string } }).error).code, 'invalid_input');

                const djSetRes = await fullClient.client.callTool({
                    name: 'hosted_dj_propose_set',
                    arguments: {
                        requestId: 'mcp-dj-set-1',
                        plan: HOSTED_V12_EXAMPLES.laneRequests.dj.plan,
                    },
                });
                assert.equal(djSetRes.isError, false);
                assert.equal((djSetRes.structuredContent as { status: string }).status, 'pending');

                now += 500;
                const djDeliver = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                const djPending = hostedPendingLaneItemSchema.parse(djDeliver.pending);
                assert.equal(djPending.kind, 'dj');
                assert.equal(djPending.requestId, 'mcp-dj-set-1');
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    ack: { requestId: 'mcp-dj-set-1', status: 'staged' },
                });

                // Rejected track draft with diagnostics surfaces diagnostics through hosted_request_status.
                await fullClient.client.callTool({
                    name: 'hosted_draft_propose',
                    arguments: {
                        requestId: 'mcp-diag-1',
                        trackId: 'bass',
                        baseRevision: 3,
                        source: 'note("e2 g2").s("triangle")',
                    },
                });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                now += 500;
                const diagPayload = [{ line: 1, column: 5, message: 'Syntax error in browser check.' }];
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    ack: {
                        requestId: 'mcp-diag-1',
                        status: 'rejected',
                        reason: 'invalid_draft',
                        diagnostics: diagPayload,
                    },
                });
                const diagStatus = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-diag-1' },
                });
                assert.equal(diagStatus.isError, false);
                const diagStruct = diagStatus.structuredContent as { status: string; diagnostics?: unknown };
                assert.equal(diagStruct.status, 'rejected');
                assert.deepEqual(diagStruct.diagnostics, diagPayload);

                // hosted_dj_perform: invalid args rejected, play/perform_transition/stop + commandUpdate completed & cancelled.
                for (const badArgs of [
                    { action: 'seek', deck: 'A' },
                    { action: 'play' },
                    { action: 'play', deck: 'C' },
                    { action: 'perform_transition' },
                    { action: 'stop', deck: 'A' },
                ]) {
                    const bad = await fullClient.client.callTool({ name: 'hosted_dj_perform', arguments: badArgs });
                    assert.equal(bad.isError, true, `${backend.name}: bad dj perform ${JSON.stringify(badArgs)}`);
                    assert.equal(((bad.structuredContent as { error: { code: string } }).error).code, 'invalid_input');
                }

                // play deck A
                const playCall = await fullClient.client.callTool({
                    name: 'hosted_dj_perform',
                    arguments: { action: 'play', deck: 'A' },
                });
                assert.equal(playCall.isError, false);
                const playId = (playCall.structuredContent as { requestId: string }).requestId;
                now += 500;
                const playDeliv = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                assert.deepEqual(playDeliv.command?.command, { type: 'dj', action: 'play', deck: 'A' });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandAck: { requestId: playId, status: 'scheduled' },
                });

                // perform_transition -> scheduled -> completed
                const fadeCall = await fullClient.client.callTool({
                    name: 'hosted_dj_perform',
                    arguments: { action: 'perform_transition', planRequestId: 'mcp-dj-set-1' },
                });
                assert.equal(fadeCall.isError, false);
                const fadeId = (fadeCall.structuredContent as { requestId: string }).requestId;
                now += 500;
                const fadeDeliv = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                assert.deepEqual(fadeDeliv.command?.command, {
                    type: 'dj',
                    action: 'perform_transition',
                    planRequestId: 'mcp-dj-set-1',
                });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandAck: { requestId: fadeId, status: 'scheduled' },
                });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandUpdate: { requestId: fadeId, status: 'completed' },
                });
                const fadeStatus = await fullClient.client.callTool({
                    name: 'hosted_command_status',
                    arguments: { requestId: fadeId },
                });
                assert.equal(fadeStatus.isError, false);
                assert.equal((fadeStatus.structuredContent as { status: string }).status, 'completed');

                // perform_transition -> scheduled -> cancelled (manual_override)
                const cancelCall = await fullClient.client.callTool({
                    name: 'hosted_dj_perform',
                    arguments: { action: 'perform_transition', planRequestId: 'mcp-dj-set-1', requestId: 'mcp-fade-cancel' },
                });
                assert.equal(cancelCall.isError, false);
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandAck: { requestId: 'mcp-fade-cancel', status: 'scheduled' },
                });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandUpdate: { requestId: 'mcp-fade-cancel', status: 'cancelled', reason: 'manual_override' },
                });
                const cancelStatus = await fullClient.client.callTool({
                    name: 'hosted_command_status',
                    arguments: { requestId: 'mcp-fade-cancel' },
                });
                assert.equal(cancelStatus.isError, false);
                assert.equal((cancelStatus.structuredContent as { status: string }).status, 'cancelled');
                assert.equal((cancelStatus.structuredContent as { reason: string }).reason, 'manual_override');

                // stop DJ
                const stopCall = await fullClient.client.callTool({
                    name: 'hosted_dj_perform',
                    arguments: { action: 'stop' },
                });
                assert.equal(stopCall.isError, false);
                const stopId = (stopCall.structuredContent as { requestId: string }).requestId;
                now += 500;
                const stopDeliv = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                assert.deepEqual(stopDeliv.command?.command, { type: 'dj', action: 'stop' });
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    commandAck: { requestId: stopId, status: 'scheduled' },
                });

                // hosted_multi_draft_propose (A3): invalid input, invalid_draft, revision_conflict,
                // sync delivery as kind 'multi_track', trackId diagnostics, and atomic applied derivation!
                const badMultiSingle = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        baseRevision: 3,
                        edits: [{ trackId: 'bass', source: 'note("e2 g2").s("triangle")' }],
                    },
                });
                assert.equal(badMultiSingle.isError, true);
                assert.equal(((badMultiSingle.structuredContent as { error: { code: string } }).error).code, 'invalid_input');

                const badMultiSrc = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        baseRevision: 3,
                        edits: [
                            { trackId: 'bass', source: 'note("e2 g2").s("triangle")' },
                            { trackId: 'drums', source: 'fetch("https://example.invalid")' },
                        ],
                    },
                });
                assert.equal(badMultiSrc.isError, true);
                assert.equal(((badMultiSrc.structuredContent as { error: { code: string } }).error).code, 'invalid_draft');

                const staleMulti = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        baseRevision: 2,
                        edits: HOSTED_V12_EXAMPLES.multiTrackRequest.edits,
                    },
                });
                assert.equal(staleMulti.isError, true);
                assert.equal(((staleMulti.structuredContent as { error: { code: string } }).error).code, 'revision_conflict');

                // Rejected multi-track draft with per-track diagnostics surfaced by hosted_request_status.
                const multiRejCall = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        baseRevision: 3,
                        edits: HOSTED_V12_EXAMPLES.multiTrackRequest.edits,
                    },
                });
                assert.equal(multiRejCall.isError, false, `${backend.name}: hosted_multi_draft_propose`);
                const multiRejId = (multiRejCall.structuredContent as { requestId: string }).requestId;
                assert.ok(multiRejId.length > 0);
                now += 500;
                const multiRejDeliver = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                const parsedMultiRej = hostedPendingMultiTrackDraftSchema.parse(multiRejDeliver.pending);
                assert.equal(parsedMultiRej.kind, 'multi_track');
                assert.equal(parsedMultiRej.requestId, multiRejId);
                now += 500;
                const multiDiags = [{ trackId: 'bass' as const, line: 1, column: 3, message: 'Browser rejected bass.' }];
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    ack: {
                        requestId: multiRejId,
                        status: 'rejected',
                        reason: 'invalid_draft',
                        diagnostics: multiDiags,
                    },
                });
                const multiRejStatus = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: multiRejId },
                });
                assert.equal(multiRejStatus.isError, false);
                const multiRejStruct = multiRejStatus.structuredContent as {
                    status: string;
                    kind: string;
                    applied: boolean;
                    diagnostics?: unknown;
                };
                assert.equal(multiRejStruct.status, 'rejected');
                assert.equal(multiRejStruct.kind, 'multi_track');
                assert.equal(multiRejStruct.applied, false);
                assert.deepEqual(multiRejStruct.diagnostics, multiDiags);

                // Staged multi-track draft -> dedup + conflict + atomic browser apply -> applied: true!
                const multiOkCall = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        requestId: 'mcp-multi-apply',
                        baseRevision: 3,
                        edits: HOSTED_V12_EXAMPLES.multiTrackRequest.edits,
                    },
                });
                assert.equal(multiOkCall.isError, false);
                const multiOkDup = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        requestId: 'mcp-multi-apply',
                        baseRevision: 3,
                        edits: HOSTED_V12_EXAMPLES.multiTrackRequest.edits,
                    },
                });
                assert.deepEqual(multiOkDup.structuredContent, multiOkCall.structuredContent);
                const multiOkConflict = await fullClient.client.callTool({
                    name: 'hosted_multi_draft_propose',
                    arguments: {
                        requestId: 'mcp-multi-apply',
                        baseRevision: 3,
                        edits: [
                            { trackId: 'bass', source: 'note("e2 b2").s("triangle")' },
                            { trackId: 'drums', source: 's("bd*4")' },
                        ],
                    },
                });
                assert.equal(multiOkConflict.isError, true);
                assert.equal(((multiOkConflict.structuredContent as { error: { code: string } }).error).code, 'request_conflict');

                now += 500;
                const multiOkDeliv = await syncOwner(fullOwner, '198.51.100.102', { snapshot: v12Snapshot });
                assert.equal(hostedPendingMultiTrackDraftSchema.parse(multiOkDeliv.pending).requestId, 'mcp-multi-apply');
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: v12Snapshot,
                    ack: { requestId: 'mcp-multi-apply', status: 'staged' },
                });
                const multiStaged = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-multi-apply' },
                });
                assert.equal((multiStaged.structuredContent as { status: string }).status, 'staged');
                assert.equal((multiStaged.structuredContent as { applied: boolean }).applied, false);

                now += 500;
                const appliedV12Snapshot: HostedPairingSnapshot = {
                    ...v12Snapshot,
                    revision: 4,
                    tracks: {
                        ...v12Snapshot.tracks,
                        bass: 'expr:note(m("e2 g2")).s("triangle")',
                        drums: 'expr:s(m("bd*4"))',
                    },
                };
                await syncOwner(fullOwner, '198.51.100.102', { snapshot: appliedV12Snapshot });
                const multiApplied = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-multi-apply' },
                });
                assert.equal((multiApplied.structuredContent as { applied: boolean }).applied, true);

                // hosted_range_draft_propose (A4): invalid_input, range_conflict, invalid_draft with diagnostics,
                // revision_conflict, dedup/conflict, kind:'range' delivery, staged -> Apply -> Undo applied parity!
                const currentBass = appliedV12Snapshot.tracks.bass; // 'expr:note(m("e2 g2")).s("triangle")'
                const g2Start = currentBass.indexOf('g2');
                assert.ok(g2Start > 0);
                const rangeBadInput = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: { trackId: 'bass', baseRevision: 4, start: -1, end: 2, expected: 'e2', replacement: 'a2' },
                });
                assert.equal(rangeBadInput.isError, true);
                assert.equal(((rangeBadInput.structuredContent as { error: { code: string } }).error).code, 'invalid_input');

                const rangeMismatch = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-mismatch',
                        trackId: 'bass',
                        baseRevision: 4,
                        start: g2Start,
                        end: g2Start + 2,
                        expected: 'c2',
                        replacement: 'b1',
                    },
                });
                assert.equal(rangeMismatch.isError, true);
                assert.equal(((rangeMismatch.structuredContent as { error: { code: string } }).error).code, 'range_conflict');

                const rangeInvalidDraft = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-invalid',
                        trackId: 'bass',
                        baseRevision: 4,
                        start: 0,
                        end: currentBass.length,
                        expected: currentBass,
                        replacement: 'fetch("https://example.invalid")',
                    },
                });
                assert.equal(rangeInvalidDraft.isError, true);
                const rangeInvalidErr = (rangeInvalidDraft.structuredContent as {
                    error: { code: string; diagnostics?: { trackId?: string; line: number; column: number }[] };
                }).error;
                assert.equal(rangeInvalidErr.code, 'invalid_draft');
                assert.ok(Array.isArray(rangeInvalidErr.diagnostics) && rangeInvalidErr.diagnostics.length >= 1);
                assert.equal(rangeInvalidErr.diagnostics[0].trackId, 'bass');

                const rangeStale = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-stale',
                        trackId: 'bass',
                        baseRevision: 3,
                        start: g2Start,
                        end: g2Start + 2,
                        expected: 'g2',
                        replacement: 'b1',
                    },
                });
                assert.equal(rangeStale.isError, true);
                assert.equal(((rangeStale.structuredContent as { error: { code: string } }).error).code, 'revision_conflict');

                const rangeOkCall = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-apply',
                        trackId: 'bass',
                        baseRevision: 4,
                        start: g2Start,
                        end: g2Start + 2,
                        expected: 'g2',
                        replacement: 'b1',
                    },
                });
                assert.equal(rangeOkCall.isError, false, `${backend.name}: hosted_range_draft_propose`);
                assert.equal((rangeOkCall.structuredContent as { status: string }).status, 'pending');

                const rangeDup = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-apply',
                        trackId: 'bass',
                        baseRevision: 4,
                        start: g2Start,
                        end: g2Start + 2,
                        expected: 'g2',
                        replacement: 'b1',
                    },
                });
                assert.deepEqual(rangeDup.structuredContent, rangeOkCall.structuredContent);

                const rangeConflict = await fullClient.client.callTool({
                    name: 'hosted_range_draft_propose',
                    arguments: {
                        requestId: 'mcp-range-apply',
                        trackId: 'bass',
                        baseRevision: 4,
                        start: g2Start,
                        end: g2Start + 2,
                        expected: 'g2',
                        replacement: 'a2',
                    },
                });
                assert.equal(rangeConflict.isError, true);
                assert.equal(((rangeConflict.structuredContent as { error: { code: string } }).error).code, 'request_conflict');

                now += 500;
                const rangeDeliv = await syncOwner(fullOwner, '198.51.100.102', { snapshot: appliedV12Snapshot });
                const deliveredRange = hostedPendingRangeDraftSchema.parse(rangeDeliv.pending);
                assert.equal(deliveredRange.kind, 'range');
                assert.equal(deliveredRange.requestId, 'mcp-range-apply');

                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', {
                    snapshot: appliedV12Snapshot,
                    ack: { requestId: 'mcp-range-apply', status: 'staged' },
                });
                const rangeStagedStatus = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-range-apply' },
                });
                const rangeStagedStruct = rangeStagedStatus.structuredContent as {
                    status: string;
                    kind: string;
                    trackId: string;
                    applied: boolean;
                    revision: number;
                };
                assert.equal(rangeStagedStruct.status, 'staged');
                assert.equal(rangeStagedStruct.kind, 'range');
                assert.equal(rangeStagedStruct.trackId, 'bass');
                assert.equal(rangeStagedStruct.applied, false);
                assert.equal(rangeStagedStruct.revision, 4);

                const splicedBass = `${currentBass.slice(0, g2Start)}b1${currentBass.slice(g2Start + 2)}`;
                const rangeAppliedSnapshot: HostedPairingSnapshot = {
                    ...appliedV12Snapshot,
                    revision: 5,
                    tracks: { ...appliedV12Snapshot.tracks, bass: splicedBass },
                };
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', { snapshot: rangeAppliedSnapshot });
                const rangeAppliedStatus = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-range-apply' },
                });
                assert.equal((rangeAppliedStatus.structuredContent as { applied: boolean }).applied, true);
                assert.equal((rangeAppliedStatus.structuredContent as { revision: number }).revision, 5);

                // Undo restores previous bass at revision 6 -> applied returns to false.
                const rangeUndoneSnapshot: HostedPairingSnapshot = {
                    ...appliedV12Snapshot,
                    revision: 6,
                    tracks: { ...appliedV12Snapshot.tracks, bass: currentBass },
                };
                now += 500;
                await syncOwner(fullOwner, '198.51.100.102', { snapshot: rangeUndoneSnapshot });
                const rangeUndoneStatus = await fullClient.client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'mcp-range-apply' },
                });
                assert.equal((rangeUndoneStatus.structuredContent as { applied: boolean }).applied, false);
                assert.equal((rangeUndoneStatus.structuredContent as { revision: number }).revision, 6);

                // Revocation kills MCP session immediately.
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${fullOwner.sessionId}/revoke`, {
                        method: 'POST',
                        headers: {
                            Origin: PROD_ORIGIN,
                            Authorization: `Bearer ${fullOwner.ownerToken}`,
                            'Content-Type': 'application/json',
                            [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.102',
                        },
                        body: '{}',
                    }),
                );
                const afterRevoke = await fullClient.client.callTool({ name: 'hosted_dj_read', arguments: {} });
                assert.equal(afterRevoke.isError, true);
                assert.equal(((afterRevoke.structuredContent as { error: { code: string } }).error).code, 'unauthorized');
                await assert.rejects(
                    () => fullClient.client.listTools(),
                    (err) => err instanceof StreamableHTTPError && err.code === 404,
                );

                // Exhaustive zero-token leak verification across ALL MCP response bodies, headers, storage, and audit events!
                const allBodies = capturedResponses.join('\n');
                const allHeaders = capturedHeaders.join('\n');
                const rawStore = await harness.readRawStorage();
                const auditJson = JSON.stringify(auditEvents);
                assert.equal(allBodies.includes('"token"'), false, `${backend.name}: MCP body must never contain token field`);
                assert.equal(allHeaders.includes('"token"'), false, `${backend.name}: MCP headers must never contain token`);
                for (const secret of [
                    unsharedOwner.ownerToken,
                    unsharedOwner.code,
                    fullOwner.ownerToken,
                    fullOwner.code,
                ]) {
                    assert.equal(allBodies.includes(secret), false, `${backend.name}: MCP body leaked secret`);
                    assert.equal(allHeaders.includes(secret), false, `${backend.name}: MCP header leaked secret`);
                    assert.equal(rawStore.includes(secret), false, `${backend.name}: storage persisted plaintext secret`);
                    assert.equal(auditJson.includes(secret), false, `${backend.name}: audit logged secret`);
                }
                for (const rawMcpId of [unsharedClient.transport.sessionId!, fullClient.transport.sessionId!]) {
                    assert.equal(rawStore.includes(rawMcpId), false, `${backend.name}: storage persisted raw MCP session id`);
                    assert.equal(auditJson.includes(rawMcpId), false, `${backend.name}: audit logged raw MCP session id`);
                }
            } finally {
                await fullClient.client.close();
            }
        } finally {
            await harness.cleanup();
        }
    }
});

test('Phase 4 & 5 Remote MCP: hosted_pair_request (no control, zero secrets), hosted_take_status, hosted_setlist_propose (unfired-only guard), and hosted_cue_arm (armed -> applied) on File & PGlite', async () => {
    const backends = [
        {
            name: 'FileStore',
            setup: async () => {
                const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-mcp-p45-'));
                const filePath = join(dir, 'store.json');
                const limiter = new FixedWindowRateLimiter({ windowMs: 60_000 });
                return {
                    openStore: () => new FileHostedPairingStore({ filePath }),
                    openRateLimiter: () => limiter,
                    cleanup: () => rm(dir, { recursive: true, force: true }),
                };
            },
        },
        {
            name: 'PGlite',
            setup: async () => {
                const pg = new PGlite();
                await migrateHostedPairingPostgres(pg);
                return {
                    openStore: () => new PostgresHostedPairingStore({ sql: pg }),
                    openRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg, windowMs: 60_000, autoPrune: false }),
                    cleanup: () => pg.close(),
                };
            },
        },
    ];
    for (const backend of backends) {
        const harness = await backend.setup();
        try {
            const now = 9_000_000;
            const makeRoute = () =>
                createHostedPairingNextRoute({
                    getEnv: () => ({
                        NODE_ENV: 'production',
                        [HOSTED_PAIRING_ENABLED_ENV]: '1',
                        [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                        [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
                    }),
                    createDurableStore: () => harness.openStore(),
                    createRateLimiter: () => harness.openRateLimiter(),
                    now: () => now,
                });

            const capturedResponses: string[] = [];
            const transport = new StreamableHTTPClientTransport(
                new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
                {
                    fetch: async (input, init) => {
                        const url = typeof input === 'string' ? input : input.toString();
                        const headers = new Headers(init?.headers);
                        headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.140');
                        const res = await makeRoute().handleRequest(new Request(url, { ...init, headers }));
                        capturedResponses.push(await res.clone().text());
                        return res;
                    },
                },
            );
            const client = new Client({ name: `phase45-${backend.name}`, version: '1.0.0' });
            await client.connect(transport);
            try {
                // Live DJ v2: control scope is opt-in (rejected if performerMinutes is out of bounds; otherwise requires explicit musician opt-in).
                const badPerformerReq = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { scopes: ['read', 'draft', 'control'], performerMinutes: 120 },
                });
                assert.equal(badPerformerReq.isError, true, backend.name);
                assert.equal(((badPerformerReq.structuredContent as { error: { code: string } }).error).code, 'invalid_input');

                // Valid IDE-initiated pairing request returns phrase + requestId, zero secrets.
                const reqOut = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { scopes: ['read', 'draft', 'perform'], clientLabel: 'Claude Live' },
                });
                assert.equal(reqOut.isError, false, backend.name);
                const reqBody = reqOut.structuredContent as { requestId: string; phrase: string; status: string; scopes: string[] };
                assert.equal(reqBody.status, 'pending');
                assert.match(reqBody.phrase, /^[a-z]+-[a-z]+-[a-z]+$/);
                assert.deepEqual(reqBody.scopes, ['read', 'draft', 'perform']);

                // Browser lists pending IDE requests and approves via a non-control session.
                const listRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/pair-requests`, {
                        method: 'POST',
                        headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.140' },
                        body: '{}',
                    }),
                );
                assert.equal(listRes.status, 200);
                const listJson = (await listRes.json()) as { ok: true; result: { requests: Array<{ requestId: string; phrase: string }> } };
                assert.ok(listJson.result.requests.some((r) => r.requestId === reqBody.requestId && r.phrase === reqBody.phrase));

                const startRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.140' },
                        body: JSON.stringify({
                            projectId: 'live-set-1',
                            scopes: ['read', 'draft', 'perform'],
                            snapshot: {
                                ...SNAPSHOT_REV3,
                                takeStatus: {
                                    takeId: 'take-sunrise',
                                    state: 'running',
                                    bar: 12,
                                    endBar: 64,
                                    bpm: 128,
                                    phrase: 2,
                                    beatInBar: 3,
                                    section: 'Intro',
                                    recording: true,
                                    elapsedSeconds: 21.5,
                                    nextCues: [],
                                    ledgerTail: [],
                                    levels: { peakDbfs: -4.2, rmsDbfs: -13.8 },
                                },
                            },
                        }),
                    }),
                );
                const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

                const approveRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/pair-requests/${reqBody.requestId}/decide`, {
                        method: 'POST',
                        headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.140' },
                        body: JSON.stringify({ decision: 'approve', sessionId: owner.sessionId, ownerToken: owner.ownerToken }),
                    }),
                );
                assert.equal(approveRes.status, 200, backend.name);

                // Immediately paired! Read takeStatus without DOM access.
                const tsOut = await client.callTool({ name: 'hosted_take_status', arguments: {} });
                assert.equal(tsOut.isError, false, backend.name);
                const ts = tsOut.structuredContent as { bar: number; bpm: number; levels: { peakDbfs: number; rmsDbfs: number } };
                assert.equal(ts.bar, 12);
                assert.equal(ts.bpm, 128);
                assert.equal(ts.levels.peakDbfs, -4.2);

                // Phase 4: Proposing a setlist modifying an already-fired bar (<= 12) fails with cue_already_fired.
                const firedErr = await client.callTool({
                    name: 'hosted_setlist_propose',
                    arguments: {
                        requestId: 'setlist-late',
                        plan: {
                            version: 1,
                            name: 'Late Set',
                            cues: [{ id: 'cue-past', bar: 8, label: 'Past cue', kind: 'score', source: 's("bd*4")' }],
                        },
                    },
                });
                assert.equal(firedErr.isError, true, backend.name);
                assert.equal(((firedErr.structuredContent as { error: { code: string } }).error).code, 'cue_already_fired');

                // Valid future setlist stages cleanly; arming BEFORE approval fails with setlist_not_approved.
                const setlistOut = await client.callTool({
                    name: 'hosted_setlist_propose',
                    arguments: {
                        requestId: 'setlist-sunrise',
                        plan: {
                            version: 1,
                            name: 'Sunrise Sketch',
                            bpm: 128,
                            endBar: 64,
                            cues: [
                                { id: 'cue-drop', bar: 33, label: 'Drop', kind: 'score', source: 'stack(\n  // DRUMS\n  s("bd*4")\n)' },
                                { id: 'cue-ramp', bar: 41, label: 'Bass swell', kind: 'ramp', trackId: 'bass', from: 0.4, to: 1, durationBars: 4 },
                            ],
                        },
                    },
                });
                assert.equal(setlistOut.isError, false, backend.name);

                const unapprovedArm = await client.callTool({
                    name: 'hosted_cue_arm',
                    arguments: {
                        requestId: 'cue-arm-early',
                        setlistRequestId: 'setlist-sunrise',
                        cueId: 'cue-drop',
                        timing: { takeId: 'take-sunrise', afterBar: 24, quantize: 'next_phrase' },
                    },
                });
                assert.equal(unapprovedArm.isError, true, backend.name);
                assert.equal(((unapprovedArm.structuredContent as { error: { code: string } }).error).code, 'setlist_not_approved');

                // Browser delivers setlist -> acks staged -> musician approves (ack applied).
                const ownerHeaders = {
                    Origin: PROD_ORIGIN,
                    Authorization: `Bearer ${owner.ownerToken}`,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.140',
                };
                const snapWithTake = {
                    ...SNAPSHOT_REV3,
                    takeStatus: {
                        takeId: 'take-sunrise',
                        state: 'running',
                        bar: 12,
                        endBar: 64,
                        bpm: 128,
                        phrase: 2,
                        beatInBar: 3,
                        section: 'Intro',
                        recording: true,
                        elapsedSeconds: 21.5,
                        nextCues: [],
                        ledgerTail: [],
                        levels: { peakDbfs: -4.2, rmsDbfs: -13.8 },
                    },
                };
                const syncDeliver = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapWithTake }),
                    }),
                );
                const syncDeliverJson = (await syncDeliver.json()) as { ok: true; result: { pending: { kind: string; requestId: string } } };
                assert.equal(syncDeliverJson.result.pending.kind, 'setlist');

                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapWithTake, ack: { requestId: 'setlist-sunrise', status: 'staged' } }),
                    }),
                );
                // The browser sends its approval again when the answer to the first one got lost.
                for (const time of ['first', 'second']) {
                    const approval = await makeRoute().handleRequest(
                        new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                            method: 'POST',
                            headers: ownerHeaders,
                            body: JSON.stringify({ snapshot: snapWithTake, ack: { requestId: 'setlist-sunrise', status: 'applied' } }),
                        }),
                    );
                    assert.equal(approval.status, 200, `${backend.name}: ${time} approval`);
                }

                // Now hosted_cue_arm succeeds under perform scope -> browser acks armed (targetBar: 33) -> applied (actualBar: 33).
                const armOut = await client.callTool({
                    name: 'hosted_cue_arm',
                    arguments: {
                        requestId: 'cue-arm-33',
                        setlistRequestId: 'setlist-sunrise',
                        cueId: 'cue-drop',
                        timing: { takeId: 'take-sunrise', afterBar: 24, quantize: 'next_phrase' },
                    },
                });
                assert.equal(armOut.isError, false, backend.name);
                assert.equal((armOut.structuredContent as { status: string }).status, 'pending');

                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapWithTake }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: snapWithTake,
                            commandAck: { requestId: 'cue-arm-33', status: 'armed', targetBar: 33 },
                        }),
                    }),
                );
                const armedStatus = await client.callTool({ name: 'hosted_command_status', arguments: { requestId: 'cue-arm-33' } });
                assert.equal((armedStatus.structuredContent as { status: string }).status, 'armed');
                assert.equal((armedStatus.structuredContent as { targetBar: number }).targetBar, 33);

                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: snapWithTake,
                            commandUpdate: { requestId: 'cue-arm-33', status: 'applied', actualBar: 33 },
                        }),
                    }),
                );
                const appliedStatus = await client.callTool({ name: 'hosted_command_status', arguments: { requestId: 'cue-arm-33' } });
                assert.equal((appliedStatus.structuredContent as { status: string }).status, 'applied');
                assert.equal((appliedStatus.structuredContent as { actualBar: number }).actualBar, 33);

                // Verify zero token/ownerToken leakage across all MCP traffic.
                const traffic = capturedResponses.join('\n');
                assert.equal(traffic.includes('"token"'), false);
                assert.equal(traffic.includes(owner.ownerToken), false);
            } finally {
                await client.close();
            }
        } finally {
            await harness.cleanup();
        }
    }
});

test('Live DJ v2 Remote MCP: F-023 expired pair survives MCP session, F-026 applied:true receipts, hosted_take_wait, hosted_slot_fill, hosted_help, resources & prompts (File & PGlite)', async () => {
    const backends = [
        {
            name: 'FileStore',
            setup: async () => {
                const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-mcp-v2-'));
                const filePath = join(dir, 'store.json');
                const limiter = new FixedWindowRateLimiter({ windowMs: 60_000 });
                return {
                    openStore: () => new FileHostedPairingStore({ filePath }),
                    openRateLimiter: () => limiter,
                    cleanup: () => rm(dir, { recursive: true, force: true }),
                };
            },
        },
        {
            name: 'PGlite',
            setup: async () => {
                const pg = new PGlite();
                await migrateHostedPairingPostgres(pg);
                return {
                    openStore: () => new PostgresHostedPairingStore({ sql: pg }),
                    openRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg, windowMs: 60_000, autoPrune: false }),
                    cleanup: () => pg.close(),
                };
            },
        },
    ];
    for (const backend of backends) {
        let now = 8_000_000;
        const harness = await backend.setup();
        try {
            const makeRoute = () =>
                createHostedPairingNextRoute({
                    getEnv: () => ({
                        NODE_ENV: 'production',
                        [HOSTED_PAIRING_ENABLED_ENV]: '1',
                        [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                        [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
                    }),
                    createDurableStore: () => harness.openStore(),
                    createRateLimiter: () => harness.openRateLimiter(),
                    now: () => now,
                });

            const transport = new StreamableHTTPClientTransport(
                new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
                {
                    fetch: async (input, init) => {
                        const url = typeof input === 'string' ? input : input.toString();
                        const headers = new Headers(init?.headers);
                        headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.155');
                        return makeRoute().handleRequest(new Request(url, { ...init, headers }));
                    },
                },
            );
            const client = new Client({ name: `v2-mcp-${backend.name}`, version: '1.0.0' });
            await client.connect(transport);
            try {
                // Phase 6: MCP resources & prompts + hosted_help work even before pairing.
                const resources = await client.listResources();
                assert.deepEqual(
                    resources.resources.map((r) => r.uri),
                    ['studio://playbook', 'studio://strudel', 'studio://hooks', 'studio://bench'],
                    backend.name,
                );
                const playbook = await client.readResource({ uri: 'studio://playbook' });
                assert.ok(playbook.contents.length === 1 && 'text' in playbook.contents[0] && playbook.contents[0].text.includes('hosted_take_wait'));

                const prompts = await client.listPrompts();
                assert.deepEqual(
                    prompts.prompts.map((p) => p.name),
                    ['perform_setlist', 'copilot_answer'],
                    backend.name,
                );
                const setlistPrompt = await client.getPrompt({ name: 'perform_setlist', arguments: { title: 'Sunrise' } });
                assert.ok(setlistPrompt.messages.length >= 1);

                const helpRes = await client.callTool({ name: 'hosted_help', arguments: {} });
                assert.equal(helpRes.isError, false, backend.name);
                const helpBody = helpRes.structuredContent as {
                    serverVersion: string;
                    rateCaps: { masterCeilingDbfs: number; performerScoreChangesPerBar: number };
                };
                assert.equal(helpBody.serverVersion, '0.3.0');
                assert.equal(helpBody.rateCaps.masterCeilingDbfs, -1);
                assert.equal(helpBody.rateCaps.performerScoreChangesPerBar, 1);

                // F-023: Pair request expires at 5 min, returning status:"expired", while the 15-min MCP session stays alive!
                const firstReq = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { scopes: ['read', 'draft', 'perform'], clientLabel: 'V2 IDE' },
                });
                assert.equal(firstReq.isError, false, backend.name);
                const firstReqBody = firstReq.structuredContent as { requestId: string; status: string; pollAfterMs?: number };
                assert.equal(firstReqBody.status, 'pending');
                assert.equal(typeof firstReqBody.pollAfterMs, 'number');

                now += 5 * 60_000 + 1_000; // 5m01s: pair request expired, MCP session still valid (15m TTL).
                const expiredPoll = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { requestId: firstReqBody.requestId },
                });
                assert.equal(expiredPoll.isError, false, backend.name);
                assert.equal((expiredPoll.structuredContent as { status: string }).status, 'expired');

                // Issue a fresh pair request on the SAME MCP session and approve it!
                const secondReq = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { scopes: ['read', 'draft', 'perform'], clientLabel: 'V2 IDE' },
                });
                assert.equal(secondReq.isError, false, backend.name);
                const secondReqId = (secondReq.structuredContent as { requestId: string }).requestId;

                const startRes = await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.155' },
                        body: JSON.stringify({ projectId: 'v2-mcp-proj', scopes: ['read', 'draft', 'perform'], snapshot: SNAPSHOT_REV3 }),
                    }),
                );
                const owner = ((await startRes.json()) as { ok: true; result: { sessionId: string; ownerToken: string } }).result;
                const ownerHeaders = { Origin: PROD_ORIGIN, Authorization: `Bearer ${owner.ownerToken}`, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.155' };

                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/pair-requests/${secondReqId}/decide`, {
                        method: 'POST',
                        headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.155' },
                        body: JSON.stringify({ decision: 'approve', sessionId: owner.sessionId, ownerToken: owner.ownerToken }),
                    }),
                );
                const pairedPoll = await client.callTool({
                    name: 'hosted_pair_request',
                    arguments: { requestId: secondReqId },
                });
                assert.equal((pairedPoll.structuredContent as { status: string }).status, 'approved');

                // F-026: Single-track draft acked as `applied` reports `applied: true` immediately!
                const prop1 = await client.callTool({
                    name: 'hosted_draft_propose',
                    arguments: {
                        requestId: 'f026-single',
                        trackId: 'bass',
                        baseRevision: 3,
                        source: 'note("e2 g2 a2 b2").s("triangle")',
                    },
                });
                assert.equal(prop1.isError, false);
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
                            snapshot: SNAPSHOT_REV3,
                            ack: { requestId: 'f026-single', status: 'staged' },
                        }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: SNAPSHOT_REV3,
                            ack: { requestId: 'f026-single', status: 'armed', targetBar: 9 },
                        }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: SNAPSHOT_REV3,
                            ack: { requestId: 'f026-single', status: 'applied', actualBar: 9 },
                        }),
                    }),
                );
                const f026Status = await client.callTool({
                    name: 'hosted_request_status',
                    arguments: { requestId: 'f026-single' },
                });
                assert.equal(f026Status.isError, false, backend.name);
                assert.equal((f026Status.structuredContent as { status: string }).status, 'applied');
                assert.equal((f026Status.structuredContent as { applied: boolean }).applied, true, `${backend.name}: F-026 applied must be true`);

                // Phase 4: hosted_take_wait returns immediately when condition already met, and hosted_slot_fill tracks lateMs!
                const snapBar12 = {
                    ...SNAPSHOT_REV3,
                    takeStatus: {
                        takeId: 'take-v2-1',
                        state: 'running',
                        bar: 12,
                        endBar: 64,
                        bpm: 128,
                        phrase: 2,
                        beatInBar: 1,
                        section: 'Intro',
                        recording: false,
                        elapsedSeconds: 20.6,
                        nextCues: [],
                        ledgerTail: [],
                        levels: { peakDbfs: -5.4, rmsDbfs: -11.8 },
                    },
                };
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapBar12 }),
                    }),
                );
                const waited = await client.callTool({
                    name: 'hosted_take_wait',
                    arguments: { untilBar: 12, timeoutMs: 2000 },
                });
                assert.equal(waited.isError, false, backend.name);
                assert.equal((waited.structuredContent as { satisfied: boolean; bar: number }).satisfied, true);
                assert.equal((waited.structuredContent as { bar: number }).bar, 12);

                const setlistProp = await client.callTool({
                    name: 'hosted_setlist_propose',
                    arguments: {
                        requestId: 'setlist-v2-1',
                        plan: {
                            version: 1,
                            name: 'V2 Slot Set',
                            endBar: 32,
                            cues: [
                                {
                                    id: 'slot-melody-17',
                                    bar: 17,
                                    label: 'Melody answer',
                                    kind: 'slot',
                                    trackId: 'melody',
                                    fillBy: 15,
                                    constraints: { key: 'E minor', maxGain: 0.8 },
                                },
                            ],
                        },
                    },
                });
                assert.equal(setlistProp.isError, false, backend.name);
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapBar12 }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapBar12, ack: { requestId: 'setlist-v2-1', status: 'staged' } }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapBar12, ack: { requestId: 'setlist-v2-1', status: 'applied' } }),
                    }),
                );

                const slotFill = await client.callTool({
                    name: 'hosted_slot_fill',
                    arguments: {
                        requestId: 'slot-fill-1',
                        setlistRequestId: 'setlist-v2-1',
                        slotId: 'slot-melody-17',
                        source: 'note("e4 g4 b4 d5").s("sine").gain(0.45)',
                    },
                });
                assert.equal(slotFill.isError, false, backend.name);
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({ snapshot: snapBar12 }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: snapBar12,
                            commandAck: { requestId: 'slot-fill-1', status: 'armed', targetBar: 17 },
                        }),
                    }),
                );
                await makeRoute().handleRequest(
                    new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: ownerHeaders,
                        body: JSON.stringify({
                            snapshot: snapBar12,
                            commandUpdate: { requestId: 'slot-fill-1', status: 'applied', actualBar: 17, lateMs: 14 },
                        }),
                    }),
                );
                const slotStatus = await client.callTool({
                    name: 'hosted_command_status',
                    arguments: { requestId: 'slot-fill-1' },
                });
                assert.equal((slotStatus.structuredContent as { status: string }).status, 'applied');
                assert.equal((slotStatus.structuredContent as { lateMs?: number }).lateMs, 14);
            } finally {
                await client.close();
            }
        } finally {
            await harness.cleanup();
        }
    }
});

test('DJB-003 / DJB-004 / DJB-005: hosted_help tool parity, explicit MCP JSON schemas, and room-scoped pair requests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-mcp-djb-'));
    const store = new FileHostedPairingStore({ filePath: join(dir, 'hosted-store.json') });
    const now = Date.UTC(2026, 6, 1, 15, 0, 0);
    const route = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'production',
            NETLIFY: 'true',
            [HOSTED_PAIRING_ENABLED_ENV]: '1',
            [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
        }),
        createDurableStore: () => store,
        createRateLimiter: () => new FixedWindowRateLimiter(),
        now: () => now,
    });

    const transport = new StreamableHTTPClientTransport(
        new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
        {
            fetch: async (input, init) => {
                const url = typeof input === 'string' ? input : input.toString();
                const headers = new Headers(init?.headers);
                headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.99');
                return await route.handleRequest(new Request(url, { ...init, headers }));
            },
        },
    );
    const client = new Client({ name: 'djb-phase1-check', version: '1.0.0' });
    await client.connect(transport);
    try {
        // DJB-003: hosted_help tools must match tools/list 1-to-1.
        const listed = (await client.listTools()).tools;
        const listedNames = listed.map((t) => t.name).sort();
        const helpOut = await client.callTool({ name: 'hosted_help', arguments: {} });
        assert.equal(helpOut.isError, false);
        const helpTools = (helpOut.structuredContent as { tools: Array<{ name: string }> }).tools.map((t) => t.name).sort();
        assert.deepEqual(helpTools, listedNames, 'hosted_help tool catalog must match tools/list exactly');

        // An AI that takes its sounds from the search writes five stems without inventing a name.
        const search = async (args: Record<string, unknown>) => client.callTool({ name: 'hosted_sound_search', arguments: args });
        const wishes = { drums: 'jungle break', bass: 'dark synth bass', melody: 'japanese', voice: 'coro', fx: 'riser' };
        const stems = await Promise.all(Object.entries(wishes).map(async ([stem, query]) => {
            const found = await search({ query, limit: 3 });
            assert.equal(found.isError, false);
            const { sounds } = found.structuredContent as { sounds: Array<{ name: string; example: string }> };
            assert.ok(sounds.length > 0, query);
            return `  // ${stem.toUpperCase()}\n  ${sounds[0].example}`;
        }));
        assert.deepEqual(checkCodeScore(`stack(\n${stems.join(',\n')}\n)`), []);
        // And one that asks for a style gets its rules and a model it can play right away.
        const guide = async (style?: string) => (await client.callTool({ name: 'hosted_style_guide', arguments: style === undefined ? {} : { style } }));
        const bossa = (await guide('bossa nova')).structuredContent as { bpm: number; rhythm: string; example: Record<string, string> };
        assert.equal(bossa.bpm, 132);
        assert.match(bossa.rhythm, /clave/);
        assert.deepEqual(checkCodeScore(`stack(\n${Object.entries(bossa.example).map(([stem, code]) => `  // ${stem.toUpperCase()}\n  ${code}`).join(',\n')}\n)`), []);
        assert.ok(((await guide()).structuredContent as { styles: unknown[] }).styles.length > 55);
        assert.equal((await guide('x'.repeat(81))).isError, true);
        assert.equal((await search({ type: 'kazoo' })).isError, true);
        assert.equal((await search({ query: 'x'.repeat(81) })).isError, true);

        // DJB-004: Complex object inputs must publish explicit schemas, not bare { type: "object" }.
        const byName = new Map(listed.map((t) => [t.name, t.inputSchema as { properties?: Record<string, Record<string, unknown>> }]));
        const hasStructuredSchema = (node: Record<string, unknown> | undefined) =>
            Boolean(node && (node.properties || node.oneOf));
        assert.ok(hasStructuredSchema(byName.get('hosted_lane_propose')?.properties?.plan), 'hosted_lane_propose.plan');
        assert.ok(hasStructuredSchema(byName.get('hosted_dj_propose_set')?.properties?.plan), 'hosted_dj_propose_set.plan');
        assert.ok(hasStructuredSchema(byName.get('hosted_setlist_propose')?.properties?.plan), 'hosted_setlist_propose.plan');
        assert.ok(
            hasStructuredSchema((byName.get('hosted_cue_arm')?.properties?.operations as { items?: Record<string, unknown> } | undefined)?.items),
            'hosted_cue_arm.operations[]',
        );
        assert.ok(
            hasStructuredSchema((byName.get('hosted_perform')?.properties?.operations as { items?: Record<string, unknown> } | undefined)?.items),
            'hosted_perform.operations[]',
        );
        assert.ok(
            hasStructuredSchema((byName.get('hosted_perform')?.properties?.ramps as { items?: Record<string, unknown> } | undefined)?.items),
            'hosted_perform.ramps[]',
        );
        assert.ok(
            hasStructuredSchema((byName.get('hosted_perform')?.properties?.moves as { items?: Record<string, unknown> } | undefined)?.items),
            'hosted_perform.moves[]',
        );
        assert.ok(
            hasStructuredSchema((byName.get('hosted_rehearse')?.properties?.sections as { items?: Record<string, unknown> } | undefined)?.items),
            'hosted_rehearse.sections[]',
        );

        // DJB-005: Room-scoped pair requests are only visible to owners polling the matching room.
        const scopedReq = await client.callTool({
            name: 'hosted_pair_request',
            arguments: { clientLabel: 'Antigravity', room: 'dj-room-alpha', requestId: 'room-scoped-1' },
        });
        assert.equal(scopedReq.isError, false);
        assert.equal((scopedReq.structuredContent as { room?: string }).room, 'dj-room-alpha');

        const pollOwner = async (body?: Record<string, unknown>) => {
            const res = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/owner/pair-requests`, {
                    method: 'POST',
                    headers: {
                        Origin: PROD_ORIGIN,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.99',
                    },
                    body: JSON.stringify(body ?? {}),
                }),
            );
            assert.equal(res.status, 200);
            return ((await res.json()) as { ok: true; result: { requests: Array<{ requestId: string; room?: string }> } }).result.requests;
        };

        assert.equal((await pollOwner({})).length, 0, 'un-roomed browser must not see room-scoped request');
        assert.equal((await pollOwner({ room: 'dj-room-beta' })).length, 0, 'other room must not see dj-room-alpha request');
        const matched = await pollOwner({ room: 'dj-room-alpha' });
        assert.equal(matched.length, 1);
        assert.equal(matched[0].requestId, 'room-scoped-1');
        assert.equal(matched[0].room, 'dj-room-alpha');

        // v1.3 Room Presence: after polling dj-room-alpha, browserConnected is true for dj-room-alpha and false for an unpolled room.
        const presenceAlpha = await client.callTool({
            name: 'hosted_pair_request',
            arguments: { requestId: 'room-scoped-1', room: 'dj-room-alpha' },
        });
        assert.equal(presenceAlpha.isError, false);
        assert.equal((presenceAlpha.structuredContent as { browserConnected?: boolean }).browserConnected, true);
        assert.equal(typeof (presenceAlpha.structuredContent as { lastBrowserSyncAgoMs?: number }).lastBrowserSyncAgoMs, 'number');

        const presenceUnopened = await client.callTool({
            name: 'hosted_pair_request',
            arguments: { clientLabel: 'Antigravity', room: 'dj-room-unopened', requestId: 'room-scoped-2' },
        });
        assert.equal(presenceUnopened.isError, false);
        assert.equal((presenceUnopened.structuredContent as { browserConnected?: boolean }).browserConnected, false);
        assert.equal((presenceUnopened.structuredContent as { lastBrowserSyncAgoMs?: number | null }).lastBrowserSyncAgoMs, null);
    } finally {
        await client.close();
        await rm(dir, { recursive: true, force: true });
    }
});

test('v1.3 Live DJ Zero-Friction MCP: pre-take hosted_rehearse (read scope), batched hosted_perform moves[] + macro shortcuts, and multi-command owner sync (maxCommands=8)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-mcp-v13-'));
    const store = new FileHostedPairingStore({ filePath: join(dir, 'hosted-store.json') });
    let now = Date.UTC(2026, 11, 27, 9, 0, 0);
    const route = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'production',
            NETLIFY: 'true',
            [HOSTED_PAIRING_ENABLED_ENV]: '1',
            [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
        }),
        createDurableStore: () => store,
        createRateLimiter: () => new FixedWindowRateLimiter(),
        now: () => now,
    });

    const ownerJson = async <T>(path: string, body: unknown, token?: string) => {
        const res = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}${path}`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '198.51.100.42',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify(body),
            }),
        );
        return { status: res.status, payload: (await res.json()) as { ok: true; result: T } };
    };

    const transport = new StreamableHTTPClientTransport(
        new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
        {
            fetch: async (input, init) => {
                const url = typeof input === 'string' ? input : input.toString();
                const headers = new Headers(init?.headers);
                headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.42');
                return await route.handleRequest(new Request(url, { ...init, headers }));
            },
        },
    );
    const client = new Client({ name: 'v13-batch-dj-client', version: '1.3.0' });
    await client.connect(transport);

    try {
        // 1. Start a read+draft ONLY session (Performer control NOT active yet) and verify hosted_rehearse works!
        const startedRead = (await ownerJson<HostedStartPairingResult>('/pair/start', {
            projectId: 'v13-room',
            scopes: ['read', 'draft'],
            snapshot: SNAPSHOT_REV3,
        })).payload.result;

        const redeemedRead = await client.callTool({
            name: 'hosted_pair_redeem',
            arguments: { code: startedRead.code },
        });
        assert.equal(redeemedRead.isError, false);

        // Non-blocking hosted_rehearse (waitMs: 0) succeeds under read+draft scope without Performer control!
        const rehQueued = await client.callTool({
            name: 'hosted_rehearse',
            arguments: {
                requestId: 'reh-pre-1',
                waitMs: 0,
                sections: [
                    { bar: 1, label: 'Intro', source: 'stack(\n // drums\n s("bd*4").gain(0.75),\n // bass\n note("f1 c2").s("sawtooth").lpf(220).gain(0.65)\n)' },
                    { bar: 17, label: 'Drop', source: 'stack(\n // drums\n s("bd*4, ~ cp ~ cp").gain(0.82),\n // bass\n note("f1 f1 ab1 c2").s("sawtooth").lpf(340).gain(0.72)\n)' },
                ],
            },
        });
        assert.equal(rehQueued.isError, false);
        assert.equal((rehQueued.structuredContent as { status: string }).status, 'pending');

        // Browser sync delivers the rehearse command even without perform/control scope, then publishes rehearsal sections.
        const syncReh1 = (await ownerJson<HostedSyncResult>(`/owner/${startedRead.sessionId}/sync`, {
            snapshot: SNAPSHOT_REV3,
            maxCommands: 8,
        }, startedRead.ownerToken)).payload.result;
        assert.equal(syncReh1.command?.requestId, 'reh-pre-1');
        assert.equal(syncReh1.commands?.length, 1);

        const rehearsedTakeStatus = {
            takeId: '',
            state: 'idle' as const,
            bar: 0,
            endBar: 64,
            bpm: 124,
            phrase: 1,
            beatInBar: 1,
            section: 'Idle',
            recording: false,
            elapsedSeconds: 0,
            hearing: {
                seconds: 8,
                key: 'F minor',
                mix: { loudness: -11.4, peak: -1.3, low: -14.2, mid: -15.0, high: -21.0, crestFactorDb: 9.8 },
                stems: {
                    drums: { loudness: -13.5, peak: -2.1, low: -15.1, mid: -17.2, high: -22.0, clear: 88, crestFactorDb: 11.4 },
                    bass: { loudness: -14.8, peak: -4.2, low: -15.4, mid: -24.0, high: -38.0, clear: 79, pumpingDb: 6.4, crestFactorDb: 8.9 },
                },
                dropouts: 0,
                notes: [],
                lowEndClash: false,
                fohHints: [],
            },
            rehearsals: [
                {
                    requestId: 'reh-pre-1',
                    bar: 1,
                    problems: [],
                    notes: [],
                    key: 'F minor',
                    mix: { loudness: -11.2, peak: -1.2, low: -14.0, mid: -15.2, high: -21.4 },
                    stems: {
                        drums: { loudness: -13.4, peak: -2.0, low: -15.0, mid: -17.0, high: -22.0 },
                        bass: { loudness: -14.6, peak: -4.0, low: -15.2, mid: -24.0, high: -38.0 },
                    },
                    sections: [
                        { bar: 1, label: 'Intro', loudness: -13.1, peak: -1.8, deltaLufs: null, key: 'F minor', stemLufs: { drums: -14.5, bass: -16.2 }, problems: [], notes: [] },
                        { bar: 17, label: 'Drop', loudness: -11.2, peak: -1.2, deltaLufs: 1.9, key: 'F minor', stemLufs: { drums: -13.4, bass: -14.6 }, problems: [], notes: [] },
                    ],
                },
            ],
            nextCues: [],
            ledgerTail: [],
            levels: null,
        };

        await ownerJson<HostedSyncResult>(`/owner/${startedRead.sessionId}/sync`, {
            snapshot: { ...SNAPSHOT_REV3, takeStatus: rehearsedTakeStatus },
            commandAcks: [{ requestId: 'reh-pre-1', status: 'scheduled' }],
            commandUpdates: [{ requestId: 'reh-pre-1', status: 'completed' }],
            maxCommands: 8,
        }, startedRead.ownerToken);

        const tsOut = await client.callTool({ name: 'hosted_take_status', arguments: {} });
        assert.equal(tsOut.isError, false);
        const tsData = tsOut.structuredContent as {
            hearing?: { lowEndClash?: boolean; stems?: { bass?: { pumpingDb?: number } } };
            rehearsals?: Array<{ requestId: string; sections?: Array<{ label: string; deltaLufs: number | null }> }>;
        };
        assert.equal(tsData.hearing?.lowEndClash, false);
        assert.equal(tsData.hearing?.stems?.bass?.pumpingDb, 6.4);
        assert.equal(tsData.rehearsals?.[0]?.sections?.length, 2);
        assert.equal(tsData.rehearsals?.[0]?.sections?.[1]?.deltaLufs, 1.9);

        // 2. Now pair a fresh MCP client with Performer mode (`control` scope) and test batched `moves[]` + `macro` + multi-command sync!
        const transport2 = new StreamableHTTPClientTransport(
            new URL(`https://strudelai.netlify.app${PREFIX}/mcp`),
            {
                fetch: async (input, init) => {
                    const url = typeof input === 'string' ? input : input.toString();
                    const headers = new Headers(init?.headers);
                    headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.43');
                    return await route.handleRequest(new Request(url, { ...init, headers }));
                },
            },
        );
        const perfClient = new Client({ name: 'v13-performer', version: '1.3.0' });
        await perfClient.connect(transport2);
        try {
            const ownerPerf = (await ownerJson<HostedStartPairingResult>('/pair/start', {
                projectId: 'v13-perf-room',
                scopes: ['read', 'draft', 'perform'],
                snapshot: {
                    ...SNAPSHOT_REV3,
                    takeStatus: {
                        ...rehearsedTakeStatus,
                        takeId: 'take-v13-1',
                        state: 'running',
                        bar: 4,
                    },
                },
            })).payload.result;

            const pairReq = await perfClient.callTool({
                name: 'hosted_pair_request',
                arguments: { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 15, requestId: 'perf-pair-v13' },
            });
            assert.equal(pairReq.isError, false);

            const decided = await ownerJson(`/owner/pair-requests/perf-pair-v13/decide`, {
                decision: 'approve',
                sessionId: ownerPerf.sessionId,
                ownerToken: ownerPerf.ownerToken,
                grantControl: true,
                performerMinutes: 15,
            });
            assert.equal(decided.status, 200);

            // Submit 3 separate Performer commands rapidly (1 batched transition arc with 4 moves, 1 macro shortcut, 1 tempo glide)
            const batchArc = await perfClient.callTool({
                name: 'hosted_perform',
                arguments: {
                    requestId: 'arc-batch-1',
                    label: '16-Bar Transition Arc',
                    moves: [
                        { targetBar: 13, macro: 'master_lpf_riser_4b' },
                        { targetBar: 16, macro: 'dub_echo_throw' },
                        { targetBar: 16, macro: 'pre_drop_cut_2b' },
                        {
                            targetBar: 17,
                            label: 'Drop Score',
                            source: 'stack(\n // drums\n s("bd*4, ~ cp ~ cp").gain(0.84),\n // bass\n note("f1 f1 ab1 c2").s("sawtooth").lpf(360).gain(0.74)\n)',
                        },
                    ],
                },
            });
            assert.equal(batchArc.isError, false);

            // Second score change on Bar 17 must be rejected by per-bar rate cap!
            const duplicateBar17 = await perfClient.callTool({
                name: 'hosted_perform',
                arguments: {
                    requestId: 'dup-bar17',
                    targetBar: 17,
                    source: 'stack(\n // drums\n s("bd*4").gain(0.8)\n)',
                },
            });
            assert.equal(duplicateBar17.isError, true);
            assert.equal((duplicateBar17.structuredContent as { error: { code: string } }).error.code, 'rate_cap_exceeded');

            now += 10;
            const macroCmd = await perfClient.callTool({
                name: 'hosted_perform',
                arguments: { requestId: 'macro-24', targetBar: 24, macro: 'drum_stutter_fill_2b' },
            });
            assert.equal(macroCmd.isError, false);

            now += 10;
            const glideCmd = await perfClient.callTool({
                name: 'hosted_perform',
                arguments: { requestId: 'glide-25', targetBar: 25, bpm: 126, bpmBars: 4 },
            });
            assert.equal(glideCmd.isError, false);

            // Single owner sync with maxCommands: 8 receives ALL THREE commands in one round-trip!
            const multiSync = (await ownerJson<HostedSyncResult>(`/owner/${ownerPerf.sessionId}/sync`, {
                snapshot: {
                    ...SNAPSHOT_REV3,
                    takeStatus: { ...rehearsedTakeStatus, takeId: 'take-v13-1', state: 'running', bar: 5 },
                },
                maxCommands: 8,
            }, ownerPerf.ownerToken)).payload.result;
            assert.equal(multiSync.commands?.length, 3);
            assert.deepEqual(multiSync.commands?.map((c) => c.requestId), ['arc-batch-1', 'macro-24', 'glide-25']);

            // Browser acknowledges all 3 commands in one single sync call via commandAcks[]!
            const ackAll = (await ownerJson<HostedSyncResult>(`/owner/${ownerPerf.sessionId}/sync`, {
                snapshot: {
                    ...SNAPSHOT_REV3,
                    takeStatus: { ...rehearsedTakeStatus, takeId: 'take-v13-1', state: 'running', bar: 5 },
                },
                maxCommands: 8,
                commandAcks: [
                    { requestId: 'arc-batch-1', status: 'armed', targetBar: 13 },
                    { requestId: 'macro-24', status: 'armed', targetBar: 24 },
                    { requestId: 'glide-25', status: 'armed', targetBar: 25 },
                ],
            }, ownerPerf.ownerToken)).payload.result;
            assert.equal(ackAll.commandAckResults?.length, 3);
            assert.ok(ackAll.commandAckResults?.every((r) => r.accepted === true));
        } finally {
            await perfClient.close();
        }
    } finally {
        await client.close();
        await rm(dir, { recursive: true, force: true });
    }
});


