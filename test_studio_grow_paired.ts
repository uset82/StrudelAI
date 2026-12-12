import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createStudioProject } from './src/lib/studio/commands';
import { createStudioPairingHttpServer } from './src/lib/studio/pairing-http';
import { StudioPairingBroker, StudioPairingError } from './src/lib/studio/pairing';
import {
    GARDEN_PAIRING_COPY, buildGardenVariationRequest, gardenChangeKind, gardenComparisonSnapshotSchema,
    gardenTracksInPrompt, gardenVariationReceiptSchema, gardenVariationRequestSchema, type GardenLiveSnapshot,
} from './src/lib/studio/gardenPaired';
import { createStudioLiveClient } from './tools/studio-live-client';

const project = createStudioProject({
    drums: 's("bd sd")',
    bass: 'note("e2 e2 e2 e2").s("triangle")',
    melody: 'note("g4").s("sine")',
});
const snapshot = { revision: project.revision, tracks: project.tracks };

const growth = Array.from({ length: 12 }, (_, index) => Math.round((0.05 + index * 0.075) * 100) / 100);
const garden: GardenLiveSnapshot = gardenComparisonSnapshotSchema.parse({
    version: 1,
    roomId: 'bass-room-7',
    projectRevision: project.revision,
    plantRevision: 7,
    seed: 'bass-subsoil',
    depth: 'wild',
    sounding: false,
    target: { trackId: 'bass' },
    selectedBranch: 3,
    growth,
    selectedSlot: 'Original',
    candidates: null,
});
const pairedSnapshot = { ...snapshot, garden };
const built = buildGardenVariationRequest({ prompt: 'Give this bass more bite', snapshot: garden, requestId: 'grow-bass-1' });
assert.ok(built.ok);
const request = built.request;
const receipt = {
    status: 'ready' as const,
    requestId: request.requestId,
    roomId: request.roomId,
    projectRevision: request.projectRevision,
    plantRevision: request.plantRevision,
    candidateIds: { A: 'candidate-a', B: 'candidate-b', C: 'candidate-c' },
};
const expectCode = (code: string) => (error: unknown) => error instanceof StudioPairingError && error.code === code;

test('the shared paired fixture validates against the same contract and keeps browser actions separate', () => {
    const fixture = JSON.parse(readFileSync(new URL('./docs/design/studio-ui/verification/grow/deepseek/fixtures.json', import.meta.url), 'utf8'));
    assert.equal(gardenComparisonSnapshotSchema.safeParse(fixture.garden).success, true);
    assert.equal(gardenVariationRequestSchema.safeParse(fixture.request).success, true);
    assert.equal(gardenVariationReceiptSchema.safeParse(fixture.readyReceipt).success, true);
    assert.equal(gardenComparisonSnapshotSchema.safeParse(fixture.readyGarden).success, true);
    assert.deepEqual(fixture.garden.candidates, null);
    assert.deepEqual(fixture.readyGarden.selectedSlot, 'Original');
    assert.deepEqual(fixture.readyGarden.candidates.A.id, fixture.readyReceipt.candidateIds.A);
    assert.equal(gardenComparisonSnapshotSchema.safeParse(fixture.selectedSilentB).success, true);
    assert.equal(gardenComparisonSnapshotSchema.safeParse(fixture.soundingB).success, true);
    assert.equal(fixture.selectedSilentB.selectedSlot, 'B');
    assert.equal(fixture.selectedSilentB.sounding, false);
    assert.equal(fixture.soundingB.selectedSlot, 'B');
    assert.equal(fixture.soundingB.sounding, true, 'selection is distinct from the browser-owned signal');
    assert.equal(fixture.garden.sounding, false);
    for (const state of ['pending', 'ready', 'duplicate', 'stale', 'disconnected', 'idle'] as const) {
        assert.deepEqual(fixture.copy[state], GARDEN_PAIRING_COPY[state]);
        assert.notEqual(GARDEN_PAIRING_COPY[state].signal, 'playback');
    }
    assert.equal(fixture.browserSeparations.apply, 'explicit musician action; absent from this protocol');
    assert.equal(fixture.browserSeparations.playlistSync, 'explicit musician action; absent from this protocol');
});

test('paired Grow intent is deterministic, target-aware and never implies playback or Apply', () => {
    assert.equal(gardenChangeKind('Give this bass more bite'), 'more_bite');
    assert.deepEqual(gardenTracksInPrompt('Give this bass more bite'), ['bass']);
    assert.equal(gardenChangeKind('Make it darker'), 'darker');
    assert.deepEqual(buildGardenVariationRequest({ prompt: 'Give this bass more bite', snapshot: garden, requestId: 'grow-bass-1' }), built);
    assert.deepEqual(request, {
        version: 1,
        roomId: 'bass-room-7',
        requestId: 'grow-bass-1',
        projectRevision: project.revision,
        plantRevision: 7,
        target: { trackId: 'bass' },
        intent: 'Give this bass more bite',
    });
    assert.equal(JSON.stringify(request).includes('play'), false);

    const differentTrack = buildGardenVariationRequest({ prompt: 'Give the drums more bite', snapshot: garden });
    assert.ok(!differentTrack.ok && differentTrack.code === 'target_mismatch');
    const ambiguous = buildGardenVariationRequest({ prompt: 'Give the bass and drums more bite', snapshot: garden });
    assert.ok(!ambiguous.ok && ambiguous.code === 'ambiguous_target');
    const staleProject = buildGardenVariationRequest({ prompt: 'Give this bass more bite', snapshot: garden, projectRevision: project.revision + 1 });
    assert.ok(!staleProject.ok && staleProject.code === 'revision_conflict');
    const stalePlant = buildGardenVariationRequest({ prompt: 'Give this bass more bite', snapshot: garden, plantRevision: 6 });
    assert.ok(!stalePlant.ok && stalePlant.code === 'revision_conflict');
    const wrongVoice = buildGardenVariationRequest({ prompt: 'Give this snare more bite', snapshot: garden });
    assert.ok(!wrongVoice.ok && wrongVoice.code === 'target_mismatch');

    const drumsGarden = gardenComparisonSnapshotSchema.parse({ ...garden, target: { trackId: 'drums', drumVoice: 'kick' } });
    const drumsRequest = buildGardenVariationRequest({ prompt: 'Give this kick more bite', snapshot: drumsGarden });
    assert.ok(drumsRequest.ok);
    assert.deepEqual(drumsRequest.request.target, { trackId: 'drums', drumVoice: 'kick' });
});

test('a read-only pairing can inspect the plant but cannot request a variation family', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read'], snapshot: pairedSnapshot });
    const reader = broker.redeem({ code: owner.code });
    assert.deepEqual(broker.inspect(owner.sessionId, reader.token), pairedSnapshot);
    assert.throws(() => broker.submitGardenVariation(owner.sessionId, reader.token, request), expectCode('insufficient_scope'));
    assert.equal(broker.inspect(owner.sessionId, reader.token).garden?.selectedSlot, 'Original');
    assert.deepEqual(broker.inspect(owner.sessionId, reader.token).tracks, project.tracks);
});

test('pending Grow has no candidate IDs; one ready receipt carries stable A/B/C IDs and stays unapplied', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: pairedSnapshot });
    const client = broker.redeem({ code: owner.code });
    const sync = (body: Record<string, unknown>) => broker.sync(owner.sessionId, owner.ownerToken, body);
    const sent = broker.submitGardenVariation(owner.sessionId, client.token, request);
    assert.equal(sent.status, 'pending');
    assert.equal(broker.status(owner.sessionId, client.token, request.requestId).garden, undefined);
    assert.deepEqual(broker.submitGardenVariation(owner.sessionId, client.token, request), sent, 'duplicate request reuses the same pending receipt');
    assert.throws(() => broker.submitGardenVariation(owner.sessionId, client.token, {
        ...request, intent: 'Make it darker',
    }), expectCode('request_conflict'));

    const delivered = sync({ snapshot: pairedSnapshot });
    const deliveredPending = delivered.pending as { kind?: string; requestId?: string; request?: unknown } | null;
    assert.equal(deliveredPending?.kind, 'garden');
    assert.equal(deliveredPending?.requestId, request.requestId);
    assert.deepEqual(deliveredPending?.request, request);
    assert.throws(() => sync({ snapshot: pairedSnapshot, ack: { requestId: request.requestId, status: 'staged' } }), expectCode('invalid_ack'));
    assert.equal(broker.status(owner.sessionId, client.token, request.requestId).status, 'pending');
    const acked = sync({ snapshot: pairedSnapshot, ack: { requestId: request.requestId, status: 'staged', garden: receipt } });
    assert.equal(acked.pending, null);
    const ready = broker.status(owner.sessionId, client.token, request.requestId);
    assert.equal(ready.status, 'staged');
    assert.deepEqual(ready.garden, receipt);
    assert.deepEqual(broker.inspect(owner.sessionId, client.token).tracks, project.tracks, 'acknowledging a family never edits the project');
    assert.equal(broker.inspect(owner.sessionId, client.token).garden?.selectedSlot, 'Original');
    assert.equal(broker.inspect(owner.sessionId, client.token).garden?.sounding, false, 'an acknowledged family is not playback');
    assert.deepEqual(broker.submitGardenVariation(owner.sessionId, client.token, request), ready, 'retry after acknowledgement returns the same family');
});

test('a Grow request delivered after the plant revision changes is rejected as stale, with no candidate IDs', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: pairedSnapshot });
    const client = broker.redeem({ code: owner.code });
    broker.submitGardenVariation(owner.sessionId, client.token, request);
    const advanced = {
        ...pairedSnapshot,
        garden: { ...garden, plantRevision: 8, growth: growth.map((value) => Math.min(1, value + 0.05)) },
    };
    assert.deepEqual(broker.sync(owner.sessionId, owner.ownerToken, { snapshot: advanced }), { paired: true, pending: null });
    const stale = broker.status(owner.sessionId, client.token, request.requestId);
    assert.equal(stale.status, 'rejected');
    assert.match(stale.reason ?? '', /Grow|changed/i);
    assert.equal(stale.garden, undefined);
    assert.equal(broker.inspect(owner.sessionId, client.token).garden?.plantRevision, 8);
    assert.deepEqual(broker.inspect(owner.sessionId, client.token).tracks, project.tracks);
});

test('a normal project edit on another track does not fail Grow sync, but makes the pending request stale', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: pairedSnapshot });
    const client = broker.redeem({ code: owner.code });
    broker.submitGardenVariation(owner.sessionId, client.token, request);
    const editedProject = {
        ...pairedSnapshot,
        revision: project.revision + 1,
        tracks: { ...project.tracks, bass: 'expr:note("e2 e2 g2 b2").s("triangle")' },
        garden: { ...garden, projectRevision: project.revision + 1 },
    };
    // The plant fingerprint must not include the unrelated project revision.
    assert.deepEqual(broker.sync(owner.sessionId, owner.ownerToken, { snapshot: editedProject }), { paired: true, pending: null });
    const stale = broker.status(owner.sessionId, client.token, request.requestId);
    assert.equal(stale.status, 'rejected');
    assert.match(stale.reason ?? '', /project|changed/i);
    assert.equal(stale.garden, undefined);
    assert.equal(broker.inspect(owner.sessionId, client.token).garden?.plantRevision, 7);
});

test('selection and per-slot growth changes at the same plant revision reach sync', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: pairedSnapshot });
    const client = broker.redeem({ code: owner.code });
    assert.deepEqual(broker.sync(owner.sessionId, owner.ownerToken, {
        snapshot: {
            ...pairedSnapshot,
            garden: { ...garden, selectedSlot: 'B', growth: growth.map((value) => Math.min(1, value + 0.1)) },
        },
    }), { paired: true, pending: null });
    assert.equal(broker.inspect(owner.sessionId, client.token).garden?.selectedSlot, 'B');
});

test('another room cannot read or acknowledge the family; disconnect is recoverable at the client boundary', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: pairedSnapshot });
    const client = broker.redeem({ code: owner.code });
    const other = broker.consent({
        scopes: ['read', 'draft'],
        snapshot: { ...pairedSnapshot, garden: { ...garden, roomId: 'other-room', plantRevision: 4 } },
    });
    const otherClient = broker.redeem({ code: other.code });
    assert.throws(() => broker.inspect(owner.sessionId, otherClient.token), expectCode('unauthorized'));
    assert.throws(() => broker.submitGardenVariation(other.sessionId, client.token, request), expectCode('unauthorized'));
    assert.throws(() => broker.sync(other.sessionId, owner.ownerToken, { snapshot: pairedSnapshot }), expectCode('unauthorized'));
    broker.revoke(owner.sessionId, owner.ownerToken);
    assert.throws(() => broker.inspect(owner.sessionId, client.token), expectCode('pairing_revoked'));
});

test('the loopback HTTP bridge and IDE client exchange the same request and candidate IDs', { timeout: 15_000 }, async () => {
    const origin = 'http://127.0.0.1:3000';
    const broker = new StudioPairingBroker();
    const server = createStudioPairingHttpServer(origin, broker);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    const ride = async (input: URL | RequestInfo, options?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push({ url, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
        return fetch(input, options);
    };
    try {
        const started = await fetch(`${base}/v1/pair/start`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
            body: JSON.stringify({ scopes: ['read', 'draft'], snapshot: pairedSnapshot }),
        }).then((response) => response.json());
        assert.equal(started.ok, true);
        const redeemed = await fetch(`${base}/v1/pair/redeem`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: started.result.code }),
        }).then((response) => response.json());
        assert.equal(redeemed.ok, true);
        const live = createStudioLiveClient(started.result.sessionId, redeemed.result.token, true, ride, base);
        assert.ok(live.tools.some(({ id, mutates }) => id === 'garden_inspect' && !mutates));
        assert.ok(live.tools.some(({ id, mutates }) => id === 'garden_request_variations' && mutates));
        const inspected = await live.run('garden_inspect', {});
        if (!inspected.ok) throw new Error(inspected.error.message);
        assert.deepEqual(inspected.result.garden, garden);

        const pending = await live.run('garden_request_variations', {
            prompt: 'Give this bass more bite', requestId: request.requestId,
            projectRevision: project.revision, plantRevision: 7,
        });
        if (!pending.ok) throw new Error(pending.error.message);
        assert.equal(pending.result.status, 'pending');
        assert.deepEqual(pending.result.request, request);
        assert.equal(pending.result.playback, 'not_started');
        assert.equal(pending.result.applied, false);
        const post = calls.find(({ url }) => url.endsWith('/garden-variations'));
        assert.deepEqual(post?.body, request);

        const sync = (body: Record<string, unknown>) => fetch(`${base}/v1/owner/${started.result.sessionId}/sync`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Authorization: `Bearer ${started.result.ownerToken}` },
            body: JSON.stringify(body),
        }).then((response) => response.json());
        const delivered = await sync({ snapshot: pairedSnapshot });
        assert.equal(delivered.ok, true);
        assert.equal(delivered.result.pending.kind, 'garden');
        await sync({ snapshot: pairedSnapshot, ack: { requestId: request.requestId, status: 'staged', garden: receipt } });
        const status = await live.run('paired_draft_status', { requestId: request.requestId });
        if (!status.ok) throw new Error(status.error.message);
        assert.equal(status.result.status, 'staged');
        assert.deepEqual(status.result.garden, receipt);
        const duplicate = await live.run('garden_request_variations', {
            prompt: 'Give this bass more bite', requestId: request.requestId,
            projectRevision: project.revision, plantRevision: 7,
        });
        if (!duplicate.ok) throw new Error(duplicate.error.message);
        assert.equal(duplicate.result.status, 'staged');
        assert.deepEqual(duplicate.result.garden, receipt);

        const otherRoom = await fetch(`${base}/v1/pair/start`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
            body: JSON.stringify({ scopes: ['read'], snapshot: { ...pairedSnapshot, garden: { ...garden, roomId: 'other-room' } } }),
        }).then((response) => response.json());
        const wrongRoom = await fetch(`${base}/v1/sessions/${otherRoom.result.sessionId}/project`, {
            headers: { Authorization: `Bearer ${redeemed.result.token}` },
        });
        assert.equal(wrongRoom.status, 401);
        await fetch(`${base}/v1/owner/${started.result.sessionId}/revoke`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Authorization: `Bearer ${started.result.ownerToken}` },
            body: '{}',
        });
        const disconnected = await live.run('garden_inspect', {});
        assert.equal(disconnected.ok, false);
        assert.equal(disconnected.error?.code, 'pairing_revoked');
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});
