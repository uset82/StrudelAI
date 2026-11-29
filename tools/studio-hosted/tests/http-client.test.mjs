// Tests for StudioHostedHttpClient against the simulated hosted server.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { FIXTURE, TEST_SESSION, TEST_TOKEN, makeClient, withMock } from './helpers.mjs';
import { StudioHostedHttpClient, StudioHostedError } from '../http-client.mjs';

const BASS_DRAFT = { requestId: 'client-1', trackId: 'bass', baseRevision: 3, source: 'note("e2 e2 g2 b2").s("triangle")' };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('reads the project and derives the bass track', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        const project = await client.getProject();
        assert.equal(project.revision, 3);
        assert.equal(project.tracks.bass.source, FIXTURE.bass.source);
        const bass = await client.getBass();
        assert.deepEqual(bass, { revision: 3, trackId: 'bass', source: FIXTURE.bass.source });
    });
});

test('a proposal stays pending, then staged (never applied) until review applies it', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        const proposed = await client.proposeDraft(BASS_DRAFT);
        assert.equal(proposed.status, 'pending');
        assert.equal(proposed.applied, false);

        await mock.control({ action: 'advance', requestId: 'client-1', to: 'staged' });
        const staged = await client.getRequest('client-1');
        assert.equal(staged.status, 'staged');
        assert.equal(staged.applied, false, 'staged never means applied');

        await mock.control({ action: 'advance', requestId: 'client-1', to: 'applied' });
        const applied = await client.getRequest('client-1');
        assert.equal(applied.status, 'applied');
        assert.equal(applied.applied, true);
        assert.equal(applied.revision, 4);
    });
});

test('the same draft proposed from two clients (HTTP and MCP share the client) replays idempotently', async () => {
    await withMock(async (mock) => {
        const http = makeClient(mock);
        const mcp = makeClient(mock);
        const first = await http.proposeDraft(BASS_DRAFT);
        assert.equal(first.status, 'pending');
        const second = await mcp.proposeDraft(BASS_DRAFT);
        assert.equal(second.replay, true);
        assert.equal(second.status, first.status);
        assert.equal(second.applied, false);
    });
});

test('access denied on every operation with a wrong token', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock, { token: 'wrong-token' });
        await assert.rejects(client.getProject(), expectCode('access_denied'));
        await assert.rejects(client.proposeDraft(BASS_DRAFT), expectCode('access_denied'));
        await assert.rejects(client.getRequest('client-1'), expectCode('access_denied'));
    });
});

test('an old baseRevision raises stale_revision with the current revision in details', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        try {
            await client.proposeDraft({ ...BASS_DRAFT, requestId: 'client-stale', baseRevision: 2 });
            assert.fail('must reject');
        } catch (error) {
            assert.ok(error instanceof StudioHostedError);
            assert.equal(error.code, 'stale_revision');
            assert.equal(error.details.currentRevision, 3);
            assert.equal(error.details.status, 409);
        }
    });
});

test('draft validation happens locally before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: TEST_SESSION, token: TEST_TOKEN });
    await assert.rejects(client.proposeDraft({ ...BASS_DRAFT, trackId: 'guitar' }), expectCode('invalid_track'));
    await assert.rejects(client.proposeDraft({ ...BASS_DRAFT, requestId: 'bad id!' }), expectCode('invalid_request_id'));
    await assert.rejects(client.proposeDraft({ ...BASS_DRAFT, extra: 1 }), expectCode('invalid_request'));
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
        const pending = client.getRequest('client-1');
        await mock.control({ action: 'disconnect' });
        await assert.rejects(pending, expectCode('unavailable'));
    });
});

test('a slow server triggers the client timeout as unavailable', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock, { timeoutMs: 100 });
        await mock.control({ action: 'pause', ms: 2000 });
        try {
            await assert.rejects(client.getRequest('client-1'), (error) => {
                assert.ok(error instanceof StudioHostedError);
                assert.equal(error.code, 'unavailable');
                assert.equal(error.details.reason, 'timeout');
                return true;
            });
        } finally {
            await mock.control({ action: 'set_revision', revision: 3 });
        }
    });
});

test('applied is derived from status: a lying server applied flag is ignored', async () => {
    await withMock(async (mock) => {
        const client = makeClient(mock);
        await client.proposeDraft(BASS_DRAFT);
        await mock.control({ action: 'force_status', requestId: 'client-1', status: 'staged', applied: true });
        const view = await client.getRequest('client-1');
        assert.equal(view.status, 'staged');
        assert.equal(view.applied, false, 'pending and staged never mean applied, even if the reply claims applied:true');
    });
});

test('non-JSON replies and bare 5xx map to invalid_reply / unavailable', async () => {
    await withRawServer((req, res) => {
        if (req.url === '/api/studio/v1/sessions/sess-test-1/project') {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('not-json');
            return;
        }
        res.writeHead(500);
        res.end();
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: TEST_SESSION, token: TEST_TOKEN, timeoutMs: 1000 });
        await assert.rejects(client.getProject(), expectCode('invalid_reply'));
        await assert.rejects(client.getRequest('client-1'), expectCode('unavailable'));
    });
});

test('an ok:true envelope without a result object is invalid_reply', async () => {
    await withRawServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: TEST_SESSION, token: TEST_TOKEN, timeoutMs: 1000 });
        await assert.rejects(client.getProject(), expectCode('invalid_reply'));
        await assert.rejects(client.getBass(), expectCode('invalid_reply'));
    });
});

test('a project without a bass track raises track_missing', async () => {
    await withRawServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { revision: 3, tracks: { drums: { id: 'drums', source: 's("bd")' } } } }));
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
