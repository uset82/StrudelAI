import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { LiveCommandOptions } from '../performanceProtocol';
import { deckCommandSchema, deckStatus, syncDeckRequests, type DeckRequestReceipt } from '../plugin/deckProtocol';
import type { z } from 'zod';
import { STUDIO_TRACKS } from '../commands';
import {
    HOSTED_LANES,
    HOSTED_LANE_HAS_BASE_REVISION,
    HOSTED_LANE_UNAVAILABLE_CODES,
    expectsCommandUpdate,
    hostedCommandRequestSchemaV12,
    hostedLaneSnapshotRevision,
    hostedMultiTrackDraftRequestSchema,
    hostedRangeDraftRequestSchema,
    hostedSnapshotSchemaV12,
    hostedSyncSchemaV12,
    parseHostedLaneRequest,
    spliceHostedRange,
    toHostedDiagnostics,
    type HostedCommandV12,
    type HostedLane,
    type HostedPendingLaneItem,
    type HostedPendingMultiTrackDraft,
    type HostedPendingRangeDraft,
} from '../hostedLanes';
import { validateStrudelDraft } from '../strudelDraft';
import {
    isHostedSessionExpired,
    type HostedPairingStore,
    type HostedStoreMutationResult,
    type StoredHostedDraftRequest,
    type StoredHostedLaneFingerprint,
    type StoredHostedMcpSentDraft,
    type StoredHostedMcpSession,
    type StoredHostedPerformCommand,
    type StoredHostedSession,
} from './store';
import {
    copyHostedSnapshot,
    HOSTED_PAIRING_DEFAULTS,
    hostedBearerSchema,
    hostedDraftRequestSchema,
    hostedRedeemSchema,
    hostedRequestIdSchema,
    hostedSessionIdSchema,
    hostedStartPairingSchema,
    hostedTransportActionSchema,
    HostedPairingError,
    type HostedCommandAckResult,
    type HostedCommandReceipt,
    type HostedDeliveredCommand,
    type HostedDraftReceipt,
    type HostedPairingAuditEvent,
    type HostedPairingDraft,
    type HostedPairingPendingItem,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedRateLimitAction,
    type HostedRateLimiter,
    type HostedRedeemResult,
    type HostedRevokeResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './types';

const hostedStartPairingSchemaV12 = hostedStartPairingSchema.extend({
    snapshot: hostedSnapshotSchemaV12,
});

function laneSnapshotDigest(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function collectLaneFingerprints(
    snapshot: HostedPairingSnapshot,
): Partial<Record<HostedLane, StoredHostedLaneFingerprint>> {
    const out: Partial<Record<HostedLane, StoredHostedLaneFingerprint>> = {};
    for (const lane of HOSTED_LANES) {
        const value = snapshot[lane];
        if (value !== undefined) {
            // Live meter levels change while mixer controls stay at the same revision.
            const controls = lane === 'mixer' ? { ...value, levels: undefined, effective: undefined }
                : lane === 'ssnn' ? { ...value, match: undefined } : value;
            out[lane] = {
                revision: hostedLaneSnapshotRevision(lane, value),
                digest: laneSnapshotDigest(controls),
            };
        }
    }
    return out;
}

export interface HostedPairingServiceOptions {
    store: HostedPairingStore;
    now?: () => number;
    sessionTtlMs?: number;
    pairTtlMs?: number;
    commandTtlMs?: number;
    performCommandTtlMs?: number;
    browserLeaseMs?: number;
    maxActiveSessions?: number;
    maxActiveMcpSessions?: number;
    maxRequestsPerSession?: number;
    maxCommandsPerSession?: number;
    rateLimiter?: HostedRateLimiter;
    onEvent?: (event: HostedPairingAuditEvent) => void;
}

export interface HostedCallContext {
    deckReceipt?: boolean;
    rateLimitKey?: string;
    /** Set only by the authenticated public adapter for an explicit track or mixer edit. */
    directControl?: boolean;
    performance?: LiveCommandOptions;
}

function getOwnEntry<T>(record: Record<string, T> | undefined, key: string): T | undefined {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function setOwnEntry<T>(record: Record<string, T>, key: string, value: T): void {
    Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
}

function assertPositiveInt(name: string, value: number): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`HostedPairingService option "${name}" must be a positive integer.`);
    }
    return value;
}

function hashSecret(secret: string): string {
    return createHash('sha256').update(secret, 'utf8').digest('hex');
}

function verifySecretHash(expectedHex: string | undefined, rawToken: string): boolean {
    if (!expectedHex || expectedHex.length !== 64) return false;
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = createHash('sha256').update(rawToken, 'utf8').digest();
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function verifyHexDigest(expectedHex: string | undefined, actualHex: string): boolean {
    if (!expectedHex || expectedHex.length !== 64 || actualHex.length !== 64) return false;
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = Buffer.from(actualHex, 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Canonicalize Studio Strudel source strings so `hosted_request_status` derives `applied`
 * identically to `tools/studio-hosted/contract.mjs` after browser normalization (`expr:` prefix,
 * quote style, numeric literals, `m("...")` mini-notation wrapper, and `silence` -> `s("~")`).
 */
export function canonicalHostedStudioSource(input: unknown): string {
    let text = typeof input === 'string' ? input : String(input ?? '');
    text = text.trim();
    while (/^expr:/i.test(text)) text = text.slice('expr:'.length).trim();
    while (text.endsWith(';')) text = text.slice(0, -1).trim();

    let out = '';
    let index = 0;
    while (index < text.length) {
        const ch = text[index];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            let value = '';
            index += 1;
            while (index < text.length) {
                if (text[index] === '\\' && index + 1 < text.length) {
                    value += text[index] + text[index + 1];
                    index += 2;
                    continue;
                }
                if (text[index] === quote) {
                    index += 1;
                    break;
                }
                value += text[index];
                index += 1;
            }
            out += JSON.stringify(value);
            continue;
        }
        if (/\s/.test(ch)) {
            index += 1;
            continue;
        }
        const rest = text.slice(index);
        const numberMatch = rest.match(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/);
        if (numberMatch && !/[A-Za-z0-9_$.]/.test(text[index - 1] ?? '')) {
            out += String(Number(numberMatch[0]));
            index += numberMatch[0].length;
            continue;
        }
        out += ch;
        index += 1;
    }

    const unwrapped = out.replace(
        /(^|[^A-Za-z0-9_$.])m\("((?:[^"\\]|\\.)*)"\)/g,
        (_all, prefix: string, value: string) => `${prefix}"${value}"`,
    );
    return unwrapped === 'silence' ? 's("~")' : unwrapped;
}

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
    }
    return parsed.data;
}

function unauthorizedError(): HostedPairingError {
    return new HostedPairingError('unauthorized', 'This studio pairing is invalid, expired or revoked.', 401);
}

function insufficientScopeError(scope: HostedPairingScope): HostedPairingError {
    return new HostedPairingError('insufficient_scope', `This pairing does not permit ${scope} operations.`, 403);
}

function invalidOriginError(): HostedPairingError {
    return new HostedPairingError('invalid_origin', 'This origin is not authorized for this pairing session.', 403);
}

function isDraftExpired(request: StoredHostedDraftRequest, now: number): boolean {
    const awaitingBrowser = request.status === 'pending' || (request.direct === true && request.status === 'staged');
    return awaitingBrowser && request.draft.expiresAt <= now;
}

function sweepRequestExpiries(session: StoredHostedSession, now: number): boolean {
    let changed = false;
    for (const request of Object.values(session.requests)) {
        if (isDraftExpired(request, now)) {
            request.status = 'expired';
            request.updatedAt = now;
            changed = true;
        }
    }
    return changed;
}

function sweepCommandExpiries(session: StoredHostedSession, now: number): boolean {
    if (!session.commands) return false;
    let changed = false;
    for (const entry of Object.values(session.commands)) {
        if (entry.status === 'pending' && entry.expiresAt <= now) {
            entry.status = 'expired';
            entry.updatedAt = now;
            changed = true;
        }
    }
    return changed;
}

function projectReceipt(request: StoredHostedDraftRequest, now: number): HostedDraftReceipt {
    const status = isDraftExpired(request, now) ? 'expired' : request.status;
    return {
        requestId: request.draft.requestId,
        status,
        expiresAt: request.draft.expiresAt,
        ...(request.targetBar !== undefined ? {targetBar: request.targetBar} : {}),
        ...(request.actualBar !== undefined ? {actualBar: request.actualBar} : {}),
        ...(request.reason ? { reason: request.reason } : {}),
        ...(request.diagnostics ? { diagnostics: structuredClone(request.diagnostics) } : {}),
    };
}

function projectCommandReceipt(entry: StoredHostedPerformCommand, now: number): HostedCommandReceipt {
    const status = entry.status === 'pending' && entry.expiresAt <= now ? 'expired' : entry.status;
    return {
        requestId: entry.requestId,
        status,
        expiresAt: entry.expiresAt,
        ...(entry.reason ? { reason: entry.reason } : {}),
    };
}

/**
 * Durable hosted Studio pairing domain service.
 *
 * Enforces single-use pairing codes, strict browser-owner vs. IDE-client separation,
 * per-project/session isolation, `read`/`draft`/`perform` scopes, revision checks,
 * deduplication, expiry leases, and immediate revocation backed by an injected `HostedPairingStore`.
 *
 * Staging a draft (`staged`) means received by the browser for human review — never applied
 * or played automatically. Transport `perform` commands require explicit `perform` scope,
 * use a short TTL, never mutate tracks or revision, and are executed by the browser only
 * after receiving `commandAckResult.accepted === true`.
 */
export class HostedPairingService {
    private readonly store: HostedPairingStore;
    private readonly now: () => number;
    private readonly sessionTtlMs: number;
    private readonly pairTtlMs: number;
    private readonly commandTtlMs: number;
    private readonly performCommandTtlMs: number;
    private readonly browserLeaseMs: number;
    private readonly maxActiveSessions: number;
    private readonly maxActiveMcpSessions: number;
    private readonly maxRequestsPerSession: number;
    private readonly maxCommandsPerSession: number;
    private readonly rateLimiter?: HostedRateLimiter;
    private readonly onEvent?: (event: HostedPairingAuditEvent) => void;

    constructor(options: HostedPairingServiceOptions) {
        this.store = options.store;
        this.now = options.now ?? Date.now;
        this.sessionTtlMs = assertPositiveInt('sessionTtlMs', options.sessionTtlMs ?? HOSTED_PAIRING_DEFAULTS.sessionTtlMs);
        this.pairTtlMs = assertPositiveInt('pairTtlMs', options.pairTtlMs ?? HOSTED_PAIRING_DEFAULTS.pairTtlMs);
        this.commandTtlMs = assertPositiveInt('commandTtlMs', options.commandTtlMs ?? HOSTED_PAIRING_DEFAULTS.commandTtlMs);
        this.performCommandTtlMs = assertPositiveInt(
            'performCommandTtlMs',
            options.performCommandTtlMs ?? HOSTED_PAIRING_DEFAULTS.performCommandTtlMs,
        );
        this.browserLeaseMs = assertPositiveInt('browserLeaseMs', options.browserLeaseMs ?? HOSTED_PAIRING_DEFAULTS.browserLeaseMs);
        this.maxActiveSessions = assertPositiveInt('maxActiveSessions', options.maxActiveSessions ?? HOSTED_PAIRING_DEFAULTS.maxActiveSessions);
        this.maxActiveMcpSessions = assertPositiveInt(
            'maxActiveMcpSessions',
            options.maxActiveMcpSessions ?? HOSTED_PAIRING_DEFAULTS.maxActiveMcpSessions,
        );
        this.maxRequestsPerSession = assertPositiveInt(
            'maxRequestsPerSession',
            options.maxRequestsPerSession ?? HOSTED_PAIRING_DEFAULTS.maxRequestsPerSession,
        );
        this.maxCommandsPerSession = assertPositiveInt(
            'maxCommandsPerSession',
            options.maxCommandsPerSession ?? HOSTED_PAIRING_DEFAULTS.maxCommandsPerSession,
        );
        this.rateLimiter = options.rateLimiter;
        this.onEvent = options.onEvent;
    }

    private emit(event: HostedPairingAuditEvent): void {
        if (!this.onEvent) return;
        try {
            this.onEvent(event);
        } catch {
            // Audit listeners must never disrupt pairing operations.
        }
    }

    private async enforceRateLimit(action: HostedRateLimitAction, context: HostedCallContext | undefined, now: number): Promise<void> {
        if (!this.rateLimiter) return;
        const decision = await this.rateLimiter.check({
            key: context?.rateLimitKey ?? 'default',
            action,
            now,
        });
        if (!decision.allowed) {
            this.emit({ event: 'rate_limited', at: now, errorCode: 'rate_limited' });
            throw new HostedPairingError('rate_limited', 'Too many studio pairing requests. Retry shortly.', 429);
        }
    }

    private parseCredentials(sessionId: string, token: unknown, now: number): { id: string; secret: string } {
        const parsedId = hostedSessionIdSchema.safeParse(sessionId);
        const parsedToken = hostedBearerSchema.safeParse(token);
        if (!parsedId.success || !parsedToken.success) {
            this.emit({ event: 'auth_rejected', at: now, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        return { id: parsedId.data, secret: parsedToken.data };
    }

    /** Create a new browser-owned pairing session and single-use pairing code. */
    async startPairing(
        ownerOrigin: string,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedStartPairingResult> {
        const now = this.now();
        await this.enforceRateLimit('pair_start', context, now);
        if (!ownerOrigin || ownerOrigin.length > 256) {
            this.emit({ event: 'origin_rejected', at: now, errorCode: 'invalid_origin' });
            throw invalidOriginError();
        }
        const input = parseInput(hostedStartPairingSchemaV12, raw);
        const sessionId = randomUUID();
        const projectId = input.projectId ?? randomUUID();
        const code = randomBytes(18).toString('base64url');
        const ownerToken = randomBytes(32).toString('base64url');
        const expiresAt = now + this.sessionTtlMs;
        const pairExpiresAt = Math.min(now + this.pairTtlMs, expiresAt);
        const initialSnapshot = copyHostedSnapshot(input.snapshot);
        const initialSeen = collectLaneFingerprints(initialSnapshot);

        const session: StoredHostedSession = {
            schemaVersion: 1,
            version: 1,
            sessionId,
            projectId,
            ownerOrigin,
            ownerTokenHash: hashSecret(ownerToken),
            pairCodeHash: hashSecret(code),
            pairExpiresAt,
            createdAt: now,
            expiresAt,
            lastBrowserSyncAt: now,
            scopes: [...input.scopes],
            snapshot: initialSnapshot,
            ...(Object.keys(initialSeen).length > 0 ? { seenSnapshots: initialSeen } : {}),
            requests: {},
        };

        await this.store.createSession(session, {
            now,
            browserLeaseMs: this.browserLeaseMs,
            maxActiveSessions: this.maxActiveSessions,
        });

        this.emit({ event: 'pair_started', at: now, sessionId, projectId });
        return { sessionId, ownerToken, code, expiresAt, pairExpiresAt };
    }

    /** Atomically redeem a single-use pairing code in exchange for a scoped IDE client bearer token. */
    async redeemPairing(raw: unknown, context?: HostedCallContext): Promise<HostedRedeemResult> {
        const now = this.now();
        await this.enforceRateLimit('pair_redeem', context, now);
        const { code } = parseInput(hostedRedeemSchema, raw);
        const codeHash = hashSecret(code);

        type RedeemOutcome =
            | { ok: true; projectId: string; value: HostedRedeemResult }
            | { ok: false };

        const outcome = await this.store.redeemByCodeHash<RedeemOutcome>(codeHash, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false } };
            }
            if (!verifySecretHash(session.pairCodeHash, code)) {
                return { kind: 'noop', result: { ok: false } };
            }
            const token = randomBytes(32).toString('base64url');
            const nextSession: StoredHostedSession = {
                ...session,
                pairCodeHash: undefined,
                clientTokenHash: hashSecret(token),
            };
            return {
                kind: 'commit',
                session: nextSession,
                result: {
                    ok: true,
                    projectId: session.projectId,
                    value: {
                        sessionId: session.sessionId,
                        token,
                        scopes: [...session.scopes],
                        expiresAt: session.expiresAt,
                    },
                },
            };
        });

        if (!outcome.ok) {
            this.emit({ event: 'pair_redeem_failed', at: now, errorCode: 'invalid_pair_code' });
            throw new HostedPairingError('invalid_pair_code', 'The pairing code is invalid, expired or already redeemed.', 401);
        }

        this.emit({
            event: 'pair_redeemed',
            at: now,
            sessionId: outcome.value.sessionId,
            projectId: outcome.projectId,
        });
        return outcome.value;
    }

    /** Read the authorized track snapshot and revision for an IDE client with `read` scope. */
    async getProject(
        sessionId: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedPairingSnapshot> {
        const now = this.now();
        await this.enforceRateLimit('agent_read', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);
        const session = await this.store.getSession(id);
        const currentNow = this.now();
        if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: currentNow, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('read')) {
            this.emit({
                event: 'scope_rejected',
                at: currentNow,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('read');
        }
        this.emit({ event: 'project_read', at: currentNow, sessionId: session.sessionId, projectId: session.projectId });
        return copyHostedSnapshot(session.snapshot);
    }

    /**
     * Propose a single-track draft for browser review with `draft` scope.
     * Returns `pending` on enqueue without modifying tracks or playback.
     * Identical retries with the same `requestId` deduplicate cleanly across restarts.
     */
    async submitDraft(
        sessionId: string,
        token: unknown,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_draft', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.clientTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!session.scopes.includes('draft')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('draft'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = hostedDraftRequestSchema.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.data;
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    existing.direct ||
                    'kind' in prior ||
                    prior.trackId !== input.trackId ||
                    prior.source !== input.source ||
                    prior.baseRevision !== input.baseRevision
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'request_conflict',
                            'The request ID was already used for a different draft.',
                            409,
                        ),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            if (!validateStrudelDraft(input.source).ok) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'invalid_draft',
                        'Draft source did not pass Studio syntax and limits.',
                        422,
                    ),
                });
            }

            if (Object.values(session.requests).some((request) => request.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'draft_pending',
                        'Wait for the browser to acknowledge the pending draft.',
                        409,
                    ),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const draft: HostedPairingDraft = {
                requestId: input.requestId,
                trackId: input.trackId,
                source: input.source,
                baseRevision: input.baseRevision,
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft,
                delivered: false,
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, draft.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: id,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }

    /**
     * Propose a structured lane draft (`arrangement`, `ssnn`, `voice`, `mixer`, or `dj`)
     * for browser review with `draft` scope. Shares the single-pending queue and request cap
     * with track drafts, enforces lane sharing and lane revision checks, and deduplicates retries.
     */
    async submitLaneDraft(
        sessionId: string,
        token: unknown,
        lane: HostedLane,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_draft', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.clientTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!session.scopes.includes('draft')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('draft'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = parseHostedLaneRequest(lane, raw);
            if (!parsed.ok) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.value;
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    existing.direct ||
                    !('kind' in prior) ||
                    prior.kind === 'multi_track' ||
                    prior.kind === 'range' ||
                    prior.kind !== lane ||
                    JSON.stringify(prior.plan) !== JSON.stringify(input.plan)
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'request_conflict',
                            'The request ID was already used for a different draft.',
                            409,
                        ),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            const laneSnapshot = session.snapshot[lane];
            if (!laneSnapshot) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        HOSTED_LANE_UNAVAILABLE_CODES[lane],
                        `The browser is not sharing the ${lane} lane in this session.`,
                        409,
                    ),
                });
            }

            if (HOSTED_LANE_HAS_BASE_REVISION[lane]) {
                const baseRevision = (input.plan as { baseRevision: number }).baseRevision;
                if (baseRevision !== hostedLaneSnapshotRevision(lane, laneSnapshot)) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'revision_conflict',
                            'The browser project changed; read a fresh revision before submitting.',
                            409,
                        ),
                    });
                }
            }

            if (Object.values(session.requests).some((request) => request.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'draft_pending',
                        'Wait for the browser to acknowledge the pending draft.',
                        409,
                    ),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item = {
                kind: lane,
                requestId: input.requestId,
                plan: structuredClone(input.plan),
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            } as HostedPendingLaneItem;
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: id,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
            lane,
        });
        return outcome.value;
    }

    /**
     * Propose a multi-track draft (2..5 distinct whole-track replacements at one baseRevision)
     * for browser review with `draft` scope. Mirrors v1 draft rules: validates every source
     * (`422 invalid_draft`), enforces exact `baseRevision` (`409 revision_conflict`), shares
     * the single-pending queue (`409 draft_pending`) and request cap (`429 session_limit`),
     * and deduplicates identical retries (`409 request_conflict` on mismatch).
     */
    async submitMultiTrackDraft(
        sessionId: string,
        token: unknown,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_draft', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.clientTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!session.scopes.includes('draft')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('draft'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = hostedMultiTrackDraftRequestSchema.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.data;
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    existing.direct ||
                    !('kind' in prior) ||
                    prior.kind !== 'multi_track' ||
                    prior.baseRevision !== input.baseRevision ||
                    JSON.stringify(prior.edits) !== JSON.stringify(input.edits)
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'request_conflict',
                            'The request ID was already used for a different draft.',
                            409,
                        ),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            if (input.edits.some((edit) => !validateStrudelDraft(edit.source).ok)) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'invalid_draft',
                        'Draft source did not pass Studio syntax and limits.',
                        422,
                    ),
                });
            }

            if (Object.values(session.requests).some((request) => request.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'draft_pending',
                        'Wait for the browser to acknowledge the pending draft.',
                        409,
                    ),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item: HostedPendingMultiTrackDraft = {
                kind: 'multi_track',
                requestId: input.requestId,
                baseRevision: input.baseRevision,
                edits: input.edits.map((edit) => ({ trackId: edit.trackId, source: edit.source })),
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: id,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }

    /**
     * Propose a single-track character-range draft (`[start, end)` UTF-16 offsets with exact `expected` slice)
     * for browser review with `draft` scope. Server checks order:
     * `400 invalid_input` -> dedup / `409 request_conflict` -> `409 revision_conflict` ->
     * `409 range_conflict` -> `422 invalid_draft` (with diagnostics when available) ->
     * `409 draft_pending` -> `429 session_limit`.
     */
    async submitRangeDraft(
        sessionId: string,
        token: unknown,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_draft', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.clientTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!session.scopes.includes('draft')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('draft'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = hostedRangeDraftRequestSchema.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.data;
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    existing.direct ||
                    !('kind' in prior) ||
                    prior.kind !== 'range' ||
                    prior.trackId !== input.trackId ||
                    prior.baseRevision !== input.baseRevision ||
                    prior.start !== input.start ||
                    prior.end !== input.end ||
                    prior.expected !== input.expected ||
                    prior.replacement !== input.replacement
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'request_conflict',
                            'The request ID was already used for a different draft.',
                            409,
                        ),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            const spliced = spliceHostedRange(session.snapshot.tracks[input.trackId], input);
            if (!spliced.ok) {
                return preserveSweep({
                    ok: false,
                    error:
                        spliced.code === 'range_conflict'
                            ? new HostedPairingError(
                                  'range_conflict',
                                  'Read the track again: the selected text or offsets do not match.',
                                  409,
                              )
                            : new HostedPairingError(
                                  'invalid_draft',
                                  'Draft source did not pass Studio syntax and limits.',
                                  422,
                              ),
                });
            }

            const checked = validateStrudelDraft(spliced.source);
            if (!checked.ok) {
                const diagnostics =
                    checked.diagnostics.length > 0
                        ? toHostedDiagnostics([{ trackId: input.trackId, diagnostics: checked.diagnostics }])
                        : undefined;
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'invalid_draft',
                        'Draft source did not pass Studio syntax and limits.',
                        422,
                        diagnostics,
                    ),
                });
            }

            if (Object.values(session.requests).some((request) => request.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'draft_pending',
                        'Wait for the browser to acknowledge the pending draft.',
                        409,
                    ),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item: HostedPendingRangeDraft = {
                kind: 'range',
                requestId: input.requestId,
                trackId: input.trackId,
                baseRevision: input.baseRevision,
                start: input.start,
                end: input.end,
                expected: input.expected,
                replacement: input.replacement,
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: id,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }

    /** Check the status (`pending`, `staged`, `rejected`, or `expired`) of a submitted draft request. */
    async getRequestStatus(
        sessionId: string,
        token: unknown,
        requestId: string,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_status', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);
        const session = await this.store.getSession(id);
        const currentNow = this.now();
        if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: currentNow, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('draft')) {
            this.emit({
                event: 'scope_rejected',
                at: currentNow,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('draft');
        }
        const validRequestId = parseInput(hostedRequestIdSchema, requestId);
        const request = getOwnEntry(session.requests, validRequestId);
        if (!request) {
            throw new HostedPairingError('request_not_found', 'There is no draft request with that ID in this session.', 404);
        }
        const receipt = projectReceipt(request, currentNow);
        this.emit({
            event: 'draft_status_read',
            at: currentNow,
            sessionId: session.sessionId,
            projectId: session.projectId,
            requestId: receipt.requestId,
            status: receipt.status,
        });
        return receipt;
    }

    /**
     * Queue a short-lived perform command (`transport` or `dj`) for an IDE client
     * with the explicit `perform` scope. Never mutates tracks or revision; identical retries
     * deduplicate cleanly without creating duplicates.
     */
    async submitCommand(
        sessionId: string,
        token: unknown,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_command', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SubmitCommandOutcome =
            | {
                  ok: true;
                  deduplicated: boolean;
                  projectId: string;
                  action: HostedCommandV12['action'];
                  value: HostedCommandReceipt;
              }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitCommandOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.clientTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!session.scopes.includes('perform')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('perform'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = hostedCommandRequestSchemaV12.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.data;
            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: SubmitCommandOutcome): HostedStoreMutationResult<SubmitCommandOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, input.requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(input.command)) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'request_conflict',
                            'The request ID was already used for a different command.',
                            409,
                        ),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    action: existing.command.action,
                    value: projectCommandReceipt(existing, currentNow),
                });
            }

            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxCommandsPerSession}-command limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const record: StoredHostedPerformCommand = {
                requestId: input.requestId,
                command: structuredClone(input.command),
                delivered: false,
                status: 'pending',
                expiresAt: Math.min(currentNow + this.performCommandTtlMs, session.expiresAt),
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            session.commands = { ...commands, [record.requestId]: record };

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    action: record.command.action,
                    value: projectCommandReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'command_deduplicated' : 'command_submitted',
            at: now,
            sessionId: id,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
            commandAction: outcome.action,
        });
        return outcome.value;
    }

    /** Check the status (`pending`, `scheduled`, `rejected`, or `expired`) of a submitted perform command. */
    async getCommandStatus(
        sessionId: string,
        token: unknown,
        requestId: string,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const now = this.now();
        await this.enforceRateLimit('agent_command_status', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);
        const session = await this.store.getSession(id);
        const currentNow = this.now();
        if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: currentNow, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('perform')) {
            this.emit({
                event: 'scope_rejected',
                at: currentNow,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('perform');
        }
        const validRequestId = parseInput(hostedRequestIdSchema, requestId);
        const command = getOwnEntry(session.commands, validRequestId);
        if (!command) {
            throw new HostedPairingError('request_not_found', 'There is no perform command with that ID in this session.', 404);
        }
        const receipt = projectCommandReceipt(command, currentNow);
        this.emit({
            event: 'command_status_read',
            at: currentNow,
            sessionId: session.sessionId,
            projectId: session.projectId,
            requestId: receipt.requestId,
            status: receipt.status,
            commandAction: command.command.action,
        });
        return receipt;
    }

    /**
     * Browser-owner heartbeat, snapshot publication, draft/command delivery, and acknowledgements.
     * Requires the owner bearer token and the exact origin that started the session.
     */
    async syncBrowser(
        sessionId: string,
        ownerOrigin: string,
        token: unknown,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedSyncResult> {
        const now = this.now();
        await this.enforceRateLimit('owner_sync', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type SyncOutcome =
            | {
                  ok: true;
                  projectId: string;
                  value: HostedSyncResult;
                  ackAudit?: { requestId: string; status: 'staged' | 'armed' | 'applied' | 'expired' | 'rejected' };
                  autoRejectedRequestId?: string;
                  commandAckAudit?: {
                      requestId: string;
                      status: 'scheduled' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedCommandV12['action'];
                  };
                  commandUpdateAudit?: {
                      requestId: string;
                      status: 'completed' | 'cancelled';
                      commandAction: HostedCommandV12['action'];
                  };
                  deliveredCommandAudit?: { requestId: string; commandAction: HostedCommandV12['action'] };
              }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SyncOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.ownerTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (session.ownerOrigin !== ownerOrigin) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: invalidOriginError(),
                        auditEvent: 'origin_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const parsed = hostedSyncSchemaV12.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const { snapshot, ack, commandAck, commandUpdate } = parsed.data;
            const sweptDrafts = sweepRequestExpiries(session, currentNow);
            const sweptCommands = sweepCommandExpiries(session, currentNow);
            const swept = sweptDrafts || sweptCommands;
            const preserveSweep = (result: SyncOutcome): HostedStoreMutationResult<SyncOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            if (
                snapshot.revision < session.snapshot.revision ||
                (snapshot.revision === session.snapshot.revision &&
                    STUDIO_TRACKS.some((role) => snapshot.tracks[role] !== session.snapshot.tracks[role]))
            ) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'This browser snapshot no longer matches the latest session revision.',
                        409,
                    ),
                });
            }

            const priorSeen: Partial<Record<HostedLane, StoredHostedLaneFingerprint>> = {
                ...collectLaneFingerprints(session.snapshot),
                ...(session.seenSnapshots ?? {}),
            };
            const nextLaneFingerprints = collectLaneFingerprints(snapshot);
            for (const lane of HOSTED_LANES) {
                const nextFp = nextLaneFingerprints[lane];
                const prevFp = priorSeen[lane];
                if (
                    nextFp &&
                    prevFp &&
                    (nextFp.revision < prevFp.revision ||
                        (nextFp.revision === prevFp.revision && nextFp.digest !== prevFp.digest))
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'revision_conflict',
                            'This browser snapshot no longer matches the latest session revision.',
                            409,
                        ),
                    });
                }
            }

            const ackTarget = ack ? getOwnEntry(session.requests, ack.requestId) : undefined;
            const completingReview = ackTarget?.direct && ackTarget.status === 'staged' &&
                (ack?.status === 'applied' || ack?.status === 'rejected');
            const timed = ackTarget?.direct && 'performance' in ackTarget.draft && ackTarget.draft.performance;
            const completingArmed = timed && ackTarget.status === 'armed' && (ack?.status === 'applied' || ack?.status === 'expired');
            const timedStatus = ack?.status === 'armed' || ack?.status === 'expired' || ack?.targetBar !== undefined || ack?.actualBar !== undefined;
            if (ack && ((!timed && timedStatus) || !ackTarget?.delivered ||
                (!completingReview && !completingArmed && !['pending', 'expired', ack.status].includes(ackTarget.status)) ||
                (ack.status === 'applied' && (!ackTarget.direct || !session.scopes.includes('control'))))) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('invalid_ack', 'The browser cannot acknowledge this draft status.', 409),
                });
            }

            const commandAckTarget = commandAck ? getOwnEntry(session.commands, commandAck.requestId) : undefined;
            const willAcceptCommandAck = Boolean(
                commandAck &&
                    session.scopes.includes('perform') &&
                    commandAckTarget &&
                    commandAckTarget.delivered &&
                    commandAckTarget.status === 'pending' &&
                    commandAckTarget.expiresAt > currentNow,
            );

            const commandUpdateTarget = commandUpdate ? getOwnEntry(session.commands, commandUpdate.requestId) : undefined;
            if (commandUpdate) {
                const effectiveStatus =
                    willAcceptCommandAck && commandAck && commandAck.requestId === commandUpdate.requestId
                        ? commandAck.status
                        : commandUpdateTarget?.status;
                const isIdempotentReplay =
                    commandUpdateTarget !== undefined &&
                    effectiveStatus === commandUpdate.status &&
                    (commandUpdate.status === 'completed' || commandUpdateTarget.reason === commandUpdate.reason);
                const canApplyUpdate =
                    session.scopes.includes('perform') &&
                    commandUpdateTarget !== undefined &&
                    commandUpdateTarget.delivered &&
                    expectsCommandUpdate(commandUpdateTarget.command) &&
                    (effectiveStatus === 'scheduled' || isIdempotentReplay);
                if (!canApplyUpdate) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('invalid_ack', 'The browser cannot update this command status.', 409),
                    });
                }
            }

            let ackAudit: { requestId: string; status: 'staged' | 'armed' | 'applied' | 'expired' | 'rejected' } | undefined;
            if (ack && ackTarget && (ackTarget.status === 'pending' || completingReview || completingArmed || (timed && ackTarget.status === 'expired' && ack.status !== 'armed'))) {
                // Acknowledging `staged` records that the browser queued the draft for review;
                // it never implies automatic application. A manual local apply may advance
                // the snapshot revision before this ack arrives.
                ackTarget.status = ack.status;
                ackTarget.targetBar = ack.targetBar;
                ackTarget.actualBar = ack.actualBar;
                ackTarget.reason = ack.reason;
                ackTarget.diagnostics = ack.diagnostics ? structuredClone(ack.diagnostics) : undefined;
                ackTarget.updatedAt = currentNow;
                ackAudit = { requestId: ack.requestId, status: ack.status };
            }

            let commandAckResult: HostedCommandAckResult | undefined;
            let commandAckAudit:
                | {
                      requestId: string;
                      status: 'scheduled' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedCommandV12['action'];
                  }
                | undefined;
            if (commandAck) {
                if (willAcceptCommandAck && commandAckTarget) {
                    commandAckTarget.status = commandAck.status;
                    commandAckTarget.reason = commandAck.reason;
                    commandAckTarget.updatedAt = currentNow;
                    commandAckResult = { requestId: commandAck.requestId, accepted: true };
                    commandAckAudit = {
                        requestId: commandAck.requestId,
                        status: commandAck.status,
                        accepted: true,
                        commandAction: commandAckTarget.command.action,
                    };
                } else {
                    commandAckResult = { requestId: commandAck.requestId, accepted: false };
                    commandAckAudit = {
                        requestId: commandAck.requestId,
                        status: commandAck.status,
                        accepted: false,
                        commandAction: commandAckTarget?.command.action,
                    };
                }
            }

            let commandUpdateAudit:
                | {
                      requestId: string;
                      status: 'completed' | 'cancelled';
                      commandAction: HostedCommandV12['action'];
                  }
                | undefined;
            if (commandUpdate && commandUpdateTarget && commandUpdateTarget.status === 'scheduled') {
                commandUpdateTarget.status = commandUpdate.status;
                commandUpdateTarget.reason = commandUpdate.status === 'cancelled' ? commandUpdate.reason : undefined;
                commandUpdateTarget.updatedAt = currentNow;
                commandUpdateAudit = {
                    requestId: commandUpdate.requestId,
                    status: commandUpdate.status,
                    commandAction: commandUpdateTarget.command.action,
                };
            }

            const mergedSeen: Partial<Record<HostedLane, StoredHostedLaneFingerprint>> = {
                ...priorSeen,
                ...nextLaneFingerprints,
            };
            session.snapshot = copyHostedSnapshot(snapshot);
            if (!session.pluginDeckRequests) delete session.snapshot.decks;
            session.seenSnapshots = Object.keys(mergedSeen).length > 0 ? mergedSeen : undefined;
            session.lastBrowserSyncAt = currentNow;

            const paired = session.clientTokenHash !== undefined;
            let pendingItem: HostedPairingPendingItem | null = null;
            let autoRejectedRequestId: string | undefined;
            const pending = Object.values(session.requests).find((request) => request.status === 'pending');
            if (pending) {
                // The browser has the latest editable buffer and gives the musician a review
                // when a direct edit conflicts. Keep the originally authorized revision intact.
                if (pending.direct && session.scopes.includes('control') &&
                    (!('kind' in pending.draft) || pending.draft.kind !== 'mixer' || snapshot.mixer)) {
                    pending.delivered = true;
                    pending.updatedAt = currentNow;
                    pendingItem = structuredClone(pending.draft);
                } else if ('kind' in pending.draft && pending.draft.kind === 'multi_track') {
                    if (pending.draft.baseRevision !== snapshot.revision) {
                        pending.status = 'rejected';
                        pending.reason = 'The browser project changed before the draft was acknowledged.';
                        pending.updatedAt = currentNow;
                        autoRejectedRequestId = pending.draft.requestId;
                    } else {
                        pending.delivered = true;
                        pending.updatedAt = currentNow;
                        pendingItem = structuredClone(pending.draft);
                    }
                } else if ('kind' in pending.draft && pending.draft.kind === 'range') {
                    if (
                        pending.draft.baseRevision !== snapshot.revision ||
                        !spliceHostedRange(snapshot.tracks[pending.draft.trackId], pending.draft).ok
                    ) {
                        pending.status = 'rejected';
                        pending.reason = 'The browser project changed before the draft was acknowledged.';
                        pending.updatedAt = currentNow;
                        autoRejectedRequestId = pending.draft.requestId;
                    } else {
                        pending.delivered = true;
                        pending.updatedAt = currentNow;
                        pendingItem = structuredClone(pending.draft);
                    }
                } else if ('kind' in pending.draft) {
                    const lane = pending.draft.kind;
                    const laneSnapshot = snapshot[lane];
                    if (!laneSnapshot) {
                        pending.status = 'rejected';
                        pending.reason = `The browser stopped sharing the ${lane} lane before delivery.`;
                        pending.updatedAt = currentNow;
                        autoRejectedRequestId = pending.draft.requestId;
                    } else if (
                        HOSTED_LANE_HAS_BASE_REVISION[lane] &&
                        (pending.draft.plan as { baseRevision: number }).baseRevision !==
                            hostedLaneSnapshotRevision(lane, laneSnapshot)
                    ) {
                        pending.status = 'rejected';
                        pending.reason = 'The browser project changed before the draft was acknowledged.';
                        pending.updatedAt = currentNow;
                        autoRejectedRequestId = pending.draft.requestId;
                    } else {
                        pending.delivered = true;
                        pending.updatedAt = currentNow;
                        pendingItem = structuredClone(pending.draft);
                    }
                } else if (pending.draft.baseRevision !== snapshot.revision) {
                    pending.status = 'rejected';
                    pending.reason = 'The browser project changed before the draft was acknowledged.';
                    pending.updatedAt = currentNow;
                    autoRejectedRequestId = pending.draft.requestId;
                } else {
                    pending.delivered = true;
                    pending.updatedAt = currentNow;
                    pendingItem = structuredClone(pending.draft);
                }
            }

            let deliveredCommand: HostedDeliveredCommand | null = null;
            let deliveredCommandAudit: { requestId: string; commandAction: HostedCommandV12['action'] } | undefined;
            if (session.scopes.includes('perform') && session.commands) {
                const nextCommand = Object.values(session.commands)
                    .filter((entry) => entry.status === 'pending' && entry.expiresAt > currentNow)
                    .sort((a, b) => a.createdAt - b.createdAt)[0];
                if (nextCommand) {
                    nextCommand.delivered = true;
                    nextCommand.updatedAt = currentNow;
                    deliveredCommand = {
                        requestId: nextCommand.requestId,
                        command: structuredClone(nextCommand.command),
                        ttlMs: Math.max(0, nextCommand.expiresAt - currentNow),
                    };
                    deliveredCommandAudit = {
                        requestId: nextCommand.requestId,
                        commandAction: nextCommand.command.action,
                    };
                }
            }

            const includeCommandField = session.scopes.includes('perform') || commandAckResult !== undefined;
            const value: HostedSyncResult = {
                ...(paired && session.pluginDeckRequests ? {
                    deckCommand: syncDeckRequests(session.pluginDeckRequests, parsed.data.deckAck, currentNow),
                } : {}),
                paired,
                pending: pendingItem,
                ...(pendingItem && pending?.direct && session.scopes.includes('control') ? { direct: true as const } : {}),
                ...(includeCommandField ? { command: deliveredCommand } : {}),
                ...(commandAckResult ? { commandAckResult } : {}),
            };

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    projectId: session.projectId,
                    value,
                    ackAudit,
                    autoRejectedRequestId,
                    commandAckAudit,
                    commandUpdateAudit,
                    deliveredCommandAudit,
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        if (outcome.ackAudit) {
            this.emit({
                event: 'draft_acknowledged',
                at: now,
                sessionId: id,
                projectId: outcome.projectId,
                requestId: outcome.ackAudit.requestId,
                status: outcome.ackAudit.status,
            });
        }
        if (outcome.autoRejectedRequestId) {
            this.emit({
                event: 'draft_auto_rejected',
                at: now,
                sessionId: id,
                projectId: outcome.projectId,
                requestId: outcome.autoRejectedRequestId,
                status: 'rejected',
            });
        }
        if (outcome.commandAckAudit) {
            this.emit({
                event: outcome.commandAckAudit.accepted ? 'command_acknowledged' : 'command_ack_rejected',
                at: now,
                sessionId: id,
                projectId: outcome.projectId,
                requestId: outcome.commandAckAudit.requestId,
                status: outcome.commandAckAudit.status,
                commandAction: outcome.commandAckAudit.commandAction,
                accepted: outcome.commandAckAudit.accepted,
            });
        }
        if (outcome.commandUpdateAudit) {
            this.emit({
                event: 'command_updated',
                at: now,
                sessionId: id,
                projectId: outcome.projectId,
                requestId: outcome.commandUpdateAudit.requestId,
                status: outcome.commandUpdateAudit.status,
                commandAction: outcome.commandUpdateAudit.commandAction,
            });
        }
        if (outcome.deliveredCommandAudit) {
            this.emit({
                event: 'command_delivered',
                at: now,
                sessionId: id,
                projectId: outcome.projectId,
                requestId: outcome.deliveredCommandAudit.requestId,
                status: 'pending',
                commandAction: outcome.deliveredCommandAudit.commandAction,
            });
        }
        this.emit({ event: 'browser_synced', at: now, sessionId: id, projectId: outcome.projectId });
        return outcome.value;
    }

    /** Immediately revoke a pairing session from the browser owner, invalidating client access and any pending draft. */
    async revokeSession(
        sessionId: string,
        ownerOrigin: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedRevokeResult> {
        const now = this.now();
        await this.enforceRateLimit('owner_revoke', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type RevokeOutcome =
            | { ok: true; projectId: string; value: HostedRevokeResult }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<RevokeOutcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.ownerTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (session.ownerOrigin !== ownerOrigin) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: invalidOriginError(),
                        auditEvent: 'origin_rejected',
                        projectId: session.projectId,
                    },
                };
            }
            return {
                kind: 'delete',
                result: { ok: true, projectId: session.projectId, value: { revoked: true } },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: id,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({ event: 'session_revoked', at: now, sessionId: id, projectId: outcome.projectId });
        return outcome.value;
    }

    /** Purge expired sessions from the backing store. */
    async pruneExpired(): Promise<number> {
        return this.store.pruneExpired({ now: this.now(), browserLeaseMs: this.browserLeaseMs });
    }

    private ensureMcpStore() {
        if (
            !this.store.createMcpSession ||
            !this.store.getMcpSession ||
            !this.store.updateMcpSession ||
            !this.store.deleteMcpSession
        ) {
            throw new HostedPairingError('storage_unavailable', 'Hosted MCP session storage is unavailable.', 503);
        }
        return {
            createMcpSession: this.store.createMcpSession.bind(this.store),
            getMcpSession: this.store.getMcpSession.bind(this.store),
            updateMcpSession: this.store.updateMcpSession.bind(this.store),
            deleteMcpSession: this.store.deleteMcpSession.bind(this.store),
        };
    }

    initializeMcpSession(context?: HostedCallContext) {
        return this.createMcpSession(false, context);
    }

    initializePluginPairing(context?: HostedCallContext) {
        return this.createMcpSession(true, context);
    }

    private async createMcpSession(browserApproval: boolean, context?: HostedCallContext) {
        const now = this.now();
        await this.enforceRateLimit('mcp_initialize', context, now);
        const mcpStore = this.ensureMcpStore();
        const mcpSessionId = randomBytes(32).toString('base64url');
        const mcpSessionHash = hashSecret(mcpSessionId);
        const unpairedExpiresAt = now + this.pairTtlMs;

        const record: StoredHostedMcpSession = {
            schemaVersion: 1,
            version: 1,
            mcpSessionHash,
            createdAt: now,
            unpairedExpiresAt,
            ...(browserApproval ? { browserApproval: true as const } : {}),
            sentDrafts: {},
        };
        await mcpStore.createMcpSession(record, {
            now,
            browserLeaseMs: this.browserLeaseMs,
            maxActiveMcpSessions: this.maxActiveMcpSessions,
        });
        this.emit({ event: 'mcp_session_initialized', at: now });
        return { mcpSessionId, unpairedExpiresAt };
    }

    /** Called by the same-origin approval page after the musician explicitly consents. */
    async approvePluginPairing(
        rawMcpSessionId: unknown, ownerOrigin: string, owner: { sessionId: string; ownerToken: string; allowDecks?: boolean },
        context?: HostedCallContext,
    ): Promise<{ sessionId: string; scopes: HostedPairingScope[]; expiresAt: number }> {
        await this.enforceRateLimit('pair_redeem', context, this.now());
        if (!hostedBearerSchema.safeParse(rawMcpSessionId).success ||
            !hostedSessionIdSchema.safeParse(owner.sessionId).success ||
            !hostedBearerSchema.safeParse(owner.ownerToken).success) throw unauthorizedError();
        if (!this.store.commitPluginPairing) {
            throw new HostedPairingError('storage_unavailable', 'Studio connection approval is unavailable.', 503);
        }
        const mcpStore = this.ensureMcpStore();
        const mcpHash = hashSecret(rawMcpSessionId as string);
        for (let attempt = 0; attempt < 8; attempt++) {
            const [browser, mcp] = await Promise.all([this.store.getSession(owner.sessionId), mcpStore.getMcpSession(mcpHash)]);
            const now = this.now();
            if (!browser || !mcp?.browserApproval || !verifySecretHash(browser.ownerTokenHash, owner.ownerToken) ||
                isHostedSessionExpired(browser, now, this.browserLeaseMs)) throw unauthorizedError();
            if (browser.ownerOrigin !== ownerOrigin) throw invalidOriginError();
            if (!browser.scopes.includes('control')) throw insufficientScopeError('control');

            const grant = { sessionId: browser.sessionId, scopes: [...browser.scopes], expiresAt: browser.expiresAt };
            if (mcp.pairingSessionId === browser.sessionId && verifyHexDigest(browser.mcpSessionHash, mcpHash)) return grant;
            if (mcp.unpairedExpiresAt <= now) throw unauthorizedError();
            if (mcp.pairingSessionId || browser.clientTokenHash || browser.mcpSessionHash) {
                throw new HostedPairingError('already_paired', 'This request or studio is already connected.', 409);
            }
            // The owner browser determines its paired status from this hashed sentinel.
            // Discard its random preimage so this flow never issues a legacy client token.
            const nextBrowser = { ...browser, pairCodeHash: undefined, mcpSessionHash: mcpHash,
                ...(owner.allowDecks ? {pluginDeckRequests: {}} : {}),
                clientTokenHash: hashSecret(randomBytes(32).toString('base64url')) };
            const nextMcp = { ...mcp, pairingSessionId: browser.sessionId };
            const deadline = Math.min(mcp.unpairedExpiresAt, browser.expiresAt, browser.pairExpiresAt,
                browser.lastBrowserSyncAt + this.browserLeaseMs);
            if (await this.store.commitPluginPairing(nextBrowser, nextMcp, () => deadline - this.now())) {
                this.emit({ event: 'mcp_session_paired', at: now, sessionId: browser.sessionId, projectId: browser.projectId });
                return grant;
            }
        }
        throw new HostedPairingError('pairing_busy', 'The studio connection changed. Retry this approval.', 409);
    }

    /** Validate a hosted MCP session for protocol requests (`ping`, `tools/list`, notifications) or `tools/call`. */
    async resolveMcpSession(
        rawMcpSessionId: unknown,
        context?: HostedCallContext,
        mode: 'protocol' | 'tool' = 'protocol',
    ): Promise<{
        mcpSessionHash: string;
        mcpSession: StoredHostedMcpSession;
        pairingSession: StoredHostedSession | null;
        now: number;
    }> {
        const now = this.now();
        await this.enforceRateLimit('mcp_request', context, now);
        const mcpStore = this.ensureMcpStore();
        const parsedId = hostedBearerSchema.safeParse(rawMcpSessionId);
        if (!parsedId.success) {
            throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
        }
        const mcpSessionHash = hashSecret(parsedId.data);
        let mcpSession = await mcpStore.getMcpSession(mcpSessionHash);
        if (!mcpSession) {
            throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
        }

        if (!mcpSession.pairingSessionId) {
            const currentNow = this.now();
            if (mcpSession.unpairedExpiresAt <= currentNow) {
                // A browser approval can finish after this read but before pruning.
                // Check the current record under the store's version guard.
                mcpSession = await mcpStore.updateMcpSession<StoredHostedMcpSession | null>(mcpSessionHash, latest =>
                    latest?.pairingSessionId ? { kind: 'noop', result: latest } : { kind: 'delete', result: null });
                if (!mcpSession) {
                    this.emit({ event: 'mcp_session_terminated', at: currentNow, errorCode: 'session_expired' });
                    throw new HostedPairingError('mcp_session_not_found', 'Unpaired MCP session expired.', 404);
                }
            }
            if (!mcpSession.pairingSessionId) return { mcpSessionHash, mcpSession, pairingSession: null, now: currentNow };
        }

        const pairingSession = await this.store.getSession(mcpSession.pairingSessionId);
        const currentNow = this.now();
        const pairingInvalid =
            !pairingSession ||
            isHostedSessionExpired(pairingSession, currentNow, this.browserLeaseMs) ||
            !verifyHexDigest(pairingSession.mcpSessionHash, mcpSessionHash);

        if (pairingInvalid) {
            await mcpStore.deleteMcpSession(mcpSessionHash);
            if (pairingSession && isHostedSessionExpired(pairingSession, currentNow, this.browserLeaseMs)) {
                await this.store.updateSession(pairingSession.sessionId, (latest) =>
                    latest && isHostedSessionExpired(latest, this.now(), this.browserLeaseMs)
                        ? { kind: 'delete', result: undefined }
                        : { kind: 'noop', result: undefined },
                );
            }
            this.emit({
                event: 'mcp_session_terminated',
                at: currentNow,
                sessionId: mcpSession.pairingSessionId,
                errorCode: 'unauthorized',
            });
            if (mode === 'tool') {
                throw unauthorizedError();
            }
            throw new HostedPairingError('mcp_session_not_found', 'MCP session terminated.', 404);
        }

        return { mcpSessionHash, mcpSession, pairingSession, now: currentNow };
    }

    /** Explicitly terminate a hosted MCP session (`DELETE /api/studio/v1/mcp`). */
    async terminateMcpSession(rawMcpSessionId: unknown, context?: HostedCallContext): Promise<void> {
        const now = this.now();
        await this.enforceRateLimit('mcp_request', context, now);
        const mcpStore = this.ensureMcpStore();
        const parsedId = hostedBearerSchema.safeParse(rawMcpSessionId);
        if (!parsedId.success) {
            throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
        }
        const removed = await mcpStore.deleteMcpSession(hashSecret(parsedId.data));
        if (!removed) {
            throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
        }
        this.emit({ event: 'mcp_session_terminated', at: now });
    }

    /**
     * Redeem a single-use pairing code directly inside the server for a hosted MCP session.
     * The IDE bearer token is NEVER returned to the caller or persisted in plaintext.
     */
    async mcpRedeemPairing(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<{ sessionId: string; scopes: HostedPairingScope[]; expiresAt: number }> {
        const { mcpSessionHash, mcpSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (mcpSession.browserApproval || mcpSession.pairingSessionId) {
            throw new HostedPairingError('invalid_pair_code', 'This session cannot redeem a studio code.', 401);
        }
        await this.enforceRateLimit('pair_redeem', context, now);
        const mcpStore = this.ensureMcpStore();

        const parsedCode = hostedRedeemSchema.safeParse(rawArgs);
        if (!parsedCode.success) {
            this.emit({ event: 'pair_redeem_failed', at: now, errorCode: 'invalid_pair_code' });
            throw new HostedPairingError('invalid_pair_code', 'The pairing code is invalid, expired or already redeemed.', 401);
        }
        const { code } = parsedCode.data;
        const codeHash = hashSecret(code);

        type McpRedeemOutcome =
            | { ok: true; projectId: string; value: { sessionId: string; scopes: HostedPairingScope[]; expiresAt: number } }
            | { ok: false };

        const outcome = await this.store.redeemByCodeHash<McpRedeemOutcome>(codeHash, (session) => {
            const currentNow = this.now();
            if (!session) return { kind: 'noop', result: { ok: false } };
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false } };
            }
            if (!verifySecretHash(session.pairCodeHash, code)) {
                return { kind: 'noop', result: { ok: false } };
            }
            // Populate `clientTokenHash` from an ephemeral discarded secret so browser `paired` status
            // behaves identically while zero bearer tokens ever leave the server.
            const internalEphemeralSecret = randomBytes(32).toString('base64url');
            const nextSession: StoredHostedSession = {
                ...session,
                pairCodeHash: undefined,
                clientTokenHash: hashSecret(internalEphemeralSecret),
                mcpSessionHash,
            };
            return {
                kind: 'commit',
                session: nextSession,
                result: {
                    ok: true,
                    projectId: session.projectId,
                    value: {
                        sessionId: session.sessionId,
                        scopes: [...session.scopes],
                        expiresAt: session.expiresAt,
                    },
                },
            };
        });

        if (!outcome.ok) {
            this.emit({ event: 'pair_redeem_failed', at: now, errorCode: 'invalid_pair_code' });
            throw new HostedPairingError('invalid_pair_code', 'The pairing code is invalid, expired or already redeemed.', 401);
        }

        await mcpStore.updateMcpSession(mcpSessionHash, (current) => {
            if (!current) {
                throw new HostedPairingError('unauthorized', 'This studio pairing is invalid, expired or revoked.', 401);
            }
            return {
                kind: 'commit',
                session: {
                    ...current,
                    pairingSessionId: outcome.value.sessionId,
                    sentDrafts: {},
                },
                result: undefined,
            };
        });

        this.emit({
            event: 'mcp_session_paired',
            at: now,
            sessionId: outcome.value.sessionId,
            projectId: outcome.projectId,
        });
        return outcome.value;
    }

    async mcpGetProject(rawMcpSessionId: unknown, context?: HostedCallContext): Promise<HostedPairingSnapshot> {
        const { pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_read', context, now);
        if (!pairingSession.scopes.includes('read')) {
            this.emit({
                event: 'scope_rejected',
                at: now,
                sessionId: pairingSession.sessionId,
                projectId: pairingSession.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('read');
        }
        this.emit({ event: 'project_read', at: now, sessionId: pairingSession.sessionId, projectId: pairingSession.projectId });
        const snapshot = copyHostedSnapshot(pairingSession.snapshot);
        if (!pairingSession.pluginDeckRequests) delete snapshot.decks;
        return snapshot;
    }

    async mcpControlDecks(rawId: unknown, requestId: string, rawCommand: unknown, context?: HostedCallContext): Promise<DeckRequestReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawId, context, 'tool');
        if (!pairingSession) throw new HostedPairingError('not_paired', 'Authorize this panel first.', 401);
        await this.enforceRateLimit('agent_command', context, now);
        parseInput(hostedRequestIdSchema, requestId);
        const command = parseInput(deckCommandSchema, rawCommand);
        return this.store.updateSession<DeckRequestReceipt>(pairingSession.sessionId, session => {
            const at = this.now();
            if (!session || isHostedSessionExpired(session, at, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) throw unauthorizedError();
            const entries = session.pluginDeckRequests;
            if (!entries || !session.scopes.includes('control')) throw new HostedPairingError('decks_not_shared', 'Authorize the DJ decks in this panel first.', 403);
            const existing = getOwnEntry(entries, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) throw new HostedPairingError('request_conflict', 'This ID already belongs to a different DJ command.', 409);
                return { kind: 'noop', result: deckStatus(existing, at) };
            }
            if (!session.snapshot.decks) throw new HostedPairingError('decks_unavailable', 'Open the DJ view in the authorized tab.', 409);
            if (Object.keys(entries).length >= this.maxCommandsPerSession) throw new HostedPairingError('session_limit', 'The DJ session command limit was reached.', 429);
            const receipt: DeckRequestReceipt = { requestId, status: 'pending' };
            session.pluginDeckRequests = { ...entries, [requestId]: { requestId, command, expiresAt: at + this.performCommandTtlMs, receipt, delivered: false } };
            return { kind: 'commit', session, result: receipt };
        });
    }

    async mcpProposeDraft(rawMcpSessionId: unknown, rawDraft: unknown, context?: HostedCallContext): Promise<HostedDraftReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_draft', context, now);
        const mcpStore = this.ensureMcpStore();

        const parsedDraft = hostedDraftRequestSchema.safeParse(rawDraft);
        if (!parsedDraft.success) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const input = parsedDraft.data;

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const requiredScope = context?.directControl ? 'control' : 'draft';
            if (!session.scopes.includes(requiredScope)) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError(requiredScope),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    Boolean(existing.direct) !== Boolean(context?.directControl) ||
                    JSON.stringify('performance' in prior ? prior.performance : undefined) !== JSON.stringify(context?.performance) ||
                    'kind' in prior ||
                    prior.trackId !== input.trackId ||
                    prior.source !== input.source ||
                    prior.baseRevision !== input.baseRevision
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different draft.', 409),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            if (!validateStrudelDraft(input.source).ok) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('invalid_draft', 'Draft source did not pass Studio syntax and limits.', 422),
                });
            }

            if (context?.performance && (!context.directControl || !session.snapshot.performance)) {
                return preserveSweep({ok: false, error: new HostedPairingError('performance_unavailable', 'This studio has no live performance clock.', 409)});
            }

            if (Object.values(session.requests).some((req) => req.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('draft_pending', 'Wait for the browser to acknowledge the pending draft.', 409),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const draft: HostedPairingDraft = {
                requestId: input.requestId,
                trackId: input.trackId,
                source: input.source,
                baseRevision: input.baseRevision,
                ...(context?.performance ? {performance: context.performance} : {}),
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft,
                delivered: false,
                ...(context?.directControl ? { direct: true as const } : {}),
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, draft.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        const sentEntry: StoredHostedMcpSentDraft = {
            trackId: input.trackId,
            baseRevision: input.baseRevision,
            source: input.source,
        };
        await mcpStore.updateMcpSession(mcpSessionHash, (current) => {
            if (!current) return { kind: 'noop', result: undefined };
            return {
                kind: 'commit',
                session: {
                    ...current,
                    sentDrafts: { ...current.sentDrafts, [input.requestId]: sentEntry },
                },
                result: undefined,
            };
        });

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }

    async mcpGetRequestStatus(
        rawMcpSessionId: unknown,
        rawRequestId: unknown,
        context?: HostedCallContext,
    ): Promise<Record<string, unknown>> {
        const { mcpSession, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_status', context, now);
        const parsedReqId = hostedRequestIdSchema.safeParse(rawRequestId);
        if (!parsedReqId.success) {
            throw new HostedPairingError('invalid_request_id', 'requestId must match ^[A-Za-z0-9_-]{1,80}$.', 400);
        }
        const requestId = parsedReqId.data;
        const direct = getOwnEntry(pairingSession.requests, requestId);
        if (context?.directControl && (!direct?.direct || context.deckReceipt)) {
            const entry = getOwnEntry(pairingSession.pluginDeckRequests, requestId);
            if (entry) {
                const receipt = deckStatus(entry, now);
                return { ...receipt, expiresAt: entry.expiresAt, applied: receipt.status === 'pending' && entry.delivered ? null : receipt.status === 'applied' };
            }
            if (context.deckReceipt) return { requestId, status: null, applied: null };
        }
        if (context?.directControl && !direct?.direct) {
            // Public edit receipts never describe requests from the legacy review lanes.
            return { requestId, status: null, applied: null };
        }
        if (direct?.direct) {
            if (!pairingSession.scopes.includes('control')) throw insufficientScopeError('control');
            const receipt = projectReceipt(direct, now);
            // Only a browser commit is evidence that an immediate edit was applied.
            const awaitingConfirmation = direct.delivered && (receipt.status === 'pending' || (receipt.status === 'expired' && receipt.actualBar === undefined));
            return { ...receipt, applied: awaitingConfirmation ? null : receipt.status === 'applied' };
        }
        const sent = getOwnEntry(mcpSession.sentDrafts, requestId);
        if (!sent) {
            const structuredRequest = getOwnEntry(pairingSession.requests, requestId);
            if (structuredRequest && 'kind' in structuredRequest.draft) {
                if (!pairingSession.scopes.includes('draft')) {
                    throw insufficientScopeError('draft');
                }
                const receipt = projectReceipt(structuredRequest, now);
                if (structuredRequest.draft.kind === 'multi_track') {
                    const multiDraft = structuredRequest.draft;
                    const canRead = pairingSession.scopes.includes('read');
                    const snapshot = copyHostedSnapshot(pairingSession.snapshot);
                    const isOpen = receipt.status === 'pending' || receipt.status === 'staged';
                    const applied = canRead
                        ? isOpen &&
                          snapshot.revision > multiDraft.baseRevision &&
                          multiDraft.edits.every(
                              (edit) =>
                                  canonicalHostedStudioSource(snapshot.tracks[edit.trackId]) ===
                                  canonicalHostedStudioSource(edit.source),
                          )
                        : null;
                    this.emit({
                        event: 'draft_status_read',
                        at: now,
                        sessionId: pairingSession.sessionId,
                        projectId: pairingSession.projectId,
                        requestId: receipt.requestId,
                        status: receipt.status,
                    });
                    return {
                        ...receipt,
                        kind: 'multi_track',
                        baseRevision: multiDraft.baseRevision,
                        edits: structuredClone(multiDraft.edits),
                        ...(canRead ? { revision: snapshot.revision } : {}),
                        applied,
                    };
                }
                if (structuredRequest.draft.kind === 'range') {
                    this.emit({
                        event: 'draft_status_read',
                        at: now,
                        sessionId: pairingSession.sessionId,
                        projectId: pairingSession.projectId,
                        requestId: receipt.requestId,
                        status: receipt.status,
                    });
                    return {
                        ...receipt,
                        kind: 'range',
                        applied: null,
                    };
                }
                this.emit({
                    event: 'draft_status_read',
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: pairingSession.projectId,
                    requestId: receipt.requestId,
                    status: receipt.status,
                    lane: structuredRequest.draft.kind,
                });
                return {
                    ...receipt,
                    kind: structuredRequest.draft.kind,
                    applied: null,
                };
            }
            return { requestId, status: null, applied: null };
        }
        if (!pairingSession.scopes.includes('draft')) {
            throw insufficientScopeError('draft');
        }
        if (!pairingSession.scopes.includes('read')) {
            throw insufficientScopeError('read');
        }
        const request = getOwnEntry(pairingSession.requests, requestId);
        if (!request) {
            throw new HostedPairingError('request_not_found', 'There is no draft request with that ID in this session.', 404);
        }
        const receipt = projectReceipt(request, now);
        const snapshot = copyHostedSnapshot(pairingSession.snapshot);
        const isOpen = receipt.status === 'pending' || receipt.status === 'staged';
        const applied =
            isOpen &&
            snapshot.revision > sent.baseRevision &&
            canonicalHostedStudioSource(snapshot.tracks[sent.trackId]) === canonicalHostedStudioSource(sent.source);

        this.emit({
            event: 'draft_status_read',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: pairingSession.projectId,
            requestId: receipt.requestId,
            status: receipt.status,
        });
        return {
            ...receipt,
            ...('kind' in request.draft && request.draft.kind === 'range' ? { kind: 'range' as const } : {}),
            trackId: sent.trackId,
            baseRevision: sent.baseRevision,
            source: sent.source,
            revision: snapshot.revision,
            applied,
        };
    }

    async mcpSubmitTransport(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const unknownKeys = Object.keys(candidate).filter((k) => k !== 'action' && k !== 'requestId');
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const parsedAction = hostedTransportActionSchema.safeParse(candidate.action);
        if (!parsedAction.success) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }
        const action = parsedAction.data;

        type SubmitCommandOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitCommandOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            if (!session.scopes.includes('perform')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('perform'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: SubmitCommandOutcome): HostedStoreMutationResult<SubmitCommandOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (existing.command.type !== 'transport' || existing.command.action !== action) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectCommandReceipt(existing, currentNow),
                });
            }

            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxCommandsPerSession}-command limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const record: StoredHostedPerformCommand = {
                requestId,
                command: { type: 'transport', action },
                delivered: false,
                status: 'pending',
                expiresAt: Math.min(currentNow + this.performCommandTtlMs, session.expiresAt),
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            session.commands = { ...commands, [record.requestId]: record };
            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectCommandReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'command_deduplicated' : 'command_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
            commandAction: action,
        });
        return outcome.value;
    }

    async mcpGetCommandStatus(
        rawMcpSessionId: unknown,
        rawRequestId: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_command_status', context, now);
        if (!pairingSession.scopes.includes('perform')) {
            this.emit({
                event: 'scope_rejected',
                at: now,
                sessionId: pairingSession.sessionId,
                projectId: pairingSession.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('perform');
        }
        const validRequestId = parseInput(hostedRequestIdSchema, rawRequestId);
        const command = getOwnEntry(pairingSession.commands, validRequestId);
        if (!command) {
            throw new HostedPairingError('request_not_found', 'There is no perform command with that ID in this session.', 404);
        }
        const receipt = projectCommandReceipt(command, now);
        this.emit({
            event: 'command_status_read',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: pairingSession.projectId,
            requestId: receipt.requestId,
            status: receipt.status,
            commandAction: command.command.action,
        });
        return receipt;
    }

    /**
     * Propose a structured lane draft (`arrangement`, `ssnn`, `voice`, `mixer`, or `dj`)
     * over hosted MCP (`draft` scope). Reuses `parseHostedLaneRequest` from `hostedLanes.ts`
     * and never returns any bearer token.
     */
    async mcpProposeLaneDraft(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_draft', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const unknownKeys = Object.keys(candidate).filter((k) => k !== 'lane' && k !== 'plan' && k !== 'requestId');
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        if (typeof candidate.lane !== 'string' || !(HOSTED_LANES as readonly string[]).includes(candidate.lane)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const lane = candidate.lane as HostedLane;
        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }
        const parsedLane = parseHostedLaneRequest(lane, { requestId, plan: candidate.plan });
        if (!parsedLane.ok) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const input = parsedLane.value;
        if (context?.directControl) {
            const mixer = lane === 'mixer' ? parseHostedLaneRequest('mixer', { requestId, plan: candidate.plan }) : null;
            if (!mixer?.ok || !mixer.value.plan.operations.every(op =>
                op.type === 'set_gain' || op.type === 'set_mute' || op.type === 'set_solo')) {
                throw new HostedPairingError('invalid_input', 'Studio control accepts track gain, mute and solo only for the mixer.', 400);
            }
        }

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const requiredScope = context?.directControl ? 'control' : 'draft';
            if (!session.scopes.includes(requiredScope)) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError(requiredScope),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    Boolean(existing.direct) !== Boolean(context?.directControl) ||
                    JSON.stringify('performance' in prior ? prior.performance : undefined) !== JSON.stringify(context?.performance) ||
                    !('kind' in prior) ||
                    prior.kind === 'multi_track' ||
                    prior.kind === 'range' ||
                    prior.kind !== lane ||
                    JSON.stringify(prior.plan) !== JSON.stringify(input.plan)
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different draft.', 409),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            const laneSnapshot = session.snapshot[lane];
            if (!laneSnapshot) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        HOSTED_LANE_UNAVAILABLE_CODES[lane],
                        `The browser is not sharing the ${lane} lane in this session.`,
                        409,
                    ),
                });
            }

            if (HOSTED_LANE_HAS_BASE_REVISION[lane]) {
                const baseRevision = (input.plan as { baseRevision: number }).baseRevision;
                if (baseRevision !== hostedLaneSnapshotRevision(lane, laneSnapshot)) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError(
                            'revision_conflict',
                            'The browser project changed; read a fresh revision before submitting.',
                            409,
                        ),
                    });
                }
            }

            if (context?.performance && (!context.directControl || !session.snapshot.performance)) {
                return preserveSweep({ok: false, error: new HostedPairingError('performance_unavailable', 'This studio has no live performance clock.', 409)});
            }

            if (Object.values(session.requests).some((req) => req.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('draft_pending', 'Wait for the browser to acknowledge the pending draft.', 409),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item = {
                kind: lane,
                requestId: input.requestId,
                plan: structuredClone(input.plan),
                ...(context?.performance ? {performance: context.performance} : {}),
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            } as HostedPendingLaneItem;
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                ...(context?.directControl ? { direct: true as const } : {}),
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
            lane,
        });
        return outcome.value;
    }

    /**
     * Queue a short-lived DJ perform command (`play`, `perform_transition`, or `stop`)
     * over hosted MCP (`perform` scope). Validated strictly via `hostedCommandRequestSchemaV12`.
     */
    async mcpSubmitDjCommand(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const unknownKeys = Object.keys(candidate).filter(
            (k) => k !== 'action' && k !== 'deck' && k !== 'planRequestId' && k !== 'requestId',
        );
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }

        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }

        const commandCandidate: Record<string, unknown> = {
            type: 'dj',
            action: candidate.action,
            ...(candidate.deck !== undefined ? { deck: candidate.deck } : {}),
            ...(candidate.planRequestId !== undefined ? { planRequestId: candidate.planRequestId } : {}),
        };
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({
            requestId,
            command: commandCandidate,
        });
        if (!parsedReq.success || parsedReq.data.command.type !== 'dj') {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const command = parsedReq.data.command;

        type SubmitCommandOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitCommandOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            if (!session.scopes.includes('perform')) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError('perform'),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: SubmitCommandOutcome): HostedStoreMutationResult<SubmitCommandOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectCommandReceipt(existing, currentNow),
                });
            }

            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxCommandsPerSession}-command limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const record: StoredHostedPerformCommand = {
                requestId,
                command: structuredClone(command),
                delivered: false,
                status: 'pending',
                expiresAt: Math.min(currentNow + this.performCommandTtlMs, session.expiresAt),
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            session.commands = { ...commands, [record.requestId]: record };
            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectCommandReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'command_deduplicated' : 'command_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
            commandAction: command.action,
        });
        return outcome.value;
    }

    /**
     * Propose a multi-track draft (2..5 distinct tracks at one `baseRevision`) over hosted MCP
     * (`draft` scope). Validated via `hostedMultiTrackDraftRequestSchema` and `validateStrudelDraft`.
     */
    async mcpProposeMultiTrackDraft(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_draft', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const unknownKeys = Object.keys(candidate).filter(
            (k) => k !== 'baseRevision' && k !== 'edits' && k !== 'requestId',
        );
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }

        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }

        const parsed = hostedMultiTrackDraftRequestSchema.safeParse({
            requestId,
            baseRevision: candidate.baseRevision,
            edits: candidate.edits,
        });
        if (!parsed.success) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const input = parsed.data;

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const requiredScope = context?.directControl ? 'control' : 'draft';
            if (!session.scopes.includes(requiredScope)) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError(requiredScope),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    Boolean(existing.direct) !== Boolean(context?.directControl) ||
                    JSON.stringify('performance' in prior ? prior.performance : undefined) !== JSON.stringify(context?.performance) ||
                    !('kind' in prior) ||
                    prior.kind !== 'multi_track' ||
                    prior.baseRevision !== input.baseRevision ||
                    JSON.stringify(prior.edits) !== JSON.stringify(input.edits)
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different draft.', 409),
                    });
                }
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            if (input.edits.some((edit) => !validateStrudelDraft(edit.source).ok)) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('invalid_draft', 'Draft source did not pass Studio syntax and limits.', 422),
                });
            }

            if (context?.performance && (!context.directControl || !session.snapshot.performance)) {
                return preserveSweep({ok: false, error: new HostedPairingError('performance_unavailable', 'This studio has no live performance clock.', 409)});
            }

            if (Object.values(session.requests).some((req) => req.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('draft_pending', 'Wait for the browser to acknowledge the pending draft.', 409),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item: HostedPendingMultiTrackDraft = {
                kind: 'multi_track',
                requestId: input.requestId,
                baseRevision: input.baseRevision,
                edits: input.edits.map((edit) => ({ trackId: edit.trackId, source: edit.source })),
                ...(context?.performance ? {performance: context.performance} : {}),
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                ...(context?.directControl ? { direct: true as const } : {}),
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }

    /**
     * Propose a single-track character-range draft over hosted MCP (`draft` scope).
     * Records the spliced track source in the MCP session's `sentDrafts` so `hosted_request_status`
     * can accurately derive `applied` after Apply and Undo.
     */
    async mcpProposeRangeDraft(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_draft', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowedKeys = new Set(['requestId', 'trackId', 'baseRevision', 'start', 'end', 'expected', 'replacement']);
        const unknownKeys = Object.keys(candidate).filter((k) => !allowedKeys.has(k));
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }

        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }

        const parsed = hostedRangeDraftRequestSchema.safeParse({
            requestId,
            trackId: candidate.trackId,
            baseRevision: candidate.baseRevision,
            start: candidate.start,
            end: candidate.end,
            expected: candidate.expected,
            replacement: candidate.replacement,
        });
        if (!parsed.success) {
            throw new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
        }
        const input = parsed.data;

        type SubmitOutcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedDraftReceipt; splicedSource?: string }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitOutcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const requiredScope = context?.directControl ? 'control' : 'draft';
            if (!session.scopes.includes(requiredScope)) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: insufficientScopeError(requiredScope),
                        auditEvent: 'scope_rejected',
                        projectId: session.projectId,
                    },
                };
            }

            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    Boolean(existing.direct) !== Boolean(context?.directControl) ||
                    !('kind' in prior) ||
                    prior.kind !== 'range' ||
                    prior.trackId !== input.trackId ||
                    prior.baseRevision !== input.baseRevision ||
                    prior.start !== input.start ||
                    prior.end !== input.end ||
                    prior.expected !== input.expected ||
                    prior.replacement !== input.replacement
                ) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('request_conflict', 'The request ID was already used for a different draft.', 409),
                    });
                }
                const retrySplice =
                    input.baseRevision === session.snapshot.revision
                        ? spliceHostedRange(session.snapshot.tracks[input.trackId], input)
                        : undefined;
                return preserveSweep({
                    ok: true,
                    deduplicated: true,
                    projectId: session.projectId,
                    value: projectReceipt(existing, currentNow),
                    ...(retrySplice?.ok ? { splicedSource: retrySplice.source } : {}),
                });
            }

            if (input.baseRevision !== session.snapshot.revision) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'revision_conflict',
                        'The browser project changed; read a fresh revision before submitting.',
                        409,
                    ),
                });
            }

            const spliced = spliceHostedRange(session.snapshot.tracks[input.trackId], input);
            if (!spliced.ok) {
                return preserveSweep({
                    ok: false,
                    error:
                        spliced.code === 'range_conflict'
                            ? new HostedPairingError(
                                  'range_conflict',
                                  'Read the track again: the selected text or offsets do not match.',
                                  409,
                              )
                            : new HostedPairingError(
                                  'invalid_draft',
                                  'Draft source did not pass Studio syntax and limits.',
                                  422,
                              ),
                });
            }

            const checked = validateStrudelDraft(spliced.source);
            if (!checked.ok) {
                const diagnostics =
                    checked.diagnostics.length > 0
                        ? toHostedDiagnostics([{ trackId: input.trackId, diagnostics: checked.diagnostics }])
                        : undefined;
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'invalid_draft',
                        'Draft source did not pass Studio syntax and limits.',
                        422,
                        diagnostics,
                    ),
                });
            }

            if (Object.values(session.requests).some((req) => req.status === 'pending')) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('draft_pending', 'Wait for the browser to acknowledge the pending draft.', 409),
                });
            }

            if (Object.keys(session.requests).length >= this.maxRequestsPerSession) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError(
                        'session_limit',
                        `This pairing reached its ${this.maxRequestsPerSession}-request limit. Create a new pairing to continue.`,
                        429,
                    ),
                });
            }

            const item: HostedPendingRangeDraft = {
                kind: 'range',
                requestId: input.requestId,
                trackId: input.trackId,
                baseRevision: input.baseRevision,
                start: input.start,
                end: input.end,
                expected: input.expected,
                replacement: input.replacement,
                expiresAt: Math.min(currentNow + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft: item,
                delivered: false,
                ...(context?.directControl ? { direct: true as const } : {}),
                status: 'pending',
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            setOwnEntry(session.requests, item.requestId, record);

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, currentNow),
                    splicedSource: spliced.source,
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') {
                await mcpStore.deleteMcpSession(mcpSessionHash);
            }
            if (outcome.auditEvent) {
                this.emit({
                    event: outcome.auditEvent,
                    at: now,
                    sessionId: pairingSession.sessionId,
                    projectId: outcome.projectId,
                    errorCode: outcome.error.code,
                });
            }
            throw outcome.error;
        }

        if (outcome.splicedSource !== undefined) {
            const sentEntry: StoredHostedMcpSentDraft = {
                trackId: input.trackId,
                baseRevision: input.baseRevision,
                source: outcome.splicedSource,
            };
            await mcpStore.updateMcpSession(mcpSessionHash, (current) => {
                if (!current) return { kind: 'noop', result: undefined };
                return {
                    kind: 'commit',
                    session: {
                        ...current,
                        sentDrafts: { ...current.sentDrafts, [input.requestId]: sentEntry },
                    },
                    result: undefined,
                };
            });
        }

        this.emit({
            event: outcome.deduplicated ? 'draft_deduplicated' : 'draft_submitted',
            at: now,
            sessionId: pairingSession.sessionId,
            projectId: outcome.projectId,
            requestId: outcome.value.requestId,
            status: outcome.value.status,
        });
        return outcome.value;
    }
}
