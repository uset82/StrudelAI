import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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
