import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:http';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { createStudioPairingHttpServer } from './src/lib/studio/pairing-http';
import { StudioPairingBroker, StudioPairingError, type PairingScope, type PairingSnapshot } from './src/lib/studio/pairing';
import { approvalIdFor, lineDiff, type EditorCommand, type EditorSnapshot } from './src/lib/studio/editorBridge';
import type { StudioArrangementPlan, StudioArrangementSnapshot } from './src/lib/studio/arrangementPlan';
import { ssnnPresetPlanSchema, ssnnSnapshotSchema } from './src/lib/studio/ssnnPlan';
import { createDefaultSSNNState } from './src/lib/ssnn/engine';
import { voicePresetPlanSchema, voiceSnapshotSchema } from './src/lib/studio/voicePlan';
import { mixerPlanSchema, mixerSnapshotSchema } from './src/lib/studio/mixerPlan';
import { browserSharedSnapshot, browserWireAck, draftDiagnosticAck } from './src/lib/studio/browser-shared-lanes';
import { isHostedBrowserRangeDraft, stageHostedBrowserRangeDraft } from './src/lib/studio/browser-range-draft';
import { HOSTED_RANGE_RESULT_MAX, HOSTED_V12_EXAMPLES, type HostedPendingRangeDraft } from './src/lib/studio/hostedLanes';
import './test_studio_route_pairing_smoke';

const project = createStudioProject({
    drums: 's("bd sd")',
    bass: 'note("e2 e2 e2 e2").s("triangle")',
    melody: 'note("g4").s("sine")',
});
const snapshot = { revision: project.revision, tracks: project.tracks };
const draft = { requestId: 'bass-1', trackId: 'bass', source: 'note("e2 e2 g2 b2").s("triangle")', baseRevision: 0 };
const expectCode = (code: string) => (error: unknown) => error instanceof StudioPairingError && error.code === code;

const arrange: StudioArrangementSnapshot = {
    revision: 3,
    totalBars: 16,
    bpm: 124,
    timeSignature: { beats: 4, noteValue: 4 },
    loop: { startBar: 0, endBar: 8, enabled: false },
    lanes: [{ id: 'main-bass', name: 'Bass', type: 'bass', clips: [{ id: 'opening', name: 'Bass line', startBar: 0, lengthBars: 4, muted: false }] }],
    markers: [{ id: 'intro', name: 'Intro', bar: 0 }],
};
const arrangeSnapshot = { ...snapshot, arrangement: arrange };
const arrangePlan: StudioArrangementPlan = {
    version: 1, baseRevision: arrange.revision, command: { type: 'add_marker', markerId: 'ide-intro', name: 'IDE Intro', bar: 4 },
};
const arrangeDraft = { requestId: 'arrange-1', plan: arrangePlan };
const ssnnFixture = createDefaultSSNNState();
const ssnn = ssnnSnapshotSchema.parse({
    revision: 6, presetId: 1, name: 'SSNN_factory', engines: ssnnFixture.activeEngines, columns: ssnnFixture.columns,
    morph: ssnnFixture.morph, bernoulli: ssnnFixture.bernoulli, decay: ssnnFixture.decay, wetDry: ssnnFixture.wetDry, mgain: ssnnFixture.mgain,
});
const sharedSnapshot = { ...arrangeSnapshot, ssnn };
const ssnnPlan = ssnnPresetPlanSchema.parse({ version: 1, baseRevision: ssnn.revision, presetId: 2, overrides: { morph: 0.3, mgain: 0.7 } });
const ssnnDraft = { requestId: 'ssnn-1', plan: ssnnPlan };
const voice = voiceSnapshotSchema.parse({
    revision: 9, presetId: 'neutral',
    effects: { pitch: 0, speed: 1, lowCut: 60, highCut: 8000, distortion: 0, reverb: 0, delay: 0, gain: 1 },
});
const allLanes = { ...sharedSnapshot, voice };
const voicePlan = voicePresetPlanSchema.parse({ version: 1, baseRevision: voice.revision, presetId: 'deep_cinematic', overrides: { pitch: -4, gain: 1 } });
const voiceDraft = { requestId: 'voice-1', plan: voicePlan };
const mixerStrip = { gain: 0.8, muted: false, solo: false, fx: { lpf: 0.5, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 } };
const mixer = mixerSnapshotSchema.parse({
    revision: 12, bpm: 120, tracks: { drums: mixerStrip, bass: mixerStrip, melody: mixerStrip, voice: mixerStrip, fx: mixerStrip },
});
const allWithMixer = { ...allLanes, mixer };
const mixerPlan = mixerPlanSchema.parse({
    version: 1, baseRevision: mixer.revision, operations: [{ type: 'set_tempo', bpm: 126 }],
});
const mixerDraft = { requestId: 'mixer-1', plan: mixerPlan };

const rangeNow = 1_800_000_000_000;
const rangePending = {
    ...HOSTED_V12_EXAMPLES.rangeRequest, kind: 'range', expiresAt: rangeNow + 1000,
} satisfies HostedPendingRangeDraft;

function receiveRange(initial = project, pending: HostedPendingRangeDraft = rangePending) {
    let current = initial;
    let calls = 0;
    const ack = stageHostedBrowserRangeDraft(initial, pending, input => {
        calls++;
        const reply = dispatchStudioCommand(current, 'code_patch_range', input);
        if (reply.ok) current = reply.project;
        return reply;
    }, rangeNow);
    return { current, ack, calls };
}

test('browser recognizes only a complete, strict hosted range delivery', () => {
    assert.ok(isHostedBrowserRangeDraft(rangePending));
    for (const bad of [null, HOSTED_V12_EXAMPLES.rangeRequest, { ...rangePending, kind: 'multi_track' },
        { ...rangePending, start: -1 }, { ...rangePending, source: HOSTED_V12_EXAMPLES.rangeResult }]) {
        assert.equal(isHostedBrowserRangeDraft(bad), false);
    }
});

test('hosted range stays staged until Apply, changes only the last bass note, and undoes in one operation', () => {
    const initial = createStudioProject({ ...project.tracks, bass: HOSTED_V12_EXAMPLES.rangeTrackSource });
    const { current, ack, calls } = receiveRange(initial);
    assert.deepEqual(ack, { requestId: rangePending.requestId, status: 'staged' });
    assert.equal(calls, 1);
    assert.deepEqual({ ...current, draft: null }, initial, 'staging cannot change tracks, revision or history');
    assert.ok(current.draft);
    assert.equal(current.draft.source, HOSTED_V12_EXAMPLES.rangeResult);
    const { start, end, expected, replacement } = rangePending;
    assert.deepEqual(current.draft.range, { start, end, expected, replacement });
    const applied = dispatchStudioCommand(current, 'code_apply', { draftId: current.draft.id, baseRevision: current.revision });
    assert.ok(applied.ok);
    assert.equal(applied.project.revision, initial.revision + 1);
    assert.equal(applied.project.draft, null);
    assert.equal(applied.project.undo.length, 1);
    assert.deepEqual(applied.project.tracks, { ...initial.tracks, bass: HOSTED_V12_EXAMPLES.rangeResult });
    const undone = dispatchStudioCommand(applied.project, 'code_undo', { baseRevision: applied.project.revision });
    assert.ok(undone.ok);
    assert.equal(undone.project.revision, applied.project.revision + 1);
    assert.equal(undone.project.undo.length, 0);
    assert.deepEqual(undone.project.tracks, initial.tracks);
});

test('range delivery rechecks the live browser text even at the same revision; rejected edits leave no draft', () => {
    const initial = createStudioProject({ ...project.tracks, bass: HOSTED_V12_EXAMPLES.rangeResult });
    const before = structuredClone(initial);
    const rejected = receiveRange(initial);
    assert.equal(rejected.calls, 0, 'a nonmatching range must never reach the staging callback');
    assert.deepEqual(browserWireAck(rejected.ack, true), { requestId: rangePending.requestId, status: 'rejected', reason: 'range_conflict' });
    assert.deepEqual(rejected.current, before);
    for (const pending of [{ ...rangePending, expiresAt: rangeNow }, { ...rangePending, baseRevision: 1 }]) {
        const unavailable = receiveRange(project, pending);
        assert.equal(unavailable.ack.status, 'rejected');
        assert.equal(unavailable.calls, 0);
        assert.equal(unavailable.current, project);
    }
});

test('range rejection preserves an open draft and refuses invalid or oversized spliced tracks', () => {
    const staged = dispatchStudioCommand(project, 'code_patch', { trackId: 'melody', source: 'note("c4")', baseRevision: project.revision });
    assert.ok(staged.ok);
    const occupied = receiveRange(staged.project);
    assert.equal(occupied.ack.status, 'rejected');
    assert.equal(occupied.ack.reason, 'draft_pending');
    assert.equal(occupied.current, staged.project);
    for (const replacement of ['")(', ' '.repeat(HOSTED_RANGE_RESULT_MAX)]) {
        const invalid = receiveRange(project, { ...rangePending, replacement });
        assert.equal(invalid.ack.status, 'rejected');
        assert.equal(invalid.ack.reason, 'invalid_draft');
        assert.equal(invalid.current, project);
        assert.equal(invalid.current.draft, null);
    }
});

test('browser start and sync expose exactly the opted-in lanes on either relay', () => {
    const broker = new StudioPairingBroker();
    for (let mask = 0; mask < 16; mask++) {
        const consent = { shareArrangement: !!(mask & 1), shareSsnn: !!(mask & 2), shareVoice: !!(mask & 4), shareMixer: !!(mask & 8) };
        const projected = browserSharedSnapshot(project, consent, allWithMixer);
        const owner = broker.consent({ scopes: ['read'], snapshot: projected });
        const client = broker.redeem({ code: owner.code });
        broker.sync(owner.sessionId, owner.ownerToken, { snapshot: projected });
        const expected = { ...snapshot, ...(mask & 1 && { arrangement: arrange }), ...(mask & 2 && { ssnn }), ...(mask & 4 && { voice }), ...(mask & 8 && { mixer }) };
        assert.deepEqual(broker.inspect(owner.sessionId, client.token), expected);
        assert.deepEqual(browserSharedSnapshot(project, consent, {}), snapshot);
    }
});

test('hosted rejections include bounded diagnostics; local and staged receipts keep their v1 shape', () => {
    const ack = draftDiagnosticAck('bad-bass', Array.from({ length: 14 }, (_, i) => ({ line: i + 1, column: 3, message: 'x'.repeat(220), privateField: 'never sent' })));
    const hosted = browserWireAck(ack, true);
    assert.ok('diagnostics' in hosted);
    assert.equal(hosted.diagnostics.length, 10);
    assert.deepEqual(hosted.diagnostics[9], { line: 10, column: 3, message: 'x'.repeat(200) });
    assert.equal('diagnostics' in browserWireAck(ack, false), false);
    assert.equal('diagnostics' in browserWireAck({ ...ack, status: 'staged' }, true), false);

    const multiAck = draftDiagnosticAck('bad-multi', [
        { trackId: 'bass', diagnostics: [{ line: 2, column: 4, message: 'Bad bass syntax.' }] },
        { trackId: 'drums', diagnostics: [{ line: 1, column: 1, message: 'Bad drums syntax.' }] },
    ]);
    const hostedMulti = browserWireAck(multiAck, true);
    assert.ok('diagnostics' in hostedMulti);
    assert.deepEqual(hostedMulti.diagnostics, [
        { line: 2, column: 4, message: 'Bad bass syntax.', trackId: 'bass' },
        { line: 1, column: 1, message: 'Bad drums syntax.', trackId: 'drums' },
    ]);
    assert.equal('diagnostics' in browserWireAck(multiAck, false), false);
});

test('consent, redemption, read scope, isolation and revocation', () => {
    const broker = new StudioPairingBroker();
    const first = broker.consent({ scopes: ['read'], snapshot });
    const second = broker.consent({ scopes: ['draft'], snapshot });
    const reader = broker.redeem({ code: first.code });
    const editor = broker.redeem({ code: second.code });
    assert.deepEqual(reader.scopes, ['read']);
    assert.deepEqual(broker.inspect(first.sessionId, reader.token), snapshot);
    assert.throws(() => broker.inspect(first.sessionId, editor.token), expectCode('unauthorized'));
    assert.throws(() => broker.inspect(second.sessionId, editor.token), expectCode('insufficient_scope'));
    assert.throws(() => broker.submitDraft(first.sessionId, reader.token, draft), expectCode('insufficient_scope'));
    assert.throws(() => broker.sync(first.sessionId, reader.token, { snapshot }), expectCode('unauthorized'));
    assert.throws(() => broker.inspect(first.sessionId, first.ownerToken), expectCode('unauthorized'));
    assert.throws(() => broker.redeem({ code: first.code }), expectCode('invalid_pair_code'));
    assert.deepEqual(broker.revoke(first.sessionId, first.ownerToken), { revoked: true });
    assert.throws(() => broker.inspect(first.sessionId, reader.token), expectCode('pairing_revoked'));
    assert.deepEqual(broker.sync(second.sessionId, second.ownerToken, { snapshot }), { paired: true, pending: null });
});

test('a paired request is idempotent, validated and staged only after browser acknowledgement', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitDraft(owner.sessionId, client.token, body);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    const ack = { requestId: draft.requestId, status: 'staged' };
    assert.throws(() => send({ ...draft, source: 'fetch("https://example.invalid")' }), expectCode('invalid_draft'));
    assert.throws(() => send({ ...draft, baseRevision: 1 }), expectCode('revision_conflict'));
    assert.throws(() => send({ ...draft, isPlaying: true }), expectCode('invalid_input'));
    const accepted = send(draft);
    assert.equal(accepted.status, 'pending');
    assert.deepEqual(send(draft), accepted);
    assert.throws(() => send({ ...draft, trackId: 'fx' }), expectCode('request_conflict'));
    assert.throws(() => send({ ...draft, requestId: 'second' }), expectCode('draft_pending'));
    assert.throws(() => sync({ snapshot, ack }), expectCode('invalid_ack'));
    const delivery = sync({ snapshot });
    assert.deepEqual(delivery.pending, { ...draft, expiresAt: accepted.expiresAt });
    if (!delivery.pending) throw new Error('Draft was not delivered.');
    const { expiresAt, ...argumentsForStudio } = delivery.pending;
    assert.ok(expiresAt > Date.now());
    const browserReply = dispatchStudioCommand(project, 'code_patch', argumentsForStudio);
    assert.equal(browserReply.ok, true);
    assert.deepEqual(browserReply.project.tracks, project.tracks, 'Delivery must not apply the draft.');
    assert.equal(browserReply.project.draft?.source, draft.source);
    assert.deepEqual(sync({ snapshot, ack }), { paired: true, pending: null });
    assert.deepEqual(sync({ snapshot, ack }), { paired: true, pending: null }, 'Browser may retry a lost ack.');
    assert.equal(broker.status(owner.sessionId, client.token, draft.requestId).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), snapshot);
});

test('expired and stale commands cannot be delivered or revived', () => {
    let time = 1_000;
    const broker = new StudioPairingBroker({ now: () => time, sessionTtlMs: 500, pairTtlMs: 100, commandTtlMs: 40 });
    const stalePair = broker.consent({ scopes: ['read', 'draft'], snapshot });
    time += 100;
    assert.throws(() => broker.redeem({ code: stalePair.code }), expectCode('invalid_pair_code'));
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitDraft(owner.sessionId, client.token, body);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    send(draft);
    assert.equal(sync({ snapshot }).pending?.requestId, draft.requestId);
    time += 41;
    assert.equal(sync({ snapshot, ack: { requestId: draft.requestId, status: 'staged' } }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, draft.requestId).status, 'expired');
    assert.equal(send(draft).status, 'expired', 'Retry must not extend or replace the same command.');
    send({ ...draft, requestId: 'stale' });
    assert.equal(sync({ snapshot: { ...snapshot, revision: 1 } }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, 'stale').status, 'rejected');
    assert.throws(() => sync({ snapshot }), expectCode('revision_conflict'));
    time = owner.expiresAt;
    assert.throws(() => broker.inspect(owner.sessionId, client.token), expectCode('pairing_expired'));
});

test('an IDE cannot keep the pairing alive after the browser disappears', () => {
    let time = 1_000;
    const broker = new StudioPairingBroker({ now: () => time, browserLeaseMs: 100, pairTtlMs: 500 });
    const owner = broker.consent({ scopes: ['read'], snapshot });
    const client = broker.redeem({ code: owner.code });
    time += 90;
    broker.sync(owner.sessionId, owner.ownerToken, { snapshot });
    time += 90;
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), snapshot);
    time += 11;
    assert.throws(() => broker.inspect(owner.sessionId, client.token), expectCode('tab_unreachable'));
});

test('a delivered draft can be acknowledged after a local apply advances the revision', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot });
    const client = broker.redeem({ code: owner.code });
    broker.submitDraft(owner.sessionId, client.token, draft);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    assert.equal(sync({ snapshot }).pending?.requestId, draft.requestId);
    const staged = dispatchStudioCommand(project, 'code_patch', draft);
    assert.ok(staged.ok && staged.project.draft);
    const applied = dispatchStudioCommand(staged.project, 'code_apply', {
        draftId: staged.project.draft.id, baseRevision: staged.project.revision,
    });
    assert.ok(applied.ok);
    assert.equal(applied.project.revision, 1);
    const latest = { revision: applied.project.revision, tracks: applied.project.tracks };
    const ack = { requestId: draft.requestId, status: 'staged' };
    assert.deepEqual(sync({ snapshot: latest, ack }), { paired: true, pending: null });
    assert.deepEqual(sync({ snapshot: latest, ack }), { paired: true, pending: null });
    assert.equal(broker.status(owner.sessionId, client.token, draft.requestId).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), latest);
});

test('arrangement inspection is scoped, curated, deeply copied and unavailable if not shared', () => {
    const broker = new StudioPairingBroker();
    assert.throws(() => broker.consent({
        scopes: ['read'],
        snapshot: {
            ...arrangeSnapshot,
            arrangement: {
                ...arrange,
                lanes: [{ ...arrange.lanes[0], clips: [{ ...arrange.lanes[0].clips[0], pattern: 'hidden-source', sourcePath: '/private/song' }] }],
            },
        },
    }), expectCode('invalid_input'));
    const owner = broker.consent({ scopes: ['read'], snapshot: arrangeSnapshot });
    const reader = broker.redeem({ code: owner.code });
    const other = broker.consent({ scopes: ['read', 'draft'], snapshot });
    const editor = broker.redeem({ code: other.code });
    const read = broker.inspect(owner.sessionId, reader.token);
    assert.deepEqual(read.arrangement, arrange);
    assert.ok(read.arrangement);
    read.arrangement.lanes[0].clips[0].name = 'modified response';
    assert.deepEqual(broker.inspect(owner.sessionId, reader.token), arrangeSnapshot);
    assert.throws(() => broker.inspect(owner.sessionId, editor.token), expectCode('unauthorized'));
    assert.throws(() => broker.submitArrangementDraft(owner.sessionId, editor.token, arrangeDraft), expectCode('unauthorized'));
    assert.throws(() => broker.submitArrangementDraft(owner.sessionId, reader.token, arrangeDraft), expectCode('insufficient_scope'));
    assert.throws(() => broker.submitArrangementDraft(other.sessionId, editor.token, arrangeDraft), expectCode('arrangement_unavailable'));
    broker.revoke(owner.sessionId, owner.ownerToken);
    assert.throws(() => broker.inspect(owner.sessionId, reader.token), expectCode('pairing_revoked'));
});

test('arrangement staging is revision-checked, source-free and never applies a plan', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: arrangeSnapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitArrangementDraft(owner.sessionId, client.token, body);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    const ack = { requestId: arrangeDraft.requestId, status: 'staged' };
    assert.throws(() => send({ ...arrangeDraft, plan: { ...arrangePlan, baseRevision: snapshot.revision } }), expectCode('revision_conflict'));
    assert.throws(() => send({
        ...arrangeDraft,
        plan: { ...arrangePlan, command: { type: 'add_clip', laneId: 'main-bass', clipId: 'loaded', source: 's("bd")', name: 'New part', startBar: 4, lengthBars: 4 } },
    }), expectCode('invalid_input'));
    assert.throws(() => send({ ...arrangeDraft, plan: { ...arrangePlan, command: { ...arrangePlan.command, path: '/private/music.mp3' } } }), expectCode('invalid_input'));
    const accepted = send(arrangeDraft);
    assert.equal(accepted.status, 'pending');
    assert.deepEqual(send(arrangeDraft), accepted);
    assert.throws(() => broker.submitDraft(owner.sessionId, client.token, { ...draft, requestId: arrangeDraft.requestId }), expectCode('request_conflict'));
    assert.throws(() => send({ ...arrangeDraft, plan: { ...arrangePlan, baseRevision: arrange.revision + 1 } }), expectCode('request_conflict'));
    assert.throws(() => broker.submitDraft(owner.sessionId, client.token, draft), expectCode('draft_pending'));
    assert.throws(() => sync({ snapshot: arrangeSnapshot, ack }), expectCode('invalid_ack'));
    const delivery = sync({ snapshot: arrangeSnapshot });
    assert.deepEqual(delivery.pending, { kind: 'arrangement', ...arrangeDraft, expiresAt: accepted.expiresAt });
    assert.ok(delivery.pending && 'kind' in delivery.pending);
    delivery.pending.plan.baseRevision = 8;
    assert.deepEqual(sync({ snapshot: arrangeSnapshot }).pending, { kind: 'arrangement', ...arrangeDraft, expiresAt: accepted.expiresAt });
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), arrangeSnapshot);
    assert.deepEqual(sync({ snapshot: arrangeSnapshot, ack }), { paired: true, pending: null });
    assert.deepEqual(sync({ snapshot: arrangeSnapshot, ack }), { paired: true, pending: null });
    assert.equal(send(arrangeDraft).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), arrangeSnapshot, 'Acknowledging staging is not permission to apply');
    assert.equal(broker.submitDraft(owner.sessionId, client.token, draft).status, 'pending');
    assert.throws(() => send({ ...arrangeDraft, requestId: draft.requestId }), expectCode('request_conflict'));
});

test('stale, omitted or expired arrangement snapshots cannot replay a pending edit', () => {
    let now = 1_000;
    const broker = new StudioPairingBroker({ now: () => now, commandTtlMs: 15 });
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: arrangeSnapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitArrangementDraft(owner.sessionId, client.token, body);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    send(arrangeDraft);
    assert.equal(sync({ snapshot: { ...arrangeSnapshot, revision: snapshot.revision + 1 } }).pending?.requestId, arrangeDraft.requestId,
        'Track and arrangement revision lanes are independent');
    now += 16;
    const updatedTracks = { ...snapshot, revision: snapshot.revision + 1 };
    assert.equal(sync({ snapshot: { ...updatedTracks, arrangement: arrange }, ack: { requestId: arrangeDraft.requestId, status: 'staged' } }).pending, null);
    assert.equal(send(arrangeDraft).status, 'expired');
    const updated = { ...arrange, revision: arrange.revision + 1 };
    send({ ...arrangeDraft, requestId: 'arrange-stale' });
    assert.equal(sync({ snapshot: { ...updatedTracks, arrangement: updated } }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, 'arrange-stale').status, 'rejected');
    assert.throws(() => sync({ snapshot: { ...updatedTracks, arrangement: { ...updated, bpm: updated.bpm + 1 } } }), expectCode('revision_conflict'));
    assert.deepEqual(sync({ snapshot: updatedTracks }), { paired: true, pending: null });
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), updatedTracks);
    assert.throws(() => send({ ...arrangeDraft, requestId: 'arrange-unavailable' }), expectCode('arrangement_unavailable'));
    assert.throws(() => sync({ snapshot: { ...updatedTracks, arrangement: arrange } }), expectCode('revision_conflict'));
    assert.deepEqual(sync({ snapshot: { ...updatedTracks, arrangement: updated } }), { paired: true, pending: null });
});

test('SSNN pairing exposes only shared settings and rejects transport/device fields', () => {
    const broker = new StudioPairingBroker();
    const reader = broker.consent({ scopes: ['read'], snapshot: sharedSnapshot });
    const readerClient = broker.redeem({ code: reader.code });
    const hidden = broker.consent({ scopes: ['read', 'draft'], snapshot: arrangeSnapshot });
    const hiddenClient = broker.redeem({ code: hidden.code });
    assert.equal(broker.inspect(hidden.sessionId, hiddenClient.token).ssnn, undefined);
    assert.throws(() => broker.submitSsnnDraft(hidden.sessionId, hiddenClient.token, ssnnDraft), expectCode('ssnn_unavailable'));
    assert.throws(() => broker.submitSsnnDraft(reader.sessionId, hiddenClient.token, ssnnDraft), expectCode('unauthorized'));
    assert.throws(() => broker.submitSsnnDraft(reader.sessionId, readerClient.token, ssnnDraft), expectCode('insufficient_scope'));

    const allowed = broker.inspect(reader.sessionId, readerClient.token);
    assert.deepEqual(Object.keys(allowed.ssnn ?? {}).sort(), ['bernoulli', 'columns', 'decay', 'engines', 'mgain', 'morph', 'name', 'presetId', 'revision', 'wetDry']);
    assert.ok(allowed.ssnn);
    allowed.ssnn.columns[0].gain = 0.125;
    assert.deepEqual(broker.inspect(reader.sessionId, readerClient.token).ssnn, ssnn);
    for (const patch of [{ isEnabled: true }, { specListen: true }, { path: 'private.wav' }, { isPlaying: true }]) {
        assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: { ...sharedSnapshot, ssnn: { ...ssnn, ...patch } } }), expectCode('invalid_input'));
    }
    assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: {
        ...sharedSnapshot, ssnn: { ...ssnn, columns: [{ ...ssnn.columns[0], mic: true }, ...ssnn.columns.slice(1)] },
    } }), expectCode('invalid_input'));
});

test('SSNN preset proposals acknowledge staging without applying and share request IDs across lanes', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: sharedSnapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitSsnnDraft(owner.sessionId, client.token, body);
    const sync = (body: unknown) => broker.sync(owner.sessionId, owner.ownerToken, body);
    const ack = { requestId: ssnnDraft.requestId, status: 'staged' };
    assert.throws(() => send({ ...ssnnDraft, plan: { ...ssnnPlan, baseRevision: arrange.revision } }), expectCode('revision_conflict'));
    for (const patch of [{ specListen: true }, { isEnabled: true }, { isPlaying: true }, { source: 'local file' }, { mgain: 10 }]) {
        assert.throws(() => send({ ...ssnnDraft, plan: { ...ssnnPlan, overrides: patch } }), expectCode('invalid_input'));
    }
    const accepted = send(ssnnDraft);
    assert.equal(accepted.status, 'pending');
    assert.deepEqual(send(ssnnDraft), accepted);
    assert.throws(() => broker.submitArrangementDraft(owner.sessionId, client.token, { ...arrangeDraft, requestId: ssnnDraft.requestId }), expectCode('request_conflict'));
    assert.throws(() => broker.submitDraft(owner.sessionId, client.token, { ...draft, requestId: ssnnDraft.requestId }), expectCode('request_conflict'));
    assert.throws(() => broker.submitDraft(owner.sessionId, client.token, draft), expectCode('draft_pending'));
    assert.throws(() => send({ ...ssnnDraft, plan: { ...ssnnPlan, presetId: 3 } }), expectCode('request_conflict'));
    assert.throws(() => sync({ snapshot: sharedSnapshot, ack }), expectCode('invalid_ack'));
    const otherLanesChanged = { ...sharedSnapshot, revision: snapshot.revision + 1, arrangement: { ...arrange, revision: arrange.revision + 1 } };
    const delivery = sync({ snapshot: otherLanesChanged });
    assert.deepEqual(delivery.pending, { kind: 'ssnn', ...ssnnDraft, expiresAt: accepted.expiresAt });
    assert.ok(delivery.pending && 'kind' in delivery.pending && delivery.pending.kind === 'ssnn');
    assert.equal(delivery.pending.plan.version, 1);
    delivery.pending.plan.presetId = 3;
    assert.deepEqual(sync({ snapshot: otherLanesChanged }).pending, { kind: 'ssnn', ...ssnnDraft, expiresAt: accepted.expiresAt });
    assert.deepEqual(sync({ snapshot: otherLanesChanged, ack }), { paired: true, pending: null });
    assert.deepEqual(sync({ snapshot: otherLanesChanged, ack }), { paired: true, pending: null });
    assert.equal(send(ssnnDraft).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token).ssnn, ssnn, 'Staging cannot change the browser preset.');
});

test('SSNN lane rejects stale drafts and cannot restore an older snapshot after omission', () => {
    let time = 1_000;
    const broker = new StudioPairingBroker({ now: () => time, commandTtlMs: 15 });
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: sharedSnapshot });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitSsnnDraft(owner.sessionId, client.token, body);
    const sync = (snapshot: object, ack?: object) => broker.sync(owner.sessionId, owner.ownerToken, { snapshot, ...(ack && { ack }) });
    const request = send(ssnnDraft);
    assert.equal(sync(sharedSnapshot).pending?.requestId, ssnnDraft.requestId);
    time = request.expiresAt;
    assert.equal(sync(sharedSnapshot, { requestId: ssnnDraft.requestId, status: 'staged' }).pending, null);
    assert.equal(send(ssnnDraft).status, 'expired');
    send({ ...ssnnDraft, requestId: 'stale-ssnn' });
    const next = { ...ssnn, revision: ssnn.revision + 1, morph: 0.6 };
    assert.equal(sync({ ...sharedSnapshot, ssnn: next }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, 'stale-ssnn').status, 'rejected');
    assert.throws(() => sync({ ...sharedSnapshot, ssnn: { ...next, morph: 0.7 } }), expectCode('revision_conflict'));
    assert.equal(sync(arrangeSnapshot).pending, null);
    assert.equal(broker.inspect(owner.sessionId, client.token).ssnn, undefined);
    assert.throws(() => sync(sharedSnapshot), expectCode('revision_conflict'));
    assert.equal(sync({ ...sharedSnapshot, ssnn: next }).pending, null);
    broker.revoke(owner.sessionId, owner.ownerToken);
    assert.throws(() => send(ssnnDraft), expectCode('pairing_revoked'));
});

test('Voice consent shares only effects and does not expose text, files, or runtime permissions', () => {
    const broker = new StudioPairingBroker();
    const reader = broker.consent({ scopes: ['read'], snapshot: allLanes });
    const readerClient = broker.redeem({ code: reader.code });
    const hidden = broker.consent({ scopes: ['read', 'draft'], snapshot: sharedSnapshot });
    const hiddenClient = broker.redeem({ code: hidden.code });
    assert.equal(broker.inspect(hidden.sessionId, hiddenClient.token).voice, undefined);
    assert.throws(() => broker.submitVoiceDraft(hidden.sessionId, hiddenClient.token, voiceDraft), expectCode('voice_unavailable'));
    assert.throws(() => broker.submitVoiceDraft(reader.sessionId, hiddenClient.token, voiceDraft), expectCode('unauthorized'));
    assert.throws(() => broker.submitVoiceDraft(reader.sessionId, readerClient.token, voiceDraft), expectCode('insufficient_scope'));
    const projection = broker.inspect(reader.sessionId, readerClient.token);
    assert.deepEqual(projection.voice, voice);
    assert.ok(projection.voice);
    projection.voice.effects.pitch = 9;
    assert.deepEqual(broker.inspect(reader.sessionId, readerClient.token).voice, voice);
    for (const privateData of [{ text: 'private script' }, { path: '/private/voice.wav' }, { provider: 'tts' }, { mic: true }, { ambience: 'cave' }]) {
        assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: {
            ...allLanes, voice: { ...voice, ...privateData },
        } }), expectCode('invalid_input'));
    }
    assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: {
        ...allLanes, voice: { ...voice, effects: { ...voice.effects, rawAudio: [1, 0, 1] } },
    } }), expectCode('invalid_input'));
});

test('Voice effect proposals respect independent revisions and acknowledgements are staging only', () => {
    const broker = new StudioPairingBroker();
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: allLanes });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitVoiceDraft(owner.sessionId, client.token, body);
    const sync = (snapshot: object, ack?: object) => broker.sync(owner.sessionId, owner.ownerToken, { snapshot, ...(ack && { ack }) });
    const ack = { requestId: voiceDraft.requestId, status: 'staged' };
    assert.throws(() => send({ ...voiceDraft, plan: { ...voicePlan, baseRevision: ssnn.revision } }), expectCode('revision_conflict'));
    for (const unsafe of [{ text: 'private string' }, { mic: true }, { recording: true }, { ambience: 'cave' }, { export: true }, { gain: 100 }]) {
        assert.throws(() => send({ ...voiceDraft, plan: { ...voicePlan, overrides: unsafe } }), expectCode('invalid_input'));
    }
    const accepted = send(voiceDraft);
    assert.equal(accepted.status, 'pending');
    assert.deepEqual(send(voiceDraft), accepted);
    assert.throws(() => broker.submitSsnnDraft(owner.sessionId, client.token, { ...ssnnDraft, requestId: voiceDraft.requestId }), expectCode('request_conflict'));
    assert.throws(() => broker.submitArrangementDraft(owner.sessionId, client.token, arrangeDraft), expectCode('draft_pending'));
    assert.throws(() => send({ ...voiceDraft, plan: { ...voicePlan, overrides: { pitch: 3 } } }), expectCode('request_conflict'));
    assert.throws(() => sync(allLanes, ack), expectCode('invalid_ack'));
    const otherLanesChanged = { ...allLanes, revision: 1, ssnn: { ...ssnn, revision: ssnn.revision + 1 } };
    const delivered = sync(otherLanesChanged).pending;
    assert.deepEqual(delivered, { kind: 'voice', ...voiceDraft, expiresAt: accepted.expiresAt });
    assert.deepEqual(sync(otherLanesChanged, ack), { paired: true, pending: null });
    assert.deepEqual(sync(otherLanesChanged, ack), { paired: true, pending: null });
    assert.equal(send(voiceDraft).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token).voice, voice);
});

test('Voice draft expiry and omission cannot revive an older effect revision', () => {
    let now = 1_000;
    const broker = new StudioPairingBroker({ now: () => now, commandTtlMs: 15 });
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: allLanes });
    const client = broker.redeem({ code: owner.code });
    const send = (body: unknown) => broker.submitVoiceDraft(owner.sessionId, client.token, body);
    const sync = (snapshot: object) => broker.sync(owner.sessionId, owner.ownerToken, { snapshot });
    const first = send(voiceDraft);
    assert.equal(sync(allLanes).pending?.requestId, voiceDraft.requestId);
    now = first.expiresAt;
    assert.equal(sync(allLanes).pending, null);
    assert.equal(send(voiceDraft).status, 'expired');
    const updatedVoice = { ...voice, revision: voice.revision + 1, effects: { ...voice.effects, pitch: -2 } };
    send({ ...voiceDraft, requestId: 'stale-voice' });
    assert.equal(sync({ ...allLanes, voice: updatedVoice }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, 'stale-voice').status, 'rejected');
    assert.equal(sync(sharedSnapshot).pending, null);
    assert.throws(() => sync(allLanes), expectCode('revision_conflict'));
    assert.throws(() => sync({ ...allLanes, voice: { ...updatedVoice, effects: { ...updatedVoice.effects, speed: 0.7 } } }), expectCode('revision_conflict'));
    assert.equal(sync({ ...allLanes, voice: updatedVoice }).pending, null);
});

test('Mixer snapshots require browser sharing and exclude Strudel source and transport', () => {
    const broker = new StudioPairingBroker();
    const reader = broker.consent({ scopes: ['read'], snapshot: allWithMixer });
    const readerClient = broker.redeem({ code: reader.code });
    const hidden = broker.consent({ scopes: ['read', 'draft'], snapshot: allLanes });
    const hiddenClient = broker.redeem({ code: hidden.code });
    assert.equal(broker.inspect(hidden.sessionId, hiddenClient.token).mixer, undefined);
    assert.throws(() => broker.submitMixerDraft(hidden.sessionId, hiddenClient.token, mixerDraft), expectCode('mixer_unavailable'));
    assert.throws(() => broker.submitMixerDraft(reader.sessionId, readerClient.token, {}), expectCode('insufficient_scope'));
    assert.throws(() => broker.submitMixerDraft(reader.sessionId, hiddenClient.token, {}), expectCode('unauthorized'));
    const projection = broker.inspect(reader.sessionId, readerClient.token);
    assert.deepEqual(projection.mixer, mixer);
    assert.ok(projection.mixer);
    projection.mixer.tracks.bass.fx.reverb = 0.8;
    assert.deepEqual(broker.inspect(reader.sessionId, readerClient.token).mixer, mixer);
    for (const privateData of [{ isPlaying: true }, { transport: 'play' }, { currentCode: 'private' }]) {
        assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: {
            ...allWithMixer, mixer: { ...mixer, ...privateData },
        } }), expectCode('invalid_input'));
    }
    for (const added of [{ source: 's("bd")' }, { path: '/audio/bass.wav' }]) {
        assert.throws(() => broker.sync(reader.sessionId, reader.ownerToken, { snapshot: {
            ...allWithMixer, mixer: { ...mixer, tracks: { ...mixer.tracks, bass: { ...mixer.tracks.bass, ...added } } },
        } }), expectCode('invalid_input'));
    }
});

test('Mixer drafts stage settings for local review without applying or changing other lanes', () => {
    let now = 1_000;
    const broker = new StudioPairingBroker({ now: () => now, commandTtlMs: 15 });
    const owner = broker.consent({ scopes: ['read', 'draft'], snapshot: allWithMixer });
    const client = broker.redeem({ code: owner.code });
    const submit = (body: unknown) => broker.submitMixerDraft(owner.sessionId, client.token, body);
    const poll = (snapshot: object, ack?: object) => broker.sync(owner.sessionId, owner.ownerToken, { snapshot, ...(ack && { ack }) });
    const ack = { requestId: mixerDraft.requestId, status: 'staged' };
    assert.throws(() => submit({ ...mixerDraft, plan: { ...mixerPlan, baseRevision: voice.revision } }), expectCode('revision_conflict'));
    for (const operation of [{ type: 'play' }, { type: 'set_code', source: 'note("e2")' }, { ...mixerPlan.operations[0], source: 's("bd")' }]) {
        assert.throws(() => submit({ ...mixerDraft, plan: { ...mixerPlan, operations: [operation] } }), expectCode('invalid_input'));
    }
    const receipt = submit(mixerDraft);
    assert.equal(receipt.status, 'pending');
    assert.deepEqual(submit(mixerDraft), receipt);
    assert.throws(() => broker.submitVoiceDraft(owner.sessionId, client.token, { ...voiceDraft, requestId: mixerDraft.requestId }), expectCode('request_conflict'));
    assert.throws(() => broker.submitArrangementDraft(owner.sessionId, client.token, arrangeDraft), expectCode('draft_pending'));
    assert.throws(() => submit({ ...mixerDraft, plan: { ...mixerPlan, baseRevision: mixer.revision + 1 } }), expectCode('request_conflict'));
    assert.throws(() => poll(allWithMixer, ack), expectCode('invalid_ack'));

    const lanesAdvanced = { ...allWithMixer, revision: 1, voice: { ...voice, revision: voice.revision + 1 }, arrangement: { ...arrange, revision: arrange.revision + 1 } };
    assert.deepEqual(poll(lanesAdvanced).pending, { kind: 'mixer', ...mixerDraft, expiresAt: receipt.expiresAt });
    assert.deepEqual(poll(lanesAdvanced, ack), { paired: true, pending: null });
    assert.deepEqual(poll(lanesAdvanced, ack), { paired: true, pending: null }, 'The same browser acknowledgement can retry.');
    assert.equal(submit(mixerDraft).status, 'staged');
    assert.deepEqual(broker.inspect(owner.sessionId, client.token), lanesAdvanced);

    const second = submit({ ...mixerDraft, requestId: 'mixer-expire' });
    now = second.expiresAt;
    assert.equal(poll(lanesAdvanced).pending, null);
    assert.equal(submit({ ...mixerDraft, requestId: 'mixer-expire' }).status, 'expired');
    const next = { ...mixer, revision: mixer.revision + 1, bpm: 125 };
    submit({ ...mixerDraft, requestId: 'mixer-conflict' });
    assert.equal(poll({ ...lanesAdvanced, mixer: next }).pending, null);
    assert.equal(broker.status(owner.sessionId, client.token, 'mixer-conflict').status, 'rejected');
    const withoutMixer = { ...allLanes, revision: lanesAdvanced.revision, voice: lanesAdvanced.voice, arrangement: lanesAdvanced.arrangement };
    assert.equal(poll(withoutMixer).pending, null);
    assert.equal(broker.inspect(owner.sessionId, client.token).mixer, undefined);
    assert.throws(() => poll(lanesAdvanced), expectCode('revision_conflict'));
    assert.throws(() => poll({ ...lanesAdvanced, mixer: { ...next, bpm: 130 } }), expectCode('revision_conflict'));
    assert.deepEqual(poll({ ...lanesAdvanced, mixer: next }), { paired: true, pending: null });
});

test('loopback HTTP consent and external client lanes reject cross-origin and wrong-host traffic', { timeout: 15_000 }, async () => {
    const origin = 'http://localhost:3000';
    assert.throws(() => createStudioPairingHttpServer('https://strudelai.netlify.app'), /loopback/);
    const server = createStudioPairingHttpServer(origin);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}`;
    const post = (url: string, body: object, headers: Record<string, string> = {}) => fetch(base + url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    try {
        const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
            get(base + '/v1/pair/redeem', { headers: { Host: `fake.example:${address.port}` } }, (res) => {
                res.resume();
                resolve(res.statusCode);
            }).on('error', reject);
        });
        assert.equal(wrongHost, 403);
        for (const headers of [
            { Origin: 'https://example.invalid' }, { Origin: 'http://localhost:3001' }, {},
            { Origin: origin, 'X-Forwarded-Host': 'example.invalid' },
        ]) {
            const forbidden = await post('/v1/pair/start', { scopes: ['read'], snapshot }, headers as Record<string, string>);
            assert.equal(forbidden.status, 403);
            assert.equal(forbidden.headers.get('access-control-allow-origin'), null);
        }
        const preflightAt = (path: string, requestOrigin: string, method = 'POST') => fetch(base + path, {
            method: 'OPTIONS', headers: {
                Origin: requestOrigin, 'Access-Control-Request-Method': method,
                'Access-Control-Request-Headers': 'authorization, content-type',
            },
        });
        const preflight = await preflightAt('/v1/pair/start', origin);
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
        assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST');
        assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
        assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
        for (const [path, requestOrigin] of [
            ['/v1/pair/start', 'https://another-site.example'],
            ['/v1/pair/redeem', origin],
        ]) {
            const denied = await preflightAt(path, requestOrigin);
            assert.equal(denied.status, 403);
            assert.equal(denied.headers.get('access-control-allow-origin'), null);
        }
        assert.equal((await preflightAt('/v1/pair/start', origin, 'GET')).status, 405);
        const consent = await post('/v1/pair/start', { scopes: ['read', 'draft'], snapshot: sharedSnapshot }, { Origin: origin });
        assert.equal(consent.status, 200);
        assert.equal(consent.headers.get('cache-control'), 'no-store');
        const { result: owner } = await consent.json();
        assert.equal((await post('/v1/pair/redeem', { code: owner.code }, { Origin: origin })).status, 403);
        const redeem = await post('/v1/pair/redeem', { code: owner.code });
        assert.equal(redeem.status, 200);
        const { result: client } = await redeem.json();
        const agentHeaders = { Authorization: `Bearer ${client.token}` };
        const ownerHeaders = { Origin: origin, Authorization: `Bearer ${owner.ownerToken}` };
        const projectUrl = `/v1/sessions/${client.sessionId}/project`;
        const draftUrl = `/v1/sessions/${client.sessionId}/drafts`;
        const arrangeUrl = `/v1/sessions/${client.sessionId}/arrange-drafts`;
        const ssnnUrl = `/v1/sessions/${client.sessionId}/ssnn-drafts`;
        const ownerUrl = `/v1/owner/${owner.sessionId}`;
        assert.equal((await preflightAt(ownerUrl + '/sync', origin)).status, 204);
        assert.equal((await preflightAt(draftUrl, origin)).status, 403);
        assert.equal((await preflightAt(arrangeUrl, origin)).status, 403);
        assert.equal((await preflightAt(ssnnUrl, origin)).status, 403);
        assert.deepEqual((await (await fetch(base + projectUrl, { headers: agentHeaders })).json()).result, sharedSnapshot);
        assert.equal((await post(draftUrl, draft, agentHeaders)).status, 200);
        const poll = await post(ownerUrl + '/sync', { snapshot: sharedSnapshot }, ownerHeaders);
        assert.equal((await poll.json()).result.pending.requestId, draft.requestId);
        const ack = { requestId: draft.requestId, status: 'staged' };
        assert.equal((await post(ownerUrl + '/sync', { snapshot: sharedSnapshot, ack }, ownerHeaders)).status, 200);
        const status = await fetch(base + `/v1/sessions/${client.sessionId}/requests/${draft.requestId}`, { headers: agentHeaders });
        assert.equal((await status.json()).result.status, 'staged');
        assert.equal((await post(arrangeUrl, arrangeDraft, { ...agentHeaders, Origin: origin })).status, 403);
        assert.equal((await post(arrangeUrl, arrangeDraft)).status, 401);
        assert.equal((await post(arrangeUrl, arrangeDraft, agentHeaders)).status, 200);
        const arrangementPoll = await post(ownerUrl + '/sync', { snapshot: sharedSnapshot }, ownerHeaders);
        const delivered = (await arrangementPoll.json()).result.pending;
        assert.equal(delivered.kind, 'arrangement');
        assert.equal(delivered.requestId, arrangeDraft.requestId);
        assert.deepEqual(delivered.plan, arrangePlan);
        assert.equal((await post(ownerUrl + '/sync', {
            snapshot: sharedSnapshot, ack: { requestId: arrangeDraft.requestId, status: 'staged' },
        }, ownerHeaders)).status, 200);
        assert.equal((await post(ssnnUrl, ssnnDraft, { ...agentHeaders, Origin: origin })).status, 403);
        assert.equal((await post(ssnnUrl, ssnnDraft)).status, 401);
        const submittedSsnn = await post(ssnnUrl, ssnnDraft, agentHeaders);
        assert.equal(submittedSsnn.status, 200);
        const { expiresAt: ssnnExpiresAt } = (await submittedSsnn.json()).result;
        const ssnnPoll = await post(ownerUrl + '/sync', { snapshot: sharedSnapshot }, ownerHeaders);
        assert.deepEqual((await ssnnPoll.json()).result.pending, {
            kind: 'ssnn', ...ssnnDraft, expiresAt: ssnnExpiresAt,
        });
        assert.equal((await post(ownerUrl + '/sync', {
            snapshot: sharedSnapshot, ack: { requestId: ssnnDraft.requestId, status: 'staged' },
        }, ownerHeaders)).status, 200);
        const ssnnStatus = await fetch(base + `/v1/sessions/${client.sessionId}/requests/${ssnnDraft.requestId}`, { headers: agentHeaders });
        assert.equal((await ssnnStatus.json()).result.status, 'staged');
        assert.deepEqual((await (await fetch(base + projectUrl, { headers: agentHeaders })).json()).result, sharedSnapshot);
        assert.equal((await post(ownerUrl + '/revoke', {}, ownerHeaders)).status, 200);
        assert.equal((await fetch(base + projectUrl, { headers: agentHeaders })).status, 401);
        assert.equal((await post(arrangeUrl, arrangeDraft, agentHeaders)).status, 401);
        assert.equal((await post(ssnnUrl, ssnnDraft, agentHeaders)).status, 401);

        const consentVoice = await post('/v1/pair/start', { scopes: ['read', 'draft'], snapshot: allWithMixer }, { Origin: origin });
        assert.equal(consentVoice.status, 200);
        const { result: newOwner } = await consentVoice.json();
        const redeemVoice = await post('/v1/pair/redeem', { code: newOwner.code });
        assert.equal(redeemVoice.status, 200);
        const { result: newClient } = await redeemVoice.json();
        const voiceUrl = `/v1/sessions/${newClient.sessionId}/voice-drafts`;
        const mixerUrl = `/v1/sessions/${newClient.sessionId}/mixer-drafts`;
        const bridgeHeaders = { Authorization: `Bearer ${newClient.token}` };
        const browserHeaders = { Origin: origin, Authorization: `Bearer ${newOwner.ownerToken}` };
        const syncVoiceUrl = `/v1/owner/${newOwner.sessionId}/sync`;
        assert.equal((await preflightAt(voiceUrl, origin)).status, 403);
        assert.equal((await post(voiceUrl, voiceDraft)).status, 401);
        assert.equal((await post(voiceUrl, voiceDraft, { ...bridgeHeaders, Origin: origin })).status, 403);
        assert.equal((await post(voiceUrl, voiceDraft, bridgeHeaders)).status, 200);
        const voicePoll = await post(syncVoiceUrl, { snapshot: allWithMixer }, browserHeaders);
        assert.equal(voicePoll.status, 200);
        const { result: { pending } } = await voicePoll.json();
        assert.equal(pending.kind, 'voice');
        assert.equal(pending.requestId, voiceDraft.requestId);
        assert.deepEqual(pending.plan, voicePlan);
        assert.equal((await post(syncVoiceUrl, { snapshot: allWithMixer, ack: { requestId: voiceDraft.requestId, status: 'staged' } }, browserHeaders)).status, 200);
        const voiceStatus = await fetch(base + `/v1/sessions/${newClient.sessionId}/requests/${voiceDraft.requestId}`, { headers: bridgeHeaders });
        assert.equal((await voiceStatus.json()).result.status, 'staged');
        assert.equal((await preflightAt(mixerUrl, origin)).status, 403);
        assert.equal((await post(mixerUrl, mixerDraft)).status, 401);
        assert.equal((await post(mixerUrl, mixerDraft, { ...bridgeHeaders, Origin: origin })).status, 403);
        assert.equal((await post(mixerUrl, mixerDraft, bridgeHeaders)).status, 200);
        const mixerPoll = await post(syncVoiceUrl, { snapshot: allWithMixer }, browserHeaders);
        const { result: { pending: pendingMixer } } = await mixerPoll.json();
        assert.equal(pendingMixer.kind, 'mixer');
        assert.equal(pendingMixer.requestId, mixerDraft.requestId);
        assert.deepEqual(pendingMixer.plan, mixerPlan);
        assert.equal((await post(syncVoiceUrl, { snapshot: allWithMixer, ack: { requestId: mixerDraft.requestId, status: 'staged' } }, browserHeaders)).status, 200);
        const voiceInspect = await fetch(base + `/v1/sessions/${newClient.sessionId}/project`, { headers: bridgeHeaders });
        assert.deepEqual((await voiceInspect.json()).result, allWithMixer);
        assert.equal((await post(`/v1/owner/${newOwner.sessionId}/revoke`, {}, browserHeaders)).status, 200);
        assert.equal((await post(voiceUrl, voiceDraft, bridgeHeaders)).status, 401);
        assert.equal((await post(mixerUrl, mixerDraft, bridgeHeaders)).status, 401);
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
});

const editorSource = 'note("e2 e2").s("triangle").lpf(600)';
const editedSource = editorSource.replace('600', '800');
const digestEditor = (source: string) => createHash('sha256').update(source, 'utf8').digest('hex');
const editor = {
    room: 'rehearsal', documentId: 'workspace', label: 'Workspace', view: 'code', visible: true,
    revision: 3, source: editorSource, sourceHash: digestEditor(editorSource), bpm: 120, key: 'E minor',
    playback: { editor: 'idle', transport: 'idle', runningRevision: null, audioUnlocked: false },
    errors: [], undoDepth: 0,
} satisfies EditorSnapshot;
const editorSnapshot = { ...snapshot, editor };
const target = { room: editor.room, documentId: editor.documentId, expectedRevision: editor.revision, sourceHash: editor.sourceHash };

function pairEditor(broker: StudioPairingBroker, scopes: PairingScope[], shared: PairingSnapshot = editorSnapshot) {
    const owner = broker.consent({ scopes, snapshot: shared });
    const client = broker.redeem({ code: owner.code });
    return {
        owner, client,
        submit: (requestId: string, command: EditorCommand) => broker.submitEditorCommand(owner.sessionId, client.token, { requestId, command }),
        sync: (next: PairingSnapshot = shared, ack?: object) => broker.sync(owner.sessionId, owner.ownerToken, { snapshot: next, ack }),
        status: (requestId: string) => broker.status(owner.sessionId, client.token, requestId),
    };
}

function applyEditorCommand(sessionId: string, newSource = editedSource): Extract<EditorCommand, { action: 'apply' }> {
    const binding = { ...target, sessionId, newSourceHash: digestEditor(newSource) };
    return {
        action: 'apply', ...target, newSource, newSourceHash: binding.newSourceHash,
        approvalId: approvalIdFor(binding, digestEditor), diff: lineDiff(editorSource, newSource).diff,
        summary: 'Raise the bass cutoff',
    };
}

test('editor consent checks source fingerprints and grants edit and performance separately', () => {
    const broker = new StudioPairingBroker();
    assert.throws(() => broker.consent({
        scopes: ['read', 'edit'], snapshot: { ...editorSnapshot, editor: { ...editor, sourceHash: digestEditor('other source') } },
    }), expectCode('invalid_input'));
    assert.throws(() => broker.consent({
        scopes: ['read', 'edit'], snapshot: { ...editorSnapshot, editor: { ...editor, documentId: 'live' } },
    }), expectCode('invalid_input'));
    assert.throws(() => broker.consent({ scopes: ['edit', 'edit'], snapshot: editorSnapshot }), expectCode('invalid_input'));

    const edit = pairEditor(broker, ['read', 'edit']);
    const shared = broker.inspect(edit.owner.sessionId, edit.client.token);
    assert.deepEqual(shared.editor, editor);
    assert.equal(edit.client.documentLabel, editor.label);
    assert.equal(edit.client.room, editor.room);
    assert.throws(() => edit.submit('stop', { action: 'stop' }), expectCode('insufficient_scope'));
    assert.equal(edit.submit('edit', applyEditorCommand(edit.owner.sessionId)).status, 'pending');

    const perform = pairEditor(broker, ['read', 'perform']);
    assert.throws(() => perform.submit('undo', { action: 'undo', ...target }), expectCode('insufficient_scope'));
    assert.equal(perform.submit('run', { action: 'run', ...target }).status, 'pending');
    assert.equal(perform.status('run').status, 'pending');

    const noEditor = pairEditor(broker, ['read', 'edit', 'perform'], snapshot);
    assert.equal(broker.inspect(noEditor.owner.sessionId, noEditor.client.token).editor, undefined);
    assert.throws(() => noEditor.submit('stop', { action: 'stop' }), expectCode('editor_not_shared'));
});

test('editor commands check room, document, revision, hash, visible view and preview before queueing', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['read', 'edit', 'perform']);
    const command = applyEditorCommand(pairing.owner.sessionId);
    assert.throws(() => pairing.submit('room-changed', { ...command, room: 'another-room' }), expectCode('document_changed'));
    assert.throws(() => pairing.submit('doc-changed', { ...command, documentId: 'another-document' }), expectCode('document_changed'));
    assert.throws(() => pairing.submit('stale', { ...command, expectedRevision: editor.revision - 1 }), expectCode('revision_conflict'));
    assert.throws(() => pairing.submit('wrong-base', { ...command, sourceHash: digestEditor('another source') }), expectCode('revision_conflict'));
    assert.throws(() => pairing.submit('wrong-diff', { ...command, diff: 'another diff' }), expectCode('approval_mismatch'));
    assert.throws(() => pairing.submit('wrong-approval', { ...command, approvalId: digestEditor('another approval') }), expectCode('approval_mismatch'));
    assert.equal(pairing.sync().pending, null);

    pairing.sync({ ...editorSnapshot, editor: { ...editor, visible: false } });
    assert.throws(() => pairing.submit('hidden', { action: 'run', ...target }), expectCode('editor_not_visible'));
    assert.equal(pairing.submit('stop', { action: 'stop' }).status, 'pending');
});

test('a preview cannot be reused in another room with an identical workspace', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['read', 'edit']);
    const command = applyEditorCommand(pairing.owner.sessionId);
    const room = 'same-source-other-room';
    pairing.sync({ ...editorSnapshot, editor: { ...editor, room } });
    assert.throws(() => pairing.submit('cross-room', { ...command, room }), expectCode('approval_mismatch'));
});

test('editor writes return source and require permission to read it', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['edit']);
    assert.throws(() => pairing.submit('undo', { action: 'undo', ...target }), expectCode('insufficient_scope'));
    assert.throws(() => pairing.submit('apply', applyEditorCommand(pairing.owner.sessionId)), expectCode('insufficient_scope'));
});

test('the broker rejects playback receipts that contradict the requested action', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['read', 'perform']);
    const active = { ...editor.playback, editor: 'playing', runningRevision: editor.revision, audioUnlocked: true };
    const running = { ok: true, status: 'running', playback: active, levels: null, heard: 'unknown' };
    pairing.submit('run', { action: 'run', ...target });
    pairing.sync();
    for (const playback of [{ ...active, editor: 'idle' }, { ...active, audioUnlocked: false }]) {
        assert.throws(() => pairing.sync(editorSnapshot, {
            requestId: 'run', status: 'done', result: { ...running, playback },
        }), expectCode('invalid_ack'));
    }
    pairing.sync(editorSnapshot, { requestId: 'run', status: 'done', result: running });
    pairing.submit('stop', { action: 'stop' });
    pairing.sync();
    assert.throws(() => pairing.sync(editorSnapshot, {
        requestId: 'stop', status: 'done', result: { ok: true, status: 'stopped', playback: active },
    }), expectCode('invalid_ack'));
});

test('editor requests deliver once and acknowledgements preserve the original idempotent result', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['read', 'draft', 'edit', 'perform']);
    const command = applyEditorCommand(pairing.owner.sessionId);
    const submitted = pairing.submit('apply-once', command);
    assert.equal(submitted.status, 'pending');
    assert.deepEqual(pairing.submit('apply-once', command), submitted);
    assert.throws(() => pairing.submit('apply-once', { ...command, summary: 'Another summary' }), expectCode('request_conflict'));
    assert.throws(() => pairing.submit('another-request', { action: 'stop' }), expectCode('draft_pending'));

    const result = {
        ok: true, status: 'applied', room: editor.room, documentId: editor.documentId,
        revision: editor.revision + 1, source: editedSource, sourceHash: digestEditor(editedSource),
    };
    const ack = { requestId: 'apply-once', status: 'done', result };
    assert.throws(() => pairing.sync(editorSnapshot, ack), expectCode('invalid_ack'));
    assert.deepEqual(pairing.sync().pending, { kind: 'editor_command', requestId: 'apply-once', command, expiresAt: submitted.expiresAt });
    assert.equal(pairing.sync().pending, null);
    assert.throws(() => pairing.sync(editorSnapshot, { ...ack, result: { ...result, revision: editor.revision } }), expectCode('invalid_ack'));
    assert.throws(() => pairing.sync(editorSnapshot, { ...ack, status: 'rejected' }), expectCode('invalid_input'));
    assert.equal(pairing.status('apply-once').status, 'pending');

    const next = { ...editorSnapshot, editor: { ...editor, source: editedSource, sourceHash: result.sourceHash, revision: result.revision } };
    assert.equal(pairing.sync(next, ack).pending, null);
    const completed = { ...submitted, status: 'done', result };
    assert.deepEqual(pairing.status('apply-once'), completed);
    assert.deepEqual(pairing.submit('apply-once', command), completed);
    assert.equal(pairing.sync(next, ack).pending, null);
});

test('owner sync keeps editor revision floors per room and document and rejects a stale pending run', () => {
    const pairing = pairEditor(new StudioPairingBroker(), ['read', 'perform']);
    pairing.submit('stale-run', { action: 'run', ...target });
    const next = { ...editor, revision: editor.revision + 1 };
    assert.equal(pairing.sync({ ...editorSnapshot, editor: next }).pending, null);
    const rejected = pairing.status('stale-run');
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.result?.ok === false ? rejected.result.error.code : undefined, 'revision_conflict');

    pairing.sync({ ...editorSnapshot, editor: { ...editor, room: 'another-room' } });
    pairing.sync({ ...editorSnapshot, editor: { ...editor, documentId: 'take-1', revision: 0 } });
    assert.throws(() => pairing.sync(), expectCode('revision_conflict'));
    assert.throws(() => pairing.sync({
        ...editorSnapshot, editor: { ...next, source: editedSource, sourceHash: digestEditor(editedSource) },
    }), expectCode('revision_conflict'));

    const live = { ...editor, documentId: 'live', revision: 0 };
    pairing.sync({ ...editorSnapshot, editor: live });
    pairing.sync({ ...editorSnapshot, editor: { ...live, source: editedSource, sourceHash: digestEditor(editedSource) } });
});

test('editor requests expire after ten seconds and cannot be revived by a late owner reply', () => {
    let now = 10_000;
    const broker = new StudioPairingBroker({ now: () => now });
    const pairing = pairEditor(broker, ['read', 'perform']);
    const queued = pairing.submit('expires', { action: 'stop' });
    assert.equal(queued.expiresAt, now + 10_000);
    assert.notEqual(pairing.sync().pending, null);
    now = queued.expiresAt;
    assert.equal(pairing.status('expires').status, 'expired');
    assert.equal(pairing.sync(editorSnapshot, {
        requestId: 'expires', status: 'done', result: { ok: true, status: 'stopped', playback: editor.playback },
    }).pending, null);
    assert.equal(pairing.submit('expires', { action: 'stop' }).status, 'expired');
    assert.equal(pairing.status('expires').result, undefined);
});

test('a shorter command lifetime also bounds local editor actions', () => {
    let now = 10_000;
    const relay = pairEditor(new StudioPairingBroker({ now: () => now, commandTtlMs: 200 }), ['read', 'perform']);
    const submitted = relay.submit('short', { action: 'run', ...target });
    assert.equal(submitted.expiresAt, now + 200);
    now += 200;
    assert.equal(relay.sync().pending, null);
    assert.equal(relay.status('short').status, 'expired');
});

test('pairing tombstones distinguish expired, unreachable and revoked for the original credentials', () => {
    let now = 10_000;
    const broker = new StudioPairingBroker({ now: () => now, sessionTtlMs: 40_000, browserLeaseMs: 30_000 });
    const expired = pairEditor(broker, ['read', 'perform']);
    const unreachable = pairEditor(broker, ['read', 'perform']);
    const revoked = pairEditor(broker, ['read', 'perform']);
    assert.deepEqual(broker.disconnect(revoked.owner.sessionId, revoked.client.token), { revoked: true });
    assert.throws(() => broker.inspect(revoked.owner.sessionId, revoked.client.token), expectCode('pairing_revoked'));
    assert.throws(() => broker.inspect(revoked.owner.sessionId, expired.client.token), expectCode('unauthorized'));

    now += 20_000;
    expired.sync();
    now += 10_000;
    assert.throws(() => broker.inspect(unreachable.owner.sessionId, unreachable.client.token), expectCode('tab_unreachable'));
    now += 10_000;
    assert.throws(() => broker.inspect(expired.owner.sessionId, expired.client.token), expectCode('pairing_expired'));
    now += 600_000;
    assert.throws(() => broker.inspect(revoked.owner.sessionId, revoked.client.token), expectCode('unauthorized'));
});

test('loopback editor HTTP commands reject invalid code with 422 and serve only exact owner origins', { timeout: 15_000 }, async () => {
    const allowed = ['http://localhost:3163', 'http://127.0.0.1:3163', 'http://127.0.0.1:3171'];
    const server = createStudioPairingHttpServer(allowed);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const consentBody = { scopes: ['read', 'edit'], snapshot: editorSnapshot };

    try {
        for (const denied of ['http://localhost:3171', 'https://127.0.0.1:3171']) {
            assert.equal((await post('/v1/pair/start', consentBody, { Origin: denied })).status, 403);
        }
        for (const origin of allowed) {
            const consent = await post('/v1/pair/start', consentBody, { Origin: origin });
            assert.equal(consent.status, 200);
            assert.equal(consent.headers.get('access-control-allow-origin'), origin);
            const { result: owner } = await consent.json();
            const differentOrigin = allowed.find(value => value !== origin)!;
            for (const action of ['sync', 'revoke']) {
                const denied = await post('/v1/owner/' + owner.sessionId + '/' + action, { snapshot: editorSnapshot }, {
                    Origin: differentOrigin, Authorization: 'Bearer ' + owner.ownerToken,
                });
                assert.equal(denied.status, 403, 'The same owner token cannot be used from a different allowlisted origin.');
                assert.equal((await denied.json()).error.code, 'invalid_origin');
            }
            const redeemed = await post('/v1/pair/redeem', { code: owner.code });
            assert.equal(redeemed.status, 200);
            const { result: client } = await redeemed.json();
            const url = '/v1/sessions/' + client.sessionId + '/editor-commands';
            const headers = { Authorization: 'Bearer ' + client.token };
            const body = { requestId: 'invalid-editor-code', command: applyEditorCommand(client.sessionId, 'note("e2"') };
            const blocked = await post(url, body, { ...headers, Origin: origin });
            assert.equal(blocked.status, 403);
            assert.equal(blocked.headers.get('access-control-allow-origin'), null);

            const rejected = await post(url, body, headers);
            assert.equal(rejected.status, 422);
            const { error } = await rejected.json();
            assert.equal(error.code, 'invalid_code');
            assert.ok(error.diagnostics.length > 0);
            const poll = await post('/v1/owner/' + owner.sessionId + '/sync', { snapshot: editorSnapshot }, {
                Origin: origin, Authorization: 'Bearer ' + owner.ownerToken,
            });
            assert.equal(poll.status, 200);
            assert.equal((await poll.json()).result.pending, null);
            assert.equal((await fetch(base + '/v1/sessions/' + client.sessionId + '/requests/' + body.requestId, { headers })).status, 404);
        }
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
});
