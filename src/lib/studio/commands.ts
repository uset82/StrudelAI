import { z } from 'zod';
import { studioViewFragment, studioViewSchema } from './viewLink';
import { listStudioScenarios, runStudioScenario, studioScenarioIdSchema } from './scenarios';
import { validateStrudelDraft } from './strudelDraft';
import { planStudioDjTransition } from './transitionPlan';
import { arrangementPlanInputSchema, type StudioArrangementPlan } from './arrangementPlan';
import { buildStudioGardenPatch, gardenPatchInputSchema } from './gardenPlan';
import { buildStudioSsnnPreset, listStudioSsnnPresets, ssnnGeneInputSchema, ssnnPresetInputSchema } from './ssnnPlan';
import { SSNN_GENE_CONTROLS, SSNN_GENE_ROOT_MAX, SSNN_GENE_ROOT_MIN } from '../ssnn/genes';
import { buildStudioVoicePreset, listStudioVoicePresets, voicePresetInputSchema } from './voicePlan';
import { buildStudioDjSetPlan, djSetInputSchema, listStudioDjTracks } from './djSetPlan';
import { buildDjDeckEditPlan, djDeckEditInputSchema } from './djDeckEditPlan';
import { buildDjSourceLoopPlan, djSourceLoopInputSchema } from './djSourceLoopPlan';
import { djMixerEqFxInputSchema, djSmartTransitionInputSchema, transitionPreview, type DjMixerEqFx, type DjSmartTransition } from './djSmartMixPlan';
import { mixerPlanInputSchema, type StudioMixerPlan } from './mixerPlan';
import { describeDjDownloadCatalog } from '../dj/downloadCatalog';
import { buildStudioCapabilities } from './capabilities';

export const STUDIO_TRACKS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
export type StudioTrack = (typeof STUDIO_TRACKS)[number];

const track = z.enum(STUDIO_TRACKS);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const text = z.string().max(32_768);
const inputText = z.string().max(4096);
const diagnostics = z.array(z.object({ line: z.number(), column: z.number(), message: z.string() }));
const rangeFields = { start: z.number().int().min(0).max(32768), end: z.number().int().min(0).max(32768), expected: inputText, replacement: inputText };
const range = z.strictObject(rangeFields);
function spliceRange(source: string, selection: z.infer<typeof range>) {
    const { start, end, expected, replacement } = selection;
    if (start > end || end > source.length || source.slice(start, end) !== expected) return null;
    return source.slice(0, start) + replacement + source.slice(end);
}
const draft = z.object({ id, trackId: track, baseRevision: revision, source: inputText, diagnostics, range: range.optional() });
const checkInput = z.strictObject({ trackId: track, source: inputText });
const editsInput = z.array(checkInput).min(2).max(STUDIO_TRACKS.length).refine(
    items => new Set(items.map(item => item.trackId)).size === items.length, 'Each track must occur exactly once.');
const multiDraft = z.strictObject({ id, baseRevision: revision, edits: editsInput });
const edit = z.object({ trackId: track, before: text, after: text });
// Keep old single-edit history readable. A batch is one indivisible undo/redo entry.
const historyEntry = z.union([edit, z.strictObject({ edits: z.array(edit).min(1).max(STUDIO_TRACKS.length).refine(
    items => new Set(items.map(item => item.trackId)).size === items.length) })]);
const receipt = z.object({ id, fingerprint: z.string().max(124_000), result: z.record(z.string(), z.unknown()) });
const projectSchema = z.strictObject({
    version: z.literal(1),
    revision,
    tracks: z.object({ drums: text, bass: text, melody: text, voice: text, fx: text }),
    draft: draft.nullable(),
    multiDraft: multiDraft.nullish(),
    undo: z.array(historyEntry).max(40),
    redo: z.array(historyEntry).max(40),
    receipts: z.array(receipt).max(40),
}).refine(p => !(p.draft && p.multiDraft), 'Review one draft at a time.');
export type StudioProject = z.infer<typeof projectSchema>;
export type StudioDraft = NonNullable<StudioProject['draft']>;
export type StudioDiagnostic = StudioDraft['diagnostics'][number];
export type StudioReply =
    | { project: StudioProject; ok: true; result: Record<string, unknown> }
    | { project: StudioProject; ok: false; error: { code: string; message: string; diagnostics?: StudioDiagnostic[]; revision?: number } };

export function createStudioProject(tracks: Partial<Record<StudioTrack, string>> = {}): StudioProject {
    return { version: 1, revision: 0, tracks: { drums: '', bass: '', melody: '', voice: '', fx: '', ...tracks }, draft: null, undo: [], redo: [], receipts: [] };
}

export function parseStudioProject(input: unknown): StudioProject {
    return projectSchema.parse(input);
}

// Track updates from the legacy composer, mixer and local room invalidate stale drafts.
// Preserve undo/redo for roles untouched by an external update.
export function reconcileStudioTracks(project: StudioProject, tracks: StudioProject['tracks']): StudioProject {
    const changed = new Set(STUDIO_TRACKS.filter((key) => project.tracks[key] !== tracks[key]));
    if (!changed.size) return project;
    const unaffected = (item: StudioProject['undo'][number]) => ('edits' in item ? item.edits : [item]).every(e => !changed.has(e.trackId));
    return {
        ...project, tracks, revision: project.revision + 1,
        undo: project.undo.filter(unaffected),
        redo: project.redo.filter(unaffected),
    };
}

const writeInput = { baseRevision: revision, requestId: id.optional() };
const multiPatchInput = z.strictObject({ edits: editsInput, ...writeInput });
const rangeInput = z.strictObject({ trackId: track, ...rangeFields, ...writeInput });
// Paired stdio clients already advertise mixer_plan_edit and dj_plan_transition.
// Both also accept DJ proposals without acquiring perform or draft permission.
const pairedMixerPlanInput = z.union([mixerPlanInputSchema, z.strictObject({ dj: djMixerEqFxInputSchema })]);
const definitions = [
    ['studio_status', 'Read the local project status', 'hub', false, z.strictObject({})],
    ['studio_view_link', 'Get a fragment to open a workspace on the current Studio page. Does not control any browser or playback.', 'hub', false, z.strictObject({ view: studioViewSchema })],
    ['mixer_plan_edit', 'Plan studio tempo, scale and channel edits, or pass a dj object with deck EQ and FX for local review.', 'hub', false, pairedMixerPlanInput],
    ['code_read', 'Read a single Strudel track document', 'code', false, z.strictObject({ trackId: track })],
    ['code_check', 'Validate a track draft without changing project or playback', 'code', false, checkInput],
    ['code_patch', 'Stage replacement text as a track draft', 'code', true, checkInput.extend(writeInput)],
    ['code_patch_multi', 'Stage two to five distinct track replacements at one base revision for atomic review, apply and undo', 'code', true, multiPatchInput],
    ['code_patch_range', 'Propose replacing [start,end) UTF-16 offsets of the exact code_read source. expected must match. Review before applying.', 'code', true, rangeInput],
    ['code_apply', 'Apply a validated draft to its track, without starting playback', 'code', true, z.strictObject({ draftId: id, ...writeInput })],
    ['code_discard', 'Discard the current draft without changing tracks', 'code', true, z.strictObject({ draftId: id })],
    ['code_undo', 'Undo the last applied track edit', 'code', true, z.strictObject(writeInput)],
    ['code_redo', 'Restore the last undone track edit', 'code', true, z.strictObject(writeInput)],
    ['test_list', 'List built-in isolated scenarios and what they verify', 'code', false, z.strictObject({})],
    ['test_run', 'Run a built-in isolated scenario; never reads or operates the live studio', 'code', false, z.strictObject({ scenarioId: studioScenarioIdSchema, target: z.literal('isolated').optional() })],
    ['arrange_plan_edit', 'Plan an arrangement edit against its own revision; does not change the timeline or transport', 'arrange', false, arrangementPlanInputSchema],
    ['garden_plan_patch', 'Generate a repeatable Garden track patch from settings or a saved v1 recipe without changing the project', 'garden', false, gardenPatchInputSchema.extend({ version: z.literal(1).optional() })],
    ['ssnn_list_presets', 'List SSNN factory presets without reading saved local presets or audio state', 'ssnn', false, z.strictObject({})],
    ['ssnn_plan_preset', 'Plan a bounded SSNN factory preset edit against its own revision; cannot enable the synth or listener', 'ssnn', false, ssnnPresetInputSchema],
    ['ssnn_list_genes', 'List supported SSNN sound genes and their normalized range', 'ssnn', false, z.strictObject({})],
    ['ssnn_plan_genes', 'Prepare a version 2 SSNN gene edit, candidate or match request for browser review', 'ssnn', false, ssnnGeneInputSchema],
    ['voice_list_presets', 'List Voice Lab effects presets without reading user clips or text', 'voice', false, z.strictObject({})],
    ['voice_plan_preset', 'Plan a bounded Voice Lab effects preset; cannot access devices, text, recordings, or playback', 'voice', false, voicePresetInputSchema],
    ['dj_list_demo_tracks', 'List curated bundled DJ recordings and their license metadata', 'dj', false, z.strictObject({})],
    ['dj_list_downloads', 'List reviewed artist download pages and licenses; cannot download, load, or play music', 'dj', false, z.strictObject({})],
    ['dj_plan_set', 'Plan a two-track set with bundled recordings for browser review; cannot load, schedule, or play', 'dj', false, djSetInputSchema],
    ['dj_plan_deck_edits', 'Propose grid and hotcue edits for local browser review; cannot change a deck or start audio', 'dj', false, djDeckEditInputSchema],
    ['dj_plan_source_loop', 'Propose a recording source or loop for local review. Cannot fetch, load or play audio; catalog media requires a permitted local import.', 'dj', false, djSourceLoopInputSchema],
    ['dj_plan_transition', 'Plan a DJ crossfade for browser review. Supply a style to include a Listen First command.', 'dj', false, djSmartTransitionInputSchema.partial({ style: true })],
    ['dj_plan_smart_transition', 'Plan a styled transition and a local Listen First check using the loaded decks. Returns review commands for the DJ chat.', 'dj', false, djSmartTransitionInputSchema],
    ['dj_plan_eq_fx', 'Plan bounded EQ, fader, filter and FX edits for one deck. Returns a local DJ chat review command.', 'dj', false, djMixerEqFxInputSchema],
] as const;

export const STUDIO_TOOLS = definitions.map(([id, title, surface, mutates, schema]) => ({
    id, title, description: title, surface, mutates,
    inputSchema: z.toJSONSchema(schema, { target: 'draft-7' }),
}));

export const STUDIO_CAPABILITIES = buildStudioCapabilities(STUDIO_TOOLS);

export function dispatchStudioCommand(project: StudioProject, toolId: string, raw: unknown): StudioReply {
    const fail = (code: string, message: string, extra?: Partial<Extract<StudioReply, { ok: false }>['error']>): StudioReply => ({
        project, ok: false, error: { code, message, ...extra },
    });
    const definition = definitions.find(([name]) => name === toolId);
    if (!definition) return fail('unknown_tool', 'That studio command is unavailable.');
    const parsed = definition[4].safeParse(raw);
    if (!parsed.success) return fail('invalid_input', parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
    const input = parsed.data;
    if ((toolId === 'dj_plan_smart_transition' || toolId === 'dj_plan_transition') && 'style' in input && input.style && 'from' in input) {
        const plan: DjSmartTransition = { type: 'dj_smart_transition', ...djSmartTransitionInputSchema.parse(input) };
        const preview = transitionPreview(plan);
        return { project, ok: true, result: { plan, preview, browserApprovalRequired: true, playback: 'not_performed',
            previewCommand: '/dj review ' + JSON.stringify(preview), reviewCommand: '/dj review ' + JSON.stringify(plan) } };
    }
    const eqEdit = toolId === 'dj_plan_eq_fx' && 'deck' in input ? input
        : toolId === 'mixer_plan_edit' && 'dj' in input ? input.dj : undefined;
    if (eqEdit) {
        const plan: DjMixerEqFx = { type: 'dj_mixer_eq_fx', ...djMixerEqFxInputSchema.parse(eqEdit) };
        return { project, ok: true, result: { plan, browserApprovalRequired: true, playback: 'not_performed', reviewCommand: '/dj review ' + JSON.stringify(plan) } };
    }
    if (toolId === 'mixer_plan_edit' && 'operations' in input && 'baseRevision' in input) {
        const plan = { version: 1, baseRevision: input.baseRevision, operations: input.operations } satisfies StudioMixerPlan;
        return { project, ok: true, result: { plan, browserApprovalRequired: true } };
    }
    if (toolId === 'dj_list_demo_tracks') return { project, ok: true, result: { tracks: listStudioDjTracks() } };
    if (toolId === 'dj_list_downloads') return { project, ok: true, result: describeDjDownloadCatalog() };
    if (toolId === 'dj_plan_set') {
        const built = buildStudioDjSetPlan({ ...input, version: 1 });
        if (!built.ok) return fail('invalid_dj_set', built.message);
        return { project, ok: true, result: { plan: built.plan, tracks: built.tracks, browserApprovalRequired: true } };
    }
    if (toolId === 'dj_plan_deck_edits') {
        const built = buildDjDeckEditPlan({ ...input, version: 1 });
        return built.ok ? { project, ok: true, result: { plan: built.plan, browserApprovalRequired: true } } : fail('invalid_dj_deck_edits', built.message);
    }
    if (toolId === 'dj_plan_source_loop') {
        const built = buildDjSourceLoopPlan({ ...input, version: 1 });
        return built.ok ? { project, ok: true, result: { plan: built.plan, browserApprovalRequired: true } } : fail('invalid_dj_source_loop', built.message);
    }
    if (toolId === 'voice_list_presets') return { project, ok: true, result: { presets: listStudioVoicePresets() } };
    if (toolId === 'voice_plan_preset') {
        const built = buildStudioVoicePreset({ ...input, version: 1 });
        if (!built.ok) return fail('invalid_voice_preset', built.message);
        return { project, ok: true, result: { plan: built.plan, label: built.preset.label, browserApprovalRequired: true } };
    }
    if (toolId === 'ssnn_list_presets') return { project, ok: true, result: { presets: listStudioSsnnPresets() } };
    if (toolId === 'ssnn_list_genes') return { project, ok: true, result: {
        genes: SSNN_GENE_CONTROLS.map(control => ({ ...control })), range: [0, 1],
        rootHz: [SSNN_GENE_ROOT_MIN, SSNN_GENE_ROOT_MAX],
    } };
    if (toolId === 'ssnn_plan_genes') return { project, ok: true, result: {
        plan: { ...input, version: 2 }, browserApprovalRequired: true,
    } };
    if (toolId === 'ssnn_plan_preset') {
        // SSNN settings have their own revision. The browser checks it at review/apply.
        const built = buildStudioSsnnPreset({ ...input, version: 1 });
        if (!built.ok) return fail('invalid_ssnn_preset', built.message);
        return { project, ok: true, result: { plan: built.plan, name: built.preset.name, browserApprovalRequired: true } };
    }
    if (toolId === 'garden_plan_patch') {
        const built = buildStudioGardenPatch({ ...input, version: 1 });
        if (!built.ok) return fail('invalid_garden_patch', built.message);
        const { plan, source, summary } = built;
        return { project, ok: true, result: { plan, source, summary, browserApprovalRequired: true } };
    }
    // The timeline has a separate revision from the five-track code project.
    // Offline planning validates only the request shape; the browser checks it
    // against its own current revision and geometry before review/apply.
    if (toolId === 'arrange_plan_edit' && 'command' in input && 'baseRevision' in input) {
        const plan = { version: 1, baseRevision: input.baseRevision, command: input.command } satisfies StudioArrangementPlan;
        return { project, ok: true, result: { plan, browserApprovalRequired: true } };
    }
    const fingerprint = JSON.stringify([toolId, Object.entries(input).sort(([a], [b]) => a.localeCompare(b))]);
    const requestId = 'requestId' in input ? input.requestId : undefined;
    const previous = requestId ? project.receipts.find((item) => item.id === requestId) : undefined;
    if (previous) {
        if (previous.fingerprint !== fingerprint) return fail('request_conflict', 'This request ID was already used for different input.');
        return { project, ok: true, result: previous.result };
    }
    const succeed = (next: StudioProject, result: Record<string, unknown>): StudioReply => ({
        ok: true, result,
        project: requestId ? { ...next, receipts: [...next.receipts, { id: requestId, fingerprint, result }].slice(-40) } : next,
    });
    if ('baseRevision' in input && input.baseRevision !== project.revision) {
        return fail('revision_conflict', 'The track session changed. Reopen it and retry your edit.', { revision: project.revision });
    }
    if (toolId === 'studio_view_link' && 'view' in input) return succeed(project, { fragment: studioViewFragment(input.view) });
    if (toolId === 'studio_status') return succeed(project, { revision: project.revision, activeDraft: project.draft?.id ?? project.multiDraft?.id ?? null, capabilities: STUDIO_CAPABILITIES, audio: 'not_tested' });
    if (toolId === 'dj_plan_transition' && 'from' in input && 'bars' in input) {
        return succeed(project, { ...planStudioDjTransition({ from: input.from, bars: input.bars }) });
    }
    if (toolId === 'test_list') return succeed(project, { scenarios: listStudioScenarios() });
    if (toolId === 'test_run' && 'scenarioId' in input) return succeed(project, runStudioScenario(input.scenarioId, runBassEditUndoScenario));
    if (toolId === 'code_read' && 'trackId' in input) return succeed(project, { revision: project.revision, trackId: input.trackId, source: project.tracks[input.trackId] });
    if (toolId === 'code_patch_range') {
        if (project.draft || project.multiDraft) return fail('draft_pending', 'Apply or discard the open draft first.');
        const { trackId, start, end, expected, replacement } = rangeInput.parse(input);
        const selection = { start, end, expected, replacement };
        const source = spliceRange(project.tracks[trackId], selection);
        if (source === null) return fail('range_conflict', 'Read the track again: the selected text or offsets do not match.');
        const checked = validateStrudelDraft(source);
        if (!checked.ok) return fail('invalid_draft', 'The resulting track is not a valid Studio draft.', { diagnostics: checked.diagnostics });
        const next = { id: globalThis.crypto.randomUUID(), baseRevision: project.revision, trackId, source, diagnostics: [], range: selection };
        return succeed({ ...project, draft: next }, { draftId: next.id, baseRevision: next.baseRevision, trackId, range: selection });
    }
    if (toolId === 'code_patch_multi') {
        if (project.draft || project.multiDraft) return fail('draft_pending', 'Apply or discard the open draft first.');
        // Recover the concrete schema type from the generic dispatch result.
        const { edits } = multiPatchInput.parse(input);
        for (const e of edits) {
            const valid = validateStrudelDraft(e.source);
            if (!valid.ok) return fail('invalid_draft', `Fix ${e.trackId} before staging the patch.`, { diagnostics: valid.diagnostics });
        }
        const next = { id: globalThis.crypto.randomUUID(), baseRevision: project.revision, edits };
        return succeed({ ...project, multiDraft: next }, { draftId: next.id, baseRevision: next.baseRevision, trackIds: next.edits.map(e => e.trackId) });
    }
    if ('source' in input && (toolId === 'code_check' || toolId === 'code_patch')) {
        const check = validateStrudelDraft(input.source);
        const problems = check.ok ? [] : check.diagnostics;
        if (toolId === 'code_check') {
            return check.ok
                ? succeed(project, { valid: true, source: check.code, diagnostics: [], audio: 'not_tested' })
                : fail('invalid_draft', 'The Strudel draft did not pass validation.', { diagnostics: problems });
        }
        if (project.multiDraft || project.draft?.range) return fail('draft_pending', 'Apply or discard the open draft first.');
        const next = { id: globalThis.crypto.randomUUID(), trackId: input.trackId, baseRevision: project.revision, source: input.source, diagnostics: problems };
        return succeed({ ...project, draft: next }, { draftId: next.id, baseRevision: next.baseRevision, diagnostics: problems, diff: { before: project.tracks[input.trackId], after: input.source } });
    }
    if ((toolId === 'code_apply' || toolId === 'code_discard') && 'draftId' in input) {
        const multi = project.multiDraft;
        if (multi?.id === input.draftId) {
            if (toolId === 'code_discard') return succeed({ ...project, multiDraft: null }, { draftId: multi.id, discarded: true });
            if (multi.baseRevision !== project.revision) return fail('revision_conflict', 'Discard the stale batch and prepare it against the current project.', { revision: project.revision });
            const edits: z.infer<typeof edit>[] = [];
            for (const e of multi.edits) {
                const checked = validateStrudelDraft(e.source);
                if (!checked.ok) return fail('invalid_draft', `Fix ${e.trackId} before applying the patch.`, { diagnostics: checked.diagnostics });
                const after = `expr:${checked.code}`, before = project.tracks[e.trackId];
                if (after !== before) edits.push({ trackId: e.trackId, before, after });
            }
            const next = { ...project, multiDraft: null };
            if (edits.length) {
                next.tracks = { ...project.tracks };
                for (const e of edits) next.tracks[e.trackId] = e.after;
                next.revision++; next.undo = [...project.undo, { edits }].slice(-40); next.redo = [];
            }
            return succeed(next, { revision: next.revision, trackIds: edits.map(e => e.trackId), changed: edits.length > 0 });
        }
        const pending = project.draft;
        if (!pending || pending.id !== input.draftId) return fail('draft_not_found', 'This draft is no longer open.');
        if (toolId === 'code_discard') return succeed({ ...project, draft: null }, { draftId: pending.id, discarded: true });
        if (pending.baseRevision !== project.revision) return fail('revision_conflict', 'The draft was based on an older track session. Re-test it to rebase.', { revision: project.revision });
        const before = project.tracks[pending.trackId];
        if (pending.range && spliceRange(before, pending.range) !== pending.source) return fail('range_conflict', 'The range no longer matches this track.');
        const check = validateStrudelDraft(pending.source);
        if (!check.ok) return fail('invalid_draft', 'Fix the draft before applying it.', { diagnostics: check.diagnostics });
        // Unlike whole-track replacement, a range operation must preserve every other character.
        const entry = { trackId: pending.trackId, before, after: pending.range ? pending.source : `expr:${check.code}` };
        if (entry.before === entry.after) return succeed({ ...project, draft: null }, { revision: project.revision, trackId: pending.trackId, changed: false });
        const next = {
            ...project, revision: project.revision + 1, draft: null,
            tracks: { ...project.tracks, [entry.trackId]: entry.after },
            undo: [...project.undo, entry].slice(-40), redo: [],
        };
        return succeed(next, { revision: next.revision, trackId: entry.trackId, changed: true });
    }
    if (toolId === 'code_undo' || toolId === 'code_redo') {
        const isUndo = toolId === 'code_undo';
        const entry = (isUndo ? project.undo : project.redo).at(-1);
        if (!entry) return fail('empty_history', isUndo ? 'There is no studio edit to undo.' : 'There is no studio edit to redo.');
        const entries = 'edits' in entry ? entry.edits : [entry];
        const nextTracks = { ...project.tracks };
        for (const e of entries) nextTracks[e.trackId] = isUndo ? e.before : e.after;
        const next = {
            ...project, revision: project.revision + 1,
            tracks: nextTracks,
            undo: isUndo ? project.undo.slice(0, -1) : [...project.undo, entry].slice(-40),
            redo: isUndo ? [...project.redo, entry].slice(-40) : project.redo.slice(0, -1),
        };
        return succeed(next, { revision: next.revision, ...('edits' in entry ? { trackIds: entries.map(e => e.trackId) } : { trackId: entry.trackId }), changed: true });
    }
    return fail('invalid_input', 'The studio command input did not match its schema.');
}

function runBassEditUndoScenario() {
    const original = createStudioProject({ drums: 's("bd sd bd sd")', bass: 'note("e2 e2 g2 a2").s("triangle")', melody: 'note("e4").s("sine")' });
    const source = 'note("e2 e2 g2 b2").s("triangle")';
    const check = dispatchStudioCommand(original, 'code_check', { trackId: 'bass', source });
    const draft = dispatchStudioCommand(original, 'code_patch', { trackId: 'bass', source, baseRevision: 0 });
    if (!check.ok || !draft.ok || !draft.project.draft || draft.project.tracks !== original.tracks) return null;
    const apply = dispatchStudioCommand(draft.project, 'code_apply', { draftId: draft.project.draft.id, baseRevision: 0 });
    if (!apply.ok || apply.project.tracks.bass !== `expr:${check.result.source}`
        || STUDIO_TRACKS.some((id) => id !== 'bass' && apply.project.tracks[id] !== original.tracks[id])) return null;
    const undo = dispatchStudioCommand(apply.project, 'code_undo', { baseRevision: 1 });
    if (!undo.ok || STUDIO_TRACKS.some((id) => undo.project.tracks[id] !== original.tracks[id])) return null;
    return {
        scenarioId: 'bass-edit-undo', scenarioVersion: 1, projectVersion: 1,
        status: 'passed', audio: { status: 'skipped', reason: 'Local command test; browser audio not tested.' },
        checks: ['source validation', 'draft leaves active source unchanged', 'apply touches only bass', 'undo restores all tracks'],
    };
}
