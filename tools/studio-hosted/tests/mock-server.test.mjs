// Wire-contract tests for the SIMULATED hosted server (tools/studio-hosted/mock-server.mjs).
// These use raw fetch so the contract itself is validated independently of the clients.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_PREFIX, MAX_SOURCE_CHARS } from '../contract.mjs';
import { FIXTURE, TEST_SESSION, TEST_TOKEN, withMock } from './helpers.mjs';

const projectUrl = (mock) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/project`;
const draftsUrl = (mock) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/drafts`;
const requestUrl = (mock, requestId) => `${mock.url}${API_PREFIX}/sessions/${TEST_SESSION}/requests/${requestId}`;
const authHeaders = (token = TEST_TOKEN) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const BASS_DRAFT = { requestId: 'wire-1', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };

test('project snapshot exposes revision and the five track sources', async () => {
    await withMock(async (mock) => {
        const res = await fetch(projectUrl(mock), { headers: authHeaders() });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.result.revision, 3);
        assert.deepEqual(Object.keys(body.result.tracks), ['drums', 'bass', 'melody', 'voice', 'fx']);
        assert.equal(body.result.tracks.bass.source, FIXTURE.bass.source);
    });
});

test('missing or wrong bearer token denies access on every contract route', async () => {
    await withMock(async (mock) => {
        for (const [label, attempt] of [
            ['project no token', () => fetch(projectUrl(mock))],
            ['project wrong token', () => fetch(projectUrl(mock), { headers: authHeaders('nope') })],
            ['drafts no token', () => fetch(draftsUrl(mock), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BASS_DRAFT) })],
            ['drafts wrong token', () => fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders('nope'), body: JSON.stringify(BASS_DRAFT) })],
            ['request no token', () => fetch(requestUrl(mock, 'wire-1'))],
        ]) {
            const res = await attempt();
            assert.equal(res.status, 401, label);
            const body = await res.json();
            assert.equal(body.ok, false);
            assert.equal(body.error.code, 'access_denied', label);
        }
    });
});

test('unknown session is a 404 session_not_found', async () => {
    await withMock(async (mock) => {
        const res = await fetch(`${mock.url}${API_PREFIX}/sessions/other-session/project`, { headers: authHeaders() });
        assert.equal(res.status, 404);
        assert.equal((await res.json()).error.code, 'session_not_found');
    });
});

test('draft proposal is staged as pending and readable by requestId', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(BASS_DRAFT) });
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.deepEqual(body.result, {
            requestId: 'wire-1', trackId: 'bass', baseRevision: 3, source: BASS_DRAFT.source,
            status: 'pending', applied: false, revision: 3,
        });

        const read = await fetch(requestUrl(mock, 'wire-1'), { headers: authHeaders() });
        assert.equal(read.status, 200);
        assert.equal((await read.json()).result.status, 'pending');

        const unknown = await fetch(requestUrl(mock, 'missing-1'), { headers: authHeaders() });
        assert.equal(unknown.status, 404);
        assert.equal((await unknown.json()).error.code, 'request_not_found');
    });
});

test('same requestId with the same payload replays idempotently, a different payload conflicts', async () => {
    await withMock(async (mock) => {
        const first = await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(BASS_DRAFT) });
        assert.equal(first.status, 201);

        const replay = await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(BASS_DRAFT) });
        assert.equal(replay.status, 200);
        const replayBody = await replay.json();
        assert.equal(replayBody.result.replay, true);
        assert.equal(replayBody.result.status, 'pending');

        const conflict = await fetch(draftsUrl(mock), {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ ...BASS_DRAFT, source: 'note("g1").s("triangle")' }),
        });
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).error.code, 'duplicate_request');
    });
});

test('an old baseRevision is rejected as stale_revision with the current revision', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ ...BASS_DRAFT, requestId: 'wire-stale', baseRevision: 2 }),
        });
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.error.code, 'stale_revision');
        assert.equal(body.error.currentRevision, 3);
    });
});

test('malformed drafts return targeted validation codes', async () => {
    await withMock(async (mock) => {
        const cases = [
            [{ ...BASS_DRAFT, requestId: 'bad id!' }, 'invalid_request_id'],
            [{ ...BASS_DRAFT, requestId: 'wire-track', trackId: 'guitar' }, 'invalid_track'],
            [{ ...BASS_DRAFT, requestId: 'wire-rev', baseRevision: '3' }, 'invalid_base_revision'],
            [{ ...BASS_DRAFT, requestId: 'wire-src', source: '' }, 'invalid_source'],
            [{ ...BASS_DRAFT, requestId: 'wire-long', source: 'x'.repeat(MAX_SOURCE_CHARS + 1) }, 'invalid_source'],
            [{ ...BASS_DRAFT, requestId: 'wire-extra', extra: true }, 'invalid_request'],
        ];
        for (const [payload, expected] of cases) {
            const res = await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(payload) });
            assert.equal(res.status, 400, expected);
            assert.equal((await res.json()).error.code, expected);
        }
        const raw = await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: 'not-json' });
        assert.equal(raw.status, 400);
        assert.equal((await raw.json()).error.code, 'invalid_json');
    });
});

test('control advance moves a request through staged and applied, bumping the revision on apply', async () => {
    await withMock(async (mock) => {
        await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(BASS_DRAFT) });

        await mock.control({ action: 'advance', requestId: 'wire-1', to: 'staged' });
        const staged = await (await fetch(requestUrl(mock, 'wire-1'), { headers: authHeaders() })).json();
        assert.equal(staged.result.status, 'staged');
        assert.equal(staged.result.applied, false);

        const appliedControl = await mock.control({ action: 'advance', requestId: 'wire-1', to: 'applied' });
        assert.equal(appliedControl.result.status, 'applied');
        assert.equal(appliedControl.result.applied, true);
        assert.equal(appliedControl.result.revision, 4);

        const project = await (await fetch(projectUrl(mock), { headers: authHeaders() })).json();
        assert.equal(project.result.revision, 4);
    });
});

test('control force_status can emit a lying applied flag with a non-applied status', async () => {
    await withMock(async (mock) => {
        await fetch(draftsUrl(mock), { method: 'POST', headers: authHeaders(), body: JSON.stringify(BASS_DRAFT) });
        await mock.control({ action: 'force_status', requestId: 'wire-1', status: 'staged', applied: true });
        const body = await (await fetch(requestUrl(mock, 'wire-1'), { headers: authHeaders() })).json();
        // Raw server view lies on purpose; clients must derive applied from status instead.
        assert.equal(body.result.status, 'staged');
        assert.equal(body.result.applied, true);
    });
});

test('wrong method on a contract route is 405', async () => {
    await withMock(async (mock) => {
        const res = await fetch(draftsUrl(mock), { headers: authHeaders() });
        assert.equal(res.status, 405);
        assert.equal((await res.json()).error.code, 'method_not_allowed');
    });
});
