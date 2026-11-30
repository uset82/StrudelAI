// Executes the MCP launch recipes from examples/vscode-mcp.json and examples/cursor-mcp.json
// exactly as the IDE hosts would: parse the JSON, take command/args from the file (no
// secrets in the examples), resolve only the checkout-dependent script path and simulator
// URL, pair through hosted_pair_redeem, and drive a full session. What this does NOT
// cover is the IDE UI integration itself.
//
// The MCP server path used by the test is the one WRITTEN in the recipe: VS Code only
// expands ${workspaceFolder}; Cursor replaces only the known sample-root prefix of its
// recipe. Nothing else in the path is repaired, so a wrong folder or an extra prefix
// before tools/ fails the handshake even when the final name is still mcp-server.mjs.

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
const SCRIPT_TAIL = '/tools/studio-hosted/mcp-server.mjs';

function readExample(name) {
    return JSON.parse(readFileSync(path.join(EXAMPLES_DIR, name), 'utf8'));
}

function serverEntry(label) {
    return label === 'vscode'
        ? readExample('vscode-mcp.json').servers?.['strudel-studio-hosted']
        : readExample('cursor-mcp.json').mcpServers?.['strudel-studio-hosted'];
}

// Contract constant: the sample checkout root written in examples/cursor-mcp.json. It is
// deliberately NOT derived from the input path: a wrong prefix inserted before tools/
// would otherwise become part of the "known" root and be hidden by the swap.
const CURSOR_SAMPLE_ROOT = 'D:/Proyectos/StrudelAI-main/StrudelAI-main';

// Expand/adjust only the checkout-dependent prefix; never rewrite the rest of the path.
// pathApi is injectable so the resolution rules can be exercised under path.posix even
// when the test runs on another platform.
function resolveScriptPath(label, writtenPath, repoRoot = REPO_ROOT, pathApi = path) {
    const normalized = writtenPath.replaceAll('\\', '/');
    if (label === 'vscode') {
        assert.ok(normalized.includes('${workspaceFolder}'), 'vscode: the recipe must use ${workspaceFolder}');
        return normalized.replace('${workspaceFolder}', repoRoot.replaceAll('\\', '/'));
    }
    if (normalized === `${CURSOR_SAMPLE_ROOT}${SCRIPT_TAIL}`) {
        return pathApi.join(repoRoot, ...SCRIPT_TAIL.slice(1).split('/'));
    }
    // Not the known Cursor recipe path: leave it as written (absolute or relative to the
    // checkout) so a wrong prefix or folder is rejected by the spawn/handshake below.
    // win32.isAbsolute keeps a C:/... path intact even when the active API is POSIX-like.
    const absolute = pathApi.isAbsolute(writtenPath) || path.win32.isAbsolute(writtenPath);
    return absolute ? writtenPath : pathApi.resolve(repoRoot, writtenPath);
}

function resolveRecipe(label, entry, mock, repoRoot = REPO_ROOT, pathApi = path) {
    assert.equal(entry.command, 'node', `${label}: command must be node`);
    const args = [...entry.args];
    const scriptIndex = args.findIndex((arg) => arg.endsWith('mcp-server.mjs'));
    assert.equal(scriptIndex, 0, `${label}: the MCP script must be the first argument`);
    const scriptPath = resolveScriptPath(label, args[0], repoRoot, pathApi);
    // Arguments after the script keep their own elements; only the simulator URL changes.
    const serverArgs = args.slice(1);
    const baseUrlIndex = serverArgs.indexOf('--base-url');
    assert.ok(baseUrlIndex >= 0, `${label}: recipe must pass --base-url`);
    serverArgs[baseUrlIndex + 1] = mock.url;
    return { command: entry.command, scriptPath, serverArgs, writtenPath: args[0] };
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

test('the Cursor sample root is a contract constant and is never inferred from the input', () => {
    const sample = serverEntry('cursor').args[0];
    assert.equal(sample.replaceAll('\\', '/'), `${CURSOR_SAMPLE_ROOT}${SCRIPT_TAIL}`, 'the constant must match the distributed recipe');

    const wrongPrefix = sample.replace(/([\\/])tools([\\/])studio-hosted/, `$1${WRONG_FOLDER}$2tools$2studio-hosted`);
    assert.equal(
        resolveScriptPath('cursor', wrongPrefix),
        wrongPrefix,
        'a prefix inserted before tools/ must stay in the path, not become part of the sample root',
    );

    const otherRoot = 'C:/otro/checkout/tools/studio-hosted/mcp-server.mjs';
    assert.equal(resolveScriptPath('cursor', otherRoot), otherRoot, 'an unknown absolute root is left untouched');
});

test('unrecognised recipe paths respect win32 and POSIX absolutes when resolved with path.posix', () => {
    const posixRoot = '/opt/checkout with spaces';
    const knownSample = resolveScriptPath('cursor', `${CURSOR_SAMPLE_ROOT}${SCRIPT_TAIL}`, posixRoot, path.posix);
    assert.equal(knownSample, path.posix.join(posixRoot, 'tools', 'studio-hosted', 'mcp-server.mjs'), 'only the sample root is swapped');

    for (const absolute of ['C:/otro/checkout/tools/studio-hosted/mcp-server.mjs', '/opt/otro/checkout/tools/studio-hosted/mcp-server.mjs']) {
        assert.equal(
            resolveScriptPath('cursor', absolute, posixRoot, path.posix),
            absolute,
            `${absolute} is absolute and must not be re-rooted`,
        );
    }

    const relative = 'tools/carpeta-incorrecta/mcp-server.mjs';
    assert.equal(
        resolveScriptPath('cursor', relative, posixRoot, path.posix),
        path.posix.join(posixRoot, relative),
        'a relative recipe path still resolves under the given checkout',
    );
});

test('a wrong MCP folder or an extra prefix before tools/ is rejected with the right basename', async () => {
    await withMock(async (mock) => {
        for (const label of ['vscode', 'cursor']) {
            const entry = serverEntry(label);
            assert.ok(entry, `${label}: example entry must exist`);

            // Simulate both failures in memory only: the distributed JSON is never modified.
            const variants = [
                ['wrong sibling folder', entry.args.map((arg) => arg.endsWith('mcp-server.mjs')
                    ? arg.replace(/([\\/])studio-hosted([\\/])mcp-server\.mjs$/, `$1${WRONG_FOLDER}$2mcp-server.mjs`)
                    : arg)],
                ['extra prefix before tools', entry.args.map((arg) => arg.endsWith('mcp-server.mjs')
                    ? arg.replace(/([\\/])tools([\\/])studio-hosted/, `$1${WRONG_FOLDER}$2tools$2studio-hosted`)
                    : arg)],
            ];

            for (const [variant, args] of variants) {
                const recipe = resolveRecipe(label, { ...entry, args }, mock);
                assert.match(
                    recipe.scriptPath.replaceAll('\\', '/'),
                    new RegExp(`/${WRONG_FOLDER}/`),
                    `${label} (${variant}): the wrong component must stay in the resolved path`,
                );
                assert.equal(path.basename(recipe.scriptPath), 'mcp-server.mjs', `${label} (${variant}): basename still looks right`);
                assert.equal(existsSync(recipe.scriptPath), false, `${label} (${variant}): the wrong path must not exist`);

                const mcp = startMcp({ args: recipe.serverArgs, scriptPath: recipe.scriptPath });
                try {
                    await assert.rejects(
                        handshake(mcp),
                        /exited|closed|timeout|Cannot find module/i,
                        `${label} (${variant}): a wrong MCP path must not hand shake`,
                    );
                } finally {
                    await mcp.stop();
                }
            }
        }
    });
});

test('recipe resolution keeps a checkout root with spaces as one intact path', () => {
    const spacedRoot = path.join(REPO_ROOT, '..', 'checkout with spaces');
    const expected = path.join(spacedRoot, 'tools', 'studio-hosted', 'mcp-server.mjs');
    for (const label of ['vscode', 'cursor']) {
        const entry = serverEntry(label);
        const scriptPath = resolveScriptPath(label, entry.args[0], spacedRoot);
        assert.equal(path.normalize(scriptPath), path.normalize(expected), `${label}: spaces must not split the path`);
        assert.match(scriptPath, /checkout with spaces/);
        assert.equal(path.basename(scriptPath), 'mcp-server.mjs');
    }
});
