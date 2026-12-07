import { STUDIO_TRACKS } from '../commands';
import {
    HOSTED_LANES,
    HOSTED_MULTI_TRACK_MAX,
    HOSTED_MULTI_TRACK_MIN,
    HOSTED_RANGE_OFFSET_MAX,
    HOSTED_RANGE_TEXT_MAX,
    type HostedDiagnostic,
} from '../hostedLanes';
import type { HostedCallContext, HostedPairingService } from './service';
import { HostedPairingError } from './types';

export const MCP_SESSION_ID_HEADER = 'mcp-session-id' as const;
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05',
] as const;

const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';

export const HOSTED_MCP_SERVER_INFO = Object.freeze({
    name: 'strudel-studio-hosted',
    version: '0.2.0',
});

export const HOSTED_MCP_INSTRUCTIONS =
    'Pair first with hosted_pair_request (browser-approved phrase, no secret crosses chat) or hosted_pair_redeem (one-use code shown by the browser studio); the client token never leaves the server. ' +
    'Then read the hosted project (including any shared arrangement, ssnn, voice, mixer or dj lanes), read live take status via hosted_take_status, or propose track, multi-track, character-range, lane, or setlist drafts for review. ' +
    'Proposing only stages a draft; the server has no applied status. ' +
    'hosted_request_status derives applied from track and range proposals recorded by THIS MCP session (plus multi-track batches) and the published revision and track: ' +
    'true only when the receipt is still open, the revision moved past baseRevision and the published track matches the proposed source; ' +
    'false when it clearly did not happen; null for lane plans or requestIds this session never proposed. ' +
    'hosted_transport, hosted_dj_perform, and hosted_cue_arm require explicit perform permission and unlocked browser audio. ' +
    'Latency rule: arm timed cues at least 2 phrases (16 bars) ahead; timed cues run only from a musician-approved setlist or reviewed draft.';

export interface HostedMcpToolDefinition {
    name: string;
    title: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: { readOnlyHint: boolean; openWorldHint: boolean };
}

export const HOSTED_MCP_TOOLS: readonly HostedMcpToolDefinition[] = Object.freeze([
    {
        name: 'hosted_pair_redeem',
        title: 'Pair with the hosted studio',
        description:
            'Redeem the one-use pairing code from the browser studio. Returns sessionId, scopes and expiry; ' +
            'the IDE bearer token stays inside the server and is never exposed. Further tools fail with not_paired before this.',
        inputSchema: {
            type: 'object',
            properties: {
                code: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{24}$',
                    description: 'One-use pairing code from the browser studio. Single-use: a retry fails with invalid_pair_code.',
                },
            },
            required: ['code'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_project_read',
        title: 'Read the hosted project',
        description:
            'Read the paired session project: revision and the drums, bass, melody, voice and fx track sources (plain text). Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_bass_read',
        title: 'Read the bass track',
        description: 'Read the paired project revision and the bass track source. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_draft_propose',
        title: 'Propose a track draft',
        description:
            'Stage a single-track draft for review with requestId, trackId, baseRevision and source. ' +
            'Staging never applies the draft and never starts playback: pending and staged never mean applied on their own.',
        inputSchema: {
            type: 'object',
            properties: {
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Idempotency key. Retrying with identical content replays the receipt; differing content fails with request_conflict.',
                },
                trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Project revision the draft was written against. Stale values fail with revision_conflict.',
                },
                source: { type: 'string', maxLength: 4096, description: 'Strudel source for the track.' },
            },
            required: ['requestId', 'trackId', 'baseRevision', 'source'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_request_status',
        title: 'Read a draft request status',
        description:
            'Read a draft receipt and whether it has been applied. The server has no applied status: ' +
            'applied is derived from the proposal recorded by THIS MCP session plus the published revision and track, ' +
            'and is null for requestIds this session never proposed.',
        inputSchema: {
            type: 'object',
            properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_transport',
        title: 'Queue a short-lived transport command',
        description:
            'Queue a short-lived start or stop command (v1.1 perform scope). Never modifies tracks or revision; ' +
            'browser audio must already be unlocked by the musician.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['start', 'stop'] },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_command_status',
        title: 'Read a perform command status',
        description:
            'Read a perform command receipt (pending, scheduled, rejected, expired, completed, or cancelled). Read-only.',
        inputSchema: {
            type: 'object',
            properties: { requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' } },
            required: ['requestId'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_lane_propose',
        title: 'Propose a lane plan draft',
        description:
            'Stage a structured lane draft (arrangement, ssnn, voice, mixer, or dj) for musician review (draft scope). ' +
            'Requires the browser to share that lane; staging never applies the plan automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                lane: { type: 'string', enum: [...HOSTED_LANES] },
                plan: { type: 'object', description: 'Structured plan matching the v1.2 schema for the selected lane.' },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['lane', 'plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_read',
        title: 'Read the shared DJ state',
        description:
            'Read the shared DJ snapshot (djRevision, decks A/B, crossfader, automation). ' +
            'Fails with dj_unavailable when the browser is not sharing the DJ lane. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_dj_propose_set',
        title: 'Propose a DJ set plan',
        description:
            'Stage a DJ set plan (bundled demo tracks for decks A/B and transition) for musician review (draft scope). ' +
            'Requires the browser to share the DJ lane; staging never decodes or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                plan: { type: 'object', description: 'DJ set plan matching djSetPlanSchema.' },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_dj_perform',
        title: 'Queue a short-lived DJ perform command',
        description:
            'Queue a short-lived DJ command (play with deck A/B, perform_transition with planRequestId, or stop) under explicit perform scope. ' +
            'Check completion or cancellation of perform_transition with hosted_command_status.',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['play', 'perform_transition', 'stop'] },
                deck: { type: 'string', enum: ['A', 'B'], description: 'Required when action is play.' },
                planRequestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Required when action is perform_transition.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['action'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_multi_draft_propose',
        title: 'Propose a multi-track draft',
        description:
            'Stage a multi-track batch (2 to 5 distinct tracks) at one baseRevision for musician review (draft scope). ' +
            'Validates every track source; staging never applies the batch or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Tracks revision the multi-track batch was written against. Stale values fail with revision_conflict.',
                },
                edits: {
                    type: 'array',
                    minItems: HOSTED_MULTI_TRACK_MIN,
                    maxItems: HOSTED_MULTI_TRACK_MAX,
                    items: {
                        type: 'object',
                        properties: {
                            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                            source: { type: 'string', maxLength: 4096, description: 'Strudel source for the track.' },
                        },
                        required: ['trackId', 'source'],
                        additionalProperties: false,
                    },
                    description: 'Two to five distinct whole-track replacements reviewed and applied as one revision.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['baseRevision', 'edits'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_range_draft_propose',
        title: 'Propose a track character-range draft',
        description:
            'Stage a [start, end) UTF-16 character range replacement on one track at baseRevision for musician review (draft scope). ' +
            'expected must equal the exact slice of the track; staging never applies the edit or starts playback automatically.',
        inputSchema: {
            type: 'object',
            properties: {
                trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                baseRevision: {
                    type: 'integer',
                    minimum: 0,
                    description: 'Tracks revision the range edit was written against. Stale values fail with revision_conflict.',
                },
                start: {
                    type: 'integer',
                    minimum: 0,
                    maximum: HOSTED_RANGE_OFFSET_MAX,
                    description: 'Zero-based inclusive UTF-16 start offset into the exact track source.',
                },
                end: {
                    type: 'integer',
                    minimum: 0,
                    maximum: HOSTED_RANGE_OFFSET_MAX,
                    description: 'Zero-based exclusive UTF-16 end offset into the exact track source.',
                },
                expected: {
                    type: 'string',
                    maxLength: HOSTED_RANGE_TEXT_MAX,
                    description: 'Exact text currently at [start, end); mismatch fails with range_conflict.',
                },
                replacement: {
                    type: 'string',
                    maxLength: HOSTED_RANGE_TEXT_MAX,
                    description: 'Replacement text for [start, end). Empty string deletes.',
                },
                requestId: {
                    type: 'string',
                    pattern: '^[A-Za-z0-9_-]{1,80}$',
                    description: 'Optional idempotency key. Generated automatically when omitted.',
                },
            },
            required: ['trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_pair_request',
        title: 'Request browser-approved IDE pairing',
        description:
            'Ask the open browser studio to approve an IDE connection by confirming a short 3-word phrase. ' +
            'No secret crosses chat or the terminal. Never grants control scope. Pass requestId to poll approval status.',
        inputSchema: {
            type: 'object',
            properties: {
                scopes: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 3,
                    items: { type: 'string', enum: ['read', 'draft', 'perform'] },
                    description: 'Requested scopes (subset of read, draft, perform; never control). Defaults to ["read","draft","perform"].',
                },
                clientLabel: { type: 'string', minLength: 1, maxLength: 80, description: 'Optional IDE client label shown in the approval banner.' },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional request ID to create or poll status.' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_take_status',
        title: 'Read live take status and meters',
        description:
            'Read live take bar, phrase, section, next armed cues, recent ledger entries, and peak/RMS meter levels (dBFS) from studioMeter. Read-only.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
        name: 'hosted_setlist_propose',
        title: 'Propose a full live setlist for musician approval',
        description:
            'Stage a setlist of bar-timed cues (scores, ramps, mixer moves, gates) for one-click musician approval in the Code view (draft scope). ' +
            'Updates during a running take may change only cues that have not fired and require re-approval.',
        inputSchema: {
            type: 'object',
            properties: {
                plan: { type: 'object', description: 'Version 1 setlist plan ({ version: 1, name, bpm?, endBar?, replacesRequestId?, cues: [...] }).' },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$', description: 'Optional idempotency key.' },
            },
            required: ['plan'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
    {
        name: 'hosted_cue_arm',
        title: 'Arm or cancel a timed live cue',
        description:
            'Arm a bar- or phrase-quantized cue (score snapshot from an approved setlist, reviewed draft, or timed mixer/ramp move) under explicit perform scope (never control). ' +
            'Arm at least 2 phrases (16 bars) ahead; acks transition armed (with targetBar) -> applied (with actualBar).',
        inputSchema: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: ['arm', 'cancel'], description: 'Defaults to arm.' },
                timing: {
                    type: 'object',
                    properties: {
                        takeId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                        afterBar: { type: 'integer', minimum: 0 },
                        quantize: { type: 'string', enum: ['next_bar', 'next_phrase'] },
                    },
                    required: ['takeId', 'afterBar', 'quantize'],
                    additionalProperties: false,
                },
                ramps: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: {
                        type: 'object',
                        properties: {
                            trackId: { type: 'string', enum: [...STUDIO_TRACKS] },
                            from: { type: 'number', minimum: 0, maximum: 1 },
                            durationBars: { type: 'integer', minimum: 1, maximum: 256 },
                        },
                        required: ['trackId', 'from', 'durationBars'],
                        additionalProperties: false,
                    },
                },
                operations: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: { type: 'object', description: 'Mixer operation: set_gain, set_mute, or set_solo.' },
                },
                setlistRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                cueId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                draftRequestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
                label: { type: 'string', minLength: 1, maxLength: 160 },
                requestId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, openWorldHint: false },
    },
]);

interface JsonRpcRequestObject {
    jsonrpc: '2.0';
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
}

type JsonRpcResponseObject =
    | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
    | { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } };

function mcpSecurityHeaders(extra?: Record<string, string>): Headers {
    return new Headers({
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        Vary: 'Origin',
        ...extra,
    });
}

function jsonRpcHttpResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: mcpSecurityHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            ...extraHeaders,
        }),
    });
}

function emptyHttpResponse(status: number, extraHeaders?: Record<string, string>): Response {
    return new Response(null, {
        status,
        headers: mcpSecurityHeaders(extraHeaders),
    });
}

function negotiateProtocolVersion(requested: unknown): string {
    if (
        typeof requested === 'string' &&
        (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ) {
        return requested;
    }
    return DEFAULT_MCP_PROTOCOL_VERSION;
}

function formatToolSuccess(id: string | number | null, output: Record<string, unknown>): JsonRpcResponseObject {
    return {
        jsonrpc: '2.0',
        id,
        result: {
            content: [{ type: 'text', text: JSON.stringify(output) }],
            structuredContent: output,
            isError: false,
        },
    };
}

function formatToolError(
    id: string | number | null,
    code: string,
    message: string,
    diagnostics?: HostedDiagnostic[],
): JsonRpcResponseObject {
    const payload = { ok: false, error: { code, message, ...(diagnostics ? { diagnostics } : {}) } };
    return {
        jsonrpc: '2.0',
        id,
        result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
            isError: true,
        },
    };
}

function isJsonRpcMessageObject(candidate: unknown): candidate is JsonRpcRequestObject {
    return (
        typeof candidate === 'object' &&
        candidate !== null &&
        !Array.isArray(candidate) &&
        (candidate as { jsonrpc?: unknown }).jsonrpc === '2.0'
    );
}

async function dispatchHostedMcpTool(
    service: HostedPairingService,
    mcpSessionId: string,
    toolName: string,
    rawArgs: unknown,
    context?: HostedCallContext,
): Promise<Record<string, unknown>> {
    const args =
        rawArgs === undefined ? {} : typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs) ? rawArgs : null;
    if (args === null) {
        throw new HostedPairingError('invalid_input', 'Tool arguments must be a JSON object.', 400);
    }

    switch (toolName) {
        case 'hosted_pair_redeem':
            return (await service.mcpRedeemPairing(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_project_read':
            return (await service.mcpGetProject(mcpSessionId, context)) as unknown as Record<string, unknown>;
        case 'hosted_bass_read': {
            const project = await service.mcpGetProject(mcpSessionId, context);
            const source = project.tracks.bass;
            if (typeof source !== 'string' || source.length === 0) {
                throw new HostedPairingError('track_missing', 'The hosted project has no bass track.', 404);
            }
            return { revision: project.revision, trackId: 'bass', source };
        }
        case 'hosted_draft_propose':
            return (await service.mcpProposeDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_request_status':
            return await service.mcpGetRequestStatus(mcpSessionId, (args as { requestId?: unknown }).requestId, context);
        case 'hosted_transport':
            return (await service.mcpSubmitTransport(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_command_status':
            return (await service.mcpGetCommandStatus(
                mcpSessionId,
                (args as { requestId?: unknown }).requestId,
                context,
            )) as unknown as Record<string, unknown>;
        case 'hosted_lane_propose':
            return (await service.mcpProposeLaneDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_dj_read': {
            if (Object.keys(args).length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            const project = await service.mcpGetProject(mcpSessionId, context);
            if (!project.dj) {
                throw new HostedPairingError(
                    'dj_unavailable',
                    'The browser is not sharing the dj lane in this session.',
                    409,
                );
            }
            return structuredClone(project.dj) as unknown as Record<string, unknown>;
        }
        case 'hosted_dj_propose_set': {
            const candidate = args as Record<string, unknown>;
            const unknownKeys = Object.keys(candidate).filter((k) => k !== 'plan' && k !== 'requestId');
            if (unknownKeys.length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            return (await service.mcpProposeLaneDraft(
                mcpSessionId,
                {
                    lane: 'dj',
                    plan: candidate.plan,
                    ...(candidate.requestId !== undefined ? { requestId: candidate.requestId } : {}),
                },
                context,
            )) as unknown as Record<string, unknown>;
        }
        case 'hosted_dj_perform':
            return (await service.mcpSubmitDjCommand(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_multi_draft_propose':
            return (await service.mcpProposeMultiTrackDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_range_draft_propose':
            return (await service.mcpProposeRangeDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_pair_request':
            return (await service.mcpRequestPairing(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_take_status': {
            if (Object.keys(args).length > 0) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            return (await service.mcpGetTakeStatus(mcpSessionId, context)) as unknown as Record<string, unknown>;
        }
        case 'hosted_setlist_propose':
            return (await service.mcpProposeSetlistDraft(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        case 'hosted_cue_arm':
            return (await service.mcpSubmitCueCommand(mcpSessionId, args, context)) as unknown as Record<string, unknown>;
        default:
            throw new HostedPairingError('unknown_tool', `Unknown tool: ${toolName}`, 400);
    }
}

/**
 * Handle Streamable HTTP MCP requests (`POST`, `GET`, `DELETE`) on `/api/studio/v1/mcp`
 * with JSON-only responses, zero SSE streams, and zero in-memory session state.
 */
export async function handleHostedMcpHttpRequest(
    request: Request,
    service: HostedPairingService,
    options: {
        readBody: (req: Request) => Promise<{ ok: true; value: unknown } | { ok: false; error: HostedPairingError }>;
        context?: HostedCallContext;
    },
): Promise<Response> {
    const method = request.method.toUpperCase();
    const sessionHeader = request.headers.get(MCP_SESSION_ID_HEADER);

    // 1. Standalone SSE stream (`GET`) is intentionally unsupported in stateless serverless JSON mode.
    if (method === 'GET') {
        return jsonRpcHttpResponse(
            405,
            { ok: false, error: { code: 'method_not_allowed', message: 'SSE streaming is not enabled on hosted MCP.' } },
            { Allow: 'POST, DELETE' },
        );
    }

    // 2. Explicit client session termination (`DELETE` with `Mcp-Session-Id`).
    if (method === 'DELETE') {
        await request.body?.cancel().catch(() => {});
        if (!sessionHeader) {
            return jsonRpcHttpResponse(400, {
                ok: false,
                error: { code: 'invalid_input', message: 'Missing Mcp-Session-Id header.' },
            });
        }
        await service.terminateMcpSession(sessionHeader, options.context);
        return emptyHttpResponse(204);
    }

    if (method !== 'POST') {
        return jsonRpcHttpResponse(
            405,
            { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed for hosted MCP.' } },
            { Allow: 'POST, DELETE' },
        );
    }

    const parsedBody = await options.readBody(request);
    if (!parsedBody.ok) {
        if (parsedBody.error.code === 'invalid_json') {
            return jsonRpcHttpResponse(400, {
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON.' },
            });
        }
        throw parsedBody.error;
    }

    const rawPayload = parsedBody.value;
    const isBatch = Array.isArray(rawPayload);
    const items = isBatch ? rawPayload : [rawPayload];
    if (items.length === 0 || items.length > 16) {
        return jsonRpcHttpResponse(400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC request batch.' },
        });
    }

    // Handle initial `initialize` handshake (single message without existing Mcp-Session-Id).
    if (
        !isBatch &&
        isJsonRpcMessageObject(items[0]) &&
        items[0].method === 'initialize' &&
        items[0].id !== undefined
    ) {
        if (sessionHeader) {
            return jsonRpcHttpResponse(400, {
                jsonrpc: '2.0',
                id: items[0].id ?? null,
                error: { code: -32600, message: 'Session is already initialized.' },
            });
        }
        const { mcpSessionId } = await service.initializeMcpSession(options.context);
        const protocolVersion = negotiateProtocolVersion(items[0].params?.protocolVersion);
        const responseBody: JsonRpcResponseObject = {
            jsonrpc: '2.0',
            id: items[0].id ?? null,
            result: {
                protocolVersion,
                capabilities: { tools: {} },
                serverInfo: HOSTED_MCP_SERVER_INFO,
                instructions: HOSTED_MCP_INSTRUCTIONS,
            },
        };
        return jsonRpcHttpResponse(200, responseBody, { [MCP_SESSION_ID_HEADER]: mcpSessionId });
    }

    if (!sessionHeader) {
        return jsonRpcHttpResponse(400, {
            jsonrpc: '2.0',
            id: isJsonRpcMessageObject(items[0]) ? (items[0].id ?? null) : null,
            error: { code: -32600, message: 'Missing Mcp-Session-Id header. Call initialize first.' },
        });
    }

    const responses: JsonRpcResponseObject[] = [];
    let validatedProtocolSession = false;
    const ensureProtocolSession = async () => {
        if (!validatedProtocolSession) {
            await service.resolveMcpSession(sessionHeader, options.context, 'protocol');
            validatedProtocolSession = true;
        }
    };

    for (const item of items) {
        if (!isJsonRpcMessageObject(item)) {
            responses.push({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid JSON-RPC message.' },
            });
            continue;
        }

        // JSON-RPC notifications or client responses (no `id` property) produce no response object.
        if (!('id' in item) || item.id === undefined) {
            await ensureProtocolSession();
            continue;
        }

        const id = item.id ?? null;
        if (typeof item.method !== 'string') {
            responses.push({
                jsonrpc: '2.0',
                id,
                error: { code: -32600, message: 'Invalid JSON-RPC request.' },
            });
            continue;
        }

        if (item.method === 'ping') {
            await ensureProtocolSession();
            responses.push({ jsonrpc: '2.0', id, result: {} });
            continue;
        }

        if (item.method === 'tools/list') {
            await ensureProtocolSession();
            responses.push({
                jsonrpc: '2.0',
                id,
                result: { tools: HOSTED_MCP_TOOLS },
            });
            continue;
        }

        if (item.method === 'tools/call') {
            const toolName = item.params?.name;
            if (typeof toolName !== 'string' || !HOSTED_MCP_TOOLS.some((t) => t.name === toolName)) {
                await ensureProtocolSession();
                responses.push({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32602, message: `Unknown tool: ${String(toolName ?? '')}` },
                });
                continue;
            }
            try {
                const output = await dispatchHostedMcpTool(
                    service,
                    sessionHeader,
                    toolName,
                    item.params?.arguments,
                    options.context,
                );
                responses.push(formatToolSuccess(id, output));
            } catch (error) {
                if (error instanceof HostedPairingError) {
                    if (error.code === 'mcp_session_not_found' || error.status === 503) {
                        throw error;
                    }
                    responses.push(formatToolError(id, error.code, error.message, error.diagnostics));
                } else {
                    responses.push(formatToolError(id, 'internal_error', 'Unexpected hosted MCP tool failure.'));
                }
            }
            continue;
        }

        await ensureProtocolSession();
        responses.push({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${item.method}` },
        });
    }

    if (responses.length === 0) {
        return emptyHttpResponse(202);
    }

    return jsonRpcHttpResponse(200, isBatch ? responses : responses[0]);
}
