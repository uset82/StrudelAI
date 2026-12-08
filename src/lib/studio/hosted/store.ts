import { z } from 'zod';
import { liveCommandSchema } from '../performanceProtocol';
import { STUDIO_TRACKS, type StudioTrack } from '../commands';
import {
    HOSTED_MAX_DIAGNOSTICS,
    hostedCommandSchemaV12,
    hostedCommandStatusSchemaV12,
    hostedDiagnosticSchema,
    hostedPendingLaneItemSchema,
    hostedPendingMultiTrackDraftSchema,
    hostedPendingRangeDraftSchema,
    hostedPendingSetlistDraftSchema,
    hostedSnapshotSchemaV12,
    type HostedCommandV12,
    type HostedDiagnostic,
    type HostedLane,
} from '../hostedLanes';
import {
    hostedDraftRequestSchema,
    hostedDraftStatusSchema,
    hostedProjectIdSchema,
    hostedRequestIdSchema,
    hostedRevisionSchema,
    hostedScopesSchema,
    hostedSessionIdSchema,
    type HostedCommandStatus,
    type HostedDraftStatus,
    type HostedPairingPendingItem,
    type HostedPairingScope,
    type HostedPairingSnapshot,
} from './types';

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const timestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const storedHostedDraftSchema = hostedDraftRequestSchema.extend({
    performance: liveCommandSchema.optional(),
    expiresAt: timestampSchema,
});

export const storedHostedPendingSchema = z.union([
    storedHostedDraftSchema,
    hostedPendingLaneItemSchema,
    hostedPendingMultiTrackDraftSchema,
    hostedPendingRangeDraftSchema,
    hostedPendingSetlistDraftSchema,
]);

export const storedHostedDraftRequestSchema = z.strictObject({
    draft: storedHostedPendingSchema,
    direct: z.literal(true).optional(),
    delivered: z.boolean(),
    status: hostedDraftStatusSchema,
    targetBar: hostedRevisionSchema.optional(),
    actualBar: hostedRevisionSchema.optional(),
    reason: z.string().max(240).optional(),
    diagnostics: z.array(hostedDiagnosticSchema).min(1).max(HOSTED_MAX_DIAGNOSTICS).optional(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
});

export const storedHostedPerformCommandSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    command: hostedCommandSchemaV12,
    delivered: z.boolean(),
    status: hostedCommandStatusSchemaV12,
    targetBar: hostedRevisionSchema.optional(),
    actualBar: hostedRevisionSchema.optional(),
    lateMs: z.number().int().nonnegative().optional(),
    reason: z.string().max(240).optional(),
    expiresAt: timestampSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
});

export const storedHostedLaneFingerprintSchema = z.strictObject({
    revision: hostedRevisionSchema,
    digest: sha256HexSchema,
});

export const storedHostedMcpSentDraftSchema = z.strictObject({
    trackId: z.enum(STUDIO_TRACKS),
    baseRevision: hostedRevisionSchema,
    source: z.string().max(4096),
});

export const storedIdePairRequestSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    phrase: z.string().min(3).max(80),
    requestedScopes: z.array(z.enum(['read', 'draft', 'perform', 'control'])).min(1).max(4),
    performerMinutes: z.number().int().min(5).max(60).optional(),
    clientLabel: z.string().min(1).max(80).optional(),
    room: hostedRequestIdSchema.optional(),
    mode: z.enum(['mcp', 'http']),
    status: z.enum(['pending', 'approved', 'denied', 'expired']),
    expiresAt: timestampSchema.optional(),
    claimed: z.boolean().optional(),
});

export const storedHostedMcpSessionSchema = z.strictObject({
    schemaVersion: z.literal(1),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mcpSessionHash: sha256HexSchema,
    createdAt: timestampSchema,
    unpairedExpiresAt: timestampSchema,
    browserApproval: z.literal(true).optional(),
    pairingSessionId: hostedSessionIdSchema.optional(),
    sentDrafts: z.record(z.string(), storedHostedMcpSentDraftSchema),
    idePairRequest: storedIdePairRequestSchema.optional(),
});

export const storedHostedSessionSchema = z.strictObject({
    schemaVersion: z.literal(1),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    sessionId: hostedSessionIdSchema,
    projectId: hostedProjectIdSchema,
    ownerOrigin: z.string().min(1).max(256),
    ownerTokenHash: sha256HexSchema,
    clientTokenHash: sha256HexSchema.optional(),
    mcpSessionHash: sha256HexSchema.optional(),
    pairCodeHash: sha256HexSchema.optional(),
    pairExpiresAt: timestampSchema,
    createdAt: timestampSchema,
    expiresAt: timestampSchema,
    controlExpiresAt: timestampSchema.optional(),
    clientLabel: z.string().min(1).max(80).optional(),
    lastBrowserSyncAt: timestampSchema,
    scopes: hostedScopesSchema,
    snapshot: hostedSnapshotSchemaV12,
    seenSnapshots: z
        .strictObject({
            arrangement: storedHostedLaneFingerprintSchema.optional(),
            ssnn: storedHostedLaneFingerprintSchema.optional(),
            voice: storedHostedLaneFingerprintSchema.optional(),
            mixer: storedHostedLaneFingerprintSchema.optional(),
            dj: storedHostedLaneFingerprintSchema.optional(),
        })
        .optional(),
    requests: z.record(z.string(), storedHostedDraftRequestSchema),
    commands: z.record(z.string(), storedHostedPerformCommandSchema).optional(),
});

export interface StoredHostedLaneFingerprint {
    revision: number;
    digest: string;
}

export interface StoredHostedDraftRequest {
    draft: HostedPairingPendingItem;
    direct?: true;
    delivered: boolean;
    status: HostedDraftStatus;
    targetBar?: number;
    actualBar?: number;
    reason?: string;
    diagnostics?: HostedDiagnostic[];
    createdAt: number;
    updatedAt: number;
}

export interface StoredHostedPerformCommand {
    requestId: string;
    command: HostedCommandV12;
    delivered: boolean;
    status: HostedCommandStatus;
    targetBar?: number;
    actualBar?: number;
    lateMs?: number;
    reason?: string;
    expiresAt: number;
    createdAt: number;
    updatedAt: number;
}

export interface StoredIdePairRequest {
    requestId: string;
    phrase: string;
    requestedScopes: ('read' | 'draft' | 'perform' | 'control')[];
    performerMinutes?: number;
    clientLabel?: string;
    room?: string;
    mode: 'mcp' | 'http';
    status: 'pending' | 'approved' | 'denied' | 'expired';
    expiresAt?: number;
    claimed?: boolean;
}

export interface StoredHostedMcpSentDraft {
    trackId: StudioTrack;
    baseRevision: number;
    source: string;
}

export interface StoredHostedMcpSession {
    schemaVersion: 1;
    version: number;
    /** Hex-encoded SHA-256 hash of the opaque `Mcp-Session-Id` header value. Raw IDs are never stored. */
    mcpSessionHash: string;
    createdAt: number;
    unpairedExpiresAt: number;
    /** This plugin request can be linked only by the owner browser. */
    browserApproval?: true;
    /** Linked pairing session ID once `hosted_pair_redeem` succeeds. */
    pairingSessionId?: string;
    /** Proposals submitted by THIS MCP session for stateless `applied` derivation. */
    sentDrafts: Record<string, StoredHostedMcpSentDraft>;
    /** Phase 5 (F-017): IDE-initiated phrase-approval pairing request attached to this session. */
    idePairRequest?: StoredIdePairRequest;
}

export interface StoredHostedSession {
    schemaVersion: 1;
    /** Store-level optimistic concurrency counter, incremented on every persisted mutation. */
    version: number;
    sessionId: string;
    projectId: string;
    ownerOrigin: string;
    /** Hex-encoded SHA-256 hash of the browser owner bearer token. Plaintext tokens are never persisted. */
    ownerTokenHash: string;
    /** Hex-encoded SHA-256 hash of the redeemed IDE client bearer token. */
    clientTokenHash?: string;
    /** Hex-encoded SHA-256 hash of the bound hosted MCP session (when redeemed via `/mcp`). */
    mcpSessionHash?: string;
    /** Hex-encoded SHA-256 hash of the single-use pairing code. Cleared atomically upon redemption. */
    pairCodeHash?: string;
    pairExpiresAt: number;
    createdAt: number;
    expiresAt: number;
    controlExpiresAt?: number;
    clientLabel?: string;
    lastBrowserSyncAt: number;
    scopes: HostedPairingScope[];
    snapshot: HostedPairingSnapshot;
    /** Independent monotonic revision floors per shared v1.2 lane (including `djRevision` for DJ). */
    seenSnapshots?: Partial<Record<HostedLane, StoredHostedLaneFingerprint>>;
    requests: Record<string, StoredHostedDraftRequest>;
    /** Optional v1.1/v1.2 perform command queue (stored inside the session for zero-schema-change compatibility). */
    commands?: Record<string, StoredHostedPerformCommand>;
}

export type HostedStoreMutationResult<T> =
    | { kind: 'commit'; session: StoredHostedSession; result: T }
    | { kind: 'delete'; result: T }
    | { kind: 'noop'; result: T };

export type HostedMcpStoreMutationResult<T> =
    | { kind: 'commit'; session: StoredHostedMcpSession; result: T }
    | { kind: 'delete'; result: T }
    | { kind: 'noop'; result: T };

export interface HostedSessionExpiryOptions {
    now: number;
    browserLeaseMs: number;
}

export interface HostedCreateSessionOptions extends HostedSessionExpiryOptions {
    maxActiveSessions: number;
}

export interface HostedCreateMcpSessionOptions extends HostedSessionExpiryOptions {
    maxActiveMcpSessions: number;
}

/**
 * Determine whether a stored pairing session has expired due to absolute TTL,
 * browser heartbeat lease timeout, or an unredeemed pairing code timing out.
 */
export function isHostedSessionExpired(
    session: Pick<StoredHostedSession, 'expiresAt' | 'lastBrowserSyncAt' | 'clientTokenHash' | 'pairExpiresAt'>,
    now: number,
    browserLeaseMs: number,
): boolean {
    return (
        session.expiresAt <= now ||
        session.lastBrowserSyncAt + browserLeaseMs <= now ||
        (!session.clientTokenHash && session.pairExpiresAt <= now)
    );
}

/**
 * Durable storage contract for hosted Studio pairing.
 *
 * Production deployments (e.g. Netlify Functions) MUST supply a shared, durable backend
 * with atomic per-session compare-and-swap / row locking and atomic single-use code lookup
 * (such as PostgreSQL/Neon, Turso/libSQL, or Redis with transactional scripts).
 */
export interface HostedPairingStore {
    /**
     * Atomically prune expired sessions, check `maxActiveSessions`, and persist a new session.
     * Throws `HostedPairingError('capacity', ..., 429)` if active sessions are at capacity.
     */
    createSession(session: StoredHostedSession, options: HostedCreateSessionOptions): Promise<void>;

    /**
     * Read a deep clone of a stored session by `sessionId`, or `null` if absent.
     */
    getSession(sessionId: string): Promise<StoredHostedSession | null>;

    /**
     * Atomically read, mutate, and commit or delete a single session.
     * Concurrent updates to the same `sessionId` must be serialized or retried via CAS.
     */
    updateSession<T>(
        sessionId: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T>;

    /**
     * Atomically look up a session by `pairCodeHash` and apply `mutate` so that a pairing code
     * can be redeemed at most once even under concurrent requests.
     */
    redeemByCodeHash<T>(
        pairCodeHash: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T>;

    /**
     * Purge expired or abandoned sessions and return the number removed.
     */
    pruneExpired(options: HostedSessionExpiryOptions): Promise<number>;

    /**
     * Optional durable hosted MCP session operations (implemented by `FileHostedPairingStore`
     * and `PostgresHostedPairingStore`). Kept optional on the interface so external minimal
     * `HostedPairingStore` test harnesses remain compatible without boilerplate.
     */
    createMcpSession?(session: StoredHostedMcpSession, options: HostedCreateMcpSessionOptions): Promise<void>;
    getMcpSession?(mcpSessionHash: string): Promise<StoredHostedMcpSession | null>;
    updateMcpSession?<T>(
        mcpSessionHash: string,
        mutate: (session: StoredHostedMcpSession | null) => HostedMcpStoreMutationResult<T>,
    ): Promise<T>;
    deleteMcpSession?(mcpSessionHash: string): Promise<boolean>;
    /** Atomically link both rows only if their current versions still match. */
    commitPluginPairing?(browser: StoredHostedSession, mcp: StoredHostedMcpSession,
        remainingMs: () => number): Promise<boolean>;
    /** Phase 5 (F-017): list pending unexpired IDE-initiated pairing requests. */
    listPendingMcpPairRequests?(now: number): Promise<StoredHostedMcpSession[]>;
    /** Phase 5 (F-017): look up an MCP/HTTP pair request record by its public requestId. */
    findMcpSessionByPairRequestId?(requestId: string): Promise<StoredHostedMcpSession | null>;
}
