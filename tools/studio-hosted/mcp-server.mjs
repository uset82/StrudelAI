#!/usr/bin/env node
// MCP stdio server exposing the hosted Studio API (/api/studio/v1) to IDEs such as
// VS Code and Cursor. Zero runtime dependencies: it implements the MCP stdio
// framing (newline-delimited JSON-RPC 2.0) directly, so
// `node tools/studio-hosted/mcp-server.mjs` is all an IDE needs.
//
// Config: --base-url (required; https:// anywhere or loopback http://). Pairing is
// runtime-only: call hosted_pair_redeem with the one-use code from the browser
// studio. For tests, STUDIO_HOSTED_TOKEN + STUDIO_HOSTED_SESSION inject an existing
// pairing — there is deliberately no --token flag, because any process can read
// another process' command line; secrets only travel via environment variables.
// The client token lives in this process' memory and is never in any tool result.

import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { StudioHostedError, StudioHostedHttpClient } from './http-client.mjs';
import {
    API_PREFIX,
    DJ_ACTIONS,
    DJ_DECKS,
    LANES,
    MAX_SOURCE_CHARS,
    MULTI_TRACK_MAX,
    MULTI_TRACK_MIN,
    RANGE_OFFSET_MAX,
    RANGE_TEXT_MAX,
    TRACK_IDS,
} from './contract.mjs';

const SERVER_INFO = { name: 'strudel-studio-hosted', version: '0.3.0' };
const INSTRUCTIONS =
    'Pair first with hosted_pair_redeem using the one-use code shown by the browser studio; the token stays in this process. ' +
    'Then read the hosted project or propose single-track drafts for review. Proposing only stages a draft; the server has no applied status. ' +
    'hosted_request_status derives applied from the proposals recorded by THIS session plus the published revision and track: ' +
    'true only when the receipt is still open, the revision moved past baseRevision and the published track matches the proposed source; ' +
    'false when it clearly did not happen; null for requestIds this session never proposed. pending and staged never mean applied on their own. ' +
    'hosted_transport requires explicit perform permission and unlocked browser audio. ' +
    'hosted_lane_propose stages arrangement/ssnn/voice/mixer/dj plans for browser review; hosted_dj_read shows the shared DJ; ' +
    'hosted_dj_perform queues DJ play/transition/stop; hosted_multi_draft_propose stages two to five track replacements as one batch; ' +
    'hosted_range_draft_propose stages an exact [start, end) UTF-16 character range replacement on one track.';

const INPUT_SCHEMAS = {
    hosted_pair_redeem: {
        type: 'object',
        properties: {
            code: { type: 'string', pattern: '^[A-Za-z0-9_-]{24}$', description: 'One-use pairing code from the browser studio. Single-use: a retry fails with invalid_pair_code.' },
        },
        required: ['code'],
        additionalProperties: false,
    },
    hosted_project_read: { type: 'object', properties: {}, additionalProperties: false },
    hosted_bass_read: { type: 'object', properties: {}, additionalProperties: false },
    hosted_draft_propose: {
        type: 'object',
        properties: {
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Idempotency key. Retrying the same requestId with the same payload replays the receipt; a different payload fails with request_conflict.' },
            trackId: { type: 'string', enum: [...TRACK_IDS] },
            baseRevision: { type: 'integer', minimum: 0, description: 'Project revision the draft was written against. A stale value is rejected with revision_conflict.' },
            source: { type: 'string', maxLength: MAX_SOURCE_CHARS, description: 'Strudel source for the track.' },
        },
        required: ['requestId', 'trackId', 'baseRevision', 'source'],
        additionalProperties: false,
    },
    hosted_request_status: {
        type: 'object',
        properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
        required: ['requestId'],
        additionalProperties: false,
    },
    hosted_transport: {
        type: 'object',
        properties: {
            action: { type: 'string', enum: ['start', 'stop'], description: 'Transport action to queue for the paired browser.' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Identical retries replay the receipt; different content fails with request_conflict. Generated when omitted.' },
        },
        required: ['action'],
        additionalProperties: false,
    },
    hosted_command_status: {
        type: 'object',
        properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
        required: ['requestId'],
        additionalProperties: false,
    },
    hosted_lane_propose: {
        type: 'object',
        properties: {
            lane: { type: 'string', enum: [...LANES], description: 'Shared lane to stage a versioned plan for.' },
            plan: { type: 'object', description: 'Versioned lane plan (plan.version must be 1); shapes per lane are in HOSTED_V12_EXAMPLES.' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Identical retries replay the receipt; different content fails with request_conflict. Generated when omitted.' },
        },
        required: ['lane', 'plan'],
        additionalProperties: false,
    },
    hosted_dj_read: { type: 'object', properties: {}, additionalProperties: false },
    hosted_dj_propose_set: {
        type: 'object',
        properties: {
            plan: { type: 'object', description: 'DJ set plan matching djSetPlanSchema (version 1).' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Generated when omitted.' },
        },
        required: ['plan'],
        additionalProperties: false,
    },
    hosted_dj_perform: {
        type: 'object',
        properties: {
            action: { type: 'string', enum: [...DJ_ACTIONS], description: 'DJ action to queue for the paired browser.' },
            deck: { type: 'string', enum: [...DJ_DECKS], description: "Deck for action 'play'." },
            planRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: "Approved DJ plan requestId for action 'perform_transition'." },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Generated when omitted.' },
        },
        required: ['action'],
        additionalProperties: false,
    },
    hosted_multi_draft_propose: {
        type: 'object',
        properties: {
            baseRevision: { type: 'integer', minimum: 0, description: 'Tracks revision the batch was written against. A stale value fails with revision_conflict.' },
            edits: {
                type: 'array',
                minItems: MULTI_TRACK_MIN,
                maxItems: MULTI_TRACK_MAX,
                items: {
                    type: 'object',
                    properties: {
                        trackId: { type: 'string', enum: [...TRACK_IDS] },
                        source: { type: 'string', maxLength: MAX_SOURCE_CHARS, description: 'Strudel source for the whole track.' },
                    },
                    required: ['trackId', 'source'],
                    additionalProperties: false,
                },
                description: 'Two to five distinct whole-track replacements.',
            },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Generated when omitted.' },
        },
        required: ['baseRevision', 'edits'],
        additionalProperties: false,
    },
    hosted_range_draft_propose: {
        type: 'object',
        properties: {
            trackId: { type: 'string', enum: [...TRACK_IDS] },
            baseRevision: { type: 'integer', minimum: 0, description: 'Tracks revision the range edit was written against. A stale value fails with revision_conflict.' },
            start: { type: 'integer', minimum: 0, maximum: RANGE_OFFSET_MAX, description: 'Zero-based inclusive UTF-16 start offset into the exact track source.' },
            end: { type: 'integer', minimum: 0, maximum: RANGE_OFFSET_MAX, description: 'Zero-based exclusive UTF-16 end offset into the exact track source.' },
            expected: { type: 'string', maxLength: RANGE_TEXT_MAX, description: 'Exact text currently at [start, end); mismatch fails with range_conflict.' },
            replacement: { type: 'string', maxLength: RANGE_TEXT_MAX, description: 'Replacement text for [start, end). Empty string deletes.' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key. Generated when omitted.' },
        },
        required: ['trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement'],
        additionalProperties: false,
    },
    hosted_pair_request: {
        type: 'object',
        properties: {
            scopes: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string', enum: ['read', 'draft', 'perform', 'control'] } },
            performerMinutes: { type: 'integer', minimum: 5, maximum: 60 },
            clientLabel: { type: 'string', minLength: 1, maxLength: 80 },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            waitMs: { type: 'integer', minimum: 0, maximum: 25000 },
        },
        additionalProperties: false,
    },
    hosted_take_status: { type: 'object', properties: {}, additionalProperties: false },
    hosted_setlist_propose: {
        type: 'object',
        properties: {
            plan: { type: 'object', description: 'Version 1 setlist plan ({ version: 1, name, bpm?, endBar?, replacesRequestId?, cues: [...] }).' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        },
        required: ['plan'],
        additionalProperties: false,
    },
    hosted_cue_arm: {
        type: 'object',
        properties: {
            action: { type: 'string', enum: ['arm', 'cancel'] },
            timing: {
                type: 'object',
                properties: {
                    takeId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                    afterBar: { type: 'integer', minimum: 0 },
                    quantize: { type: 'string', enum: ['next_beat', 'next_bar', 'next_phrase'] },
                    beat: { type: 'number', minimum: 1, maximum: 8.75, multipleOf: 0.25 },
                    forBeats: { type: 'number', minimum: 0.25, maximum: 64, multipleOf: 0.25 },
                },
                required: ['takeId', 'afterBar', 'quantize'],
                additionalProperties: false,
            },
            ramps: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object' } },
            operations: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object' } },
            setlistRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            cueId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            draftRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            label: { type: 'string', minLength: 1, maxLength: 160 },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        },
        additionalProperties: false,
    },
    hosted_take_wait: {
        type: 'object',
        properties: {
            untilBar: { type: 'integer', minimum: 1, maximum: 4096 },
            untilCueId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            timeoutMs: { type: 'integer', minimum: 0, maximum: 25000 },
        },
        additionalProperties: false,
    },
    hosted_slot_fill: {
        type: 'object',
        properties: {
            setlistRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            slotId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            source: { type: 'string', minLength: 1, maxLength: MAX_SOURCE_CHARS },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        },
        required: ['setlistRequestId', 'slotId', 'source'],
        additionalProperties: false,
    },
    hosted_perform: {
        type: 'object',
        properties: {
            label: { type: 'string', minLength: 1, maxLength: 160 },
            timing: { type: 'object' },
            targetBar: { type: 'integer', minimum: 1, maximum: 4096 },
            beat: { type: 'number', minimum: 1, maximum: 8.75, multipleOf: 0.25 },
            forBeats: { type: 'number', minimum: 0.25, maximum: 64, multipleOf: 0.25 },
            source: { type: 'string', minLength: 1, maxLength: 32768 },
            edits: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object' } },
            operations: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object' } },
            ramps: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'object' } },
            bpm: { type: 'integer', minimum: 40, maximum: 240, description: 'New tempo. Inside a take it needs targetBar or timing.' },
            bpmBars: { type: 'number', minimum: 0.0625, maximum: 256, multipleOf: 0.0625, description: 'Bars over which the tempo glides to bpm. Without it the tempo jumps.' },
            rehearse: { type: 'boolean', const: true, description: 'Play the first four bars of source or edits into memory only. Nothing is armed or heard. The report is in rehearsals of hosted_take_status.' },
            anyway: { type: 'boolean', const: true, description: 'Arm the score even if its rehearsal finds a problem, for a drop that should be much louder.' },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        },
        additionalProperties: false,
    },
    hosted_take_control: {
        type: 'object',
        properties: {
            action: { type: 'string', enum: ['start', 'stop', 'save_loop', 'go_back'] },
            bars: { type: 'integer', minimum: 1, maximum: 4096 },
            tailSeconds: { type: 'number', minimum: 0, maximum: 60 },
            bpm: { type: 'integer', minimum: 40, maximum: 240 },
            checkTake: { type: 'boolean' },
            sections: { type: 'array', maxItems: 32, items: { type: 'object' } },
            requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
        },
        required: ['action'],
        additionalProperties: false,
    },
    hosted_help: { type: 'object', properties: {}, additionalProperties: false },
};

const TOOLS = [
    {
        name: 'hosted_pair_redeem',
        title: 'Pair with the hosted studio',
        description: 'Redeem the one-use pairing code from the browser studio. Returns sessionId, scopes and expiry; ' +
            'the client token is kept in this process memory and never shown. Further tools fail with not_paired before this.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_project_read',
        title: 'Read the hosted project',
        description: 'Read the paired session project: revision and the drums, bass, melody, voice and fx track sources (plain text). Read-only.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_bass_read',
        title: 'Read the bass track',
        description: 'Read the paired project revision and the bass track source. Read-only.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_draft_propose',
        title: 'Propose a track draft',
        description: 'Stage a single-track draft for review with requestId, trackId, baseRevision and source. ' +
            'Staging never applies the draft and never starts playback: pending and staged never mean applied on their own. ' +
            'Check application with hosted_request_status or by reading the project revision and track.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_request_status',
        title: 'Read a draft request status',
        description: 'Read a draft receipt and whether it has been applied. The server has no applied status: ' +
            'applied is derived from the proposal recorded by THIS session plus the published revision and track, ' +
            'and is null for requestIds this session never proposed. pending and staged never mean applied on their own; ' +
            'rejected and expired never apply.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_transport',
        title: 'Queue a short-lived transport command',
        description: 'Queue a short-lived start or stop command (v1.1 perform scope). Never modifies tracks or revision; ' +
            'browser audio must already be unlocked by the musician. It only runs after the browser acknowledges it.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_command_status',
        title: 'Read a transport command status',
        description: 'Read a perform command receipt (pending, scheduled, rejected, or expired). Read-only. ' +
            'scheduled means the browser accepted it; rejected and expired never run.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_lane_propose',
        title: 'Propose a shared-lane plan',
        description: 'Stage a versioned plan for one shared lane (arrangement, ssnn, voice, mixer or dj) for browser review. ' +
            'Never applies or plays it, and never starts audio. The browser must share that lane or the reply is the lane_unavailable code. ' +
            'A stale plan.baseRevision fails with revision_conflict; only one request may be pending per session.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_read',
        title: 'Read the shared DJ state',
        description: 'Read the paired project DJ snapshot: djRevision, decks A/B (assetId, playing, bpm, bpmSource), crossfader and automation. ' +
            'Read-only. Fails with dj_not_shared until the musician shares the DJ lane.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_dj_propose_set',
        title: 'Propose a DJ set plan',
        description: 'Stage a DJ set plan (bundled demo tracks for decks A/B and transition) for musician review (draft scope). ' +
            'Requires the browser to share the DJ lane; staging never decodes or starts playback automatically.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_perform',
        title: 'Queue a DJ transport command',
        description: 'Queue a short-lived DJ command: play deck A/B, perform the approved transition (planRequestId), or stop. ' +
            'Requires perform scope and unlocked browser audio; the browser executes only accepted commands and reports completed or cancelled later.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_multi_draft_propose',
        title: 'Propose a multi-track draft',
        description: 'Stage two to five distinct whole-track replacements at one baseRevision for review. ' +
            'The browser applies them as one revision and undoes them as one batch; a rejection names the failing track in diagnostics. ' +
            'Never applies or plays automatically.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_range_draft_propose',
        title: 'Propose a track character-range draft',
        description: 'Stage a [start, end) UTF-16 character range replacement on one track at baseRevision for review. ' +
            'expected must equal the exact slice read from the track; the browser rechecks the selection before staging and applies or undoes it as one revision. ' +
            'Never applies or plays automatically.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_pair_request',
        title: 'Request browser-approved IDE pairing',
        description: 'Ask the open browser studio to approve an IDE connection by confirming a short 3-word phrase. ' +
            'No secret crosses chat or the terminal. Never grants control scope. Pass requestId to poll and finish pairing once approved.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_status',
        title: 'Read live take status and meters',
        description: 'Read live take bar, phrase, section, next armed cues, recent ledger entries, and peak/RMS meter levels (dBFS). Read-only.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_setlist_propose',
        title: 'Propose a full live setlist for musician approval',
        description: 'Stage a setlist of bar-timed cues (scores, ramps, mixer moves, gates) for one-click musician approval in the Code view (draft scope). ' +
            'Updates during a running take may change only cues that have not fired and require re-approval.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_cue_arm',
        title: 'Arm or cancel a timed live cue',
        description: 'Arm a bar- or phrase-quantized cue (from an approved setlist or reviewed draft) under explicit perform scope (never control). ' +
            'Arm at least 2 phrases (16 bars) ahead; acks transition armed (targetBar) -> applied (actualBar).',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_wait',
        title: 'Long-poll live take status until a bar or cue settles',
        description: 'Wait up to timeoutMs (<= 25000) until take.bar >= untilBar, untilCueId settles, or the take ends. Read scope.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_slot_fill',
        title: 'Fill a pre-approved co-pilot setlist slot',
        description: 'Fill a pre-approved co-pilot slot cue from an approved setlist (perform scope). Validated and armed automatically for the slot bar.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_perform',
        title: 'Perform a live edit or mixer move in opt-in Performer mode',
        description: 'Requires active opt-in Performer mode (control scope). Schedules bar- or phrase-locked edits, mixer ops, or ramps under guardrails.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_control',
        title: 'Start or stop a live take, or go back to the safe loop',
        description: 'Requires active opt-in Performer mode (control scope). Starts or stops a live take on the studio clock. save_loop keeps what plays now, with the mixer, as the safe loop. go_back brings it back on the next bar when something went wrong.',
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_help',
        title: 'Inspect hosted studio MCP version, tools, scopes, limits, and pairing state',
        description: 'Returns server version, tools with scopes, rate caps, pollAfterMs defaults, and current pairing state.',
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
];

function toolPayload(error) {
    if (error instanceof StudioHostedError) {
        const { code, message, details } = error;
        return { ok: false, error: { code, message, ...details } };
    }
    return { ok: false, error: { code: 'internal_error', message: error?.message ?? 'Unexpected failure.' } };
}

async function main() {
    if (process.argv.slice(2).some((arg) => arg === '--token' || arg.startsWith('--token='))) {
        process.stderr.write(
            'strudel-studio-hosted MCP no longer accepts --token: command-line arguments are visible to every process on the machine. ' +
            'Set the STUDIO_HOSTED_TOKEN environment variable instead (tests), or pair at runtime with hosted_pair_redeem.\n',
        );
        process.exit(2);
    }
    const { values } = parseArgs({
        options: {
            'base-url': { type: 'string' },
            session: { type: 'string' },
        },
        strict: false,
    });
    const baseUrl = values['base-url'] || process.env.STUDIO_HOSTED_BASE_URL || undefined;
    const session = values.session || process.env.STUDIO_HOSTED_SESSION || undefined;
    const token = process.env.STUDIO_HOSTED_TOKEN || undefined;
    if (!baseUrl) {
        process.stderr.write('strudel-studio-hosted MCP is missing required config: STUDIO_HOSTED_BASE_URL (or --base-url)\n');
        process.exit(2);
    }

    let client;
    try {
        client = new StudioHostedHttpClient({ baseUrl, session, token });
    } catch (error) {
        process.stderr.write(`${error?.message ?? 'Invalid strudel-studio-hosted MCP configuration.'}\n`);
        process.exit(2);
    }
    const handlers = {
        hosted_pair_redeem: (args) => client.redeem(args?.code),
        hosted_project_read: () => client.getProject(),
        hosted_bass_read: () => client.getBass(),
        hosted_draft_propose: (args) => client.proposeDraft(args ?? {}),
        hosted_request_status: (args) => client.isApplied(args?.requestId),
        hosted_transport: (args) => client.requestTransport({
            action: args?.action,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_command_status: (args) => client.getCommandStatus(args?.requestId),
        hosted_lane_propose: (args) => client.proposeLane({
            lane: args?.lane,
            plan: args?.plan,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_dj_read: () => client.getDj(),
        hosted_dj_propose_set: (args) => client.proposeDjSet({
            plan: args?.plan,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_dj_perform: (args) => client.performDj({
            action: args?.action,
            deck: args?.deck,
            planRequestId: args?.planRequestId,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_multi_draft_propose: (args) => client.proposeMultiDraft({
            requestId: args?.requestId ?? randomUUID(),
            baseRevision: args?.baseRevision,
            edits: args?.edits,
        }),
        hosted_range_draft_propose: (args) => client.proposeRangeDraft({
            requestId: args?.requestId ?? randomUUID(),
            trackId: args?.trackId,
            baseRevision: args?.baseRevision,
            start: args?.start,
            end: args?.end,
            expected: args?.expected,
            replacement: args?.replacement,
        }),
        hosted_pair_request: (args) => client.requestPairing(args ?? {}),
        hosted_take_status: () => client.getTakeStatus(),
        hosted_setlist_propose: (args) => client.proposeSetlist({
            plan: args?.plan,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_cue_arm: (args) => client.armCue({
            action: args?.action,
            timing: args?.timing,
            ramps: args?.ramps,
            operations: args?.operations,
            setlistRequestId: args?.setlistRequestId,
            cueId: args?.cueId,
            draftRequestId: args?.draftRequestId,
            label: args?.label,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_take_wait: (args) => client.waitTakeStatus(args ?? {}),
        hosted_slot_fill: (args) => client.fillSlot({
            setlistRequestId: args?.setlistRequestId,
            slotId: args?.slotId,
            source: args?.source,
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_perform: (args) => client.perform({
            ...(args ?? {}),
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_take_control: (args) => client.takeControl({
            ...(args ?? {}),
            requestId: args?.requestId ?? randomUUID(),
        }),
        hosted_help: () => ({
            ...client.help(),
            tools: TOOLS.map((t) => ({ name: t.name, title: t.title })),
        }),
    };

    const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
    const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
    const replyError = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

    // ── MCP v1.4 (DS-W2): remote MCP proxy mode ────────────────────────────────────────────
    // When the hosted server exposes /api/studio/v1/mcp (the real server), the stdio bridge
    // proxies JSON-RPC to that endpoint so EVERY tool (hosted_studio_hud, hosted_crate_browse,
    // hosted_deck_perform, hosted_cue_preview, hosted_bundle_schedule, hosted_cue_replace/cancel,
    // plus all v1 tools) behaves identically to a direct HTTP MCP client. The MCP session id stays
    // in this process's memory and is never printed or written to disk. If the endpoint is not
    // available (legacy mock server / REST-only fixture), the original REST client mode below is
    // used unchanged.
    const rawOrigin = baseUrl.trim().replace(/\/+$/, '');
    const serverOrigin = rawOrigin.endsWith(API_PREFIX) ? rawOrigin.slice(0, -API_PREFIX.length) : rawOrigin;
    const mcpEndpoint = `${serverOrigin}${API_PREFIX}/mcp`;
    let remoteSessionId = null;
    let remoteEnabled = false;
    let remoteInitResult = null;
    let remoteRpcId = 900000;
    const DEFAULT_INIT_PARAMS = {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'strudel-studio-hosted-stdio', version: '1.4.0' },
    };
    const remotePost = async (method, params, withId) => {
        const headers = { 'content-type': 'application/json' };
        if (remoteSessionId) headers['mcp-session-id'] = remoteSessionId;
        const response = await fetch(mcpEndpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ jsonrpc: '2.0', ...(withId ? { id: `stdio-proxy-${remoteRpcId++}` } : {}), method, ...(params !== undefined ? { params } : {}) }),
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(30_000),
        });
        const sid = response.headers.get('mcp-session-id');
        if (sid) remoteSessionId = sid;
        let json = null;
        try { json = JSON.parse(await response.text()); } catch { /* not JSON */ }
        return { status: response.status, ok: response.ok, json };
    };
    const tryRemoteMode = async (initParams) => {
        try {
            const result = await remotePost('initialize', initParams ?? DEFAULT_INIT_PARAMS, true);
            if (result.ok && result.json?.result && remoteSessionId) {
                remoteEnabled = true;
                remoteInitResult = result.json.result;
                return true;
            }
        } catch { /* fall through to REST mode */ }
        remoteSessionId = null;
        remoteEnabled = false;
        return false;
    };
    const forwardToRemote = async (message, allowRetry = true) => {
        try {
            const { status, json } = await remotePost(message.method, message.params, true);
            if (status === 404 && allowRetry) {
                remoteSessionId = null;
                if (await tryRemoteMode(DEFAULT_INIT_PARAMS)) return await forwardToRemote(message, false);
            }
            if (json?.error) return replyError(message.id, json.error.code ?? -32603, json.error.message ?? 'Remote MCP error.');
            if (json?.result !== undefined) return reply(message.id, json.result);
            return replyError(message.id, -32603, `Remote MCP HTTP ${status} returned no JSON-RPC result.`);
        } catch (error) {
            return replyError(message.id, -32603, error?.message ?? 'Remote MCP request failed.');
        }
    };
    const PROXY_METHODS = new Set(['ping', 'resources/list', 'resources/read', 'prompts/list', 'prompts/get', 'tools/list', 'tools/call']);

    const handleLocalMessage = (message) => {
        switch (message.method) {
            case 'initialize':
                return reply(message.id, {
                    protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
                    capabilities: { tools: {}, resources: {}, prompts: {} },
                    serverInfo: SERVER_INFO,
                    instructions: INSTRUCTIONS,
                });
            case 'ping':
                return reply(message.id, {});
            case 'resources/list':
                return reply(message.id, {
                    resources: [
                        { uri: 'studio://playbook', name: 'Live DJ Playbook', mimeType: 'text/markdown' },
                        { uri: 'studio://hooks', name: 'Studio DOM Hooks', mimeType: 'text/markdown' },
                        { uri: 'studio://bench', name: 'Live DJ Bench Spec', mimeType: 'text/markdown' },
                    ],
                });
            case 'resources/read': {
                const uri = message.params?.uri;
                const map = {
                    'studio://playbook': '# StrudelAI Live DJ Playbook\nArm >= 2 phrases ahead, use hosted_take_wait, keep window visible, approvals are human.',
                    'studio://hooks': '# Studio DOM Hooks\ndata-live-*, data-setlist-*, data-code-draft-*, data-code-*, data-ide-pair-*, data-performer-*.',
                    'studio://bench': '# Live DJ Bench\nTasks: sunrise-64, drop-swap-32, copilot-duel-48, recovery-32, hidden-tab-32, performer-64.',
                };
                if (!map[uri]) return replyError(message.id, -32602, `Unknown resource: ${uri}`);
                return reply(message.id, { contents: [{ uri, mimeType: 'text/markdown', text: map[uri] }] });
            }
            case 'prompts/list':
                return reply(message.id, {
                    prompts: [
                        { name: 'perform_setlist', description: 'Perform a bar-locked live setlist.' },
                        { name: 'copilot_answer', description: 'Write a key-accurate co-pilot answer.' },
                    ],
                });
            case 'prompts/get': {
                const name = message.params?.name;
                if (name !== 'perform_setlist' && name !== 'copilot_answer') {
                    return replyError(message.id, -32602, `Unknown prompt: ${name}`);
                }
                return reply(message.id, {
                    description: name,
                    messages: [{ role: 'user', content: { type: 'text', text: `Run ${name} using hosted_help and studio://playbook.` } }],
                });
            }
            case 'tools/list':
                return reply(message.id, { tools: TOOLS.map(({ name, title, description, annotations }) => ({ name, title, description, inputSchema: INPUT_SCHEMAS[name], annotations })) });
            case 'tools/call': {
                const { name, arguments: args } = message.params ?? {};
                const handler = handlers[name];
                if (!handler) return replyError(message.id, -32602, `Unknown tool: ${name}`);
                void (async () => {
                    try {
                        const result = await handler(args);
                        reply(message.id, {
                            content: [{ type: 'text', text: JSON.stringify(result) }],
                            structuredContent: result,
                            isError: false,
                        });
                    } catch (error) {
                        const payload = toolPayload(error);
                        reply(message.id, {
                            content: [{ type: 'text', text: JSON.stringify(payload) }],
                            structuredContent: payload,
                            isError: true,
                        });
                    }
                })();
                return undefined;
            }
            default:
                return replyError(message.id, -32601, `Method not found: ${message.method}`);
        }
    };

    createInterface({ input: process.stdin, terminal: false }).on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let message;
        try {
            message = JSON.parse(trimmed);
        } catch {
            return replyError(null, -32700, 'Invalid JSON.');
        }
        if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
            return message?.id != null ? replyError(message.id, -32600, 'Invalid request.') : undefined;
        }
        // Notifications carry no id and never get a reply.
        if (message.id == null) {
            if (remoteEnabled) void remotePost(message.method, message.params, false).catch(() => {});
            return undefined;
        }
        void (async () => {
            if (message.method === 'initialize') {
                if (await tryRemoteMode(message.params)) return reply(message.id, remoteInitResult);
                return handleLocalMessage(message);
            }
            if (remoteEnabled && PROXY_METHODS.has(message.method)) return await forwardToRemote(message);
            return handleLocalMessage(message);
        })();
        return undefined;
    }).on('close', () => process.exit(0));
}
main().catch((error) => {
    process.stderr.write(`${error?.message ?? 'strudel-studio-hosted MCP failed to start.'}\n`);
    process.exit(2);
});
