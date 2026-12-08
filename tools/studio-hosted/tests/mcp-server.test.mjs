// Tests for the MCP stdio server against the simulated hosted server.
// The harness in mcp-harness.mjs speaks newline-delimited JSON-RPC 2.0 like an IDE would.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { API_PREFIX } from '../contract.mjs';
import { FIXTURE, V12_FIXTURE, V12_PLANS, makeBrowser, withMock } from './helpers.mjs';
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

test('handshake exposes eleven tools with pairing-first instructions', async () => {
    await withMock(async (mock) => {
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            const init = await handshake(mcp);
            assert.equal(init.serverInfo.name, 'strudel-studio-hosted');
            assert.match(init.instructions, /hosted_pair_redeem/);
            assert.match(init.instructions, /no applied status/);
            assert.match(init.instructions, /null for requestIds/);
            assert.match(init.instructions, /hosted_transport/);
            assert.match(init.instructions, /hosted_lane_propose/);

            const tools = await mcp.request('tools/list');
            const names = tools.result.tools.map((tool) => tool.name);
            assert.deepEqual(names, [
                'hosted_pair_redeem', 'hosted_project_read', 'hosted_bass_read', 'hosted_draft_propose', 'hosted_request_status',
                'hosted_transport', 'hosted_command_status', 'hosted_lane_propose', 'hosted_dj_read', 'hosted_dj_propose_set', 'hosted_dj_perform',
                'hosted_multi_draft_propose', 'hosted_range_draft_propose',
                'hosted_pair_request', 'hosted_take_status', 'hosted_setlist_propose', 'hosted_cue_arm',
                'hosted_take_wait', 'hosted_slot_fill', 'hosted_perform', 'hosted_take_control', 'hosted_help',
            ]);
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
            assert.deepEqual(byName.hosted_lane_propose.inputSchema.required, ['lane', 'plan']);
            assert.deepEqual(byName.hosted_lane_propose.inputSchema.properties.lane.enum, ['arrangement', 'ssnn', 'voice', 'mixer', 'dj']);
            assert.deepEqual(byName.hosted_dj_read.inputSchema.properties, {});
            assert.equal(byName.hosted_dj_read.annotations.readOnlyHint, true);
            assert.deepEqual(byName.hosted_dj_perform.inputSchema.required, ['action']);
            assert.deepEqual(byName.hosted_dj_perform.inputSchema.properties.action.enum, ['play', 'perform_transition', 'stop']);
            assert.deepEqual(byName.hosted_multi_draft_propose.inputSchema.required, ['baseRevision', 'edits']);
            assert.deepEqual(byName.hosted_multi_draft_propose.inputSchema.properties.edits.minItems, 2);
            assert.equal(byName.hosted_multi_draft_propose.inputSchema.properties.edits.maxItems, 5);
            assert.equal(byName.hosted_multi_draft_propose.annotations.readOnlyHint, false);
            assert.deepEqual(byName.hosted_range_draft_propose.inputSchema.required, ['trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement']);
            assert.equal(byName.hosted_range_draft_propose.inputSchema.properties.start.maximum, 32_768);
            assert.equal(byName.hosted_range_draft_propose.inputSchema.properties.replacement.maxLength, 4096);
            assert.equal(byName.hosted_range_draft_propose.annotations.readOnlyHint, false);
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

test('v1.2 tools: shared DJ, lane plan, multi-track draft and DJ perform statuses', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start({ scopes: ['read', 'draft', 'perform'] });
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });

            const dj = await mcp.request('tools/call', { name: 'hosted_dj_read', arguments: {} });
            assert.equal(dj.result.isError, false);
            assert.equal(dj.result.structuredContent.djRevision, 4);

            const lane = await mcp.request('tools/call', { name: 'hosted_lane_propose', arguments: { lane: 'arrangement', plan: V12_PLANS.arrangement } });
            assert.equal(lane.result.isError, false);
            const laneId = lane.result.structuredContent.requestId;
            assert.match(laneId, /^[A-Za-z0-9_-]{1,80}$/, 'an omitted requestId is generated');
            assert.equal(lane.result.structuredContent.status, 'pending');
            const deliveredLane = await browser.sync();
            assert.equal(deliveredLane.body.result.pending.kind, 'arrangement');
            await browser.sync({ ack: { requestId: laneId, status: 'staged' } });
            const laneStatus = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: laneId } });
            assert.equal(laneStatus.result.isError, false);
            assert.equal(laneStatus.result.structuredContent.status, 'staged');
            assert.equal(laneStatus.result.structuredContent.kind, 'arrangement');
            assert.equal(laneStatus.result.structuredContent.applied, null);

            const multi = await mcp.request('tools/call', { name: 'hosted_multi_draft_propose', arguments: { baseRevision: FIXTURE.revision, edits: V12_PLANS.multiEdits } });
            assert.equal(multi.result.isError, false);
            const multiId = multi.result.structuredContent.requestId;
            assert.equal(multi.result.structuredContent.status, 'pending');
            const deliveredMulti = await browser.sync();
            assert.equal(deliveredMulti.body.result.pending.kind, 'multi_track');
            await browser.sync({ ack: { requestId: multiId, status: 'staged' } });
            const multiStaged = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: multiId } });
            assert.equal(multiStaged.result.isError, false);
            assert.equal(multiStaged.result.structuredContent.status, 'staged');
            assert.equal(multiStaged.result.structuredContent.applied, false);

            const appliedTracks = Object.fromEntries(V12_PLANS.multiEdits.map((edit) => [edit.trackId, `expr:${edit.source}`]));
            await browser.publish(appliedTracks, FIXTURE.revision + 1);
            const multiApplied = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: multiId } });
            assert.equal(multiApplied.result.isError, false);
            assert.equal(multiApplied.result.structuredContent.applied, true);

            // Range draft via stdio MCP (D9): read project -> hosted_range_draft_propose -> staged -> Apply -> Undo.
            const proj = await mcp.request('tools/call', { name: 'hosted_project_read', arguments: {} });
            assert.equal(proj.result.isError, false);
            const curRev = proj.result.structuredContent.revision;
            const curBass = proj.result.structuredContent.tracks.bass; // expr:note("e2 g2").s("triangle")
            const g2At = curBass.indexOf('g2');
            assert.ok(g2At > 0);
            const range = await mcp.request('tools/call', {
                name: 'hosted_range_draft_propose',
                arguments: {
                    trackId: 'bass',
                    baseRevision: curRev,
                    start: g2At,
                    end: g2At + 2,
                    expected: 'g2',
                    replacement: 'b1',
                },
            });
            assert.equal(range.result.isError, false);
            const rangeId = range.result.structuredContent.requestId;
            assert.match(rangeId, /^[A-Za-z0-9_-]{1,80}$/, 'an omitted requestId is generated');
            assert.equal(range.result.structuredContent.status, 'pending');
            const deliveredRange = await browser.sync();
            assert.equal(deliveredRange.body.result.pending.kind, 'range');
            assert.equal(deliveredRange.body.result.pending.requestId, rangeId);
            await browser.sync({ ack: { requestId: rangeId, status: 'staged' } });
            const rangeStaged = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: rangeId } });
            assert.equal(rangeStaged.result.isError, false);
            assert.equal(rangeStaged.result.structuredContent.status, 'staged');
            assert.equal(rangeStaged.result.structuredContent.kind, 'range');
            assert.equal(rangeStaged.result.structuredContent.applied, false);

            const splicedBass = `${curBass.slice(0, g2At)}b1${curBass.slice(g2At + 2)}`;
            await browser.publish({ bass: splicedBass }, curRev + 1);
            const rangeApplied = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: rangeId } });
            assert.equal(rangeApplied.result.structuredContent.applied, true);

            await browser.publish({ bass: curBass }, curRev + 2);
            const rangeUndone = await mcp.request('tools/call', { name: 'hosted_request_status', arguments: { requestId: rangeId } });
            assert.equal(rangeUndone.result.structuredContent.applied, false);

            const play = await mcp.request('tools/call', { name: 'hosted_dj_perform', arguments: { action: 'play', deck: 'A' } });
            assert.equal(play.result.isError, false);
            const playId = play.result.structuredContent.requestId;
            await browser.sync();
            await browser.sync({ commandAck: { requestId: playId, status: 'scheduled' } });
            const scheduled = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: playId } });
            assert.equal(scheduled.result.structuredContent.status, 'scheduled');

            const fade = await mcp.request('tools/call', { name: 'hosted_dj_perform', arguments: { action: 'perform_transition', planRequestId: 'plan-from-lane' } });
            assert.equal(fade.result.isError, false);
            const fadeId = fade.result.structuredContent.requestId;
            const deliveredFade = await browser.sync();
            assert.deepEqual(deliveredFade.body.result.command.command, { type: 'dj', action: 'perform_transition', planRequestId: 'plan-from-lane' });
            await browser.sync({ commandAck: { requestId: fadeId, status: 'scheduled' } });
            await browser.sync({ commandUpdate: { requestId: fadeId, status: 'completed' } });
            const completed = await mcp.request('tools/call', { name: 'hosted_command_status', arguments: { requestId: fadeId } });
            assert.equal(completed.result.structuredContent.status, 'completed');

            const badPlay = await mcp.request('tools/call', { name: 'hosted_dj_perform', arguments: { action: 'play' } });
            assert.equal(badPlay.result.isError, true);
            assert.equal(badPlay.result.structuredContent.error.code, 'invalid_deck');
        } finally {
            await mcp.stop();
        }
    });
});

test('v1.2 tools fail with dj_not_shared and lane_unavailable where the lane is not shared', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);
            const started = await browser.start({ scopes: ['read', 'draft'] });
            await mcp.request('tools/call', { name: 'hosted_pair_redeem', arguments: { code: started.body.result.code } });

            const dj = await mcp.request('tools/call', { name: 'hosted_dj_read', arguments: {} });
            assert.equal(dj.result.isError, true);
            assert.equal(dj.result.structuredContent.error.code, 'dj_not_shared');

            const lane = await mcp.request('tools/call', { name: 'hosted_lane_propose', arguments: { lane: 'mixer', plan: V12_PLANS.mixer } });
            assert.equal(lane.result.isError, true);
            assert.equal(lane.result.structuredContent.error.code, 'mixer_unavailable');

            const invalidLane = await mcp.request('tools/call', { name: 'hosted_lane_propose', arguments: { lane: 'guitar', plan: { version: 1 } } });
            assert.equal(invalidLane.result.isError, true);
            assert.equal(invalidLane.result.structuredContent.error.code, 'invalid_lane');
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
            assert.equal(tools.result.tools.length, 22);
        } finally {
            await mcp.stop();
        }
    });
});

test('Phase 4 & 5 stdio MCP tools: hosted_pair_request, hosted_take_status, hosted_setlist_propose, hosted_cue_arm, hosted_dj_propose_set', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const started = await browser.start({ scopes: ['read', 'draft', 'perform'] });
        assert.equal(started.ok, true);
        const mcp = startMcp({ args: ['--base-url', mock.url] });
        try {
            await handshake(mcp);

            // F-017: request pairing -> zero secret in tool reply -> browser approves -> second call finishes pairing.
            const req1 = await mcp.request('tools/call', { name: 'hosted_pair_request', arguments: { scopes: ['read', 'draft', 'perform'] } });
            assert.equal(req1.result.isError, false);
            const pendingReq = req1.result.structuredContent;
            assert.equal(pendingReq.status, 'pending');
            assert.equal('claimToken' in pendingReq, false);
            assert.equal('token' in pendingReq, false);

            const approveRes = await fetch(`${mock.url}${API_PREFIX}/owner/pair-requests/${pendingReq.requestId}/decide`, {
                method: 'POST',
                headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
                body: JSON.stringify({ decision: 'approve', sessionId: started.body.result.sessionId, ownerToken: started.body.result.ownerToken }),
            });
            assert.equal(approveRes.status, 200);

            const req2 = await mcp.request('tools/call', { name: 'hosted_pair_request', arguments: { requestId: pendingReq.requestId } });
            assert.equal(req2.result.isError, false);
            assert.equal(req2.result.structuredContent.status, 'approved');
            assert.equal('token' in req2.result.structuredContent, false);

            // hosted_take_status works read-only.
            const ts = await mcp.request('tools/call', { name: 'hosted_take_status', arguments: {} });
            assert.equal(ts.result.isError, false);
            assert.equal(ts.result.structuredContent.state, 'idle');

            // hosted_dj_propose_set stages a DJ plan.
            const djSet = await mcp.request('tools/call', { name: 'hosted_dj_propose_set', arguments: { requestId: 'stdio-dj-1', plan: V12_PLANS.dj } });
            assert.equal(djSet.result.isError, false);
            assert.equal(djSet.result.structuredContent.status, 'pending');
            // Stage DJ plan so single-pending slot is cleared.
            await browser.sync({ snapshot: V12_FIXTURE });
            await browser.sync({ snapshot: V12_FIXTURE, ack: { requestId: 'stdio-dj-1', status: 'staged' } });

            // hosted_setlist_propose + hosted_cue_arm lifecycle.
            const setlist = await mcp.request('tools/call', {
                name: 'hosted_setlist_propose',
                arguments: {
                    requestId: 'stdio-setlist-1',
                    plan: {
                        version: 1,
                        name: 'Sunrise Set',
                        cues: [{ id: 'c1', bar: 17, label: 'Drop', kind: 'score', source: 's("bd*4")' }],
                    },
                },
            });
            assert.equal(setlist.result.isError, false);
            assert.equal(setlist.result.structuredContent.status, 'pending');

            const arm = await mcp.request('tools/call', {
                name: 'hosted_cue_arm',
                arguments: {
                    requestId: 'stdio-cue-1',
                    setlistRequestId: 'stdio-setlist-1',
                    cueId: 'c1',
                    timing: { takeId: 'take-1', afterBar: 8, quantize: 'next_phrase' },
                },
            });
            assert.equal(arm.result.isError, false);
            assert.equal(arm.result.structuredContent.status, 'pending');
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
