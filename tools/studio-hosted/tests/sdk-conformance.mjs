// Optional conformance check: drives the zero-dependency MCP server with the
// official @modelcontextprotocol/sdk client that the repo already depends on.
// This is NOT picked up by `node --test`; run it explicitly from a checkout that
// has node_modules installed (main repo root):
//
//   node tools/studio-hosted/tests/sdk-conformance.mjs
//
// The SDK resolves from the nearest node_modules (cwd or the script's parents).
// Exits 0 with SKIP when the SDK is not installed.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE, TEST_SESSION, TEST_TOKEN, withMock } from './helpers.mjs';

const MCP_SERVER_PATH = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));

async function loadSdkRequire() {
    for (const start of [process.cwd(), path.dirname(fileURLToPath(import.meta.url))]) {
        let dir = start;
        for (let depth = 0; dir !== path.dirname(dir) && depth < 6; depth += 1, dir = path.dirname(dir)) {
            const nodeModules = path.join(dir, 'node_modules');
            if (existsSync(path.join(nodeModules, '@modelcontextprotocol', 'sdk', 'package.json'))) {
                return createRequire(path.join(nodeModules, 'index.js'));
            }
        }
    }
    return null;
}

const requireFrom = await loadSdkRequire();
if (!requireFrom) {
    process.stdout.write('SKIP: @modelcontextprotocol/sdk not found; install repo dependencies to run the conformance check.\n');
    process.exit(0);
}

const { Client } = requireFrom('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = requireFrom('@modelcontextprotocol/sdk/client/stdio.js');

await withMock(async (mock) => {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [MCP_SERVER_PATH, '--base-url', mock.url, '--session', TEST_SESSION],
        env: { ...process.env, STUDIO_HOSTED_TOKEN: TEST_TOKEN },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'studio-hosted-conformance', version: '0.0.0' });
    try {
        await client.connect(transport);
        const init = client.getServerVersion();
        assert.equal(init?.name, 'strudel-studio-hosted');
        process.stdout.write('PASS initialize handshake (official SDK client)\n');

        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name), ['hosted_project_read', 'hosted_bass_read', 'hosted_draft_propose', 'hosted_request_status']);
        process.stdout.write('PASS tools/list\n');

        const bass = await client.callTool({ name: 'hosted_bass_read', arguments: {} });
        assert.deepEqual(bass.structuredContent, { revision: 3, trackId: 'bass', source: FIXTURE.bass });
        process.stdout.write('PASS hosted_bass_read (text track)\n');

        const draft = { requestId: 'sdk-conf-1', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };
        const proposed = await client.callTool({ name: 'hosted_draft_propose', arguments: draft });
        assert.equal(proposed.isError, false);
        assert.equal(proposed.structuredContent.status, 'pending');
        assert.equal('applied' in proposed.structuredContent, false);
        process.stdout.write('PASS hosted_draft_propose stages as pending (no applied field)\n');

        const status = await client.callTool({ name: 'hosted_request_status', arguments: { requestId: 'sdk-conf-1' } });
        assert.equal(status.structuredContent.status, 'pending');
        assert.equal(status.structuredContent.applied, false);
        process.stdout.write('PASS hosted_request_status: pending does not mean applied\n');

        const stale = await client.callTool({ name: 'hosted_draft_propose', arguments: { ...draft, requestId: 'sdk-conf-stale', baseRevision: 2 } });
        assert.equal(stale.isError, true);
        assert.equal(stale.structuredContent.error.code, 'revision_conflict');
        process.stdout.write('PASS revision_conflict surfaces as isError tool result\n');

        process.stdout.write('SDK conformance: all checks passed.\n');
    } finally {
        await client.close().catch(() => {});
    }
});
