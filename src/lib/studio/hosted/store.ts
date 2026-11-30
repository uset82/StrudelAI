import { z } from 'zod';
import {
    hostedCommandStatusSchema,
    hostedDraftRequestSchema,
    hostedDraftStatusSchema,
    hostedProjectIdSchema,
    hostedRequestIdSchema,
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

export const storedHostedSessionSchema = z.strictObject({
    schemaVersion: z.literal(1),
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    sessionId: hostedSessionIdSchema,
    projectId: hostedProjectIdSchema,
    ownerOrigin: z.string().min(1).max(256),
    ownerTokenHash: sha256HexSchema,
    clientTokenHash: sha256HexSchema.optional(),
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

export interface HostedSessionExpiryOptions {
    now: number;
    browserLeaseMs: number;
}

export interface HostedCreateSessionOptions extends HostedSessionExpiryOptions {
    maxActiveSessions: number;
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
}
