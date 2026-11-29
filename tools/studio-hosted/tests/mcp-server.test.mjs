// Tests for the MCP stdio server against the simulated hosted server.
// The harness speaks newline-delimited JSON-RPC 2.0 exactly like an IDE would.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { FIXTURE, TEST_SESSION, TEST_TOKEN, makeClient, withMock } from './helpers.mjs';

const MCP_SERVER_PATH = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));
const DRAFT = { requestId: 'mcp-1', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };

function startMcp({ env = {}, args = [] } = {}) {
    const child = spawn(process.execPath, [MCP_SERVER_PATH, ...args], {
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const pending = new Map();
    const wildcardWaiters = [];
    let nextId = 1;
    let exited = false;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
        stderr += chunk;
    });
    const exitedPromise = new Promise((resolve) => child.once('exit', (code) => {
        exited = true;
        for (const entry of pending.values()) entry.reject(new Error(`mcp exited (${code})`));
        pending.clear();
        resolve(code);
    }));
    createInterface({ input: child.stdout, terminal: false }).on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return;
        }
        const entry = pending.get(message.id);
        if (entry) {
            pending.delete(message.id);
            entry.resolve(message);
            return;
        }
        const waiter = wildcardWaiters.shift();
        if (waiter) waiter(message);
    });
    return {
        child,
        stderr,
        exited: exitedPromise,
        request(method, params, timeoutMs = 4000) {
            const id = nextId++;
            return new Promise((resolve, reject) => {
                if (exited) {
                    reject(new Error('mcp stdio closed'));
                    return;
                }
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`timeout waiting for ${method}`));
                }, timeoutMs);
                const settle = (settleResolve) => (value) => {
                    clearTimeout(timer);
                    settleResolve(value);
                };
                pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
                try {
                    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
                } catch (error) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(new Error(`mcp stdio closed (${error.code ?? error.message})`));
                }
            });
        },
        notify(method, params) {
            try {
                child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
            } catch {
                // Child already gone; nothing to notify.
            }
        },
        raw(line) {
            try {
                child.stdin.write(`${line}\n`);
            } catch (error) {
                throw new Error(`mcp stdio closed (${error.code ?? error.message})`);
            }
        },
        nextMessage(timeoutMs = 2000) {
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('timeout waiting for message')), timeoutMs);
                wildcardWaiters.push((message) => {
                    clearTimeout(timer);
                    resolve(message);
                });
            });
        },
        async stop() {
            child.kill();
            await exitedPromise;
        },
    };
}

async function handshake(mcp) {
    const response = await mcp.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'studio-hosted-test', version: '0.0.0' },
    });
    mcp.notify('notifications/initialized');
    return response.result;
}

test('handshake, tool listing and annotations', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            const init = await handshake(mcp);
            assert.equal(init.serverInfo.name, 'strudel-studio-hosted');
            assert.equal(init.protocolVersion, '2024-11-05');
            assert.match(init.instructions, /pending and staged never mean applied/);

            const tools = await mcp.request('tools/list');
            const names = tools.result.tools.map((tool) => tool.name);
            assert.deepEqual(names, ['hosted_project_read', 'hosted_bass_read', 'hosted_draft_propose', 'hosted_request_status']);
            const byName = Object.fromEntries(tools.result.tools.map((tool) => [tool.name, tool]));
            assert.equal(byName.hosted_bass_read.annotations.readOnlyHint, true);
            assert.equal(byName.hosted_draft_propose.annotations.readOnlyHint, false);
            assert.deepEqual(byName.hosted_draft_propose.inputSchema.required, ['requestId', 'trackId', 'baseRevision', 'source']);
        } finally {
            await mcp.stop();
        }
    });
});

test('reads the project and the bass track through MCP tools', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const project = await mcp.request('tools/call', { name: 'hosted_project_read', arguments: {} });
            assert.equal(project.result.isError, false);
            assert.equal(project.result.structuredContent.revision, 3);
            const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
            assert.deepEqual(bass.result.structuredContent, { revision: 3, trackId: 'bass', source: FIXTURE.bass.source });
        } finally {
            await mcp.stop();
        }
    });
});

test('proposes a draft, then tracks its status: pending and staged never mean applied', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const proposed = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(proposed.result.isError, false);
            assert.equal(proposed.result.structuredContent.status, 'pending');
            assert.equal(proposed.result.structuredContent.applied, false);

            let status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'pending');
            assert.equal(status.result.structuredContent.applied, false);

            await mock.control({ action: 'advance', requestId: 'mcp-1', to: 'staged' });
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'staged');
            assert.equal(status.result.structuredContent.applied, false, 'staged never means applied');

            await mock.control({ action: 'advance', requestId: 'mcp-1', to: 'applied' });
            status = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: 'mcp-1' } });
            assert.equal(status.result.structuredContent.status, 'applied');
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
            assert.equal(view.applied, false);
        } finally {
            await mcp.stop();
        }
    });
});

test('a stale baseRevision surfaces as an isError tool result with code stale_revision', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: TEST_TOKEN } });
        try {
            await handshake(mcp);
            const reply = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: { ...DRAFT, requestId: 'mcp-stale', baseRevision: 2 } });
            assert.equal(reply.result.isError, true);
            assert.equal(reply.result.structuredContent.ok, false);
            assert.equal(reply.result.structuredContent.error.code, 'stale_revision');
            assert.equal(reply.result.structuredContent.error.currentRevision, 3);
        } finally {
            await mcp.stop();
        }
    });
});

test('access denied flows through MCP as a typed tool error', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url, '--session', TEST_SESSION], env: { STUDIO_HOSTED_TOKEN: 'wrong-token' } });
        try {
            await handshake(mcp);
            for (const name of ['hosted_project_read', 'hosted_bass_read', 'hosted_request_status']) {
                const reply = await mcp.request('tools/call', {
                    name,
                    arguments: name === 'hosted_request_status' ? { requestId: 'mcp-1' } : {},
                });
                assert.equal(reply.result.isError, true, name);
                assert.equal(reply.result.structuredContent.error.code, 'access_denied', name);
            }
            const propose = await mcp.request('tools/call', { name: 'hosted_draft_propose', arguments: DRAFT });
            assert.equal(propose.result.structuredContent.error.code, 'access_denied');
        } finally {
            await mcp.stop();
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
            assert.equal(bass.result.structuredContent.source, FIXTURE.bass.source);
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
