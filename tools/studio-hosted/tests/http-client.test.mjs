// Tests for StudioHostedHttpClient against the simulated hosted server.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { FIXTURE, TEST_READONLY_TOKEN, TEST_SESSION, TEST_TOKEN, makeClient, withMock } from './helpers.mjs';
import { StudioHostedHttpClient, StudioHostedError } from '../http-client.mjs';

const DRAFT_A = { requestId: 'client-a', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };
const DRAFT_B = { requestId: 'client-b', trackId: 'bass', baseRevision: 3, source: 'note("d2 d2").s("triangle")' };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('reads the project and derives the bass track from text tracks', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        const project = await client.getProject();
        assert.equal(project.revision, 3);
        assert.equal(project.tracks.bass, FIXTURE.bass);
        assert.equal(typeof project.tracks.bass, 'string');
        const bass = await client.getBass();
        assert.deepEqual(bass, { revision: 3, trackId: 'bass', source: FIXTURE.bass });
    });
});

test('pending and staged never mean applied: application comes from the new revision', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        const proposed = await client.proposeDraft(DRAFT_A);
        assert.equal(proposed.status, 'pending');
        assert.equal('applied' in proposed, false);

        let view = await client.isApplied('client-a');
        assert.equal(view.status, 'pending');
        assert.equal(view.applied, false, 'pending with an unchanged revision is not applied');

        await mock.control({ action: 'advance', requestId: 'client-a', to: 'staged' });
        view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged');
        assert.equal(view.applied, false, 'staged with an unchanged revision is not applied');

        // The reviewer applies it: no applied status appears, the revision moves.
        await mock.control({ action: 'apply', requestId: 'client-a' });
        view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged');
        assert.equal(view.revision, 4);
        assert.equal(view.applied, true, 'an open draft behind the current revision has been applied');
    });
});

test('a superseded open draft expires and never counts as applied', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await client.proposeDraft(DRAFT_A);
        await client.proposeDraft(DRAFT_B);
        await mock.control({ action: 'apply', requestId: 'client-a' });

        const b = await client.isApplied('client-b');
        assert.equal(b.status, 'expired');
        assert.equal(b.applied, false);

        const a = await client.isApplied('client-a');
        assert.equal(a.applied, true);
    });
});

test('rejected drafts never apply, even after the revision moves', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await client.proposeDraft(DRAFT_A);
        await client.proposeDraft(DRAFT_B);
        await mock.control({ action: 'advance', requestId: 'client-a', to: 'rejected' });
        await mock.control({ action: 'apply', requestId: 'client-b' });

        const a = await client.isApplied('client-a');
        assert.equal(a.status, 'rejected');
        assert.equal(a.applied, false);
    });
});

test('the same draft proposed from two clients (HTTP and MCP share the client) replays idempotently', async () => {
    await withMock(async (mock) => {
        const http = makeClient(mock);
        const mcp = makeClient(mock);
        const first = await http.proposeDraft(DRAFT_A);
        assert.equal(first.status, 'pending');
        const second = await mcp.proposeDraft(DRAFT_A);
        assert.equal(second.replay, true);
        assert.equal(second.status, first.status);
    });
});

test('a missing or wrong token is unauthorized on every operation', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock, { token: 'wrong-token' });
        await assert.rejects(client.getProject(), expectCode('unauthorized'));
        await assert.rejects(client.proposeDraft(DRAFT_A), expectCode('unauthorized'));
        await assert.rejects(client.getRequest('client-a'), expectCode('unauthorized'));
    });
});

test('a read-only token reads fine but proposing is insufficient_scope', async () => {
    await withMock(async (mock) => {
        await makeClient(mock).proposeDraft(DRAFT_A);
        const client = makeClient(mock, { token: TEST_READONLY_TOKEN });
        const bass = await client.getBass();
        assert.equal(bass.source, FIXTURE.bass);
        await assert.rejects(client.proposeDraft(DRAFT_A), expectCode('insufficient_scope'));
        const request = await client.getRequest('client-a'); // reading requests stays allowed
        assert.equal(request.status, 'pending');
    });
});

test('request and revision conflicts surface with the contract codes', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await client.proposeDraft(DRAFT_A);
        try {
            await client.proposeDraft({ ...DRAFT_A, source: 'note("g1").s("triangle")' });
            assert.fail('must reject');
        } catch (error) {
            assert.equal(error.code, 'request_conflict');
        }
        try {
            await client.proposeDraft({ ...DRAFT_A, requestId: 'client-stale', baseRevision: 2 });
            assert.fail('must reject');
        } catch (error) {
            assert.equal(error.code, 'revision_conflict');
            assert.equal(error.details.currentRevision, 3);
            assert.equal(error.details.status, 409);
        }
    });
});

test('draft validation happens locally before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: TEST_SESSION, token: TEST_TOKEN });
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, trackId: 'guitar' }), expectCode('invalid_track'));
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'bad id!' }), expectCode('invalid_request_id'));
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, extra: 1 }), expectCode('invalid_request'));
    await assert.rejects(client.getRequest('bad id!'), expectCode('invalid_request_id'));
});

test('a closed port reports unavailable', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: TEST_SESSION, token: TEST_TOKEN, timeoutMs: 1500 });
    await assert.rejects(client.getProject(), expectCode('unavailable'));
});

test('a server-side disconnect mid-request reports unavailable', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await mock.control({ action: 'pause', ms: 1000 });
        const pending = client.getRequest('client-a');
        await mock.control({ action: 'disconnect' });
        await assert.rejects(pending, expectCode('unavailable'));
    });
});

test('a slow server triggers the client timeout as unavailable', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock, { timeoutMs: 100 });
        await mock.control({ action: 'pause', ms: 2000 });
        await assert.rejects(client.getRequest('client-a'), (error) => {
            assert.ok(error instanceof StudioHostedError);
            assert.equal(error.code, 'unavailable');
            assert.equal(error.details.reason, 'timeout');
            return true;
        });
    });
});

test('a stray server applied field is stripped and never drives the applied check', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await client.proposeDraft(DRAFT_A);
        await mock.control({ action: 'force_status', requestId: 'client-a', status: 'staged', applied: true });
        const request = await client.getRequest('client-a');
        assert.equal('applied' in request, false, 'normalizeRequestView strips stray applied fields');
        const view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged');
        assert.equal(view.applied, false, 'with the revision unchanged, staged never means applied');
    });
});

test('non-JSON replies, ok:true without result, and bare 5xx map to typed errors', async () => {
    await withRawServer((req, res) => {
        if (req.url === '/api/studio/v1/sessions/sess-test-1/project') {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('not-json');
            return;
        }
        if (req.url === '/api/studio/v1/sessions/sess-test-1/requests/client-a') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.writeHead(500);
        res.end();
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: TEST_SESSION, token: TEST_TOKEN, timeoutMs: 1000 });
        await assert.rejects(client.getProject(), expectCode('invalid_reply'));
        await assert.rejects(client.getRequest('client-a'), expectCode('invalid_reply'));
        await assert.rejects(client.isApplied('client-a'), expectCode('invalid_reply'));
        await assert.rejects(client.getBass(), expectCode('invalid_reply'));
    });
});

test('a project without a bass track raises track_missing', async () => {
    await withRawServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { revision: 3, tracks: { drums: 's("bd")' } } }));
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: TEST_SESSION, token: TEST_TOKEN, timeoutMs: 1000 });
        await assert.rejects(client.getBass(), expectCode('track_missing'));
    });
});

async function withRawServer(handler, run) {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        return await run(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}
