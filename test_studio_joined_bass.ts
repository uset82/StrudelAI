import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { createStudioPairingHttpServer } from './src/lib/studio/pairing-http';
import { StudioPairingBroker } from './src/lib/studio/pairing';
import { runJoinedBassAcceptance, type JoinedBassBrowser, type JoinedBassClient } from './tools/test-studio-joined-bass';

async function fixture(t: TestContext) {
    let project = createStudioProject({
        drums: 's("bd sd")', bass: 'note("e2 e2").s("triangle")', melody: 'note("e4 g4")',
        voice: 's("sine")', fx: 's("pink")',
    });
    const snapshot = () => ({ revision: project.revision, tracks: { ...project.tracks } });
    const broker = new StudioPairingBroker();
    const consent = broker.consent({ scopes: ['read', 'draft'], snapshot: snapshot() });
    const client = broker.redeem({ code: consent.code });
    const server = createStudioPairingHttpServer('http://127.0.0.1:3000', broker);
    server.listen(0, '127.0.0.1');
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('The loopback fixture did not listen.');
    const base = `http://127.0.0.1:${address.port}/v1/sessions/${consent.sessionId}`;
    const request = async (path: string, signal: AbortSignal, body?: object): Promise<unknown> => {
        const response = await fetch(`${base}/${path}`, {
            signal, redirect: 'error', method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${client.token}`, ...(body && { 'Content-Type': 'application/json' }) },
            body: body && JSON.stringify(body),
        });
        return response.json();
    };
    const ownerSync = (extra: object = {}) => broker.sync(consent.sessionId, consent.ownerToken, { snapshot: snapshot(), ...extra });
    const edit = (tool: string, args: object) => {
        const reply = dispatchStudioCommand(project, tool, args);
        if (!reply.ok) throw new Error('Fixture edit failed.');
        project = reply.project;
    };
    let applied = 0;
    let undone = 0;
    let staged = 0;
    const ide: JoinedBassClient = {
        readProject: signal => request('project', signal),
        proposeDraft: (draft, signal) => request('drafts', signal, draft),
        async readDraftStatus(requestId, signal) {
            // Emulate the owner tab's poll and ack with the real broker and Studio command registry.
            const { pending } = ownerSync();
            if (pending && !('kind' in pending)) {
                edit('code_patch', {
                    requestId: pending.requestId, source: pending.source, trackId: pending.trackId, baseRevision: pending.baseRevision,
                });
                staged++;
                ownerSync({ ack: { requestId: pending.requestId, status: 'staged' } });
            }
            return request(`requests/${requestId}`, signal);
        },
    };
    const browser: JoinedBassBrowser = {
        async readProject() { return snapshot(); },
        async readReviewedDraft() { return project.draft; },
        async approveReviewedDraft(draft) {
            assert.equal(project.draft?.source, draft.source);
            edit('code_apply', { draftId: project.draft?.id, baseRevision: draft.baseRevision });
            applied++;
            ownerSync();
        },
        async undoBassEdit(appliedRevision) {
            edit('code_undo', { baseRevision: appliedRevision });
            undone++;
            ownerSync();
        },
    };
    return { ide, browser, counts: () => ({ staged, applied, undone }) };
}

test('HTTP loopback checks pending, staged without changes, browser Apply and Undo', async t => {
    const { ide, browser, counts } = await fixture(t);
    const report = await runJoinedBassAcceptance({ client: ide, browser });
    assert.deepEqual(report, { ok: true, revisions: { before: 0, approved: 1, undone: 2 }, tracksCompared: 5 });
    assert.deepEqual(counts(), { staged: 1, applied: 1, undone: 1 });
});

test('optional client-derived applied evidence is checked before Apply and after published revision, before Undo', async t => {
    const { ide, browser, counts } = await fixture(t);
    const observed: boolean[] = [];
    const report = await runJoinedBassAcceptance({
        client: ide, browser,
        async readApplied() {
            assert.equal(counts().undone, 0);
            const { revision } = await browser.readProject(AbortSignal.timeout(500)) as { revision: number };
            observed.push(revision === 1);
            return observed.at(-1);
        },
    });
    assert.equal(report.ok, true);
    assert.deepEqual(observed, [false, true]);
    assert.equal(counts().undone, 1);
});

test('a premature applied readout cannot trigger Apply', async t => {
    const { ide, browser, counts } = await fixture(t);
    const report = await runJoinedBassAcceptance({ client: ide, browser, async readApplied() { return true; } });
    assert.ok(!report.ok && report.phase === 'review' && report.code === 'wrong_applied_readout');
    assert.equal(counts().applied, 0);
});

test('detects edits applied while the proposal is still supposed to be under review', async t => {
    const { ide, browser, counts } = await fixture(t);
    const report = await runJoinedBassAcceptance({
        client: ide,
        browser: { ...browser, async readProject(signal) {
            const state = await browser.readProject(signal) as { revision: number };
            return { ...state, revision: state.revision + counts().staged };
        } },
    });
    assert.ok(!report.ok && report.phase === 'review' && report.code === 'premature_edit');
    assert.equal(counts().applied, 0);
});

test('detects collateral track edits after apply', async t => {
    const { ide, browser, counts } = await fixture(t);
    const report = await runJoinedBassAcceptance({
        client: ide,
        browser: { ...browser, async readProject(signal) {
            const state = await browser.readProject(signal) as { revision: number; tracks: Record<string, string> };
            if (state.revision === 1) state.tracks.drums = 'changed unexpectedly';
            return state;
        } },
    });
    assert.ok(!report.ok && report.phase === 'approve' && report.code === 'wrong_apply');
    assert.equal(counts().undone, 0);
});

test('does not echo adapter errors and does not approve an expired draft', async t => {
    const { ide, browser, counts } = await fixture(t);
    const redacted = await runJoinedBassAcceptance({
        client: { ...ide, async readProject() { throw new Error('private fixture detail'); } }, browser,
    });
    assert.ok(!redacted.ok && redacted.code === 'adapter_failed');
    assert.doesNotMatch(JSON.stringify(redacted), /private fixture detail/);
    const expired = await runJoinedBassAcceptance({
        client: { ...ide, async readDraftStatus(requestId) { return { ok: true, result: { requestId, status: 'expired' } }; } },
        browser,
    });
    assert.ok(!expired.ok && expired.code === 'draft_expired');
    assert.equal(counts().applied, 0);
});
