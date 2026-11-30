import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import demoTracks from './src/lib/dj/demo-tracks.json';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { arrangementSnapshotSchema } from './src/lib/studio/arrangementPlan';
import { createDjBrowserSession, type DjBrowserPort, type DjView } from './src/lib/studio/browser-dj-session';
import { STUDIO_TRACKS, createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { buildStudioDjSetPlan } from './src/lib/studio/djSetPlan';
import {
    hostedAckSchema,
    hostedCommandRequestSchema,
    hostedCommandStatusSchema,
    hostedRequestIdSchema,
    hostedSnapshotSchema,
    hostedSyncSchema,
} from './src/lib/studio/hosted/types';
import {
    HOSTED_COMMAND_CANCEL_REASONS,
    HOSTED_COMMAND_REJECT_REASONS,
    HOSTED_DIAGNOSTIC_MESSAGE_MAX,
    HOSTED_LANES,
    HOSTED_LANE_HAS_BASE_REVISION,
    HOSTED_LANE_ROUTES,
    HOSTED_LANE_UNAVAILABLE_CODES,
    HOSTED_MAX_DIAGNOSTICS,
    HOSTED_MULTI_TRACK_MAX,
    HOSTED_MULTI_TRACK_MIN,
    HOSTED_MULTI_TRACK_ROUTE,
    HOSTED_RANGE_OFFSET_MAX,
    HOSTED_RANGE_RESULT_MAX,
    HOSTED_RANGE_ROUTE,
    HOSTED_RANGE_TEXT_MAX,
    HOSTED_V12_EXAMPLES,
    expectsCommandUpdate,
    hostedAckSchemaV12,
    hostedCommandAckSchemaV12,
    hostedCommandRequestSchemaV12,
    hostedCommandStatusSchemaV12,
    hostedDjAssetIdSchema,
    hostedDjDeckSchema,
    hostedDjSnapshotSchema,
    hostedLaneFromRoute,
    hostedLaneRequestSchemas,
    hostedLaneSnapshotRevision,
    hostedLaneSnapshotSchemas,
    hostedMultiTrackDraftRequestSchema,
    hostedPendingLaneItemSchema,
    hostedRangeDraftRequestSchema,
    hostedSnapshotSchemaV12,
    hostedSyncSchemaV12,
    parseHostedLaneRequest,
    spliceHostedRange,
    toHostedDiagnostics,
    type HostedCommandV12,
} from './src/lib/studio/hostedLanes';
import { mixerSnapshotSchema } from './src/lib/studio/mixerPlan';
import { StudioPairingBroker, StudioPairingError } from './src/lib/studio/pairing';
import { ssnnSnapshotSchema } from './src/lib/studio/ssnnPlan';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { voiceSnapshotSchema } from './src/lib/studio/voicePlan';
// The IDE clients' zero-dependency copy of this contract (DeepSeek's lane), checked below.
import * as clientContract from './tools/studio-hosted/contract.mjs';

const LOCAL_LANES = ['arrangement', 'ssnn', 'voice', 'mixer'] as const;
const expectCode = (code: string) => (error: unknown) => error instanceof StudioPairingError && error.code === code;

// Lane snapshots whose revisions match the shared example plans.
const project = createStudioProject({ drums: 's("bd sd")', bass: 'note("e2 e2 e2 e2").s("triangle")' });
const ssnnState = createDefaultSSNNState();
const mixerStrip = { gain: 0.8, muted: false, solo: false, fx: { lpf: 0.5, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } };
const laneSnapshots = {
    arrangement: arrangementSnapshotSchema.parse({
        revision: 3, totalBars: 16, bpm: 124, timeSignature: { beats: 4, noteValue: 4 },
        loop: { startBar: 0, endBar: 8, enabled: false },
        lanes: [{ id: 'main-bass', name: 'Bass', type: 'bass', clips: [{ id: 'opening', name: 'Bass line', startBar: 0, lengthBars: 4, muted: false }] }],
        markers: [{ id: 'intro', name: 'Intro', bar: 0 }],
    }),
    ssnn: ssnnSnapshotSchema.parse({
        revision: 1, presetId: 1, name: 'SSNN_factory', engines: ssnnState.activeEngines, columns: ssnnState.columns,
        morph: ssnnState.morph, bernoulli: ssnnState.bernoulli, decay: ssnnState.decay, wetDry: ssnnState.wetDry, mgain: ssnnState.mgain,
    }),
    voice: voiceSnapshotSchema.parse({
        revision: 0, presetId: 'neutral',
        effects: { pitch: 0, speed: 1, lowCut: 60, highCut: 8000, distortion: 0, reverb: 0, delay: 0, gain: 1 },
    }),
    mixer: mixerSnapshotSchema.parse({
        revision: 5, bpm: 120, tracks: { drums: mixerStrip, bass: mixerStrip, melody: mixerStrip, voice: mixerStrip, fx: mixerStrip },
    }),
};
const localSnapshot = { revision: project.revision, tracks: project.tracks, ...laneSnapshots };

function pairLocal(snapshot: unknown) {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot });
    const client = broker.redeem({ code: owner.code });
    const submit = (lane: typeof LOCAL_LANES[number], body: unknown) => {
        if (lane === 'arrangement') return broker.submitArrangementDraft(owner.sessionId, client.token, body);
        if (lane === 'ssnn') return broker.submitSsnnDraft(owner.sessionId, client.token, body);
        if (lane === 'voice') return broker.submitVoiceDraft(owner.sessionId, client.token, body);
        return broker.submitMixerDraft(owner.sessionId, client.token, body);
    };
    return { broker, owner, submit };
}

test('every shared example parses or fails exactly as labelled', () => {
    for (const { name, schema, value } of HOSTED_V12_EXAMPLES.valid) {
        const parsed = schema.safeParse(value);
        assert.ok(parsed.success, `${name}: ${parsed.success ? '' : parsed.error.message}`);
    }
    for (const { name, schema, value } of HOSTED_V12_EXAMPLES.invalid) {
        assert.equal(schema.safeParse(value).success, false, `${name} must be rejected`);
    }
});

test('parity: the local relay accepts, delivers and refuses the same lane bodies as the hosted contract', () => {
    for (const lane of LOCAL_LANES) {
        const body = HOSTED_V12_EXAMPLES.laneRequests[lane];
        assert.equal(parseHostedLaneRequest(lane, body).ok, true, `${lane}: hosted schema`);

        const { broker, owner, submit } = pairLocal(localSnapshot);
        assert.equal(submit(lane, body).status, 'pending', `${lane}: local relay`);
        const delivered = broker.sync(owner.sessionId, owner.ownerToken, { snapshot: localSnapshot });
        assert.ok(delivered.pending, `${lane}: delivered`);
        assert.deepEqual(hostedPendingLaneItemSchema.parse(delivered.pending), delivered.pending, `${lane}: pending item shape`);

        const extra = { ...body, requestId: `${lane}-extra`, isPlaying: true };
        assert.equal(parseHostedLaneRequest(lane, extra).ok, false, `${lane}: hosted refuses extra fields`);
        assert.throws(() => submit(lane, extra), expectCode('invalid_input'), `${lane}: local refuses extra fields`);

        const unshared = pairLocal(Object.fromEntries(Object.entries(localSnapshot).filter(([key]) => key !== lane)));
        assert.throws(() => unshared.submit(lane, body), expectCode(HOSTED_LANE_UNAVAILABLE_CODES[lane]), `${lane}: unavailable code`);

        const stale = pairLocal(localSnapshot);
        const behind = { ...body, plan: { ...body.plan, baseRevision: body.plan.baseRevision + 1 } };
        assert.equal(HOSTED_LANE_HAS_BASE_REVISION[lane], true);
        assert.throws(() => stale.submit(lane, behind), expectCode('revision_conflict'), `${lane}: stale plan`);
    }
});

test('lane routes match the local relay, and DJ stays hosted-only', () => {
    const source = readFileSync(join(process.cwd(), 'src/lib/studio/pairing-http.ts'), 'utf8');
    const agentPath = source.split('\n').find((line) => line.includes('const AGENT_PATH'));
    assert.ok(agentPath, 'pairing-http.ts declares AGENT_PATH');
    for (const lane of LOCAL_LANES) assert.ok(agentPath.includes(HOSTED_LANE_ROUTES[lane]), `${lane} route`);
    assert.equal(agentPath.includes(HOSTED_LANE_ROUTES.dj), false);
    assert.equal(HOSTED_LANE_HAS_BASE_REVISION.dj, false);
    assert.throws(
        () => new StudioPairingBroker().consent({ scopes: ['read'], snapshot: { ...localSnapshot, dj: HOSTED_V12_EXAMPLES.djSnapshot } }),
        expectCode('invalid_input'),
        'the local relay is unchanged and does not accept a DJ lane',
    );
    for (const lane of HOSTED_LANES) assert.equal(hostedLaneFromRoute(HOSTED_LANE_ROUTES[lane]), lane);
    assert.equal(hostedLaneFromRoute('drafts'), undefined);
});

test('lane snapshots reuse the local schemas and stay optional', () => {
    const local = { arrangement: arrangementSnapshotSchema, ssnn: ssnnSnapshotSchema, voice: voiceSnapshotSchema, mixer: mixerSnapshotSchema };
    for (const lane of LOCAL_LANES) assert.equal(hostedLaneSnapshotSchemas[lane], local[lane], `${lane} schema identity`);
    const v1 = { revision: project.revision, tracks: project.tracks };
    assert.ok(hostedSnapshotSchemaV12.safeParse(v1).success, 'a v1 snapshot without lanes');
    assert.ok(hostedSnapshotSchemaV12.safeParse(localSnapshot).success, 'the local consent snapshot');
    assert.ok(hostedSnapshotSchemaV12.safeParse({ ...localSnapshot, dj: HOSTED_V12_EXAMPLES.djSnapshot }).success, 'with the DJ lane');
    assert.equal(hostedSnapshotSchemaV12.safeParse({ ...v1, garden: {} }).success, false, 'unknown lanes are refused');
    assert.equal(hostedSnapshotSchema.safeParse(localSnapshot).success, false, 'v1 itself is unchanged');
});

test('drift guard: the browser DJ session sends snapshots the contract accepts', () => {
    const view: DjView = {
        decks: {
            A: { assetId: 'dj-demo-extended', playing: true, bpm: 120, bpmSource: 'declared' },
            B: { assetId: null, playing: false, bpm: null, bpmSource: null },
        },
        crossfader: 0.25,
        automation: 'idle',
    };
    const port: DjBrowserPort = {
        view: () => structuredClone(view), isAudioUnlocked: () => true, ready: () => true,
        play: () => true, perform: () => true, stop() {}, cancelRemote() {},
    };
    const session = createDjBrowserSession(true, () => port, () => {}, () => 1_000);
    const first = session.snapshot();
    assert.ok(first, 'a shared session publishes a DJ snapshot');
    const parsed = hostedDjSnapshotSchema.safeParse(first);
    assert.ok(parsed.success, parsed.success ? '' : parsed.error.message);
    view.decks.B = { assetId: 'dj-demo-drama', playing: true, bpm: 130, bpmSource: 'measured' };
    const second = session.snapshot();
    assert.ok(second && hostedDjSnapshotSchema.safeParse(second).success);
    assert.ok(hostedLaneSnapshotRevision('dj', second) > hostedLaneSnapshotRevision('dj', first), 'djRevision moves forward');
    assert.equal(createDjBrowserSession(false, () => port, () => {}, () => 1_000).snapshot(), undefined, 'not shared, no snapshot');
    assert.equal(hostedLaneSnapshotRevision('mixer', laneSnapshots.mixer), laneSnapshots.mixer.revision);
});

test('drift guard: the local multi-track tool accepts and refuses the same batches as the contract', () => {
    const batch = HOSTED_V12_EXAMPLES.multiTrackRequest;
    const fresh = createStudioProject({ drums: 's("bd sd")', bass: 'note("e2").s("triangle")' });
    assert.equal(fresh.revision, batch.baseRevision);
    const local = dispatchStudioCommand(fresh, 'code_patch_multi', batch);
    assert.ok(local.ok, local.ok ? '' : JSON.stringify(local.error));
    assert.ok(hostedMultiTrackDraftRequestSchema.safeParse(batch).success);
    for (const edits of [[batch.edits[0]], [batch.edits[0], batch.edits[0]]]) {
        assert.equal(dispatchStudioCommand(fresh, 'code_patch_multi', { ...batch, edits }).ok, false, `local refuses ${edits.length} edit(s)`);
        assert.equal(hostedMultiTrackDraftRequestSchema.safeParse({ ...batch, edits }).success, false, `hosted refuses ${edits.length} edit(s)`);
    }
    const wire = toHostedDiagnostics([
        { trackId: 'bass', diagnostics: [{ line: 2, column: 3, message: 'Bad bass.' }] },
        { trackId: 'drums', diagnostics: Array.from({ length: 12 }, () => ({ line: 1, column: 1, message: 'Bad drums.' })) },
    ]);
    assert.equal(wire.length, 10, 'per-track diagnostics share the limit of 10');
    assert.deepEqual(wire[0], { line: 2, column: 3, message: 'Bad bass.', trackId: 'bass' });
    assert.equal(wire[1].trackId, 'drums');
    assert.ok(hostedAckSchemaV12.safeParse({ requestId: 'multi-1', status: 'rejected', diagnostics: wire }).success);
});

test('drift guard: the local range tool and the hosted contract accept, splice and refuse the same ranges', () => {
    const { rangeTrackSource, rangeRequest, rangeResult } = HOSTED_V12_EXAMPLES;
    const fresh = createStudioProject({ bass: rangeTrackSource });
    assert.equal(fresh.revision, rangeRequest.baseRevision);

    const local = (change: Record<string, unknown>) => dispatchStudioCommand(fresh, 'code_patch_range', { ...rangeRequest, ...change });
    // What a server answers before it has stored anything: shape (400), then range (409), then size (422).
    const hosted = (change: Record<string, unknown>) => {
        const parsed = hostedRangeDraftRequestSchema.safeParse({ ...rangeRequest, ...change });
        return parsed.success ? spliceHostedRange(rangeTrackSource, parsed.data) : { ok: false as const, code: 'invalid_input' };
    };

    const cases: [string, Record<string, unknown>][] = [
        ['the shared example', {}],
        ['an insertion', { start: 17, end: 17, expected: '', replacement: ' b1' }],
        ['a deletion', { start: 14, end: 17, expected: ' e2', replacement: '' }],
        ['stale expected text', { expected: 'g2' }],
        ['start after end', { start: 17, end: 15, expected: '' }],
        ['a range past the end of the track', { start: 30, end: 40, expected: 'x' }],
        ['a result over 4096 characters', { start: 0, end: 0, expected: '', replacement: '/'.repeat(4096) }],
        ['an offset past 32768', { end: 32_769 }],
        ['a replacement over 4096 characters', { replacement: 'x'.repeat(4097) }],
        ['an unknown track', { trackId: 'guitar' }],
    ];
    for (const [name, change] of cases) {
        const fromLocal = local(change);
        const fromHosted = hosted(change);
        if (fromLocal.ok) {
            assert.ok(fromHosted.ok, `${name}: hosted accepts what local accepts`);
            if (fromHosted.ok) assert.equal(fromHosted.source, fromLocal.project.draft?.source, `${name}: the same spliced track`);
        } else {
            assert.equal(fromHosted.ok, false, `${name}: hosted refuses what local refuses`);
            if (!fromHosted.ok) assert.equal(fromHosted.code, fromLocal.error.code, `${name}: for the same reason`);
        }
    }

    const example = spliceHostedRange(rangeTrackSource, rangeRequest);
    assert.ok(example.ok && example.source === rangeResult, 'the example changes only the last note');
    assert.equal(hostedLaneFromRoute(HOSTED_RANGE_ROUTE), undefined, 'a range draft is a track draft, not a lane');
});

test('drift guard: the IDE clients copy the contract constants exactly and never refuse a valid body', () => {
    // tools/studio-hosted/contract.mjs copies these by hand, because the clients are .mjs with no dependencies.
    const c = clientContract;
    assert.deepEqual([...c.TRACK_IDS], [...STUDIO_TRACKS]);
    assert.deepEqual([...c.LANES], [...HOSTED_LANES]);
    assert.deepEqual({ ...c.LANE_ROUTES }, HOSTED_LANE_ROUTES);
    assert.deepEqual({ ...c.LANE_UNAVAILABLE_CODES }, HOSTED_LANE_UNAVAILABLE_CODES);
    assert.deepEqual({ ...c.LANE_HAS_BASE_REVISION }, HOSTED_LANE_HAS_BASE_REVISION);
    assert.equal(c.MULTI_TRACK_ROUTE, HOSTED_MULTI_TRACK_ROUTE);
    assert.equal(c.MULTI_TRACK_MIN, HOSTED_MULTI_TRACK_MIN);
    assert.equal(c.MULTI_TRACK_MAX, HOSTED_MULTI_TRACK_MAX);
    assert.equal(c.MAX_DIAGNOSTICS, HOSTED_MAX_DIAGNOSTICS);
    assert.equal(c.DIAGNOSTIC_MESSAGE_MAX, HOSTED_DIAGNOSTIC_MESSAGE_MAX);
    assert.deepEqual([...c.DJ_DECKS], [...hostedDjDeckSchema.options]);
    assert.deepEqual([...c.COMMAND_REJECT_REASONS], [...HOSTED_COMMAND_REJECT_REASONS]);
    assert.deepEqual([...c.COMMAND_CANCEL_REASONS], [...HOSTED_COMMAND_CANCEL_REASONS]);
    assert.deepEqual([...c.COMMAND_STATUSES], [...hostedCommandStatusSchemaV12.options]);
    for (const id of ['a', 'ok_id-1', 'a'.repeat(80), 'a'.repeat(81), 'bad id', 'bad/id', '']) {
        assert.equal(c.REQUEST_ID_PATTERN.test(id), hostedRequestIdSchema.safeParse(id).success, `requestId ${JSON.stringify(id)}`);
    }

    // What each client validator answers for a body of a given contract schema. The clients check
    // multi-track batches completely, so those must agree both ways. Lane plans, commands and DJ
    // snapshots are deliberately shallower on the client (the server validates their internals),
    // so there the rule is one-way: a body the contract accepts must never be refused by a client.
    const lanesBySchema = new Map<unknown, typeof HOSTED_LANES[number]>(HOSTED_LANES.map((lane) => [hostedLaneRequestSchemas[lane], lane]));
    const clientAccepts = (schema: unknown, value: unknown): boolean | undefined => {
        if (schema === hostedMultiTrackDraftRequestSchema) return c.validateMultiTrackRequest(value).ok;
        const lane = lanesBySchema.get(schema);
        if (lane) return c.validateLaneRequest(lane, value).ok;
        if (schema === hostedCommandRequestSchemaV12) return c.validateCommand((value as { command?: unknown }).command).ok;
        if (schema === hostedDjSnapshotSchema) return c.isHostedDjSnapshot(value);
        return undefined; // acks, updates and pending items: the clients only read those
    };
    let checked = 0;
    for (const { name, schema, value } of HOSTED_V12_EXAMPLES.valid) {
        const accepted = clientAccepts(schema, value);
        if (accepted === undefined) continue;
        checked++;
        assert.equal(accepted, true, `${name}: the contract accepts it, so a client must too`);
    }
    for (const { name, schema, value } of HOSTED_V12_EXAMPLES.invalid) {
        if (schema !== hostedMultiTrackDraftRequestSchema) continue;
        checked++;
        assert.equal(clientAccepts(schema, value), false, `${name}: the contract refuses it, so the client must too`);
    }
    assert.ok(checked >= 15, `cross-checked ${checked} shared examples`);
});

test('drift guard: the IDE clients check and splice ranges exactly as the contract does', () => {
    const c = clientContract;
    assert.equal(c.RANGE_ROUTE, HOSTED_RANGE_ROUTE);
    assert.equal(c.RANGE_OFFSET_MAX, HOSTED_RANGE_OFFSET_MAX);
    assert.equal(c.RANGE_TEXT_MAX, HOSTED_RANGE_TEXT_MAX);
    assert.equal(c.RANGE_RESULT_MAX, HOSTED_RANGE_RESULT_MAX);

    // The client validates range bodies completely, so it must agree with the schema both ways.
    const rangeExamples = [...HOSTED_V12_EXAMPLES.valid, ...HOSTED_V12_EXAMPLES.invalid].filter(({ schema }) => schema === hostedRangeDraftRequestSchema);
    assert.ok(rangeExamples.length >= 10, `${rangeExamples.length} range examples`);
    for (const { name, value } of rangeExamples) {
        assert.equal(c.validateRangeRequest(value).ok, hostedRangeDraftRequestSchema.safeParse(value).success, `${name}: client and contract agree`);
    }

    const { rangeTrackSource, rangeRequest } = HOSTED_V12_EXAMPLES;
    const ranges: Record<string, unknown>[] = [
        {},
        { start: 17, end: 17, expected: '', replacement: ' b1' },
        { start: 14, end: 17, expected: ' e2', replacement: '' },
        { expected: 'g2' },
        { start: 17, end: 15, expected: '' },
        { start: 30, end: 40, expected: 'x' },
        { start: 0, end: 0, expected: '', replacement: '/'.repeat(4096) },
    ];
    for (const change of ranges) {
        const range = { ...rangeRequest, ...change };
        assert.deepEqual(c.spliceRange(rangeTrackSource, range), spliceHostedRange(rangeTrackSource, range), `splice ${JSON.stringify(change)}`);
    }
});

test('the DJ lane exposes bundled IDs only and accepts the planner output', () => {
    assert.deepEqual([...hostedDjAssetIdSchema.options].sort(), demoTracks.map(({ id }) => id).sort());
    const built = buildStudioDjSetPlan({ version: 1, decks: { A: 'dj-demo-drama', B: 'dj-demo-extended' }, transition: { from: 'B', bars: 16 } });
    assert.ok(built.ok);
    assert.equal(parseHostedLaneRequest('dj', { requestId: 'dj-set-2', plan: built.plan }).ok, true);
    const sameTrackTwice = { requestId: 'dj-set-3', plan: { version: 1, decks: { A: 'dj-demo-drama', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } } };
    assert.equal(parseHostedLaneRequest('dj', sameTrackTwice).ok, false);
});

test('v1 and v1.1 wire bodies stay valid; extensions keep strict objects', () => {
    const snapshot = { revision: project.revision, tracks: project.tracks };
    const v1Sync = { snapshot, ack: { requestId: 'bass-1', status: 'staged' } };
    assert.ok(hostedSyncSchema.safeParse(v1Sync).success && hostedSyncSchemaV12.safeParse(v1Sync).success);
    for (const reason of ['user_action_required', 'late']) {
        const v11 = { snapshot, commandAck: { requestId: 'go-1', status: 'rejected', reason } };
        assert.ok(hostedSyncSchema.safeParse(v11).success && hostedSyncSchemaV12.safeParse(v11).success, reason);
    }
    const update = { snapshot, commandUpdate: { requestId: 'dj-fade-1', status: 'completed' } };
    assert.equal(hostedSyncSchema.safeParse(update).success, false, 'commandUpdate is new in v1.2');
    assert.ok(hostedSyncSchemaV12.safeParse(update).success);
    assert.equal(hostedSyncSchemaV12.safeParse({ ...update, extra: true }).success, false);

    const transport = { requestId: 'go-1', command: { type: 'transport', action: 'start' } };
    assert.ok(hostedCommandRequestSchema.safeParse(transport).success && hostedCommandRequestSchemaV12.safeParse(transport).success);
    assert.equal(hostedCommandRequestSchemaV12.safeParse({ ...transport, extra: 1 }).success, false);
    assert.equal(hostedAckSchemaV12.safeParse({ requestId: 'bass-1', status: 'staged', extra: 1 }).success, false);
    assert.ok(hostedAckSchema.safeParse({ requestId: 'bass-1', status: 'rejected', reason: 'x' }).success);

    for (const status of hostedCommandStatusSchema.options) assert.ok(hostedCommandStatusSchemaV12.options.includes(status), status);
    assert.deepEqual(hostedCommandStatusSchemaV12.options.filter((status) => !hostedCommandStatusSchema.options.includes(status as never)), ['completed', 'cancelled']);
    for (const reason of HOSTED_COMMAND_REJECT_REASONS) {
        assert.ok(hostedCommandAckSchemaV12.safeParse({ requestId: 'c-1', status: 'rejected', reason }).success, reason);
    }
    assert.equal(hostedCommandAckSchemaV12.safeParse({ requestId: 'c-1', status: 'scheduled', reason: 'late' }).success, false);
});

test('only perform_transition waits for a commandUpdate', () => {
    const commands: HostedCommandV12[] = [
        { type: 'transport', action: 'start' },
        { type: 'transport', action: 'stop' },
        { type: 'dj', action: 'play', deck: 'A' },
        { type: 'dj', action: 'stop' },
    ];
    for (const command of commands) assert.equal(expectsCommandUpdate(command), false, JSON.stringify(command));
    assert.equal(expectsCommandUpdate({ type: 'dj', action: 'perform_transition', planRequestId: 'dj-set-1' }), true);
});

test('browser diagnostics are clamped to the wire limits', () => {
    const invalid = validateStrudelDraft('fetch("https://example.invalid")');
    assert.equal(invalid.ok, false);
    if (invalid.ok) return;
    const wire = toHostedDiagnostics(invalid.diagnostics);
    assert.ok(wire.length >= 1);
    assert.ok(hostedAckSchemaV12.safeParse({ requestId: 'bass-3', status: 'rejected', diagnostics: wire }).success);

    const noisy = Array.from({ length: 12 }, (_, index) => ({ line: index - 3, column: Number.NaN, message: `  ${'y'.repeat(300)}` }));
    const clamped = toHostedDiagnostics(noisy);
    assert.equal(clamped.length, 10);
    assert.deepEqual([clamped[0].line, clamped[0].column, clamped[0].message.length], [1, 1, 200]);
    assert.ok(hostedAckSchemaV12.safeParse({ requestId: 'bass-4', status: 'rejected', diagnostics: clamped }).success);
    assert.equal(toHostedDiagnostics([{ line: 2, column: 3, message: '   ' }])[0].message, 'The Strudel draft did not pass validation.');
});
