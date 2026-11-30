// Executes the MCP launch recipes from examples/vscode-mcp.json and examples/cursor-mcp.json
// exactly as the IDE hosts would: parse the JSON, take command/args from the file (no
// secrets in the examples), resolve only the checkout-dependent script path and simulator
// URL, pair through hosted_pair_redeem, and drive a full session. What this does NOT
// cover is the IDE UI integration itself.
//
// The MCP server path used by the test is the one WRITTEN in the recipe (after expanding
// ${workspaceFolder} for VS Code, or adapting only the sample root for Cursor). A recipe
// that points at the wrong folder therefore fails the handshake, even if the final name
// is still mcp-server.mjs.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { FIXTURE, makeBrowser, withMock } from './helpers.mjs';
import { handshake, startMcp } from './mcp-harness.mjs';

const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const REPO_ROOT = path.resolve(EXAMPLES_DIR, '..', '..', '..');
const DRAFT = { requestId: 'ide-example-1', trackId: 'bass', source: 'note("e2 e2 g2 b2").s("triangle")' };
const WRONG_FOLDER = 'carpeta-incorrecta';

function readExample(name) {
    return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), 'utf8'));
}

function serverEntry(label) {
    return label === 'vscode'
        ? readExample('vscode-mcp.json').servers?.['strudel-studio-hosted']
        : readExample('cursor-mcp.json').mcpServers?.['strudel-studio-hosted'];
}

// Resolve the MCP script path as written, adapting only the checkout-dependent part:
// VS Code's ${workspaceFolder} placeholder and Cursor's absolute sample root. The rest of
// the written path stays untouched, so a wrong folder stays wrong.
function resolveScriptPath(label, writtenPath) {
    const normalized = writtenPath.replaceAll('\\', '/');
    if (label === 'vscode' && normalized.includes('${workspaceFolder}')) {
        return normalized.replaceAll('${workspaceFolder}', REPO_ROOT.replaceAll('\\', '/'));
    }
    // Cursor ships an absolute sample path from the author's checkout. Keep everything from
    // /tools/ onwards (the relative tail) and swap only the root for this checkout.
    const toolsAt = normalized.toLowerCase().indexOf('/tools/');
    if (toolsAt >= 0) return path.resolve(REPO_ROOT, normalized.slice(toolsAt + 1));
    return path.isAbsolute(writtenPath) ? writtenPath : path.resolve(REPO_ROOT, writtenPath);
}

function resolveRecipe(label, entry, mock) {
    assert.equal(entry.command, 'node', `${label}: command must be node`);
    const args = [...entry.args];
    const scriptIndex = args.findIndex((arg) => arg.endsWith('mcp-server.mjs'));
    assert.ok(scriptIndex >= 0, `${label}: recipe must launch mcp-server.mjs`);
    const scriptPath = resolveScriptPath(label, args[scriptIndex]);
    // Arguments after the script keep their own elements; only the simulator URL changes.
    const serverArgs = args.slice(scriptIndex + 1);
    const baseUrlIndex = serverArgs.indexOf('--base-url');
    assert.ok(baseUrlIndex >= 0, `${label}: recipe must pass --base-url`);
    serverArgs[baseUrlIndex + 1] = mock.url;
    return { command: entry.command, scriptPath, serverArgs, writtenPath: args[scriptIndex] };
}

async function runRecipe(mock, label, entry) {
    const recipe = resolveRecipe(label, entry, mock);
    assert.equal(recipe.serverArgs[0], '--base-url', `${label}: arguments stay separate elements`);
    assert.match(
        recipe.scriptPath.replaceAll('\\', '/'),
        /\/tools\/studio-hosted\/mcp-server\.mjs$/,
        `${label}: resolved path keeps the written relative tail`,
    );
    assert.equal(existsSync(recipe.scriptPath), true, `${label}: the recipe path must exist`);

    const mcp = startMcp({ args: recipe.serverArgs, scriptPath: recipe.scriptPath });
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
        const entry = serverEntry('vscode');
        assert.ok(entry, 'example must define servers["strudel-studio-hosted"]');
        assert.equal(entry.type, 'stdio');
        assert.equal(entry.env, undefined, 'the example ships without secrets');
        await runRecipe(mock, 'vscode', entry);
    });
});

test('cursor-mcp.json launches a tokenless working MCP session against the simulator', async () => {
    await withMock(async (mock) => {
        const entry = serverEntry('cursor');
        assert.ok(entry, 'example must define mcpServers["strudel-studio-hosted"]');
        assert.equal(entry.env, undefined, 'the example ships without secrets');
        await runRecipe(mock, 'cursor', entry);
    });
});

test('a recipe pointing at the wrong MCP folder is rejected even with the right basename', async () => {
    await withMock(async (mock) => {
        for (const label of ['vscode', 'cursor']) {
            const entry = serverEntry(label);
            assert.ok(entry, `${label}: example entry must exist`);

            // Simulate the failure in memory only: the distributed JSON is never modified.
            const broken = {
                ...entry,
                args: entry.args.map((arg) => arg.endsWith('mcp-server.mjs')
                    ? arg.replace(/([\\/])studio-hosted([\\/])mcp-server\.mjs$/, `$1${WRONG_FOLDER}$2mcp-server.mjs`)
                    : arg),
            };
            const recipe = resolveRecipe(label, broken, mock);
            assert.match(
                recipe.writtenPath.replaceAll('\\', '/'),
                new RegExp(`/${WRONG_FOLDER}/mcp-server\\.mjs$`),
                `${label}: the in-memory recipe path is wrong`,
            );
            assert.equal(path.basename(recipe.scriptPath), 'mcp-server.mjs', `${label}: basename still looks right`);
            assert.equal(existsSync(recipe.scriptPath), false, `${label}: the wrong folder must not exist`);

            const mcp = startMcp({ args: recipe.serverArgs, scriptPath: recipe.scriptPath });
            try {
                await assert.rejects(handshake(mcp), /exited|closed|timeout|Cannot find module/i, `${label}: a wrong MCP path must not hand shake`);
            } finally {
                await mcp.stop();
            }
        }
    });
});
