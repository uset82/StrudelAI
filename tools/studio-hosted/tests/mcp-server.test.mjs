// Tests for the MCP stdio server against the simulated hosted server.
// The harness in mcp-harness.mjs speaks newline-delimited JSON-RPC 2.0 like an IDE would.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { FIXTURE, TEST_READONLY_TOKEN, TEST_SESSION, TEST_TOKEN, makeClient, withMock } from './helpers.mjs';
import { handshake, MCP_SERVER_PATH, startMcp } from './mcp-harness.mjs';

const DRAFT = { requestId: 'mcp-1', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };

test('handshake, tool listing and annotations', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            const init = await handshake(mcp);
            assert.equal(init.serverInfo.name, 'strudel-studio-hosted');
            assert.equal(init.protocolVersion, '2024-11-05');
            assert.match(init.instructions, /no applied status/);
            assert.match(init.instructions, /pending and staged never mean applied/);

            const tools = await mcp.request('tools/list');
            const names = tools.result.tools.map((tool) => tool.name);
            assert.deepEqual(names, ['hosted_project_read', 'hosted_bass_read', 'hosted_draft_propose', 'hosted_request_status']);
            const byName = Object.fromEntries(tools.result.tools.map((tool) => [tool.name, tool]));
            assert.equal(byName.hosted_bass_read.annotations.readOnlyHint, true);
            assert.equal(byName.hosted_draft_propose.annotations.readOnlyHint, false);
            assert.match(byName.hosted_request_status.description, /no applied status/);
            assert.deepEqual(byName.hosted_draft_propose.inputSchema.required, ['requestId', 'trackId', 'baseRevision', 'source']);
        } finally {
            await mcp.stop();
        }
    });
});

test('reads the project and the bass track (text tracks) through MCP tools', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const project = await mcp.request('tools/call', { name: 'hosted_project_read', arguments: {} });
            assert.equal(project.result.isError, false);
            assert.equal(project.result.structuredContent.revision, 3);
            assert.equal(typeof project.result.structuredContent.tracks.bass, 'string');
            const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.deepEqual(bass.result.structuredContent, { revision: 3, trackId: 'bass', source: FIXTURE.bass });
        } finally {
            await mcp.stop();
        }
    });
});

test('proposes a draft and tracks it: pending and staged never mean applied, the revision does', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const proposed = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(proposed.result.isError, false);
            assert.equal(proposed.result.structuredContent.status, 'pending');
            assert.equal('applied' in proposed.result.structuredContent, false);

            let status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'pending');
            assert.equal(status.result.structuredContent.applied, false);

            await mock.control({ action: 'advance', requestId: 'mcp-1', to: 'staged' });
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'staged');
            assert.equal(status.result.structuredContent.applied, false, 'staged never means applied');

            await mock.control({ action: 'apply', requestId: 'mcp-1' });
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'staged', 'no applied status exists');
            assert.equal(status.result.structuredContent.revision, 4);
            assert.equal(status.result.structuredContent.applied, true);
        } finally {
            await mcp.stop();
        }
    });
});

test('HTTP and MCP propose the SAME draft: the requestId makes it an idempotent replay', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const httpProposed = await makeClient(mock).proposeDraft(DRAFT);
            assert.equal(httpProposed.status, 'pending');

            const mcpProposed = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(mcpProposed.result.isError, false);
            const view = mcpProposed.result.structuredContent;
            assert.equal(view.replay, true);
            assert.equal(view.requestId, DRAFT.requestId);
            assert.equal(view.status, 'pending');
        } finally {
            await mcp.stop();
        }
    });
});

test('a stale baseRevision surfaces as an isError tool result with code revision_conflict', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const reply = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: { ...DRAFT, requestId: 'mcp-stale', baseRevision: 2 } });
            assert.equal(reply.result.isError, true);
            assert.equal(reply.result.structuredContent.ok, false);
            assert.equal(reply.result.structuredContent.error.code, 'revision_conflict');
            assert.equal(reply.result.structuredContent.error.currentRevision, 3);
        } finally {
            await mcp.stop();
        }
    });
});

test('a wrong token flows through MCP as unauthorized; a read-only token as insufficient_scope', async () => {
    await withMock(async (mock) => {
        const unauthorized = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: 'wrong-token' } });
        try {
            await handshake(unauthorized);
            const reply = await unauthorized.request('tools/call', { name: 'hosted_project_read', arguments: {} });
            assert.equal(reply.result.isError, true);
            assert.equal(reply.result.structuredContent.error.code, 'unauthorized');
        } finally {
            await unauthorized.stop();
        }

        const readonly = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_READONLY_TOKEN } });
        try {
            await handshake(readonly);
            const bass = await readonly.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(bass.result.isError, false, 'read-only tokens keep read access');
            const propose = await readonly.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(propose.result.isError, true);
            assert.equal(propose.result.structuredContent.error.code, 'insufficient_scope');
        } finally {
            await readonly.stop();
        }
    });
});

test('killing the MCP server disconnects the stream: later requests fail instead of hanging', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        await handshake(mcp);
        await mcp.stop();
        await assert.rejects(
            mcp.request('tools/list', undefined, 1500),
            /closed|timeout|exited/,
        );
    });
});

test('protocol errors: malformed JSON, unknown method and unknown tool', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);

            const parseWaiter = mcp.nextMessage();
            mcp.raw('{not-json');
            const parseError = await parseWaiter;
            assert.equal(parseError.error.code, -32700);

            const unknownMethod = await mcp.request('some/unknown/method');
            assert.equal(unknownMethod.error.code, -32601);

            const unknownTool = await mcp.request('tools/call', { name: 'not_a_tool', arguments: {} });
            assert.equal(unknownTool.error.code, -32602);

            // The server must still be healthy after all of the above.
            const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(bass.result.structuredContent.source, FIXTURE.bass);
        } finally {
            await mcp.stop();
        }
    });
});

test('missing configuration exits with code 2 and a clear message', () => {
    const result = spawnSync(process.execPath, [MCP_SERVER_PATH], {
        env: { ...process.env, STUDIO_HOSTED_BASE_URL: '', STUDIO_HOSTED_SESSION: '', STUDIO_HOSTED_TOKEN: '' },
        encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /STUDIO_HOSTED_TOKEN/);
});
