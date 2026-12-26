import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { STUDIO_TRACKS } from './commands';
import { validateStrudelDraft } from './strudelDraft';
import { arrangementPlanSchema, arrangementSnapshotSchema } from './arrangementPlan';
import { ssnnPresetPlanSchema, ssnnSnapshotSchema } from './ssnnPlan';
import { voicePresetPlanSchema, voiceSnapshotSchema } from './voicePlan';
import { mixerPlanSchema, mixerSnapshotSchema } from './mixerPlan';
import { gardenComparisonSnapshotSchema, gardenVariationReceiptSchema, gardenVariationRequestSchema, type GardenVariationReceipt } from './gardenPaired';
import type { StudioPairingPending } from './browser-pairing-types';
import {
    EDITOR_COMMAND_TTL_MS, approvalIdFor, checkAssistantEdit, editorCommandResultSchema, editorCommandSchema, editorError, editorSnapshotSchema,
    editorTargetError, lineDiff, normalizeEditorSource, type EditorCommand, type EditorCommandResult, type EditorFailure, type EditorSnapshot,
} from './editorBridge';

const pairCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
const sessionIdSchema = z.uuid();
const bearerSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const requestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const sourceSchema = z.string().max(32_768);
const scopeSchema = z.enum(['read', 'draft', 'edit', 'perform']);
const snapshotSchema = z.strictObject({
    revision: revisionSchema,
    tracks: z.strictObject({
        drums: sourceSchema, bass: sourceSchema, melody: sourceSchema, voice: sourceSchema, fx: sourceSchema,
    }),
    arrangement: arrangementSnapshotSchema.optional(),
    ssnn: ssnnSnapshotSchema.optional(),
    voice: voiceSnapshotSchema.optional(),
    mixer: mixerSnapshotSchema.optional(),
    garden: gardenComparisonSnapshotSchema.optional(),
    editor: editorSnapshotSchema.optional(),
});
const consentSchema = z.strictObject({
    scopes: z.array(scopeSchema).min(1).max(4).refine((scopes) => new Set(scopes).size === scopes.length),
    snapshot: snapshotSchema,
});
const requestSchema = z.strictObject({
    requestId: requestIdSchema,
    trackId: z.enum(STUDIO_TRACKS),
    source: z.string().max(4096),
    baseRevision: revisionSchema,
});
const arrangementRequestSchema = z.strictObject({
    requestId: requestIdSchema,
    plan: arrangementPlanSchema,
});
const ssnnRequestSchema = z.strictObject({
    requestId: requestIdSchema,
    plan: ssnnPresetPlanSchema,
});
const voiceRequestSchema = z.strictObject({
    requestId: requestIdSchema,
    plan: voicePresetPlanSchema,
});
const mixerRequestSchema = z.strictObject({
    requestId: requestIdSchema,
    plan: mixerPlanSchema,
});
const ackSchema = z.strictObject({
    requestId: requestIdSchema,
    status: z.enum(['staged', 'rejected']),
    reason: z.string().max(120).optional(),
    garden: gardenVariationReceiptSchema.optional(),
});
const editorRequestSchema = z.strictObject({ requestId: requestIdSchema, command: editorCommandSchema });
const editorAckSchema = z.strictObject({
    requestId: requestIdSchema,
    status: z.enum(['done', 'rejected']),
    result: editorCommandResultSchema,
}).refine((ack) => (ack.status === 'done') === ack.result.ok);
const syncSchema = z.strictObject({ snapshot: snapshotSchema, ack: z.union([ackSchema, editorAckSchema]).optional() });

export type PairingScope = z.infer<typeof scopeSchema>;
export type PairingSnapshot = z.infer<typeof snapshotSchema>;
export type PairingDraft = z.infer<typeof requestSchema> & { expiresAt: number };
type EditorRequest = z.infer<typeof editorRequestSchema>;
type PendingEditorCommand = EditorRequest & { kind: 'editor_command'; expiresAt: number };
type PendingRequest = StudioPairingPending | PendingEditorCommand;
type DraftRequestState = {
    draft: PendingRequest;
    delivered: boolean;
    status: 'pending' | 'staged' | 'done' | 'rejected' | 'expired';
    reason?: string;
    garden?: GardenVariationReceipt;
    result?: EditorCommandResult;
};
type Removal = 'pairing_revoked' | 'pairing_expired' | 'tab_unreachable';
type Tombstone = { owner: Buffer; client?: Buffer; reason: Removal; expiresAt: number };
const SNAPSHOT_LANES = ['arrangement', 'ssnn', 'voice', 'mixer', 'garden'] as const;
type SnapshotLane = typeof SNAPSHOT_LANES[number];
type PlanLane = Exclude<SnapshotLane, 'garden'>;
type Fingerprint = { revision: number; digest: string };
type SessionPlanInput = {
    [Lane in PlanLane]: Omit<Extract<StudioPairingPending, { kind: Lane }>, 'expiresAt'>
}[PlanLane];
const SNAPSHOT_LABELS: Record<SnapshotLane, string> = { arrangement: 'arrangement', ssnn: 'SSNN', voice: 'Voice Lab', mixer: 'mixer', garden: 'Grow' };
type PairingSession = {
    owner: Buffer;
    ownerOrigin?: string;
    client?: Buffer;
    code?: Buffer;
    pairExpiresAt: number;
    expiresAt: number;
    lastBrowserSyncAt: number;
    scopes: PairingScope[];
    snapshot: PairingSnapshot;
    /** Keep independent revision floors even if a later owner snapshot omits a lane. */
    seenSnapshots: Partial<Record<SnapshotLane, Fingerprint>>;
    seenEditorDocuments: Map<string, Fingerprint>;
    requests: Map<string, DraftRequestState>;
};

export class StudioPairingError extends Error {
    constructor(readonly code: string, message: string, readonly status: number, readonly diagnostics?: string[]) {
        super(message);
    }
}

function checkInput<T>(schema: z.ZodType<T>, input: unknown): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new StudioPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400);
    return parsed.data;
}

function hash(secret: string): Buffer {
    return createHash('sha256').update(secret, 'utf8').digest();
}

function sourceHash(source: string) {
    return hash(source).toString('hex');
}

function isEditorCommand(draft: PendingRequest): draft is PendingEditorCommand {
    return 'kind' in draft && draft.kind === 'editor_command';
}

function editorScope(command: EditorCommand): PairingScope {
    return command.action === 'apply' || command.action === 'undo' ? 'edit' : 'perform';
}

function editorFailure(failure: EditorFailure, status = 409) {
    const { code, message, diagnostics } = failure.error;
    return new StudioPairingError(code, message, status, diagnostics);
}

function assertScope(session: PairingSession, scope: PairingScope) {
    if (!session.scopes.includes(scope)) {
        throw new StudioPairingError('insufficient_scope', 'This pairing does not permit ' + scope + ' operations.', 403);
    }
}

function checkEditorSnapshot(editor?: EditorSnapshot) {
    if (editor && (editor.source !== normalizeEditorSource(editor.source) || sourceHash(editor.source) !== editor.sourceHash
        || (editor.documentId === 'live' && editor.revision !== 0))) {
        throw new StudioPairingError('invalid_input', 'The editor snapshot has an invalid source fingerprint.', 400);
    }
}

function editorFingerprintKey(editor: EditorSnapshot) {
    return JSON.stringify([editor.room, editor.documentId]);
}

function verify(secretHash: Buffer | undefined, token: string): boolean {
    return secretHash !== undefined && timingSafeEqual(secretHash, hash(token));
}

function copySnapshot(snapshot: PairingSnapshot): PairingSnapshot {
    return {
        revision: snapshot.revision,
        tracks: { ...snapshot.tracks },
        ...(snapshot.arrangement ? { arrangement: structuredClone(snapshot.arrangement) } : {}),
        ...(snapshot.ssnn ? { ssnn: structuredClone(snapshot.ssnn) } : {}),
        ...(snapshot.voice ? { voice: structuredClone(snapshot.voice) } : {}),
        ...(snapshot.mixer ? { mixer: structuredClone(snapshot.mixer) } : {}),
        ...(snapshot.garden ? { garden: structuredClone(snapshot.garden) } : {}),
        ...(snapshot.editor ? { editor: structuredClone(snapshot.editor) } : {}),
    };
}

function snapshotFingerprints(snapshot: PairingSnapshot) {
    const result: PairingSession['seenSnapshots'] = {};
    for (const lane of SNAPSHOT_LANES) {
        if (lane === 'garden') continue;
        const value = snapshot[lane];
        if (value) {
            // Meter readings and match progress move independently of control revisions.
            const controls = lane === 'mixer' ? { ...value, levels: undefined, effective: undefined }
                : lane === 'ssnn' ? { ...value, match: undefined } : value;
            result[lane] = { revision: (value as { revision: number }).revision, digest: hash(JSON.stringify(controls)).toString('hex') };
        }
    }
    if (snapshot.garden) {
        // Selection, audition, the candidate family, per-slot growth arrays and
        // the unrelated project revision are transient for this lane. Selecting B
        // legitimately changes the displayed growth at the same plant revision.
        // Revision conflicts use only the revisioned plant identity; a project
        // edit must still reach sync so a pending Grow request can be rejected as
        // stale instead of failing the whole sync.
        const { roomId, plantRevision, seed, depth, target } = snapshot.garden;
        result.garden = {
            revision: plantRevision,
            digest: hash(JSON.stringify({ roomId, plantRevision, seed, depth, target })).toString('hex'),
        };
    }
    return result;
}

function validSecret<T>(schema: z.ZodType<T>, input: unknown): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new StudioPairingError('unauthorized', 'Pair this session with the Studio first.', 401);
    return parsed.data;
}

/** In-memory relay for consented local browser sessions. The owner tab executes editor commands. */
export class StudioPairingBroker {
    private readonly sessions = new Map<string, PairingSession>();
    private readonly tombstones = new Map<string, Tombstone>();
    private readonly now;
    private readonly sessionTtlMs;
    private readonly pairTtlMs;
    private readonly commandTtlMs;
    private readonly browserLeaseMs;

    constructor({
        now = Date.now, sessionTtlMs = 20 * 60_000, pairTtlMs = 2 * 60_000, commandTtlMs = 30_000, browserLeaseMs = 30_000,
    }: { now?: () => number; sessionTtlMs?: number; pairTtlMs?: number; commandTtlMs?: number; browserLeaseMs?: number } = {}) {
        this.now = now;
        this.sessionTtlMs = sessionTtlMs;
        this.pairTtlMs = pairTtlMs;
        this.commandTtlMs = commandTtlMs;
        this.browserLeaseMs = browserLeaseMs;
    }

    private remove(id: string, session: PairingSession, reason: Removal, now: number) {
        this.sessions.delete(id);
        this.tombstones.set(id, { owner: session.owner, client: session.client, reason, expiresAt: now + 10 * 60_000 });
    }

    private sweep() {
        const now = this.now();
        for (const [id, removed] of this.tombstones) {
            if (removed.expiresAt <= now) this.tombstones.delete(id);
        }
        for (const [id, session] of this.sessions) {
            if (session.expiresAt <= now || (!session.client && session.pairExpiresAt <= now)) {
                this.remove(id, session, 'pairing_expired', now);
                continue;
            }
            if (session.lastBrowserSyncAt + this.browserLeaseMs <= now) {
                this.remove(id, session, 'tab_unreachable', now);
                continue;
            }
            for (const request of session.requests.values()) {
                if (request.status === 'pending' && request.draft.expiresAt <= now) request.status = 'expired';
            }
        }
        return now;
    }

    private authorize(sessionId: string, token: unknown, owner: boolean, scope?: PairingScope) {
        this.sweep();
        const secret = validSecret(bearerSchema, token);
        const id = validSecret(sessionIdSchema, sessionId);
        const session = this.sessions.get(id);
        if (!session || !verify(owner ? session.owner : session.client, secret)) {
            const removed = this.tombstones.get(id);
            if (removed && verify(owner ? removed.owner : removed.client, secret)) {
                throw editorFailure(editorError(removed.reason), 401);
            }
            throw new StudioPairingError('unauthorized', 'This studio pairing is invalid, expired or revoked.', 401);
        }
        if (scope) assertScope(session, scope);
        return session;
    }

    private authorizeOwner(sessionId: string, token: unknown, origin?: string) {
        const session = this.authorize(sessionId, token, true);
        if (session.ownerOrigin !== origin) {
            throw new StudioPairingError('invalid_origin', 'Reconnect from the local Studio origin that created this pairing.', 403);
        }
        return session;
    }

    /** HTTP callers provide the exact allowlisted Origin from the consent request. */
    consent(raw: unknown, ownerOrigin?: string) {
        const now = this.sweep();
        const { scopes, snapshot } = checkInput(consentSchema, raw);
        checkEditorSnapshot(snapshot.editor);
        const editor = snapshot.editor;
        if (this.sessions.size >= 32) throw new StudioPairingError('capacity', 'Too many local pairings. Close an existing connection.', 429);
        const sessionId = randomUUID();
        const code = randomBytes(18).toString('base64url');
        const ownerToken = randomBytes(32).toString('base64url');
        const expiresAt = now + this.sessionTtlMs;
        const pairExpiresAt = Math.min(now + this.pairTtlMs, expiresAt);
        this.sessions.set(sessionId, {
            owner: hash(ownerToken), ownerOrigin, code: hash(code), pairExpiresAt, expiresAt, lastBrowserSyncAt: now, scopes,
            snapshot: copySnapshot(snapshot), requests: new Map(),
            seenSnapshots: snapshotFingerprints(snapshot),
            seenEditorDocuments: editor ? new Map([[editorFingerprintKey(editor), { revision: editor.revision, digest: editor.sourceHash }]]) : new Map(),
        });
        return { sessionId, ownerToken, code, expiresAt, pairExpiresAt };
    }

    redeem(raw: unknown) {
        this.sweep();
        const { code } = checkInput(z.strictObject({ code: pairCodeSchema }), raw);
        for (const [sessionId, session] of this.sessions) {
            if (verify(session.code, code)) {
                const token = randomBytes(32).toString('base64url');
                session.code = undefined;
                session.client = hash(token);
                return {
                    sessionId, token, scopes: [...session.scopes], expiresAt: session.expiresAt,
                    ...(session.snapshot.editor && session.scopes.includes('read') ? {
                        room: session.snapshot.editor.room, documentLabel: session.snapshot.editor.label,
                    } : {}),
                };
            }
        }
        throw new StudioPairingError('invalid_pair_code', 'The pairing code is invalid, expired or already redeemed.', 401);
    }

    inspect(sessionId: string, token: unknown) {
        const session = this.authorize(sessionId, token, false, 'read');
        return copySnapshot(session.snapshot);
    }

    submitEditorCommand(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false);
        const input = checkInput(editorRequestSchema, raw);
        const { command, requestId } = input;
        assertScope(session, editorScope(command));
        // Successful apply and undo receipts include the full resulting source.
        if (command.action === 'apply' || command.action === 'undo') assertScope(session, 'read');
        const previous = session.requests.get(requestId);
        if (previous) {
            if (!isEditorCommand(previous.draft) || JSON.stringify(previous.draft.command) !== JSON.stringify(command)) {
                throw editorFailure(editorError('request_conflict'));
            }
            return this.projectStatus(previous);
        }

        const editor = session.snapshot.editor;
        if (!editor) throw editorFailure(editorError('editor_not_shared'));
        const conflict = editorTargetError(editor, command);
        if (conflict) throw editorFailure(conflict);
        if (command.action === 'apply') {
            const validation = checkAssistantEdit(editor.source, command.newSource);
            const hashMismatch = normalizeEditorSource(command.newSource) !== command.newSource || sourceHash(command.newSource) !== command.newSourceHash;
            if (!validation.ok || hashMismatch) {
                const diagnostics = hashMismatch ? [...validation.diagnostics, 'The new source does not match its fingerprint.'] : validation.diagnostics;
                throw editorFailure(editorError('invalid_code', undefined, diagnostics), 422);
            }
            if (approvalIdFor({ sessionId, ...command }, sourceHash) !== command.approvalId ||
                lineDiff(editor.source, command.newSource).diff !== command.diff) {
                throw editorFailure(editorError('approval_mismatch'));
            }
        }
        return this.enqueue(session, {
            ...input, kind: 'editor_command', expiresAt: Math.min(this.now() + EDITOR_COMMAND_TTL_MS, this.requestExpiry(session)),
        });
    }

    submitDraft(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const input = checkInput(requestSchema, raw);
        const previous = session.requests.get(input.requestId);
        if (previous) {
            const prior = previous.draft;
            if ('kind' in prior || prior.trackId !== input.trackId || prior.source !== input.source || prior.baseRevision !== input.baseRevision) {
                throw new StudioPairingError('request_conflict', 'The request ID was already used for a different draft.', 409);
            }
            return this.projectStatus(previous);
        }
        if (input.baseRevision !== session.snapshot.revision) {
            throw new StudioPairingError('revision_conflict', 'The browser project changed; read a fresh revision before submitting.', 409);
        }
        if (!validateStrudelDraft(input.source).ok) {
            throw new StudioPairingError('invalid_draft', 'Draft source did not pass Studio syntax and limits.', 422);
        }
        return this.enqueue(session, { ...input, expiresAt: this.requestExpiry(session) });
    }

    submitArrangementDraft(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const input = checkInput(arrangementRequestSchema, raw);
        return this.submitPlan(session, { ...input, kind: 'arrangement' });
    }

    submitSsnnDraft(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const input = checkInput(ssnnRequestSchema, raw);
        return this.submitPlan(session, { ...input, kind: 'ssnn' });
    }

    submitVoiceDraft(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const input = checkInput(voiceRequestSchema, raw);
        return this.submitPlan(session, { ...input, kind: 'voice' });
    }

    submitMixerDraft(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const input = checkInput(mixerRequestSchema, raw);
        return this.submitPlan(session, { ...input, kind: 'mixer' });
    }

    submitGardenVariation(sessionId: string, token: unknown, raw: unknown) {
        const session = this.authorize(sessionId, token, false, 'draft');
        const request = checkInput(gardenVariationRequestSchema, raw);
        const previous = session.requests.get(request.requestId);
        if (previous) {
            if (!('kind' in previous.draft) || previous.draft.kind !== 'garden'
                || JSON.stringify(previous.draft.request) !== JSON.stringify(request)) {
                throw new StudioPairingError('request_conflict', 'The request ID was already used for a different Grow request.', 409);
            }
            return this.projectStatus(previous);
        }
        const shared = session.snapshot.garden;
        if (!shared) throw new StudioPairingError('garden_unavailable', 'This browser is not sharing the Grow plant.', 409);
        if (request.roomId !== shared.roomId) {
            throw new StudioPairingError('wrong_room', 'This Grow request belongs to a different room.', 409);
        }
        if (request.projectRevision !== session.snapshot.revision || request.projectRevision !== shared.projectRevision
            || request.plantRevision !== shared.plantRevision) {
            throw new StudioPairingError('revision_conflict', 'The Studio project or Grow plant changed; read it again before requesting variations.', 409);
        }
        if (JSON.stringify(request.target) !== JSON.stringify(shared.target)) {
            throw new StudioPairingError('wrong_target', 'The Grow request targets a track or drum voice that is not currently selected.', 409);
        }
        return this.enqueue(session, {
            kind: 'garden', requestId: request.requestId, request: structuredClone(request), expiresAt: this.requestExpiry(session),
        });
    }

    private submitPlan(session: PairingSession, input: SessionPlanInput) {
        const previous = session.requests.get(input.requestId);
        if (previous) {
            if (!('kind' in previous.draft) || previous.draft.kind !== input.kind || JSON.stringify(previous.draft.plan) !== JSON.stringify(input.plan)) {
                throw new StudioPairingError('request_conflict', 'The request ID was already used for a different draft.', 409);
            }
            return this.projectStatus(previous);
        }
        const shared = session.snapshot[input.kind];
        const label = SNAPSHOT_LABELS[input.kind];
        if (!shared) throw new StudioPairingError(`${input.kind}_unavailable`, `This browser is not sharing the ${label} snapshot.`, 409);
        if (input.plan.baseRevision !== shared.revision) {
            throw new StudioPairingError('revision_conflict', `The ${label} changed; read its latest revision before submitting.`, 409);
        }
        return this.enqueue(session, { ...structuredClone(input), expiresAt: this.requestExpiry(session) });
    }

    private requestExpiry(session: PairingSession) {
        return Math.min(this.now() + this.commandTtlMs, session.expiresAt);
    }

    private enqueue(session: PairingSession, draft: PendingRequest) {
        if ([...session.requests.values()].some((request) => request.status === 'pending')) {
            throw editorFailure(editorError('draft_pending'));
        }
        if (session.requests.size >= 40) {
            throw new StudioPairingError('session_limit', 'This pairing reached its 40-request limit. Create a new pairing to continue.', 429);
        }
        const request: DraftRequestState = {
            draft,
            status: 'pending',
            delivered: false,
        };
        session.requests.set(draft.requestId, request);
        return this.projectStatus(request);
    }

    status(sessionId: string, token: unknown, requestId: string) {
        const session = this.authorize(sessionId, token, false);
        const request = session.requests.get(checkInput(requestIdSchema, requestId));
        if (!request) {
            if (!session.scopes.some((scope) => scope === 'draft' || scope === 'edit' || scope === 'perform')) assertScope(session, 'draft');
            throw new StudioPairingError('request_not_found', 'There is no request with that ID in this session.', 404);
        }
        assertScope(session, isEditorCommand(request.draft) ? editorScope(request.draft.command) : 'draft');
        return this.projectStatus(request);
    }

    private projectStatus(request: DraftRequestState) {
        return {
            requestId: request.draft.requestId, status: request.status, expiresAt: request.draft.expiresAt,
            ...(request.reason ? { reason: request.reason } : {}),
            ...(request.garden ? { garden: request.garden } : {}),
            ...(request.result ? { result: structuredClone(request.result) } : {}),
        };
    }

    sync(sessionId: string, token: unknown, raw: unknown, origin?: string) {
        const session = this.authorizeOwner(sessionId, token, origin);
        const { snapshot, ack } = checkInput(syncSchema, raw);
        if (snapshot.revision < session.snapshot.revision ||
            (snapshot.revision === session.snapshot.revision && STUDIO_TRACKS.some((role) => snapshot.tracks[role] !== session.snapshot.tracks[role]))) {
            throw new StudioPairingError('revision_conflict', 'This browser snapshot no longer matches the latest session revision.', 409);
        }
        const fingerprints = snapshotFingerprints(snapshot);
        for (const lane of SNAPSHOT_LANES) {
            const current = fingerprints[lane];
            const prior = session.seenSnapshots[lane];
            if (current && prior && (current.revision < prior.revision || (current.revision === prior.revision && current.digest !== prior.digest))) {
                const label = SNAPSHOT_LABELS[lane];
                throw new StudioPairingError('revision_conflict', `This ${label} snapshot no longer matches the latest ${label} revision.`, 409);
            }
        }
        const editor = snapshot.editor;
        checkEditorSnapshot(editor);
        if (editor) {
            const prior = session.seenEditorDocuments.get(editorFingerprintKey(editor));
            if (prior && (editor.revision < prior.revision ||
                (editor.documentId !== 'live' && editor.revision === prior.revision && editor.sourceHash !== prior.digest))) {
                throw editorFailure(editorError('revision_conflict'));
            }
        }
        if (ack) {
            const request = session.requests.get(ack.requestId);
            if (!request || !request.delivered || !['pending', 'expired', ack.status].includes(request.status)) {
                throw new StudioPairingError('invalid_ack', 'The browser cannot acknowledge this draft status.', 409);
            }
            if (isEditorCommand(request.draft)) {
                if (!('result' in ack) || !this.validEditorAck(request.draft.command, ack.result)) {
                    throw new StudioPairingError('invalid_ack', 'The browser acknowledgement does not match the editor command.', 409);
                }
                if (request.status === 'pending') {
                    request.status = ack.status;
                    request.result = structuredClone(ack.result);
                }
            } else if ('result' in ack) {
                throw new StudioPairingError('invalid_ack', 'Only editor commands can carry an editor result.', 409);
            } else if (request.status === 'pending') {
                const gardenRequest = 'kind' in request.draft && request.draft.kind === 'garden' ? request.draft : null;
                if (gardenRequest) {
                    if (ack.status === 'staged') {
                        const shared = snapshot.garden;
                        const receipt = ack.garden;
                        if (!receipt || receipt.status !== 'ready' || receipt.requestId !== ack.requestId
                            || receipt.roomId !== gardenRequest.request.roomId
                            || receipt.projectRevision !== gardenRequest.request.projectRevision
                            || receipt.plantRevision !== gardenRequest.request.plantRevision
                            || !shared || shared.projectRevision !== receipt.projectRevision || shared.plantRevision !== receipt.plantRevision) {
                            throw new StudioPairingError('invalid_ack', 'A staged Grow request must carry the three stable candidate IDs for its project and plant revision.', 409);
                        }
                        request.garden = receipt;
                    } else if (ack.garden) {
                        if (ack.garden.status !== 'rejected' || ack.garden.requestId !== ack.requestId) {
                            throw new StudioPairingError('invalid_ack', 'A rejected Grow request cannot carry candidate IDs.', 409);
                        }
                        request.garden = ack.garden;
                    }
                } else if (ack.garden) {
                    throw new StudioPairingError('invalid_ack', 'Only a Grow request can carry a Grow receipt.', 409);
                }
                // An owner acknowledges past staging, not a new write. A local Apply
                // or other edit can advance the revision before this ack is sent.
                request.status = ack.status;
                request.reason = ack.reason;
            }
        }
        session.snapshot = copySnapshot(snapshot);
        session.seenSnapshots = { ...session.seenSnapshots, ...fingerprints };
        if (editor) session.seenEditorDocuments.set(editorFingerprintKey(editor), { revision: editor.revision, digest: editor.sourceHash });
        session.lastBrowserSyncAt = this.now();
        const pending = [...session.requests.values()].find((request) => request.status === 'pending');
        const paired = session.client !== undefined;
        if (!pending) return { paired, pending: null };
        if (isEditorCommand(pending.draft)) {
            if (pending.delivered) return { paired, pending: null };
            const conflict = editor ? editorTargetError(editor, pending.draft.command) : editorError('editor_not_shared');
            if (conflict) {
                pending.status = 'rejected';
                pending.result = conflict;
                return { paired, pending: null };
            }
            pending.delivered = true;
            return { paired, pending: structuredClone(pending.draft) };
        }
        if ('kind' in pending.draft && pending.draft.kind === 'garden') {
            const request = pending.draft.request;
            if (!snapshot.garden || snapshot.garden.roomId !== request.roomId
                || snapshot.revision !== request.projectRevision || snapshot.garden.projectRevision !== request.projectRevision
                || snapshot.garden.plantRevision !== request.plantRevision) {
                pending.status = 'rejected';
                pending.reason = 'The Grow plant or Studio project changed before the request was acknowledged.';
                return { paired, pending: null };
            }
        } else if ('kind' in pending.draft ? pending.draft.plan.baseRevision !== snapshot[pending.draft.kind]?.revision
            : pending.draft.baseRevision !== snapshot.revision) {
            pending.status = 'rejected';
            pending.reason = 'kind' in pending.draft
                ? `The browser ${SNAPSHOT_LABELS[pending.draft.kind]} changed or became unavailable before the draft was acknowledged.`
                : 'The browser project changed before the draft was acknowledged.';
            return { paired, pending: null };
        }
        pending.delivered = true;
        return { paired, pending: structuredClone(pending.draft) };
    }

    private validEditorAck(command: EditorCommand, result: EditorCommandResult) {
        if (!result.ok) return true;
        if (command.action === 'run') return result.status === 'running' && result.playback.editor === 'playing' &&
            result.playback.audioUnlocked && result.playback.runningRevision === command.expectedRevision;
        if (command.action === 'stop') return result.status === 'stopped' && result.playback.editor === 'idle' &&
            result.playback.runningRevision === null;
        if (!('source' in result) || result.status !== (command.action === 'apply' ? 'applied' : 'undone')) return false;
        return result.room === command.room && result.revision === command.expectedRevision + 1 &&
            (command.documentId === 'live' ? result.documentId !== 'live' : result.documentId === command.documentId) &&
            sourceHash(result.source) === result.sourceHash &&
            (command.action !== 'apply' || result.sourceHash === command.newSourceHash);
    }

    revoke(sessionId: string, token: unknown, origin?: string) {
        const session = this.authorizeOwner(sessionId, token, origin);
        this.remove(sessionId, session, 'pairing_revoked', this.now());
        return { revoked: true };
    }

    disconnect(sessionId: string, token: unknown) {
        const session = this.authorize(sessionId, token, false);
        this.remove(sessionId, session, 'pairing_revoked', this.now());
        return { revoked: true };
    }
}
