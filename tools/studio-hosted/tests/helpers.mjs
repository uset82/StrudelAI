// Shared helpers for the studio-hosted test suites.
// The simulator mints tokens; tests pair through the browser role (pair/start with
// the exact Origin) and redeem through the client, exactly like real usage.

import assert from 'node:assert/strict';
import { API_PREFIX } from '../contract.mjs';
import { fixtureSnapshot, startMockStudioServer } from '../mock-server.mjs';
import { StudioHostedHttpClient } from '../http-client.mjs';

export const TEST_ORIGIN = 'http://localhost:3000';
export const FIXTURE = fixtureSnapshot();

export async function withMock(run, options = {}) {
    const mock = await startMockStudioServer(options);
    try {
        return await run(mock);
    } finally {
        await mock.stop();
    }
}

// Acts as the studio browser page: exact Origin header on every owner call.
export function makeBrowser(mock, { origin = TEST_ORIGIN, snapshot = FIXTURE } = {}) {
    let sessionId = null;
    let ownerToken = null;
    let current = { revision: snapshot.revision, tracks: { ...snapshot.tracks } };
    const call = async (path, body) => {
        const response = await fetch(`${mock.url}${API_PREFIX}${path}`, {
            method: 'POST',
            headers: {
                origin,
                'content-type': 'application/json',
                ...(ownerToken ? { authorization: `Bearer ${ownerToken}` } : {}),
            },
            body: JSON.stringify(body),
        });
        return { status: response.status, ok: response.ok, body: await response.json() };
    };
    return {
        get sessionId() {
            return sessionId;
        },
        get ownerToken() {
            return ownerToken;
        },
        get snapshot() {
            return { revision: current.revision, tracks: { ...current.tracks } };
        },
        async start({ scopes = ['read', 'draft'] } = {}) {
            const reply = await call('/pair/start', { scopes, snapshot: current });
            if (reply.ok) {
                sessionId = reply.body.result.sessionId;
                ownerToken = reply.body.result.ownerToken;
            }
            return reply;
        },
        async sync({ ack, commandAck } = {}) {
            return call(`/owner/${sessionId}/sync`, {
                snapshot: current,
                ...(ack ? { ack } : {}),
                ...(commandAck ? { commandAck } : {}),
            });
        },
        async publish(trackUpdates, revision) {
            current = { revision, tracks: { ...current.tracks, ...trackUpdates } };
            return call(`/owner/${sessionId}/sync`, { snapshot: current });
        },
        async revoke() {
            return call(`/owner/${sessionId}/revoke`, {});
        },
    };
}

// IDE helper: pair the browser, redeem the code through the real client flow.
export async function pairIde(mock, browser, { scopes, baseUrl } = {}) {
    const started = await browser.start({ scopes });
    assert.equal(started.ok, true, `pair/start failed: ${JSON.stringify(started.body)}`);
    const client = new StudioHostedHttpClient({ baseUrl: baseUrl ?? mock.url, timeoutMs: 1500 });
    const pairing = await client.redeem(started.body.result.code);
    return { client, pairing, code: started.body.result.code, ownerToken: started.body.result.ownerToken };
}
