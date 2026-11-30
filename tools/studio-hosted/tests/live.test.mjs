// Live suite against ANY server implementing hosted contract v1 — the real
// backend, a preview, or the local server from src/lib/studio/hosted/server.ts.
//
//   STUDIO_HOSTED_LIVE_URL=http://127.0.0.1:43762   (required; otherwise skipped)
//   STUDIO_HOSTED_LIVE_ORIGIN=http://localhost:3000  (optional; must be allowed)
//
// Roles: the BROWSER uses raw fetch with the exact Origin header (pair/start
// returns the owner token); the IDE uses StudioHostedHttpClient with redeem().
// Tokens and codes stay in memory and are never logged or printed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { API_PREFIX } from '../contract.mjs';
import { StudioHostedError, StudioHostedHttpClient } from '../http-client.mjs';

// Reference pair generated with the real validator: the browser Apply publishes
// the "expr:" + normalized stored form, so the live flow uses exactly that shape.
const { pairs } = JSON.parse(readFileSync(new URL('./fixtures/canonical-pairs.json', import.meta.url), 'utf8'));
const BASS_PAIR = pairs.find((candidate) => candidate.input === 'note("e2 g2").s("triangle")');
if (!BASS_PAIR) throw new Error('the bass reference pair is missing from canonical-pairs.json');

const LIVE_URL = process.env.STUDIO_HOSTED_LIVE_URL;
const LIVE_ORIGIN = process.env.STUDIO_HOSTED_LIVE_ORIGIN ?? 'http://localhost:3000';
const SKIP_REASON = 'STUDIO_HOSTED_LIVE_URL is not set';
const live = typeof LIVE_URL === 'string' && LIVE_URL.length > 0;
const baseUrl = live ? LIVE_URL.replace(/\/+$/, '') : '';
const timeoutMs = 10_000;

const INITIAL_SNAPSHOT = Object.freeze({
    revision: 3,
    tracks: Object.freeze({
        drums: 's("bd sd")',
        bass: 'note("e2 e2 e2 e2").s("triangle")',
        melody: 'note("g4").s("sine")',
        voice: 'note("c3").s("sawtooth")',
        fx: 's("noise").lpf(800)',
    }),
});

async function ownerPost(path, { ownerToken, body } = {}) {
    const response = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
        method: 'POST',
        headers: {
            origin: LIVE_ORIGIN,
            'content-type': 'application/json',
            ...(ownerToken ? { authorization: `Bearer ${ownerToken}` } : {}),
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, ok: response.ok, body: await response.json() };
}

function expectOk(reply, label) {
    assert.equal(reply.ok, true, `${label} failed: ${JSON.stringify(reply.body?.error ?? reply.body)}`);
    return reply.body.result;
}

const expectApiCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

async function pairIde({ scopes = ['read', 'draft'] } = {}) {
    const start = expectOk(await ownerPost('/pair/start', { body: { scopes, snapshot: structuredClone(INITIAL_SNAPSHOT) } }), 'pair/start');
    const ide = new StudioHostedHttpClient({ baseUrl, timeoutMs });
    const pairing = await ide.redeem(start.code);
    return { sessionId: start.sessionId, ownerToken: start.ownerToken, ide, pairing };
}

async function sync(session, body) {
    return ownerPost(`/owner/${session.sessionId}/sync`, { ownerToken: session.ownerToken, body });
}

test('live: pair, redeem, read, propose, identical retry, staged, apply detection', { skip: live ? false : SKIP_REASON }, async () => {
    const session = await pairIde();
    assert.equal('token' in session.pairing, false, 'redeem never returns the client token');
    assert.deepEqual(session.pairing.scopes, ['read', 'draft']);

    const project = await session.ide.getProject();
    const revision = project.revision;
    assert.equal(typeof project.tracks.bass, 'string', 'tracks are plain text');
    const originalBass = project.tracks.bass;

    const draft = { requestId: 'live-1', trackId: 'bass', baseRevision: revision, source: BASS_PAIR.input };
    const receipt = await session.ide.proposeDraft(draft);
    assert.equal(receipt.status, 'pending');
    assert.deepEqual(Object.keys(receipt).filter((key) => key !== 'reason').sort(), ['expiresAt', 'requestId', 'status'], 'receipt has no baseRevision and no applied');
    assert.equal(typeof receipt.expiresAt, 'number');

    const replay = await session.ide.proposeDraft(draft);
    assert.deepEqual(replay, receipt, 'identical retry deduplicates to the same receipt');

    await assert.rejects(session.ide.proposeDraft({ ...draft, source: originalBass }), expectApiCode('request_conflict'));
    await assert.rejects(session.ide.proposeDraft({ ...draft, requestId: 'live-stale', baseRevision: revision + 999 }), expectApiCode('revision_conflict'));

    assert.equal((await session.ide.isApplied('live-1')).applied, false, 'pending with an unchanged revision is not applied');

    const delivered = expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT) }), 'sync deliver');
    assert.equal(delivered.paired, true);
    assert.equal(delivered.pending?.requestId, 'live-1');

    expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT), ack: { requestId: 'live-1', status: 'staged' } }), 'ack staged');
    let view = await session.ide.isApplied('live-1');
    assert.equal(view.status, 'staged');
    assert.equal(view.applied, false, 'staged never means applied');

    // Apply simulation: the browser publishes the NORMALIZED stored form ("expr:" + validator code).
    const appliedSnapshot = { revision: revision + 1, tracks: { ...INITIAL_SNAPSHOT.tracks, bass: BASS_PAIR.stored } };
    expectOk(await sync(session, { snapshot: appliedSnapshot }), 'apply snapshot');
    const after = await session.ide.getProject();
    assert.equal(after.revision, revision + 1);
    assert.equal(after.tracks.bass, BASS_PAIR.stored);
    view = await session.ide.isApplied('live-1');
    assert.equal(view.status, 'staged', 'the server has no applied status');
    assert.equal(view.revision, revision + 1);
    assert.equal(view.applied, true, 'open receipt + new revision + matching track = applied');

    assert.deepEqual((await session.ide.isApplied('never-proposed')).applied, null, 'foreign requestIds never guess');
});

test('live: a revision bump from another track never applies a staged draft', { skip: live ? false : SKIP_REASON }, async () => {
    const session = await pairIde();
    const project = await session.ide.getProject();
    const revision = project.revision;

    const draft = { requestId: 'live-drums', trackId: 'bass', baseRevision: revision, source: 'note("e2 g2 b2 e2").s("triangle")' };
    await session.ide.proposeDraft(draft);
    expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT) }), 'deliver');
    expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT), ack: { requestId: draft.requestId, status: 'staged' } }), 'ack staged');

    // The musician edits the drums: revision moves past baseRevision, bass unchanged.
    const drumsEdit = { revision: revision + 1, tracks: { ...INITIAL_SNAPSHOT.tracks, drums: 's("bd hh bd sd")' } };
    expectOk(await sync(session, { snapshot: drumsEdit }), 'drums edit snapshot');

    const view = await session.ide.isApplied(draft.requestId);
    assert.equal(view.status, 'staged', 'staged stays staged');
    assert.equal(view.revision, revision + 1);
    assert.equal(view.applied, false, 'a revision-only check would wrongly report applied here');
});

test('live: read-only pairing cannot draft or read receipts; revoke invalidates at once', { skip: live ? false : SKIP_REASON }, async () => {
    const session = await pairIde({ scopes: ['read'] });
    assert.deepEqual(session.pairing.scopes, ['read']);
    await session.ide.getProject();

    await assert.rejects(session.ide.proposeDraft({ requestId: 'live-ro', trackId: 'bass', baseRevision: 3, source: 'note("e2").s("triangle")' }), expectApiCode('insufficient_scope'));
    await assert.rejects(session.ide.getRequest('live-ro'), expectApiCode('insufficient_scope'));

    const revoked = expectOk(await ownerPost(`/owner/${session.sessionId}/revoke`, { ownerToken: session.ownerToken }), 'revoke');
    assert.deepEqual(revoked, { revoked: true });
    await assert.rejects(session.ide.getProject(), expectApiCode('unauthorized'));
    await assert.rejects(session.ide.proposeDraft({ requestId: 'live-ro', trackId: 'bass', baseRevision: 3, source: 'note("e2").s("triangle")' }), expectApiCode('unauthorized'));
});

test('live: pair codes are single-use; bad codes are rejected; IDE routes reject Origin headers', { skip: live ? false : SKIP_REASON }, async () => {
    const start = expectOk(await ownerPost('/pair/start', { body: { scopes: ['read'], snapshot: structuredClone(INITIAL_SNAPSHOT) } }), 'pair/start');

    const noOrigin = await fetch(`${baseUrl}${API_PREFIX}/pair/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scopes: ['read'], snapshot: structuredClone(INITIAL_SNAPSHOT) }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    assert.equal(noOrigin.status, 403);
    assert.equal((await noOrigin.json()).error.code, 'invalid_origin');

    const first = new StudioHostedHttpClient({ baseUrl, timeoutMs });
    await first.redeem(start.code);
    await assert.rejects(first.redeem(start.code), expectApiCode('invalid_pair_code'));

    const client = new StudioHostedHttpClient({ baseUrl, timeoutMs });
    await assert.rejects(client.redeem('zzzzzzzzzzzzzzzzzzzzzzzz'), expectApiCode('invalid_pair_code'));

    // Raw redeem to hold a token for the raw Origin check below.
    const start2 = expectOk(await ownerPost('/pair/start', { body: { scopes: ['read'], snapshot: structuredClone(INITIAL_SNAPSHOT) } }), 'pair/start 2');
    const redeem = await fetch(`${baseUrl}${API_PREFIX}/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: start2.code }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const redeemBody = await redeem.json();
    assert.equal(redeemBody.ok, true);
    const withOrigin = await fetch(`${baseUrl}${API_PREFIX}/sessions/${start2.sessionId}/project`, {
        headers: { origin: LIVE_ORIGIN, authorization: `Bearer ${redeemBody.result.token}` },
        signal: AbortSignal.timeout(timeoutMs),
    });
    assert.equal(withOrigin.status, 403);
    assert.equal((await withOrigin.json()).error.code, 'invalid_origin', 'IDE routes never accept browser contexts');
});

test('live: v1.2 range-drafts check range_conflict, 422 diagnostics, kind:range delivery, and Apply/Undo applied parity', { skip: live ? false : SKIP_REASON }, async () => {
    const session = await pairIde();
    const project = await session.ide.getProject();
    const originalBass = project.tracks.bass; // 'note("e2 e2 e2 e2").s("triangle")'
    assert.equal(originalBass.slice(15, 17), 'e2');

    await assert.rejects(
        session.ide.proposeRangeDraft({
            requestId: 'live-range-mismatch',
            trackId: 'bass',
            baseRevision: project.revision,
            start: 15,
            end: 17,
            expected: 'g2',
            replacement: 'b1',
        }),
        expectApiCode('range_conflict'),
    );

    await assert.rejects(
        session.ide.proposeRangeDraft({
            requestId: 'live-range-bad',
            trackId: 'bass',
            baseRevision: project.revision,
            start: 0,
            end: originalBass.length,
            expected: originalBass,
            replacement: 'fetch("https://example.invalid")',
        }),
        (error) => error instanceof StudioHostedError
            && error.code === 'invalid_draft'
            && Array.isArray(error.details.diagnostics)
            && error.details.diagnostics.length >= 1,
    );

    const receipt = await session.ide.proposeRangeDraft({
        requestId: 'live-range-1',
        trackId: 'bass',
        baseRevision: project.revision,
        start: 15,
        end: 17,
        expected: 'e2',
        replacement: 'b1',
    });
    assert.equal(receipt.status, 'pending');

    const delivered = expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT) }), 'deliver range');
    assert.equal(delivered.pending?.kind, 'range');
    assert.equal(delivered.pending?.requestId, 'live-range-1');
    expectOk(await sync(session, { snapshot: structuredClone(INITIAL_SNAPSHOT), ack: { requestId: 'live-range-1', status: 'staged' } }), 'ack range staged');

    let view = await session.ide.isApplied('live-range-1');
    assert.equal(view.status, 'staged');
    assert.equal(view.kind, 'range');
    assert.equal(view.applied, false);

    const splicedBass = `${originalBass.slice(0, 15)}b1${originalBass.slice(17)}`;
    expectOk(await sync(session, { snapshot: { revision: project.revision + 1, tracks: { ...INITIAL_SNAPSHOT.tracks, bass: splicedBass } } }), 'apply range');
    view = await session.ide.isApplied('live-range-1');
    assert.equal(view.applied, true);
    assert.equal(view.revision, project.revision + 1);

    expectOk(await sync(session, { snapshot: { revision: project.revision + 2, tracks: { ...INITIAL_SNAPSHOT.tracks, bass: originalBass } } }), 'undo range');
    view = await session.ide.isApplied('live-range-1');
    assert.equal(view.applied, false);
    assert.equal(view.revision, project.revision + 2);
});
