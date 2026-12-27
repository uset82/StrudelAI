import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { LiveCommandOptions } from '../performanceProtocol';
import { quartersIn } from '../../strudel/meter';
import type { CommandUpdateItemResult, ControllerOwnershipView } from '@/lib/dj/dj4Contracts';
import { plannedBar } from '../liveTake';
import { z } from 'zod';
import { STUDIO_TRACKS } from '../commands';
import { checkCodeScore } from '../codeMixerRouting';
import { DJ_MACROS } from '../djMacros';
import { brokenSlotLimit } from '../liveSetlist';
import {
    HOSTED_LANES,
    HOSTED_LANE_HAS_BASE_REVISION,
    HOSTED_LANE_UNAVAILABLE_CODES,
    expectsCommandUpdate,
    hostedCommandRequestSchemaV12,
    hostedLaneSnapshotRevision,
    hostedMultiTrackDraftRequestSchema,
    hostedRangeDraftRequestSchema,
    hostedSetlistDraftRequestSchema,
    hostedSnapshotSchemaV12,
    hostedSyncSchemaV12,
    parseHostedLaneRequest,
    spliceHostedRange,
    toHostedDiagnostics,
    type HostedCommandV12,
    type HostedDiagnostic,
    type HostedLane,
    type HostedPendingLaneItem,
    type HostedPendingMultiTrackDraft,
    type HostedPendingRangeDraft,
    type HostedPendingSetlistDraft,
    type HostedPerformCommand,
    type HostedPerformMove,
    type HostedRehearseCommand,
    type HostedSetlistPlan,
    type HostedSlotFillCommand,
    type HostedTakeControlCommand,
    type HostedTakeStatus,
} from '../hostedLanes';
import { validateStrudelDraft } from '../strudelDraft';
import { styleGuide } from '@/lib/music-agent/styleTraits';
import { findSounds, noteName, SOUND_TYPES, soundExample, type SoundType } from '../soundFinder';
import { STRUDEL_GUIDE } from '../strudelVocabulary';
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
    type HostedIdePairScope,
    type HostedPairRequestClaimResult,
    type HostedPairRequestDecideResult,
    type HostedPairRequestResult,
    type HostedPairingAuditEvent,
    type HostedPairingDraft,
    type HostedPairingPendingItem,
    type HostedPairingScope,
    type HostedPairingSnapshot,
    type HostedPendingPairRequestView,
    type HostedRateLimitAction,
    type HostedRateLimiter,
    type HostedRedeemResult,
    type HostedReissueCodeResult,
    type HostedRenewResult,
    type HostedRevokeControlResult,
    type HostedRevokeResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './types';

/**
 * DJ4.08: Lead time the browser needs to receive, acknowledge and schedule a move on its clock.
 * Derived from the worst-case poll cadence (750 ms) plus ack slack (250 ms).
 */
export const HOSTED_RECONNECT_LEAD_MS = 1_000;

/** DJ4.08: Meter- and tempo-aware reconnect state for the latest snapshot. */
export function computeReconnectState(
    takeStatus: HostedTakeStatus | undefined,
    controllerState: ControllerOwnershipView['state'],
): {
    bar: number;
    beat: number;
    bpm: number;
    meter: string;
    nextSafeBar: number;
    leadTimeMs: number;
    leadTimeBars: number;
    sampleReadiness: 'ready' | 'warming' | 'degraded' | 'unknown';
    controllerState: ControllerOwnershipView['state'];
} {
    const bar = takeStatus?.bar ?? 0;
    const beat = takeStatus?.beatInBar ?? 1;
    const bpm = takeStatus?.bpm ?? 120;
    const meter = takeStatus?.meter ?? '4/4';
    const barMs = (60_000 / bpm) * quartersIn(meter);
    const beatMs = 60_000 / bpm;
    const remainingInBarMs = Math.max(0, barMs - Math.max(0, beat - 1) * beatMs);
    const barsNeeded = remainingInBarMs >= HOSTED_RECONNECT_LEAD_MS
        ? 1
        : 1 + Math.ceil((HOSTED_RECONNECT_LEAD_MS - remainingInBarMs) / barMs);
    const nextSafeBar = bar + barsNeeded;
    let sampleReadiness: 'ready' | 'warming' | 'degraded' | 'unknown' = 'unknown';
    if (takeStatus) {
        if (takeStatus.startBlockedReason) {
            // A blocked start is either samples still warming/decoding or samples that failed to load.
            sampleReadiness = /fail|error|missing|unavailable|decode/i.test(takeStatus.startBlockedReason) ? 'degraded' : 'warming';
        } else if (takeStatus.state === 'running' || takeStatus.state === 'tail') sampleReadiness = 'ready';
        else if (takeStatus.state === 'idle' && takeStatus.hearing) sampleReadiness = 'ready';
    }
    return {
        bar,
        beat,
        bpm,
        meter,
        nextSafeBar,
        leadTimeMs: HOSTED_RECONNECT_LEAD_MS,
        leadTimeBars: barsNeeded,
        sampleReadiness,
        controllerState,
    };
}

function sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function commandAuditAction(command: HostedCommandV12): HostedPairingAuditEvent['commandAction'] {
    if (command.type === 'slot_fill') return 'slot_fill';
    if (command.type === 'perform') return 'perform';
    if (command.type === 'take_control') return 'take_control';
    if (command.type === 'rehearse') return 'rehearse';
    return command.action;
}

const sessionCrowdRequests = new Map<string, NonNullable<HostedTakeStatus['crowdRequest']>>();

export function setHostedSessionCrowdRequest(
    sessionId: string,
    crowdRequest: NonNullable<HostedTakeStatus['crowdRequest']> | null,
): void {
    if (!crowdRequest) {
        sessionCrowdRequests.delete(sessionId);
        return;
    }
    if (sessionCrowdRequests.size >= 256 && !sessionCrowdRequests.has(sessionId)) {
        const oldestKey = sessionCrowdRequests.keys().next().value;
        if (oldestKey) sessionCrowdRequests.delete(oldestKey);
    }
    sessionCrowdRequests.set(sessionId, structuredClone(crowdRequest));
}

export function defaultHintForHostedError(code: string): string {
    switch (code) {
        case 'not_paired':
            return 'Call hosted_pair_request (with waitMs up to 25000) and ask the musician to click Approve in the studio.';
        case 'unauthorized':
            return 'The pairing session expired or was revoked. Start a new pairing with hosted_pair_request.';
        case 'insufficient_scope':
            return 'Ask the musician to approve the required scope (read, draft, perform, or opt-in Performer control).';
        case 'control_expired':
            return 'Performer mode timed out or was stopped by the musician. Request a new Performer session or switch to review-gated setlists/drafts.';
        case 'rate_limited':
            return 'Wait for retryAfterMs and prefer long-poll tools (hosted_pair_request waitMs or hosted_take_wait) instead of tight polling loops.';
        case 'rate_cap_exceeded':
            return 'Performer mode allows at most 1 score edit and 8 mixer operations per bar. Spread moves across bars or phrases.';
        case 'revision_conflict':
            return 'Call hosted_project_read to fetch the latest revision and track source, then retry.';
        case 'draft_pending':
            return 'Wait for the musician to apply or discard the currently open draft before proposing another.';
        case 'invalid_draft':
            return 'Fix the Strudel syntax or disallowed helper named in diagnostics, then resubmit.';
        case 'setlist_not_approved':
            return 'Propose the setlist with hosted_setlist_propose and wait for the musician to click Approve setlist.';
        case 'slot_not_found':
            return 'Verify setlistRequestId and slotId against the approved setlist cues.';
        case 'slot_deadline_passed':
            return 'This co-pilot slot passed its fillBy deadline. Target a later slot or propose a review-gated draft.';
        case 'constraint_violation':
            return 'Keep the slot fill within its approved constraints (maxGain, allowed sounds, scale, and maxEventsPerBar).';
        case 'cue_already_fired':
            return 'Only future bars after the current take bar can be modified.';
        case 'mcp_session_not_found':
            return 'Re-initialize the MCP session and pair again with hosted_pair_request.';
        case 'tempo_locked':
            return 'Inside a take a tempo change needs its place: add targetBar or timing, and bpmBars to let it glide. Later cues keep their bars.';
        default:
            return 'Check the request fields and studio state with hosted_help or hosted_take_status.';
    }
}

export function hasActiveControl(session: Pick<StoredHostedSession, 'scopes' | 'controlExpiresAt'>, now: number): boolean {
    if (!session.scopes.includes('control')) return false;
    return session.controlExpiresAt === undefined || session.controlExpiresAt > now;
}

export function effectiveSessionScopes(session: Pick<StoredHostedSession, 'scopes' | 'controlExpiresAt'>, now: number): HostedPairingScope[] {
    if (session.scopes.includes('control') && session.controlExpiresAt !== undefined && session.controlExpiresAt <= now) {
        return session.scopes.filter((s) => s !== 'control');
    }
    return [...session.scopes];
}

const IDE_PAIR_WORDS = [
    'amber', 'cedar', 'pulse', 'moss', 'brass', 'fern', 'chord', 'grove',
    'quartz', 'drift', 'solar', 'bloom', 'velvet', 'spark', 'tempo', 'ridge',
    'prism', 'echo', 'linen', 'grain', 'cinder', 'glade', 'slate', 'coral',
    'maple', 'flint', 'vapor', 'ochre', 'reeds', 'delta', 'lumen', 'basil',
] as const;

function generatePairPhrase(): string {
    const bytes = randomBytes(3);
    return `${IDE_PAIR_WORDS[bytes[0] % IDE_PAIR_WORDS.length]}-${IDE_PAIR_WORDS[bytes[1] % IDE_PAIR_WORDS.length]}-${IDE_PAIR_WORDS[bytes[2] % IDE_PAIR_WORDS.length]}`;
}

const idePairScopeSchema = z.enum(['read', 'draft', 'perform', 'control']);
const idePairRequestInputSchema = z.strictObject({
    scopes: z.array(idePairScopeSchema).min(1).max(4)
        .refine((scopes) => new Set(scopes).size === scopes.length, 'Scopes must be unique.')
        .optional(),
    performerMinutes: z.number().int().min(5).max(60).optional(),
    clientLabel: z.string().min(1).max(80).optional(),
    room: hostedRequestIdSchema.optional(),
    requestId: hostedRequestIdSchema.optional(),
    waitMs: z.number().int().min(0).max(25_000).optional(),
});
const idePairDecideSchema = z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('deny') }),
    z.strictObject({
        decision: z.literal('approve'),
        sessionId: hostedSessionIdSchema,
        ownerToken: hostedBearerSchema,
        grantControl: z.boolean().optional(),
        performerMinutes: z.number().int().min(5).max(60).optional(),
    }),
]);
const hostedTakeWaitInputSchema = z.strictObject({
    untilBar: z.number().int().min(1).max(4096).optional(),
    untilCueId: hostedRequestIdSchema.optional(),
    timeoutMs: z.number().int().min(0).max(25_000).optional(),
});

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
    maxSessionLifetimeMs?: number;
    pairTtlMs?: number;
    unpairedMcpTtlMs?: number;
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
 * A draft that passes the check is compared as the studio writes it, so `.every(4, rev)` matches `.every(4, x => x.rev())`.
 */
export function canonicalHostedStudioSource(input: unknown): string {
    let text = typeof input === 'string' ? input : String(input ?? '');
    const checked = validateStrudelDraft(text);
    text = checked.ok ? checked.code : text.trim();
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
        ...(entry.targetBar !== undefined ? { targetBar: entry.targetBar } : {}),
        ...(entry.actualBar !== undefined ? { actualBar: entry.actualBar } : {}),
        ...(entry.lateMs !== undefined ? { lateMs: entry.lateMs } : {}),
        expiresAt: entry.expiresAt,
        ...(entry.reason ? { reason: entry.reason } : {}),
    };
}

function validateSetlistPlanForSession(
    plan: HostedSetlistPlan,
    session: StoredHostedSession,
): { ok: true } | { ok: false; error: HostedPairingError } {
    const collectedDiagnostics: HostedDiagnostic[] = [];
    for (const cue of plan.cues) {
        if (cue.kind === 'score') {
            if (!cue.source && (!cue.edits || cue.edits.length === 0)) {
                return {
                    ok: false,
                    error: new HostedPairingError('invalid_input', `Score cue "${cue.id}" requires source or edits.`, 400),
                };
            }
            if (cue.edits) {
                for (const edit of cue.edits) {
                    const checked = validateStrudelDraft(edit.source);
                    if (!checked.ok) {
                        collectedDiagnostics.push(...toHostedDiagnostics([{ trackId: edit.trackId, diagnostics: checked.diagnostics }]));
                    }
                }
            }
            if (cue.source) collectedDiagnostics.push(...toHostedDiagnostics(checkCodeScore(cue.source)));
        } else if (cue.kind === 'ramp') {
            const hasSingle = Boolean(cue.trackId && cue.to !== undefined);
            const hasList = Boolean(cue.ramps && cue.ramps.length > 0);
            if (!hasSingle && !hasList) {
                return {
                    ok: false,
                    error: new HostedPairingError('invalid_input', `Ramp cue "${cue.id}" requires trackId+to or ramps.`, 400),
                };
            }
        } else if (cue.kind === 'mixer') {
            if ((!cue.operations || cue.operations.length === 0) && (!cue.ramps || cue.ramps.length === 0)) {
                return {
                    ok: false,
                    error: new HostedPairingError('invalid_input', `Mixer cue "${cue.id}" requires operations or ramps.`, 400),
                };
            }
        } else if (cue.kind === 'slot') {
            if (!cue.trackId) {
                return {
                    ok: false,
                    error: new HostedPairingError('invalid_input', `Co-pilot slot "${cue.id}" requires a trackId.`, 400),
                };
            }
            if (cue.fillBy !== undefined && cue.fillBy > cue.bar) {
                return {
                    ok: false,
                    error: new HostedPairingError('invalid_input', `Co-pilot slot "${cue.id}" fillBy (${cue.fillBy}) must be <= bar (${cue.bar}).`, 400),
                };
            }
        }
    }
    if (collectedDiagnostics.length > 0) {
        return {
            ok: false,
            error: new HostedPairingError(
                'invalid_draft',
                'One or more setlist score cues did not pass Studio syntax and limits.',
                422,
                collectedDiagnostics.slice(0, 10),
            ),
        };
    }

    const perf = session.snapshot.performance;
    const ts = session.snapshot.takeStatus;
    const running = perf?.state === 'running' || ts?.state === 'running';
    const currentBar = perf?.bar ?? ts?.bar ?? 0;
    if (running) {
        const priorReq = plan.replacesRequestId ? getOwnEntry(session.requests, plan.replacesRequestId) : undefined;
        const priorCues = priorReq && 'kind' in priorReq.draft && priorReq.draft.kind === 'setlist'
            ? priorReq.draft.plan.cues
            : null;
        if (priorCues) {
            const nextById = new Map(plan.cues.map((c) => [c.id, c]));
            for (const oldCue of priorCues) {
                if (oldCue.bar <= currentBar) {
                    const nextCue = nextById.get(oldCue.id);
                    if (!nextCue || JSON.stringify(nextCue) !== JSON.stringify(oldCue)) {
                        return {
                            ok: false,
                            error: new HostedPairingError(
                                'cue_already_fired',
                                `Cue "${oldCue.id}" at bar ${oldCue.bar} has already fired and cannot be modified.`,
                                409,
                            ),
                        };
                    }
                }
            }
        }
        const priorById = new Map((priorCues ?? []).map((c) => [c.id, c]));
        for (const cue of plan.cues) {
            if (cue.bar <= currentBar) {
                const unchanged = priorById.get(cue.id);
                if (!unchanged || JSON.stringify(unchanged) !== JSON.stringify(cue)) {
                    return {
                        ok: false,
                        error: new HostedPairingError(
                            'cue_already_fired',
                            `Cue "${cue.id}" targets bar ${cue.bar}, which is at or before current bar ${currentBar}.`,
                            409,
                        ),
                    };
                }
            }
        }
    }

    return { ok: true };
}

function attachActiveCrowdRequest(sessionId: string, status: HostedTakeStatus): HostedTakeStatus {
    const activeCurveball = sessionCrowdRequests.get(sessionId);
    if (activeCurveball && status.state === 'running' && status.bar >= activeCurveball.injectedAtBar) {
        return { ...status, crowdRequest: structuredClone(activeCurveball) };
    }
    return status;
}

function buildTakeStatusSnapshot(session: StoredHostedSession, now = Date.now()): HostedTakeStatus {
    const activeControl = hasActiveControl(session, now);
    const performerInfo = {
        active: activeControl,
        ...(session.clientLabel ? { clientLabel: session.clientLabel } : {}),
        controlExpiresAt: activeControl ? (session.controlExpiresAt ?? null) : null,
    };
    if (session.snapshot.takeStatus) {
        const cloned = structuredClone(session.snapshot.takeStatus);
        if (!cloned.performer) cloned.performer = performerInfo;
        return attachActiveCrowdRequest(session.sessionId, cloned);
    }
    const perf = session.snapshot.performance;
    const mixerLevels = session.snapshot.mixer?.levels;
    const levels: HostedTakeStatus['levels'] = mixerLevels
        ? {
              peakDbfs: mixerLevels.master.peakDbfs,
              rmsDbfs: mixerLevels.master.rmsDbfs,
              ...(mixerLevels.tracks
                  ? {
                        tracks: Object.fromEntries(
                            Object.entries(mixerLevels.tracks)
                                .filter(([, v]) => v !== undefined)
                                .map(([k, v]) => [k, { peakDbfs: v!.peakDbfs, rmsDbfs: v!.rmsDbfs }]),
                        ),
                    }
                  : {}),
          }
        : null;
    if (!perf) {
        return {
            takeId: '',
            state: 'idle',
            bar: 0,
            endBar: 0,
            bpm: session.snapshot.mixer?.bpm ?? 120,
            phrase: 1,
            beatInBar: 1,
            section: 'Idle',
            recording: false,
            elapsedSeconds: 0,
            nextCues: [],
            ledgerTail: [],
            levels,
        };
    }
    return {
        takeId: perf.takeId,
        state: perf.state,
        bar: perf.bar,
        endBar: perf.endBar,
        bpm: session.snapshot.mixer?.bpm ?? 120,
        phrase: Math.floor(Math.max(0, perf.bar - 1) / 8) + 1,
        beatInBar: 1,
        section: perf.section,
        recording: perf.recording,
        elapsedSeconds: perf.elapsedSeconds,
        nextCues: perf.next
            ? [{ requestId: perf.next.requestId, label: perf.next.label, targetBar: perf.next.targetBar }]
            : [],
        ledgerTail: perf.ledger.slice(-12).map((entry) => ({
            requestId: entry.requestId,
            label: entry.label,
            bar: entry.bar,
            seconds: entry.seconds,
            status: 'applied' as const,
        })),
        levels,
    };
}

function validateCueCommandForSession(
    command: Extract<HostedCommandV12, { type: 'cue' }>,
    session: StoredHostedSession,
): { ok: true } | { ok: false; error: HostedPairingError } {
    if (command.action === 'cancel') return { ok: true };
    if (command.setlistRequestId) {
        const req = getOwnEntry(session.requests, command.setlistRequestId);
        if (!req || !('kind' in req.draft) || req.draft.kind !== 'setlist' || req.status !== 'applied') {
            return {
                ok: false,
                error: new HostedPairingError(
                    'setlist_not_approved',
                    'Timed cues from a setlist require the musician to approve that setlist in the browser first.',
                    409,
                ),
            };
        }
        if (command.cueId) {
            const cue = req.draft.plan.cues.find((c) => c.id === command.cueId);
            if (!cue) {
                return {
                    ok: false,
                    error: new HostedPairingError('request_not_found', `Cue "${command.cueId}" is not in the approved setlist.`, 404),
                };
            }
            const currentBar = session.snapshot.performance?.bar ?? session.snapshot.takeStatus?.bar ?? 0;
            const running = session.snapshot.performance?.state === 'running' || session.snapshot.takeStatus?.state === 'running';
            if (running && cue.bar <= currentBar) {
                return {
                    ok: false,
                    error: new HostedPairingError(
                        'cue_already_fired',
                        `Cue "${command.cueId}" at bar ${cue.bar} has already passed (current bar ${currentBar}).`,
                        409,
                    ),
                };
            }
        }
    }
    if (command.draftRequestId) {
        const req = getOwnEntry(session.requests, command.draftRequestId);
        if (!req || !['staged', 'applied', 'armed'].includes(req.status)) {
            return {
                ok: false,
                error: new HostedPairingError(
                    'draft_not_approved',
                    'Timed cue requires a reviewed draft staged or approved in the browser.',
                    409,
                ),
            };
        }
    }
    return { ok: true };
}

function validateSlotFillCommandForSession(
    command: HostedSlotFillCommand,
    session: StoredHostedSession,
): { ok: true } | { ok: false; error: HostedPairingError } {
    const req = getOwnEntry(session.requests, command.setlistRequestId);
    if (!req || !('kind' in req.draft) || req.draft.kind !== 'setlist' || req.status !== 'applied') {
        return {
            ok: false,
            error: new HostedPairingError(
                'setlist_not_approved',
                'That setlist has not been approved by the musician.',
                409,
            ),
        };
    }
    const slot = req.draft.plan.cues.find((c) => c.id === command.slotId && c.kind === 'slot');
    if (!slot) {
        return {
            ok: false,
            error: new HostedPairingError(
                'slot_not_found',
                `No co-pilot slot "${command.slotId}" exists in approved setlist "${command.setlistRequestId}".`,
                404,
            ),
        };
    }
    const currentBar = session.snapshot.takeStatus?.bar ?? session.snapshot.performance?.bar ?? 0;
    const deadlineBar = slot.fillBy ?? slot.bar;
    if (currentBar > 0 && currentBar >= deadlineBar && session.snapshot.takeStatus?.state === 'running') {
        return {
            ok: false,
            error: new HostedPairingError(
                'slot_deadline_passed',
                `Co-pilot slot "${slot.id}" (bar ${slot.bar}, fillBy ${deadlineBar}) is past its fill deadline at bar ${currentBar}.`,
                409,
            ),
        };
    }
    const checked = validateStrudelDraft(command.source);
    if (!checked.ok) {
        return {
            ok: false,
            error: new HostedPairingError(
                'invalid_draft',
                'The co-pilot slot fill did not pass Strudel syntax and limits.',
                422,
                toHostedDiagnostics(checked.diagnostics),
            ),
        };
    }
    const broken = slot.constraints && brokenSlotLimit(checked.reach, slot.constraints);
    if (broken) return { ok: false, error: new HostedPairingError('constraint_violation', `Slot "${slot.id}": ${broken}`, 422) };
    return { ok: true };
}

function validateRehearseCommandForSession(
    command: HostedRehearseCommand,
    session: StoredHostedSession,
): { ok: true } | { ok: false; error: HostedPairingError; auditEvent?: 'scope_rejected' } {
    if (!session.scopes.includes('read') && !session.scopes.includes('draft')) {
        return { ok: false, error: insufficientScopeError('read'), auditEvent: 'scope_rejected' };
    }
    const collectedDiagnostics: HostedDiagnostic[] = [];
    if (command.edits) {
        for (const edit of command.edits) {
            const checked = validateStrudelDraft(edit.source);
            if (!checked.ok) {
                collectedDiagnostics.push(...toHostedDiagnostics([{ trackId: edit.trackId, diagnostics: checked.diagnostics }]));
            }
        }
    }
    if (command.source) {
        collectedDiagnostics.push(...toHostedDiagnostics(checkCodeScore(command.source)));
    }
    if (command.sections) {
        for (const section of command.sections) {
            collectedDiagnostics.push(...toHostedDiagnostics(checkCodeScore(section.source)));
        }
    }
    if (collectedDiagnostics.length > 0) {
        return {
            ok: false,
            error: new HostedPairingError(
                'invalid_draft',
                'The score submitted to hosted_rehearse did not pass Studio syntax and safety validation.',
                422,
                collectedDiagnostics.slice(0, 10),
            ),
        };
    }
    return { ok: true };
}

type PerformSubMove = Pick<
    HostedPerformMove,
    'targetBar' | 'timing' | 'source' | 'edits' | 'operations' | 'ramps' | 'macro' | 'bpm' | 'bpmBars'
> & { rehearse?: true };

function performSubMovesOf(command: HostedPerformCommand): readonly PerformSubMove[] {
    return command.moves && command.moves.length > 0 ? command.moves : [command];
}

function mixerOpsCountOfMove(move: PerformSubMove): number {
    const macroOps = move.macro ? DJ_MACROS[move.macro].operations.length : 0;
    return (move.operations?.length ?? 0) + (move.ramps?.length ?? 0) + macroOps;
}

function validatePerformCommandForSession(
    command: HostedPerformCommand,
    session: StoredHostedSession,
    now: number,
): { ok: true } | { ok: false; error: HostedPairingError; auditEvent?: 'scope_rejected' } {
    if (!session.scopes.includes('control')) {
        return { ok: false, error: insufficientScopeError('control'), auditEvent: 'scope_rejected' };
    }
    if (!hasActiveControl(session, now)) {
        return {
            ok: false,
            error: new HostedPairingError(
                'control_expired',
                'Performer mode has expired or was stopped by the musician.',
                403,
            ),
            auditEvent: 'scope_rejected',
        };
    }
    const subMoves = performSubMovesOf(command);
    const takeState = session.snapshot.takeStatus?.state ?? session.snapshot.performance?.state;
    for (const sub of subMoves) {
        if (sub.bpm !== undefined) {
            const placed = sub.targetBar !== undefined || sub.timing !== undefined;
            if (takeState === 'tail' || (takeState === 'running' && !placed)) {
                return {
                    ok: false,
                    error: new HostedPairingError(
                        'tempo_locked',
                        placed ? 'The last bars of the take are over.' : 'A tempo change inside a take needs targetBar or timing.',
                        409,
                    ),
                };
            }
        }
    }
    const collectedDiagnostics: HostedDiagnostic[] = [];
    for (const sub of subMoves) {
        if (sub.edits) {
            for (const edit of sub.edits) {
                const checked = validateStrudelDraft(edit.source);
                if (!checked.ok) {
                    collectedDiagnostics.push(...toHostedDiagnostics([{ trackId: edit.trackId, diagnostics: checked.diagnostics }]));
                }
            }
        }
        if (sub.source) collectedDiagnostics.push(...toHostedDiagnostics(checkCodeScore(sub.source)));
    }
    if (collectedDiagnostics.length > 0) {
        return {
            ok: false,
            error: new HostedPairingError(
                'invalid_draft',
                'The Performer mode pattern did not pass Studio syntax and safety validation.',
                422,
                collectedDiagnostics.slice(0, 10),
            ),
        };
    }

    const take = session.snapshot.takeStatus, running = (take?.state ?? session.snapshot.performance?.state) === 'running';
    const currentBar = take?.bar ?? session.snapshot.performance?.bar ?? 0;
    const barMs = 60_000 * quartersIn(take?.meter ?? '4/4') / (take?.bpm ?? 120);
    // Every take numbers its bars from 1. What was sent well before this one began belongs to other bars.
    const takeBegan = take ? session.lastBrowserSyncAt - take.elapsedSeconds * 1000 - 4 * barMs : 0;
    const placeOfMove = (m: PerformSubMove) => m.targetBar ?? (m.timing ? plannedBar(m.timing) : undefined);
    const changesScore = (m: PerformSubMove) => !m.rehearse && Boolean(m.source || m.edits?.length);

    // Accumulate per-bar counts from active prior perform commands in this session, then test every sub-move in the batch.
    const scoresByBucket = new Map<string, number>();
    const mixerOpsByBucket = new Map<string, number>();
    let newest = 0;
    const bucketForBar = (targetBar: number | undefined) => (targetBar !== undefined ? `bar:${targetBar}` : 'untimed');

    for (const existing of Object.values(session.commands ?? {})) {
        if (existing.command.type !== 'perform' || existing.command.rehearse) continue;
        if (existing.status === 'rejected' || existing.status === 'expired' || existing.status === 'cancelled') continue;
        for (const priorSub of performSubMovesOf(existing.command)) {
            const place = running
                ? (existing.command.moves ? placeOfMove(priorSub) : existing.targetBar ?? placeOfMove(priorSub))
                : undefined;
            if (place !== undefined) {
                if (existing.createdAt < takeBegan) continue;
                const key = bucketForBar(place);
                newest = Math.max(newest, existing.createdAt);
                if (changesScore(priorSub)) scoresByBucket.set(key, (scoresByBucket.get(key) ?? 0) + 1);
                mixerOpsByBucket.set(key, (mixerOpsByBucket.get(key) ?? 0) + mixerOpsCountOfMove(priorSub));
            } else if (existing.createdAt > now - barMs) {
                const key = running ? bucketForBar(currentBar) : 'untimed';
                newest = Math.max(newest, existing.createdAt);
                if (changesScore(priorSub)) scoresByBucket.set(key, (scoresByBucket.get(key) ?? 0) + 1);
                mixerOpsByBucket.set(key, (mixerOpsByBucket.get(key) ?? 0) + mixerOpsCountOfMove(priorSub));
            }
        }
    }

    for (const sub of subMoves) {
        if (sub.rehearse) continue;
        const bar = running ? placeOfMove(sub) ?? currentBar : undefined;
        const key = bucketForBar(bar);
        const existingScoresOnBar = scoresByBucket.get(key) ?? 0;
        const existingMixerOpsOnBar = mixerOpsByBucket.get(key) ?? 0;
        const hasScoreChange = changesScore(sub);
        const mixerOpsCount = mixerOpsCountOfMove(sub);
        const retryAfterMs = bar === undefined ? Math.max(250, Math.ceil(newest + barMs - now)) : 1500;
        if (hasScoreChange && existingScoresOnBar >= 1) {
            return {
                ok: false,
                error: new HostedPairingError(
                    'rate_cap_exceeded',
                    `Performer mode allows at most 1 score change per bar (${bar === undefined ? 'the last one is less than a bar old' : `bar ${bar} already has one`}).`,
                    429,
                    undefined,
                    defaultHintForHostedError('rate_cap_exceeded'),
                    retryAfterMs,
                ),
            };
        }
        if (mixerOpsCount > 0 && existingMixerOpsOnBar + mixerOpsCount > 8) {
            return {
                ok: false,
                error: new HostedPairingError(
                    'rate_cap_exceeded',
                    `Performer mode allows at most 8 mixer operations per bar (${bar === undefined ? 'this bar' : `bar ${bar}`} would reach ${existingMixerOpsOnBar + mixerOpsCount}).`,
                    429,
                    undefined,
                    defaultHintForHostedError('rate_cap_exceeded'),
                    retryAfterMs,
                ),
            };
        }
        if (hasScoreChange) scoresByBucket.set(key, existingScoresOnBar + 1);
        if (mixerOpsCount > 0) mixerOpsByBucket.set(key, existingMixerOpsOnBar + mixerOpsCount);
    }
    return { ok: true };
}

function validateTakeControlCommandForSession(
    _command: HostedTakeControlCommand,
    session: StoredHostedSession,
    now: number,
): { ok: true } | { ok: false; error: HostedPairingError; auditEvent?: 'scope_rejected' } {
    if (!session.scopes.includes('control')) {
        return { ok: false, error: insufficientScopeError('control'), auditEvent: 'scope_rejected' };
    }
    if (!hasActiveControl(session, now)) {
        return {
            ok: false,
            error: new HostedPairingError(
                'control_expired',
                'Performer mode has expired or was stopped by the musician.',
                403,
            ),
            auditEvent: 'scope_rejected',
        };
    }
    return { ok: true };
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
    private readonly maxSessionLifetimeMs: number;
    private readonly pairTtlMs: number;
    private readonly unpairedMcpTtlMs: number;
    private readonly commandTtlMs: number;
    private readonly performCommandTtlMs: number;
    private readonly browserLeaseMs: number;
    private readonly maxActiveSessions: number;
    private readonly maxActiveMcpSessions: number;
    private readonly maxRequestsPerSession: number;
    private readonly maxCommandsPerSession: number;
    private readonly rateLimiter?: HostedRateLimiter;
    private readonly onEvent?: (event: HostedPairingAuditEvent) => void;
    private readonly roomPresence = new Map<string, number>();

    private recordRoomPresence(room: string | undefined, now: number): void {
        if (this.roomPresence.size >= 512) {
            for (const [k, ts] of this.roomPresence) {
                if (now - ts >= this.browserLeaseMs) this.roomPresence.delete(k);
            }
            if (this.roomPresence.size >= 512) {
                const firstKey = this.roomPresence.keys().next().value;
                if (firstKey) this.roomPresence.delete(firstKey);
            }
        }
        this.roomPresence.set('__any__', now);
        if (room) this.roomPresence.set(room, now);
    }

    private readRoomPresence(
        room: string | undefined,
        now: number,
        pairingSession?: Pick<StoredHostedSession, 'lastBrowserSyncAt' | 'expiresAt' | 'clientTokenHash' | 'pairExpiresAt'> | null,
    ): { browserConnected: boolean; lastBrowserSyncAgoMs: number | null } {
        if (pairingSession) {
            const connected = !isHostedSessionExpired(pairingSession, now, this.browserLeaseMs);
            return {
                browserConnected: connected,
                lastBrowserSyncAgoMs: connected ? Math.max(0, now - pairingSession.lastBrowserSyncAt) : null,
            };
        }
        const key = room ?? '__any__';
        const lastSeen = this.roomPresence.get(key);
        const connected = lastSeen !== undefined && now - lastSeen < this.browserLeaseMs;
        return {
            browserConnected: connected,
            lastBrowserSyncAgoMs: connected && lastSeen !== undefined ? Math.max(0, now - lastSeen) : null,
        };
    }

    setSessionCrowdRequest(
        sessionId: string,
        crowdRequest: NonNullable<HostedTakeStatus['crowdRequest']> | null,
    ): void {
        setHostedSessionCrowdRequest(sessionId, crowdRequest);
    }

    constructor(options: HostedPairingServiceOptions) {
        this.store = options.store;
        this.now = options.now ?? Date.now;
        this.sessionTtlMs = assertPositiveInt('sessionTtlMs', options.sessionTtlMs ?? HOSTED_PAIRING_DEFAULTS.sessionTtlMs);
        const defaultMaxLife = options.sessionTtlMs !== undefined
            ? options.sessionTtlMs
            : HOSTED_PAIRING_DEFAULTS.maxSessionLifetimeMs;
        this.maxSessionLifetimeMs = Math.max(
            this.sessionTtlMs,
            assertPositiveInt('maxSessionLifetimeMs', options.maxSessionLifetimeMs ?? defaultMaxLife),
        );
        this.pairTtlMs = assertPositiveInt('pairTtlMs', options.pairTtlMs ?? HOSTED_PAIRING_DEFAULTS.pairTtlMs);
        this.unpairedMcpTtlMs = assertPositiveInt(
            'unpairedMcpTtlMs',
            options.unpairedMcpTtlMs ?? HOSTED_PAIRING_DEFAULTS.unpairedMcpTtlMs,
        );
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
            throw new HostedPairingError(
                'rate_limited',
                'Too many studio pairing requests. Retry shortly.',
                429,
                undefined,
                defaultHintForHostedError('rate_limited'),
                decision.retryAfterMs ?? 2000,
            );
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
        this.recordRoomPresence(projectId, now);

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
            if (session.pairExpiresAt <= currentNow) {
                return { kind: 'noop', result: { ok: false } };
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
                    prior.kind === 'setlist' ||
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
                  action: HostedPairingAuditEvent['commandAction'];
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

            const parsed = hostedCommandRequestSchemaV12.safeParse(raw);
            if (!parsed.success) {
                if (!session.scopes.includes('perform') && !hasActiveControl(session, currentNow)) {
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
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This studio pairing request has invalid fields.', 400),
                    },
                };
            }
            const input = parsed.data;
            const isRehearse = input.command.type === 'rehearse';
            const needsControl = input.command.type === 'perform' || input.command.type === 'take_control';
            if (isRehearse) {
                if (!session.scopes.includes('read') && !session.scopes.includes('draft')) {
                    return {
                        kind: 'noop',
                        result: {
                            ok: false,
                            error: insufficientScopeError('read'),
                            auditEvent: 'scope_rejected',
                            projectId: session.projectId,
                        },
                    };
                }
            } else if (!needsControl && !session.scopes.includes('perform')) {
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
                    action: commandAuditAction(existing.command),
                    value: projectCommandReceipt(existing, currentNow),
                });
            }

            if (input.command.type === 'cue') {
                const cueCheck = validateCueCommandForSession(input.command, session);
                if (!cueCheck.ok) {
                    return preserveSweep({ ok: false, error: cueCheck.error });
                }
            } else if (input.command.type === 'slot_fill') {
                const slotCheck = validateSlotFillCommandForSession(input.command, session);
                if (!slotCheck.ok) {
                    return preserveSweep({ ok: false, error: slotCheck.error });
                }
            } else if (input.command.type === 'perform') {
                const perfCheck = validatePerformCommandForSession(input.command, session, currentNow);
                if (!perfCheck.ok) {
                    return preserveSweep({
                        ok: false,
                        error: perfCheck.error,
                        auditEvent: perfCheck.auditEvent,
                        projectId: session.projectId,
                    });
                }
            } else if (input.command.type === 'take_control') {
                const tcCheck = validateTakeControlCommandForSession(input.command, session, currentNow);
                if (!tcCheck.ok) {
                    return preserveSweep({
                        ok: false,
                        error: tcCheck.error,
                        auditEvent: tcCheck.auditEvent,
                        projectId: session.projectId,
                    });
                }
            } else if (input.command.type === 'rehearse') {
                const rehCheck = validateRehearseCommandForSession(input.command, session);
                if (!rehCheck.ok) {
                    return preserveSweep({
                        ok: false,
                        error: rehCheck.error,
                        auditEvent: rehCheck.auditEvent,
                        projectId: session.projectId,
                    });
                }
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
                    action: commandAuditAction(record.command),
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
        if (!session.scopes.includes('perform') && !hasActiveControl(session, currentNow)) {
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
            commandAction: commandAuditAction(command.command),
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
                      status: 'scheduled' | 'armed' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedPairingAuditEvent['commandAction'];
                  };
                  commandUpdateAudit?: {
                      requestId: string;
                      status: 'completed' | 'cancelled' | 'applied' | 'expired';
                      commandAction: HostedPairingAuditEvent['commandAction'];
                  };
                  deliveredCommandAudit?: { requestId: string; commandAction: HostedPairingAuditEvent['commandAction'] };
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
            const { snapshot, ack, commandAck, commandAcks, commandUpdate, commandUpdates, maxCommands } = parsed.data;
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
            // F-007b: After a human stages a co-pilot draft in the Code view, they may
            // click "Apply now" (`staged -> applied`), "Arm at next phrase" (`staged -> armed`
            // with targetBar, then `armed -> applied` with actualBar or `expired`), or discard (`rejected`).
            // Unreviewed `pending -> applied` still requires explicit `direct` + `control` scope.
            const completingReview = Boolean(
                ackTarget && ackTarget.status === 'staged' &&
                (ack?.status === 'applied' || ack?.status === 'armed' || ack?.status === 'rejected'),
            );
            const timed = Boolean(
                ackTarget &&
                ((ackTarget.direct && 'performance' in ackTarget.draft && ackTarget.draft.performance) ||
                    ackTarget.status === 'armed' ||
                    (ackTarget.status === 'staged' && ack?.status === 'armed')),
            );
            const completingArmed = Boolean(
                ackTarget && ackTarget.status === 'armed' && (ack?.status === 'applied' || ack?.status === 'expired'),
            );
            const timedStatus = ack?.status === 'armed' || ack?.status === 'expired' || ack?.targetBar !== undefined || ack?.actualBar !== undefined;
            // Sent again, because the answer to the first one got lost. It changes nothing.
            const repeated = Boolean(ackTarget?.delivered && ackTarget.status === ack?.status);
            if (ack && !repeated && ((!timed && timedStatus) || !ackTarget?.delivered ||
                (!completingReview && !completingArmed && !['pending', 'expired', ack.status].includes(ackTarget.status)) ||
                (ack.status === 'applied' && !completingReview && !completingArmed && (!ackTarget.direct || !session.scopes.includes('control'))))) {
                return preserveSweep({
                    ok: false,
                    error: new HostedPairingError('invalid_ack', 'The browser cannot acknowledge this draft status.', 409),
                });
            }

            const incomingAcks = commandAcks ?? (commandAck ? [commandAck] : []);
            const incomingUpdates = commandUpdates ?? (commandUpdate ? [commandUpdate] : []);
            const canAckCommandEntry = (entry: StoredHostedPerformCommand | undefined) => {
                if (!entry) return false;
                if (entry.command.type === 'rehearse') {
                    return session.scopes.includes('read') || session.scopes.includes('draft');
                }
                return session.scopes.includes('perform') || hasActiveControl(session, currentNow);
            };

            const pendingAckMap = new Map<string, typeof incomingAcks[number]>();
            for (const item of incomingAcks) {
                const target = getOwnEntry(session.commands, item.requestId);
                if (
                    canAckCommandEntry(target) &&
                    target &&
                    target.delivered &&
                    target.status === 'pending' &&
                    target.expiresAt > currentNow
                ) {
                    pendingAckMap.set(item.requestId, item);
                }
            }

            // DJ4.07–08: Command update receipts are evaluated one by one AFTER the pending command
            // acks of this same sync are applied (so `ack: scheduled` + `update: applied` in one
            // sync is coherent). A rejected receipt is reported in `commandUpdateResults[]` with
            // HTTP 200 and never fails the sync, so it can no longer block `expiresAt` renewal.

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
            let commandAckResults: HostedCommandAckResult[] | undefined;
            let commandAckAudit:
                | {
                      requestId: string;
                      status: 'scheduled' | 'armed' | 'rejected';
                      accepted: boolean;
                      commandAction?: HostedPairingAuditEvent['commandAction'];
                  }
                | undefined;
            if (incomingAcks.length > 0) {
                const ackResults: HostedCommandAckResult[] = [];
                for (const item of incomingAcks) {
                    const target = getOwnEntry(session.commands, item.requestId);
                    const willAccept = pendingAckMap.has(item.requestId) && target !== undefined && target.status === 'pending';
                    if (willAccept && target) {
                        target.status = item.status;
                        target.targetBar = item.status === 'armed' ? item.targetBar : undefined;
                        target.reason = item.reason;
                        target.updatedAt = currentNow;
                        ackResults.push({ requestId: item.requestId, accepted: true });
                        commandAckAudit ??= {
                            requestId: item.requestId,
                            status: item.status,
                            accepted: true,
                            commandAction: commandAuditAction(target.command),
                        };
                    } else {
                        ackResults.push({ requestId: item.requestId, accepted: false });
                        commandAckAudit ??= {
                            requestId: item.requestId,
                            status: item.status,
                            accepted: false,
                            commandAction: target ? commandAuditAction(target.command) : undefined,
                        };
                    }
                }
                if (commandAck) commandAckResult = ackResults[0];
                if (commandAcks) {
                    commandAckResults = ackResults;
                    commandAckResult ??= ackResults[0];
                }
            }

            let commandUpdateAudit:
                | {
                      requestId: string;
                      status: 'completed' | 'cancelled' | 'applied' | 'expired';
                      commandAction: HostedPairingAuditEvent['commandAction'];
                  }
                | undefined;
            const commandUpdateResults: CommandUpdateItemResult[] = [];
            for (const upd of incomingUpdates) {
                const target = getOwnEntry(session.commands, upd.requestId);
                const effectiveStatus = target?.status;
                const commandType = target?.command.type;
                const isIdempotentReplay =
                    target !== undefined &&
                    effectiveStatus === upd.status &&
                    (upd.status === 'completed' ||
                        (upd.status === 'applied' && target.actualBar === upd.actualBar) ||
                        ((upd.status === 'cancelled' || upd.status === 'expired') && target.reason === upd.reason));
                const validTransition =
                    (effectiveStatus === 'scheduled' && (upd.status === 'completed' || upd.status === 'cancelled' ||
                        // A score that would play at once or an in-memory rehearsal was held back / failed.
                        (upd.status === 'expired' && (commandType === 'perform' || commandType === 'rehearse')) ||
                        // DJ4.07: a startup perform/take_control move that ran at its bar before the browser
                        // ever armed it reports `applied` directly from `scheduled`.
                        (upd.status === 'applied' && (commandType === 'perform' || commandType === 'take_control')))) ||
                    (effectiveStatus === 'armed' && (upd.status === 'applied' || upd.status === 'cancelled' || upd.status === 'expired'));
                const canApplyUpdate =
                    canAckCommandEntry(target) &&
                    target !== undefined &&
                    target.delivered &&
                    expectsCommandUpdate(target.command) &&
                    (validTransition || isIdempotentReplay);
                if (!canApplyUpdate) {
                    commandUpdateResults.push({
                        requestId: upd.requestId,
                        accepted: false,
                        errorCode: 'invalid_ack',
                        reason: !target
                            ? 'There is no command with that ID in this session.'
                            : !canAckCommandEntry(target)
                                ? 'This session has no permission to update that command.'
                                : !target.delivered
                                    ? 'The command has not been delivered to this browser yet.'
                                    : !expectsCommandUpdate(target.command)
                                        ? 'That command does not report progress updates.'
                                        : 'The browser cannot move this command to that status.',
                    });
                    continue;
                }
                if (target && (target.status === 'scheduled' || target.status === 'armed')) {
                    target.status = upd.status;
                    if (upd.status === 'applied') {
                        target.actualBar = upd.actualBar;
                        target.lateMs = upd.lateMs;
                        target.reason = undefined;
                    } else if (upd.status === 'cancelled' || upd.status === 'expired') {
                        target.reason = upd.reason;
                    } else {
                        target.reason = undefined;
                    }
                    target.updatedAt = currentNow;
                    commandUpdateAudit ??= {
                        requestId: upd.requestId,
                        status: upd.status,
                        commandAction: commandAuditAction(target.command),
                    };
                }
                commandUpdateResults.push({
                    requestId: upd.requestId,
                    accepted: true,
                    status: upd.status,
                });
            }

            // Phase 5: Enforce Performer mode `controlExpiresAt` server-side on sync.
            if (session.scopes.includes('control') && session.controlExpiresAt !== undefined && session.controlExpiresAt <= currentNow) {
                session.scopes = session.scopes.filter((s) => s !== 'control');
                session.controlExpiresAt = undefined;
            }

            const mergedSeen: Partial<Record<HostedLane, StoredHostedLaneFingerprint>> = {
                ...priorSeen,
                ...nextLaneFingerprints,
            };
            session.snapshot = copyHostedSnapshot(snapshot);
            session.seenSnapshots = Object.keys(mergedSeen).length > 0 ? mergedSeen : undefined;
            const previousSyncAt = session.lastBrowserSyncAt;
            session.lastBrowserSyncAt = currentNow;
            // F-016: sliding renewal while owner tab syncs, capped at createdAt + maxSessionLifetimeMs (4h default).
            const slidExpiresAt = Math.min(currentNow + this.sessionTtlMs, session.createdAt + this.maxSessionLifetimeMs);
            if (slidExpiresAt > session.expiresAt) {
                session.expiresAt = slidExpiresAt;
            }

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
                } else if ('kind' in pending.draft && pending.draft.kind === 'setlist') {
                    pending.delivered = true;
                    pending.updatedAt = currentNow;
                    pendingItem = structuredClone(pending.draft);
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
            let deliveredCommands: HostedDeliveredCommand[] | undefined;
            let deliveredCommandAudit: { requestId: string; commandAction: HostedPairingAuditEvent['commandAction'] } | undefined;
            const activeControl = hasActiveControl(session, currentNow);
            const canDeliverPerform = session.scopes.includes('perform') || activeControl;
            const canDeliverRehearse = session.scopes.includes('read') || session.scopes.includes('draft');
            const isCommandDeliverable = (entry: StoredHostedPerformCommand) => {
                if (entry.status !== 'pending' || entry.expiresAt <= currentNow) return false;
                if (entry.command.type === 'rehearse') return canDeliverRehearse;
                if (entry.command.type === 'perform' || entry.command.type === 'take_control') return activeControl;
                return session.scopes.includes('perform');
            };
            const batchCap = maxCommands !== undefined ? Math.min(8, Math.max(1, maxCommands)) : 1;
            if ((canDeliverPerform || canDeliverRehearse) && session.commands) {
                const eligible = Object.values(session.commands)
                    .filter(isCommandDeliverable)
                    .sort((a, b) => a.createdAt - b.createdAt)
                    .slice(0, batchCap);
                if (eligible.length > 0) {
                    const mapped: HostedDeliveredCommand[] = [];
                    for (const item of eligible) {
                        item.delivered = true;
                        item.updatedAt = currentNow;
                        mapped.push({
                            requestId: item.requestId,
                            command: structuredClone(item.command),
                            ttlMs: Math.max(0, item.expiresAt - currentNow),
                        });
                    }
                    deliveredCommand = mapped[0] ?? null;
                    if (maxCommands !== undefined && maxCommands > 1) {
                        deliveredCommands = mapped;
                    }
                    deliveredCommandAudit = {
                        requestId: eligible[0].requestId,
                        commandAction: commandAuditAction(eligible[0].command),
                    };
                } else if (maxCommands !== undefined && maxCommands > 1 && canDeliverPerform) {
                    deliveredCommands = [];
                }
            }

            const includeCommandField = canDeliverPerform || deliveredCommand !== null || commandAckResult !== undefined;
            // DJ4.08: controller ownership + reconnect state. `disconnected_holding` means this sync
            // resumed after more than half the browser lease had gone quiet while paired.
            const controllerState: ControllerOwnershipView['state'] = activeControl
                ? 'ai_active'
                : !paired
                    ? 'idle'
                    : currentNow - previousSyncAt > this.browserLeaseMs / 2
                        ? 'disconnected_holding'
                        : 'idle';
            const reconnect = computeReconnectState(snapshot.takeStatus, controllerState);
            const value: HostedSyncResult = {
                paired,
                pending: pendingItem,
                expiresAt: session.expiresAt,
                ...(activeControl && session.controlExpiresAt !== undefined ? { controlExpiresAt: session.controlExpiresAt, scopes: effectiveSessionScopes(session, currentNow) } : {}),
                ...(pendingItem && pending?.direct && activeControl ? { direct: true as const } : {}),
                ...(includeCommandField ? { command: deliveredCommand } : {}),
                ...(deliveredCommands !== undefined ? { commands: deliveredCommands } : {}),
                ...(commandAckResult ? { commandAckResult } : {}),
                ...(commandAckResults ? { commandAckResults } : {}),
                ...(commandUpdateResults.length > 0 ? { commandUpdateResults } : {}),
                reconnect,
                nextSafeBar: reconnect.nextSafeBar,
                leadTimeMs: reconnect.leadTimeMs,
                leadTimeBars: reconnect.leadTimeBars,
                sampleReadiness: reconnect.sampleReadiness,
                controllerState,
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
        this.recordRoomPresence(outcome.projectId, now);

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
        // F-023: Unpaired MCP session lives for its own TTL (15 min) so an expired 5-min pair request never kills it.
        const unpairedExpiresAt = now + (browserApproval ? this.pairTtlMs : this.unpairedMcpTtlMs);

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
        rawMcpSessionId: unknown, ownerOrigin: string, owner: { sessionId: string; ownerToken: string },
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
            if (session.pairExpiresAt <= currentNow) {
                return { kind: 'noop', result: { ok: false } };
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
        return copyHostedSnapshot(pairingSession.snapshot);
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
                    const applied = receipt.status === 'applied'
                        ? true
                        : canRead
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
                if (structuredRequest.draft.kind === 'setlist') {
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
                        kind: 'setlist',
                        applied: receipt.status === 'applied',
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
            receipt.status === 'applied' ||
            (isOpen &&
                snapshot.revision > sent.baseRevision &&
                canonicalHostedStudioSource(snapshot.tracks[sent.trackId]) === canonicalHostedStudioSource(sent.source));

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
            commandAction: commandAuditAction(command.command),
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
                    prior.kind === 'setlist' ||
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

    // -------------------------------------------------------------------------
    // Phase 4: Setlist drafts, take status, and timed cues (`perform` scope).
    // -------------------------------------------------------------------------

    /** Read live take status (bar, section, next cues, ledger tail, peak/RMS levels) with `read` scope. */
    async getTakeStatus(
        sessionId: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedTakeStatus> {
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
        this.emit({ event: 'take_status_read', at: currentNow, sessionId: session.sessionId, projectId: session.projectId });
        return buildTakeStatusSnapshot(session, currentNow);
    }

    /** Phase 4: Long-poll until a target bar or cue settles (read scope, 1 rate-limit call). */
    async waitTakeStatus(
        sessionId: string,
        token: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedTakeStatus & { satisfied: boolean; pollAfterMs: number }> {
        const now = this.now();
        await this.enforceRateLimit('agent_read', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);
        const parsed = hostedTakeWaitInputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
            throw new HostedPairingError('invalid_input', 'take-wait accepts untilBar, untilCueId, and timeoutMs (<= 25000).', 400);
        }
        const { untilBar, untilCueId, timeoutMs = 15_000 } = parsed.data;
        const deadline = Date.now() + Math.min(25_000, Math.max(0, timeoutMs));

        const checkSatisfied = (ts: HostedTakeStatus): boolean => {
            if (untilBar !== undefined && (ts.bar >= untilBar || ts.state === 'ended')) return true;
            if (untilCueId !== undefined) {
                if (ts.ledgerTail.some((e) => e.requestId === untilCueId)) return true;
                if (ts.setlist?.cues.some((c) => c.id === untilCueId && c.status !== 'armed' && c.status !== 'pending')) return true;
            }
            return untilBar === undefined && untilCueId === undefined;
        };

        while (true) {
            const session = await this.store.getSession(id);
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifySecretHash(session.clientTokenHash, secret)) {
                this.emit({ event: 'auth_rejected', at: currentNow, sessionId: id, errorCode: 'unauthorized' });
                throw unauthorizedError();
            }
            if (!session.scopes.includes('read')) {
                this.emit({ event: 'scope_rejected', at: currentNow, sessionId: session.sessionId, projectId: session.projectId, errorCode: 'insufficient_scope' });
                throw insufficientScopeError('read');
            }
            const status = buildTakeStatusSnapshot(session, currentNow);
            const satisfied = checkSatisfied(status);
            if (satisfied || Date.now() >= deadline) {
                this.emit({ event: 'take_wait_completed', at: currentNow, sessionId: session.sessionId, projectId: session.projectId });
                return { ...status, satisfied, pollAfterMs: 1000 };
            }
            await sleepMs(Math.min(180, Math.max(20, deadline - Date.now())));
        }
    }

    /** Phase 4: Remote MCP long-poll `hosted_take_wait` (`read` scope). */
    async mcpTakeWait(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedTakeStatus & { satisfied: boolean; pollAfterMs: number }> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request or hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_read', context, now);
        if (!pairingSession.scopes.includes('read')) {
            throw insufficientScopeError('read');
        }
        const parsed = hostedTakeWaitInputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
            throw new HostedPairingError('invalid_input', 'hosted_take_wait accepts untilBar, untilCueId, and timeoutMs (<= 25000).', 400);
        }
        const { untilBar, untilCueId, timeoutMs = 15_000 } = parsed.data;
        const deadline = Date.now() + Math.min(25_000, Math.max(0, timeoutMs));
        const checkSatisfied = (ts: HostedTakeStatus): boolean => {
            if (untilBar !== undefined && (ts.bar >= untilBar || ts.state === 'ended')) return true;
            if (untilCueId !== undefined) {
                if (ts.ledgerTail.some((e) => e.requestId === untilCueId)) return true;
                if (ts.setlist?.cues.some((c) => c.id === untilCueId && c.status !== 'armed' && c.status !== 'pending')) return true;
            }
            return untilBar === undefined && untilCueId === undefined;
        };

        while (true) {
            const session = await this.store.getSession(pairingSession.sessionId);
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                throw unauthorizedError();
            }
            const status = buildTakeStatusSnapshot(session, currentNow);
            const satisfied = checkSatisfied(status);
            if (satisfied || Date.now() >= deadline) {
                this.emit({ event: 'take_wait_completed', at: currentNow, sessionId: session.sessionId, projectId: session.projectId });
                return { ...status, satisfied, pollAfterMs: 1000 };
            }
            await sleepMs(Math.min(180, Math.max(20, deadline - Date.now())));
        }
    }

    /** Propose a full setlist (scores, ramps, mixer moves, bars) for musician approval in the Code view (`draft` scope). */
    async submitSetlistDraft(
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

            const parsed = hostedSetlistDraftRequestSchema.safeParse(raw);
            if (!parsed.success) {
                return {
                    kind: 'noop',
                    result: {
                        ok: false,
                        error: new HostedPairingError('invalid_input', 'This setlist draft request has invalid fields.', 400),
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
                    prior.kind !== 'setlist' ||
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

            const checked = validateSetlistPlanForSession(input.plan, session);
            if (!checked.ok) {
                return preserveSweep({ ok: false, error: checked.error });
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

            const item: HostedPendingSetlistDraft = {
                kind: 'setlist',
                requestId: input.requestId,
                plan: structuredClone(input.plan),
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

    async mcpGetTakeStatus(rawMcpSessionId: unknown, context?: HostedCallContext): Promise<HostedTakeStatus> {
        const { pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem or hosted_pair_request.', 401);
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
        this.emit({ event: 'take_status_read', at: now, sessionId: pairingSession.sessionId, projectId: pairingSession.projectId });
        return buildTakeStatusSnapshot(pairingSession, now);
    }

    async mcpProposeSetlistDraft(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedDraftReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem or hosted_pair_request.', 401);
        }
        await this.enforceRateLimit('agent_draft', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This setlist draft request has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const unknownKeys = Object.keys(candidate).filter((k) => k !== 'plan' && k !== 'requestId');
        if (unknownKeys.length > 0) {
            throw new HostedPairingError('invalid_input', 'This setlist draft request has invalid fields.', 400);
        }
        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This setlist draft request has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }
        const parsed = hostedSetlistDraftRequestSchema.safeParse({ requestId, plan: candidate.plan });
        if (!parsed.success) {
            throw new HostedPairingError('invalid_input', 'This setlist draft request has invalid fields.', 400);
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
            const swept = sweepRequestExpiries(session, currentNow);
            const preserveSweep = (result: SubmitOutcome): HostedStoreMutationResult<SubmitOutcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };

            const existing = getOwnEntry(session.requests, input.requestId);
            if (existing) {
                const prior = existing.draft;
                if (
                    existing.direct ||
                    !('kind' in prior) ||
                    prior.kind !== 'setlist' ||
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

            const checked = validateSetlistPlanForSession(input.plan, session);
            if (!checked.ok) {
                return preserveSweep({ ok: false, error: checked.error });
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

            const item: HostedPendingSetlistDraft = {
                kind: 'setlist',
                requestId: input.requestId,
                plan: structuredClone(input.plan),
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

    async mcpSubmitCueCommand(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_redeem or hosted_pair_request.', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'This cue command has invalid fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowed = new Set([
            'action', 'timing', 'ramps', 'operations', 'setlistRequestId', 'cueId', 'draftRequestId', 'label', 'requestId',
        ]);
        if (Object.keys(candidate).some((k) => !allowed.has(k))) {
            throw new HostedPairingError('invalid_input', 'This cue command has invalid fields.', 400);
        }
        let requestId: string = randomUUID();
        if (candidate.requestId !== undefined) {
            const parsedId = hostedRequestIdSchema.safeParse(candidate.requestId);
            if (!parsedId.success) {
                throw new HostedPairingError('invalid_input', 'This cue command has invalid fields.', 400);
            }
            requestId = parsedId.data;
        }
        const action = candidate.action ?? 'arm';
        const commandCandidate: Record<string, unknown> = {
            type: 'cue',
            action,
            ...(candidate.timing !== undefined ? { timing: candidate.timing } : {}),
            ...(candidate.ramps !== undefined ? { ramps: candidate.ramps } : {}),
            ...(candidate.operations !== undefined ? { operations: candidate.operations } : {}),
            ...(candidate.setlistRequestId !== undefined ? { setlistRequestId: candidate.setlistRequestId } : {}),
            ...(candidate.cueId !== undefined ? { cueId: candidate.cueId } : {}),
            ...(candidate.draftRequestId !== undefined ? { draftRequestId: candidate.draftRequestId } : {}),
            ...(candidate.label !== undefined ? { label: candidate.label } : {}),
        };
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({ requestId, command: commandCandidate });
        if (!parsedReq.success || parsedReq.data.command.type !== 'cue') {
            throw new HostedPairingError('invalid_input', 'This cue command has invalid fields.', 400);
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

            const cueCheck = validateCueCommandForSession(command, session);
            if (!cueCheck.ok) {
                return preserveSweep({ ok: false, error: cueCheck.error });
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

    /** Phase 4: Remote MCP `hosted_slot_fill` (`perform` scope) — fills a pre-approved co-pilot slot. */
    async mcpSubmitSlotFill(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request or hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'hosted_slot_fill requires setlistRequestId, slotId, and source.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowed = new Set(['setlistRequestId', 'slotId', 'source', 'requestId']);
        if (Object.keys(candidate).some((k) => !allowed.has(k))) {
            throw new HostedPairingError('invalid_input', 'hosted_slot_fill has unexpected fields.', 400);
        }
        const requestId = candidate.requestId !== undefined ? parseInput(hostedRequestIdSchema, candidate.requestId) : randomUUID();
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({
            requestId,
            command: {
                type: 'slot_fill',
                setlistRequestId: candidate.setlistRequestId,
                slotId: candidate.slotId,
                source: candidate.source,
            },
        });
        if (!parsedReq.success || parsedReq.data.command.type !== 'slot_fill') {
            throw new HostedPairingError('invalid_input', 'hosted_slot_fill requires valid setlistRequestId, slotId, and source.', 400);
        }
        const command = parsedReq.data.command;

        type Outcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<Outcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            if (!session.scopes.includes('perform')) {
                return { kind: 'noop', result: { ok: false, error: insufficientScopeError('perform'), auditEvent: 'scope_rejected', projectId: session.projectId } };
            }
            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: Outcome): HostedStoreMutationResult<Outcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };
            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                    return preserveSweep({ ok: false, error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409) });
                }
                return preserveSweep({ ok: true, deduplicated: true, projectId: session.projectId, value: projectCommandReceipt(existing, currentNow) });
            }
            const check = validateSlotFillCommandForSession(command, session);
            if (!check.ok) return preserveSweep({ ok: false, error: check.error });
            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({ ok: false, error: new HostedPairingError('session_limit', `This pairing reached its ${this.maxCommandsPerSession}-command limit.`, 429) });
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
            return { kind: 'commit', session, result: { ok: true, deduplicated: false, projectId: session.projectId, value: projectCommandReceipt(record, currentNow) } };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') await mcpStore.deleteMcpSession(mcpSessionHash);
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: pairingSession.sessionId, projectId: outcome.projectId, errorCode: outcome.error.code });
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
            commandAction: 'slot_fill',
        });
        return outcome.value;
    }

    /** Phase 5: Remote MCP `hosted_perform` (opt-in `control` scope) — direct timed edit + mixer ops under guardrails. */
    async mcpSubmitPerform(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request (requesting Performer control).', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'hosted_perform requires valid edit/mixer fields.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowed = new Set([
            'requestId', 'label', 'timing', 'targetBar', 'beat', 'forBeats',
            'source', 'edits', 'operations', 'ramps', 'macro', 'moves',
            'bpm', 'bpmBars', 'rehearse', 'anyway',
        ]);
        if (Object.keys(candidate).some((k) => !allowed.has(k))) {
            throw new HostedPairingError('invalid_input', 'hosted_perform has unexpected fields.', 400);
        }
        const requestId = candidate.requestId !== undefined ? parseInput(hostedRequestIdSchema, candidate.requestId) : randomUUID();
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({
            requestId,
            command: {
                type: 'perform',
                ...(candidate.label !== undefined ? { label: candidate.label } : {}),
                ...(candidate.timing !== undefined ? { timing: candidate.timing } : {}),
                ...(candidate.targetBar !== undefined ? { targetBar: candidate.targetBar } : {}),
                ...(candidate.beat !== undefined ? { beat: candidate.beat } : {}),
                ...(candidate.forBeats !== undefined ? { forBeats: candidate.forBeats } : {}),
                ...(candidate.source !== undefined ? { source: candidate.source } : {}),
                ...(candidate.edits !== undefined ? { edits: candidate.edits } : {}),
                ...(candidate.operations !== undefined ? { operations: candidate.operations } : {}),
                ...(candidate.ramps !== undefined ? { ramps: candidate.ramps } : {}),
                ...(candidate.macro !== undefined ? { macro: candidate.macro } : {}),
                ...(candidate.moves !== undefined ? { moves: candidate.moves } : {}),
                ...(candidate.bpm !== undefined ? { bpm: candidate.bpm } : {}),
                ...(candidate.bpmBars !== undefined ? { bpmBars: candidate.bpmBars } : {}),
                ...(candidate.rehearse !== undefined ? { rehearse: candidate.rehearse } : {}),
                ...(candidate.anyway !== undefined ? { anyway: candidate.anyway } : {}),
            },
        });
        if (!parsedReq.success || parsedReq.data.command.type !== 'perform') {
            throw new HostedPairingError('invalid_input', 'hosted_perform requires moves[] or at least one of source, edits, operations, ramps, macro, or bpm. beat runs from 1 to the last beat of the bar in quarter steps, forBeats works with mixer moves only, and both belong to targetBar. bpmBars needs bpm.', 400);
        }
        const command = parsedReq.data.command;

        type Outcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<Outcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: Outcome): HostedStoreMutationResult<Outcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };
            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                    return preserveSweep({ ok: false, error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409) });
                }
                return preserveSweep({ ok: true, deduplicated: true, projectId: session.projectId, value: projectCommandReceipt(existing, currentNow) });
            }
            const check = validatePerformCommandForSession(command, session, currentNow);
            if (!check.ok) return preserveSweep({ ok: false, error: check.error, auditEvent: check.auditEvent, projectId: session.projectId });
            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({ ok: false, error: new HostedPairingError('session_limit', `This pairing reached its ${this.maxCommandsPerSession}-command limit.`, 429) });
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
            return { kind: 'commit', session, result: { ok: true, deduplicated: false, projectId: session.projectId, value: projectCommandReceipt(record, currentNow) } };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') await mcpStore.deleteMcpSession(mcpSessionHash);
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: pairingSession.sessionId, projectId: outcome.projectId, errorCode: outcome.error.code });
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
            commandAction: 'perform',
        });
        return outcome.value;
    }

    /** Phase 5: Remote MCP `hosted_take_control` (opt-in `control` scope) — start or stop a live take, or go back to the safe loop. */
    async mcpSubmitTakeControl(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedCommandReceipt> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request (requesting Performer control).', 401);
        }
        await this.enforceRateLimit('agent_command', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'hosted_take_control requires action ("start", "stop", "save_loop" or "go_back").', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowed = new Set(['requestId', 'action', 'bars', 'tailSeconds', 'bpm', 'checkTake', 'sections']);
        if (Object.keys(candidate).some((k) => !allowed.has(k))) {
            throw new HostedPairingError('invalid_input', 'hosted_take_control has unexpected fields.', 400);
        }
        const requestId = candidate.requestId !== undefined ? parseInput(hostedRequestIdSchema, candidate.requestId) : randomUUID();
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({
            requestId,
            command: {
                type: 'take_control',
                action: candidate.action,
                ...(candidate.bars !== undefined ? { bars: candidate.bars } : {}),
                ...(candidate.tailSeconds !== undefined ? { tailSeconds: candidate.tailSeconds } : {}),
                ...(candidate.bpm !== undefined ? { bpm: candidate.bpm } : {}),
                ...(candidate.checkTake !== undefined ? { checkTake: candidate.checkTake } : {}),
                ...(candidate.sections !== undefined ? { sections: candidate.sections } : {}),
            },
        });
        if (!parsedReq.success || parsedReq.data.command.type !== 'take_control') {
            throw new HostedPairingError('invalid_input', 'hosted_take_control requires a valid action ("start", "stop", "save_loop" or "go_back").', 400);
        }
        const command = parsedReq.data.command;

        type Outcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<Outcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: Outcome): HostedStoreMutationResult<Outcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };
            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                    return preserveSweep({ ok: false, error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409) });
                }
                return preserveSweep({ ok: true, deduplicated: true, projectId: session.projectId, value: projectCommandReceipt(existing, currentNow) });
            }
            const check = validateTakeControlCommandForSession(command, session, currentNow);
            if (!check.ok) return preserveSweep({ ok: false, error: check.error, auditEvent: check.auditEvent, projectId: session.projectId });
            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({ ok: false, error: new HostedPairingError('session_limit', `This pairing reached its ${this.maxCommandsPerSession}-command limit.`, 429) });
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
            return { kind: 'commit', session, result: { ok: true, deduplicated: false, projectId: session.projectId, value: projectCommandReceipt(record, currentNow) } };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') await mcpStore.deleteMcpSession(mcpSessionHash);
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: pairingSession.sessionId, projectId: outcome.projectId, errorCode: outcome.error.code });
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
            commandAction: 'take_control',
        });
        return outcome.value;
    }

    /** v1.3: Remote MCP `hosted_rehearse` (`read` or `draft` scope) — silent in-memory score or multi-section setlist rehearsal before or during a take. */
    async mcpRehearse(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<Record<string, unknown>> {
        const { mcpSessionHash, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        if (!pairingSession) {
            throw new HostedPairingError('not_paired', 'Pair first with hosted_pair_request or hosted_pair_redeem.', 401);
        }
        await this.enforceRateLimit('agent_read', context, now);
        const mcpStore = this.ensureMcpStore();

        if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
            throw new HostedPairingError('invalid_input', 'hosted_rehearse requires source, edits, or sections.', 400);
        }
        const candidate = rawArgs as Record<string, unknown>;
        const allowed = new Set(['requestId', 'bar', 'bpm', 'source', 'edits', 'sections', 'waitMs']);
        if (Object.keys(candidate).some((k) => !allowed.has(k))) {
            throw new HostedPairingError('invalid_input', 'hosted_rehearse has unexpected fields.', 400);
        }
        if (
            candidate.waitMs !== undefined &&
            (!Number.isInteger(candidate.waitMs) || Number(candidate.waitMs) < 0 || Number(candidate.waitMs) > 25_000)
        ) {
            throw new HostedPairingError('invalid_input', 'waitMs must be an integer between 0 and 25000.', 400);
        }
        const waitMs = candidate.waitMs !== undefined ? Number(candidate.waitMs) : 12_000;
        const requestId = candidate.requestId !== undefined ? parseInput(hostedRequestIdSchema, candidate.requestId) : randomUUID();
        const parsedReq = hostedCommandRequestSchemaV12.safeParse({
            requestId,
            command: {
                type: 'rehearse',
                ...(candidate.bar !== undefined ? { bar: candidate.bar } : {}),
                ...(candidate.bpm !== undefined ? { bpm: candidate.bpm } : {}),
                ...(candidate.source !== undefined ? { source: candidate.source } : {}),
                ...(candidate.edits !== undefined ? { edits: candidate.edits } : {}),
                ...(candidate.sections !== undefined ? { sections: candidate.sections } : {}),
            },
        });
        if (!parsedReq.success || parsedReq.data.command.type !== 'rehearse') {
            throw new HostedPairingError('invalid_input', 'hosted_rehearse requires exactly one of source, edits, or sections.', 400);
        }
        const command = parsedReq.data.command;

        type Outcome =
            | { ok: true; deduplicated: boolean; projectId: string; value: HostedCommandReceipt }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'scope_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<Outcome>(pairingSession.sessionId, (session) => {
            const currentNow = this.now();
            if (!session || isHostedSessionExpired(session, currentNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, mcpSessionHash)) {
                return {
                    kind: session && isHostedSessionExpired(session, currentNow, this.browserLeaseMs) ? 'delete' : 'noop',
                    result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' },
                };
            }
            const swept = sweepCommandExpiries(session, currentNow);
            const preserveSweep = (result: Outcome): HostedStoreMutationResult<Outcome> =>
                swept ? { kind: 'commit', session, result } : { kind: 'noop', result };
            const commands = session.commands ?? {};
            const existing = getOwnEntry(commands, requestId);
            if (existing) {
                if (JSON.stringify(existing.command) !== JSON.stringify(command)) {
                    return preserveSweep({ ok: false, error: new HostedPairingError('request_conflict', 'The request ID was already used for a different command.', 409) });
                }
                return preserveSweep({ ok: true, deduplicated: true, projectId: session.projectId, value: projectCommandReceipt(existing, currentNow) });
            }
            const check = validateRehearseCommandForSession(command, session);
            if (!check.ok) return preserveSweep({ ok: false, error: check.error, auditEvent: check.auditEvent, projectId: session.projectId });
            if (Object.keys(commands).length >= this.maxCommandsPerSession) {
                return preserveSweep({ ok: false, error: new HostedPairingError('session_limit', `This pairing reached its ${this.maxCommandsPerSession}-command limit.`, 429) });
            }
            const record: StoredHostedPerformCommand = {
                requestId,
                command: structuredClone(command),
                delivered: false,
                status: 'pending',
                expiresAt: Math.min(currentNow + Math.max(this.performCommandTtlMs, 25_000), session.expiresAt),
                createdAt: currentNow,
                updatedAt: currentNow,
            };
            session.commands = { ...commands, [record.requestId]: record };
            return { kind: 'commit', session, result: { ok: true, deduplicated: false, projectId: session.projectId, value: projectCommandReceipt(record, currentNow) } };
        });

        if (!outcome.ok) {
            if (outcome.error.code === 'unauthorized') await mcpStore.deleteMcpSession(mcpSessionHash);
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: pairingSession.sessionId, projectId: outcome.projectId, errorCode: outcome.error.code });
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
            commandAction: 'rehearse',
        });

        if (waitMs <= 0) {
            return { ...outcome.value };
        }
        const deadline = Date.now() + waitMs;
        let latestReceipt = outcome.value;
        while (Date.now() < deadline) {
            const latestSession = await this.store.getSession(pairingSession.sessionId);
            const tNow = this.now();
            if (!latestSession || isHostedSessionExpired(latestSession, tNow, this.browserLeaseMs)) break;
            const foundRehearsal = latestSession.snapshot.takeStatus?.rehearsals?.find((r) => r.requestId === requestId);
            const cmdEntry = getOwnEntry(latestSession.commands, requestId);
            if (cmdEntry) latestReceipt = projectCommandReceipt(cmdEntry, tNow);
            if (foundRehearsal) {
                return {
                    ...latestReceipt,
                    status: 'completed',
                    rehearsal: structuredClone(foundRehearsal),
                };
            }
            if (latestReceipt.status === 'rejected' || latestReceipt.status === 'expired' || latestReceipt.status === 'cancelled') {
                return { ...latestReceipt };
            }
            if (latestReceipt.status === 'completed') {
                return { ...latestReceipt };
            }
            await sleepMs(Math.min(120, Math.max(25, deadline - Date.now())));
        }
        const finalSession = await this.store.getSession(pairingSession.sessionId);
        const finalRehearsal = finalSession?.snapshot.takeStatus?.rehearsals?.find((r) => r.requestId === requestId);
        return {
            ...latestReceipt,
            ...(finalRehearsal ? { status: 'completed', rehearsal: structuredClone(finalRehearsal) } : {}),
        };
    }

    /** Remote MCP `hosted_sound_search`. It says nothing about the project, so it works before pairing too. */
    async mcpSoundSearch(rawMcpSessionId: unknown, args: Record<string, unknown>, context?: HostedCallContext) {
        await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        const { query = '', type, limit = 12 } = args;
        if (typeof query !== 'string' || query.length > 80) throw new HostedPairingError('invalid_input', 'query is a text of up to 80 characters.', 400);
        if (type !== undefined && !SOUND_TYPES.includes(type as SoundType)) throw new HostedPairingError('invalid_input', `type is one of ${SOUND_TYPES.join(', ')}.`, 400);
        if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 40) throw new HostedPairingError('invalid_input', 'limit is a whole number from 1 to 40.', 400);
        const sounds = findSounds(query, { type: type as SoundType | undefined, limit: Number(limit) }).map(sound => ({
            name: sound.name, type: sound.type, about: sound.about,
            ...sound.range && { range: sound.range.map(noteName).join(' to ') },
            example: soundExample(sound),
        }));
        return { sounds, ...!sounds.length && { hint: `Nothing matches. Try one plain word, or a type: ${SOUND_TYPES.join(', ')}.` } };
    }

    /** Remote MCP `hosted_style_guide`: how a genre works. Like the sound search it says nothing about the project. */
    async mcpStyleGuide(rawMcpSessionId: unknown, args: Record<string, unknown>, context?: HostedCallContext) {
        await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        const { style = '' } = args;
        if (typeof style !== 'string' || style.length > 80) throw new HostedPairingError('invalid_input', 'style is a text of up to 80 characters.', 400);
        return styleGuide(style);
    }

    /** Phase 6: Remote MCP `hosted_help` — returns server version, tools with scopes, limits, poll defaults, and pairing state. */
    async mcpHelp(rawMcpSessionId: unknown, context?: HostedCallContext) {
        const { mcpSession, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        const activeScopes = pairingSession ? effectiveSessionScopes(pairingSession, now) : [];
        const controlActive = pairingSession ? hasActiveControl(pairingSession, now) : false;
        const presence = this.readRoomPresence(mcpSession.idePairRequest?.room, now, pairingSession);
        return {
            serverVersion: '0.3.0',
            pairing: {
                paired: Boolean(pairingSession),
                sessionId: pairingSession?.sessionId ?? null,
                scopes: activeScopes,
                expiresAt: pairingSession?.expiresAt ?? null,
                controlActive,
                controlExpiresAt: controlActive ? (pairingSession?.controlExpiresAt ?? null) : null,
                browserConnected: presence.browserConnected,
                lastBrowserSyncAgoMs: presence.lastBrowserSyncAgoMs,
                pendingPairRequest: mcpSession.idePairRequest
                    ? {
                          requestId: mcpSession.idePairRequest.requestId,
                          phrase: mcpSession.idePairRequest.phrase,
                          status: (mcpSession.idePairRequest.expiresAt ?? mcpSession.unpairedExpiresAt) <= now && mcpSession.idePairRequest.status === 'pending'
                              ? 'expired'
                              : mcpSession.idePairRequest.status,
                          expiresAt: mcpSession.idePairRequest.expiresAt ?? mcpSession.unpairedExpiresAt,
                      }
                    : null,
            },
            pollAfterMs: {
                pairRequest: 2500,
                takeWait: 1000,
            },
            rateCaps: {
                performerScoreChangesPerBar: 1,
                performerMixerOpsPerBar: 8,
                maxStemGain: 1.0,
                masterCeilingDbfs: -1,
            },
            resources: ['studio://playbook', 'studio://strudel', 'studio://hooks', 'studio://bench'],
            /** The same text as studio://strudel, for clients that cannot read resources. */
            strudelGuide: STRUDEL_GUIDE,
            prompts: ['perform_setlist', 'copilot_answer'],
            tools: [
                { name: 'hosted_help', scopes: [] },
                { name: 'hosted_sound_search', scopes: [] },
                { name: 'hosted_style_guide', scopes: [] },
                { name: 'hosted_pair_request', scopes: [] },
                { name: 'hosted_pair_redeem', scopes: [] },
                { name: 'hosted_project_read', scopes: ['read'] },
                { name: 'hosted_bass_read', scopes: ['read'] },
                { name: 'hosted_dj_read', scopes: ['read'] },
                { name: 'hosted_take_status', scopes: ['read'] },
                { name: 'hosted_take_wait', scopes: ['read'] },
                { name: 'hosted_request_status', scopes: ['read', 'draft'] },
                { name: 'hosted_command_status', scopes: ['perform'] },
                { name: 'hosted_draft_propose', scopes: ['draft'] },
                { name: 'hosted_multi_draft_propose', scopes: ['draft'] },
                { name: 'hosted_range_draft_propose', scopes: ['draft'] },
                { name: 'hosted_lane_propose', scopes: ['draft'] },
                { name: 'hosted_dj_propose_set', scopes: ['draft'] },
                { name: 'hosted_setlist_propose', scopes: ['draft'] },
                { name: 'hosted_transport', scopes: ['perform'] },
                { name: 'hosted_dj_perform', scopes: ['perform'] },
                { name: 'hosted_cue_arm', scopes: ['perform'] },
                { name: 'hosted_slot_fill', scopes: ['perform'] },
                { name: 'hosted_perform', scopes: ['control'] },
                { name: 'hosted_take_control', scopes: ['control'] },
                { name: 'hosted_rehearse', scopes: ['read'] },
            ],
        };
    }

    /** Phase 5: Browser owner revokes Performer mode (`control` scope) immediately while keeping playback & other scopes live. */
    async revokeControl(
        sessionId: string,
        ownerOrigin: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedRevokeControlResult> {
        const now = this.now();
        await this.enforceRateLimit('owner_sync', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type Outcome =
            | { ok: true; projectId: string; value: HostedRevokeControlResult }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<Outcome>(id, (session) => {
            const currentNow = this.now();
            if (!session) return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            if (isHostedSessionExpired(session, currentNow, this.browserLeaseMs)) {
                return { kind: 'delete', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (!verifySecretHash(session.ownerTokenHash, secret)) {
                return { kind: 'noop', result: { ok: false, error: unauthorizedError(), auditEvent: 'auth_rejected' } };
            }
            if (session.ownerOrigin !== ownerOrigin) {
                return { kind: 'noop', result: { ok: false, error: invalidOriginError(), auditEvent: 'origin_rejected', projectId: session.projectId } };
            }
            const nextScopes = session.scopes.filter((s) => s !== 'control');
            if (nextScopes.length === 0) nextScopes.push('read');
            session.scopes = nextScopes;
            session.controlExpiresAt = undefined;
            return {
                kind: 'commit',
                session,
                result: { ok: true, projectId: session.projectId, value: { controlRevoked: true, scopes: [...nextScopes] } },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: id, projectId: outcome.projectId, errorCode: outcome.error.code });
            }
            throw outcome.error;
        }
        this.emit({ event: 'control_revoked', at: now, sessionId: id, projectId: outcome.projectId });
        return outcome.value;
    }

    // -------------------------------------------------------------------------
    // Phase 5: Session renewal, code reissue (F-016), IDE-initiated pairing (F-017).
    // -------------------------------------------------------------------------

    /** F-016: explicitly renew a live browser-owned pairing session up to createdAt + maxSessionLifetimeMs (4h). */
    async renewSession(
        sessionId: string,
        ownerOrigin: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedRenewResult> {
        const now = this.now();
        await this.enforceRateLimit('owner_sync', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type RenewOutcome =
            | { ok: true; projectId: string; value: HostedRenewResult }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<RenewOutcome>(id, (session) => {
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
                    result: { ok: false, error: invalidOriginError(), auditEvent: 'origin_rejected', projectId: session.projectId },
                };
            }
            const maxExpiresAt = session.createdAt + this.maxSessionLifetimeMs;
            const nextExpiresAt = Math.min(currentNow + this.sessionTtlMs, maxExpiresAt);
            session.expiresAt = Math.max(session.expiresAt, nextExpiresAt);
            session.lastBrowserSyncAt = currentNow;
            return {
                kind: 'commit',
                session,
                result: { ok: true, projectId: session.projectId, value: { expiresAt: session.expiresAt, maxExpiresAt } },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: id, projectId: outcome.projectId, errorCode: outcome.error.code });
            }
            throw outcome.error;
        }
        this.emit({ event: 'session_renewed', at: now, sessionId: id, projectId: outcome.projectId });
        return outcome.value;
    }

    /** F-016: issue a fresh 5-minute single-use pairing code for an existing session without ending it. */
    async reissuePairCode(
        sessionId: string,
        ownerOrigin: string,
        token: unknown,
        context?: HostedCallContext,
    ): Promise<HostedReissueCodeResult> {
        const now = this.now();
        await this.enforceRateLimit('owner_sync', context, now);
        const { id, secret } = this.parseCredentials(sessionId, token, now);

        type ReissueOutcome =
            | { ok: true; projectId: string; value: HostedReissueCodeResult }
            | { ok: false; error: HostedPairingError; auditEvent?: 'auth_rejected' | 'origin_rejected'; projectId?: string };

        const outcome = await this.store.updateSession<ReissueOutcome>(id, (session) => {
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
                    result: { ok: false, error: invalidOriginError(), auditEvent: 'origin_rejected', projectId: session.projectId },
                };
            }
            const code = randomBytes(18).toString('base64url');
            const maxExpiresAt = session.createdAt + this.maxSessionLifetimeMs;
            session.expiresAt = Math.max(session.expiresAt, Math.min(currentNow + this.sessionTtlMs, maxExpiresAt));
            session.pairCodeHash = hashSecret(code);
            session.pairExpiresAt = Math.min(currentNow + this.pairTtlMs, session.expiresAt);
            session.lastBrowserSyncAt = currentNow;
            return {
                kind: 'commit',
                session,
                result: {
                    ok: true,
                    projectId: session.projectId,
                    value: { code, pairExpiresAt: session.pairExpiresAt, expiresAt: session.expiresAt },
                },
            };
        });

        if (!outcome.ok) {
            if (outcome.auditEvent) {
                this.emit({ event: outcome.auditEvent, at: now, sessionId: id, projectId: outcome.projectId, errorCode: outcome.error.code });
            }
            throw outcome.error;
        }
        this.emit({ event: 'pair_code_reissued', at: now, sessionId: id, projectId: outcome.projectId });
        return outcome.value;
    }

    /** F-017, F-022, F-023 & Phase 5: IDE-initiated pairing request over Remote MCP (long-poll supported, zero secrets). */
    async mcpRequestPairing(
        rawMcpSessionId: unknown,
        rawArgs: unknown,
        context?: HostedCallContext,
    ): Promise<HostedPairRequestResult> {
        const { mcpSessionHash, mcpSession, pairingSession, now } = await this.resolveMcpSession(rawMcpSessionId, context, 'tool');
        await this.enforceRateLimit('pair_start', context, now);
        const mcpStore = this.ensureMcpStore();

        const parsed = idePairRequestInputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
            throw new HostedPairingError(
                'invalid_input',
                'IDE pairing requests accept scopes (read, draft, perform, optional opt-in control), performerMinutes (5-60), clientLabel, room, requestId, and waitMs (<= 25000).',
                400,
            );
        }

        if (pairingSession) {
            const scopes = effectiveSessionScopes(pairingSession, now);
            const controlActive = hasActiveControl(pairingSession, now);
            const presence = this.readRoomPresence(mcpSession.idePairRequest?.room, now, pairingSession);
            return {
                requestId: mcpSession.idePairRequest?.requestId ?? 'paired',
                phrase: mcpSession.idePairRequest?.phrase ?? 'connected',
                scopes,
                expiresAt: pairingSession.expiresAt,
                status: 'approved',
                sessionId: pairingSession.sessionId,
                sessionExpiresAt: pairingSession.expiresAt,
                browserConnected: presence.browserConnected,
                lastBrowserSyncAgoMs: presence.lastBrowserSyncAgoMs,
                ...(controlActive && pairingSession.controlExpiresAt ? { controlExpiresAt: pairingSession.controlExpiresAt } : {}),
            };
        }

        const waitMs = Math.min(25_000, Math.max(0, parsed.data.waitMs ?? 0));

        const evaluateExisting = async (targetRequestId: string): Promise<HostedPairRequestResult | null> => {
            const latestMcp = await mcpStore.getMcpSession(mcpSessionHash);
            const currentNow = this.now();
            if (!latestMcp) {
                throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
            }
            if (latestMcp.pairingSessionId) {
                const linked = await this.store.getSession(latestMcp.pairingSessionId);
                if (linked && !isHostedSessionExpired(linked, currentNow, this.browserLeaseMs)) {
                    const scopes = effectiveSessionScopes(linked, currentNow);
                    const controlActive = hasActiveControl(linked, currentNow);
                    const presence = this.readRoomPresence(latestMcp.idePairRequest?.room, currentNow, linked);
                    return {
                        requestId: latestMcp.idePairRequest?.requestId ?? targetRequestId,
                        phrase: latestMcp.idePairRequest?.phrase ?? 'connected',
                        scopes,
                        expiresAt: linked.expiresAt,
                        status: 'approved',
                        sessionId: linked.sessionId,
                        sessionExpiresAt: linked.expiresAt,
                        browserConnected: presence.browserConnected,
                        lastBrowserSyncAgoMs: presence.lastBrowserSyncAgoMs,
                        ...(controlActive && linked.controlExpiresAt ? { controlExpiresAt: linked.controlExpiresAt } : {}),
                    };
                }
            }
            const req = latestMcp.idePairRequest;
            if (!req || req.requestId !== targetRequestId) return null;
            const reqExpiresAt = req.expiresAt ?? latestMcp.unpairedExpiresAt;
            if (req.status === 'pending' && reqExpiresAt <= currentNow) {
                // F-023: Mark request expired while keeping the unpaired MCP session alive until its 15-min TTL!
                await mcpStore.updateMcpSession(mcpSessionHash, (cur) => {
                    if (!cur?.idePairRequest || cur.idePairRequest.requestId !== targetRequestId) {
                        return { kind: 'noop', result: undefined };
                    }
                    return {
                        kind: 'commit',
                        session: {
                            ...cur,
                            idePairRequest: { ...cur.idePairRequest, status: 'expired' },
                        },
                        result: undefined,
                    };
                });
                return {
                    requestId: req.requestId,
                    phrase: req.phrase,
                    scopes: [...req.requestedScopes],
                    ...(req.performerMinutes !== undefined ? { performerMinutes: req.performerMinutes } : {}),
                    expiresAt: reqExpiresAt,
                    status: 'expired',
                };
            }
            const presence = this.readRoomPresence(req.room, currentNow, null);
            return {
                requestId: req.requestId,
                phrase: req.phrase,
                scopes: [...req.requestedScopes],
                ...(req.performerMinutes !== undefined ? { performerMinutes: req.performerMinutes } : {}),
                ...(req.room ? { room: req.room } : {}),
                expiresAt: reqExpiresAt,
                status: req.status,
                browserConnected: presence.browserConnected,
                lastBrowserSyncAgoMs: presence.lastBrowserSyncAgoMs,
                ...(req.status === 'pending' ? { pollAfterMs: 2500 } : {}),
            };
        };

        const waitForResolution = async (reqId: string, initial: HostedPairRequestResult): Promise<HostedPairRequestResult> => {
            if (initial.status !== 'pending' || waitMs <= 0) return initial;
            const deadline = Date.now() + waitMs;
            let latest = initial;
            while (latest.status === 'pending' && Date.now() < deadline) {
                await sleepMs(Math.min(200, Math.max(20, deadline - Date.now())));
                const checked = await evaluateExisting(reqId);
                if (!checked) break;
                latest = checked;
            }
            return latest;
        };

        if (parsed.data.requestId && mcpSession.idePairRequest?.requestId === parsed.data.requestId) {
            const current = await evaluateExisting(parsed.data.requestId);
            if (current) {
                return waitForResolution(parsed.data.requestId, current);
            }
        }

        const requestedScopes: HostedIdePairScope[] = parsed.data.scopes ?? ['read', 'draft', 'perform'];
        const wantsControl = requestedScopes.includes('control');
        const performerMinutes = wantsControl ? (parsed.data.performerMinutes ?? 15) : undefined;
        const requestId = parsed.data.requestId ?? randomUUID();
        const phrase = generatePairPhrase();
        const pairExpiresAt = now + this.pairTtlMs;

        await mcpStore.updateMcpSession(mcpSessionHash, (current) => {
            if (!current) {
                throw new HostedPairingError('mcp_session_not_found', 'Invalid or expired MCP session.', 404);
            }
            return {
                kind: 'commit',
                session: {
                    ...current,
                    // F-023: Keep unpaired MCP session alive for its own 15-min TTL even if the 5-min pair request expires.
                    unpairedExpiresAt: Math.max(current.unpairedExpiresAt, now + this.unpairedMcpTtlMs),
                    idePairRequest: {
                        requestId,
                        phrase,
                        requestedScopes,
                        ...(performerMinutes !== undefined ? { performerMinutes } : {}),
                        ...(parsed.data.clientLabel ? { clientLabel: parsed.data.clientLabel } : {}),
                        ...(parsed.data.room ? { room: parsed.data.room } : {}),
                        mode: 'mcp',
                        status: 'pending',
                        expiresAt: pairExpiresAt,
                    },
                },
                result: undefined,
            };
        });

        this.emit({ event: 'pair_requested', at: now, requestId });
        const initialPresence = this.readRoomPresence(parsed.data.room, now, null);
        const created: HostedPairRequestResult = {
            requestId,
            phrase,
            scopes: requestedScopes,
            ...(performerMinutes !== undefined ? { performerMinutes } : {}),
            ...(parsed.data.room ? { room: parsed.data.room } : {}),
            expiresAt: pairExpiresAt,
            status: 'pending',
            pollAfterMs: 2500,
            browserConnected: initialPresence.browserConnected,
            lastBrowserSyncAgoMs: initialPresence.lastBrowserSyncAgoMs,
        };
        return waitForResolution(requestId, created);
    }

    /** F-017 & Phase 5: IDE-initiated pairing request over HTTP/stdio (`POST /pair/request`). */
    async createHttpPairRequest(raw: unknown, context?: HostedCallContext): Promise<HostedPairRequestResult> {
        const now = this.now();
        await this.enforceRateLimit('pair_start', context, now);
        const mcpStore = this.ensureMcpStore();

        const parsed = idePairRequestInputSchema.safeParse(raw ?? {});
        if (!parsed.success) {
            throw new HostedPairingError(
                'invalid_input',
                'IDE pairing requests accept scopes (read, draft, perform, optional opt-in control), performerMinutes (5-60), clientLabel, room, and requestId.',
                400,
            );
        }
        const requestedScopes: HostedIdePairScope[] = parsed.data.scopes ?? ['read', 'draft', 'perform'];
        const wantsControl = requestedScopes.includes('control');
        const performerMinutes = wantsControl ? (parsed.data.performerMinutes ?? 15) : undefined;
        const requestId = parsed.data.requestId ?? randomUUID();
        const phrase = generatePairPhrase();
        const claimToken = randomBytes(32).toString('base64url');
        const claimHash = hashSecret(claimToken);
        const pairExpiresAt = now + this.pairTtlMs;

        const record: StoredHostedMcpSession = {
            schemaVersion: 1,
            version: 1,
            mcpSessionHash: claimHash,
            createdAt: now,
            unpairedExpiresAt: now + this.unpairedMcpTtlMs,
            sentDrafts: {},
            idePairRequest: {
                requestId,
                phrase,
                requestedScopes,
                ...(performerMinutes !== undefined ? { performerMinutes } : {}),
                ...(parsed.data.clientLabel ? { clientLabel: parsed.data.clientLabel } : {}),
                ...(parsed.data.room ? { room: parsed.data.room } : {}),
                mode: 'http',
                status: 'pending',
                expiresAt: pairExpiresAt,
            },
        };
        await mcpStore.createMcpSession(record, {
            now,
            browserLeaseMs: this.browserLeaseMs,
            maxActiveMcpSessions: this.maxActiveMcpSessions,
        });

        this.emit({ event: 'pair_requested', at: now, requestId });
        const httpPresence = this.readRoomPresence(parsed.data.room, now, null);
        return {
            requestId,
            phrase,
            scopes: requestedScopes,
            ...(performerMinutes !== undefined ? { performerMinutes } : {}),
            ...(parsed.data.room ? { room: parsed.data.room } : {}),
            expiresAt: pairExpiresAt,
            status: 'pending',
            pollAfterMs: 2500,
            browserConnected: httpPresence.browserConnected,
            lastBrowserSyncAgoMs: httpPresence.lastBrowserSyncAgoMs,
            claimToken,
        };
    }

    /** F-017 & F-022: HTTP/stdio client polls/claims an approved IDE pairing request using its in-memory claimToken (supports waitMs <= 25000). */
    async claimHttpPairRequest(
        requestId: string,
        claimToken: unknown,
        context?: HostedCallContext,
        options?: { waitMs?: number },
    ): Promise<HostedPairRequestClaimResult> {
        const now = this.now();
        await this.enforceRateLimit('pair_redeem', context, now);
        const validReqId = parseInput(hostedRequestIdSchema, requestId);
        const parsedClaim = hostedBearerSchema.safeParse(claimToken);
        if (!parsedClaim.success) {
            throw unauthorizedError();
        }
        const mcpStore = this.ensureMcpStore();
        const claimHash = hashSecret(parsedClaim.data);
        const waitMs = Math.min(25_000, Math.max(0, Math.trunc(options?.waitMs ?? 0)));
        const deadline = Date.now() + waitMs;

        while (true) {
            const currentNow = this.now();
            const record = await mcpStore.getMcpSession(claimHash);
            if (!record || !record.idePairRequest || record.idePairRequest.requestId !== validReqId || record.idePairRequest.mode !== 'http') {
                throw unauthorizedError();
            }
            const reqExpiresAt = record.idePairRequest.expiresAt ?? record.unpairedExpiresAt;
            if (record.idePairRequest.status === 'denied') {
                await mcpStore.deleteMcpSession(claimHash);
                return { requestId: validReqId, phrase: record.idePairRequest.phrase, status: 'denied' };
            }
            if (record.idePairRequest.status === 'expired' || (record.idePairRequest.status === 'pending' && reqExpiresAt <= currentNow)) {
                return { requestId: validReqId, phrase: record.idePairRequest.phrase, status: 'expired', expiresAt: reqExpiresAt };
            }
            if (record.idePairRequest.status === 'pending' || !record.pairingSessionId) {
                if (Date.now() < deadline) {
                    await sleepMs(Math.min(200, Math.max(20, deadline - Date.now())));
                    continue;
                }
                return {
                    requestId: validReqId,
                    phrase: record.idePairRequest.phrase,
                    status: 'pending',
                    pollAfterMs: 2500,
                    expiresAt: reqExpiresAt,
                };
            }
            if (record.idePairRequest.claimed) {
                throw unauthorizedError();
            }

            const token = randomBytes(32).toString('base64url');
            const claimOutcome = await this.store.updateSession<
                { ok: true; sessionId: string; scopes: HostedPairingScope[]; expiresAt: number; controlExpiresAt?: number } | { ok: false }
            >(record.pairingSessionId, (session) => {
                const tNow = this.now();
                if (!session || isHostedSessionExpired(session, tNow, this.browserLeaseMs) || !verifyHexDigest(session.mcpSessionHash, claimHash)) {
                    return { kind: 'noop', result: { ok: false } };
                }
                const nextSession: StoredHostedSession = {
                    ...session,
                    pairCodeHash: undefined,
                    clientTokenHash: hashSecret(token),
                    mcpSessionHash: undefined,
                };
                return {
                    kind: 'commit',
                    session: nextSession,
                    result: {
                        ok: true,
                        sessionId: session.sessionId,
                        scopes: effectiveSessionScopes(session, tNow),
                        expiresAt: session.expiresAt,
                        ...(hasActiveControl(session, tNow) && session.controlExpiresAt ? { controlExpiresAt: session.controlExpiresAt } : {}),
                    },
                };
            });

            await mcpStore.deleteMcpSession(claimHash);
            if (!claimOutcome.ok) {
                throw unauthorizedError();
            }

            return {
                requestId: validReqId,
                phrase: record.idePairRequest.phrase,
                status: 'approved',
                sessionId: claimOutcome.sessionId,
                token,
                scopes: claimOutcome.scopes,
                expiresAt: claimOutcome.expiresAt,
                ...(claimOutcome.controlExpiresAt !== undefined ? { controlExpiresAt: claimOutcome.controlExpiresAt } : {}),
            };
        }
    }

    /** F-017 & F-024: Owner browser polls pending unexpired IDE-initiated pairing requests (no secrets exposed). */
    async listPendingPairRequests(
        ownerOrigin: string,
        context?: HostedCallContext,
        options?: { room?: string },
    ): Promise<{ requests: HostedPendingPairRequestView[] }> {
        const now = this.now();
        await this.enforceRateLimit('owner_sync', context, now);
        if (!ownerOrigin || ownerOrigin.length > 256) {
            throw invalidOriginError();
        }
        let requestedRoom: string | undefined;
        if (options?.room !== undefined) {
            const parsedRoom = hostedRequestIdSchema.safeParse(options.room);
            if (!parsedRoom.success) {
                throw new HostedPairingError('invalid_input', 'Room ID must match ^[A-Za-z0-9_-]{1,80}$.', 400);
            }
            requestedRoom = parsedRoom.data;
        }
        this.recordRoomPresence(requestedRoom, now);
        if (!this.store.listPendingMcpPairRequests) {
            return { requests: [] };
        }
        const entries = await this.store.listPendingMcpPairRequests(now);
        const requests: HostedPendingPairRequestView[] = entries
            .filter((e) => {
                const req = e.idePairRequest;
                const exp = req?.expiresAt ?? e.unpairedExpiresAt;
                if (!req || req.status !== 'pending' || exp <= now) return false;
                if (req.room && req.room !== requestedRoom) return false;
                return true;
            })
            .map((e) => {
                const req = e.idePairRequest!;
                return {
                    requestId: req.requestId,
                    phrase: req.phrase,
                    scopes: [...req.requestedScopes],
                    ...(req.clientLabel ? { clientLabel: req.clientLabel } : {}),
                    ...(req.room ? { room: req.room } : {}),
                    ...(req.performerMinutes !== undefined ? { performerMinutes: req.performerMinutes } : {}),
                    ...(req.requestedScopes.includes('control') ? { requestedControl: true } : {}),
                    expiresAt: req.expiresAt ?? e.unpairedExpiresAt,
                };
            });
        return { requests };
    }

    /** F-017 & Phase 5: Owner browser approves (with opt-in Performer mode control) or denies an IDE pairing request. */
    async decidePairRequest(
        requestId: string,
        ownerOrigin: string,
        raw: unknown,
        context?: HostedCallContext,
    ): Promise<HostedPairRequestDecideResult> {
        const now = this.now();
        await this.enforceRateLimit('pair_redeem', context, now);
        if (!ownerOrigin || ownerOrigin.length > 256) {
            throw invalidOriginError();
        }
        const validReqId = parseInput(hostedRequestIdSchema, requestId);
        const input = parseInput(idePairDecideSchema, raw);
        const mcpStore = this.ensureMcpStore();
        if (!this.store.findMcpSessionByPairRequestId || !this.store.commitPluginPairing) {
            throw new HostedPairingError('storage_unavailable', 'IDE pairing approval storage is unavailable.', 503);
        }

        if (input.decision === 'deny') {
            const target = await this.store.findMcpSessionByPairRequestId(validReqId);
            if (!target || !target.idePairRequest) {
                throw new HostedPairingError('request_not_found', 'There is no pending IDE pairing request with that ID.', 404);
            }
            await mcpStore.updateMcpSession(target.mcpSessionHash, (current) => {
                if (!current?.idePairRequest || current.idePairRequest.requestId !== validReqId) {
                    return { kind: 'noop', result: undefined };
                }
                return {
                    kind: 'commit',
                    session: {
                        ...current,
                        idePairRequest: { ...current.idePairRequest, status: 'denied' },
                    },
                    result: undefined,
                };
            });
            this.emit({ event: 'pair_request_decided', at: now, requestId: validReqId, accepted: false });
            return { requestId: validReqId, decision: 'deny' };
        }

        for (let attempt = 0; attempt < 8; attempt += 1) {
            const mcp = await this.store.findMcpSessionByPairRequestId(validReqId);
            const currentNow = this.now();
            const pairExp = mcp?.idePairRequest?.expiresAt ?? mcp?.unpairedExpiresAt ?? 0;
            if (!mcp?.idePairRequest || mcp.idePairRequest.status !== 'pending' || pairExp <= currentNow) {
                throw new HostedPairingError('request_not_found', 'This IDE pairing request expired or was already handled.', 404);
            }
            const browser = await this.store.getSession(input.sessionId);
            if (!browser || !verifySecretHash(browser.ownerTokenHash, input.ownerToken) || isHostedSessionExpired(browser, currentNow, this.browserLeaseMs)) {
                throw unauthorizedError();
            }
            if (browser.ownerOrigin !== ownerOrigin) {
                throw invalidOriginError();
            }
            if (mcp.pairingSessionId) {
                throw new HostedPairingError('already_paired', 'This pairing request is already connected.', 409);
            }

            // Phase 5: Performer mode (`control`) is strictly opt-in via explicit musician toggle (`grantControl: true`).
            let nextScopes: HostedPairingScope[];
            let controlExpiresAt: number | undefined;
            if (input.grantControl === true) {
                const minutes = Math.min(60, Math.max(5, Math.trunc(input.performerMinutes ?? mcp.idePairRequest.performerMinutes ?? 15)));
                const set = new Set<HostedPairingScope>(browser.scopes);
                set.add('read');
                set.add('draft');
                set.add('perform');
                set.add('control');
                nextScopes = Array.from(set);
                controlExpiresAt = currentNow + minutes * 60_000;
            } else {
                // Without explicit opt-in Performer mode, never grant `control`.
                if (browser.scopes.includes('control')) {
                    throw new HostedPairingError('invalid_scope', 'Approve Performer mode explicitly to grant the control scope.', 403);
                }
                nextScopes = browser.scopes.filter((s) => s !== 'control');
                controlExpiresAt = undefined;
            }

            const nextBrowser: StoredHostedSession = {
                ...browser,
                scopes: nextScopes,
                ...(controlExpiresAt !== undefined ? { controlExpiresAt } : { controlExpiresAt: undefined }),
                ...(mcp.idePairRequest.clientLabel ? { clientLabel: mcp.idePairRequest.clientLabel } : {}),
                pairCodeHash: undefined,
                mcpSessionHash: mcp.mcpSessionHash,
                clientTokenHash: hashSecret(randomBytes(32).toString('base64url')),
            };
            const nextMcp: StoredHostedMcpSession = {
                ...mcp,
                pairingSessionId: browser.sessionId,
                idePairRequest: { ...mcp.idePairRequest, status: 'approved' },
            };
            const deadline = Math.min(pairExp, browser.expiresAt, browser.lastBrowserSyncAt + this.browserLeaseMs);
            if (await this.store.commitPluginPairing(nextBrowser, nextMcp, () => deadline - this.now())) {
                this.emit({ event: 'pair_request_decided', at: currentNow, sessionId: browser.sessionId, projectId: browser.projectId, requestId: validReqId, accepted: true });
                this.emit({ event: 'mcp_session_paired', at: currentNow, sessionId: browser.sessionId, projectId: browser.projectId });
                return {
                    requestId: validReqId,
                    decision: 'approve',
                    sessionId: browser.sessionId,
                    scopes: [...nextScopes],
                    expiresAt: browser.expiresAt,
                    controlExpiresAt: controlExpiresAt ?? null,
                };
            }
        }
        throw new HostedPairingError('pairing_busy', 'The studio connection changed. Retry this approval.', 409);
    }
}
