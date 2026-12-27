// CH2.08 — versioned client contract guard.
//
// Part 1 (pure node): the version constant, tool list, limits and client-side validation in
// contract.mjs. Part 2 (drift guard vs the authoritative server zod schemas): runs the CH2.08
// contract test in test_dj4_deepseek_w2.ts, which imports the real hostedLanes.ts zod schemas and
// the live 32-tool catalogue. Keeping the zod check in the TypeScript test avoids duplicating the
// server schemas in JS; this wrapper makes `node --test "tools/studio-hosted/tests/*.test.mjs"`
// fail on drift.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
    CLIENT_CONTRACT_VERSION,
    CUE_SCHEDULING_CUTOFF_MS,
    SEGMENTED_LATENCY_FIELDS,
    V14_CLIENT_TOOLS,
    V14_CONTRACT_EXAMPLES,
    V14_TOOL_NAMES,
    clientContractSummary,
    validateClientContractVersion,
    validateV14ToolArgs,
} from '../contract.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TSX_CLI = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SERVER_CONTRACT_TEST = 'test_dj4_deepseek_w2.ts';
// The outer `node --test` runner sets NODE_TEST_CONTEXT; a nested node:test run must not inherit
// it, otherwise the child runner refuses to run files ("run() is being called recursively").
const CHILD_ENV = { ...process.env };
delete CHILD_ENV.NODE_TEST_CONTEXT;

test('contract.mjs: version 1.4 constant, validation and seven v1.4 examples', () => {
    assert.equal(CLIENT_CONTRACT_VERSION, '1.4');
    assert.deepEqual(validateClientContractVersion('1.4'), { ok: true, version: '1.4' });
    const unsupported = validateClientContractVersion('1.5');
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.code, 'unsupported_contract_version');
    assert.equal(CUE_SCHEDULING_CUTOFF_MS, 50);
    assert.deepEqual(SEGMENTED_LATENCY_FIELDS, ['modelThinkMs', 'ideTransportMs', 'engineScheduleDelayMs', 'audibleVerifyMs', 'unmeasuredMs']);
    assert.equal(V14_CLIENT_TOOLS.length, 7);
    assert.deepEqual(V14_TOOL_NAMES, ['hosted_studio_hud', 'hosted_crate_browse', 'hosted_cue_preview', 'hosted_deck_perform', 'hosted_bundle_schedule', 'hosted_cue_replace', 'hosted_cue_cancel']);
    assert.deepEqual(Object.keys(V14_CONTRACT_EXAMPLES).sort(), [...V14_TOOL_NAMES].sort());
    for (const tool of V14_TOOL_NAMES) {
        const checked = validateV14ToolArgs(tool, V14_CONTRACT_EXAMPLES[tool].args);
        assert.equal(checked.ok, true, `${tool}: ${checked.message}`);
    }
    // Client-side validation rejects the critical bounds before the request is sent.
    assert.equal(validateV14ToolArgs('hosted_deck_perform', { action: 'transition', deck: 'A', bars: 5, style: 'eq_bass_swap', targetBar: 8 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_bundle_schedule', { idempotencyKey: 'bundle-1', targetBar: 8 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_cue_cancel', { requestId: 'cue-1', beatPhase: 1.5 }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_cue_replace', { requestId: 'cue-1' }).ok, false);
    assert.equal(validateV14ToolArgs('hosted_studio_hud', { unexpected: true }).ok, false);
    const summary = clientContractSummary();
    assert.equal(summary.contractVersion, '1.4');
    assert.equal(summary.v14Tools.length, 7);
    assert.equal(summary.cueSchedulingCutoffMs, 50);
    assert.equal(summary.segmentedLatencyFields.length, 5);
});

test('CH2.08 doc + examples exist and match the contract module', () => {
    const doc = path.join(REPO_ROOT, 'docs', 'STUDIO_CLIENT_CONTRACT.md');
    assert.equal(existsSync(doc), true, 'docs/STUDIO_CLIENT_CONTRACT.md missing');
    const examples = path.join(REPO_ROOT, 'tools', 'studio-hosted', 'examples', 'v14-tool-calls.json');
    assert.equal(existsSync(examples), true, 'tools/studio-hosted/examples/v14-tool-calls.json missing');
});

test('CH2.08 server-schema drift guard: the TypeScript contract test validates every example against the live zod schemas', { timeout: 180000 }, () => {
    assert.equal(existsSync(path.join(REPO_ROOT, SERVER_CONTRACT_TEST)), true, `${SERVER_CONTRACT_TEST} missing`);
    assert.equal(existsSync(TSX_CLI), true, 'tsx CLI missing; run pnpm/npm install');
    const result = spawnSync(
        process.execPath,
        [TSX_CLI, '--test', '--test-force-exit', '--test-name-pattern', 'CH2.08 versioned client contract', SERVER_CONTRACT_TEST],
        { cwd: REPO_ROOT, env: CHILD_ENV, encoding: 'utf8', timeout: 170_000, maxBuffer: 32 * 1024 * 1024 },
    );
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, `spawn failed: ${result.error?.message ?? ''}`);
    assert.equal(result.status, 0, `CH2.08 contract test failed:\n${output.slice(-3000)}`);
    assert.match(output, /ok \d+ - CH2\.08 versioned client contract: v1\.4 version constant/, 'CH2.08 test did not run');
    assert.match(output, /# pass 1\b/, 'expected exactly one CH2.08 contract test to pass');
    assert.match(output, /# fail 0\b/);
});
