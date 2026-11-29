// Wire-contract tests for the SIMULATED hosted server (tools/studio-hosted/mock-server.mjs).
// These use raw fetch so the contract itself is validated independently of the clients:
// text tracks, the four statuses (no applied), and the four contract error codes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_PREFIX, MAX_SOURCE_CHARS } from '../contract.mjs';
import { FIXTURE, TEST_READONLY_TOKEN, TEST_SESSION, TEST_TOKEN, withMock } from './helpers.mjs';

const projectUrl = (mock) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/project`;
const draftsUrl = (mock) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/drafts`;
const requestUrl = (mock, requestId) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/requests/${requestId}`;
const headers = (token = TEST_TOKEN) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const DRAFT_A = { requestId: 'wire-a', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };

test('project snapshot exposes a numeric revision and text track sources', async () => {
    await withMock(async (mock) => {
        const res = await fetch(projectUrl(mock), { headers: headers() });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.result.revision, 3);
        assert.deepEqual(Object.keys(body.result.tracks), ['drums', 'bass', 'melody', 'voice', 'fx']);
        for (const source of Object.values(body.result.tracks)) {
            assert.equal(typeof source, 'string');
            assert.ok(source.length > 0);
        }
        assert.equal(body.result.tracks.bass, FIXTURE.bass);
    });
});

test('missing or unknown bearer token is unauthorized on every contract route', async () => {
    await withMock(async (mock) => {
        for (const [label, attempt] of [
            ['project no token', () => fetch(projectUrl(mock))],
            ['project wrong token', () => fetch(projectUrl(mock), { headers: headers('nope') })],
            ['drafts no token', () => fetch(draftsUrl(mock), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(DRAFT_A) })],
            ['drafts wrong token', () => fetch(draftsUrl(mock), { method: 'POST', headers: headers('nope'), body: JSON.stringify(DRAFT_A) })],
            ['request no token', () => fetch(requestUrl(mock, 'wire-a'))],
        ]) {
            const res = await attempt();
            assert.equal(res.status, 401, label);
            const body = await res.json();
            assert.equal(body.ok, false);
            assert.equal(body.error.code, 'unauthorized', label);
        }
    });
});

test('a read-only token may read but not propose: insufficient_scope', async () => {
    await withMock(async (mock) => {
        const read = await fetch(projectUrl(mock), { headers: headers(TEST_READONLY_TOKEN) });
        assert.equal(read.status, 200);

        const post = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(TEST_READONLY_TOKEN), body: JSON.stringify(DRAFT_A) });
        assert.equal(post.status, 403);
        assert.equal((await post.json()).error.code, 'insufficient_scope');

        const status = await fetch(requestUrl(mock, 'wire-a'), { headers: headers(TEST_READONLY_TOKEN) });
        assert.equal(status.status, 404);
        assert.equal((await status.json()).error.code, 'not_found');
    });
});

test('a session the token cannot access is insufficient_scope', async () => {
    await withMock(async (mock) => {
        const res = await fetch(`${mock.url}${API_PREFIX}/sessions/other-session/project`, { headers: headers() });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error.code, 'insufficient_scope');
    });
});

test('draft proposal is pending with no applied field, and readable by requestId', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.deepEqual(body.result, {
            requestId: 'wire-a', trackId: 'bass', baseRevision: 3, source: DRAFT_A.source,
            status: 'pending', revision: 3,
        });
        assert.equal('applied' in body.result, false, 'the contract has no applied field');

        const read = await fetch(requestUrl(mock, 'wire-a'), { headers: headers() });
        assert.equal(read.status, 200);
        assert.equal((await read.json()).result.status, 'pending');

        const unknown = await fetch(requestUrl(mock, 'missing-1'), { headers: headers() });
        assert.equal(unknown.status, 404);
        assert.equal((await unknown.json()).error.code, 'not_found');
    });
});

test('same requestId with the same payload replays idempotently, a different payload conflicts', async () => {
    await withMock(async (mock) => {
        const first = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        assert.equal(first.status, 201);

        const replay = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        assert.equal(replay.status, 200);
        const replayBody = await replay.json();
        assert.equal(replayBody.result.replay, true);
        assert.equal(replayBody.result.status, 'pending');

        const conflict = await fetch(draftsUrl(mock), {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ ...DRAFT_A, source: 'note("g1").s("triangle")' }),
        });
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).error.code, 'request_conflict');
    });
});

test('an old baseRevision is rejected as revision_conflict with the current revision', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ ...DRAFT_A, requestId: 'wire-stale', baseRevision: 2 }),
        });
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.error.code, 'revision_conflict');
        assert.equal(body.error.currentRevision, 3);
    });
});

test('malformed drafts return targeted validation codes', async () => {
    await withMock(async (mock) => {
        const cases = [
            [{ ...DRAFT_A, requestId: 'bad id!' }, 'invalid_request_id'],
            [{ ...DRAFT_A, requestId: 'wire-track', trackId: 'guitar' }, 'invalid_track'],
            [{ ...DRAFT_A, requestId: 'wire-rev', baseRevision: '3' }, 'invalid_base_revision'],
            [{ ...DRAFT_A, requestId: 'wire-src', source: '' }, 'invalid_source'],
            [{ ...DRAFT_A, requestId: 'wire-long', source: 'x'.repeat(MAX_SOURCE_CHARS + 1) }, 'invalid_source'],
            [{ ...DRAFT_A, requestId: 'wire-extra', extra: true }, 'invalid_request'],
        ];
        for (const [payload, expected] of cases) {
            const res = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
            assert.equal(res.status, 400, expected);
            assert.equal((await res.json()).error.code, expected);
        }
        const raw = await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: 'not-json' });
        assert.equal(raw.status, 400);
        assert.equal((await raw.json()).error.code, 'invalid_json');
    });
});

test('apply moves the revision while the status stays open, and superseded drafts expire', async () => {
    await withMock(async (mock) => {
        await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        await fetch(draftsUrl(mock), {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ ...DRAFT_A, requestId: 'wire-b', source: 'note("d2 d2").s("triangle")' }),
        });

        await mock.control({ action: 'advance', requestId: 'wire-a', to: 'staged' });
        const appliedControl = await mock.control({ action: 'apply', requestId: 'wire-a' });
        assert.equal(appliedControl.result.status, 'staged', 'there is no applied status');
        assert.equal(appliedControl.result.revision, 4);

        const project = await (await fetch(projectUrl(mock), { headers: headers() })).json();
        assert.equal(project.result.revision, 4);

        const a = await (await fetch(requestUrl(mock, 'wire-a'), { headers: headers() })).json();
        assert.equal(a.result.status, 'staged', 'the applied draft stays open');

        const b = await (await fetch(requestUrl(mock, 'wire-b'), { headers: headers() })).json();
        assert.equal(b.result.status, 'expired', 'the superseded open draft expires');
    });
});

test('control advance supports every contract status', async () => {
    await withMock(async (mock) => {
        await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        for (const status of ['pending', 'staged', 'rejected', 'expired']) {
            await mock.control({ action: 'advance', requestId: 'wire-a', to: status });
            const body = await (await fetch(requestUrl(mock, 'wire-a'), { headers: headers() })).json();
            assert.equal(body.result.status, status);
        }
    });
});

test('control force_status can inject a stray applied field with an open status', async () => {
    await withMock(async (mock) => {
        await fetch(draftsUrl(mock), { method: 'POST', headers: headers(), body: JSON.stringify(DRAFT_A) });
        await mock.control({ action: 'force_status', requestId: 'wire-a', status: 'staged', applied: true });
        const body = await (await fetch(requestUrl(mock, 'wire-a'), { headers: headers() })).json();
        // The raw view now carries a lying applied flag; clients must derive
        // application from the revision instead.
        assert.equal(body.result.status, 'staged');
        assert.equal(body.result.applied, true);
    });
});

test('wrong method on a contract route is 405', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), { headers: headers() });
        assert.equal(res.status, 405);
        assert.equal((await res.json()).error.code, 'method_not_allowed');
    });
});
