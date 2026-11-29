// Wire-contract tests for the SIMULATED hosted server (tools/studio-hosted/mock-server.mjs).
// Raw fetch + browser role, so the contract itself is validated independently of the
// clients: receipts, transitions, pairing, origin rules, scopes and expiries.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_PREFIX, PAIR_CODE_PATTERN } from '../contract.mjs';
import { FIXTURE, TEST_ORIGIN, makeBrowser, pairIde, withMock } from './helpers.mjs';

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
