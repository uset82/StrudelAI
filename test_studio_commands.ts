import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudioProject, dispatchStudioCommand, parseStudioProject, reconcileStudioTracks, STUDIO_CAPABILITIES, STUDIO_TOOLS } from './src/lib/studio/commands';
import { parseStudioChat, proposeLastBassBar } from './src/lib/studio/chatDraft';
import { parseDjChatProposal } from './src/lib/studio/djChat';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { createStudioLiveClient } from './tools/studio-live-client';

const fixture = { bass: 'expr:note(m("e1 e1 ~ g1 a1 ~ g1 ~")).s("aether_rock_bass").n("1 0 0 1").gain(0.52)', drums: 'expr:s("bd ~ sd ~")', melody: 'expr:note("e4")', voice: '', fx: '' };

test('workspace links return only an allowlisted fragment, without touching the project', () => {
    const project = createStudioProject(fixture);
    const before = structuredClone(project);
    const tool = STUDIO_TOOLS.find(({ id }) => id === 'studio_view_link');
    assert.ok(tool && !tool.mutates && tool.surface === 'hub');
    for (const view of ['hub', 'code', 'arrange', 'garden', 'dj', 'ssnn', 'voice']) {
        const reply = dispatchStudioCommand(project, 'studio_view_link', { view });
        assert.ok(reply.ok);
        assert.deepEqual(reply.result, { fragment: `#studio=${view}` });
        assert.equal(reply.project, project);
    }
    for (const input of [{}, { view: 'other' }, { view: '//other.test/dj' }, { view: 'dj&play=1' }, { view: 'dj', play: true }]) {
        const reply = dispatchStudioCommand(project, 'studio_view_link', input);
        assert.ok(!reply.ok && reply.error.code === 'invalid_input');
        assert.equal(reply.project, project);
    }
    assert.deepEqual(project, before);
});

test('range Apply rechecks the selected bytes and rejects a stale or inconsistent snapshot without writes', () => {
    const p = createStudioProject(fixture), start = p.tracks.drums.lastIndexOf('sd');
    const args = { trackId: 'drums', baseRevision: 0, start, end: start + 2, expected: 'sd', replacement: 'hh' };
    const staged = dispatchStudioCommand(p, 'code_patch_range', args);
    assert.ok(staged.ok && staged.project.draft?.range);
    const changed = reconcileStudioTracks(staged.project, { ...p.tracks, melody: 'silence' });
    const id = staged.project.draft.id;
    for (const candidate of [changed, { ...staged.project, tracks: { ...p.tracks, drums: 'expr:s("hh")' } }]) {
        const result = dispatchStudioCommand(candidate, 'code_apply', { draftId: id, baseRevision: candidate.revision });
        assert.ok(!result.ok); assert.equal(result.project, candidate);
    }
});

test('one multi-track draft validates all roles, applies once, and undoes/redoes once', () => {
    const p = createStudioProject(fixture);
    const edits = [{ trackId: 'bass', source: 'note("d2")' }, { trackId: 'drums', source: 's("hh*4")' }];
    const input = { baseRevision: 0, requestId: 'batch', edits };
    for (const bad of [[edits[0], edits[0]], [edits[0]], [edits[0], { trackId: 'fx', source: 's("sd").unknown()' }]]) {
        const invalid = dispatchStudioCommand(p, 'code_patch_multi', { ...input, edits: bad });
        assert.equal(invalid.ok, false); assert.equal(invalid.project, p);
    }
    const staged = dispatchStudioCommand(p, 'code_patch_multi', input);
    assert.ok(staged.ok && staged.project.multiDraft);
    assert.equal(staged.project.tracks, p.tracks);
    assert.equal(staged.project.revision, 0);
    assert.deepEqual(dispatchStudioCommand(staged.project, 'code_patch_multi', input).project, staged.project);
    assert.equal(dispatchStudioCommand(staged.project, 'code_patch', { ...edits[0], baseRevision: 0 }).ok, false);
    const apply = { baseRevision: 0, draftId: staged.project.multiDraft.id, requestId: 'apply-batch' };
    const applied = dispatchStudioCommand(parseStudioProject(staged.project), 'code_apply', apply);
    assert.ok(applied.ok);
    assert.equal(applied.project.revision, 1); assert.equal(applied.project.undo.length, 1);
    assert.deepEqual(applied.project.tracks, { ...p.tracks, bass: 'expr:note(m("d2"))', drums: 'expr:s("hh*4")' });
    assert.deepEqual(dispatchStudioCommand(applied.project, 'code_apply', apply).project, applied.project);
    const undo = dispatchStudioCommand(parseStudioProject(applied.project), 'code_undo', { baseRevision: 1 });
    assert.ok(undo.ok); assert.deepEqual(undo.project.tracks, p.tracks);
    assert.equal(undo.project.revision, 2);
    const redo = dispatchStudioCommand(undo.project, 'code_redo', { baseRevision: 2 });
    assert.ok(redo.ok); assert.deepEqual(redo.project.tracks, applied.project.tracks);
    assert.equal(reconcileStudioTracks(applied.project, { ...applied.project.tracks, bass: 'silence' }).undo.length, 0);
    assert.equal(reconcileStudioTracks(applied.project, { ...applied.project.tracks, fx: 'silence' }).undo.length, 1);
    const stale = reconcileStudioTracks(staged.project, { ...p.tracks, fx: 'silence' });
    assert.equal(dispatchStudioCommand(stale, 'code_apply', { ...apply, baseRevision: 1 }).ok, false);
    const discard = dispatchStudioCommand(stale, 'code_discard', { draftId: apply.draftId });
    assert.ok(discard.ok); assert.equal(discard.project.tracks, stale.tracks); assert.equal(discard.project.multiDraft, null);
    const tampered = parseStudioProject({ ...staged.project, multiDraft: { ...staged.project.multiDraft, edits: [edits[0], { trackId: 'drums', source: 'unknown()' }] } });
    assert.equal(dispatchStudioCommand(tampered, 'code_apply', apply).project, tampered);
});

test('DJ chat recognizes a proposal but does not intercept regular Strudel prompts', () => {
    assert.deepEqual(parseDjChatProposal('plan an eight-bar transition from Deck A to Deck B'), { from: 'A', bars: 8 });
    assert.deepEqual(parseDjChatProposal('schedule a 16-bar crossfade from B to A.'), { from: 'B', bars: 16 });
    assert.deepEqual(parseDjChatProposal('preview a DJ transition'), { from: 'A', bars: 8 });
    assert.equal(parseDjChatProposal('plan a transition from A to A'), null);
    assert.equal(parseDjChatProposal('make a transition effect for the last bar'), null);
    assert.equal(parseDjChatProposal('rock'), null);
});

test('all seven Studio surfaces classify their musical controls and reference real tools', () => {
    // Independent inventory of operation families visible in T01, including where local gestures,
    // device/provider gates, and as-yet unwired controls overlap in a single view.
    const expected = {
        hub: [['status', 'mixer', 'transport', 'metering', 'hosted_mixer', 'view_link'], ['audio_unlock', 'mixer_apply'], ['external_view']],
        code: [
            ['track', 'draft', 'diagnostics', 'workspace_history', 'scenarios', 'selection_patch', 'range_patch',
                'hosted_diagnostics', 'editor_state', 'editor_apply', 'editor_run', 'editor_stop'],
            ['browser_review', 'audition', 'provider_explanation', 'editor_audio_unlock'], [],
        ],
        arrange: [['timeline', 'edits', 'clip_creation', 'lane_mixer', 'structure', 'hosted'], ['apply', 'audition'], []],
        garden: [['branch', 'inspect', 'variations'], ['review', 'sample_input', 'provider_audio'], ['dna', 'breeding', 'favorites', 'genopatch', 'transition']],
        ssnn: [['factory', 'settings', 'engine_settings', 'hosted'], ['review', 'lifecycle', 'listening'], ['custom_presets']],
        voice: [['presets', 'effects', 'more_effects', 'hosted'], ['review', 'microphone', 'assets', 'tts', 'register', 'export'], ['shared_asset_reference']],
        dj: [['catalog', 'plans', 'deck_edits', 'source_loop_edits', 'deck_snapshot', 'performance'], ['import', 'review', 'cue', 'record_export', 'private_library'], []],
    };
    const statuses = ['covered', 'documented_exception', 'pending'] as const;
    const controlIds = new Set<string>();
    assert.deepEqual(STUDIO_CAPABILITIES.map(({ surface }) => surface).sort(), Object.keys(expected).sort());
    for (const { surface, tools, pending, controls, userGesture } of STUDIO_CAPABILITIES) {
        assert.deepEqual(tools, STUDIO_TOOLS.filter((tool) => tool.surface === surface).map(({ id }) => id));
        for (const [index, status] of statuses.entries()) {
            assert.deepEqual(controls.filter((row) => row.status === status).map(({ id }) => id).sort(),
                expected[surface][index].map((id) => `${surface}.${id}`).sort());
        }
        assert.deepEqual(pending, controls.filter(({ status }) => status === 'pending').map(({ label }) => label));
        assert.deepEqual(userGesture, controls.filter(({ status }) => status === 'documented_exception').map(({ label }) => label));
        assert.equal(new Set(controls.map(({ label }) => label)).size, controls.length);
        for (const row of controls) {
            assert.ok(!controlIds.has(row.id), `duplicate control: ${row.id}`);
            controlIds.add(row.id);
            assert.match(row.label, /\S/);
            if (row.status === 'covered') {
                assert.ok(row.channels.length > 0 && new Set(row.channels).size === row.channels.length);
                assert.ok(row.channels.every((channel) => ['portable_tool', 'local_pairing', 'hosted_pairing'].includes(channel)));
            } else {
                assert.match(row.reason, /\S/);
                if (row.status === 'documented_exception') {
                    assert.ok(['user_gesture', 'microphone', 'provider', 'export'].includes(row.requirement));
                }
            }
        }
    }
    const exceptions = STUDIO_CAPABILITIES.flatMap(({ controls }) => controls).filter(({ status }) => status === 'documented_exception');
    const link = STUDIO_CAPABILITIES.find(({ surface }) => surface === 'hub')?.controls.find(({ id }) => id === 'hub.view_link');
    assert.ok(link?.status === 'covered');
    assert.deepEqual(link.channels, ['portable_tool'], 'A portable link does not control a paired browser.');
    for (const [id, requirement] of [['hub.audio_unlock', 'user_gesture'], ['voice.microphone', 'microphone'], ['voice.tts', 'provider'], ['voice.export', 'export'], ['dj.record_export', 'export']]) {
        const row = exceptions.find((row) => row.id === id);
        assert.ok(row?.status === 'documented_exception');
        assert.equal(row.requirement, requirement);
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
    assert.ok(parsed.ok && parsed.pattern.start.type === 'call' && parsed.pattern.start.name === 'slowcat');
    const [one, two, three, four] = parsed.pattern.start.args;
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
