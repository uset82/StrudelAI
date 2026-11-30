// Tests for the MCP stdio server against the simulated hosted server.
// The harness in mcp-harness.mjs speaks newline-delimited JSON-RPC 2.0 like an IDE would.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { API_PREFIX } from '../contract.mjs';
import { FIXTURE, makeBrowser, withMock } from './helpers.mjs';
import { handshake, MCP_SERVER_PATH, startMcp } from './mcp-harness.mjs';

const DRAFT = { requestId: 'mcp-1', trackId: 'bass', baseRevision: FIXTURE.revision, source: 'note("e2 e2 g2 b2").s("triangle")' };

// Raw redeem so tests can hold a token without routing it through the client
// (the client itself never exposes it).
async function rawRedeem(mock, browser) {
    const started = await browser.start();
    assert.equal(started.ok, true);
    const response = await fetch(`${mock.url}${API_PREFIX}/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: started.body.result.code }),
    });
    const body = await response.json();
    assert.equal(body.ok, true);
    return body.result;
}

test('handshake exposes seven tools with pairing-first instructions', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            const init = await handshake(mcp);
            assert.equal(init.serverInfo.name, 'strudel-studio-hosted');
            assert.match(init.instructions, /hosted_pair_redeem/);
            assert.match(init.instructions, /no applied status/);
            assert.match(init.instructions, /null for requestIds/);
            assert.match(init.instructions, /hosted_transport/);

            const tools = await mcp.request('tools/list');
            const names = tools.result.tools.map((tool) => tool.name);
            assert.deepEqual(names, ['hosted_pair_redeem', 'hosted_project_read', 'hosted_bass_read', 'hosted_draft_propose', 'hosted_request_status', 'hosted_transport', 'hosted_command_status']);
            const byName = Object.fromEntries(tools.result.tools.map((tool) => [tool.name, tool]));
            assert.deepEqual(byName.hosted_pair_redeem.inputSchema.required, ['code']);
            assert.equal(byName.hosted_bass_read.annotations.readOnlyHint, true);
            assert.equal(byName.hosted_draft_propose.annotations.readOnlyHint, false);
            assert.match(byName.hosted_request_status.description, /null for requestIds/);
            assert.deepEqual(byName.hosted_transport.inputSchema.required, ['action']);
            assert.deepEqual(byName.hosted_transport.inputSchema.properties.action.enum, ['start', 'stop']);
            assert.equal(byName.hosted_transport.annotations.readOnlyHint, false);
            assert.equal(byName.hosted_command_status.annotations.readOnlyHint, true);
            assert.deepEqual(byName.hosted_command_status.inputSchema.required, ['requestId']);
        } finally {
            await mcp.stop();
        }
    });
});

test('unpaired tools fail with not_paired; redeem unlocks the rest without ever showing the token', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const started = await browser.start();
        assert.equal(started.ok, true);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const locked = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(locked.result.isError, true);
            assert.equal(locked.result.structuredContent.error.code, 'not_paired');

            const redeemed = await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
            assert.equal(redeemed.result.isError, false);
            const pairing = redeemed.result.structuredContent;
            assert.equal(typeof pairing.sessionId, 'string');
            assert.deepEqual(pairing.scopes, ['read', 'draft']);
            assert.equal(typeof pairing.expiresAt, 'number');
            assert.equal('token' in pairing, false, 'the client token never leaves process memory');

            const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(bass.result.isError, false);
            assert.deepEqual(bass.result.structuredContent, { revision: FIXTURE.revision, trackId: 'bass', source: FIXTURE.tracks.bass });

            const replay = await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
            assert.equal(replay.result.isError, true);
            assert.equal(replay.result.structuredContent.error.code, 'invalid_pair_code', 'the code was single-use');
        } finally {
            await mcp.stop();
        }
    });
});

test('proposes a draft and derives application from the recorded proposal, revision and track', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start();
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });

            const proposed = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(proposed.result.isError, false);
            assert.deepEqual(Object.keys(proposed.result.structuredContent).sort(), ['expiresAt', 'requestId', 'status']);
            assert.equal(proposed.result.structuredContent.status, 'pending');

            let status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'pending');
            assert.equal(status.result.structuredContent.applied, false);

            await browser.sync(); // deliver
            await browser.sync({ ack: { requestId: 'mcp-1', status: 'staged' } });
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'staged');
            assert.equal(status.result.structuredContent.applied, false, 'staged never means applied');

            await browser.publish({ bass: DRAFT.source }, FIXTURE.revision + 1);
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'staged');
            assert.equal(status.result.structuredContent.revision, FIXTURE.revision + 1);
            assert.equal(status.result.structuredContent.applied, true);

            const foreign = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'never-proposed' } });
            assert.equal(foreign.result.isError, false);
            assert.deepEqual(foreign.result.structuredContent.applied, null, 'unknown proposals never guess');
        } finally {
            await mcp.stop();
        }
    });
});

test('perform transport: optional requestId is generated and status follows the browser ack', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start({ scopes: ['read', 'draft', 'perform'] });
            assert.equal(started.ok, true);
            const redeemed = await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
            assert.equal(redeemed.result.isError, false);

            const queued = await mcp.request('tools/call', { name: 'hosted_transport', arguments: { action: 'start' } });
            assert.equal(queued.result.isError, false);
            const receipt = queued.result.structuredContent;
            assert.equal(receipt.status, 'pending');
            assert.equal(typeof receipt.requestId, 'string');
            assert.match(receipt.requestId, /^[A-Za-z0-9_-]{1,80}$/, 'an omitted requestId is generated');
            assert.equal('token' in receipt, false);

            let status = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: receipt.requestId } });
            assert.equal(status.result.isError, false);
            assert.equal(status.result.structuredContent.status, 'pending');

            const delivered = await browser.sync();
            assert.equal(delivered.body.result.command.requestId, receipt.requestId);
            await browser.sync({ commandAck: { requestId: receipt.requestId, status: 'scheduled' } });
            status = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: receipt.requestId } });
            assert.equal(status.result.structuredContent.status, 'scheduled');

            const stop = await mcp.request('tools/call', { name: 'hosted_transport', arguments: { action: 'stop', requestId: 'mcp-stop-1' } });
            assert.equal(stop.result.isError, false);
            assert.equal(stop.result.structuredContent.requestId, 'mcp-stop-1');
            await browser.sync();
            await browser.sync({ commandAck: { requestId: 'mcp-stop-1', status: 'rejected', reason: 'user_action_required' } });
            const rejected = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: 'mcp-stop-1' } });
            assert.equal(rejected.result.structuredContent.status, 'rejected');
            assert.equal(rejected.result.structuredContent.reason, 'user_action_required');

            const foreign = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: 'never-command' } });
            assert.equal(foreign.result.isError, true);
            assert.equal(foreign.result.structuredContent.error.code, 'request_not_found');
        } finally {
            await mcp.stop();
        }
    });
});

test('hosted_transport without the perform scope returns insufficient_scope', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start({ scopes: ['read', 'draft'] });
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
            const denied = await mcp.request('tools/call', { name: 'hosted_transport', arguments: { action: 'start' } });
            assert.equal(denied.result.isError, true);
            assert.equal(denied.result.structuredContent.error.code, 'insufficient_scope');
            const status = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: 'whatever' } });
            assert.equal(status.result.isError, true);
            assert.equal(status.result.structuredContent.error.code, 'insufficient_scope');
        } finally {
            await mcp.stop();
        }
    });
});

test('a second MCP process that never proposed the draft reports applied:null', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIdeClient(mock, browser);
        await client.proposeDraft(DRAFT);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start();
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
            const status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: DRAFT.requestId } });
            assert.equal(status.result.isError, false);
            assert.deepEqual(status.result.structuredContent.applied, null);
        } finally {
            await mcp.stop();
        }
    });
});

test('an injected token (env for tests) skips redeem and works directly', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { sessionId, token } = await rawRedeem(mock, browser);
        const mcp = startMcp({
            args: ['--base-url', mock.url],
            env: { STUDIO_HOSTED_SESSION: sessionId, STUDIO_HOSTED_TOKEN: token },
        });
        try {
            await handshake(mcp);
            const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(bass.result.isError, false, 'the env token path stays available for tests');
            assert.deepEqual(bass.result.structuredContent.source, FIXTURE.tracks.bass);
        } finally {
            await mcp.stop();
        }
    });
});

test('conflicts and revoked sessions surface as typed isError tool results', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start();
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });

            const stale = await mcp.request('tools/call', {
                name: 'hosted_draft_propose',
                arguments: { ...DRAFT, requestId: 'mcp-stale', baseRevision: FIXTURE.revision - 1 },
            });
            assert.equal(stale.result.isError, true);
            assert.equal(stale.result.structuredContent.error.code, 'revision_conflict');

            await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            const second = await mcp.request('tools/call', {
                name: 'hosted_draft_propose',
                arguments: { ...DRAFT, requestId: 'mcp-2', source: 'note("d2 d2").s("triangle")' },
            });
            assert.equal(second.result.isError, true);
            assert.equal(second.result.structuredContent.error.code, 'draft_pending');

            await browser.revoke();
            const after = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.equal(after.result.isError, true);
            assert.equal(after.result.structuredContent.error.code, 'unauthorized');
        } finally {
            await mcp.stop();
        }
    });
});

test('killing the MCP server disconnects the stream: later requests fail instead of hanging', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        await handshake(mcp);
        await mcp.stop();
        await assert.rejects(mcp.request('tools/list', undefined, 1500), /closed|timeout|exited/);
    });
});

test('protocol errors: malformed JSON, unknown method and unknown tool', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url] });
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
            const tools = await mcp.request('tools/list');
            assert.equal(tools.result.tools.length, 7);
        } finally {
            await mcp.stop();
        }
    });
});

test('missing baseUrl exits with code 2 and a clear message', () => {
    const result = spawnSync(process.execPath, [MCP_SERVER_PATH], {
        env: { ...process.env, STUDIO_HOSTED_BASE_URL: '', STUDIO_HOSTED_SESSION: '', STUDIO_HOSTED_TOKEN: '' },
        encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /STUDIO_HOSTED_BASE_URL/);
});

test('--token on the command line is rejected with a clear message', () => {
    const result = spawnSync(process.execPath, [MCP_SERVER_PATH, '--base-url', 'http://127.0.0.1:1', '--token', 'placeholder-not-a-real-token'], {
        env: { ...process.env, STUDIO_HOSTED_TOKEN: '' },
        encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--token/);
    assert.match(result.stderr, /STUDIO_HOSTED_TOKEN/);
    assert.match(result.stderr, /hosted_pair_redeem/);
});

test('a non-loopback http baseUrl is rejected at startup', () => {
    const result = spawnSync(process.execPath, [MCP_SERVER_PATH, '--base-url', 'http://10.1.2.3:8000'], {
        env: { ...process.env, STUDIO_HOSTED_BASE_URL: '', STUDIO_HOSTED_SESSION: '', STUDIO_HOSTED_TOKEN: '' },
        encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /https:\/\/ or loopback/);
});

// Local helper to avoid a circular import with helpers.mjs (pairIde builds clients).
async function pairIdeClient(mock, browser) {
    const { StudioHostedHttpClient } = await import('../http-client.mjs');
    const started = await browser.start();
    assert.equal(started.ok, true);
    const client = new StudioHostedHttpClient({ baseUrl: mock.url, timeoutMs: 1500 });
    const pairing = await client.redeem(started.body.result.code);
    return { client, pairing };
}
