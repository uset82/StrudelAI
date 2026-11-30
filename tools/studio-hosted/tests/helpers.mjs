// Shared helpers for the studio-hosted test suites.
// The simulator mints tokens; tests pair through the browser role (pair/start with
// the exact Origin) and redeem through the client, exactly like real usage.

import assert from 'node:assert/strict';
import { API_PREFIX } from '../contract.mjs';
import { fixtureSnapshot, startMockStudioServer } from '../mock-server.mjs';
import { StudioHostedHttpClient } from '../http-client.mjs';

export const TEST_ORIGIN = 'http://localhost:3000';
export const FIXTURE = fixtureSnapshot();

// v1.2 shared lanes (shapes copied from HOSTED_V12_EXAMPLES; the simulator validates
// lane revisions and the DJ snapshot, and stores plans opaquely).
export const V12_LANES = {
    arrangement: {
        revision: 3,
        totalBars: 8,
        bpm: 120,
        timeSignature: { beats: 4, noteValue: 4 },
        loop: { startBar: 0, endBar: 8, enabled: true },
        lanes: [],
        markers: [],
    },
    dj: {
        djRevision: 4,
        decks: {
            A: { assetId: 'dj-demo-extended', playing: true, bpm: 120, bpmSource: 'declared' },
            B: { assetId: 'dj-demo-drama', playing: false, bpm: 130, bpmSource: 'measured' },
        },
        crossfader: 0,
        automation: { state: 'idle', requestId: null },
    },
};

export const V12_FIXTURE = { ...FIXTURE, ...V12_LANES };

export const V12_PLANS = {
    arrangement: {
        version: 1,
        baseRevision: 3,
        command: { type: 'set_loop', startBar: 0, endBar: 4, enabled: true },
    },
    mixer: {
        version: 1,
        baseRevision: 5,
        operations: [{ type: 'set_gain', trackId: 'bass', gain: 0.6 }],
    },
    dj: {
        version: 1,
        decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' },
        transition: { from: 'A', bars: 8 },
    },
    multiEdits: [
        { trackId: 'bass', source: 'note("c2 g2").s("triangle")' },
        { trackId: 'drums', source: 's("bd*4")' },
    ],
};

export async function withMock(run, options = {}) {
    const mock = await startMockStudioServer(options);
    try {
        return await run(mock);
    } finally {
        await mock.stop();
    }
}

// Acts as the studio browser page: exact Origin header on every owner call.
// The snapshot may include the v1.2 shared lanes; every read returns a clone.
export function makeBrowser(mock, { origin = TEST_ORIGIN, snapshot = FIXTURE } = {}) {
    let sessionId = null;
    let ownerToken = null;
    let current = structuredClone(snapshot);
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
            return structuredClone(current);
        },
        async start({ scopes = ['read', 'draft'] } = {}) {
            const reply = await call('/pair/start', { scopes, snapshot: current });
            if (reply.ok) {
                sessionId = reply.body.result.sessionId;
                ownerToken = reply.body.result.ownerToken;
            }
            return reply;
        },
        async sync({ ack, commandAck, commandUpdate } = {}) {
            return call(`/owner/${sessionId}/sync`, {
                snapshot: current,
                ...(ack ? { ack } : {}),
                ...(commandAck ? { commandAck } : {}),
                ...(commandUpdate ? { commandUpdate } : {}),
            });
        },
        async publish(trackUpdates, revision) {
            current = { ...current, revision, tracks: { ...current.tracks, ...trackUpdates } };
            return call(`/owner/${sessionId}/sync`, { snapshot: current });
        },
        async publishSnapshot(next) {
            current = structuredClone(next);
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
