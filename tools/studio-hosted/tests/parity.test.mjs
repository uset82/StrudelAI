// CH2.09 — client parity guard.
//
// The real three-path parity test lives in test_dj4_deepseek_w2.ts because it starts the real
// hosted Next route in-process (`createHostedPairingNextRoute` + FileHostedPairingStore), which
// imports the TypeScript server modules through tsx. It runs the SAME HUD, deck transition,
// Strudel bundle, crate browse, preview and cue cancel through:
//   1. HTTP MCP SDK client -> /api/studio/v1/mcp (hosted/mcp.ts),
//   2. the stdio bridge -> tools/studio-hosted/mcp-server.mjs (remote MCP proxy mode),
//   3. the CLI bridge -> tools/studio-hosted/live-cli.mjs serve-remote + CLI aliases.
// This wrapper makes `node --test "tools/studio-hosted/tests/*.test.mjs"` execute that parity test
// and fail if any path drifts.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const PARITY_TEST_FILE = path.join(REPO_ROOT, 'test_dj4_deepseek_w2.ts');
const PARITY_TEST_NAME = 'HTTP MCP, stdio mcp-server.mjs and live-cli.mjs parity';
// The outer `node --test` runner sets NODE_TEST_CONTEXT; a nested node:test run must not inherit
// it, otherwise the child runner refuses to run files ("run() is being called recursively").
const CHILD_ENV = { ...process.env };
delete CHILD_ENV.NODE_TEST_CONTEXT;

test('CH2.09 parity test source exercises all three paths (hosted/mcp.ts route, stdio bridge, CLI bridge)', () => {
    assert.equal(existsSync(PARITY_TEST_FILE), true, 'test_dj4_deepseek_w2.ts missing');
    const source = readFileSync(PARITY_TEST_FILE, 'utf8');
    // Path 1: real hosted route / MCP SDK client over Streamable HTTP.
    assert.match(source, /createHostedPairingNextRoute/);
    assert.match(source, /StreamableHTTPClientTransport/);
    assert.match(source, /hosted_pair_redeem/);
    // Path 2: stdio bridge spawned as the real mcp-server.mjs (proxy mode).
    assert.match(source, /tools', 'studio-hosted', 'mcp-server\.mjs'/);
    // Path 3: CLI bridge spawned as live-cli.mjs serve-remote, then CLI alias calls.
    assert.match(source, /'live-cli\.mjs'/);
    assert.match(source, /'serve-remote'/);
    // The three paths are compared on the same HUD, deck transition and Strudel bundle.
    for (const marker of ['hosted_studio_hud', 'hosted_deck_perform', 'hosted_bundle_schedule', 'stdio HUD must equal HTTP HUD', 'CLI delivered command must equal HTTP']) {
        assert.match(source, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `parity test is missing "${marker}"`);
    }
});

test('CH2.09 three-path parity runs and passes (HTTP MCP, stdio mcp-server.mjs, live-cli.mjs)', { timeout: 180000 }, () => {
    assert.equal(existsSync(TSX_CLI), true, 'tsx CLI missing; run pnpm/npm install');
    const result = spawnSync(
        process.execPath,
        [TSX_CLI, '--test', '--test-force-exit', '--test-name-pattern', PARITY_TEST_NAME, 'test_dj4_deepseek_w2.ts'],
        { cwd: REPO_ROOT, env: CHILD_ENV, encoding: 'utf8', timeout: 170_000, maxBuffer: 32 * 1024 * 1024 },
    );
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, `spawn failed: ${result.error?.message ?? ''}`);
    assert.equal(result.status, 0, `parity test failed:\n${output.slice(-3000)}`);
    assert.match(output, /ok \d+ - HTTP MCP, stdio mcp-server\.mjs and live-cli\.mjs parity: same HUD, deck transition and Strudel bundle/, 'parity test did not run');
    assert.match(output, /# pass 1\b/, 'expected exactly one parity test to pass');
    assert.match(output, /# fail 0\b/);
});
