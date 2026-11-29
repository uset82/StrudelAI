import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand } from './src/lib/studio/commands';
import { createJoinedBassBrowserAdapter, type JoinedBassBrowserControl, type JoinedBassBrowserHarness } from './tools/studio-joined-browser-adapter';
import type { JoinedBassDraft } from './tools/test-studio-joined-bass';

const draft: JoinedBassDraft = {
    requestId: 'joined-bass-test', baseRevision: 0, trackId: 'bass', source: 'note("e2 g2").s("triangle")',
};

function fixture() {
    let project = createStudioProject({ bass: 'note("e2 e2").s("triangle")', drums: 's("bd sd")' });
    const calls: JoinedBassBrowserControl[] = [];
    const edit = (tool: string, args: object) => {
        const outcome = dispatchStudioCommand(project, tool, args);
        if (!outcome.ok) throw new Error('The test edit was not understood.');
        project = outcome.project;
    };
    const harness: JoinedBassBrowserHarness = {
        isolatedFixture: true,
        async exportSnapshot(signal) {
            signal.throwIfAborted();
            return structuredClone({ ...project, undo: [], redo: [], receipts: [] });
        },
        async clickCodeControl(control, signal) {
            signal.throwIfAborted();
            calls.push(control);
            assert.equal(control.revision, project.revision);
            if (control.label === 'Apply draft') {
                assert.equal(control.draft.id, project.draft?.id);
                edit('code_apply', { draftId: control.draft.id, baseRevision: control.revision });
            } else {
                edit('code_undo', { baseRevision: control.revision });
            }
        },
    };
    return { harness, calls, edit, state: () => project };
}

function stage(edit: ReturnType<typeof fixture>['edit']) {
    edit('code_patch', { trackId: draft.trackId, baseRevision: draft.baseRevision, source: draft.source });
}

test('portable snapshots support review, guarded Apply and guarded Undo with exactly two native actions', async () => {
    const { harness, edit, calls, state } = fixture();
    const browser = createJoinedBassBrowserAdapter(harness);
    const { signal } = new AbortController();
    const original = state();
    assert.deepEqual(await browser.readProject(signal), { revision: 0, tracks: original.tracks });
    stage(edit);
    assert.deepEqual(await browser.readReviewedDraft(signal), { baseRevision: 0, trackId: 'bass', source: draft.source });
    const draftId = state().draft?.id;
    await browser.approveReviewedDraft(draft, signal);
    assert.equal(state().revision, 1);
    assert.notEqual(state().tracks.bass, original.tracks.bass);
    assert.equal(state().tracks.drums, original.tracks.drums);
    await browser.undoBassEdit(1, signal);
    assert.deepEqual(await browser.readProject(signal), { revision: 2, tracks: original.tracks });
    assert.deepEqual(calls, [
        { label: 'Apply draft', revision: 0, draft: { id: draftId, baseRevision: 0, trackId: 'bass', source: draft.source } },
        { label: 'Undo', revision: 1 },
    ]);
    await assert.rejects(browser.undoBassEdit(1, signal), /only available once/);
    assert.equal(calls.length, 2);
});

test('refuses if the same-looking draft has different exported identity before Apply', async () => {
    const { harness, edit, calls, state } = fixture();
    const browser = createJoinedBassBrowserAdapter(harness);
    const { signal } = new AbortController();
    await browser.readProject(signal);
    stage(edit);
    await browser.readReviewedDraft(signal);
    const reviewedId = state().draft?.id;
    stage(edit);
    assert.notEqual(state().draft?.id, reviewedId);
    await assert.rejects(browser.approveReviewedDraft(draft, signal), /changed before approval/);
    assert.deepEqual(calls, []);
});

test('refuses Undo if another draft appears without changing revision', async () => {
    const { harness, edit, calls } = fixture();
    const browser = createJoinedBassBrowserAdapter(harness);
    const { signal } = new AbortController();
    await browser.readProject(signal);
    stage(edit);
    await browser.readReviewedDraft(signal);
    await browser.approveReviewedDraft(draft, signal);
    edit('code_patch', { trackId: 'drums', baseRevision: 1, source: 's("sd")' });
    await assert.rejects(browser.undoBassEdit(1, signal), /no longer contains exactly/);
    assert.equal(calls.length, 1);
});

test('aborting while rechecking the exported review prevents Apply', async () => {
    const { harness, edit, calls } = fixture();
    const controller = new AbortController();
    let exports = 0;
    const browser = createJoinedBassBrowserAdapter({ ...harness, async exportSnapshot(signal) {
        const snapshot = await harness.exportSnapshot(signal);
        if (++exports === 3) controller.abort();
        return snapshot;
    } });
    await browser.readProject(controller.signal);
    stage(edit);
    await browser.readReviewedDraft(controller.signal);
    await assert.rejects(browser.approveReviewedDraft(draft, controller.signal), { name: 'AbortError' });
    assert.equal(calls.length, 0);
});

test('never retries an Apply whose browser result is unknown', async () => {
    const { harness, edit, state } = fixture();
    const { signal } = new AbortController();
    let attempts = 0;
    const browser = createJoinedBassBrowserAdapter({ ...harness, async clickCodeControl(control, current) {
        attempts++;
        await harness.clickCodeControl(control, current);
        throw new Error('Disconnected after dispatching the gesture.');
    } });
    await browser.readProject(signal);
    stage(edit);
    await browser.readReviewedDraft(signal);
    await assert.rejects(browser.approveReviewedDraft(draft, signal), /Disconnected/);
    assert.equal(state().revision, 1);
    await assert.rejects(browser.approveReviewedDraft(draft, signal), /no prior Apply/);
    await assert.rejects(browser.undoBassEdit(1, signal), /only available once/);
    assert.equal(attempts, 1);
});

test('rejects a pre-existing draft or unexpected export without echoing its data', async () => {
    const { harness, edit } = fixture();
    const { signal } = new AbortController();
    stage(edit);
    await assert.rejects(createJoinedBassBrowserAdapter(harness).readProject(signal), /pre-existing draft/);
    const invalid = createJoinedBassBrowserAdapter({ ...harness, async exportSnapshot() { return { value: 'private fixture data' }; } });
    await assert.rejects(invalid.readProject(signal), { message: 'The Code panel did not export a valid Studio snapshot.' });
});
