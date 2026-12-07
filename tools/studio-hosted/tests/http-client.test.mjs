// Tests for StudioHostedHttpClient against the simulated hosted server.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FIXTURE, V12_FIXTURE, V12_LANES, V12_PLANS, makeBrowser, pairIde, withMock } from './helpers.mjs';
import { StudioHostedHttpClient, StudioHostedError } from '../http-client.mjs';
import { API_PREFIX } from '../contract.mjs';

// Reference pair generated with the real validator (fixtures/generate-canonical-pairs.ts):
// the browser stores "expr:" + the normalized code after Apply, not the literal proposal.
const { pairs } = JSON.parse(readFileSync(new URL('./fixtures/canonical-pairs.json', import.meta.url), 'utf8'));
const BASS_PAIR = pairs.find((candidate) => candidate.input === 'note("e2 g2").s("triangle")');
assert.ok(BASS_PAIR, 'the bass reference pair must exist');
const DRAFT_A = { requestId: 'client-a', trackId: 'bass', baseRevision: FIXTURE.revision, source: BASS_PAIR.input };
const DRAFT_B = { requestId: 'client-b', trackId: 'bass', baseRevision: FIXTURE.revision, source: 'note("d2 d2").s("triangle")' };
const expectCode = (code) => (error) => error instanceof StudioHostedError && error.code === code;

test('baseUrl accepts https anywhere and http only on loopback', () => {
    for (const baseUrl of ['https://studio.example.com', 'http://127.0.0.1:43762', 'http://localhost:3000', 'http://[::1]:43762']) {
        const client = new StudioHostedHttpClient({ baseUrl, session: 'x', token: 'y' });
        assert.ok(client.getPairing(), baseUrl);
    }
    for (const baseUrl of ['http://10.1.2.3:8000', 'http://studio.example.com', 'ftp://x', 'not-a-url']) {
        assert.throws(() => new StudioHostedHttpClient({ baseUrl, session: 'x', token: 'y' }), expectCode('config_invalid'), baseUrl);
    }
});

test('--base-url ending in /api/studio/v1 is stripped instead of doubled (F-006)', async () => {
    const urls = [];
    const client = new StudioHostedHttpClient({
        baseUrl: `http://127.0.0.1:43762${API_PREFIX}`,
        session: 'sess-1',
        token: 'tok-1',
        fetch: async (url) => {
            urls.push(String(url));
            return new Response(JSON.stringify({ ok: true, result: { revision: 1, tracks: {} } }), { status: 200 });
        },
    });
    await client.getProject();
    assert.deepEqual(urls, [`http://127.0.0.1:43762${API_PREFIX}/sessions/sess-1/project`]);
});

test('without pairing every IDE operation fails with not_paired; redeem fixes it', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const started = await browser.start();
        assert.equal(started.ok, true);
        const client = new StudioHostedHttpClient({ baseUrl: mock.url, timeoutMs: 1500 });
        assert.equal(client.getPairing(), null);
        await assert.rejects(client.getProject(), expectCode('not_paired'));
        await assert.rejects(client.getBass(), expectCode('not_paired'));
        await assert.rejects(client.proposeDraft(DRAFT_A), expectCode('not_paired'));
        await assert.rejects(client.getRequest('client-a'), expectCode('not_paired'));
        await assert.rejects(client.isApplied('client-a'), expectCode('not_paired'));
        await assert.rejects(client.requestTransport({ action: 'start', requestId: 'client-cmd-1' }), expectCode('not_paired'));
        await assert.rejects(client.getCommandStatus('client-cmd-1'), expectCode('not_paired'));
        await assert.rejects(client.proposeLane({ lane: 'arrangement', plan: V12_PLANS.arrangement, requestId: 'client-lane-1' }), expectCode('not_paired'));
        await assert.rejects(client.getDj(), expectCode('not_paired'));
        await assert.rejects(client.performDj({ action: 'stop', requestId: 'client-dj-stop' }), expectCode('not_paired'));
        await assert.rejects(client.proposeMultiDraft({ requestId: 'client-multi-1', baseRevision: 3, edits: V12_PLANS.multiEdits }), expectCode('not_paired'));

        const pairing = await client.redeem(started.body.result.code);
        assert.deepEqual(pairing, { sessionId: pairing.sessionId, scopes: ['read', 'draft'], expiresAt: pairing.expiresAt });
        assert.equal('token' in pairing, false, 'redeem never returns the client token');
        assert.equal(client.getPairing().sessionId, pairing.sessionId);
        assert.equal(typeof client.getPairing().expiresAt, 'number');
        assert.equal(typeof (await client.getProject()).revision, 'number');
    });
});

test('redeem rejects malformed codes before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 });
    await assert.rejects(client.redeem('short'), expectCode('invalid_pair_code'));
});

test('reads the project and derives the bass track from text tracks', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        const project = await client.getProject();
        assert.equal(project.revision, FIXTURE.revision);
        assert.equal(project.tracks.bass, FIXTURE.tracks.bass);
        const bass = await client.getBass();
        assert.deepEqual(bass, { revision: FIXTURE.revision, trackId: 'bass', source: FIXTURE.tracks.bass });
    });
});

test('application detection: pending and staged never mean applied until revision AND track match', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);

        const proposed = await client.proposeDraft(DRAFT_A);
        assert.equal(proposed.status, 'pending');
        assert.equal('applied' in proposed, false, 'receipts carry no applied field');

        let view = await client.isApplied('client-a');
        assert.equal(view.status, 'pending');
        assert.equal(view.applied, false, 'pending with an unchanged revision is not applied');
        assert.equal(view.trackId, 'bass');
        assert.equal(view.baseRevision, FIXTURE.revision);
        assert.equal(view.source, DRAFT_A.source);

        await browser.sync(); // deliver
        await browser.sync({ ack: { requestId: 'client-a', status: 'staged' } });
        view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged');
        assert.equal(view.applied, false, 'staged with an unchanged revision is not applied');

        // Apply simulation: the browser publishes a new snapshot with the proposed bass.
        // The browser stores its normalized form: publish the reference stored shape.
        await browser.publish({ bass: BASS_PAIR.stored }, FIXTURE.revision + 1);
        view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged', 'there is no applied status');
        assert.equal(view.revision, FIXTURE.revision + 1);
        assert.equal(view.applied, true, 'open status + new revision + matching track = applied');
    });
});

test('regression: bass staged + manual drums edit raises the revision but never applies', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await client.proposeDraft(DRAFT_A);
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-a', status: 'staged' } });

        // The musician edits the DRUMS, not the bass: revision moves past baseRevision.
        await browser.publish({ drums: 's("bd hh bd sd")' }, FIXTURE.revision + 1);

        const view = await client.isApplied('client-a');
        assert.equal(view.status, 'staged', 'staged stays staged');
        assert.equal(view.revision, FIXTURE.revision + 1);
        assert.equal(view.applied, false, 'revision-only comparison would lie here; the track does not match');
    });
});

test('a superseded draft: the other proposal wins, this one reports applied:false', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await client.proposeDraft(DRAFT_A);
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-a', status: 'staged' } });
        // Draft B proposed after A was staged, against the new revision.
        // The browser stores its normalized form: publish the reference stored shape.
        await browser.publish({ bass: BASS_PAIR.stored }, FIXTURE.revision + 1);
        await client.proposeDraft({ ...DRAFT_B, baseRevision: FIXTURE.revision + 1 });
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-b', status: 'staged' } });
        // The musician applies draft A's content again (bass unchanged) — but with a new revision.
        await browser.publish({ drums: 's("bd sd")' }, FIXTURE.revision + 2);

        const a = await client.isApplied('client-a');
        assert.equal(a.applied, true);
        const b = await client.isApplied('client-b');
        assert.equal(b.status, 'staged');
        assert.equal(b.applied, false, 'the published bass is not draft B source');
    });
});

test('requestIds this process never proposed report applied:null, never a guess', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        const view = await client.isApplied('never-proposed');
        assert.deepEqual(view, { requestId: 'never-proposed', status: null, applied: null });
    });
});

test('two pairings (HTTP client and MCP process) propose the same draft independently', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        // Real deployments pair each IDE separately: one code, one session, one client.
        const http = (await pairIde(mock, browser)).client;
        const mcp = (await pairIde(mock, browser)).client;

        const first = await http.proposeDraft(DRAFT_A);
        assert.equal(first.status, 'pending');
        const second = await mcp.proposeDraft(DRAFT_A);
        assert.equal(second.status, 'pending');
        assert.equal(second.requestId, DRAFT_A.requestId, 'same draft payload, same requestId, different sessions');

        // The browser drives the MCP session through to apply.
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-a', status: 'staged' } });
        // The browser stores its normalized form: publish the reference stored shape.
        await browser.publish({ bass: BASS_PAIR.stored }, FIXTURE.revision + 1);
        assert.equal((await mcp.isApplied('client-a')).applied, true);
        assert.equal((await http.isApplied('client-a')).applied, false, 'the other session is still pending');

        const outsider = (await pairIde(mock, browser)).client;
        assert.equal((await outsider.isApplied('client-a')).applied, null, 'a client that never proposed it does not guess');
    });
});

test('conflicts surface with the contract codes: request_conflict and revision_conflict', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await client.proposeDraft(DRAFT_A);
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, source: 'note("g1").s("triangle")' }), expectCode('request_conflict'));
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'client-stale', baseRevision: FIXTURE.revision - 1 }), expectCode('revision_conflict'));
        await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'client-second' }), expectCode('draft_pending'));
    });
});

test('a read-only pairing reads project and bass but cannot draft or read receipts', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client, pairing } = await pairIde(mock, browser, { scopes: ['read'] });
        assert.deepEqual(pairing.scopes, ['read']);
        assert.equal((await client.getBass()).source, FIXTURE.tracks.bass);
        await assert.rejects(client.proposeDraft(DRAFT_A), expectCode('insufficient_scope'));
        await assert.rejects(client.getRequest('client-a'), expectCode('insufficient_scope'));
    });
});

test('perform commands require the perform scope on both routes', async () => {
    await withMock(async (mock) => {
        const { client, pairing } = await pairIde(mock, makeBrowser(mock), { scopes: ['read', 'draft'] });
        assert.deepEqual(pairing.scopes, ['read', 'draft']);
        await assert.rejects(client.requestTransport({ action: 'start', requestId: 'client-cmd-denied' }), expectCode('insufficient_scope'));
        await assert.rejects(client.getCommandStatus('client-cmd-denied'), expectCode('insufficient_scope'));
    });
});

test('perform transport commands: pending receipt, dedupe, scheduled and rejected statuses', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser, { scopes: ['read', 'draft', 'perform'] });

        const receipt = await client.requestTransport({ action: 'start', requestId: 'client-cmd-1' });
        assert.deepEqual(Object.keys(receipt).sort(), ['expiresAt', 'requestId', 'status']);
        assert.equal(receipt.status, 'pending');
        assert.equal(typeof receipt.expiresAt, 'number');
        assert.deepEqual(await client.requestTransport({ action: 'start', requestId: 'client-cmd-1' }), receipt, 'identical retry replays the receipt');
        await assert.rejects(client.requestTransport({ action: 'stop', requestId: 'client-cmd-1' }), expectCode('request_conflict'));
        assert.equal((await client.getCommandStatus('client-cmd-1')).status, 'pending');

        const delivered = await browser.sync();
        assert.equal(delivered.body.result.command.requestId, 'client-cmd-1');
        const acked = await browser.sync({ commandAck: { requestId: 'client-cmd-1', status: 'scheduled' } });
        assert.deepEqual(acked.body.result.commandAckResult, { requestId: 'client-cmd-1', accepted: true });
        assert.equal((await client.getCommandStatus('client-cmd-1')).status, 'scheduled');

        await client.requestTransport({ action: 'stop', requestId: 'client-cmd-2' });
        await browser.sync();
        const rejected = await browser.sync({ commandAck: { requestId: 'client-cmd-2', status: 'rejected', reason: 'user_action_required' } });
        assert.deepEqual(rejected.body.result.commandAckResult, { requestId: 'client-cmd-2', accepted: true });
        const rejectedView = await client.getCommandStatus('client-cmd-2');
        assert.equal(rejectedView.status, 'rejected');
        assert.equal(rejectedView.reason, 'user_action_required');

        await assert.rejects(client.getCommandStatus('client-cmd-missing'), expectCode('request_not_found'));
    });
});

test('a transport command expires by time and a late ack is never accepted', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser, { scopes: ['read', 'draft', 'perform'] });
        await client.requestTransport({ action: 'start', requestId: 'client-cmd-exp' });
        await mock.control({ action: 'advance_clock', ms: 1_100 });
        assert.equal((await client.getCommandStatus('client-cmd-exp')).status, 'expired');

        const lateAck = await browser.sync({ commandAck: { requestId: 'client-cmd-exp', status: 'scheduled' } });
        assert.deepEqual(lateAck.body.result.commandAckResult, { requestId: 'client-cmd-exp', accepted: false });
        assert.equal((await client.getCommandStatus('client-cmd-exp')).status, 'expired');
    }, { performCommandTtlMs: 1_000 });
});

test('transport validation happens locally before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1_000 });
    await assert.rejects(client.requestTransport({ action: 'pause', requestId: 'client-cmd-1' }), expectCode('invalid_transport_action'));
    await assert.rejects(client.requestTransport({ requestId: 'client-cmd-1' }), expectCode('invalid_transport_action'));
    await assert.rejects(client.requestTransport({ action: 'start' }), expectCode('invalid_request_id'));
    await assert.rejects(client.getCommandStatus('bad id!'), expectCode('invalid_request_id'));
});

test('v1.2 envelope validation happens locally before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1_000 });
    await assert.rejects(client.proposeLane({ lane: 'guitar', plan: V12_PLANS.arrangement, requestId: 'lane-1' }), expectCode('invalid_lane'));
    await assert.rejects(client.proposeLane({ lane: 'arrangement', plan: { version: 1 }, requestId: 'lane-1' }), expectCode('invalid_plan'));
    await assert.rejects(client.proposeLane({ lane: 'arrangement', plan: V12_PLANS.arrangement }), expectCode('invalid_request_id'));
    await assert.rejects(client.performDj({ action: 'play', requestId: 'dj-1' }), expectCode('invalid_deck'));
    await assert.rejects(client.performDj({ action: 'perform_transition', requestId: 'dj-1' }), expectCode('invalid_plan_request_id'));
    await assert.rejects(client.performDj({ action: 'seek', deck: 'A', requestId: 'dj-1' }), expectCode('invalid_dj_action'));
    await assert.rejects(client.performDj({ action: 'stop' }), expectCode('invalid_request_id'));
    await assert.rejects(client.proposeMultiDraft({ requestId: 'multi-1', baseRevision: 3, edits: [V12_PLANS.multiEdits[0]] }), expectCode('invalid_edits'));
    await assert.rejects(client.proposeMultiDraft({ requestId: 'multi-1', baseRevision: 3, edits: [V12_PLANS.multiEdits[0], V12_PLANS.multiEdits[0]] }), expectCode('invalid_edits'));
    await assert.rejects(client.proposeMultiDraft({ requestId: 'multi-1', baseRevision: 3, edits: [...V12_PLANS.multiEdits, ...V12_PLANS.multiEdits, ...V12_PLANS.multiEdits] }), expectCode('invalid_edits'));
    await assert.rejects(client.proposeRangeDraft({ requestId: 'range-1', trackId: 'guitar', baseRevision: 3, start: 0, end: 2, expected: 'e2', replacement: 'b1' }), expectCode('invalid_track'));
    await assert.rejects(client.proposeRangeDraft({ requestId: 'range-1', trackId: 'bass', baseRevision: 3, start: -1, end: 2, expected: 'e2', replacement: 'b1' }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ requestId: 'range-1', trackId: 'bass', baseRevision: 3, start: 0, end: 32_769, expected: 'e2', replacement: 'b1' }), expectCode('invalid_range'));
    await assert.rejects(client.proposeRangeDraft({ requestId: 'range-1', trackId: 'bass', baseRevision: 3, start: 0, end: 2, expected: 'e2', replacement: 'x'.repeat(4097) }), expectCode('invalid_range'));
});

test('v1.2: shared lane drafts, shared DJ and multi-track drafts', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const { client } = await pairIde(mock, browser, { scopes: ['read', 'draft', 'perform'] });

        const dj = await client.getDj();
        assert.equal(dj.djRevision, 4);
        assert.equal(dj.decks.A.assetId, 'dj-demo-extended');

        const lane = await client.proposeLane({ lane: 'arrangement', plan: V12_PLANS.arrangement, requestId: 'client-lane-1' });
        assert.equal(lane.status, 'pending');
        const delivered = await browser.sync();
        assert.equal(delivered.body.result.pending.kind, 'arrangement');
        assert.equal(delivered.body.result.pending.requestId, 'client-lane-1');
        await browser.sync({ ack: { requestId: 'client-lane-1', status: 'staged' } });
        assert.equal((await client.getRequest('client-lane-1')).status, 'staged');

        await assert.rejects(
            client.proposeLane({ lane: 'mixer', plan: V12_PLANS.mixer, requestId: 'client-lane-2' }),
            expectCode('mixer_unavailable'),
            'a lane the browser does not share is unavailable',
        );
        await browser.publishSnapshot({
            ...browser.snapshot,
            arrangement: { ...V12_LANES.arrangement, revision: 4 },
        });
        await assert.rejects(
            client.proposeLane({ lane: 'arrangement', plan: V12_PLANS.arrangement, requestId: 'client-lane-3' }),
            expectCode('revision_conflict'),
            'the stale plan.baseRevision is rejected after the lane revision moved',
        );

        const multi = await client.proposeMultiDraft({ requestId: 'client-multi-1', baseRevision: browser.snapshot.revision, edits: V12_PLANS.multiEdits });
        assert.equal(multi.status, 'pending');
        const deliveredMulti = await browser.sync();
        assert.equal(deliveredMulti.body.result.pending.kind, 'multi_track');
        assert.deepEqual(deliveredMulti.body.result.pending.edits, V12_PLANS.multiEdits);
        await browser.sync({ ack: { requestId: 'client-multi-1', status: 'staged' } });
        assert.equal((await client.getRequest('client-multi-1')).status, 'staged');

        // Range draft (D9): read -> proposeRangeDraft -> range_conflict -> staged -> Apply -> Undo.
        const project = await client.getProject();
        const bass = project.tracks.bass; // 'note("e2 e2 e2 e2").s("triangle")'
        assert.equal(bass.slice(15, 17), 'e2');
        await assert.rejects(
            client.proposeRangeDraft({
                requestId: 'client-range-mismatch',
                trackId: 'bass',
                baseRevision: project.revision,
                start: 15,
                end: 17,
                expected: 'g2',
                replacement: 'b1',
            }),
            expectCode('range_conflict'),
        );
        const range = await client.proposeRangeDraft({
            requestId: 'client-range-1',
            trackId: 'bass',
            baseRevision: project.revision,
            start: 15,
            end: 17,
            expected: 'e2',
            replacement: 'b1',
        });
        assert.equal(range.status, 'pending');
        const deliveredRange = await browser.sync();
        assert.equal(deliveredRange.body.result.pending.kind, 'range');
        assert.equal(deliveredRange.body.result.pending.requestId, 'client-range-1');
        await browser.sync({ ack: { requestId: 'client-range-1', status: 'staged' } });
        const stagedRange = await client.isApplied('client-range-1');
        assert.equal(stagedRange.status, 'staged');
        assert.equal(stagedRange.kind, 'range');
        assert.equal(stagedRange.applied, false);

        const splicedBass = `${bass.slice(0, 15)}b1${bass.slice(17)}`;
        await browser.publish({ bass: splicedBass }, project.revision + 1);
        const appliedRange = await client.isApplied('client-range-1');
        assert.equal(appliedRange.applied, true);
        assert.equal(appliedRange.revision, project.revision + 1);

        await browser.publish({ bass }, project.revision + 2);
        const undoneRange = await client.isApplied('client-range-1');
        assert.equal(undoneRange.applied, false);
        assert.equal(undoneRange.revision, project.revision + 2);
    });
});

test('v1.2 range draft without prior getProject at baseRevision yields applied: null instead of guessing', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser, { scopes: ['read', 'draft'] });
        const range = await client.proposeRangeDraft({
            requestId: 'client-range-blind',
            trackId: 'bass',
            baseRevision: FIXTURE.revision,
            start: 15,
            end: 17,
            expected: 'e2',
            replacement: 'b1',
        });
        assert.equal(range.status, 'pending');
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-range-blind', status: 'staged' } });
        const status = await client.isApplied('client-range-blind');
        assert.equal(status.status, 'staged');
        assert.equal(status.kind, 'range');
        assert.equal(status.applied, null);
    });
});

test('v1.2: DJ perform commands reach scheduled, completed and cancelled', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock, { snapshot: V12_FIXTURE });
        const { client } = await pairIde(mock, browser, { scopes: ['read', 'draft', 'perform'] });

        const play = await client.performDj({ action: 'play', deck: 'A', requestId: 'client-dj-play' });
        assert.equal(play.status, 'pending');
        const delivered = await browser.sync();
        assert.deepEqual(delivered.body.result.command.command, { type: 'dj', action: 'play', deck: 'A' });
        await browser.sync({ commandAck: { requestId: 'client-dj-play', status: 'scheduled' } });
        assert.equal((await client.getCommandStatus('client-dj-play')).status, 'scheduled');

        await client.proposeLane({ lane: 'dj', plan: V12_PLANS.dj, requestId: 'client-dj-plan' });
        await browser.sync();
        await browser.sync({ ack: { requestId: 'client-dj-plan', status: 'staged' } });
        await client.performDj({ action: 'perform_transition', planRequestId: 'client-dj-plan', requestId: 'client-dj-fade' });
        await browser.sync();
        await browser.sync({ commandAck: { requestId: 'client-dj-fade', status: 'scheduled' } });
        await browser.sync({ commandUpdate: { requestId: 'client-dj-fade', status: 'completed' } });
        assert.equal((await client.getCommandStatus('client-dj-fade')).status, 'completed');

        const stop = await client.performDj({ action: 'stop', requestId: 'client-dj-stop' });
        assert.equal(stop.status, 'pending');
        await browser.sync();
        await browser.sync({ commandAck: { requestId: 'client-dj-stop', status: 'scheduled' } });
        assert.equal((await client.getCommandStatus('client-dj-stop')).status, 'scheduled');
    });
});

test('getDj fails with dj_not_shared while the browser does not share the DJ lane', async () => {
    await withMock(async (mock) => {
        const { client } = await pairIde(mock, makeBrowser(mock));
        await assert.rejects(client.getDj(), expectCode('dj_not_shared'));
    });
});

test('after revocation every operation is unauthorized', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client } = await pairIde(mock, browser);
        await browser.revoke();
        await assert.rejects(client.getProject(), expectCode('unauthorized'));
        await assert.rejects(client.proposeDraft(DRAFT_A), expectCode('unauthorized'));
        await assert.rejects(client.getRequest('client-a'), expectCode('unauthorized'));
    });
});

test('invalid pair codes surface as invalid_pair_code', async () => {
    await withMock(async (mock) => {
        await makeBrowser(mock).start();
        const client = new StudioHostedHttpClient({ baseUrl: mock.url, timeoutMs: 1500 });
        await assert.rejects(client.redeem('zzzzzzzzzzzzzzzzzzzzzzzz'), expectCode('invalid_pair_code'));
    });
});

test('draft validation happens locally before any network call', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1000 });
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, trackId: 'guitar' }), expectCode('invalid_track'));
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, requestId: 'bad id!' }), expectCode('invalid_request_id'));
    await assert.rejects(client.proposeDraft({ ...DRAFT_A, extra: 1 }), expectCode('invalid_request'));
    await assert.rejects(client.getRequest('bad id!'), expectCode('invalid_request_id'));
});

test('a closed port reports unavailable', async () => {
    const client = new StudioHostedHttpClient({ baseUrl: 'http://127.0.0.1:1', session: 'x', token: 'y', timeoutMs: 1500 });
    await assert.rejects(client.getProject(), expectCode('unavailable'));
});

test('a server-side disconnect mid-request reports unavailable', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client, pairing } = await pairIde(mock, browser);
        await mock.control({ action: 'pause', ms: 1000, sessionId: pairing.sessionId });
        const pending = client.getRequest('client-a');
        await mock.control({ action: 'disconnect' });
        await assert.rejects(pending, expectCode('unavailable'));
    });
});

test('a slow server triggers the client timeout as unavailable', async () => {
    await withMock(async (mock) => {
        const browser = makeBrowser(mock);
        const { client, pairing } = await pairIde(mock, browser);
        await client.proposeDraft(DRAFT_A);
        await mock.control({ action: 'pause', ms: 2000, sessionId: pairing.sessionId });
        await assert.rejects(client.getRequest('client-a'), (error) => {
            assert.ok(error instanceof StudioHostedError);
            assert.equal(error.code, 'unavailable');
            assert.equal(error.details.reason, 'timeout');
            return true;
        });
    });
});

test('non-JSON replies, ok:true without result, and bare 5xx map to typed errors', async () => {
    await withRawServer((req, res) => {
        if (req.url === '/api/studio/v1/sessions/x/project') {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('not-json');
            return;
        }
        if (req.url === '/api/studio/v1/sessions/x/requests/client-a') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.writeHead(500);
        res.end();
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: 'x', token: 'y', timeoutMs: 1000 });
        await assert.rejects(client.getProject(), expectCode('invalid_reply'));
        await assert.rejects(client.getRequest('client-a'), expectCode('invalid_reply'));
        await assert.rejects(client.getBass(), expectCode('invalid_reply'));
    });
});

test('a project without a bass track raises track_missing', async () => {
    await withRawServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { revision: 3, tracks: { drums: 's("bd")' } } }));
    }, async (url) => {
        const client = new StudioHostedHttpClient({ baseUrl: url, session: 'x', token: 'y', timeoutMs: 1000 });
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
