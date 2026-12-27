import { z } from 'zod';
import { STUDIO_TRACKS } from '../commands';
import type { StudioDirectAck, StudioPairingDraft } from '../browser-pairing-types';
import type { CommandUpdateItemResult, ControllerOwnershipView } from '@/lib/dj/dj4Contracts';
import type {
    HostedCommandStatusV12,
    HostedCommandV12,
    HostedDiagnostic,
    HostedLane,
    HostedPendingLaneItem,
    HostedPendingMultiTrackDraft,
    HostedPendingRangeDraft,
    HostedPendingSetlistDraft,
    HostedSnapshotV12,
    HostedTakeStatus,
} from '../hostedLanes';

export const STUDIO_HOSTED_API_PREFIX = '/api/studio/v1' as const;

export const HOSTED_PAIRING_DEFAULTS = Object.freeze({
    sessionTtlMs: 20 * 60_000,
    maxSessionLifetimeMs: 4 * 60 * 60_000,
    pairTtlMs: 5 * 60_000,
    unpairedMcpTtlMs: 15 * 60_000,
    commandTtlMs: 30_000,
    performCommandTtlMs: 10_000,
    browserLeaseMs: 30_000,
    maxActiveSessions: 128,
    maxActiveMcpSessions: 256,
    maxRequestsPerSession: 40,
    maxCommandsPerSession: 160,
    ownerBodyLimitBytes: 1_100_000,
    agentBodyLimitBytes: 65_536,
});

export const hostedPairCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
export const hostedSessionIdSchema = z.uuid();
export const hostedProjectIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const hostedBearerSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const hostedRequestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const hostedRevisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const hostedTrackSourceSchema = z.string().max(32_768);
export const hostedScopeSchema = z.enum(['read', 'draft', 'perform', 'control']);
export const hostedDraftStatusSchema = z.enum(['pending', 'armed', 'staged', 'applied', 'rejected', 'expired']);
export const hostedCommandStatusSchema = z.enum(['pending', 'scheduled', 'rejected', 'expired']);
export const hostedTransportActionSchema = z.enum(['start', 'stop']);

export const hostedTransportCommandSchema = z.strictObject({
    type: z.literal('transport'),
    action: hostedTransportActionSchema,
});

export const hostedCommandRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    command: hostedTransportCommandSchema,
});

export const hostedCommandAckSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    status: z.enum(['scheduled', 'rejected']),
    reason: z.string().max(120).optional(),
});

export const hostedTracksSchema = z.strictObject({
    drums: hostedTrackSourceSchema,
    bass: hostedTrackSourceSchema,
    melody: hostedTrackSourceSchema,
    voice: hostedTrackSourceSchema,
    fx: hostedTrackSourceSchema,
});

export const hostedSnapshotSchema = z.strictObject({
    revision: hostedRevisionSchema,
    tracks: hostedTracksSchema,
});

export const hostedScopesSchema = z.array(hostedScopeSchema).min(1).max(4)
    .refine(scopes => new Set(scopes).size === scopes.length, 'Scopes must be unique.')
    .refine(scopes => !scopes.includes('control') || (scopes.includes('read') && scopes.includes('draft')),
        'Studio control requires read and draft access.');

export const hostedStartPairingSchema = z.strictObject({
    scopes: hostedScopesSchema,
    snapshot: hostedSnapshotSchema,
    projectId: hostedProjectIdSchema.optional(),
});

export const hostedRedeemSchema = z.strictObject({
    code: hostedPairCodeSchema,
});

export const hostedDraftRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    trackId: z.enum(STUDIO_TRACKS),
    source: z.string().max(4096),
    baseRevision: hostedRevisionSchema,
});

export const hostedAckSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    status: z.enum(['staged', 'armed', 'applied', 'expired', 'rejected']),
    targetBar: hostedRevisionSchema.optional(),
    actualBar: hostedRevisionSchema.optional(),
    reason: z.string().max(120).optional(),
});

export const hostedSyncSchema = z.strictObject({
    snapshot: hostedSnapshotSchema,
    ack: hostedAckSchema.optional(),
    commandAck: hostedCommandAckSchema.optional(),
});

export type HostedPairingScope = z.infer<typeof hostedScopeSchema>;
export type HostedDraftStatus = z.infer<typeof hostedDraftStatusSchema>;
export type HostedCommandStatus = HostedCommandStatusV12;
export type HostedTransportAction = z.infer<typeof hostedTransportActionSchema>;
export type HostedTransportCommand = z.infer<typeof hostedTransportCommandSchema>;
export type HostedCommandInput = z.infer<typeof hostedCommandRequestSchema>;
export type HostedCommandAck = z.infer<typeof hostedCommandAckSchema>;
export type HostedPairingSnapshot = HostedSnapshotV12;
export type HostedStartPairingInput = z.infer<typeof hostedStartPairingSchema>;
export type HostedDraftInput = z.infer<typeof hostedDraftRequestSchema>;
export type HostedSyncInput = z.infer<typeof hostedSyncSchema>;
export type HostedPairingAck = StudioDirectAck;
export type HostedPairingDraft = StudioPairingDraft;
export type HostedPairingPendingItem =
    | HostedPairingDraft
    | HostedPendingLaneItem
    | HostedPendingMultiTrackDraft
    | HostedPendingRangeDraft
    | HostedPendingSetlistDraft;

export type { HostedTakeStatus };

export interface HostedRenewResult {
    expiresAt: number;
    maxExpiresAt: number;
}

export interface HostedReissueCodeResult {
    code: string;
    pairExpiresAt: number;
    expiresAt: number;
}

export type HostedIdePairScope = 'read' | 'draft' | 'perform' | 'control';

export interface HostedPairRequestResult {
    requestId: string;
    phrase: string;
    scopes: HostedIdePairScope[];
    expiresAt: number;
    status: 'pending' | 'approved' | 'denied' | 'expired';
    pollAfterMs?: number;
    performerMinutes?: number;
    controlExpiresAt?: number | null;
    room?: string;
    /** Privacy-safe boolean indicating whether an active studio browser tab is open and syncing in the target room. */
    browserConnected?: boolean;
    /** Milliseconds elapsed since the last browser tab heartbeat in the target room, or null when disconnected. */
    lastBrowserSyncAgoMs?: number | null;
    /** Returned ONLY on HTTP/stdio POST /pair/request so the client holds it in memory for claiming; never returned by MCP tools. */
    claimToken?: string;
    sessionId?: string;
    sessionExpiresAt?: number;
}

export interface HostedPendingPairRequestView {
    requestId: string;
    phrase: string;
    scopes: HostedIdePairScope[];
    clientLabel?: string;
    room?: string;
    performerMinutes?: number;
    requestedControl?: boolean;
    expiresAt: number;
}

export interface HostedPairRequestDecideResult {
    requestId: string;
    decision: 'approve' | 'deny';
    sessionId?: string;
    scopes?: HostedPairingScope[];
    expiresAt?: number;
    controlExpiresAt?: number | null;
}

export interface HostedPairRequestClaimResult {
    requestId: string;
    phrase: string;
    status: 'pending' | 'approved' | 'denied' | 'expired';
    pollAfterMs?: number;
    sessionId?: string;
    token?: string;
    scopes?: HostedPairingScope[];
    expiresAt?: number;
    controlExpiresAt?: number | null;
}

export interface HostedRevokeControlResult {
    controlRevoked: true;
    scopes: HostedPairingScope[];
}

export interface HostedStartPairingResult {
    sessionId: string;
    ownerToken: string;
    code: string;
    expiresAt: number;
    pairExpiresAt: number;
}

export interface HostedRedeemResult {
    sessionId: string;
    token: string;
    scopes: HostedPairingScope[];
    expiresAt: number;
}

export interface HostedDraftReceipt {
    requestId: string;
    status: HostedDraftStatus;
    targetBar?: number;
    actualBar?: number;
    expiresAt: number;
    reason?: string;
    diagnostics?: HostedDiagnostic[];
}

export interface HostedCommandReceipt {
    requestId: string;
    status: HostedCommandStatus;
    targetBar?: number;
    actualBar?: number;
    lateMs?: number;
    expiresAt: number;
    reason?: string;
}

export interface HostedDeliveredCommand {
    requestId: string;
    command: HostedCommandV12;
    ttlMs: number;
}

export interface HostedCommandAckResult {
    requestId: string;
    accepted: boolean;
}

/**
 * DJ4.08: How ready the browser's audio engine reports itself for a reconnect.
 * Inferred from `takeStatus` until the snapshot schema carries an explicit readiness field.
 */
export type HostedSampleReadiness = 'ready' | 'warming' | 'degraded' | 'unknown';

/** DJ4.08: Reconnect state exposed on every owner sync so a controller knows where it may safely land a move. */
export interface HostedReconnectState {
    /** Current musical bar from the latest take status (0 when no take has been reported). */
    bar: number;
    /** 1-based beat inside the bar. */
    beat: number;
    bpm: number;
    meter: string;
    /** Earliest bar a move scheduled now can safely target (at least `leadTimeMs` away). */
    nextSafeBar: number;
    /** Fixed lead the browser needs to receive, ack and schedule a move. */
    leadTimeMs: number;
    /** Meter- and tempo-aware lead in bars: `nextSafeBar - bar`. */
    leadTimeBars: number;
    sampleReadiness: HostedSampleReadiness;
    controllerState: ControllerOwnershipView['state'];
}

export interface HostedSyncResult {
    paired: boolean;
    pending: HostedPairingPendingItem | null;
    /** F-029: Slid session expiry timestamp so the browser countdown stays accurate without extra Renew clicks. */
    expiresAt: number;
    /** Phase 5: Opt-in Performer mode (`control` scope) expiry timestamp when active. */
    controlExpiresAt?: number | null;
    /** Active granted scopes after any control expiry/revocation. */
    scopes?: HostedPairingScope[];
    /** Explicit control request for this browser session. Ordinary draft deliveries omit this. */
    direct?: true;
    command?: HostedDeliveredCommand | null;
    commands?: HostedDeliveredCommand[];
    commandAckResult?: HostedCommandAckResult;
    commandAckResults?: HostedCommandAckResult[];
    /**
     * DJ4.07–08: Per-item outcome of every `commandUpdate` / `commandUpdates` receipt.
     * A rejected receipt is reported here (HTTP 200) and never blocks lease renewal or other items.
     */
    commandUpdateResults?: CommandUpdateItemResult[];
    /** DJ4.08: Reconnect state for the latest snapshot (also mirrored flat below for simple consumers). */
    reconnect?: HostedReconnectState;
    nextSafeBar?: number;
    leadTimeMs?: number;
    leadTimeBars?: number;
    sampleReadiness?: HostedSampleReadiness;
    controllerState?: ControllerOwnershipView['state'];
}

export interface HostedRevokeResult {
    revoked: true;
}

export type HostedApiSuccess<T> = { ok: true; result: T };
export type HostedApiFailure = {
    ok: false;
    error: {
        code: string;
        message: string;
        hint?: string;
        retryAfterMs?: number;
        diagnostics?: HostedDiagnostic[];
    };
};
export type HostedApiEnvelope<T> = HostedApiSuccess<T> | HostedApiFailure;

export type HostedRateLimitAction =
    | 'pair_start'
    | 'pair_redeem'
    | 'owner_sync'
    | 'owner_revoke'
    | 'agent_read'
    | 'agent_draft'
    | 'agent_status'
    | 'agent_command'
    | 'agent_command_status'
    | 'mcp_initialize'
    | 'mcp_request';

export const DEFAULT_HOSTED_CLIENT_RATE_LIMITS: Readonly<Record<HostedRateLimitAction, number>> = Object.freeze({
    pair_start: 20,
    pair_redeem: 20,
    owner_sync: 240,
    owner_revoke: 30,
    agent_read: 180,
    agent_draft: 60,
    agent_status: 240,
    agent_command: 30,
    agent_command_status: 240,
    mcp_initialize: 20,
    mcp_request: 240,
});

export const DEFAULT_HOSTED_GLOBAL_RATE_LIMITS: Readonly<Record<HostedRateLimitAction, number>> = Object.freeze({
    pair_start: 200,
    pair_redeem: 200,
    owner_sync: 2_400,
    owner_revoke: 300,
    agent_read: 1_800,
    agent_draft: 600,
    agent_status: 2_400,
    agent_command: 300,
    agent_command_status: 2_400,
    mcp_initialize: 200,
    mcp_request: 2_400,
});

export interface HostedRateLimitDecision {
    allowed: boolean;
    retryAfterMs?: number;
}

export interface HostedRateLimiter {
    check(input: {
        key: string;
        action: HostedRateLimitAction;
        now: number;
    }): Promise<HostedRateLimitDecision> | HostedRateLimitDecision;
}

/** Redacted structured audit event. Never contains bearer tokens, owner tokens, pair codes, raw IPs, or raw source. */
export interface HostedPairingAuditEvent {
    event:
        | 'pair_started'
        | 'pair_redeemed'
        | 'pair_redeem_failed'
        | 'pair_requested'
        | 'pair_request_decided'
        | 'pair_code_reissued'
        | 'session_renewed'
        | 'control_revoked'
        | 'project_read'
        | 'take_status_read'
        | 'take_wait_completed'
        | 'draft_submitted'
        | 'draft_deduplicated'
        | 'draft_status_read'
        | 'command_submitted'
        | 'command_deduplicated'
        | 'command_status_read'
        | 'command_delivered'
        | 'command_acknowledged'
        | 'command_ack_rejected'
        | 'command_updated'
        | 'mcp_session_initialized'
        | 'mcp_session_paired'
        | 'mcp_session_terminated'
        | 'browser_synced'
        | 'draft_acknowledged'
        | 'draft_auto_rejected'
        | 'session_revoked'
        | 'auth_rejected'
        | 'scope_rejected'
        | 'origin_rejected'
        | 'rate_limited';
    at: number;
    sessionId?: string;
    projectId?: string;
    requestId?: string;
    lane?: HostedLane;
    status?: HostedDraftStatus | HostedCommandStatus;
    commandAction?: HostedTransportAction | 'play' | 'perform_transition' | 'arm' | 'cancel' | 'slot_fill' | 'perform' | 'take_control' | 'rehearse';
    accepted?: boolean;
    errorCode?: string;
}

export class HostedPairingError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly status: number,
        readonly diagnostics?: HostedDiagnostic[],
        readonly hint?: string,
        readonly retryAfterMs?: number,
    ) {
        super(message);
        this.name = 'HostedPairingError';
    }
}

export function copyHostedSnapshot(snapshot: HostedPairingSnapshot): HostedPairingSnapshot {
    return {
        revision: snapshot.revision,
        ...(snapshot.performance ? { performance: structuredClone(snapshot.performance) } : {}),
        ...(snapshot.takeStatus ? { takeStatus: structuredClone(snapshot.takeStatus) } : {}),
        ...(snapshot.editor ? { editor: structuredClone(snapshot.editor) } : {}),
        ...(snapshot.scoreState ? { scoreState: snapshot.scoreState } : {}),
        tracks: {
            drums: snapshot.tracks.drums,
            bass: snapshot.tracks.bass,
            melody: snapshot.tracks.melody,
            voice: snapshot.tracks.voice,
            fx: snapshot.tracks.fx,
        },
        ...(snapshot.arrangement ? { arrangement: structuredClone(snapshot.arrangement) } : {}),
        ...(snapshot.ssnn ? { ssnn: structuredClone(snapshot.ssnn) } : {}),
        ...(snapshot.voice ? { voice: structuredClone(snapshot.voice) } : {}),
        ...(snapshot.mixer ? { mixer: structuredClone(snapshot.mixer) } : {}),
        ...(snapshot.dj ? { dj: structuredClone(snapshot.dj) } : {}),
    };
}
