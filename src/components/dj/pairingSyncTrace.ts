/**
 * Pairing sync trace (DJ4.30).
 *
 * The decisions behind the Studio pairing panel's sync loop, kept pure so they can be
 * tested without a browser: how the queue of command-status updates is settled from the
 * server's per-item results, and who is in control of the mix right now.
 *
 * The panel owns the network loop and the DOM. This file touches neither.
 */

import type { CommandUpdateItemResult, ControllerOwnershipView } from '@/lib/dj/dj4Contracts';
import type { HostedCommandUpdate } from '@/lib/studio/hostedLanes';

export type ControllerOwnershipState = ControllerOwnershipView['state'];

const UPDATE_STATUSES = ['applied', 'completed', 'cancelled', 'expired'] as const;
const OWNERSHIP_STATES: readonly ControllerOwnershipState[] = ['ai_active', 'disconnected_holding', 'musician_override', 'idle'];

/** Same id rule the panel already applies to the requests it accepts. */
const requestIdPattern = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_REJECTED_ROWS = 6;

/**
 * A refusal the server will repeat for the same request. 429 and 5xx are not in this set:
 * those clear on their own, so the queue must be kept for them.
 */
const DETERMINISTIC_REFUSAL_STATUSES: readonly number[] = [400, 409, 413, 422];
export { DETERMINISTIC_REFUSAL_STATUSES };

/** The same batch refused this many syncs in a row is dropped, well inside the 30 s lease. */
export const MAX_REFUSED_SYNCS = 3;

/** Wire strings reach the DOM, so they are bounded before anything renders them. */
function boundedText(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    return text ? text.slice(0, max) : undefined;
}

/** Reads the per-item results of a sync reply. Anything malformed is left out. */
export function readCommandUpdateResults(value: unknown): CommandUpdateItemResult[] {
    if (!Array.isArray(value)) return [];
    const results: CommandUpdateItemResult[] = [];
    for (const raw of value) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        if (typeof item.requestId !== 'string' || !requestIdPattern.test(item.requestId) || typeof item.accepted !== 'boolean') continue;
        const status = UPDATE_STATUSES.find((candidate) => candidate === item.status);
        const errorCode = boundedText(item.errorCode, 40);
        const reason = boundedText(item.reason, 160);
        results.push({
            requestId: item.requestId,
            accepted: item.accepted,
            ...(status ? { status } : {}),
            ...(errorCode ? { errorCode } : {}),
            ...(reason ? { reason } : {}),
        });
    }
    return results;
}

/** `controllerState` of a sync reply, or null when the server sent nothing usable. */
export function readControllerState(value: unknown): ControllerOwnershipState | null {
    return OWNERSHIP_STATES.find((state) => state === value) ?? null;
}

export interface RejectedCommandUpdate {
    requestId: string;
    errorCode?: string;
    reason?: string;
    atMs: number;
}

export interface CommandUpdateSettlement {
    /** The queue with every settled update removed, in its original order. */
    queue: HostedCommandUpdate[];
    /** Refused updates, in the order the server ruled on them. */
    rejected: RejectedCommandUpdate[];
}

/**
 * Settles a batch after a sync the server accepted.
 *
 * Everything that was sent leaves the queue, accepted or refused: the reply consumed the batch,
 * and sending a refused update again would only be refused again. That is what keeps one bad
 * update from sitting at index 0 and holding back every update behind it. Items pushed while the
 * request was in flight stay. An unsent item that happens to share a request id with a settled
 * one stays too: it is a later fact about that command, not a copy of the one just ruled on.
 */
export function settleCommandUpdates(
    queue: readonly HostedCommandUpdate[],
    sent: readonly HostedCommandUpdate[],
    results: readonly CommandUpdateItemResult[],
    atMs = 0,
): CommandUpdateSettlement {
    const sentItems = new Set<HostedCommandUpdate>(sent);
    const sentIds = new Set(sent.map((item) => item.requestId));
    const rejected: RejectedCommandUpdate[] = [];
    for (const result of results) {
        if (result.accepted || !sentIds.has(result.requestId)) continue;
        rejected.push({
            requestId: result.requestId,
            ...(result.errorCode ? { errorCode: result.errorCode } : {}),
            ...(result.reason ? { reason: result.reason } : {}),
            atMs,
        });
    }
    return { queue: queue.filter((item) => !sentItems.has(item)), rejected };
}

/** A locally dropped batch: the server refused the whole sync, so it never ruled per item. */
export function refusedCommandUpdates(sent: readonly HostedCommandUpdate[], httpStatus: number, atMs: number): RejectedCommandUpdate[] {
    return sent.map((item) => ({
        requestId: item.requestId,
        errorCode: 'sync_refused',
        reason: `The Studio pairing service refused this update ${MAX_REFUSED_SYNCS} times (HTTP ${httpStatus}).`,
        atMs,
    }));
}

/**
 * Counts one refused sync. Only a refusal the server will repeat counts, and only while the head
 * of the batch is the same update. `drop` is true on the refusal that exhausts the bound.
 */
export function countRefusedSync(
    previous: { head: HostedCommandUpdate | null; count: number },
    sent: readonly HostedCommandUpdate[],
    httpStatus: number | null,
): { head: HostedCommandUpdate | null; count: number; drop: boolean } {
    const head = sent[0] ?? null;
    if (!head || httpStatus === null || !DETERMINISTIC_REFUSAL_STATUSES.includes(httpStatus)) return { head: null, count: 0, drop: false };
    const count = previous.head === head ? previous.count + 1 : 1;
    if (count < MAX_REFUSED_SYNCS) return { head, count, drop: false };
    return { head: null, count: 0, drop: true };
}

/** Counts one refused sync for the reviewed ack, identified by requestId string instead of a
 * HostedCommandUpdate. Same bounded-count semantics as countRefusedSync.
 */
export function countReviewedRefusals(
    previous: { head: string | null; count: number },
    requestId: string | null,
    httpStatus: number | null,
): { head: string | null; count: number; drop: boolean } {
    if (!requestId || httpStatus === null || !DETERMINISTIC_REFUSAL_STATUSES.includes(httpStatus)) return { head: null, count: 0, drop: false };
    const count = previous.head === requestId ? previous.count + 1 : 1;
    if (count < MAX_REFUSED_SYNCS) return { head: requestId, count, drop: false };
    return { head: null, count: 0, drop: true };
}

export interface PairingSyncTrace {
    /** When this session first paired with an IDE. */
    pairedAtMs: number | null;
    /** When the sync last came back after a drop. */
    reconnectedAtMs: number | null;
    /** A session that was paired has no working sync right now. */
    linkDown: boolean;
    /** `controllerState` from the latest sync reply. */
    serverState: ControllerOwnershipState | null;
    /** The musician stopped the AI in this tab. It stays until control is granted again or the session ends. */
    musicianOverride: boolean;
    /** Newest first. */
    rejected: RejectedCommandUpdate[];
}

export function emptyPairingSyncTrace(): PairingSyncTrace {
    return { pairedAtMs: null, reconnectedAtMs: null, linkDown: false, serverState: null, musicianOverride: false, rejected: [] };
}

/** The timestamps the panel hands to the common timeline. Null means it has not happened. */
export interface PairingTimelineMarks {
    pairedAtMs: number | null;
    reconnectedAtMs: number | null;
}

function sameTrace(a: PairingSyncTrace, b: PairingSyncTrace): boolean {
    return a === b || (a.pairedAtMs === b.pairedAtMs && a.reconnectedAtMs === b.reconnectedAtMs && a.linkDown === b.linkDown
        && a.serverState === b.serverState && a.musicianOverride === b.musicianOverride && a.rejected === b.rejected);
}

/** A sync the server answered. Unchanged on an ordinary poll, so the panel does not redraw. */
export function traceSyncSucceeded(
    trace: PairingSyncTrace,
    reply: { paired: boolean; controllerState: ControllerOwnershipState | null },
    atMs: number,
): PairingSyncTrace {
    const pairedAtMs = reply.paired && trace.pairedAtMs === null ? atMs : trace.pairedAtMs;
    const reconnectedAtMs = reply.paired && trace.linkDown ? atMs : trace.reconnectedAtMs;
    const linkDown = pairedAtMs !== null && !reply.paired;
    const next = { ...trace, pairedAtMs, reconnectedAtMs, linkDown, serverState: reply.controllerState };
    return sameTrace(next, trace) ? trace : next;
}

/** A sync that did not answer. It only counts as a drop once there was a pairing to lose. */
export function traceSyncFailed(trace: PairingSyncTrace): PairingSyncTrace {
    if (trace.linkDown || trace.pairedAtMs === null) return trace;
    return { ...trace, linkDown: true };
}

export function traceRejectedCommandUpdates(trace: PairingSyncTrace, rejected: readonly RejectedCommandUpdate[]): PairingSyncTrace {
    if (rejected.length === 0) return trace;
    return { ...trace, rejected: [...rejected, ...trace.rejected].slice(0, MAX_REJECTED_ROWS) };
}

/** The musician approved an IDE, so this session is paired from now on. */
export function tracePaired(trace: PairingSyncTrace, atMs: number): PairingSyncTrace {
    return trace.pairedAtMs === null ? { ...trace, pairedAtMs: atMs } : trace;
}

/** Control was granted, which ends any manual override. */
export function traceControlGranted(trace: PairingSyncTrace, atMs: number): PairingSyncTrace {
    const paired = tracePaired(trace, atMs);
    return trace.musicianOverride ? { ...paired, musicianOverride: false } : paired;
}

export function traceMusicianOverride(trace: PairingSyncTrace, stopped: boolean): PairingSyncTrace {
    return trace.musicianOverride === stopped ? trace : { ...trace, musicianOverride: stopped };
}

export interface ControllerOwnershipInputs {
    trace: PairingSyncTrace;
    /** The control scope is granted and has not run out. */
    controlActive: boolean;
    clientLabel?: string;
    expiresAt: number | null;
    controlExpiresAt: number | null;
}

/**
 * Who is in control. What this tab knows first wins: the musician's own Stop AI, then a sync
 * that is down. Otherwise the server's state, with one lean: while control is still granted
 * here the AI reads as in control. Saying "no AI" while it can still act is the costlier mistake.
 */
export function deriveControllerOwnership(input: ControllerOwnershipInputs): ControllerOwnershipView {
    const { trace } = input;
    let state: ControllerOwnershipState;
    if (trace.musicianOverride) state = 'musician_override';
    else if (trace.linkDown) state = 'disconnected_holding';
    else if (trace.serverState === 'ai_active' || input.controlActive) state = 'ai_active';
    else state = trace.serverState ?? 'idle';
    const clientLabel = boundedText(input.clientLabel, 60);
    return {
        state,
        ...(clientLabel ? { clientLabel } : {}),
        ...(input.expiresAt !== null ? { expiresAt: input.expiresAt } : {}),
        controlExpiresAt: input.controlExpiresAt,
    };
}

/** The one line the musician reads under the pairing summary. */
export function controllerOwnershipLabel(view: Pick<ControllerOwnershipView, 'state' | 'clientLabel'>): string {
    switch (view.state) {
        case 'ai_active': return `AI in control · ${view.clientLabel ?? 'Paired IDE'}`;
        case 'disconnected_holding': return 'Disconnected — last mix holding';
        case 'musician_override': return 'Musician manual override';
        default: return 'No AI in control';
    }
}

/** One row of the rejected-updates list. */
export function rejectedUpdateRow(rejected: Pick<RejectedCommandUpdate, 'requestId' | 'errorCode' | 'reason'>): string {
    const code = rejected.errorCode ?? 'invalid_ack';
    const reason = rejected.reason ?? 'The Studio pairing service refused this update.';
    return `Command update ${rejected.requestId} rejected (${code}): ${reason}`;
}
