// Wire-contract tests for the SIMULATED hosted server (tools/studio-hosted/mock-server.mjs).
// Raw fetch + browser role, so the contract itself is validated independently of the
// clients: receipts, transitions, pairing, origin rules, scopes and expiries.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_PREFIX, PAIR_CODE_PATTERN } from '../contract.mjs';
import { FIXTURE, TEST_ORIGIN, V12_FIXTURE, V12_LANES, V12_PLANS, makeBrowser, pairIde, withMock } from './helpers.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DRAFT_A = { requestId: 'wire-a', trackId: 'bass', baseRevision: FIXTURE.revision, source: 'note("e2 e2 g2 b2").s("triangle")' };

const agentCall = async (mock, method, path, { token, body, origin } = {}) => {
    const response = await fetch(`${mock.url}${API_PREFIX}${path}`, {
        method,
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(origin ? { origin } : {}),
            ...(body ? {} : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, ok: response.ok, body: await response.json() };
};

// Raw pairing so the wire tests hold the client token themselves (the HTTP client
// never exposes it). Returns {sessionId, token, scopes, expiresAt}.
async function rawPair(mock, browser, scopes = ['read', 'draft']) {
    const started = await browser.start({ scopes });
    assert.equal(started.ok, true, `pair/start failed: ${JSON.stringify(started.body)}`);
    const redeem = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: started.body.result.code } });
    assert.equal(redeem.body.ok, true, `pair/redeem failed: ${JSON.stringify(redeem.body)}`);
    return redeem.body.result;
}

test('pair/start requires the exact origin and mints one-use codes without leaking client tokens', async () => {
    await withMock(async (mock) => {
        const noOrigin = await agentCall(mock, 'POST', '/pair/start', { body: { scopes: ['read', 'draft'], snapshot: FIXTURE } });
        assert.equal(noOrigin.status, 403);
        assert.equal(noOrigin.body.error.code, 'invalid_origin');

        const wrongOrigin = await agentCall(mock, 'POST', '/pair/start', { origin: 'https://evil.example', body: { scopes: ['read', 'draft'], snapshot: FIXTURE } });
        assert.equal(wrongOrigin.body.error.code, 'invalid_origin');

        const okOrigin = await agentCall(mock, 'POST', '/pair/start', { origin: TEST_ORIGIN, body: { scopes: ['read', 'draft'], snapshot: FIXTURE } });
        assert.equal(okOrigin.ok, true);
        assert.match(okOrigin.body.result.sessionId, UUID_PATTERN);
        assert.match(okOrigin.body.result.ownerToken, TOKEN_PATTERN);
        assert.match(okOrigin.body.result.code, PAIR_CODE_PATTERN);
        assert.equal(typeof okOrigin.body.result.expiresAt, 'number');
        assert.equal('token' in okOrigin.body.result, false, 'pair/start never returns a client token');
        assert.equal(okOrigin.body.result.pairExpiresAt <= okOrigin.body.result.expiresAt, true);
    });
});

test('redeem is single-use, returns the scoped client token once, and rejects browser contexts', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const started = await browser.start();
        assert.equal(started.ok, true);

        const withOrigin = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: started.body.result.code }, origin: TEST_ORIGIN });
        assert.equal(withOrigin.status, 403);
        assert.equal(withOrigin.body.error.code, 'invalid_origin');

        const redeem = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: started.body.result.code } });
        assert.equal(redeem.ok, true);
        assert.deepEqual(redeem.body.result.scopes, ['read', 'draft']);
        assert.match(redeem.body.result.token, TOKEN_PATTERN);
        assert.equal(typeof redeem.body.result.expiresAt, 'number');

        const replay = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: started.body.result.code } });
        assert.equal(replay.status, 401);
        assert.equal(replay.body.error.code, 'invalid_pair_code');

        const garbage = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: 'zzzzzzzzzzzzzzzzzzzzzzzz' } });
        assert.equal(garbage.status, 401);
        assert.equal(garbage.body.error.code, 'invalid_pair_code');

        const malformed = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: 'short' } });
        assert.equal(malformed.status, 400);
        assert.equal(malformed.body.error.code, 'invalid_input');
    });
});

test('project read needs a valid client token and the read scope; track values are text', async () => {
    await withMock(async (mock) => {
        const { client, pairing } = await pairIde(mock, makeBrowser(mock));
        assert.deepEqual(pairing.scopes, ['read', 'draft']);

        const project = await client.getProject();
        assert.equal(project.revision, FIXTURE.revision);
        assert.equal(project.tracks.bass, FIXTURE.tracks.bass);
        assert.equal(typeof project.tracks.bass, 'string');

        const readonly = await pairIde(mock, makeBrowser(mock), { scopes: ['read'] });
        assert.equal((await readonly.client.getProject()).revision, FIXTURE.revision);
        await assert.rejects(readonly.client.getRequest('wire-a'), (error) => error.code === 'insufficient_scope');

        const badToken = await agentCall(mock, 'GET', `/sessions/${(await pairIde(mock, makeBrowser(mock))).pairing.sessionId}/project`, { token: 'x'.repeat(43) });
        assert.equal(badToken.status, 401);
        assert.equal(badToken.body.error.code, 'unauthorized');
    });
});

test('draft receipts carry no baseRevision and no applied; dedup, conflicts and limits match the contract', async () => {
    await withMock(async (mock) => {
        const { client } = await pairIde(mock, makeBrowser(mock));

        const receipt = await client.proposeDraft(DRAFT_A);
        assert.deepEqual(Object.keys(receipt).sort(), ['expiresAt', 'requestId', 'status']);
        assert.equal(receipt.status, 'pending');
        assert.equal(typeof receipt.expiresAt, 'number');

        const replay = await client.proposeDraft(DRAFT_A);
        assert.deepEqual(replay, receipt, 'identical retry replays the same receipt');

        await assert.rejects(client.proposeDraft({ ...DRAFT_A, source: 'note("g1").s("triangle")' }), (error) => error.code === 'request_conflict');
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'wire-stale', baseRevision: FIXTURE.revision - 1 }), (error) => error.code === 'revision_conflict');
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'wire-empty', source: '   ' }), (error) => error.code === 'invalid_draft');
        // The client validates these locally before any network call:
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'wire-track', trackId: 'guitar' }), (error) => error.code === 'invalid_track');
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'bad id!' }), (error) => error.code === 'invalid_request_id');
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'wire-second' }), (error) => error.code === 'draft_pending', 'a second draft while one is pending is rejected');
        await assert.rejects(client.getRequest('missing-1'), (error) => error.code === 'request_not_found');
    });
});

test('sync delivers, ack staging persists, another track edit leaves staged untouched', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);

        const receipt = await client.proposeDraft(DRAFT_A);
        assert.equal(receipt.status, 'pending');

        const delivered = await browser.sync();
        assert.equal(delivered.ok, true);
        assert.equal(delivered.body.result.paired, true);
        assert.equal(delivered.body.result.pending.requestId, DRAFT_A.requestId);
        assert.equal(delivered.body.result.pending.baseRevision, FIXTURE.revision);
        assert.equal(delivered.body.result.pending.trackId, 'bass');

        const ack = await browser.sync({ ack: { requestId: DRAFT_A.requestId, status: 'staged' } });
        assert.equal(ack.ok, true);
        assert.equal(ack.body.result.pending, null, 'no more pending drafts after the ack');
        assert.equal((await client.getRequest(DRAFT_A.requestId)).status, 'staged');

        // The musician edits the drums: revision moves, the staged draft stays staged.
        const published = await browser.publish({ drums: 's("bd sd bd sd")' }, FIXTURE.revision + 1);
        assert.equal(published.ok, true);
        assert.equal((await client.getRequest(DRAFT_A.requestId)).status, 'staged', 'staged stays staged');
        assert.equal((await client.getProject()).revision, FIXTURE.revision + 1);
    });
});

test('a pending draft is auto-rejected when the browser revision moved before the ack', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await client.proposeDraft(DRAFT_A);

        const moved = await browser.publish({ drums: 's("bd hh")' }, FIXTURE.revision + 1);
        assert.equal(moved.ok, true);
        assert.equal(moved.body.result.pending, null, 'the moved pending draft is not delivered');

        const view = await client.getRequest(DRAFT_A.requestId);
        assert.equal(view.status, 'rejected');
        assert.match(view.reason, /browser project changed/);
    });
});

test('invalid_ack: the browser cannot ack a draft it never received', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        await pairIde(mock, browser);
        const early = await browser.sync({ ack: { requestId: 'never-delivered', status: 'staged' } });
        assert.equal(early.status, 409);
        assert.equal(early.body.error.code, 'invalid_ack');
    });
});

test('pending drafts expire by time; acking an expired draft is a no-op', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        // Short command TTL so a small clock jump expires the draft without killing
        // the 30s browser lease.
        const receipt = await client.proposeDraft({ ...DRAFT_A, requestId: 'wire-expire', source: 'note("d2 d2").s("triangle")' });
        await browser.sync();
        await mock.control({ action: 'advance_clock', ms: 1_100 });

        const expired = await client.getRequest('wire-expire');
        assert.equal(expired.status, 'expired');
        assert.equal(expired.expiresAt, receipt.expiresAt);

        const lateAck = await browser.sync({ ack: { requestId: 'wire-expire', status: 'staged' } });
        assert.equal(lateAck.ok, true, 'ack on an expired delivered draft is accepted');
        assert.equal((await client.getRequest('wire-expire')).status, 'expired', 'but nothing transitions');
    }, { commandTtlMs: 1_000 });
});

test('without browser heartbeats the session lease dies and every IDE call is unauthorized', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await mock.control({ action: 'advance_clock', ms: 31_000 });
        await assert.rejects(client.getProject(), (error) => error.code === 'unauthorized');
        const sync = await browser.sync();
        assert.equal(sync.status, 401);
    });
});

test('browser snapshots are monotonic: regressions and silent edits are revision_conflict', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        await pairIde(mock, browser);
        await browser.publish({ drums: 's("bd hh")' }, FIXTURE.revision + 1);

        const regress = await fetch(`${mock.url}${API_PREFIX}/owner/${browser.sessionId}/sync`, {
            method: 'POST',
            headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', authorization: `Bearer ${browser.ownerToken}` },
            body: JSON.stringify({ snapshot: { revision: FIXTURE.revision, tracks: FIXTURE.tracks } }),
        });
        assert.equal(regress.status, 409);
        assert.equal((await regress.json()).error.code, 'revision_conflict');

        const sameRevisionEdit = await browser.sync();
        assert.equal(sameRevisionEdit.ok, true, 'identical snapshot at the same revision is fine');
    });
});

test('revoke deletes the session: every IDE call becomes unauthorized', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        const revoked = await browser.revoke();
        assert.equal(revoked.ok, true);
        assert.deepEqual(revoked.body.result, { revoked: true });
        await assert.rejects(client.getProject(), (error) => error.code === 'unauthorized');
        await assert.rejects(client.proposeDraft(DRAFT_A), (error) => error.code === 'unauthorized');
        const syncAfter = await browser.sync();
        assert.equal(syncAfter.status, 401);
    });
});

test('the force_status control can inject a stray applied field into a raw receipt', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const started = await browser.start();
        assert.equal(started.ok, true);
        const redeem = await agentCall(mock, 'POST', '/pair/redeem', { body: { code: started.body.result.code } });
        const { sessionId, token } = redeem.body.result;
        const { StudioHostedHttpClient } = await import('../http-client.mjs');

        const rawClient = new StudioHostedHttpClient({ baseUrl: mock.url, session: sessionId, token, timeoutMs: 1500 });
        const draft = { ...DRAFT_A };
        await rawClient.proposeDraft(draft);
        await mock.control({ action: 'force_status', sessionId, requestId: draft.requestId, status: 'staged', applied: true });

        const raw = await agentCall(mock, 'GET', `/sessions/${sessionId}/requests/${draft.requestId}`, { token });
        assert.equal(raw.body.result.applied, true, 'the raw receipt carries the injected field');

        assert.equal('applied' in (await rawClient.getRequest(draft.requestId)), false, 'the client strips the stray field');
    });
});

test('agent routes reject any Origin header', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { pairing } = await pairIde(mock, browser);
        const res = await fetch(`${mock.url}${API_PREFIX}/sessions/${pairing.sessionId}/project`, {
            headers: { origin: TEST_ORIGIN, authorization: `Bearer ${pairing.sessionId}` },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error.code, 'invalid_origin');
    });
});

test('commands: perform scope, strict body, dedupe and request_conflict', async () => {
    await withMock(async (mock) => {
        const readonly = await rawPair(mock, makeBrowser(mock), ['read', 'draft']);
        const denied = await agentCall(mock, 'POST', `/sessions/${readonly.sessionId}/commands`, {
            token: readonly.token,
            body: { requestId: 'cmd-denied', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(denied.status, 403);
        assert.equal(denied.body.error.code, 'insufficient_scope');
        const deniedStatus = await agentCall(mock, 'GET', `/sessions/${readonly.sessionId}/commands/cmd-denied`, { token: readonly.token });
        assert.equal(deniedStatus.status, 403);
        assert.equal(deniedStatus.body.error.code, 'insufficient_scope');

        const perform = await rawPair(mock, makeBrowser(mock), ['read', 'draft', 'perform']);
        const path = `/sessions/${perform.sessionId}/commands`;
        const valid = await agentCall(mock, 'POST', path, {
            token: perform.token,
            body: { requestId: 'cmd-wire-1', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(valid.ok, true);
        assert.equal(valid.body.result.requestId, 'cmd-wire-1');
        assert.equal(valid.body.result.status, 'pending');
        assert.equal(typeof valid.body.result.expiresAt, 'number');

        const replay = await agentCall(mock, 'POST', path, {
            token: perform.token,
            body: { requestId: 'cmd-wire-1', command: { type: 'transport', action: 'start' } },
        });
        assert.deepEqual(replay.body, valid.body, 'identical retry replays the receipt');

        const conflict = await agentCall(mock, 'POST', path, {
            token: perform.token,
            body: { requestId: 'cmd-wire-1', command: { type: 'transport', action: 'stop' } },
        });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error.code, 'request_conflict');

        for (const body of [
            { requestId: 'cmd-bad-action', command: { type: 'transport', action: 'pause' } },
            { requestId: 'cmd-bad-type', command: { type: 'draft', action: 'start' } },
            { requestId: 'bad id!', command: { type: 'transport', action: 'start' } },
            { requestId: 'cmd-extra', command: { type: 'transport', action: 'start' }, extra: true },
        ]) {
            const bad = await agentCall(mock, 'POST', path, { token: perform.token, body });
            assert.equal(bad.status, 400, JSON.stringify(body));
            assert.equal(bad.body.error.code, 'invalid_input');
        }

        const unknown = await agentCall(mock, 'GET', `${path}/cmd-missing`, { token: perform.token });
        assert.equal(unknown.status, 404);
        assert.equal(unknown.body.error.code, 'request_not_found');

        const status = await agentCall(mock, 'GET', `${path}/cmd-wire-1`, { token: perform.token });
        assert.equal(status.body.result.status, 'pending');
        assert.equal('applied' in status.body.result, false, 'command receipts carry no applied field');
    });
});

test('commands are delivered one at a time and commandAck moves pending to scheduled or rejected', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const perform = await rawPair(mock, browser, ['read', 'draft', 'perform']);
        const path = `/sessions/${perform.sessionId}/commands`;
        await agentCall(mock, 'POST', path, { token: perform.token, body: { requestId: 'cmd-1', command: { type: 'transport', action: 'start' } } });
        await agentCall(mock, 'POST', path, { token: perform.token, body: { requestId: 'cmd-2', command: { type: 'transport', action: 'stop' } } });

        const first = await browser.sync();
        assert.equal(first.ok, true);
        assert.equal(first.body.result.command.requestId, 'cmd-1');
        assert.deepEqual(first.body.result.command.command, { type: 'transport', action: 'start' });
        assert.equal(typeof first.body.result.command.ttlMs, 'number');

        const premature = await browser.sync({ commandAck: { requestId: 'cmd-2', status: 'scheduled' } });
        assert.deepEqual(premature.body.result.commandAckResult, { requestId: 'cmd-2', accepted: false });
        assert.equal(premature.body.result.command.requestId, 'cmd-1', 'the delivered command is re-delivered until acked');

        const ackFirst = await browser.sync({ commandAck: { requestId: 'cmd-1', status: 'scheduled' } });
        assert.deepEqual(ackFirst.body.result.commandAckResult, { requestId: 'cmd-1', accepted: true });
        assert.equal(ackFirst.body.result.command.requestId, 'cmd-2', 'the next command is delivered in the same sync');
        assert.equal((await agentCall(mock, 'GET', `${path}/cmd-1`, { token: perform.token })).body.result.status, 'scheduled');

        const rejectSecond = await browser.sync({ commandAck: { requestId: 'cmd-2', status: 'rejected', reason: 'user_action_required' } });
        assert.deepEqual(rejectSecond.body.result.commandAckResult, { requestId: 'cmd-2', accepted: true });
        assert.equal(rejectSecond.body.result.command, null);
        const rejected = await agentCall(mock, 'GET', `${path}/cmd-2`, { token: perform.token });
        assert.equal(rejected.body.result.status, 'rejected');
        assert.equal(rejected.body.result.reason, 'user_action_required');

        const replayAck = await browser.sync({ commandAck: { requestId: 'cmd-1', status: 'scheduled' } });
        assert.deepEqual(replayAck.body.result.commandAckResult, { requestId: 'cmd-1', accepted: false }, 'at-most-once execution');
    });
});

test('pending commands expire by time; retries replay expired and late acks are rejected', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const perform = await rawPair(mock, browser, ['read', 'draft', 'perform']);
        const path = `/sessions/${perform.sessionId}/commands`;
        const queued = await agentCall(mock, 'POST', path, {
            token: perform.token,
            body: { requestId: 'cmd-exp', command: { type: 'transport', action: 'start' } },
        });
        await mock.control({ action: 'advance_clock', ms: 1_100 });
        const expired = await agentCall(mock, 'GET', `${path}/cmd-exp`, { token: perform.token });
        assert.equal(expired.body.result.status, 'expired');
        assert.equal(expired.body.result.expiresAt, queued.body.result.expiresAt);

        const retry = await agentCall(mock, 'POST', path, {
            token: perform.token,
            body: { requestId: 'cmd-exp', command: { type: 'transport', action: 'start' } },
        });
        assert.deepEqual(retry.body, expired.body, 'retrying never revives an expired command');

        const lateAck = await browser.sync({ commandAck: { requestId: 'cmd-exp', status: 'scheduled' } });
        assert.deepEqual(lateAck.body.result.commandAckResult, { requestId: 'cmd-exp', accepted: false });
        assert.equal(lateAck.body.result.command, null);
        assert.equal((await agentCall(mock, 'GET', `${path}/cmd-exp`, { token: perform.token })).body.result.status, 'expired');
    }, { performCommandTtlMs: 1_000 });
});

test('v1.2 lane drafts: sharing, baseRevision, dedupe, draft_pending and lane_unavailable', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const client = await rawPair(mock, browser, ['read', 'draft']);
        const path = `/sessions/${client.sessionId}/arrange-drafts`;
        const body = { requestId: 'wire-lane-1', plan: V12_PLANS.arrangement };

        const first = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.equal(first.status, 200);
        assert.equal(first.body.result.requestId, 'wire-lane-1');
        assert.equal(first.body.result.status, 'pending');
        const replay = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.deepEqual(replay.body, first.body, 'identical retry replays the receipt');

        const conflict = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { ...body, plan: { ...V12_PLANS.arrangement, command: { type: 'set_loop', startBar: 0, endBar: 2, enabled: true } } },
        });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error.code, 'request_conflict');

        const second = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-lane-2', plan: V12_PLANS.arrangement },
        });
        assert.equal(second.status, 409);
        assert.equal(second.body.error.code, 'draft_pending');

        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'arrangement');
        assert.equal(delivered.body.result.pending.plan.baseRevision, V12_PLANS.arrangement.baseRevision);
        const ack = await browser.sync({ ack: { requestId: 'wire-lane-1', status: 'staged' } });
        assert.equal(ack.ok, true);
        const staged = await agentCall(mock, 'GET', `/sessions/${client.sessionId}/requests/wire-lane-1`, { token: client.token });
        assert.equal(staged.body.result.status, 'staged');

        const unavailable = await agentCall(mock, 'POST', `/sessions/${client.sessionId}/mixer-drafts`, {
            token: client.token,
            body: { requestId: 'wire-mixer-1', plan: V12_PLANS.mixer },
        });
        assert.equal(unavailable.status, 409);
        assert.equal(unavailable.body.error.code, 'mixer_unavailable');

        await browser.publishSnapshot({ ...browser.snapshot, arrangement: { ...V12_LANES.arrangement, revision: 4 } });
        const stale = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-lane-stale', plan: V12_PLANS.arrangement },
        });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.error.code, 'revision_conflict');

        const project = await agentCall(mock, 'GET', `/sessions/${client.sessionId}/project`, { token: client.token });
        assert.equal(project.body.result.dj.djRevision, 4);
        assert.equal(project.body.result.arrangement.revision, 4);

        const invalid = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-lane-invalid', plan: { version: 1 } },
        });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.body.error.code, 'invalid_input');
    });
});

test('v1.2 multi-track drafts: 2..5 distinct edits, stale revision, invalid_draft and delivery', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const client = await rawPair(mock, browser, ['read', 'draft']);
        const path = `/sessions/${client.sessionId}/multi-track-drafts`;
        const body = { requestId: 'wire-multi-1', baseRevision: FIXTURE.revision, edits: V12_PLANS.multiEdits };

        const first = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.equal(first.status, 200);
        assert.equal(first.body.result.status, 'pending');
        const replay = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.deepEqual(replay.body, first.body, 'identical retry replays the receipt');

        const tooFew = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-multi-few', baseRevision: FIXTURE.revision, edits: [V12_PLANS.multiEdits[0]] },
        });
        assert.equal(tooFew.status, 400);
        assert.equal(tooFew.body.error.code, 'invalid_input');
        const duplicated = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-multi-dup', baseRevision: FIXTURE.revision, edits: [V12_PLANS.multiEdits[0], V12_PLANS.multiEdits[0]] },
        });
        assert.equal(duplicated.status, 400);
        const stale = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-multi-stale', baseRevision: FIXTURE.revision - 1, edits: V12_PLANS.multiEdits },
        });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.error.code, 'revision_conflict');
        const blank = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-multi-blank', baseRevision: FIXTURE.revision, edits: [V12_PLANS.multiEdits[0], { trackId: 'drums', source: '   ' }] },
        });
        assert.equal(blank.status, 422);
        assert.equal(blank.body.error.code, 'invalid_draft');

        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'multi_track');
        assert.deepEqual(delivered.body.result.pending.edits, V12_PLANS.multiEdits);
        await browser.sync({ ack: { requestId: 'wire-multi-1', status: 'staged' } });
        const staged = await agentCall(mock, 'GET', `/sessions/${client.sessionId}/requests/wire-multi-1`, { token: client.token });
        assert.equal(staged.body.result.status, 'staged');
    });
});

test('v1.2 range drafts: validation, range_conflict, revision_conflict, dedup/conflict, kind:range delivery and auto-reject', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const client = await rawPair(mock, browser, ['read', 'draft']);
        const path = `/sessions/${client.sessionId}/range-drafts`;
        const body = {
            requestId: 'wire-range-1',
            trackId: 'bass',
            baseRevision: FIXTURE.revision,
            start: 15,
            end: 17,
            expected: 'e2',
            replacement: 'b1',
        };

        const badShape = await agentCall(mock, 'POST', path, { token: client.token, body: { ...body, start: -1 } });
        assert.equal(badShape.status, 400);
        assert.equal(badShape.body.error.code, 'invalid_input');

        const stale = await agentCall(mock, 'POST', path, { token: client.token, body: { ...body, requestId: 'wire-range-stale', baseRevision: FIXTURE.revision - 1 } });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.error.code, 'revision_conflict');

        const mismatch = await agentCall(mock, 'POST', path, { token: client.token, body: { ...body, requestId: 'wire-range-mismatch', expected: 'g2' } });
        assert.equal(mismatch.status, 409);
        assert.equal(mismatch.body.error.code, 'range_conflict');

        const tooLong = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { ...body, requestId: 'wire-range-long', start: 0, end: 0, expected: '', replacement: '/'.repeat(4096) },
        });
        assert.equal(tooLong.status, 422);
        assert.equal(tooLong.body.error.code, 'invalid_draft');

        const first = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.equal(first.status, 200);
        assert.equal(first.body.result.status, 'pending');
        const replay = await agentCall(mock, 'POST', path, { token: client.token, body });
        assert.deepEqual(replay.body, first.body, 'identical retry replays the receipt');
        const conflict = await agentCall(mock, 'POST', path, { token: client.token, body: { ...body, replacement: 'c2' } });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.error.code, 'request_conflict');

        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'range');
        assert.equal(delivered.body.result.pending.requestId, 'wire-range-1');
        assert.equal(delivered.body.result.pending.expected, 'e2');
        await browser.sync({ ack: { requestId: 'wire-range-1', status: 'staged' } });
        const staged = await agentCall(mock, 'GET', `/sessions/${client.sessionId}/requests/wire-range-1`, { token: client.token });
        assert.equal(staged.body.result.status, 'staged');

        // Auto-reject when browser revision moves before delivery.
        const second = await agentCall(mock, 'POST', path, { token: client.token, body: { ...body, requestId: 'wire-range-2' } });
        assert.equal(second.status, 200);
        const advanced = await browser.publish({ bass: 'note("d2 d2 d2 d2").s("triangle")' }, FIXTURE.revision + 1);
        assert.equal(advanced.body.result.pending, null);
        const autoRej = await agentCall(mock, 'GET', `/sessions/${client.sessionId}/requests/wire-range-2`, { token: client.token });
        assert.equal(autoRej.body.result.status, 'rejected');
    });
});

test('v1.2 DJ commands: play, perform_transition completed/cancelled and v1.2 ack rules', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const client = await rawPair(mock, browser, ['read', 'draft', 'perform']);
        const path = `/sessions/${client.sessionId}/commands`;

        const play = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-dj-play', command: { type: 'dj', action: 'play', deck: 'A' } },
        });
        assert.equal(play.status, 200);
        assert.equal(play.body.result.status, 'pending');
        const deliveredPlay = await browser.sync();
        assert.deepEqual(deliveredPlay.body.result.command.command, { type: 'dj', action: 'play', deck: 'A' });
        await browser.sync({ commandAck: { requestId: 'wire-dj-play', status: 'scheduled' } });
        assert.equal((await agentCall(mock, 'GET', `${path}/wire-dj-play`, { token: client.token })).body.result.status, 'scheduled');

        const rejectWithoutReason = await browser.sync({ commandAck: { requestId: 'wire-dj-play', status: 'rejected' } });
        assert.equal(rejectWithoutReason.status, 400);
        assert.equal(rejectWithoutReason.body.error.code, 'invalid_input');

        const stop = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-dj-stop', command: { type: 'dj', action: 'stop' } },
        });
        assert.equal(stop.status, 200);
        await browser.sync();
        await browser.sync({ commandAck: { requestId: 'wire-dj-stop', status: 'scheduled' } });
        assert.equal((await agentCall(mock, 'GET', `${path}/wire-dj-stop`, { token: client.token })).body.result.status, 'scheduled');

        await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-dj-fade', command: { type: 'dj', action: 'perform_transition', planRequestId: 'wire-dj-plan' } },
        });
        const deliveredFade = await browser.sync();
        assert.deepEqual(deliveredFade.body.result.command.command, { type: 'dj', action: 'perform_transition', planRequestId: 'wire-dj-plan' });
        await browser.sync({ commandAck: { requestId: 'wire-dj-fade', status: 'scheduled' } });
        await browser.sync({ commandUpdate: { requestId: 'wire-dj-fade', status: 'completed' } });
        const completed = await agentCall(mock, 'GET', `${path}/wire-dj-fade`, { token: client.token });
        assert.equal(completed.body.result.status, 'completed');

        await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-dj-fade-2', command: { type: 'dj', action: 'perform_transition', planRequestId: 'wire-dj-plan' } },
        });
        await browser.sync();
        await browser.sync({ commandAck: { requestId: 'wire-dj-fade-2', status: 'scheduled' } });
        await browser.sync({ commandUpdate: { requestId: 'wire-dj-fade-2', status: 'cancelled', reason: 'manual_override' } });
        const cancelled = await agentCall(mock, 'GET', `${path}/wire-dj-fade-2`, { token: client.token });
        assert.equal(cancelled.body.result.status, 'cancelled');
        assert.equal(cancelled.body.result.reason, 'manual_override');

        const missingDeck = await agentCall(mock, 'POST', path, {
            token: client.token,
            body: { requestId: 'wire-dj-bad', command: { type: 'dj', action: 'play' } },
        });
        assert.equal(missingDeck.status, 400);
        assert.equal(missingDeck.body.error.code, 'invalid_input');
    });
});
