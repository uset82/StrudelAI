import { z } from 'zod';
import { STUDIO_TRACKS, type StudioTrack } from '../commands';
import {
    hostedCommandStatusSchema,
    hostedDraftRequestSchema,
    hostedDraftStatusSchema,
    hostedProjectIdSchema,
    hostedRequestIdSchema,
    hostedRevisionSchema,
    hostedScopeSchema,
    hostedSessionIdSchema,
    hostedSnapshotSchema,
    hostedTransportCommandSchema,
    type HostedCommandStatus,
    type HostedDraftStatus,
    type HostedPairingDraft,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedTransportCommand,
} from './types';

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const timestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const storedHostedDraftSchema = hostedDraftRequestSchema.extend({
    expiresAt: timestampSchema,
});

export const storedHostedDraftRequestSchema = z.strictObject({
    draft: storedHostedDraftSchema,
    delivered: z.boolean(),
    status: hostedDraftStatusSchema,
    reason: z.string().max(240).optional(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
});

export const storedHostedPerformCommandSchema = z.strictObject({
    requestId: hostedRequestIdSchema,
    command: hostedTransportCommandSchema,
    delivered: z.boolean(),
    status: hostedCommandStatusSchema,
    reason: z.string().max(240).optional(),
    expiresAt: timestampSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
});

export const storedHostedMcpSentDraftSchema = z.strictObject({
    trackId: z.enum(STUDIO_TRACKS),
    baseRevision: hostedRevisionSchema,
    source: z.string().max(4096),
});

export const storedHostedMcpSessionSchema = z.strictObject({
    schemaVersion: z.literal(1),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mcpSessionHash: sha256HexSchema,
    createdAt: timestampSchema,
    unpairedExpiresAt: timestampSchema,
    pairingSessionId: hostedSessionIdSchema.optional(),
    sentDrafts: z.record(z.string(), storedHostedMcpSentDraftSchema),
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
    lastBrowserSyncAt: timestampSchema,
    scopes: z.array(hostedScopeSchema).min(1).max(3),
    snapshot: hostedSnapshotSchema,
    requests: z.record(z.string(), storedHostedDraftRequestSchema),
    commands: z.record(z.string(), storedHostedPerformCommandSchema).optional(),
});

export interface StoredHostedDraftRequest {
    draft: HostedPairingDraft;
    delivered: boolean;
    status: HostedDraftStatus;
    reason?: string;
    createdAt: number;
    updatedAt: number;
}

export interface StoredHostedPerformCommand {
    requestId: string;
    command: HostedTransportCommand;
    delivered: boolean;
    status: HostedCommandStatus;
    reason?: string;
    expiresAt: number;
    createdAt: number;
    updatedAt: number;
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
    /** Linked pairing session ID once `hosted_pair_redeem` succeeds. */
    pairingSessionId?: string;
    /** Proposals submitted by THIS MCP session for stateless `applied` derivation. */
    sentDrafts: Record<string, StoredHostedMcpSentDraft>;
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
    lastBrowserSyncAt: number;
    scopes: HostedPairingScope[];
    snapshot: HostedPairingSnapshot;
    requests: Record<string, StoredHostedDraftRequest>;
    /** Optional v1.1 perform transport command queue (stored inside the session for zero-schema-change compatibility). */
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
}
