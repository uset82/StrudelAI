import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand, reconcileStudioTracks, STUDIO_CAPABILITIES, STUDIO_TOOLS } from './src/lib/studio/commands';
import { parseStudioChat, proposeLastBassBar } from './src/lib/studio/chatDraft';
import { parseDjChatProposal } from './src/lib/studio/djChat';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { createStudioLiveClient } from './tools/studio-live-client';

const fixture = { bass: 'expr:note(m("e1 e1 ~ g1 a1 ~ g1 ~")).s("aether_rock_bass").n("1 0 0 1").gain(0.52)', drums: 'expr:s("bd ~ sd ~")', melody: 'expr:note("e4")', voice: '', fx: '' };

test('DJ chat recognizes a proposal but does not intercept regular Strudel prompts', () => {
    assert.deepEqual(parseDjChatProposal('plan an eight-bar transition from Deck A to Deck B'), { from: 'A', bars: 8 });
    assert.deepEqual(parseDjChatProposal('schedule a 16-bar crossfade from B to A.'), { from: 'B', bars: 16 });
    assert.deepEqual(parseDjChatProposal('preview a DJ transition'), { from: 'A', bars: 8 });
    assert.equal(parseDjChatProposal('plan a transition from A to A'), null);
    assert.equal(parseDjChatProposal('make a transition effect for the last bar'), null);
    assert.equal(parseDjChatProposal('rock'), null);
});

test('every studio view is discoverable and capability records reference real tools', () => {
    assert.equal(STUDIO_CAPABILITIES.length, 7);
    assert.equal(new Set(STUDIO_CAPABILITIES.map(({ surface }) => surface)).size, 7);
    for (const surface of STUDIO_CAPABILITIES) {
        for (const id of surface.tools) assert.ok(STUDIO_TOOLS.some((tool) => tool.id === id));
        assert.ok(surface.tools.length + surface.pending.length);
    }
});

test('last-bar rock edit keeps three original bars and only changes the bass track', () => {
    assert.equal(parseStudioChat('hi'), null);
    assert.equal(parseStudioChat('rock'), null);
    assert.deepEqual(parseStudioChat('show me the bass code'), { type: 'open', trackId: 'bass' });
    assert.deepEqual(parseStudioChat('change only the last bass bar'), { type: 'last_bass_bar' });
    const source = proposeLastBassBar(fixture.bass);
    assert.ok(source);
    const parsed = validateStrudelDraft(source);
    assert.ok(parsed.ok && parsed.pattern.name === 'slowcat');
    const [one, two, three, four] = parsed.pattern.patterns;
    assert.deepEqual(one, two);
    assert.deepEqual(one, three);
    assert.notDeepEqual(one, four);
    const original = createStudioProject(fixture);
    const staged = dispatchStudioCommand(original, 'code_patch', { trackId: 'bass', source, baseRevision: 0 });
    assert.ok(staged.ok && staged.project.draft);
    assert.deepEqual(staged.project.tracks, fixture);
    const args = { draftId: staged.project.draft.id, baseRevision: 0, requestId: 'same-edit' };
    const applied = dispatchStudioCommand(staged.project, 'code_apply', args);
    assert.ok(applied.ok);
    assert.equal(applied.project.revision, 1);
    assert.match(applied.project.tracks.bass, /^expr:slowcat/);
    assert.deepEqual({ ...applied.project.tracks, bass: fixture.bass }, fixture);
    assert.equal('isPlaying' in applied.project, false);
    assert.equal(dispatchStudioCommand(applied.project, 'code_apply', args).project.revision, 1, 'duplicate apply must not advance the revision');
    assert.equal(dispatchStudioCommand(applied.project, 'code_apply', { ...args, baseRevision: 1 }).ok, false, 'one id cannot represent different input');
    const undone = dispatchStudioCommand(applied.project, 'code_undo', { baseRevision: 1 });
    assert.ok(undone.ok);
    assert.deepEqual(undone.project.tracks, fixture);
    const redone = dispatchStudioCommand(undone.project, 'code_redo', { baseRevision: 2 });
    assert.ok(redone.ok);
    assert.deepEqual(redone.project.tracks, applied.project.tracks);
});

test('invalid drafts and stale revisions cannot modify the active track', () => {
    const original = createStudioProject(fixture);
    const rejected = dispatchStudioCommand(original, 'code_patch', { trackId: 'bass', source: 's("triangle").bogus()', baseRevision: 0 });
    assert.ok(rejected.ok && rejected.project.draft?.diagnostics.length);
    const args = { draftId: rejected.project.draft.id, baseRevision: 0 };
    const invalid = dispatchStudioCommand(rejected.project, 'code_apply', args);
    assert.ok(!invalid.ok && invalid.error.code === 'invalid_draft');
    assert.deepEqual(invalid.project.tracks, fixture);
    const changed = reconcileStudioTracks(rejected.project, { ...fixture, melody: 'note("g4")' });
    const stale = dispatchStudioCommand(changed, 'code_apply', { ...args, baseRevision: 1 });
    assert.ok(!stale.ok && stale.error.code === 'revision_conflict');
    assert.equal(stale.project.tracks.bass, fixture.bass);
});

test('DJ transition planning produces a portable intent without modifying or reading playback', async () => {
    const original = createStudioProject(fixture);
    const args = { from: 'B', bars: 8 };
    const planned = dispatchStudioCommand(original, 'dj_plan_transition', args);
    assert.ok(planned.ok);
    assert.equal(planned.project, original);
    assert.deepEqual(planned.result, {
        version: 1, from: 'B', to: 'A', bars: 8, beatsPerBar: 4,
        start: 'next_bar', curve: 'equal_power', confirmationRequired: true,
        requirements: ['playing_deck_on_each_side', 'review_grids_and_starting_fader', 'explicit_browser_confirm'],
        playback: 'not_performed',
    });
    for (const invalid of [
        { from: 'C', bars: 4 }, { from: 'A', bars: 5 }, { from: 'A', bars: '8' },
        { from: 'A', bars: 16, confirm: true },
    ]) {
        const result = dispatchStudioCommand(original, 'dj_plan_transition', invalid);
        assert.ok(!result.ok && result.error.code === 'invalid_input');
        assert.equal(result.project, original);
    }
    for (const allowDraft of [false, true]) {
        let browserCalls = 0;
        const live = createStudioLiveClient(globalThis.crypto.randomUUID(), 'X'.repeat(43), allowDraft, async () => {
            browserCalls++;
            throw new Error('Proposing a transition must never touch the browser.');
        });
        assert.ok(live.tools.some(({ id, mutates }) => id === 'dj_plan_transition' && !mutates));
        assert.deepEqual(await live.run('dj_plan_transition', args), { ok: true, result: planned.result });
        const blocked = await live.run('dj_perform_transition', { ...args, confirm: true });
        assert.ok(!blocked.ok && blocked.error.code === 'unknown_tool');
        assert.equal(browserCalls, 0);
    }
});
