import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createStudioProject, dispatchStudioCommand, STUDIO_TOOLS, STUDIO_TRACKS } from '../src/lib/studio/commands';
import { arrangementPlanSchema, arrangementSnapshotSchema } from '../src/lib/studio/arrangementPlan';
import { buildStudioGardenPatch, gardenPatchPlanSchema } from '../src/lib/studio/gardenPlan';
import {
    buildGardenVariationRequest, gardenComparisonSnapshotSchema,
} from '../src/lib/studio/gardenPaired';
import { ssnnPresetPlanSchema, ssnnSnapshotSchema } from '../src/lib/studio/ssnnPlan';
import { voicePresetPlanSchema, voiceSnapshotSchema } from '../src/lib/studio/voicePlan';
import { mixerPlanSchema, mixerSnapshotSchema } from '../src/lib/studio/mixerPlan';
import { StudioLocalError } from './studio-local-project';

export const STUDIO_PAIRING_LOOPBACK = 'http://127.0.0.1:43761';
const PAIR_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const statusInput = z.strictObject({ requestId });
const emptyInput = z.strictObject({});
const arrangeProposeInput = z.strictObject({ plan: arrangementPlanSchema, requestId: requestId.optional() });
const ssnnProposeInput = z.strictObject({ plan: ssnnPresetPlanSchema, requestId: requestId.optional() });
const voiceProposeInput = z.strictObject({ plan: voicePresetPlanSchema, requestId: requestId.optional() });
const mixerProposeInput = z.strictObject({ plan: mixerPlanSchema, requestId: requestId.optional() });
const gardenProposeInput = z.strictObject({
    plan: gardenPatchPlanSchema,
    baseRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    requestId: requestId.optional(),
});
const gardenVariationInput = z.strictObject({
    prompt: z.string().trim().min(1).max(300),
    requestId: requestId.optional(),
    projectRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    plantRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    trackId: z.enum(STUDIO_TRACKS).optional(),
    drumVoice: z.string().trim().min(1).max(96).regex(/^[A-Za-z0-9_-]+$/).optional(),
});
const liveStatusTool = {
    id: 'paired_draft_status', title: 'Read a paired draft acknowledgement', description: 'Read the browser acknowledgment of a proposal. Staged never means applied.',
    surface: 'code', mutates: false, inputSchema: z.toJSONSchema(statusInput, { target: 'draft-7' }),
};
const arrangeInspectTool = {
    id: 'arrange_inspect', title: 'Read the paired arrangement timeline', description: 'Read the arrangement revision, lanes, clips, markers, and loop. Bar positions are zero-based. No transport access.',
    surface: 'arrange', mutates: false, inputSchema: z.toJSONSchema(emptyInput, { target: 'draft-7' }),
};
const arrangeProposeTool = {
    id: 'arrange_propose_edit', title: 'Propose an arrangement edit for browser review', description: 'Submit a versioned arrange_plan_edit output. Staging never applies an edit or starts playback; confirm in the browser.',
    surface: 'arrange', mutates: true, inputSchema: z.toJSONSchema(arrangeProposeInput, { target: 'draft-7' }),
};
const gardenProposeTool = {
    id: 'garden_propose_patch', title: 'Propose a Garden patch for browser review',
    description: 'Use the versioned plan from garden_plan_patch and the current track revision. Regenerates the source and stages a draft; it cannot apply or play.',
    surface: 'garden', mutates: true, inputSchema: z.toJSONSchema(gardenProposeInput, { target: 'draft-7' }),
};
const gardenInspectTool = {
    id: 'garden_inspect', title: 'Read the paired Grow plant',
    description: 'Read the live twelve-branch Grow state: target, seed, growth, selected version, candidate IDs and actual audition state. Does not select, audition, apply or play.',
    surface: 'garden', mutates: false, inputSchema: z.toJSONSchema(emptyInput, { target: 'draft-7' }),
};
const gardenVariationTool = {
    id: 'garden_request_variations', title: 'Request three Grow variations for review',
    description: 'Ask the paired browser to grow exactly three reviewable variations for one track or drum voice, from the active seed at the current project and plant revisions. Returns pending until the browser acknowledges; the acknowledgement carries the stable A/B/C candidate IDs. Cannot select, apply, play or sync.',
    surface: 'garden', mutates: true, inputSchema: z.toJSONSchema(gardenVariationInput, { target: 'draft-7' }),
};
const ssnnInspectTool = {
    id: 'ssnn_inspect', title: 'Read the paired SSNN preset settings',
    description: 'Read the setting revision, editable genes and optional browser-selected match status and candidate metadata. Recordings and device settings stay in Studio.',
    surface: 'ssnn', mutates: false, inputSchema: z.toJSONSchema(emptyInput, { target: 'draft-7' }),
};
const ssnnProposeTool = {
    id: 'ssnn_propose_preset', title: 'Propose an SSNN preset for browser review',
    description: 'Stage a bounded factory preset, gene edit, or reference match request. The musician confirms it in Studio.',
    surface: 'ssnn', mutates: true, inputSchema: z.toJSONSchema(ssnnProposeInput, { target: 'draft-7' }),
};
const voiceInspectTool = {
    id: 'voice_inspect', title: 'Read paired Voice Lab preset settings',
    description: 'Read only the settings revision, preset ID, and bounded effects. No clips, text, ambience, providers, or devices.',
    surface: 'voice', mutates: false, inputSchema: z.toJSONSchema(emptyInput, { target: 'draft-7' }),
};
const voiceProposeTool = {
    id: 'voice_propose_preset', title: 'Propose Voice Lab effects for browser review',
    description: 'Submit a versioned Voice Lab effects plan. Cannot apply, operate the microphone, synthesize speech, or start playback.',
    surface: 'voice', mutates: true, inputSchema: z.toJSONSchema(voiceProposeInput, { target: 'draft-7' }),
};
const mixerInspectTool = {
    id: 'mixer_inspect', title: 'Read paired mixer settings',
    description: 'Read the mixer revision, tempo, scale, track gain, mute, solo and effects. Does not expose track code, transport or devices.',
    surface: 'hub', mutates: false, inputSchema: z.toJSONSchema(emptyInput, { target: 'draft-7' }),
};
const mixerProposeTool = {
    id: 'mixer_propose_edit', title: 'Propose mixer settings for browser review',
    description: 'Submit a versioned mixer edit plan. Cannot apply settings, start playback, or change track code.',
    surface: 'hub', mutates: true, inputSchema: z.toJSONSchema(mixerProposeInput, { target: 'draft-7' }),
};

export type StudioPairingReply =
    | { ok: true; result: Record<string, unknown> }
    | { ok: false; error: { code: string; message: string; diagnostics?: unknown[] } };
export type StudioPairingCredentials = { sessionId: string; token: string };
type LiveAccess = {
    getCredentials: () => StudioPairingCredentials | null;
    allowDraft: boolean;
    request?: typeof fetch;
    baseUrl?: string;
};

export function studioPairingSessionUrl(baseUrl: string, sessionId: string, path: string) {
    return baseUrl.replace(/\/+$/, '') + '/v1/sessions/' + sessionId + '/' + path;
}

export async function requestStudioPairing(url: string, {
    body, token, request = fetch, timeoutMs = 4000,
}: { body?: Record<string, unknown>; token?: string; request?: typeof fetch; timeoutMs?: number } = {}): Promise<StudioPairingReply> {
    try {
        const res = await request(url, {
            method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
            headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const result = await res.json() as StudioPairingReply;
        if (result?.ok === true && res.ok && result.result && typeof result.result === 'object') return result;
        if (result?.ok === false && typeof result.error?.code === 'string' && typeof result.error?.message === 'string') return result;
        return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The local Studio bridge returned an unexpected result.' } };
    } catch {
        return { ok: false, error: { code: 'bridge_offline', message: 'The loopback Studio bridge is unavailable or took too long.' } };
    }
}

export function createStudioLiveClient(access: LiveAccess): ReturnType<typeof createLiveClient>;
export function createStudioLiveClient(
    session: string, auth: string | undefined, allowDraft: boolean, request?: typeof fetch, baseUrl?: string,
): ReturnType<typeof createLiveClient>;
export function createStudioLiveClient(
    access: LiveAccess | string, auth?: string, allowDraft = false, request = fetch, baseUrl = STUDIO_PAIRING_LOOPBACK,
) {
    if (typeof access !== 'string') return createLiveClient(access);
    if (!z.uuid().safeParse(access).success || !auth || !PAIR_TOKEN.test(auth)) {
        throw new StudioLocalError('invalid_pairing', 'Supply a paired session UUID and the STUDIO_PAIRING_TOKEN environment variable.');
    }
    const credentials = { sessionId: access, token: auth };
    return createLiveClient({ getCredentials: () => credentials, allowDraft, request, baseUrl });
}

function createLiveClient({ getCredentials, allowDraft, request = fetch, baseUrl = STUDIO_PAIRING_LOOPBACK }: LiveAccess) {
    const pureToolIds = [
        'code_check', 'test_list', 'test_run', 'mixer_plan_edit', 'dj_list_demo_tracks', 'dj_list_downloads', 'dj_plan_set', 'dj_plan_transition',
        'arrange_plan_edit', 'garden_plan_patch', 'ssnn_list_presets', 'ssnn_plan_preset', 'ssnn_list_genes', 'ssnn_plan_genes',
        'voice_list_presets', 'voice_plan_preset',
    ];
    const readToolIds = ['studio_status', 'code_read'];
    const ids = [...readToolIds, ...pureToolIds, ...(allowDraft ? ['code_patch'] : [])];
    const tools = [...STUDIO_TOOLS.filter((tool) => ids.includes(tool.id)).map((tool) => tool.id === 'code_patch' ? {
        ...tool, description: 'Propose a draft for browser review. Returns pending until the browser acknowledges it. Cannot apply or play.',
    } : tool), arrangeInspectTool, gardenInspectTool, ssnnInspectTool, voiceInspectTool, mixerInspectTool,
    ...(allowDraft ? [liveStatusTool, arrangeProposeTool, gardenProposeTool, gardenVariationTool, ssnnProposeTool, voiceProposeTool, mixerProposeTool] : [])];

    return {
        tools,
        async run(id: string, args: Record<string, unknown>): Promise<StudioPairingReply> {
            const credentials = getCredentials();
            if (!credentials) {
                return { ok: false, error: { code: 'not_paired', message: 'Create a local Studio pairing code and call studio_pair.' } };
            }
            const call = (path: string, body?: Record<string, unknown>) =>
                requestStudioPairing(studioPairingSessionUrl(baseUrl, credentials.sessionId, path), { body, token: credentials.token, request });
            if (id === 'paired_draft_status' && allowDraft) {
                const checked = statusInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply the original request ID.' } };
                return call(`requests/${checked.data.requestId}`);
            }
            if (id === 'garden_inspect') {
                if (!emptyInput.safeParse(args).success) return { ok: false, error: { code: 'invalid_input', message: 'This tool takes no arguments.' } };
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.garden == null) {
                    return { ok: false, error: { code: 'garden_unavailable', message: 'This browser has not published a readable Grow plant.' } };
                }
                const garden = gardenComparisonSnapshotSchema.safeParse(snapshot.result.garden);
                if (!garden.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser Grow snapshot is not supported.' } };
                return { ok: true, result: { garden: garden.data } };
            }
            if (id === 'garden_request_variations' && allowDraft) {
                const checked = gardenVariationInput.safeParse(args);
                if (!checked.success) {
                    return { ok: false, error: { code: 'invalid_input', message: 'Supply the musical request text and optionally the project and plant revisions or target.' } };
                }
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.garden == null) {
                    return { ok: false, error: { code: 'garden_unavailable', message: 'This browser has not published a readable Grow plant.' } };
                }
                const garden = gardenComparisonSnapshotSchema.safeParse(snapshot.result.garden);
                if (!garden.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser Grow snapshot is not supported.' } };
                const built = buildGardenVariationRequest({
                    prompt: checked.data.prompt,
                    snapshot: garden.data,
                    requestId: checked.data.requestId,
                    projectRevision: checked.data.projectRevision,
                    plantRevision: checked.data.plantRevision,
                    trackId: checked.data.trackId,
                    drumVoice: checked.data.drumVoice,
                });
                if (!built.ok) return { ok: false, error: { code: built.code, message: built.message } };
                const pending = await call('garden-variations', built.request);
                if (!pending.ok) return pending;
                return {
                    ok: true,
                    result: {
                        ...pending.result,
                        request: built.request,
                        browserApprovalRequired: true,
                        applied: false,
                        playback: 'not_started',
                    },
                };
            }
            if (id === 'code_patch' && allowDraft) {
                // Authorization, current revision, and validation are checked again by the broker and browser.
                return call('drafts', { ...args, requestId: args.requestId ?? randomUUID() });
            }
            if (id === 'arrange_inspect') {
                if (!emptyInput.safeParse(args).success) {
                    return { ok: false, error: { code: 'invalid_input', message: 'This tool takes no arguments.' } };
                }
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.arrangement == null) {
                    return { ok: false, error: { code: 'arrangement_unavailable', message: 'This browser has not published a readable arrangement timeline.' } };
                }
                const arrangement = arrangementSnapshotSchema.safeParse(snapshot.result.arrangement);
                if (!arrangement.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser arrangement snapshot is not supported.' } };
                return { ok: true, result: { arrangement: arrangement.data } };
            }
            if (id === 'ssnn_inspect') {
                if (!emptyInput.safeParse(args).success) {
                    return { ok: false, error: { code: 'invalid_input', message: 'This tool takes no arguments.' } };
                }
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.ssnn == null) return { ok: false, error: { code: 'ssnn_unavailable', message: 'This browser has not published readable SSNN preset settings.' } };
                const ssnn = ssnnSnapshotSchema.safeParse(snapshot.result.ssnn);
                if (!ssnn.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser SSNN snapshot is not supported.' } };
                return { ok: true, result: { ssnn: ssnn.data } };
            }
            if (id === 'voice_inspect') {
                if (!emptyInput.safeParse(args).success) {
                    return { ok: false, error: { code: 'invalid_input', message: 'This tool takes no arguments.' } };
                }
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.voice == null) return { ok: false, error: { code: 'voice_unavailable', message: 'This browser has not published readable Voice Lab settings.' } };
                const voice = voiceSnapshotSchema.safeParse(snapshot.result.voice);
                if (!voice.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser Voice Lab snapshot is not supported.' } };
                return { ok: true, result: { voice: voice.data } };
            }
            if (id === 'mixer_inspect') {
                if (!emptyInput.safeParse(args).success) return { ok: false, error: { code: 'invalid_input', message: 'This tool takes no arguments.' } };
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (snapshot.result.mixer == null) return { ok: false, error: { code: 'mixer_unavailable', message: 'This browser has not published readable mixer settings.' } };
                const mixer = mixerSnapshotSchema.safeParse(snapshot.result.mixer);
                if (!mixer.success) return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser mixer snapshot is not supported.' } };
                return { ok: true, result: { mixer: mixer.data } };
            }
            if (id === 'arrange_propose_edit' && allowDraft) {
                const checked = arrangeProposeInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply a valid versioned arrangement plan and an optional request ID.' } };
                return call('arrange-drafts', { ...checked.data, requestId: checked.data.requestId ?? randomUUID() });
            }
            if (id === 'garden_propose_patch' && allowDraft) {
                const checked = gardenProposeInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply a versioned Garden plan, the current track revision, and an optional request ID.' } };
                const built = buildStudioGardenPatch(checked.data.plan);
                if (!built.ok) return { ok: false, error: { code: 'invalid_garden_patch', message: built.message } };
                return call('drafts', {
                    trackId: built.plan.trackId, source: built.source, baseRevision: checked.data.baseRevision,
                    requestId: checked.data.requestId ?? randomUUID(),
                });
            }
            if (id === 'ssnn_propose_preset' && allowDraft) {
                const checked = ssnnProposeInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply a versioned SSNN factory preset or gene plan and an optional request ID.' } };
                return call('ssnn-drafts', { ...checked.data, requestId: checked.data.requestId ?? randomUUID() });
            }
            if (id === 'voice_propose_preset' && allowDraft) {
                const checked = voiceProposeInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply a valid versioned Voice Lab effects plan and an optional request ID.' } };
                return call('voice-drafts', { ...checked.data, requestId: checked.data.requestId ?? randomUUID() });
            }
            if (id === 'mixer_propose_edit' && allowDraft) {
                const checked = mixerProposeInput.safeParse(args);
                if (!checked.success) return { ok: false, error: { code: 'invalid_input', message: 'Supply a valid versioned mixer edit plan and an optional request ID.' } };
                return call('mixer-drafts', { ...checked.data, requestId: checked.data.requestId ?? randomUUID() });
            }
            if (!readToolIds.includes(id) && !pureToolIds.includes(id)) {
                return { ok: false, error: { code: 'unknown_tool', message: 'That tool is unavailable for a paired browser.' } };
            }
            const project = createStudioProject();
            if (readToolIds.includes(id)) {
                const snapshot = await call('project');
                if (!snapshot.ok) return snapshot;
                if (typeof snapshot.result.revision !== 'number' || !snapshot.result.tracks || typeof snapshot.result.tracks !== 'object') {
                    return { ok: false, error: { code: 'invalid_bridge_reply', message: 'The browser snapshot is unavailable.' } };
                }
                project.revision = snapshot.result.revision;
                project.tracks = snapshot.result.tracks as typeof project.tracks;
            }
            const result = dispatchStudioCommand(project, id, args);
            return result.ok ? {
                ok: true, result: { ...result.result, ...(id === 'studio_status' ? { mode: 'paired_loopback', canRequestDraft: allowDraft, browserApprovalRequired: true } : {}) },
            } : { ok: false, error: result.error };
        },
    };
}
