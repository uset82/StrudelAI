// Executes the MCP launch recipes from examples/vscode-mcp.json and examples/cursor-mcp.json
// exactly as the IDE hosts would: parse the JSON, take command/args from the file (no
// secrets in the examples), resolve only the checkout-dependent script path and simulator
// URL, pair through hosted_pair_redeem, and drive a full session. What this does NOT
// cover is the IDE UI integration itself.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { FIXTURE, makeBrowser, withMock } from './helpers.mjs';
import { handshake, startMcp } from './mcp-harness.mjs';

const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const REPO_ROOT = path.resolve(EXAMPLES_DIR, '..', '..', '..');
const DRAFT = { requestId: 'ide-example-1', trackId: 'bass', source: 'note("e2 e2 g2 b2").s("triangle")' };

function readExample(name) {
    return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), 'utf8'));
}

function resolveRecipe(entry, mock) {
    // VS Code expands ${workspaceFolder}; Cursor users write the absolute path. Both
    // resolve to the running checkout here, and --base-url points at the mock.
    const args = entry.args.map((arg) => arg.replaceAll('${workspaceFolder}', REPO_ROOT.replaceAll('\\', '/')));
    const scriptIndex = args.findIndex((arg) => arg.endsWith('mcp-server.mjs'));
    assert.ok(scriptIndex >= 0, 'recipe must launch mcp-server.mjs');
    args[scriptIndex] = path.join(REPO_ROOT, 'tools', 'studio-hosted', 'mcp-server.mjs');
    const baseUrlIndex = args.indexOf('--base-url');
    assert.ok(baseUrlIndex >= 0, 'recipe must pass --base-url');
    args[baseUrlIndex + 1] = mock.url;
    return { command: entry.command, serverArgs: args.slice(scriptIndex + 1) };
}

async function runRecipe(mock, label, entry) {
    const recipe = resolveRecipe(entry, mock);
    assert.equal(recipe.command, 'node', `${label}: command must be node`);
    const mcp = startMcp({ args: recipe.serverArgs });
    try {
        await handshake(mcp);

        const locked = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
        assert.equal(locked.result.isError, true, `${label}: unpaired before redeem`);

        const browser = makeBrowser(mock);
        const started = await browser.start();
        assert.equal(started.ok, true, label);
        const redeemed = await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });
        assert.equal(redeemed.result.isError, false, `${label}: redeem through the recipe must work`);
        assert.equal('token' in redeemed.result.structuredContent, false, `${label}: no token in tool output`);

        const bass = await mcp.request('tools/call', { name: 'hosted_bass_read', arguments: {} });
        assert.equal(bass.result.isError, false, label);
        const revision = bass.result.structuredContent.revision;
        assert.equal(bass.result.structuredContent.source, FIXTURE.tracks.bass, label);

        const proposed = await mcp.request('tools/call', {
            name: 'hosted_draft_propose',
            arguments: { ...DRAFT, baseRevision: revision },
        });
        assert.equal(proposed.result.structuredContent.status, 'pending', label);
        assert.equal('applied' in proposed.result.structuredContent, false, label);

        const status = await mcp.request('tools/call', {
            name: 'hosted_request_status',
            arguments: { requestId: DRAFT.requestId },
        });
        assert.equal(status.result.structuredContent.status, 'pending', label);
        assert.equal(status.result.structuredContent.applied, false, label);
    } finally {
        await mcp.stop();
    }
}

test('vscode-mcp.json launches a tokenless working MCP session against the simulator', async () => {
    await withMock(async (mock) => {
        const entry = readExample('vscode-mcp.json').servers?.['strudel-studio-hosted'];
        assert.ok(entry, 'example must define servers["strudel-studio-hosted"]');
        assert.equal(entry.type, 'stdio');
        assert.equal(entry.env, undefined, 'the example ships without secrets');
        await runRecipe(mock, 'vscode', entry);
    });
});

test('cursor-mcp.json launches a tokenless working MCP session against the simulator', async () => {
    await withMock(async (mock) => {
        const entry = readExample('cursor-mcp.json').mcpServers?.['strudel-studio-hosted'];
        assert.ok(entry, 'example must define mcpServers["strudel-studio-hosted"]');
        assert.equal(entry.env, undefined, 'the example ships without secrets');
        await runRecipe(mock, 'cursor', entry);
    });
});
