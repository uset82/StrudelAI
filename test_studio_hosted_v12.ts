import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { arrangementSnapshotSchema } from './src/lib/studio/arrangementPlan';
import { stageHostedBrowserRangeDraft } from './src/lib/studio/browser-range-draft';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import {
    createHostedPairingHttpHandler,
    createHostedPairingNextRoute,
    FileHostedPairingStore,
    HOSTED_PAIRING_DEFAULTS,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HostedPairingService,
    migrateHostedPairingPostgres,
    PostgresHostedPairingStore,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedCommandReceipt,
    type HostedDraftReceipt,
    type HostedPairingAuditEvent,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedPairingStore,
    type HostedRedeemResult,
    type HostedSqlExecutor,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';
import {
    HOSTED_COMMAND_CANCEL_REASONS,
    HOSTED_COMMAND_REJECT_REASONS,
    HOSTED_LANES,
    HOSTED_LANE_HAS_BASE_REVISION,
    HOSTED_LANE_ROUTES,
    HOSTED_LANE_UNAVAILABLE_CODES,
    HOSTED_MULTI_TRACK_ROUTE,
    HOSTED_RANGE_ROUTE,
    HOSTED_V12_EXAMPLES,
    hostedCommandReceiptSchemaV12,
    hostedDraftReceiptSchemaV12,
    hostedPendingLaneItemSchema,
    hostedPendingMultiTrackDraftSchema,
    hostedPendingRangeDraftSchema,
    hostedSnapshotSchemaV12,
    type HostedLane,
} from './src/lib/studio/hostedLanes';
import { mixerSnapshotSchema } from './src/lib/studio/mixerPlan';
import { ssnnSnapshotSchema } from './src/lib/studio/ssnnPlan';
import { voiceSnapshotSchema } from './src/lib/studio/voicePlan';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const PROD_ORIGIN = 'https://strudelai.netlify.app';

const BASE_TRACKS = {
    drums: 's("bd sd bd sd")',
    bass: 'note("e2 e2 g2 a2").s("triangle")',
    melody: 'note("e4 g4 b4").s("sine")',
    voice: '',
    fx: '',
} as const;

const SSNN_STATE = createDefaultSSNNState();
const MIXER_STRIP = {
    gain: 0.8,
    muted: false,
    solo: false,
    fx: { lpf: 0.5, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 },
};

const ALL_LANE_SNAPSHOTS = {
    arrangement: arrangementSnapshotSchema.parse({
        revision: 3,
        totalBars: 16,
        bpm: 124,
        timeSignature: { beats: 4, noteValue: 4 },
        loop: { startBar: 0, endBar: 8, enabled: false },
        lanes: [
            {
                id: 'main-bass',
                name: 'Bass',
                type: 'bass',
                clips: [{ id: 'opening', name: 'Bass line', startBar: 0, lengthBars: 4, muted: false }],
            },
        ],
        markers: [{ id: 'intro', name: 'Intro', bar: 0 }],
    }),
    ssnn: ssnnSnapshotSchema.parse({
        revision: 1,
        presetId: 1,
        name: 'SSNN_factory',
        engines: SSNN_STATE.activeEngines,
        columns: SSNN_STATE.columns,
        morph: SSNN_STATE.morph,
        bernoulli: SSNN_STATE.bernoulli,
        decay: SSNN_STATE.decay,
        wetDry: SSNN_STATE.wetDry,
        mgain: SSNN_STATE.mgain,
    }),
    voice: voiceSnapshotSchema.parse({
        revision: 0,
        presetId: 'neutral',
        effects: { pitch: 0, speed: 1, lowCut: 60, highCut: 8000, distortion: 0, reverb: 0, delay: 0, gain: 1 },
    }),
    mixer: mixerSnapshotSchema.parse({
        revision: 5,
        bpm: 120,
        tracks: {
            drums: MIXER_STRIP,
            bass: MIXER_STRIP,
            melody: MIXER_STRIP,
            voice: MIXER_STRIP,
            fx: MIXER_STRIP,
        },
    }),
    dj: structuredClone(HOSTED_V12_EXAMPLES.djSnapshot),
};

const BASE_SNAPSHOT: HostedPairingSnapshot = {
    revision: 3,
    tracks: { ...BASE_TRACKS },
};

const FULL_V12_SNAPSHOT: HostedPairingSnapshot = {
    revision: 3,
    tracks: { ...BASE_TRACKS },
    ...ALL_LANE_SNAPSHOTS,
};

interface BackendHarness {
    name: string;
    openStore: () => HostedPairingStore;
    cleanup: () => Promise<void>;
}

async function createFileHarness(): Promise<BackendHarness> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-v12-'));
    const filePath = join(dir, 'hosted-pairing-store.json');
    return {
        name: 'FileHostedPairingStore',
        openStore: () => new FileHostedPairingStore({ filePath }),
        cleanup: async () => {
            await rm(dir, { recursive: true, force: true });
        },
    };
}

async function createPGliteHarness(): Promise<BackendHarness> {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    return {
        name: 'PostgresHostedPairingStore (PGlite)',
        openStore: () => new PostgresHostedPairingStore({ sql: pg }),
        cleanup: async () => {
            await pg.close();
        },
    };
}

async function withEachBackend(run: (harness: BackendHarness) => Promise<void>): Promise<void> {
    for (const factory of [createFileHarness, createPGliteHarness]) {
        const harness = await factory();
        try {
            await run(harness);
        } finally {
            await harness.cleanup();
        }
    }
}

async function callJson<T>(
    handler: { handleRequest(request: Request): Promise<Response> },
    path: string,
    init?: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; payload: HostedApiEnvelope<T>; text: string }> {
    const hasBody = init?.body !== undefined;
    const response = await handler.handleRequest(
        new Request(`${PROD_ORIGIN}${PREFIX}${path}`, {
            method: init?.method ?? (hasBody ? 'POST' : 'GET'),
            headers: {
                ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
                ...init?.headers,
            },
            ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
        }),
    );
    const text = await response.text();
    return {
        status: response.status,
        payload: JSON.parse(text) as HostedApiEnvelope<T>,
        text,
    };
}

function makeServer(
    harness: BackendHarness,
    options: {
        now: () => number;
        onEvent?: (event: HostedPairingAuditEvent) => void;
        commandTtlMs?: number;
        performCommandTtlMs?: number;
    },
) {
    const store = harness.openStore();
    const service = new HostedPairingService({
        store,
        now: options.now,
        onEvent: options.onEvent,
        commandTtlMs: options.commandTtlMs,
        performCommandTtlMs: options.performCommandTtlMs,
    });
    const handler = createHostedPairingHttpHandler(service, {
        allowedOrigins: [PROD_ORIGIN],
    });
    return { store, service, handler };
}

async function pairSession(
    handler: { handleRequest(request: Request): Promise<Response> },
    scopes: HostedPairingScope[],
    snapshot: HostedPairingSnapshot,
) {
    const start = await callJson<HostedStartPairingResult>(handler, '/pair/start', {
        headers: { Origin: PROD_ORIGIN },
        body: { scopes, snapshot },
    });
    assert.equal(start.status, 200, `pair/start failed: ${start.text}`);
    assert.ok(start.payload.ok);

    const redeem = await callJson<HostedRedeemResult>(handler, '/pair/redeem', {
        body: { code: start.payload.result.code },
    });
    assert.equal(redeem.status, 200, `pair/redeem failed: ${redeem.text}`);
    assert.ok(redeem.payload.ok);

    return {
        sessionId: start.payload.result.sessionId,
        ownerToken: start.payload.result.ownerToken,
        clientToken: redeem.payload.result.token,
        ownerHeaders: {
            Origin: PROD_ORIGIN,
            Authorization: `Bearer ${start.payload.result.ownerToken}`,
        },
        ideHeaders: {
            Authorization: `Bearer ${redeem.payload.result.token}`,
        },
    };
}

test('one browser can approve one plugin connection request, atomically and without giving chat a pairing code', async () => {
    await withEachBackend(async harness => {
        let now = 1_000_000;
        const { service } = makeServer(harness, { now: () => now });
        const start = (scopes: HostedPairingScope[] = ['read', 'draft', 'control']) =>
            service.startPairing(PROD_ORIGIN, { scopes, snapshot: FULL_V12_SNAPSHOT });
        const a = await start();
        const b = await start();
        const readOnly = await start(['read']);
        const legacy = await service.initializeMcpSession();
        const first = await service.initializePluginPairing();
        const approve = (id: string, owner: HostedStartPairingResult) =>
            service.approvePluginPairing(id, PROD_ORIGIN, owner);
        await assert.rejects(approve(legacy.mcpSessionId, a), { code: 'unauthorized' });
        await assert.rejects(service.mcpRedeemPairing(first.mcpSessionId, { code: a.code }), { code: 'invalid_pair_code' });
        await assert.rejects(approve(first.mcpSessionId, readOnly), { code: 'insufficient_scope' });
        await assert.rejects(approve(first.mcpSessionId, { ...a, ownerToken: b.ownerToken }), { code: 'unauthorized' });
        await assert.rejects(service.approvePluginPairing(first.mcpSessionId, 'https://elsewhere.example', a), { code: 'invalid_origin' });
        await assert.rejects(service.mcpGetProject(first.mcpSessionId), { code: 'not_paired' });

        const competing = await Promise.allSettled([approve(first.mcpSessionId, a), approve(first.mcpSessionId, b)]);
        assert.equal(competing.filter(outcome => outcome.status === 'fulfilled').length, 1);
        const winner = competing[0].status === 'fulfilled' ? a : b;
        const other = winner === a ? b : a;
        const grant = await approve(first.mcpSessionId, winner);
        assert.equal(grant.sessionId, winner.sessionId);
        assert.deepEqual(await service.mcpGetProject(first.mcpSessionId), FULL_V12_SNAPSHOT);
        await assert.rejects(approve(first.mcpSessionId, other), { code: 'already_paired' });
        await assert.rejects(service.redeemPairing({ code: winner.code }), { code: 'invalid_pair_code' });
        await assert.rejects(service.mcpRedeemPairing(legacy.mcpSessionId, { code: winner.code }), { code: 'invalid_pair_code' });
        const second = await service.initializePluginPairing();
        const third = await service.initializePluginPairing();
        const simultaneous = await Promise.allSettled([approve(second.mcpSessionId, other), approve(third.mcpSessionId, other)]);
        assert.equal(simultaneous.filter(outcome => outcome.status === 'fulfilled').length, 1);
        const unclaimed = simultaneous[0].status === 'fulfilled' ? third : second;
        await assert.rejects(service.mcpGetProject(unclaimed.mcpSessionId), { code: 'not_paired' });
        await assert.rejects(approve(unclaimed.mcpSessionId, winner), { code: 'already_paired' });
        await service.revokeSession(winner.sessionId, PROD_ORIGIN, winner.ownerToken);
        await assert.rejects(approve(first.mcpSessionId, winner), { code: 'unauthorized' });
        now = unclaimed.unpairedExpiresAt;
        const late = await start();
        await assert.rejects(approve(unclaimed.mcpSessionId, late), { code: 'unauthorized' });
        const expiring = await service.initializePluginPairing();
        now += HOSTED_PAIRING_DEFAULTS.browserLeaseMs;
        await assert.rejects(approve(expiring.mcpSessionId, late), { code: 'unauthorized' });
    });
});

test('explicit studio control is scoped, idempotent and acknowledged by the paired browser', async () => {
    await withEachBackend(async harness => {
        let now = 1_000_000;
        const { service } = makeServer(harness, { now: () => now });
        const direct = { directControl: true };
        let snapshot = structuredClone(FULL_V12_SNAPSHOT);
        const pair = async (scopes: HostedPairingScope[]) => {
            const owner = await service.startPairing(PROD_ORIGIN, { scopes, snapshot });
            const { mcpSessionId } = await service.initializeMcpSession();
            await service.mcpRedeemPairing(mcpSessionId, { code: owner.code });
            return { owner, mcpSessionId };
        };
        const tune = { requestId: 'tune', trackId: 'bass', baseRevision: snapshot.revision, source: 'note("c2 eb2")' };
        await assert.rejects(pair(['control']), { code: 'invalid_input' });
        const reviewed = await pair(['read', 'draft', 'perform']);
        await assert.rejects(service.mcpProposeDraft(reviewed.mcpSessionId, tune, direct), { code: 'insufficient_scope' });
        await service.mcpProposeDraft(reviewed.mcpSessionId, tune);
        const reviewedSync = (input: unknown) =>
            service.syncBrowser(reviewed.owner.sessionId, PROD_ORIGIN, reviewed.owner.ownerToken, input);
        assert.equal((await reviewedSync({ snapshot })).direct, undefined);
        await assert.rejects(reviewedSync({ snapshot, ack: { requestId: 'tune', status: 'applied' } }), { code: 'invalid_ack' });
        assert.deepEqual(await service.mcpGetRequestStatus(reviewed.mcpSessionId, 'tune', direct),
            { requestId: 'tune', status: null, applied: null });

        const { owner, mcpSessionId } = await pair(['read', 'draft', 'control']);
        const sync = (input: unknown) => service.syncBrowser(owner.sessionId, PROD_ORIGIN, owner.ownerToken, input);
        const status = (requestId: string) => service.mcpGetRequestStatus(mcpSessionId, requestId);
        const ack = (requestId: string, outcome: 'applied' | 'staged') =>
            sync({ snapshot, ack: { requestId, status: outcome } });
        const receipt = await service.mcpProposeDraft(mcpSessionId, tune, direct);
        assert.equal(receipt.status, 'pending');
        await assert.rejects(ack('tune', 'applied'), { code: 'invalid_ack' });
        await assert.rejects(service.mcpProposeDraft(mcpSessionId, tune), { code: 'request_conflict' });
        assert.deepEqual(await service.mcpProposeDraft(mcpSessionId, tune, direct), receipt);
        assert.equal((await sync({ snapshot })).direct, true);
        assert.equal((await status('tune')).applied, null, 'delivery may precede the browser commit');
        snapshot = { ...snapshot, revision: snapshot.revision + 1, tracks: { ...snapshot.tracks, bass: tune.source } };
        assert.equal((await ack('tune', 'applied')).pending, null);
        assert.equal((await status('tune')).applied, true);
        assert.equal((await service.mcpProposeDraft(mcpSessionId, tune, direct)).status, 'applied');
        assert.equal((await service.mcpGetRequestStatus(reviewed.mcpSessionId, 'tune')).applied, false);

        const multi = { requestId: 'batch', baseRevision: snapshot.revision, edits: [
            { trackId: 'drums', source: 's("hh*4")' }, { trackId: 'melody', source: 'note("c4 e4")' },
        ] };
        await service.mcpProposeMultiTrackDraft(mcpSessionId, multi, direct);
        // The musician typed after submission. Deliver the original base for conflict review.
        snapshot = { ...snapshot, revision: snapshot.revision + 1, tracks: { ...snapshot.tracks, melody: 'note("f4")' } };
        const conflict = await sync({ snapshot });
        assert.equal(conflict.direct, true);
        assert.ok(conflict.pending && 'baseRevision' in conflict.pending);
        assert.equal(conflict.pending.baseRevision, multi.baseRevision);
        await ack('batch', 'staged');
        assert.equal((await status('batch')).status, 'staged');
        snapshot = { ...snapshot, revision: snapshot.revision + 1, tracks: {
            ...snapshot.tracks, drums: multi.edits[0].source, melody: multi.edits[1].source,
        } };
        await ack('batch', 'applied');
        assert.equal((await status('batch')).applied, true);

        const mixer = (operations: unknown[]) => ({
            requestId: 'mix', lane: 'mixer', plan: { version: 1, baseRevision: snapshot.mixer!.revision, operations },
        });
        await assert.rejects(service.mcpProposeLaneDraft(mcpSessionId, mixer([{ type: 'set_tempo', bpm: 100 }]), direct), { code: 'invalid_input' });
        const mixerEdit = mixer([
            { type: 'set_mute', trackId: 'bass', muted: true },
            { type: 'set_gain', trackId: 'drums', gain: 0.5 },
            { type: 'set_solo', trackId: 'melody', solo: true },
        ]);
        await service.mcpProposeLaneDraft(mcpSessionId, mixerEdit, direct);
        assert.equal((await sync({ snapshot })).direct, true);
        const before = snapshot.mixer!;
        snapshot = { ...snapshot, mixer: { ...before, revision: before.revision + 1, tracks: {
            ...before.tracks, bass: { ...before.tracks.bass, muted: true },
            drums: { ...before.tracks.drums, gain: 0.5 }, melody: { ...before.tracks.melody, solo: true },
        } } };
        await ack('mix', 'applied');
        assert.equal((await status('mix')).applied, true);
        const range = { requestId: 'range', trackId: 'bass', baseRevision: snapshot.revision,
            start: 6, end: 8, expected: 'c2', replacement: 'd2' };
        await service.mcpProposeRangeDraft(mcpSessionId, range, direct);
        assert.equal((await sync({ snapshot })).direct, true);
        await service.revokeSession(owner.sessionId, PROD_ORIGIN, owner.ownerToken);
        await assert.rejects(ack('range', 'applied'), { code: 'unauthorized' });
        await assert.rejects(status('range'));

        const fresh = await pair(['read', 'draft', 'control']);
        await service.mcpProposeRangeDraft(fresh.mcpSessionId, range, direct);
        now += HOSTED_PAIRING_DEFAULTS.browserLeaseMs + 1;
        await assert.rejects(service.mcpGetRequestStatus(fresh.mcpSessionId, 'range'));
        await assert.rejects(service.syncBrowser(fresh.owner.sessionId, PROD_ORIGIN, fresh.owner.ownerToken, { snapshot }), { code: 'unauthorized' });
    });
});

test('v1.2 all five lanes end-to-end: project read, draft submit, single-pending, dedup across restart, sync delivery and staged ack', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_000_000_000;
        const events: HostedPairingAuditEvent[] = [];
        let server = makeServer(harness, { now: () => now, onEvent: (e) => events.push(e) });

        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft'],
            FULL_V12_SNAPSHOT,
        );

        // GET /project returns all shared lane snapshots matching v1.2 contract.
        const proj = await callJson<HostedPairingSnapshot>(server.handler, `/sessions/${sessionId}/project`, {
            headers: ideHeaders,
        });
        assert.equal(proj.status, 200, `${harness.name}: project status`);
        assert.ok(proj.payload.ok);
        assert.deepEqual(hostedSnapshotSchemaV12.parse(proj.payload.result), FULL_V12_SNAPSHOT);

        for (const lane of HOSTED_LANES) {
            const route = HOSTED_LANE_ROUTES[lane];
            const body = HOSTED_V12_EXAMPLES.laneRequests[lane];

            const submit = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/${route}`,
                { headers: ideHeaders, body },
            );
            assert.equal(submit.status, 200, `${harness.name} ${lane}: submit`);
            assert.ok(submit.payload.ok);
            assert.equal(submit.payload.result.status, 'pending');
            hostedDraftReceiptSchemaV12.parse(submit.payload.result);

            // Single-pending across every kind: track draft blocked while a lane draft is pending.
            const blockedTrack = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/drafts`,
                {
                    headers: ideHeaders,
                    body: {
                        requestId: `blocked-track-${lane}`,
                        trackId: 'bass',
                        baseRevision: 3,
                        source: 'note("e2 g2").s("triangle")',
                    },
                },
            );
            assert.equal(blockedTrack.status, 409);
            assert.equal(blockedTrack.payload.ok, false);
            assert.equal(blockedTrack.payload.error.code, 'draft_pending');

            // Simulated server restart: identical retry deduplicates cleanly.
            server = makeServer(harness, { now: () => now, onEvent: (e) => events.push(e) });
            const retry = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/${route}`,
                { headers: ideHeaders, body },
            );
            assert.equal(retry.status, 200, `${harness.name} ${lane}: retry after restart`);
            assert.deepEqual(retry.payload, submit.payload);

            // Same requestId on track draft endpoint or another lane returns 409 request_conflict.
            const crossKindConflict = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/drafts`,
                {
                    headers: ideHeaders,
                    body: {
                        requestId: body.requestId,
                        trackId: 'bass',
                        baseRevision: 3,
                        source: 'note("e2 g2").s("triangle")',
                    },
                },
            );
            assert.equal(crossKindConflict.status, 409);
            assert.equal(crossKindConflict.payload.ok, false);
            assert.equal(crossKindConflict.payload.error.code, 'request_conflict');

            const otherLane: HostedLane = lane === 'dj' ? 'mixer' : 'dj';
            const crossLaneConflict = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/${HOSTED_LANE_ROUTES[otherLane]}`,
                {
                    headers: ideHeaders,
                    body: {
                        requestId: body.requestId,
                        plan: HOSTED_V12_EXAMPLES.laneRequests[otherLane].plan,
                    },
                },
            );
            assert.equal(crossLaneConflict.status, 409);
            assert.equal(crossLaneConflict.payload.ok, false);
            assert.equal(crossLaneConflict.payload.error.code, 'request_conflict');

            // Browser sync delivers the pending lane item matching hostedPendingLaneItemSchema.
            now += 1_000;
            const syncDeliver = await callJson<HostedSyncResult>(
                server.handler,
                `/owner/${sessionId}/sync`,
                { headers: ownerHeaders, body: { snapshot: FULL_V12_SNAPSHOT } },
            );
            assert.equal(syncDeliver.status, 200);
            assert.ok(syncDeliver.payload.ok);
            assert.ok(syncDeliver.payload.result.pending);
            const pendingItem = hostedPendingLaneItemSchema.parse(syncDeliver.payload.result.pending);
            assert.equal(pendingItem.kind, lane);
            assert.equal(pendingItem.requestId, body.requestId);
            assert.deepEqual(pendingItem.plan, body.plan);

            // Browser acknowledges staged (received for review, not applied).
            now += 500;
            const syncAck = await callJson<HostedSyncResult>(
                server.handler,
                `/owner/${sessionId}/sync`,
                {
                    headers: ownerHeaders,
                    body: {
                        snapshot: FULL_V12_SNAPSHOT,
                        ack: { requestId: body.requestId, status: 'staged' },
                    },
                },
            );
            assert.equal(syncAck.status, 200);
            assert.ok(syncAck.payload.ok);
            assert.equal(syncAck.payload.result.paired, true);
            assert.equal(syncAck.payload.result.pending, null);
            assert.equal(typeof syncAck.payload.result.expiresAt, 'number');

            const receipt = await callJson<HostedDraftReceipt>(
                server.handler,
                `/sessions/${sessionId}/requests/${body.requestId}`,
                { headers: ideHeaders },
            );
            assert.equal(receipt.status, 200);
            assert.ok(receipt.payload.ok);
            assert.equal(receipt.payload.result.status, 'staged');
            hostedDraftReceiptSchemaV12.parse(receipt.payload.result);
        }

        // Confirm audit trail recorded lane submissions with zero token leaks.
        for (const lane of HOSTED_LANES) {
            assert.ok(
                events.some((e) => e.event === 'draft_submitted' && e.lane === lane),
                `${harness.name}: audit event for ${lane}`,
            );
        }
    });
});

test('v1.2 optional lane sharing, unavailable 409 codes, monotonic lane revisions and auto-reject on stale/unshared sync', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_001_000_000;
        const { handler } = makeServer(harness, { now: () => now });

        // 1. Unshared lanes are omitted from GET /project and return 409 <lane>_unavailable.
        const unshared = await pairSession(handler, ['read', 'draft'], BASE_SNAPSHOT);
        const projEmpty = await callJson<HostedPairingSnapshot>(
            handler,
            `/sessions/${unshared.sessionId}/project`,
            { headers: unshared.ideHeaders },
        );
        assert.equal(projEmpty.status, 200);
        assert.ok(projEmpty.payload.ok);
        for (const lane of HOSTED_LANES) {
            assert.equal(lane in projEmpty.payload.result, false, `${harness.name}: ${lane} must be omitted when unshared`);
            const res = await callJson<HostedDraftReceipt>(
                handler,
                `/sessions/${unshared.sessionId}/${HOSTED_LANE_ROUTES[lane]}`,
                { headers: unshared.ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests[lane] },
            );
            assert.equal(res.status, 409);
            assert.equal(res.payload.ok, false);
            assert.equal(res.payload.error.code, HOSTED_LANE_UNAVAILABLE_CODES[lane]);
        }

        // 2. Monotonic lane revision floor (including dj.djRevision and across unshare -> reshare).
        const shared = await pairSession(handler, ['read', 'draft'], FULL_V12_SNAPSHOT);

        // Stale baseRevision on the four revisioned lanes -> 409 revision_conflict.
        for (const lane of ['arrangement', 'ssnn', 'voice', 'mixer'] as const) {
            assert.equal(HOSTED_LANE_HAS_BASE_REVISION[lane], true);
            const ex = HOSTED_V12_EXAMPLES.laneRequests[lane];
            const stale = await callJson<HostedDraftReceipt>(
                handler,
                `/sessions/${shared.sessionId}/${HOSTED_LANE_ROUTES[lane]}`,
                {
                    headers: shared.ideHeaders,
                    body: {
                        requestId: `stale-${lane}`,
                        plan: { ...ex.plan, baseRevision: ex.plan.baseRevision + 1 },
                    },
                },
            );
            assert.equal(stale.status, 409, `${harness.name} ${lane}: stale baseRevision`);
            assert.equal(stale.payload.ok, false);
            assert.equal(stale.payload.error.code, 'revision_conflict');
        }

        // Same djRevision with mutated DJ state -> 409 revision_conflict.
        now += 1_000;
        const mutatedSameRev = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: {
                    snapshot: {
                        ...FULL_V12_SNAPSHOT,
                        dj: { ...ALL_LANE_SNAPSHOTS.dj, crossfader: 0.5 },
                    },
                },
            },
        );
        assert.equal(mutatedSameRev.status, 409);
        assert.equal(mutatedSameRev.payload.ok, false);
        assert.equal(mutatedSameRev.payload.error.code, 'revision_conflict');

        // Unshare DJ in one sync, then try to re-share at an older djRevision -> 409 revision_conflict.
        now += 1_000;
        const snapshotWithoutDj: HostedPairingSnapshot = {
            revision: 3,
            tracks: { ...BASE_TRACKS },
            arrangement: ALL_LANE_SNAPSHOTS.arrangement,
            ssnn: ALL_LANE_SNAPSHOTS.ssnn,
            voice: ALL_LANE_SNAPSHOTS.voice,
            mixer: ALL_LANE_SNAPSHOTS.mixer,
        };
        const unshareDjSync = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            { headers: shared.ownerHeaders, body: { snapshot: snapshotWithoutDj } },
        );
        assert.equal(unshareDjSync.status, 200);

        now += 1_000;
        const regressedDjSync = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: {
                    snapshot: {
                        ...snapshotWithoutDj,
                        dj: { ...ALL_LANE_SNAPSHOTS.dj, djRevision: 3 },
                    },
                },
            },
        );
        assert.equal(regressedDjSync.status, 409);
        assert.equal(regressedDjSync.payload.ok, false);
        assert.equal(regressedDjSync.payload.error.code, 'revision_conflict');

        // Re-sharing DJ at higher djRevision succeeds.
        now += 1_000;
        const djRev5 = { ...ALL_LANE_SNAPSHOTS.dj, djRevision: 5, crossfader: 0.25 };
        const reshareDjSync = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: { snapshot: { ...snapshotWithoutDj, dj: djRev5 } },
            },
        );
        assert.equal(reshareDjSync.status, 200);

        // 3. Pending revisioned lane plan auto-rejects when its lane revision advances before delivery.
        const submitMixer = await callJson<HostedDraftReceipt>(
            handler,
            `/sessions/${shared.sessionId}/${HOSTED_LANE_ROUTES.mixer}`,
            { headers: shared.ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.mixer },
        );
        assert.equal(submitMixer.status, 200);

        now += 1_000;
        const mixerRev6 = { ...ALL_LANE_SNAPSHOTS.mixer, revision: 6, bpm: 126 };
        const staleSync = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: { snapshot: { ...snapshotWithoutDj, mixer: mixerRev6, dj: djRev5 } },
            },
        );
        assert.equal(staleSync.status, 200);
        assert.ok(staleSync.payload.ok);
        assert.equal(staleSync.payload.result.pending, null);

        const mixerStatus = await callJson<HostedDraftReceipt>(
            handler,
            `/sessions/${shared.sessionId}/requests/${HOSTED_V12_EXAMPLES.laneRequests.mixer.requestId}`,
            { headers: shared.ideHeaders },
        );
        assert.equal(mixerStatus.status, 200);
        assert.ok(mixerStatus.payload.ok);
        assert.equal(mixerStatus.payload.result.status, 'rejected');

        // 4. Pending DJ plan does NOT auto-reject when djRevision moves (no baseRevision),
        //    but DOES auto-reject if DJ is unshared before delivery.
        const submitDj1 = await callJson<HostedDraftReceipt>(
            handler,
            `/sessions/${shared.sessionId}/${HOSTED_LANE_ROUTES.dj}`,
            { headers: shared.ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.dj },
        );
        assert.equal(submitDj1.status, 200);

        now += 1_000;
        const djRev6 = { ...djRev5, djRevision: 6, crossfader: 0.4 };
        const djDelivered = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: { snapshot: { ...snapshotWithoutDj, mixer: mixerRev6, dj: djRev6 } },
            },
        );
        assert.equal(djDelivered.status, 200);
        assert.ok(djDelivered.payload.ok);
        assert.ok(djDelivered.payload.result.pending && 'kind' in djDelivered.payload.result.pending);
        assert.equal(djDelivered.payload.result.pending.kind, 'dj');

        // Ack dj-set-1, enqueue a second DJ plan, then unshare DJ before delivery -> auto-rejected.
        now += 500;
        await callJson<HostedSyncResult>(handler, `/owner/${shared.sessionId}/sync`, {
            headers: shared.ownerHeaders,
            body: {
                snapshot: { ...snapshotWithoutDj, mixer: mixerRev6, dj: djRev6 },
                ack: { requestId: 'dj-set-1', status: 'staged' },
            },
        });
        const submitDj2 = await callJson<HostedDraftReceipt>(
            handler,
            `/sessions/${shared.sessionId}/${HOSTED_LANE_ROUTES.dj}`,
            {
                headers: shared.ideHeaders,
                body: { ...HOSTED_V12_EXAMPLES.laneRequests.dj, requestId: 'dj-set-unshared' },
            },
        );
        assert.equal(submitDj2.status, 200);

        now += 500;
        const unsharedDelivery = await callJson<HostedSyncResult>(
            handler,
            `/owner/${shared.sessionId}/sync`,
            {
                headers: shared.ownerHeaders,
                body: { snapshot: { ...snapshotWithoutDj, mixer: mixerRev6 } },
            },
        );
        assert.equal(unsharedDelivery.status, 200);
        assert.ok(unsharedDelivery.payload.ok);
        assert.equal(unsharedDelivery.payload.result.pending, null);

        const dj2Status = await callJson<HostedDraftReceipt>(
            handler,
            `/sessions/${shared.sessionId}/requests/dj-set-unshared`,
            { headers: shared.ideHeaders },
        );
        assert.equal(dj2Status.status, 200);
        assert.ok(dj2Status.payload.ok);
        assert.equal(dj2Status.payload.result.status, 'rejected');
    });
});

test('v1.2 draft diagnostics persist on rejected acks across restarts and reject invalid ack diagnostics', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_002_000_000;
        let server = makeServer(harness, { now: () => now });
        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft'],
            BASE_SNAPSHOT,
        );

        const submit = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/drafts`,
            {
                headers: ideHeaders,
                body: {
                    requestId: 'diag-track-1',
                    trackId: 'bass',
                    baseRevision: 3,
                    source: 'note("e2 g2").s("triangle")',
                },
            },
        );
        assert.equal(submit.status, 200);

        now += 500;
        const deliver = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: BASE_SNAPSHOT },
        });
        assert.equal(deliver.status, 200);
        assert.ok(deliver.payload.ok && deliver.payload.result.pending);

        // Staged ack with diagnostics -> 400 invalid_input.
        const badStaged = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: BASE_SNAPSHOT,
                ack: {
                    requestId: 'diag-track-1',
                    status: 'staged',
                    diagnostics: [{ line: 1, column: 1, message: 'not allowed on staged' }],
                },
            },
        });
        assert.equal(badStaged.status, 400);
        assert.equal(badStaged.payload.ok, false);
        assert.equal(badStaged.payload.error.code, 'invalid_input');

        // Rejected ack with valid diagnostics persists cleanly.
        const diagnostics = [
            { line: 1, column: 7, message: 'Unknown function fetch.' },
            { line: 2, column: 1, message: 'Expected closing parenthesis.' },
        ];
        now += 500;
        const rejectAck = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: BASE_SNAPSHOT,
                ack: {
                    requestId: 'diag-track-1',
                    status: 'rejected',
                    reason: 'invalid_draft',
                    diagnostics,
                },
            },
        });
        assert.equal(rejectAck.status, 200);

        // Reopen store (restart) and confirm diagnostics survive in GET /requests/{id}.
        server = makeServer(harness, { now: () => now });
        const receipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/requests/diag-track-1`,
            { headers: ideHeaders },
        );
        assert.equal(receipt.status, 200);
        assert.ok(receipt.payload.ok);
        const parsedReceipt = hostedDraftReceiptSchemaV12.parse(receipt.payload.result);
        assert.equal(parsedReceipt.status, 'rejected');
        assert.equal(parsedReceipt.reason, 'invalid_draft');
        assert.deepEqual(parsedReceipt.diagnostics, diagnostics);
    });
});

test('v1.2 DJ commands, scopes, dedup/conflict, rejection reasons and commandUpdate lifecycle', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_003_000_000;
        const events: HostedPairingAuditEvent[] = [];
        let server = makeServer(harness, { now: () => now, onEvent: (e) => events.push(e) });

        // Scope isolation: draft-only cannot submit DJ commands; perform-only cannot submit lane drafts.
        const draftOnly = await pairSession(server.handler, ['read', 'draft'], FULL_V12_SNAPSHOT);
        const forbiddenCmd = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${draftOnly.sessionId}/commands`,
            {
                headers: draftOnly.ideHeaders,
                body: { requestId: 'no-perm-1', command: { type: 'dj', action: 'stop' } },
            },
        );
        assert.equal(forbiddenCmd.status, 403);
        assert.equal(forbiddenCmd.payload.ok, false);
        assert.equal(forbiddenCmd.payload.error.code, 'insufficient_scope');

        // commandUpdate on a session without perform scope -> 200 with per-item accepted: false (DJ4.07 lease protection).
        const forbiddenUpdate = await callJson<HostedSyncResult>(
            server.handler,
            `/owner/${draftOnly.sessionId}/sync`,
            {
                headers: draftOnly.ownerHeaders,
                body: {
                    snapshot: FULL_V12_SNAPSHOT,
                    commandUpdate: { requestId: 'no-perm-1', status: 'completed' },
                },
            },
        );
        assert.equal(forbiddenUpdate.status, 200);
        assert.equal(forbiddenUpdate.payload.ok, true);
        assert.equal(forbiddenUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(forbiddenUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        const performOnly = await pairSession(server.handler, ['read', 'perform'], FULL_V12_SNAPSHOT);
        const forbiddenLane = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${performOnly.sessionId}/${HOSTED_LANE_ROUTES.dj}`,
            { headers: performOnly.ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.dj },
        );
        assert.equal(forbiddenLane.status, 403);
        assert.equal(forbiddenLane.payload.ok, false);
        assert.equal(forbiddenLane.payload.error.code, 'insufficient_scope');

        // Full session with read + draft + perform.
        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft', 'perform'],
            FULL_V12_SNAPSHOT,
        );

        // 1. DJ play command: enqueue, dedup across restart, conflict check, deliver, schedule, reject commandUpdate.
        const playBody = { requestId: 'dj-play-1', command: { type: 'dj', action: 'play', deck: 'A' } };
        const playRes = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            { headers: ideHeaders, body: playBody },
        );
        assert.equal(playRes.status, 200);
        assert.ok(playRes.payload.ok);
        assert.equal(playRes.payload.result.status, 'pending');

        // Restart and deduplicate identical DJ command.
        server = makeServer(harness, { now: () => now, onEvent: (e) => events.push(e) });
        const playRetry = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            { headers: ideHeaders, body: playBody },
        );
        assert.equal(playRetry.status, 200);
        assert.deepEqual(playRetry.payload, playRes.payload);

        // Same requestId with different deck -> 409 request_conflict.
        const playConflict = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            {
                headers: ideHeaders,
                body: { requestId: 'dj-play-1', command: { type: 'dj', action: 'play', deck: 'B' } },
            },
        );
        assert.equal(playConflict.status, 409);
        assert.equal(playConflict.payload.ok, false);
        assert.equal(playConflict.payload.error.code, 'request_conflict');

        now += 500;
        const deliverPlay = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(deliverPlay.status, 200);
        assert.ok(deliverPlay.payload.ok);
        assert.deepEqual(deliverPlay.payload.result.command?.command, { type: 'dj', action: 'play', deck: 'A' });
        assert.ok((deliverPlay.payload.result.command?.ttlMs ?? 0) > 0);

        now += 500;
        const schedPlay = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandAck: { requestId: 'dj-play-1', status: 'scheduled' },
            },
        });
        assert.equal(schedPlay.status, 200);
        assert.ok(schedPlay.payload.ok);
        assert.deepEqual(schedPlay.payload.result.commandAckResult, { requestId: 'dj-play-1', accepted: true });

        // commandUpdate on dj.play (does not expect update) -> 200 with per-item accepted: false (DJ4.07).
        const invalidPlayUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-play-1', status: 'completed' },
            },
        });
        assert.equal(invalidPlayUpdate.status, 200);
        assert.equal(invalidPlayUpdate.payload.ok, true);
        assert.equal(invalidPlayUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(invalidPlayUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // 2. DJ stop command: verify delivery and rejection of commandUpdate.
        const stopRes = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            { headers: ideHeaders, body: { requestId: 'dj-stop-1', command: { type: 'dj', action: 'stop' } } },
        );
        assert.equal(stopRes.status, 200);
        now += 500;
        const deliverStop = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(deliverStop.status, 200);
        assert.ok(deliverStop.payload.ok);
        assert.deepEqual(deliverStop.payload.result.command?.command, { type: 'dj', action: 'stop' });

        now += 500;
        await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandAck: { requestId: 'dj-stop-1', status: 'scheduled' },
            },
        });
        const invalidStopUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-stop-1', status: 'completed' },
            },
        });
        assert.equal(invalidStopUpdate.status, 200);
        assert.equal(invalidStopUpdate.payload.ok, true);
        assert.equal(invalidStopUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(invalidStopUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // 3. DJ perform_transition -> completed + idempotent retry + reject conflicting terminal change.
        const fade1 = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            {
                headers: ideHeaders,
                body: {
                    requestId: 'dj-fade-1',
                    command: { type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' },
                },
            },
        );
        assert.equal(fade1.status, 200);

        // commandUpdate BEFORE delivery -> 200 with per-item accepted: false (DJ4.07).
        const preDeliveryUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-fade-1', status: 'completed' },
            },
        });
        assert.equal(preDeliveryUpdate.status, 200);
        assert.equal(preDeliveryUpdate.payload.ok, true);
        assert.equal(preDeliveryUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(preDeliveryUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // Deliver perform_transition.
        now += 500;
        const deliverFade1 = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(deliverFade1.status, 200);
        assert.ok(deliverFade1.payload.ok);
        assert.deepEqual(deliverFade1.payload.result.command?.command, {
            type: 'dj',
            action: 'perform_transition',
            planRequestId: 'dj-set-1',
        });

        // commandUpdate while delivered but still pending (not yet scheduled) -> 200 with per-item accepted: false.
        const preScheduleUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-fade-1', status: 'completed' },
            },
        });
        assert.equal(preScheduleUpdate.status, 200);
        assert.equal(preScheduleUpdate.payload.ok, true);
        assert.equal(preScheduleUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(preScheduleUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // Schedule perform_transition.
        now += 500;
        const schedFade1 = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandAck: { requestId: 'dj-fade-1', status: 'scheduled' },
            },
        });
        assert.equal(schedFade1.status, 200);
        assert.ok(schedFade1.payload.ok);
        assert.deepEqual(schedFade1.payload.result.commandAckResult, { requestId: 'dj-fade-1', accepted: true });

        // Browser completes perform_transition later (even after performCommandTtlMs elapsed!).
        now += HOSTED_PAIRING_DEFAULTS.performCommandTtlMs + 3_000;
        const completeFade1 = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-fade-1', status: 'completed' },
            },
        });
        assert.equal(completeFade1.status, 200, `${harness.name}: completed commandUpdate`);
        assert.ok(completeFade1.payload.ok);

        const fade1Status = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands/dj-fade-1`,
            { headers: ideHeaders },
        );
        assert.equal(fade1Status.status, 200);
        assert.ok(fade1Status.payload.ok);
        assert.equal(hostedCommandReceiptSchemaV12.parse(fade1Status.payload.result).status, 'completed');
        assert.equal(fade1Status.payload.result.reason, undefined);

        // Idempotent replay of completed succeeds, whereas flipping to cancelled fails with 409 invalid_ack.
        const replayComplete = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-fade-1', status: 'completed' },
            },
        });
        assert.equal(replayComplete.status, 200);

        const flipToCancelled = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-fade-1', status: 'cancelled', reason: 'stopped' },
            },
        });
        assert.equal(flipToCancelled.status, 200);
        assert.equal(flipToCancelled.payload.ok, true);
        assert.equal(flipToCancelled.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(flipToCancelled.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // 4. All three cancel reasons (`manual_override`, `stopped`, `revoked`) on scheduled perform_transition.
        for (const cancelReason of HOSTED_COMMAND_CANCEL_REASONS) {
            const reqId = `dj-cancel-${cancelReason}`;
            const sub = await callJson<HostedCommandReceipt>(
                server.handler,
                `/sessions/${sessionId}/commands`,
                {
                    headers: ideHeaders,
                    body: {
                        requestId: reqId,
                        command: { type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' },
                    },
                },
            );
            assert.equal(sub.status, 200);
            now += 500;
            await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: FULL_V12_SNAPSHOT },
            });
            now += 500;
            const ack = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: FULL_V12_SNAPSHOT, commandAck: { requestId: reqId, status: 'scheduled' } },
            });
            assert.equal(ack.status, 200);
            now += 500;
            const cancel = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: {
                    snapshot: FULL_V12_SNAPSHOT,
                    commandUpdate: { requestId: reqId, status: 'cancelled', reason: cancelReason },
                },
            });
            assert.equal(cancel.status, 200, `${harness.name}: cancel ${cancelReason}`);
            const check = await callJson<HostedCommandReceipt>(
                server.handler,
                `/sessions/${sessionId}/commands/${reqId}`,
                { headers: ideHeaders },
            );
            assert.equal(check.status, 200);
            assert.ok(check.payload.ok);
            const parsed = hostedCommandReceiptSchemaV12.parse(check.payload.result);
            assert.equal(parsed.status, 'cancelled');
            assert.equal(parsed.reason, cancelReason);
        }

        // 5. All v1.2 command rejection reasons accepted on commandAck, and rejected command rejects commandUpdate.
        for (const rejectReason of HOSTED_COMMAND_REJECT_REASONS) {
            const reqId = `dj-rej-${rejectReason}`;
            await callJson<HostedCommandReceipt>(server.handler, `/sessions/${sessionId}/commands`, {
                headers: ideHeaders,
                body: {
                    requestId: reqId,
                    command: { type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' },
                },
            });
            now += 500;
            await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: { snapshot: FULL_V12_SNAPSHOT },
            });
            now += 500;
            const rejAck = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: {
                    snapshot: FULL_V12_SNAPSHOT,
                    commandAck: { requestId: reqId, status: 'rejected', reason: rejectReason },
                },
            });
            assert.equal(rejAck.status, 200, `${harness.name}: reject ${rejectReason}`);
            assert.ok(rejAck.payload.ok);
            assert.deepEqual(rejAck.payload.result.commandAckResult, { requestId: reqId, accepted: true });

            const receipt = await callJson<HostedCommandReceipt>(
                server.handler,
                `/sessions/${sessionId}/commands/${reqId}`,
                { headers: ideHeaders },
            );
            assert.equal(receipt.status, 200);
            assert.ok(receipt.payload.ok);
            assert.equal(receipt.payload.result.status, 'rejected');
            assert.equal(receipt.payload.result.reason, rejectReason);

            const badUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
                headers: ownerHeaders,
                body: {
                    snapshot: FULL_V12_SNAPSHOT,
                    commandUpdate: { requestId: reqId, status: 'completed' },
                },
            });
            assert.equal(badUpdate.status, 200);
            assert.equal(badUpdate.payload.ok, true);
            assert.equal(badUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
            assert.equal(badUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');
        }

        assert.ok(
            events.some((e) => e.event === 'command_updated' && e.status === 'completed' && e.commandAction === 'perform_transition'),
            `${harness.name}: command_updated audit emitted`,
        );
    });
});

test('v1.2 expiry and revocation drop queued lane plans and DJ commands cleanly from storage', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_004_000_000;
        const ttlOpts = { commandTtlMs: 15_000, performCommandTtlMs: 10_000 };
        let server = makeServer(harness, { now: () => now, ...ttlOpts });
        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft', 'perform'],
            FULL_V12_SNAPSHOT,
        );

        // Enqueue a DJ lane draft and a DJ perform_transition, then advance past expiry within browser lease.
        const djDraft = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.dj}`,
            { headers: ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.dj },
        );
        assert.equal(djDraft.status, 200);

        const djCmd = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            {
                headers: ideHeaders,
                body: {
                    requestId: 'dj-exp-1',
                    command: { type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' },
                },
            },
        );
        assert.equal(djCmd.status, 200);

        // Advance past both draft and perform command TTLs while remaining inside the 30s browser lease.
        now += 16_000;
        const syncAfterExpiry = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(syncAfterExpiry.status, 200);
        assert.ok(syncAfterExpiry.payload.ok);
        assert.equal(syncAfterExpiry.payload.result.pending, null);
        assert.equal(syncAfterExpiry.payload.result.command, null);

        const expiredDraft = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/requests/${HOSTED_V12_EXAMPLES.laneRequests.dj.requestId}`,
            { headers: ideHeaders },
        );
        assert.equal(expiredDraft.status, 200);
        assert.ok(expiredDraft.payload.ok && expiredDraft.payload.result.status === 'expired');

        const expiredCmd = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands/dj-exp-1`,
            { headers: ideHeaders },
        );
        assert.equal(expiredCmd.status, 200);
        assert.ok(expiredCmd.payload.ok && expiredCmd.payload.result.status === 'expired');

        // Late commandAck returns accepted: false, and commandUpdate returns 409 invalid_ack.
        const lateAck = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandAck: { requestId: 'dj-exp-1', status: 'scheduled' },
            },
        });
        assert.equal(lateAck.status, 200);
        assert.ok(lateAck.payload.ok);
        assert.deepEqual(lateAck.payload.result.commandAckResult, { requestId: 'dj-exp-1', accepted: false });

        const lateUpdate = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                commandUpdate: { requestId: 'dj-exp-1', status: 'completed' },
            },
        });
        assert.equal(lateUpdate.status, 200);
        assert.equal(lateUpdate.payload.ok, true);
        assert.equal(lateUpdate.payload.result.commandUpdateResults?.[0]?.accepted, false);
        assert.equal(lateUpdate.payload.result.commandUpdateResults?.[0]?.errorCode, 'invalid_ack');

        // Enqueue fresh lane plan + fresh DJ command, then revoke session.
        const freshPlan = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.arrangement}`,
            { headers: ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.arrangement },
        );
        assert.equal(freshPlan.status, 200);
        const freshCmd = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands`,
            {
                headers: ideHeaders,
                body: { requestId: 'dj-rev-1', command: { type: 'dj', action: 'play', deck: 'B' } },
            },
        );
        assert.equal(freshCmd.status, 200);

        const revoke = await callJson<{ revoked: true }>(server.handler, `/owner/${sessionId}/revoke`, {
            headers: ownerHeaders,
            body: {},
        });
        assert.equal(revoke.status, 200);
        assert.ok(revoke.payload.ok && revoke.payload.result.revoked === true);

        // After restart, nothing survives in storage and both IDE and owner get 401 unauthorized.
        server = makeServer(harness, { now: () => now });
        assert.equal(await server.store.getSession(sessionId), null, `${harness.name}: revoked session removed`);

        const afterRevokeSync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(afterRevokeSync.status, 401);

        const afterRevokeLane = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.arrangement}`,
            { headers: ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.arrangement },
        );
        assert.equal(afterRevokeLane.status, 401);

        const afterRevokeCmd = await callJson<HostedCommandReceipt>(
            server.handler,
            `/sessions/${sessionId}/commands/dj-rev-1`,
            { headers: ideHeaders },
        );
        assert.equal(afterRevokeCmd.status, 401);
    });
});

test('v1.2 HTTP endpoints reject every HOSTED_V12_EXAMPLES.invalid wire payload with 400 invalid_input', async () => {
    await withEachBackend(async (harness) => {
        const now = 1_760_005_000_000;
        const { handler } = makeServer(harness, { now: () => now });
        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            handler,
            ['read', 'draft', 'perform'],
            FULL_V12_SNAPSHOT,
        );

        for (const example of HOSTED_V12_EXAMPLES.invalid) {
            const name = example.name;
            let res: { status: number; payload: HostedApiEnvelope<unknown> };
            if (name.includes('DJ snapshot') || name.includes('deck carrying') || name.includes('crossfader')) {
                res = await callJson(handler, `/owner/${sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: { ...BASE_SNAPSHOT, dj: example.value } },
                });
            } else if (name.includes('DJ plan')) {
                res = await callJson(handler, `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.dj}`, {
                    headers: ideHeaders,
                    body: example.value,
                });
            } else if (name.includes('lane request')) {
                res = await callJson(handler, `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.mixer}`, {
                    headers: ideHeaders,
                    body: example.value,
                });
            } else if (name.includes('seek') || name.includes('perform_transition') || name.includes('third deck')) {
                res = await callJson(handler, `/sessions/${sessionId}/commands`, {
                    headers: ideHeaders,
                    body: example.value,
                });
            } else if (name.includes('cancelled') || name.includes('completed') || name.includes('update with')) {
                res = await callJson(handler, `/owner/${sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: FULL_V12_SNAPSHOT, commandUpdate: example.value },
                });
            } else if (
                name.includes('multi-track draft') ||
                name.includes('same track twice') ||
                name.includes('an unknown track') ||
                name.includes('4096 characters')
            ) {
                res = await callJson(handler, `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`, {
                    headers: ideHeaders,
                    body: example.value,
                });
            } else if (name.includes('rejection')) {
                res = await callJson(handler, `/owner/${sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: FULL_V12_SNAPSHOT, commandAck: example.value },
                });
            } else {
                res = await callJson(handler, `/owner/${sessionId}/sync`, {
                    headers: ownerHeaders,
                    body: { snapshot: FULL_V12_SNAPSHOT, ack: example.value },
                });
            }
            assert.equal(res.status, 400, `${harness.name}: "${name}" must return 400`);
            assert.equal(res.payload.ok, false, `${harness.name}: "${name}" must fail`);
            assert.equal(res.payload.error.code, 'invalid_input', `${harness.name}: "${name}" error code`);
        }
    });
});

test('v1.2 multi-track-drafts (A3): validation, single-pending, dedup/conflict across restart, kind multi_track delivery, trackId diagnostics, auto-reject and expiry/revocation', async () => {
    await withEachBackend(async (harness) => {
        let now = 1_760_006_000_000;
        let server = makeServer(harness, { now: () => now, commandTtlMs: 15_000 });

        // Scope check: read-only session cannot post multi-track-drafts (403 insufficient_scope).
        const readOnly = await pairSession(server.handler, ['read'], BASE_SNAPSHOT);
        const denied = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${readOnly.sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: readOnly.ideHeaders,
                body: { ...HOSTED_V12_EXAMPLES.multiTrackRequest, baseRevision: 3 },
            },
        );
        assert.equal(denied.status, 403);
        assert.equal(denied.payload.ok, false);
        assert.equal(denied.payload.error.code, 'insufficient_scope');

        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft'],
            FULL_V12_SNAPSHOT,
        );

        // Stale baseRevision -> 409 revision_conflict.
        const stale = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: { ...HOSTED_V12_EXAMPLES.multiTrackRequest, requestId: 'multi-stale', baseRevision: 2 },
            },
        );
        assert.equal(stale.status, 409);
        assert.equal(stale.payload.ok, false);
        assert.equal(stale.payload.error.code, 'revision_conflict');

        // Any single invalid Strudel source in the batch -> 422 invalid_draft.
        const badSource = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: {
                    requestId: 'multi-invalid-src',
                    baseRevision: 3,
                    edits: [
                        { trackId: 'bass', source: 'note("e2 g2").s("triangle")' },
                        { trackId: 'drums', source: 'fetch("https://example.invalid")' },
                    ],
                },
            },
        );
        assert.equal(badSource.status, 422);
        assert.equal(badSource.payload.ok, false);
        assert.equal(badSource.payload.error.code, 'invalid_draft');

        // Valid multi-track draft -> 200 pending, blocks track & lane drafts (409 draft_pending).
        const validBatch = {
            ...HOSTED_V12_EXAMPLES.multiTrackRequest,
            requestId: 'multi-ok-1',
            baseRevision: 3,
        };
        const submit = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            { headers: ideHeaders, body: validBatch },
        );
        assert.equal(submit.status, 200, `${harness.name}: submit multi-track`);
        assert.ok(submit.payload.ok);
        assert.equal(submit.payload.result.status, 'pending');

        const blockedLane = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_LANE_ROUTES.dj}`,
            { headers: ideHeaders, body: HOSTED_V12_EXAMPLES.laneRequests.dj },
        );
        assert.equal(blockedLane.status, 409);
        assert.equal(blockedLane.payload.ok, false);
        assert.equal(blockedLane.payload.error.code, 'draft_pending');

        // Restart: identical retry deduplicates; different content or cross-kind with same requestId -> 409 request_conflict.
        server = makeServer(harness, { now: () => now, commandTtlMs: 15_000 });
        const retry = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            { headers: ideHeaders, body: validBatch },
        );
        assert.equal(retry.status, 200);
        assert.deepEqual(retry.payload, submit.payload);

        const conflictEdit = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: {
                    ...validBatch,
                    edits: [
                        { trackId: 'bass', source: 'note("e2 b2").s("triangle")' },
                        { trackId: 'drums', source: 's("bd*4")' },
                    ],
                },
            },
        );
        assert.equal(conflictEdit.status, 409);
        assert.equal(conflictEdit.payload.ok, false);
        assert.equal(conflictEdit.payload.error.code, 'request_conflict');

        const conflictTrackKind = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/drafts`,
            {
                headers: ideHeaders,
                body: {
                    requestId: validBatch.requestId,
                    trackId: 'bass',
                    baseRevision: 3,
                    source: 'note("e2 g2").s("triangle")',
                },
            },
        );
        assert.equal(conflictTrackKind.status, 409);
        assert.equal(conflictTrackKind.payload.ok, false);
        assert.equal(conflictTrackKind.payload.error.code, 'request_conflict');

        // Browser sync delivers kind 'multi_track' matching hostedPendingMultiTrackDraftSchema.
        now += 500;
        const deliver = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: FULL_V12_SNAPSHOT },
        });
        assert.equal(deliver.status, 200);
        assert.ok(deliver.payload.ok);
        const pendingMulti = hostedPendingMultiTrackDraftSchema.parse(deliver.payload.result.pending);
        assert.equal(pendingMulti.kind, 'multi_track');
        assert.equal(pendingMulti.requestId, validBatch.requestId);
        assert.equal(pendingMulti.baseRevision, 3);
        assert.deepEqual(pendingMulti.edits, validBatch.edits);

        // Rejected ack with trackId diagnostics persists across restart and surfaces in GET /requests/{id}.
        const trackDiags = [
            { trackId: 'bass' as const, line: 1, column: 7, message: 'Unknown function fetch.' },
            { trackId: 'drums' as const, line: 1, column: 2, message: 'Unexpected token.' },
        ];
        now += 500;
        const rejectAck = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: FULL_V12_SNAPSHOT,
                ack: {
                    requestId: validBatch.requestId,
                    status: 'rejected',
                    reason: 'invalid_draft',
                    diagnostics: trackDiags,
                },
            },
        });
        assert.equal(rejectAck.status, 200);

        server = makeServer(harness, { now: () => now, commandTtlMs: 15_000 });
        const rejReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/requests/${validBatch.requestId}`,
            { headers: ideHeaders },
        );
        assert.equal(rejReceipt.status, 200);
        assert.ok(rejReceipt.payload.ok);
        const parsedRej = hostedDraftReceiptSchemaV12.parse(rejReceipt.payload.result);
        assert.equal(parsedRej.status, 'rejected');
        assert.deepEqual(parsedRej.diagnostics, trackDiags);

        // Stale multi-track batch auto-rejects if track revision advances before delivery.
        const staleQueued = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: { ...validBatch, requestId: 'multi-auto-reject' },
            },
        );
        assert.equal(staleQueued.status, 200);

        now += 500;
        const rev4Snapshot: HostedPairingSnapshot = {
            ...FULL_V12_SNAPSHOT,
            revision: 4,
            tracks: { ...BASE_TRACKS, drums: 's("bd*2 sd")' },
        };
        const autoRejectSync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: rev4Snapshot },
        });
        assert.equal(autoRejectSync.status, 200);
        assert.ok(autoRejectSync.payload.ok);
        assert.equal(autoRejectSync.payload.result.pending, null);

        const autoRejectReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/requests/multi-auto-reject`,
            { headers: ideHeaders },
        );
        assert.equal(autoRejectReceipt.status, 200);
        assert.ok(autoRejectReceipt.payload.ok && autoRejectReceipt.payload.result.status === 'rejected');

        // Expiry within browser lease: expired multi-track batch is never delivered.
        const expQueued = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: { ...validBatch, requestId: 'multi-exp-1', baseRevision: 4 },
            },
        );
        assert.equal(expQueued.status, 200);
        now += 16_000;
        const expSync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: rev4Snapshot },
        });
        assert.equal(expSync.status, 200);
        assert.ok(expSync.payload.ok && expSync.payload.result.pending === null);
        const expReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/requests/multi-exp-1`,
            { headers: ideHeaders },
        );
        assert.equal(expReceipt.status, 200);
        assert.ok(expReceipt.payload.ok && expReceipt.payload.result.status === 'expired');

        // Revocation removes queued multi-track draft cleanly from storage.
        await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${sessionId}/${HOSTED_MULTI_TRACK_ROUTE}`,
            {
                headers: ideHeaders,
                body: { ...validBatch, requestId: 'multi-rev-1', baseRevision: 4 },
            },
        );
        await callJson<{ revoked: true }>(server.handler, `/owner/${sessionId}/revoke`, {
            headers: ownerHeaders,
            body: {},
        });
        server = makeServer(harness, { now: () => now, commandTtlMs: 15_000 });
        assert.equal(await server.store.getSession(sessionId), null);
    });
});

test('v1.2 mixer and SSNN telemetry updates keep their revisions while control mutations at the same revision still fail', async () => {
    await withEachBackend(async (harness) => {
        let now = 3_000_000;
        const server = makeServer(harness, { now: () => now });
        const initialMixer = {
            ...ALL_LANE_SNAPSHOTS.mixer,
            levels: {
                master: { peakDbfs: -18.5, rmsDbfs: -22.1 },
                tracks: { bass: { peakDbfs: -19.0, rmsDbfs: -23.0 } },
            },
        };
        const initialSsnn = {
            ...ALL_LANE_SNAPSHOTS.ssnn,
            match: { referenceId: 'opaque-reference', status: 'ready' as const },
        };
        const { sessionId, ownerHeaders, ideHeaders } = await pairSession(
            server.handler,
            ['read', 'draft'],
            { ...FULL_V12_SNAPSHOT, mixer: initialMixer, ssnn: initialSsnn },
        );

        now += 750;
        const nextLevelsMixer = {
            ...initialMixer,
            levels: {
                master: { peakDbfs: -9.2, rmsDbfs: -13.4 },
                tracks: { bass: { peakDbfs: -10.1, rmsDbfs: -14.2 } },
            },
        };
        const nextSsnn = { ...initialSsnn, match: { referenceId: 'opaque-reference', status: 'running', evaluated: 24 } };
        const telemetrySync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: { ...FULL_V12_SNAPSHOT, mixer: nextLevelsMixer, ssnn: nextSsnn } },
        });
        assert.equal(telemetrySync.status, 200);
        assert.ok(telemetrySync.payload.ok);

        const readLatest = await callJson<HostedPairingSnapshot>(
            server.handler,
            `/sessions/${sessionId}/project`,
            { headers: ideHeaders },
        );
        assert.equal(readLatest.status, 200);
        assert.ok(readLatest.payload.ok);
        assert.deepEqual(readLatest.payload.result.mixer?.levels, nextLevelsMixer.levels);
        assert.deepEqual(readLatest.payload.result.ssnn?.match, nextSsnn.match);

        // Omitting levels on a subsequent sync at the same revision is also accepted.
        now += 750;
        const omitLevelsSync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: { ...FULL_V12_SNAPSHOT, mixer: ALL_LANE_SNAPSHOTS.mixer } },
        });
        assert.equal(omitLevelsSync.status, 200);

        // Mutating an actual mixer control (bpm) without bumping mixer.revision must still fail with 409.
        now += 750;
        const mutatedControlSync = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: {
                snapshot: {
                    ...FULL_V12_SNAPSHOT,
                    mixer: { ...ALL_LANE_SNAPSHOTS.mixer, bpm: ALL_LANE_SNAPSHOTS.mixer.bpm + 4 },
                },
            },
        });
        assert.equal(mutatedControlSync.status, 409);
        assert.equal(mutatedControlSync.payload.ok, false);
        if (!mutatedControlSync.payload.ok) {
            assert.equal(mutatedControlSync.payload.error.code, 'revision_conflict');
        }

        now += 750;
        const mutatedSsnn = await callJson<HostedSyncResult>(server.handler, `/owner/${sessionId}/sync`, {
            headers: ownerHeaders,
            body: { snapshot: { ...FULL_V12_SNAPSHOT, ssnn: { ...ALL_LANE_SNAPSHOTS.ssnn, morph: 0.99 } } },
        });
        assert.equal(mutatedSsnn.status, 409);
        assert.equal(mutatedSsnn.payload.ok, false);
        if (!mutatedSsnn.payload.ok) {
            assert.equal(mutatedSsnn.payload.error.code, 'revision_conflict');
        }
    });
});

test('v1.2 range-drafts (A4): check order, 422 diagnostics, single-pending, dedup/conflict across restart, kind range delivery, browser staging parity, auto-reject and expiry/revocation', async () => {
    await withEachBackend(async (harness) => {
        let now = 7_000_000;
        let server = makeServer(harness, { now: () => now, commandTtlMs: 2_000 });
        const { rangeTrackSource, rangeRequest, rangeResult } = HOSTED_V12_EXAMPLES;
        const rangeSnapshot: HostedPairingSnapshot = {
            revision: 0,
            tracks: {
                drums: BASE_TRACKS.drums,
                bass: rangeTrackSource,
                melody: BASE_TRACKS.melody,
                voice: '',
                fx: '',
            },
        };

        // 1. Scope check: read-only session cannot post range-drafts (403 insufficient_scope).
        const readOnly = await pairSession(server.handler, ['read'], rangeSnapshot);
        const deniedScope = await callJson(server.handler, `/sessions/${readOnly.sessionId}/${HOSTED_RANGE_ROUTE}`, {
            headers: readOnly.ideHeaders,
            body: rangeRequest,
        });
        assert.equal(deniedScope.status, 403, `${harness.name}: read-only denied`);
        assert.equal(deniedScope.payload.ok, false);
        if (!deniedScope.payload.ok) assert.equal(deniedScope.payload.error.code, 'insufficient_scope');

        // 2. Full read+draft session for range-drafts tests.
        const paired = await pairSession(server.handler, ['read', 'draft'], rangeSnapshot);
        const routePath = `/sessions/${paired.sessionId}/${HOSTED_RANGE_ROUTE}`;

        // 2a. 400 invalid_input for bad shapes/bounds.
        const invalidShapes = [
            { ...rangeRequest, baseRevision: undefined },
            { ...rangeRequest, expected: undefined },
            { ...rangeRequest, trackId: 'guitar' },
            { ...rangeRequest, end: 32_769 },
            { ...rangeRequest, start: -1 },
            { ...rangeRequest, start: 15.5 },
            { ...rangeRequest, replacement: 'x'.repeat(4097) },
            { ...rangeRequest, source: rangeResult },
        ];
        for (const badBody of invalidShapes) {
            const res = await callJson(server.handler, routePath, { headers: paired.ideHeaders, body: badBody });
            assert.equal(res.status, 400, `${harness.name}: expected 400 for ${JSON.stringify(badBody)}`);
            assert.equal(res.payload.ok, false);
            if (!res.payload.ok) assert.equal(res.payload.error.code, 'invalid_input');
        }

        // 2b. 409 revision_conflict before range_conflict / invalid_draft.
        const staleRev = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: { ...rangeRequest, requestId: 'range-stale', baseRevision: 99, expected: 'WRONG' },
        });
        assert.equal(staleRev.status, 409);
        assert.equal(staleRev.payload.ok, false);
        if (!staleRev.payload.ok) assert.equal(staleRev.payload.error.code, 'revision_conflict');

        // 2c. 409 range_conflict on mismatched expected text, start > end, or end > source.length.
        for (const badRange of [
            { requestId: 'range-mismatch', expected: 'g2' },
            { requestId: 'range-inverted', start: 17, end: 15, expected: '' },
            { requestId: 'range-oob', start: 30, end: 40, expected: 'x' },
        ]) {
            const res = await callJson(server.handler, routePath, {
                headers: paired.ideHeaders,
                body: { ...rangeRequest, ...badRange },
            });
            assert.equal(res.status, 409, `${harness.name}: range_conflict for ${badRange.requestId}`);
            assert.equal(res.payload.ok, false);
            if (!res.payload.ok) assert.equal(res.payload.error.code, 'range_conflict');
        }

        // 2d. 422 invalid_draft when spliced track exceeds 4096 characters.
        const tooLong = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: { ...rangeRequest, requestId: 'range-too-long', start: 0, end: 0, expected: '', replacement: '/'.repeat(4096) },
        });
        assert.equal(tooLong.status, 422);
        assert.equal(tooLong.payload.ok, false);
        if (!tooLong.payload.ok) assert.equal(tooLong.payload.error.code, 'invalid_draft');

        // 2e. 422 invalid_draft WITH bounded diagnostics when spliced source fails Strudel validation.
        const badSyntax = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: {
                ...rangeRequest,
                requestId: 'range-bad-strudel',
                start: 0,
                end: rangeTrackSource.length,
                expected: rangeTrackSource,
                replacement: 'fetch("https://example.invalid")',
            },
        });
        assert.equal(badSyntax.status, 422);
        assert.equal(badSyntax.payload.ok, false);
        if (!badSyntax.payload.ok) {
            assert.equal(badSyntax.payload.error.code, 'invalid_draft');
            assert.ok(Array.isArray(badSyntax.payload.error.diagnostics) && badSyntax.payload.error.diagnostics.length >= 1);
            assert.equal(badSyntax.payload.error.diagnostics[0].trackId, 'bass');
            assert.ok(badSyntax.payload.error.diagnostics[0].line >= 1);
            assert.ok(badSyntax.payload.error.diagnostics[0].column >= 1);
        }

        // 3. Valid range draft submits cleanly -> pending, enforces single-pending across draft kinds,
        //    deduplicates across restart, and rejects request_conflict on any changed field.
        const submitted = await callJson<HostedDraftReceipt>(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: rangeRequest,
        });
        assert.equal(submitted.status, 200, `${harness.name}: submit range failed: ${submitted.text}`);
        assert.ok(submitted.payload.ok);
        assert.equal(hostedDraftReceiptSchemaV12.parse(submitted.payload.result).status, 'pending');

        // Single-pending across single-track, multi-track, and range drafts.
        const blockedTrack = await callJson(server.handler, `/sessions/${paired.sessionId}/drafts`, {
            headers: paired.ideHeaders,
            body: { requestId: 'single-while-range', trackId: 'drums', baseRevision: 0, source: 's("bd*4")' },
        });
        assert.equal(blockedTrack.status, 409);
        if (!blockedTrack.payload.ok) assert.equal(blockedTrack.payload.error.code, 'draft_pending');

        const blockedRange = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: { ...rangeRequest, requestId: 'range-while-pending' },
        });
        assert.equal(blockedRange.status, 409);
        if (!blockedRange.payload.ok) assert.equal(blockedRange.payload.error.code, 'draft_pending');

        // Cold restart on the same durable store preserves dedup & request_conflict.
        server = makeServer(harness, { now: () => now, commandTtlMs: 2_000 });
        const dedup = await callJson<HostedDraftReceipt>(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: rangeRequest,
        });
        assert.equal(dedup.status, 200);
        assert.deepEqual(dedup.payload, submitted.payload);

        const conflictDiffReplacement = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: { ...rangeRequest, replacement: 'c2' },
        });
        assert.equal(conflictDiffReplacement.status, 409);
        if (!conflictDiffReplacement.payload.ok) assert.equal(conflictDiffReplacement.payload.error.code, 'request_conflict');

        const conflictCrossKind = await callJson(server.handler, `/sessions/${paired.sessionId}/drafts`, {
            headers: paired.ideHeaders,
            body: { requestId: rangeRequest.requestId, trackId: 'bass', baseRevision: 0, source: rangeResult },
        });
        assert.equal(conflictCrossKind.status, 409);
        if (!conflictCrossKind.payload.ok) assert.equal(conflictCrossKind.payload.error.code, 'request_conflict');

        // 4. Browser sync delivers kind:'range'; staging via real stageHostedBrowserRangeDraft succeeds and
        //    Apply/Undo preserve every untouched character byte-for-byte.
        now += 250;
        const delivery = await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: rangeSnapshot },
        });
        assert.equal(delivery.status, 200);
        assert.ok(delivery.payload.ok);
        const pendingRange = hostedPendingRangeDraftSchema.parse(delivery.payload.result.pending);
        assert.equal(pendingRange.kind, 'range');
        assert.equal(pendingRange.requestId, rangeRequest.requestId);

        let browserProject = createStudioProject(rangeSnapshot.tracks);
        const browserAck = stageHostedBrowserRangeDraft(
            browserProject,
            pendingRange,
            (input) => {
                const reply = dispatchStudioCommand(browserProject, 'code_patch_range', input);
                if (reply.ok) browserProject = reply.project;
                return reply;
            },
            now,
        );
        assert.deepEqual(browserAck, { requestId: rangeRequest.requestId, status: 'staged' });
        assert.equal(browserProject.revision, 0, 'staging must never apply');
        assert.equal(browserProject.draft?.source, rangeResult);

        now += 250;
        const ackSync = await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: rangeSnapshot, ack: browserAck },
        });
        assert.equal(ackSync.status, 200);

        const stagedReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${paired.sessionId}/requests/${rangeRequest.requestId}`,
            { headers: paired.ideHeaders },
        );
        assert.equal(stagedReceipt.status, 200);
        assert.ok(stagedReceipt.payload.ok);
        assert.equal(stagedReceipt.payload.result.status, 'staged');

        // Apply and Undo locally verify exact byte-for-byte result.
        const appliedReply = dispatchStudioCommand(browserProject, 'code_apply', {
            draftId: browserProject.draft!.id,
            baseRevision: browserProject.revision,
        });
        assert.ok(appliedReply.ok);
        browserProject = appliedReply.project;
        assert.equal(browserProject.revision, 1);
        assert.equal(browserProject.tracks.bass, rangeResult);
        const undoReply = dispatchStudioCommand(browserProject, 'code_undo', { baseRevision: browserProject.revision });
        assert.ok(undoReply.ok);
        assert.equal(undoReply.project.tracks.bass, rangeTrackSource);

        // 5. Empty-range insertion + browser rejected ack with diagnostics.
        const insertReq = { ...rangeRequest, requestId: 'range-insert', start: 17, end: 17, expected: '', replacement: ' b1' };
        const insertSub = await callJson<HostedDraftReceipt>(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: insertReq,
        });
        assert.equal(insertSub.status, 200);
        now += 250;
        const insertDelivery = await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: rangeSnapshot },
        });
        assert.ok(insertDelivery.payload.ok && hostedPendingRangeDraftSchema.parse(insertDelivery.payload.result.pending).requestId === 'range-insert');
        const diags = [{ trackId: 'bass' as const, line: 1, column: 18, message: 'Rejected by browser test.' }];
        now += 250;
        await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: {
                snapshot: rangeSnapshot,
                ack: { requestId: 'range-insert', status: 'rejected', reason: 'invalid_draft', diagnostics: diags },
            },
        });
        const rejReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${paired.sessionId}/requests/range-insert`,
            { headers: paired.ideHeaders },
        );
        assert.ok(rejReceipt.payload.ok);
        assert.equal(rejReceipt.payload.result.status, 'rejected');
        assert.deepEqual(rejReceipt.payload.result.diagnostics, diags);

        // 6. Auto-reject on sync when browser advances revision before delivery of a pending range draft.
        const deleteReq = { ...rangeRequest, requestId: 'range-delete', start: 14, end: 17, expected: ' e2', replacement: '' };
        const delSub = await callJson<HostedDraftReceipt>(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: deleteReq,
        });
        assert.equal(delSub.status, 200);
        now += 250;
        const advancedSnapshot: HostedPairingSnapshot = {
            revision: 1,
            tracks: { ...rangeSnapshot.tracks, bass: 'note("c2 c2 c2 c2").s("triangle")' },
        };
        const autoRejSync = await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: advancedSnapshot },
        });
        assert.ok(autoRejSync.payload.ok && autoRejSync.payload.result.pending === null);
        const autoRejReceipt = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${paired.sessionId}/requests/range-delete`,
            { headers: paired.ideHeaders },
        );
        assert.ok(autoRejReceipt.payload.ok && autoRejReceipt.payload.result.status === 'rejected');

        // 7. Expiry + immediate revocation.
        const expSub = await callJson<HostedDraftReceipt>(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: {
                requestId: 'range-expire',
                trackId: 'bass',
                baseRevision: 1,
                start: 15,
                end: 17,
                expected: 'c2',
                replacement: 'g1',
            },
        });
        assert.equal(expSub.status, 200);
        now += 2_500;
        const expStatus = await callJson<HostedDraftReceipt>(
            server.handler,
            `/sessions/${paired.sessionId}/requests/range-expire`,
            { headers: paired.ideHeaders },
        );
        assert.ok(expStatus.payload.ok && expStatus.payload.result.status === 'expired');

        const revoke = await callJson(server.handler, `/owner/${paired.sessionId}/revoke`, {
            headers: paired.ownerHeaders,
            body: {},
        });
        assert.equal(revoke.status, 200);
        const afterRevoke = await callJson(server.handler, routePath, {
            headers: paired.ideHeaders,
            body: rangeRequest,
        });
        assert.equal(afterRevoke.status, 401);
        if (!afterRevoke.payload.ok) assert.equal(afterRevoke.payload.error.code, 'unauthorized');
    });
});

test('pre-preview hardening: prototype-key IDs (toString, constructor, valueOf, hasOwnProperty) only query own store entries', async () => {
    await withEachBackend(async (harness) => {
        let now = 8_000_000;
        const server = makeServer(harness, { now: () => now });
        const paired = await pairSession(server.handler, ['read', 'draft', 'perform'], BASE_SNAPSHOT);

        for (const protoId of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
            const reqLookup = await callJson(server.handler, `/sessions/${paired.sessionId}/requests/${protoId}`, {
                headers: paired.ideHeaders,
            });
            assert.equal(reqLookup.status, 404, `${harness.name}: GET requests/${protoId} must be 404`);
            assert.equal(reqLookup.payload.ok, false);
            if (!reqLookup.payload.ok) assert.equal(reqLookup.payload.error.code, 'request_not_found');

            const cmdLookup = await callJson(server.handler, `/sessions/${paired.sessionId}/commands/${protoId}`, {
                headers: paired.ideHeaders,
            });
            assert.equal(cmdLookup.status, 404, `${harness.name}: GET commands/${protoId} must be 404`);
            assert.equal(cmdLookup.payload.ok, false);
            if (!cmdLookup.payload.ok) assert.equal(cmdLookup.payload.error.code, 'request_not_found');
        }

        // Sync ack / commandAck naming prototype properties must not treat Object.prototype methods as entries.
        now += 250;
        const badDraftAck = await callJson(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: BASE_SNAPSHOT, ack: { requestId: 'constructor', status: 'staged' } },
        });
        assert.equal(badDraftAck.status, 409);
        if (!badDraftAck.payload.ok) assert.equal(badDraftAck.payload.error.code, 'invalid_ack');

        now += 250;
        const badCmdAck = await callJson<HostedSyncResult>(server.handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: BASE_SNAPSHOT, commandAck: { requestId: 'toString', status: 'scheduled' } },
        });
        assert.equal(badCmdAck.status, 200);
        assert.ok(badCmdAck.payload.ok);
        assert.deepEqual(badCmdAck.payload.result.commandAckResult, { requestId: 'toString', accepted: false });

        // Using a prototype name as a fresh requestId works cleanly as an own property without colliding.
        const realDraft = await callJson<HostedDraftReceipt>(server.handler, `/sessions/${paired.sessionId}/drafts`, {
            headers: paired.ideHeaders,
            body: { requestId: 'toString', trackId: 'bass', baseRevision: 3, source: 'note("e2 g2").s("triangle")' },
        });
        assert.equal(realDraft.status, 200);
        const dupDraft = await callJson<HostedDraftReceipt>(server.handler, `/sessions/${paired.sessionId}/drafts`, {
            headers: paired.ideHeaders,
            body: { requestId: 'toString', trackId: 'bass', baseRevision: 3, source: 'note("e2 g2").s("triangle")' },
        });
        assert.equal(dupDraft.status, 200);
        assert.deepEqual(dupDraft.payload, realDraft.payload);
        const conflictDraft = await callJson(server.handler, `/sessions/${paired.sessionId}/drafts`, {
            headers: paired.ideHeaders,
            body: { requestId: 'toString', trackId: 'bass', baseRevision: 3, source: 'note("d2 a2").s("triangle")' },
        });
        assert.equal(conflictDraft.status, 409);
        if (!conflictDraft.payload.ok) assert.equal(conflictDraft.payload.error.code, 'request_conflict');
    });
});

test('pre-preview hardening: slow Postgres write revalidates command and session expiry against current clock', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    try {
        let now = 9_000_000;
        let advanceOnNextSelectMs = 0;
        const wrappedSql: HostedSqlExecutor = {
            async query<Row = Record<string, unknown>>(text: string, params?: unknown[]) {
                const res = await pg.query<Row>(text, params);
                if (advanceOnNextSelectMs > 0 && /^\s*SELECT\b/i.test(text)) {
                    now += advanceOnNextSelectMs;
                    advanceOnNextSelectMs = 0;
                }
                return res;
            },
        };
        const store = new PostgresHostedPairingStore({ sql: wrappedSql });
        const service = new HostedPairingService({
            store,
            now: () => now,
            performCommandTtlMs: 5_000,
            browserLeaseMs: 20_000,
        });
        const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [PROD_ORIGIN] });
        const paired = await pairSession(handler, ['read', 'draft', 'perform'], BASE_SNAPSHOT);

        // Queue and deliver a perform command (expires at now + 5000).
        const cmdRes = await callJson<HostedCommandReceipt>(handler, `/sessions/${paired.sessionId}/commands`, {
            headers: paired.ideHeaders,
            body: { requestId: 'slow-cmd-1', command: { type: 'transport', action: 'start' } },
        });
        assert.equal(cmdRes.status, 200);
        now += 500;
        const delivered = await callJson<HostedSyncResult>(handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: BASE_SNAPSHOT },
        });
        assert.ok(delivered.payload.ok && delivered.payload.result.command?.requestId === 'slow-cmd-1');

        // Simulate a slow Postgres SELECT during commandAck that crosses the 5s command TTL (while session lease stays valid).
        advanceOnNextSelectMs = 6_000;
        const lateAck = await callJson<HostedSyncResult>(handler, `/owner/${paired.sessionId}/sync`, {
            headers: paired.ownerHeaders,
            body: { snapshot: BASE_SNAPSHOT, commandAck: { requestId: 'slow-cmd-1', status: 'scheduled' } },
        });
        assert.equal(lateAck.status, 200);
        assert.ok(lateAck.payload.ok);
        assert.deepEqual(lateAck.payload.result.commandAckResult, { requestId: 'slow-cmd-1', accepted: false });

        const cmdStatus = await callJson<HostedCommandReceipt>(handler, `/sessions/${paired.sessionId}/commands/slow-cmd-1`, {
            headers: paired.ideHeaders,
        });
        assert.ok(cmdStatus.payload.ok && cmdStatus.payload.result.status === 'expired');

        // Simulate a slow Postgres SELECT during submitRangeDraft that crosses the 20s browser lease expiry.
        advanceOnNextSelectMs = 25_000;
        const expiredDraft = await callJson(handler, `/sessions/${paired.sessionId}/${HOSTED_RANGE_ROUTE}`, {
            headers: paired.ideHeaders,
            body: {
                requestId: 'slow-range-1',
                trackId: 'bass',
                baseRevision: 3,
                start: 6,
                end: 8,
                expected: 'e2',
                replacement: 'g2',
            },
        });
        assert.equal(expiredDraft.status, 401);
        assert.equal(expiredDraft.payload.ok, false);
        if (!expiredDraft.payload.ok) assert.equal(expiredDraft.payload.error.code, 'unauthorized');
        assert.equal(await store.getSession(paired.sessionId), null, 'expired session was purged during slow write');
    } finally {
        await pg.close();
    }
});

test('v1.2 lane, multi-track and range endpoints return 404 when AETHER_HOSTED_PAIRING flag is off', async () => {
    const route = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'test',
            [HOSTED_PAIRING_ENABLED_ENV]: '0',
            [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
        }),
    });
    for (const segment of [
        ...HOSTED_LANES.map((lane) => HOSTED_LANE_ROUTES[lane]),
        HOSTED_MULTI_TRACK_ROUTE,
        HOSTED_RANGE_ROUTE,
    ]) {
        const res = await route.handleRequest(
            new Request(`${PROD_ORIGIN}${PREFIX}/sessions/sess-1/${segment}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            }),
        );
        assert.equal(res.status, 404, `flag off ${segment}`);
        const payload = (await res.json()) as { ok: boolean; error?: { code?: string } };
        assert.equal(payload.ok, false);
        assert.equal(payload.error?.code, 'not_found');
    }
});
