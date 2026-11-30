import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';
import { STUDIO_TRACKS } from '../commands';
import { validateStrudelDraft } from '../strudelDraft';
import {
    isHostedSessionExpired,
    type HostedPairingStore,
    type HostedStoreMutationResult,
    type StoredHostedDraftRequest,
    type StoredHostedPerformCommand,
    type StoredHostedSession,
} from './store';
import {
    copyHostedSnapshot,
    HOSTED_PAIRING_DEFAULTS,
    hostedBearerSchema,
    hostedCommandRequestSchema,
    hostedDraftRequestSchema,
    hostedRedeemSchema,
    hostedRequestIdSchema,
    hostedSessionIdSchema,
    hostedStartPairingSchema,
    hostedSyncSchema,
    HostedPairingError,
    type HostedCommandAckResult,
    type HostedCommandReceipt,
    type HostedDeliveredCommand,
    type HostedDraftReceipt,
    type HostedPairingAuditEvent,
    type HostedPairingDraft,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedRateLimitAction,
    type HostedRateLimiter,
    type HostedRedeemResult,
    type HostedRevokeResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
    type HostedTransportAction,
} from './types';

export interface HostedPairingServiceOptions {
    store: HostedPairingStore;
    now?: () => number;
    sessionTtlMs?: number;
    pairTtlMs?: number;
    commandTtlMs?: number;
    performCommandTtlMs?: number;
    browserLeaseMs?: number;
    maxActiveSessions?: number;
    maxRequestsPerSession?: number;
    maxCommandsPerSession?: number;
    rateLimiter?: HostedRateLimiter;
    onEvent?: (event: HostedPairingAuditEvent) => void;
}

export interface HostedCallContext {
    rateLimitKey?: string;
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

function sweepRequestExpiries(session: StoredHostedSession, now: number): boolean {
    let changed = false;
    for (const request of Object.values(session.requests)) {
        if (request.status === 'pending' && request.draft.expiresAt <= now) {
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
    const status = request.status === 'pending' && request.draft.expiresAt <= now ? 'expired' : request.status;
    return {
        requestId: request.draft.requestId,
        status,
        expiresAt: request.draft.expiresAt,
        ...(request.reason ? { reason: request.reason } : {}),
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
        const input = parseInput(hostedStartPairingSchema, raw);
        const sessionId = randomUUID();
        const projectId = input.projectId ?? randomUUID();
        const code = randomBytes(18).toString('base64url');
        const ownerToken = randomBytes(32).toString('base64url');
        const expiresAt = now + this.sessionTtlMs;
        const pairExpiresAt = Math.min(now + this.pairTtlMs, expiresAt);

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
            snapshot: copyHostedSnapshot(input.snapshot),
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
            if (!session) {
                return { kind: 'noop', result: { ok: false } };
            }
            if (isHostedSessionExpired(session, now, this.browserLeaseMs)) {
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
        if (!session || isHostedSessionExpired(session, now, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: now, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('read')) {
            this.emit({
                event: 'scope_rejected',
                at: now,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('read');
        }
        this.emit({ event: 'project_read', at: now, sessionId: session.sessionId, projectId: session.projectId });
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
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, now, this.browserLeaseMs)) {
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
            const swept = sweepRequestExpiries(session, now);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = session.requests[input.requestId];
            if (existing) {
                const prior = existing.draft;
                if (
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
                    value: projectReceipt(existing, now),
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
                expiresAt: Math.min(now + this.commandTtlMs, session.expiresAt),
            };
            const record: StoredHostedDraftRequest = {
                draft,
                delivered: false,
                status: 'pending',
                createdAt: now,
                updatedAt: now,
            };
            session.requests[draft.requestId] = record;

            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    deduplicated: false,
                    projectId: session.projectId,
                    value: projectReceipt(record, now),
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
        if (!session || isHostedSessionExpired(session, now, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: now, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('draft')) {
            this.emit({
                event: 'scope_rejected',
                at: now,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('draft');
        }
        const validRequestId = parseInput(hostedRequestIdSchema, requestId);
        const request = session.requests[validRequestId];
        if (!request) {
            throw new HostedPairingError('request_not_found', 'There is no draft request with that ID in this session.', 404);
        }
        const receipt = projectReceipt(request, now);
        this.emit({
            event: 'draft_status_read',
            at: now,
            sessionId: session.sessionId,
            projectId: session.projectId,
            requestId: receipt.requestId,
            status: receipt.status,
        });
        return receipt;
    }

    /**
     * Queue a short-lived transport perform command (`start` | `stop`) for an IDE client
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
                  action: HostedTransportAction;
                  value: HostedCommandReceipt;
              }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SubmitCommandOutcome>(id, (session) => {
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, now, this.browserLeaseMs)) {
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

            const parsed = hostedCommandRequestSchema.safeParse(raw);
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
            const swept = sweepCommandExpiries(session, now);
            const preserveSweep = (result: SubmitCommandOutcome): HostedStoreMutationResult<SubmitCommandOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const commands = session.commands ?? {};
            const existing = commands[input.requestId];
            if (existing) {
                if (
                    existing.command.type !== input.command.type ||
                    existing.command.action !== input.command.action
                ) {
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
                    value: projectCommandReceipt(existing, now),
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
                command: { type: input.command.type, action: input.command.action },
                delivered: false,
                status: 'pending',
                expiresAt: Math.min(now + this.performCommandTtlMs, session.expiresAt),
                createdAt: now,
                updatedAt: now,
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
                    value: projectCommandReceipt(record, now),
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
        if (!session || isHostedSessionExpired(session, now, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
            this.emit({ event: 'auth_rejected', at: now, sessionId: id, errorCode: 'unauthorized' });
            throw unauthorizedError();
        }
        if (!session.scopes.includes('perform')) {
            this.emit({
                event: 'scope_rejected',
                at: now,
                sessionId: session.sessionId,
                projectId: session.projectId,
                errorCode: 'insufficient_scope',
            });
            throw insufficientScopeError('perform');
        }
        const validRequestId = parseInput(hostedRequestIdSchema, requestId);
        const command = session.commands?.[validRequestId];
        if (!command) {
            throw new HostedPairingError('request_not_found', 'There is no perform command with that ID in this session.', 404);
        }
        const receipt = projectCommandReceipt(command, now);
        this.emit({
            event: 'command_status_read',
            at: now,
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
                  ackAudit?: { requestId: string; status: 'staged' | 'rejected' };
                  autoRejectedRequestId?: string;
                  commandAckAudit?: {
                      requestId: string;
                      status: 'scheduled' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedTransportAction;
                  };
                  deliveredCommandAudit?: { requestId: string; commandAction: HostedTransportAction };
              }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<SyncOutcome>(id, (session) => {
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, now, this.browserLeaseMs)) {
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

            const parsed = hostedSyncSchema.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const { snapshot, ack, commandAck } = parsed.data;
            const sweptDrafts = sweepRequestExpiries(session, now);
            const sweptCommands = sweepCommandExpiries(session, now);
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

            let ackAudit: { requestId: string; status: 'staged' | 'rejected' } | undefined;
            if (ack) {
                const target = session.requests[ack.requestId];
                if (!target || !target.delivered || !['pending', 'expired', ack.status].includes(target.status)) {
                    return preserveSweep({
                        ok: false,
                        error: new HostedPairingError('invalid_ack', 'The browser cannot acknowledge this draft status.', 409),
                    });
                }
                if (target.status === 'pending') {
                    // Acknowledging `staged` records that the browser queued the draft for review;
                    // it never implies automatic application. A manual local apply may advance
                    // the snapshot revision before this ack arrives.
                    target.status = ack.status;
                    target.reason = ack.reason;
                    target.updatedAt = now;
                    ackAudit = { requestId: ack.requestId, status: ack.status };
                }
            }

            let commandAckResult: HostedCommandAckResult | undefined;
            let commandAckAudit:
                | {
                      requestId: string;
                      status: 'scheduled' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedTransportAction;
                  }
                | undefined;
            if (commandAck) {
                const target = session.commands?.[commandAck.requestId];
                if (
                    session.scopes.includes('perform') &&
                    target &&
                    target.delivered &&
                    target.status === 'pending' &&
                    target.expiresAt > now
                ) {
                    target.status = commandAck.status;
                    target.reason = commandAck.reason;
                    target.updatedAt = now;
                    commandAckResult = { requestId: commandAck.requestId, accepted: true };
                    commandAckAudit = {
                        requestId: commandAck.requestId,
                        status: commandAck.status,
                        accepted: true,
                        commandAction: target.command.action,
                    };
                } else {
                    commandAckResult = { requestId: commandAck.requestId, accepted: false };
                    commandAckAudit = {
                        requestId: commandAck.requestId,
                        status: commandAck.status,
                        accepted: false,
                        commandAction: target?.command.action,
                    };
                }
            }

            session.snapshot = copyHostedSnapshot(snapshot);
            session.lastBrowserSyncAt = now;

            const paired = session.clientTokenHash !== undefined;
            let pendingDraft: HostedPairingDraft | null = null;
            let autoRejectedRequestId: string | undefined;
            const pending = Object.values(session.requests).find((request) => request.status === 'pending');
            if (pending) {
                if (pending.draft.baseRevision !== snapshot.revision) {
                    pending.status = 'rejected';
                    pending.reason = 'The browser project changed before the draft was acknowledged.';
                    pending.updatedAt = now;
                    autoRejectedRequestId = pending.draft.requestId;
                } else {
                    pending.delivered = true;
                    pending.updatedAt = now;
                    pendingDraft = structuredClone(pending.draft);
                }
            }

            let deliveredCommand: HostedDeliveredCommand | null = null;
            let deliveredCommandAudit: { requestId: string; commandAction: HostedTransportAction } | undefined;
            if (session.scopes.includes('perform') && session.commands) {
                const nextCommand = Object.values(session.commands)
                    .filter((entry) => entry.status === 'pending' && entry.expiresAt > now)
                    .sort((a, b) => a.createdAt - b.createdAt)[0];
                if (nextCommand) {
                    nextCommand.delivered = true;
                    nextCommand.updatedAt = now;
                    deliveredCommand = {
                        requestId: nextCommand.requestId,
                        command: { type: nextCommand.command.type, action: nextCommand.command.action },
                        ttlMs: Math.max(0, nextCommand.expiresAt - now),
                    };
                    deliveredCommandAudit = {
                        requestId: nextCommand.requestId,
                        commandAction: nextCommand.command.action,
                    };
                }
            }

            const includeCommandField = session.scopes.includes('perform') || commandAckResult !== undefined;
            const value: HostedSyncResult = {
                paired,
                pending: pendingDraft,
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
            if (!session) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (isHostedSessionExpired(session, now, this.browserLeaseMs)) {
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
}
