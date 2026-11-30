import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createStudioProject, dispatchStudioCommand, parseStudioProject } from './src/lib/studio/commands';
import { createStudioLiveClient } from './tools/studio-live-client';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { getSsnnSnapshot } from './src/lib/studio/ssnnPlan';
import { getVoiceSnapshot } from './src/lib/studio/voicePlan';
import { DEFAULT_EFFECT_SETTINGS } from './src/lib/voice-synthesizer/types';
import { mixerSnapshotSchema } from './src/lib/studio/mixerPlan';

const scratch = mkdtempSync(join(tmpdir(), 'aether-studio-cli-'));
const cli = resolve('tools/studio-cli.ts');
after(() => {
    for (const name of readdirSync(scratch)) unlinkSync(join(scratch, name));
    rmdirSync(scratch);
});

function run(args: string[], input?: string, env = process.env) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
        input,
        env,
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.stdout.trim().split(/\r?\n/).length, 1, 'stdout contains exactly one JSON result');
    return {
        exitCode: result.status,
        payload: JSON.parse(result.stdout),
        stderr: result.stderr,
    };
}

test('local tool discovery is provider free and JSON only', () => {
    const health = run(['doctor']);
    assert.equal(health.exitCode, 0);
    assert.equal(health.payload.result.providerRequired, false);
    assert.equal(health.stderr, '');
    const tools = run(['tools', 'list']);
    assert.equal(tools.exitCode, 0);
    assert.ok(tools.payload.result.tools.some((tool: { id: string }) => tool.id === 'code_patch'));
    const info = run(['tools', 'describe', 'code_patch']);
    assert.equal(info.exitCode, 0);
    assert.equal(info.payload.result.tool.mutates, true);
    assert.ok(info.payload.result.tool.inputSchema);
    assert.equal(run(['tools', 'describe', 'unknown']).exitCode, 2);
});

test('a named fixture test is isolated and explicitly skips browser audio', () => {
    const testResult = run(['test', 'run', 'bass-edit-undo']);
    assert.equal(testResult.exitCode, 0, JSON.stringify(testResult.payload));
    assert.equal(testResult.payload.result.status, 'passed');
    assert.equal(testResult.payload.result.audio.status, 'skipped');
    assert.equal(run(['test', 'run', 'not-a-scenario']).exitCode, 2);
});

test('CLI lists both test modes and reports synthetic measurements separately from browser audio', () => {
    const listed = run(['test', 'list']);
    assert.equal(listed.exitCode, 0);
    assert.ok(listed.payload.result.scenarios.some(({ scenarioId }: { scenarioId: string }) => scenarioId === 'pcm-calibration'));
    assert.ok(listed.payload.result.browserScenarios.some(({ id }: { id: string }) => id === 'voice-render'));
    const calibrated = run(['test', 'run', 'pcm-calibration']);
    assert.equal(calibrated.exitCode, 0);
    assert.equal(calibrated.payload.result.browserAudio, 'not_tested');
    assert.equal(calibrated.payload.result.audio.status, 'measured');
    assert.ok(Math.abs(calibrated.payload.result.metrics.peakDbfs + 6.02) < 0.01);
    assert.equal(run(['test', 'run', 'pcm-calibration', '--file', 'unused.json']).exitCode, 2);
    assert.equal(run(['test', 'browser', 'voice-render']).exitCode, 2);
    assert.equal(run(['test', 'browser', 'unknown', '--url', 'http://127.0.0.1:3000']).exitCode, 2);
    assert.equal(run(['test', 'browser', 'voice-render', '--url', 'https://127.0.0.1:3000']).exitCode, 2);
});

test('draft, apply, read and undo persist across invocations for one explicit project', () => {
    const file = join(scratch, 'test project.json');
    const input = join(scratch, 'draft-input.json');
    const source = 'note("e2 e2 g2 b2").s("triangle")';
    const storedSource = 'expr:note(m("e2 e2 g2 b2")).s("triangle")';
    assert.equal(run(['session', 'inspect', '--file', file]).exitCode, 0);
    writeFileSync(input, `\uFEFF${JSON.stringify({ trackId: 'bass', source, baseRevision: 0, requestId: 'test-patch' })}`);
    const draft = run(['code', 'patch', '--file', file, '--input', input]);
    assert.equal(draft.exitCode, 0, JSON.stringify(draft.payload));
    const snapshot = () => parseStudioProject(JSON.parse(readFileSync(file, 'utf8')));
    const first = snapshot();
    assert.notEqual(first.tracks.bass, source);
    assert.equal(first.revision, 0);
    const draftId = draft.payload.result.draftId;
    assert.equal(first.draft?.id, draftId);
    assert.equal(run(['code', 'apply', '--file', file], JSON.stringify({ draftId, baseRevision: 99 })).exitCode, 1);
    assert.deepEqual(snapshot(), first, 'conflicts do not write partial state');
    const apply = run(['code', 'apply', '--file', file], JSON.stringify({ draftId, baseRevision: 0, requestId: 'test-apply' }));
    assert.equal(apply.exitCode, 0, JSON.stringify(apply.payload));
    assert.equal(snapshot().tracks.bass, storedSource);
    assert.equal(snapshot().revision, 1);
    assert.deepEqual(snapshot().tracks, { ...first.tracks, bass: storedSource });
    const read = run(['code', 'read', '--file', file, '--input', '-'], JSON.stringify({ trackId: 'bass' }));
    assert.equal(read.exitCode, 0, JSON.stringify(read.payload));
    assert.ok(JSON.stringify(read.payload).includes('e2 e2 g2 b2'), 'read returns active source');
    const undo = run(['code', 'undo', '--file', file], JSON.stringify({ baseRevision: 1 }));
    assert.equal(undo.exitCode, 0, JSON.stringify(undo.payload));
    assert.deepEqual(snapshot().tracks, first.tracks);
    assert.equal(snapshot().revision, 2);
});

test('malformed projects, unsafe source and competing writers do not produce a new snapshot', () => {
    const file = join(scratch, 'invalid.json');
    writeFileSync(file, '{ "version": 2 }');
    const fixture = run(['call', 'test_run', '--file', file], JSON.stringify({ scenarioId: 'bass-edit-undo' }));
    assert.equal(fixture.exitCode, 0, 'isolated tool does not read the configured project');
    assert.equal(fixture.payload.result.status, 'passed');
    const result = run(['session', 'inspect', '--file', file]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.payload.error.code, 'invalid_project');
    assert.equal(readFileSync(file, 'utf8'), '{ "version": 2 }');

    const invalid = run(['code', 'check'], JSON.stringify({ trackId: 'bass', source: 'document.createElement("div")' }));
    assert.equal(invalid.payload.ok, false, 'the CLI cannot grant extra evaluation privileges');
    assert.equal(run(['code', 'check'], '{bad JSON').exitCode, 2);
    assert.equal(run(['code', 'undo'], '{}').payload.error.code, 'project_required');

    writeFileSync(`${file}.lock`, '');
    const concurrent = run(['code', 'patch', '--file', file], JSON.stringify({
        trackId: 'bass', source: 'note("e2")', baseRevision: 0,
    }));
    assert.equal(concurrent.exitCode, 1);
    assert.equal(concurrent.payload.error.code, 'project_busy');
});

async function startMcp(args: string[] = []) {
    const client = new Client({ name: 'studio-cli-parity-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', resolve('tools/studio-mcp.ts'), ...args],
        stderr: 'pipe',
    });
    await client.connect(transport);
    return client;
}

test('read-only CLI and stdio MCP return the same workspace link and reject an unknown destination', { timeout: 35_000 }, async () => {
    const client = await startMcp();
    try {
        const name = 'studio_view_link';
        const { tools } = await client.listTools();
        assert.equal(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint, true);
        const command = ['call', name, '--input', '-'];
        const okInput = { view: 'arrange' };
        const cli = run(command, JSON.stringify(okInput));
        assert.equal(cli.exitCode, 0);
        assert.deepEqual(cli.payload, { ok: true, result: { fragment: '#studio=arrange' } });
        const mcp = await client.callTool({ name, arguments: okInput });
        assert.equal(mcp.isError, false);
        assert.deepEqual(mcp.structuredContent, cli.payload);

        const badInput = { view: 'arrange?play=1' };
        const rejected = run(command, JSON.stringify(badInput));
        assert.notEqual(rejected.exitCode, 0);
        assert.equal(rejected.payload.error.code, 'invalid_input');
        const invalid = await client.callTool({ name, arguments: badInput });
        assert.equal(invalid.isError, true);
        assert.deepEqual(invalid.structuredContent, rejected.payload);
    } finally {
        await client.close();
    }
});

test('MCP defaults to read-only and announces no playback or network tools', { timeout: 35_000 }, async () => {
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'code_read'));
        assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => tool.name === 'test_browser'));
        const catalog = await client.callTool({ name: 'test_list' });
        assert.equal(catalog.isError, false);
        assert.deepEqual(catalog.structuredContent, run(['call', 'test_list']).payload);
        const fixtureArgs = { scenarioId: 'dj-phrase-timing', target: 'isolated' };
        const fixture = await client.callTool({ name: 'test_run', arguments: fixtureArgs });
        assert.equal(fixture.isError, false);
        assert.deepEqual(fixture.structuredContent, run(['test', 'run', 'dj-phrase-timing']).payload);
        const plan = tools.find((tool) => tool.name === 'dj_plan_transition');
        assert.ok(plan, 'DJ proposals are available even in read-only MCP mode');
        const args = { from: 'A', bars: 16 };
        const fromCli = run(['call', 'dj_plan_transition', '--input', '-'], JSON.stringify(args));
        assert.equal(fromCli.exitCode, 0);
        assert.equal(fromCli.payload.result.to, 'B');
        assert.equal(fromCli.payload.result.playback, 'not_performed');
        const fromMcp = await client.callTool({ name: 'dj_plan_transition', arguments: args });
        assert.equal(fromMcp.isError, false);
        assert.deepEqual(fromMcp.structuredContent, fromCli.payload);
        assert.ok(!tools.some((tool) => tool.name === 'dj_perform_transition'));
        assert.ok(tools.some((tool) => tool.name === 'arrange_plan_edit' && tool.annotations?.readOnlyHint));
        const arrangementArgs = { baseRevision: 21, command: { type: 'move_clip', clipId: 'clip-bass', startBar: 2 } };
        const portable = run(['call', 'arrange_plan_edit', '--input', '-'], JSON.stringify(arrangementArgs));
        assert.equal(portable.exitCode, 0, JSON.stringify(portable.payload));
        assert.deepEqual(portable.payload.result, { plan: { version: 1, ...arrangementArgs }, browserApprovalRequired: true });
        const mcpArrangement = await client.callTool({ name: 'arrange_plan_edit', arguments: arrangementArgs });
        assert.equal(mcpArrangement.isError, false);
        assert.deepEqual(mcpArrangement.structuredContent, portable.payload);
        assert.ok(!tools.some((tool) => tool.name === 'arrange_propose_edit'));
        await assert.rejects(client.callTool({
            name: 'code_patch', arguments: { trackId: 'bass', source: 'note("e2")', baseRevision: 0 },
        }), /not available/);
    } finally {
        await client.close();
    }
});

test('read-only CLI and MCP export matching arrangement structure drafts for browser approval', { timeout: 35_000 }, async () => {
    const client = await startMcp();
    try {
        for (const command of [
            { type: 'add_lane', laneId: 'fills', laneType: 'drums', name: 'Fills', beforeLaneId: 'lane-bass' },
            { type: 'reorder_lane', laneId: 'fills' },
            { type: 'transform_clip_source', clipId: 'clip-bass-1', operation: 'half_time' },
        ]) {
            const input = { baseRevision: 3, command };
            const cli = run(['call', 'arrange_plan_edit', '--input', '-'], JSON.stringify(input));
            assert.equal(cli.exitCode, 0);
            assert.deepEqual(cli.payload.result, { plan: { version: 1, ...input }, browserApprovalRequired: true });
            const mcp = await client.callTool({ name: 'arrange_plan_edit', arguments: input });
            assert.equal(mcp.isError, false);
            assert.deepEqual(mcp.structuredContent, cli.payload);
        }
    } finally {
        await client.close();
    }
});

test('writable MCP and CLI operate on the same explicit local project', { timeout: 35_000 }, async () => {
    const file = join(scratch, 'mcp-local.json');
    const source = 'note("e2 e2 g2 b2").s("triangle")';
    const storedSource = 'expr:note(m("e2 e2 g2 b2")).s("triangle")';
    const client = await startMcp(['--file', file, '--write']);
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'code_apply' && tool.annotations?.readOnlyHint === false));
        const reply = await client.callTool({ name: 'code_patch', arguments: { trackId: 'bass', source, baseRevision: 0 } });
        assert.equal(reply.isError, false);
        const draftId = parseStudioProject(JSON.parse(readFileSync(file, 'utf8'))).draft?.id;
        assert.ok(draftId);
        const apply = run(['code', 'apply', '--file', file], JSON.stringify({ draftId, baseRevision: 0 }));
        assert.equal(apply.exitCode, 0, JSON.stringify(apply.payload));
        const read = await client.callTool({ name: 'code_read', arguments: { trackId: 'bass' } });
        assert.deepEqual(read.structuredContent, { ok: true, result: { revision: 1, trackId: 'bass', source: storedSource } });
    } finally {
        await client.close();
    }
});

test('CLI discovery advertises arrangement proposal only in an explicitly writable pairing', () => {
    const sessionId = globalThis.crypto.randomUUID();
    const pairingToken = 'X'.repeat(43); // synthetic fixture, never pointed at a real broker
    const env = { ...process.env, STUDIO_PAIRING_TOKEN: pairingToken };
    const live = ['--live-session', sessionId];
    const tools = (extra: string[]) => run(['tools', 'list', ...live, ...extra], undefined, env);
    const reader = tools([]);
    assert.equal(reader.exitCode, 0);
    const ids = reader.payload.result.tools.map(({ id }: { id: string }) => id);
    assert.ok(ids.includes('arrange_inspect'));
    assert.ok(ids.includes('arrange_plan_edit'));
    assert.ok(!ids.includes('arrange_propose_edit'));
    const writer = tools(['--write']);
    assert.equal(writer.exitCode, 0);
    assert.ok(writer.payload.result.tools.some(({ id }: { id: string }) => id === 'arrange_propose_edit'));
    assert.ok(!JSON.stringify(writer.payload).includes(pairingToken), 'Discovery must never disclose the token.');
    const forbidden = run(['call', 'arrange_propose_edit', ...live], '{}', env);
    assert.equal(forbidden.exitCode, 2);
    assert.equal(forbidden.payload.error.code, 'unknown_tool');
});

test('paired arrangement tools route to the proper browser-review lanes and preserve status', async () => {
    const sessionId = globalThis.crypto.randomUUID();
    const arrangement = {
        revision: 7, totalBars: 16, bpm: 120, timeSignature: { beats: 4, noteValue: 4 },
        lanes: [{ id: 'lane-bass', name: 'Bass', type: 'bass', clips: [{ id: 'clip-bass', name: 'Bass', startBar: 0, lengthBars: 4, muted: false }] }],
        markers: [{ id: 'drop', name: 'Drop', bar: 8, color: '#eab308' }],
        loop: { startBar: 0, endBar: 16, enabled: false },
    };
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    let published = true;
    const live = createStudioLiveClient(sessionId, 'X'.repeat(43), true, async (url, options) => {
        const href = String(url);
        calls.push({ url: href, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        if (href.endsWith('/project')) {
            return Response.json({ ok: true, result: published ? { arrangement } : {} });
        }
        if (href.endsWith('/arrange-drafts')) return Response.json({ ok: true, result: { requestId: 'move-bass', status: 'pending' } });
        return Response.json({ ok: true, result: { requestId: 'move-bass', status: 'staged' } });
    });
    assert.deepEqual(await live.run('arrange_inspect', {}), { ok: true, result: { arrangement } });
    const arrangeInput = { baseRevision: 7, command: { type: 'move_clip', clipId: 'clip-bass', startBar: 1 } };
    const original = createStudioProject();
    const plan = dispatchStudioCommand(original, 'arrange_plan_edit', arrangeInput);
    assert.ok(plan.ok);
    assert.equal(plan.project, original);
    assert.equal(calls.length, 1);
    const portable = { plan: { version: 1, ...arrangeInput }, requestId: 'move-bass' };
    assert.deepEqual(await live.run('arrange_propose_edit', portable), { ok: true, result: { requestId: 'move-bass', status: 'pending' } });
    assert.deepEqual(calls[1], { url: `http://127.0.0.1:43761/v1/sessions/${sessionId}/arrange-drafts`, method: 'POST', body: portable });
    assert.deepEqual(await live.run('paired_draft_status', { requestId: 'move-bass' }), { ok: true, result: { requestId: 'move-bass', status: 'staged' } });
    assert.ok(calls[2].url.endsWith('/requests/move-bass'));
    const rejected = await live.run('arrange_propose_edit', { ...portable, apply: true });
    assert.ok(!rejected.ok && rejected.error.code === 'invalid_input');
    const unsupported = await live.run('arrange_propose_edit', {
        plan: { version: 1, baseRevision: 7, command: { type: 'add_clip', clipId: 'new', laneId: 'lane-bass', source: 's("sine")' } },
    });
    assert.ok(!unsupported.ok && unsupported.error.code === 'invalid_input');
    assert.equal(calls.length, 3, 'Invalid proposals must not reach the bridge.');
    published = false;
    const unavailable = await live.run('arrange_inspect', {});
    assert.ok(!unavailable.ok && unavailable.error.code === 'arrangement_unavailable');
});

test('CLI and read-only MCP produce the same seeded Garden patch without touching snapshots', { timeout: 15_000 }, async () => {
    const input = { trackId: 'bass', seed: 'subsoil', depth: 'gentle', branch: 0 };
    const original = createStudioProject();
    const first = dispatchStudioCommand(original, 'garden_plan_patch', input);
    assert.ok(first.ok);
    assert.equal(first.project, original);
    assert.deepEqual(first.result.plan, { version: 1, ...input });
    assert.equal(first.result.browserApprovalRequired, true);
    assert.ok(typeof first.result.source === 'string' && first.result.source.length > 0);
    assert.deepEqual(dispatchStudioCommand(original, 'garden_plan_patch', input), first);
    const invalid = dispatchStudioCommand(original, 'garden_plan_patch', { ...input, branch: 9 });
    assert.ok(!invalid.ok && invalid.error.code === 'invalid_input');
    const invalidSeed = dispatchStudioCommand(original, 'garden_plan_patch', { ...input, seed: 'not/a/slug' });
    assert.ok(!invalidSeed.ok && invalidSeed.error.code === 'invalid_input');
    // Paste the exact browser favorite, including its version, without editing it for an IDE.
    const favorite = { version: 1, ...input };
    const portable = run(['call', 'garden_plan_patch', '--input', '-'], JSON.stringify(favorite));
    assert.equal(portable.exitCode, 0, JSON.stringify(portable.payload));
    assert.deepEqual(portable.payload, { ok: true, result: first.result });
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'garden_plan_patch' && tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => tool.name === 'garden_propose_patch'));
        const fromMcp = await client.callTool({ name: 'garden_plan_patch', arguments: favorite });
        assert.equal(fromMcp.isError, false);
        assert.deepEqual(fromMcp.structuredContent, portable.payload);
    } finally {
        await client.close();
    }
});

test('paired Garden proposal regenerates allowed source and submits it as a track draft only', async () => {
    const input = { trackId: 'bass', seed: 'subsoil', depth: 'gentle', branch: 0 };
    const session = globalThis.crypto.randomUUID();
    const calls: Array<{ method?: string; url: string; body: unknown }> = [];
    const request: typeof fetch = async (url, options) => {
        const href = String(url);
        calls.push({ url: href, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        const status = href.endsWith('/drafts') ? 'pending' : 'staged';
        return Response.json({ ok: true, result: { requestId: 'garden-bass', status } });
    };
    const reader = createStudioLiveClient(session, 'X'.repeat(43), false, request);
    const writer = createStudioLiveClient(session, 'X'.repeat(43), true, request);
    assert.ok(!reader.tools.some(({ id }) => id === 'garden_propose_patch'));
    assert.ok(writer.tools.some(({ id, mutates }) => id === 'garden_propose_patch' && mutates));
    const generated = await reader.run('garden_plan_patch', input);
    assert.ok(generated.ok);
    const plan = generated.result.plan as Record<string, unknown>;
    const proposal = { plan, baseRevision: 3, requestId: 'garden-bass' };
    assert.equal(calls.length, 0, 'Planning should not touch the browser.');
    const denied = await reader.run('garden_propose_patch', proposal);
    assert.ok(!denied.ok && denied.error.code === 'unknown_tool');
    const spoofed = await writer.run('garden_propose_patch', { ...proposal, source: 's("pink")' });
    assert.ok(!spoofed.ok && spoofed.error.code === 'invalid_input');
    const spoofedPlan = await writer.run('garden_propose_patch', { ...proposal, plan: { ...plan, source: 's("pink")' } });
    assert.ok(!spoofedPlan.ok && spoofedPlan.error.code === 'invalid_input');
    const invalidVersion = await writer.run('garden_propose_patch', { ...proposal, plan: { ...plan, version: 999 } });
    assert.ok(!invalidVersion.ok && invalidVersion.error.code === 'invalid_input');
    assert.equal(calls.length, 0, 'Unauthorized or malformed proposals must not reach the broker.');
    const pending = await writer.run('garden_propose_patch', proposal);
    assert.deepEqual(pending, { ok: true, result: { requestId: 'garden-bass', status: 'pending' } });
    assert.deepEqual(calls[0], {
        url: `http://127.0.0.1:43761/v1/sessions/${session}/drafts`, method: 'POST',
        body: { trackId: 'bass', source: generated.result.source, baseRevision: 3, requestId: 'garden-bass' },
    });
    assert.deepEqual(await writer.run('paired_draft_status', { requestId: 'garden-bass' }), {
        ok: true, result: { requestId: 'garden-bass', status: 'staged' },
    });
    assert.equal(calls[1].method, 'GET');
    assert.ok(calls[1].url.endsWith('/requests/garden-bass'));
});

test('SSNN preset planning through CLI and MCP carries no execution privileges', { timeout: 15_000 }, async () => {
    const input = { presetId: 3, baseRevision: 6, overrides: { morph: 0.25, mgain: 1.3 } };
    const portable = run(['call', 'ssnn_plan_preset', '--input', '-'], JSON.stringify(input));
    assert.equal(portable.exitCode, 0);
    assert.deepEqual(portable.payload.result, { plan: { ...input, version: 1 }, name: 'LM12', browserApprovalRequired: true });
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'ssnn_list_presets' && tool.annotations?.readOnlyHint));
        assert.ok(tools.some((tool) => tool.name === 'ssnn_plan_preset' && tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => /^ssnn_(propose|apply|start|listen)/.test(tool.name)));
        const mcp = await client.callTool({ name: 'ssnn_plan_preset', arguments: input });
        assert.equal(mcp.isError, false);
        assert.deepEqual(mcp.structuredContent, portable.payload);
    } finally {
        await client.close();
    }
});

test('CLI lists SSNN factory presets without needing a project or input file', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, 'call', 'ssnn_list_presets'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.ok, true);
    assert.deepEqual(reply.result.presets.map((preset: { id: number }) => preset.id), [1, 2, 3]);
});

test('paired SSNN inspect permits only the allowlisted snapshot and propose uses only the review lane', async () => {
    const session = globalThis.crypto.randomUUID();
    const ssnn = getSsnnSnapshot(createDefaultSSNNState(), 6);
    assert.ok(ssnn);
    let studioSnapshot: unknown = ssnn;
    const requests: Array<{ method?: string; url: string; body: unknown }> = [];
    const request: typeof fetch = async (url, options) => {
        const href = String(url);
        requests.push({ url: href, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        if (href.endsWith('/project')) return Response.json({ ok: true, result: { ssnn: studioSnapshot } });
        if (href.endsWith('/ssnn-drafts')) return Response.json({ ok: true, result: { requestId: 'ssnn-morph', status: 'pending' } });
        return Response.json({ ok: true, result: { requestId: 'ssnn-morph', status: 'staged' } });
    };
    const reader = createStudioLiveClient(session, 'X'.repeat(43), false, request);
    const writer = createStudioLiveClient(session, 'X'.repeat(43), true, request);
    assert.ok(reader.tools.some(({ id, mutates }) => id === 'ssnn_inspect' && !mutates));
    assert.ok(!reader.tools.some(({ id }) => id === 'ssnn_propose_preset'));
    assert.ok(writer.tools.some(({ id, mutates }) => id === 'ssnn_propose_preset' && mutates));
    assert.deepEqual(await reader.run('ssnn_inspect', {}), { ok: true, result: { ssnn } });
    studioSnapshot = undefined;
    const absent = await reader.run('ssnn_inspect', {});
    assert.ok(!absent.ok && absent.error.code === 'ssnn_unavailable');
    studioSnapshot = { ...ssnn, isEnabled: true, specListen: true };
    const forbiddenSnapshot = await reader.run('ssnn_inspect', {});
    assert.ok(!forbiddenSnapshot.ok && forbiddenSnapshot.error.code === 'invalid_bridge_reply');

    const input = { presetId: 1, baseRevision: 6, overrides: { wetDry: 0.7 } };
    const prepared = await reader.run('ssnn_plan_preset', input);
    assert.ok(prepared.ok);
    assert.equal(requests.length, 3, 'Planning did not query the browser.');
    const plan = { ...input, version: 1 };
    const args = { plan, requestId: 'ssnn-morph' };
    const refused = await reader.run('ssnn_propose_preset', args);
    assert.ok(!refused.ok && refused.error.code === 'unknown_tool');
    const illegal = await writer.run('ssnn_propose_preset', { ...args, plan: { ...plan, overrides: { specListen: true } } });
    assert.ok(!illegal.ok && illegal.error.code === 'invalid_input');
    assert.equal(requests.length, 3);
    assert.deepEqual(await writer.run('ssnn_propose_preset', args), { ok: true, result: { requestId: 'ssnn-morph', status: 'pending' } });
    assert.deepEqual(requests[3], {
        url: `http://127.0.0.1:43761/v1/sessions/${session}/ssnn-drafts`, method: 'POST', body: args,
    });
    assert.deepEqual(await writer.run('paired_draft_status', { requestId: 'ssnn-morph' }), {
        ok: true, result: { requestId: 'ssnn-morph', status: 'staged' },
    });
});

test('Voice Lab preset planning through CLI and MCP exposes effects, not Voice Lab devices or assets', { timeout: 15_000 }, async () => {
    const input = { presetId: 'robotic', baseRevision: 6, overrides: { pitch: -3, speed: 1.15, highCut: 7500 } };
    const portable = run(['call', 'voice_plan_preset', '--input', '-'], JSON.stringify(input));
    assert.equal(portable.exitCode, 0, JSON.stringify(portable.payload));
    assert.deepEqual(portable.payload.result, { plan: { ...input, version: 1 }, label: 'Robotic Voice', browserApprovalRequired: true });
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'voice_list_presets' && tool.annotations?.readOnlyHint));
        assert.ok(tools.some((tool) => tool.name === 'voice_plan_preset' && tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => /^voice_(propose|apply|play|record|synthesize)/.test(tool.name)));
        const mcp = await client.callTool({ name: 'voice_plan_preset', arguments: input });
        assert.equal(mcp.isError, false);
        assert.deepEqual(mcp.structuredContent, portable.payload);
    } finally {
        await client.close();
    }
});

test('paired Voice Lab inspection and proposal keep media out of all tool payloads', async () => {
    const session = globalThis.crypto.randomUUID();
    const voice = getVoiceSnapshot('neutral', DEFAULT_EFFECT_SETTINGS, 6);
    assert.ok(voice);
    let studioSnapshot: unknown = voice;
    const calls: Array<{ method?: string; url: string; body: unknown }> = [];
    const request: typeof fetch = async (url, options) => {
        const href = String(url);
        calls.push({ url: href, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        if (href.endsWith('/project')) return Response.json({ ok: true, result: { voice: studioSnapshot } });
        if (href.endsWith('/voice-drafts')) return Response.json({ ok: true, result: { requestId: 'voice-fx', status: 'pending' } });
        return Response.json({ ok: true, result: { requestId: 'voice-fx', status: 'staged' } });
    };
    const reader = createStudioLiveClient(session, 'X'.repeat(43), false, request);
    const writer = createStudioLiveClient(session, 'X'.repeat(43), true, request);
    assert.ok(reader.tools.some(({ id, mutates }) => id === 'voice_inspect' && !mutates));
    assert.ok(!reader.tools.some(({ id }) => id === 'voice_propose_preset'));
    assert.ok(writer.tools.some(({ id, mutates }) => id === 'voice_propose_preset' && mutates));
    assert.deepEqual(await reader.run('voice_inspect', {}), { ok: true, result: { voice } });
    studioSnapshot = undefined;
    const absent = await reader.run('voice_inspect', {});
    assert.ok(!absent.ok && absent.error.code === 'voice_unavailable');
    studioSnapshot = { ...voice, text: 'unpublishable', clips: [] };
    const protectedSnapshot = await reader.run('voice_inspect', {});
    assert.ok(!protectedSnapshot.ok && protectedSnapshot.error.code === 'invalid_bridge_reply');

    const input = { presetId: 'old_telephone', baseRevision: 6, overrides: { distortion: 0.1 } };
    const prepared = await reader.run('voice_plan_preset', input);
    assert.ok(prepared.ok);
    assert.equal(calls.length, 3, 'Planning must not query the browser.');
    const plan = { ...input, version: 1 };
    const args = { plan, requestId: 'voice-fx' };
    const refused = await reader.run('voice_propose_preset', args);
    assert.ok(!refused.ok && refused.error.code === 'unknown_tool');
    for (const unsafe of [
        { ...args, plan: { ...plan, text: 'speak' } },
        { ...args, plan: { ...plan, overrides: { audioUrl: 'https://example.invalid' } } },
        { ...args, apply: true },
    ]) {
        const illegal = await writer.run('voice_propose_preset', unsafe);
        assert.ok(!illegal.ok && illegal.error.code === 'invalid_input');
    }
    assert.equal(calls.length, 3);
    assert.deepEqual(await writer.run('voice_propose_preset', args), { ok: true, result: { requestId: 'voice-fx', status: 'pending' } });
    assert.deepEqual(calls[3], { url: `http://127.0.0.1:43761/v1/sessions/${session}/voice-drafts`, method: 'POST', body: args });
    assert.deepEqual(await writer.run('paired_draft_status', { requestId: 'voice-fx' }), { ok: true, result: { requestId: 'voice-fx', status: 'staged' } });
});

test('bundled DJ set planning is identical through CLI, snapshot MCP and a paired tool client', { timeout: 15_000 }, async () => {
    const args = { decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'B', bars: 4 } };
    const listing = run(['call', 'dj_list_demo_tracks']);
    assert.equal(listing.exitCode, 0);
    assert.equal(listing.payload.result.tracks.length, 2);
    const portable = run(['call', 'dj_plan_set', '--input', '-'], JSON.stringify(args));
    assert.equal(portable.exitCode, 0, JSON.stringify(portable.payload));
    assert.deepEqual(portable.payload.result.plan, { version: 1, ...args });
    assert.equal(portable.payload.result.browserApprovalRequired, true);
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'dj_list_demo_tracks' && tool.annotations?.readOnlyHint));
        assert.ok(tools.some((tool) => tool.name === 'dj_plan_set' && tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => /^dj_(apply|perform|load|play|record|export)/.test(tool.name)));
        assert.deepEqual((await client.callTool({ name: 'dj_plan_set', arguments: args })).structuredContent, portable.payload);
    } finally {
        await client.close();
    }
    for (const writable of [false, true]) {
        let bridgeRequests = 0;
        const paired = createStudioLiveClient(globalThis.crypto.randomUUID(), 'X'.repeat(43), writable, async () => {
            bridgeRequests++;
            throw new Error('Bundled set plans never touch the bridge.');
        });
        assert.ok(paired.tools.some(({ id, mutates }) => id === 'dj_plan_set' && !mutates));
        assert.deepEqual(await paired.run('dj_list_demo_tracks', {}), listing.payload);
        assert.deepEqual(await paired.run('dj_plan_set', args), portable.payload);
        const forbidden = await paired.run('dj_load_set', portable.payload.result);
        assert.ok(!forbidden.ok && forbidden.error.code === 'unknown_tool');
        assert.equal(bridgeRequests, 0);
    }
});

test('artist download discovery is read-only in CLI, MCP and paired IDEs', { timeout: 15_000 }, async () => {
    const listing = run(['call', 'dj_list_downloads']);
    assert.equal(listing.exitCode, 0);
    assert.equal(listing.payload.result.mode, 'manual_download');
    assert.equal(listing.payload.result.browserFileImportRequired, true);
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'dj_list_downloads' && tool.annotations?.readOnlyHint));
        const mcp = await client.callTool({ name: 'dj_list_downloads' });
        assert.equal(mcp.isError, false);
        assert.deepEqual(mcp.structuredContent, listing.payload);
    } finally {
        await client.close();
    }
    let bridgeRequests = 0;
    const paired = createStudioLiveClient(globalThis.crypto.randomUUID(), 'X'.repeat(43), false, async () => {
        bridgeRequests++;
        throw new Error('Catalog discovery must not call the bridge.');
    });
    assert.deepEqual(await paired.run('dj_list_downloads', {}), listing.payload);
    assert.equal(bridgeRequests, 0);
});

test('mixer proposals are identical through CLI and snapshot MCP without changing tracks or transport', { timeout: 15_000 }, async () => {
    const input = { baseRevision: 12, operations: [
        { type: 'set_tempo', bpm: 126 }, { type: 'set_gain', trackId: 'drums', gain: 0.75 },
        { type: 'set_scale', scale: 'D dorian' },
    ] };
    const cli = run(['call', 'mixer_plan_edit', '--input', '-'], JSON.stringify(input));
    assert.equal(cli.exitCode, 0, JSON.stringify(cli.payload));
    assert.deepEqual(cli.payload.result, { plan: { ...input, version: 1 }, browserApprovalRequired: true });
    const client = await startMcp();
    try {
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'mixer_plan_edit' && tool.annotations?.readOnlyHint));
        assert.ok(!tools.some((tool) => /^mixer_(inspect|propose|apply|play)/.test(tool.name)));
        assert.deepEqual((await client.callTool({ name: 'mixer_plan_edit', arguments: input })).structuredContent, cli.payload);
    } finally {
        await client.close();
    }
});

test('paired mixer tools expose read-only settings and route bounded proposals for review only', async () => {
    const session = globalThis.crypto.randomUUID();
    const track = { gain: 1, muted: false, solo: false, fx: { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } };
    const mixer = mixerSnapshotSchema.parse({ revision: 5, bpm: 120, scale: 'C minor', tracks: { drums: track, bass: track, melody: track, voice: track, fx: track } });
    let snapshot: unknown = mixer;
    const calls: Array<{ method?: string; url: string; body: unknown }> = [];
    const request: typeof fetch = async (url, options) => {
        const href = String(url);
        calls.push({ url: href, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        if (href.endsWith('/project')) return Response.json({ ok: true, result: { mixer: snapshot } });
        if (href.endsWith('/mixer-drafts')) return Response.json({ ok: true, result: { requestId: 'mixer-demo', status: 'pending' } });
        return Response.json({ ok: true, result: { requestId: 'mixer-demo', status: 'staged' } });
    };
    const reader = createStudioLiveClient(session, 'X'.repeat(43), false, request);
    const writer = createStudioLiveClient(session, 'X'.repeat(43), true, request);
    assert.ok(reader.tools.some(({ id, mutates }) => id === 'mixer_inspect' && !mutates));
    assert.ok(!reader.tools.some(({ id }) => id === 'mixer_propose_edit'));
    assert.ok(writer.tools.some(({ id, mutates }) => id === 'mixer_propose_edit' && mutates));
    assert.deepEqual(await reader.run('mixer_inspect', {}), { ok: true, result: { mixer } });
    snapshot = undefined;
    const absent = await reader.run('mixer_inspect', {});
    assert.ok(!absent.ok && absent.error.code === 'mixer_unavailable');
    snapshot = { ...mixer, isPlaying: true };
    const protectedSnapshot = await reader.run('mixer_inspect', {});
    assert.ok(!protectedSnapshot.ok && protectedSnapshot.error.code === 'invalid_bridge_reply');

    const input = { baseRevision: 5, operations: [{ type: 'set_scale', scale: 'D dorian' }] };
    const prepared = await reader.run('mixer_plan_edit', input);
    assert.ok(prepared.ok);
    const plan = { ...input, version: 1 };
    const args = { plan, requestId: 'mixer-demo' };
    const refused = await reader.run('mixer_propose_edit', args);
    assert.ok(!refused.ok && refused.error.code === 'unknown_tool');
    const hiddenTransport = await writer.run('mixer_propose_edit', { ...args, plan: { ...plan, operations: [{ type: 'play' }] } });
    assert.ok(!hiddenTransport.ok && hiddenTransport.error.code === 'invalid_input');
    assert.equal(calls.length, 3, 'Offline planning and invalid requests do not contact the bridge.');
    assert.deepEqual(await writer.run('mixer_propose_edit', args), { ok: true, result: { requestId: 'mixer-demo', status: 'pending' } });
    assert.deepEqual(calls[3], { url: `http://127.0.0.1:43761/v1/sessions/${session}/mixer-drafts`, method: 'POST', body: args });
    assert.deepEqual(await writer.run('paired_draft_status', { requestId: 'mixer-demo' }), { ok: true, result: { requestId: 'mixer-demo', status: 'staged' } });
});
