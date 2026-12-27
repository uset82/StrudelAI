import {
    hostedCueCommandSchema,
    hostedPerformCommandSchema,
    hostedRehearseCommandSchema,
    hostedSlotFillCommandSchema,
    hostedTakeControlCommandSchema,
    type HostedCueCommand,
    type HostedPerformCommand,
    type HostedRehearseCommand,
    type HostedSlotFillCommand,
    type HostedTakeControlCommand,
} from './hostedLanes';

export type BrowserPerformAction = 'start' | 'stop';
export type BrowserDjCommand = { type: 'dj'; action: 'play'; deck: 'A' | 'B' } |
    { type: 'dj'; action: 'perform_transition'; planRequestId: string } | { type: 'dj'; action: 'stop' };
export type BrowserCueCommand = HostedCueCommand;
export type BrowserSlotFillCommand = HostedSlotFillCommand;
export type BrowserPerformerCommand = HostedPerformCommand;
export type BrowserTakeControlCommand = HostedTakeControlCommand;
export type BrowserRehearseCommand = HostedRehearseCommand;
type TakeAction = `take_${HostedTakeControlCommand['action']}`;
/** Local-only lifetime check for an asynchronous hardware scheduler. */
export type ApprovedBrowserDjCommand = BrowserDjCommand & { canSchedule?: () => boolean };
export type DjDenial = 'not_shared' | 'user_action_required' | 'plan_not_ready' | 'deck_not_playing';
export type CueDenial = 'setlist_not_approved' | 'draft_not_approved' | 'cue_already_fired' | 'no_active_take' | 'user_action_required' | 'late';
export type SlotFillDenial = 'setlist_not_approved' | 'slot_not_found' | 'slot_deadline_passed' | 'constraint_violation' | 'invalid_draft' | 'no_active_take' | 'user_action_required' | 'late';
export type PerformerDenial = 'control_expired' | 'rate_cap_exceeded' | 'invalid_draft' | 'no_active_take' | 'user_action_required' | 'late';
export type RehearseDenial = 'invalid_draft' | 'late';
type RelayRejection = DjDenial | CueDenial | SlotFillDenial | PerformerDenial | RehearseDenial | 'late';

export type BrowserPerformAck = Readonly<
    { requestId: string; status: 'scheduled' }
    | { requestId: string; status: 'armed'; targetBar: number }
    | { requestId: string; status: 'rejected'; reason: RelayRejection }
>;

export type BrowserPerformActivity = {
    requestId: string;
    action: BrowserPerformAction | 'dj_play' | 'dj_stop' | 'dj_transition' | 'cue_arm' | 'cue_cancel' | 'slot_fill' | 'perform' | 'rehearse' | TakeAction;
} & (
    { status: 'executed' }
    | { status: 'rejected'; reason: RelayRejection | 'unconfirmed' | 'disconnected' | 'execution_failed' }
);

type SyncAttempt = Readonly<{
    commandAck?: BrowserPerformAck;
    commandAcks?: readonly BrowserPerformAck[];
    maxCommands?: number;
}>;
type Parsed = { requestId: string; ttlMs: number } & (
    | { action: BrowserPerformAction; dj?: undefined; cue?: undefined; slotFill?: undefined; performer?: undefined; takeControl?: undefined; rehearse?: undefined }
    | { action: 'dj_play' | 'dj_stop' | 'dj_transition'; dj: BrowserDjCommand; cue?: undefined; slotFill?: undefined; performer?: undefined; takeControl?: undefined; rehearse?: undefined }
    | { action: 'cue_arm' | 'cue_cancel'; cue: BrowserCueCommand; dj?: undefined; slotFill?: undefined; performer?: undefined; takeControl?: undefined; rehearse?: undefined }
    | { action: 'slot_fill'; slotFill: BrowserSlotFillCommand; dj?: undefined; cue?: undefined; performer?: undefined; takeControl?: undefined; rehearse?: undefined }
    | { action: 'perform'; performer: BrowserPerformerCommand; dj?: undefined; cue?: undefined; slotFill?: undefined; takeControl?: undefined; rehearse?: undefined }
    | { action: TakeAction; takeControl: BrowserTakeControlCommand; dj?: undefined; cue?: undefined; slotFill?: undefined; performer?: undefined; rehearse?: undefined }
    | { action: 'rehearse'; rehearse: BrowserRehearseCommand; dj?: undefined; cue?: undefined; slotFill?: undefined; performer?: undefined; takeControl?: undefined }
);
type Delivery = Parsed & { expiresAt: number; ack: BrowserPerformAck };

// Fail closed if the reply is too old or there is not enough time for the ack to travel.
export const BROWSER_PERFORM_ACK_SLACK_MS = 250;
const MAX_TTL_MS = 10_000;
// Bound memory without evicting IDs: an ambiguous ack must never be retried as scheduled.
const MAX_TRACKED_REQUESTS = 2048;

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function readDelivery(value: unknown): Parsed | undefined {
    const delivery = asRecord(value);
    const command = asRecord(delivery?.command);
    const requestId = delivery?.requestId;
    const ttlMs = delivery?.ttlMs;
    if (typeof requestId !== 'string' || requestId.length < 1 || requestId.length > 80 || /[^A-Za-z0-9_-]/.test(requestId)
        || typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || !command) return;
    // A plan, preview, or inline set of FX must never piggyback on a transport command.
    const keys = Object.keys(command).length;
    if (command.type === 'transport' && keys === 2 && (command.action === 'start' || command.action === 'stop')) return { requestId, ttlMs, action: command.action };
    if (command.type === 'cue') {
        const parsedCue = hostedCueCommandSchema.safeParse(command);
        if (!parsedCue.success) return;
        return {
            requestId,
            ttlMs,
            action: parsedCue.data.action === 'arm' ? 'cue_arm' : 'cue_cancel',
            cue: parsedCue.data,
        };
    }
    if (command.type === 'slot_fill') {
        const parsedSlot = hostedSlotFillCommandSchema.safeParse(command);
        if (!parsedSlot.success) return;
        return { requestId, ttlMs, action: 'slot_fill', slotFill: parsedSlot.data };
    }
    if (command.type === 'perform') {
        const parsedPerf = hostedPerformCommandSchema.safeParse(command);
        if (!parsedPerf.success) return;
        return { requestId, ttlMs, action: 'perform', performer: parsedPerf.data };
    }
    if (command.type === 'take_control') {
        const parsedTake = hostedTakeControlCommandSchema.safeParse(command);
        if (!parsedTake.success) return;
        return {
            requestId,
            ttlMs,
            action: `take_${parsedTake.data.action}`,
            takeControl: parsedTake.data,
        };
    }
    if (command.type === 'rehearse') {
        const parsedReh = hostedRehearseCommandSchema.safeParse(command);
        if (!parsedReh.success) return;
        return {
            requestId,
            ttlMs,
            action: 'rehearse',
            rehearse: parsedReh.data,
        };
    }
    if (command.type !== 'dj') return;
    if (keys === 2 && command.action === 'stop') return { requestId, ttlMs, action: 'dj_stop', dj: { type: 'dj', action: 'stop' } };
    if (keys === 3 && command.action === 'play' && (command.deck === 'A' || command.deck === 'B')) return {
        requestId, ttlMs, action: 'dj_play', dj: { type: 'dj', action: 'play', deck: command.deck },
    };
    if (keys === 3 && command.action === 'perform_transition' && typeof command.planRequestId === 'string'
        && /^[A-Za-z0-9_-]{1,80}$/.test(command.planRequestId)) return {
        requestId, ttlMs, action: 'dj_transition', dj: { type: 'dj', action: 'perform_transition', planRequestId: command.planRequestId },
    };
}

export type BrowserCuePort = {
    check(command: BrowserCueCommand): { ok: true; targetBar?: number } | { ok: false; reason: CueDenial };
    execute(command: BrowserCueCommand, requestId: string, expiresAt: number): boolean;
};

export type BrowserSlotFillPort = {
    check(command: BrowserSlotFillCommand): { ok: true; targetBar: number } | { ok: false; reason: SlotFillDenial };
    execute(command: BrowserSlotFillCommand, requestId: string, expiresAt: number): boolean;
};

export type BrowserPerformerPort = {
    check(command: BrowserPerformerCommand): { ok: true; targetBar?: number } | { ok: false; reason: PerformerDenial };
    execute(command: BrowserPerformerCommand, requestId: string, expiresAt: number): boolean | Promise<boolean>;
};

export type BrowserTakeControlPort = {
    /** With a bar, the command takes effect there and reports back. */
    check(command: BrowserTakeControlCommand): { ok: true; targetBar?: number } | { ok: false; reason: PerformerDenial };
    execute(command: BrowserTakeControlCommand, requestId: string, expiresAt: number): boolean | Promise<boolean>;
};

export type BrowserRehearsePort = {
    check(command: BrowserRehearseCommand): { ok: true } | { ok: false; reason: RehearseDenial };
    execute(command: BrowserRehearseCommand, requestId: string, expiresAt: number): boolean | Promise<boolean>;
};

export function createBrowserPerformSession({ allowed, batchLimit = 1, isAudioUnlocked, execute, dj, cue, slotFill, performer, takeControl, rehearse, onAction, now = () => performance.now() }: {
    allowed: boolean;
    batchLimit?: number;
    isAudioUnlocked: () => boolean;
    execute: (action: BrowserPerformAction, expiresAtMonotonic: number) => boolean;
    dj?: { check(command: BrowserDjCommand): DjDenial | undefined; execute(command: ApprovedBrowserDjCommand, requestId: string, expiresAt: number): boolean | Promise<boolean> };
    cue?: BrowserCuePort;
    slotFill?: BrowserSlotFillPort;
    performer?: BrowserPerformerPort;
    takeControl?: BrowserTakeControlPort;
    rehearse?: BrowserRehearsePort;
    onAction?: (event: BrowserPerformActivity) => void;
    now?: () => number;
}) {
    const cap = Math.min(8, Math.max(1, Math.trunc(batchLimit)));
    let closed = false;
    let wasPaired = false;
    let pendingList: Delivery[] = [];
    let active: { attempt: SyncAttempt; startedAt: number } | undefined;
    const seen = new Set<string>();

    function denied(delivery: Parsed): RelayRejection | undefined {
        try {
            if (delivery.dj) return dj ? dj.check(delivery.dj) : 'not_shared';
            if (delivery.cue) {
                if (!cue) return 'setlist_not_approved';
                const checked = cue.check(delivery.cue);
                return checked.ok ? undefined : checked.reason;
            }
            if (delivery.slotFill) {
                if (!slotFill) return 'setlist_not_approved';
                const checked = slotFill.check(delivery.slotFill);
                return checked.ok ? undefined : checked.reason;
            }
            if (delivery.performer) {
                if (!performer) return 'control_expired';
                const checked = performer.check(delivery.performer);
                return checked.ok ? undefined : checked.reason;
            }
            if (delivery.takeControl) {
                if (!takeControl) return 'control_expired';
                const checked = takeControl.check(delivery.takeControl);
                return checked.ok ? undefined : checked.reason;
            }
            if (delivery.rehearse) {
                if (!rehearse) return 'invalid_draft';
                const checked = rehearse.check(delivery.rehearse);
                return checked.ok ? undefined : checked.reason;
            }
            return isAudioUnlocked() ? undefined : 'user_action_required';
        } catch { return 'user_action_required'; }
    }

    function reject(delivery: Delivery, reason: Extract<BrowserPerformActivity, { status: 'rejected' }>['reason']) {
        onAction?.({ requestId: delivery.requestId, action: delivery.action, status: 'rejected', reason });
    }

    function clearPending(reason: 'disconnected' | 'unconfirmed') {
        const current = pendingList;
        pendingList = [];
        for (const delivery of current) {
            reject(delivery, delivery.ack.status === 'rejected' ? delivery.ack.reason : reason);
        }
    }

    function close() {
        closed = true;
        active = undefined;
        clearPending('disconnected');
        seen.clear();
    }

    function chooseAck(delivery: Parsed, expiresAt: number, at: number): BrowserPerformAck {
        const { requestId } = delivery;
        if (delivery.cue) {
            if (!cue) return Object.freeze({ requestId, status: 'rejected', reason: 'setlist_not_approved' });
            const checked = cue.check(delivery.cue);
            if (!checked.ok) return Object.freeze({ requestId, status: 'rejected', reason: checked.reason });
            if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
            if (delivery.cue.action === 'arm' && checked.targetBar !== undefined) {
                return Object.freeze({ requestId, status: 'armed', targetBar: checked.targetBar });
            }
            return Object.freeze({ requestId, status: 'scheduled' });
        }
        if (delivery.slotFill) {
            if (!slotFill) return Object.freeze({ requestId, status: 'rejected', reason: 'setlist_not_approved' });
            const checked = slotFill.check(delivery.slotFill);
            if (!checked.ok) return Object.freeze({ requestId, status: 'rejected', reason: checked.reason });
            if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
            return Object.freeze({ requestId, status: 'armed', targetBar: checked.targetBar });
        }
        if (delivery.performer) {
            if (!performer) return Object.freeze({ requestId, status: 'rejected', reason: 'control_expired' });
            const checked = performer.check(delivery.performer);
            if (!checked.ok) return Object.freeze({ requestId, status: 'rejected', reason: checked.reason });
            if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
            if (checked.targetBar !== undefined) {
                return Object.freeze({ requestId, status: 'armed', targetBar: checked.targetBar });
            }
            return Object.freeze({ requestId, status: 'scheduled' });
        }
        if (delivery.takeControl) {
            if (!takeControl) return Object.freeze({ requestId, status: 'rejected', reason: 'control_expired' });
            const checked = takeControl.check(delivery.takeControl);
            if (!checked.ok) return Object.freeze({ requestId, status: 'rejected', reason: checked.reason });
            if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
            return Object.freeze(checked.targetBar !== undefined ? { requestId, status: 'armed', targetBar: checked.targetBar } : { requestId, status: 'scheduled' });
        }
        if (delivery.rehearse) {
            if (!rehearse) return Object.freeze({ requestId, status: 'rejected', reason: 'invalid_draft' });
            const checked = rehearse.check(delivery.rehearse);
            if (!checked.ok) return Object.freeze({ requestId, status: 'rejected', reason: checked.reason });
            if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
            return Object.freeze({ requestId, status: 'scheduled' });
        }
        const reason = denied(delivery);
        if (reason) return Object.freeze({ requestId, status: 'rejected', reason });
        if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
        return Object.freeze({ requestId, status: 'scheduled' });
    }

    function beginSync(): SyncAttempt {
        const startedAt = now();
        if (!allowed || closed) return Object.freeze({});
        // There should be one poll at a time. Superseding an in-flight ack cannot allow a later replay.
        if (active) clearPending('unconfirmed');
        for (const item of pendingList) {
            if (item.ack.status === 'scheduled' || item.ack.status === 'armed') {
                item.ack = chooseAck(item, item.expiresAt, startedAt);
            }
        }
        const attempt: SyncAttempt = cap > 1
            ? Object.freeze({
                  maxCommands: cap,
                  ...(pendingList.length > 0 ? { commandAcks: Object.freeze(pendingList.map((d) => d.ack)) } : {}),
              })
            : Object.freeze(pendingList[0] ? { commandAck: pendingList[0].ack } : {});
        active = { attempt, startedAt };
        return attempt;
    }

    function executeApprovedDelivery(delivery: Delivery) {
        if (delivery.ack.status === 'rejected') {
            reject(delivery, delivery.ack.reason);
            return;
        }
        if (now() >= delivery.expiresAt) {
            reject(delivery, 'late');
            return;
        }
        const reason = denied(delivery);
        if (reason) {
            reject(delivery, reason);
            return;
        }
        let executed: boolean | Promise<boolean> = false;
        try {
            executed = delivery.dj
                ? dj?.execute({ ...delivery.dj, canSchedule: () => !closed && now() < delivery.expiresAt }, delivery.requestId, delivery.expiresAt) ?? false
                : delivery.cue
                    ? cue?.execute(delivery.cue, delivery.requestId, delivery.expiresAt) ?? false
                    : delivery.slotFill
                        ? slotFill?.execute(delivery.slotFill, delivery.requestId, delivery.expiresAt) ?? false
                        : delivery.performer
                            ? performer?.execute(delivery.performer, delivery.requestId, delivery.expiresAt) ?? false
                            : delivery.takeControl
                                ? takeControl?.execute(delivery.takeControl, delivery.requestId, delivery.expiresAt) ?? false
                                : delivery.rehearse
                                    ? rehearse?.execute(delivery.rehearse, delivery.requestId, delivery.expiresAt) ?? false
                                    : execute(delivery.action, delivery.expiresAt);
        } catch { /* Keep a rejected outcome. */ }
        const report = (scheduled: boolean) => {
            if (closed) return;
            if (scheduled) onAction?.({ requestId: delivery.requestId, action: delivery.action, status: 'executed' });
            else reject(delivery, 'execution_failed');
        };
        if (typeof executed === 'boolean') report(executed);
        else void executed.then(report, () => report(false));
    }

    function acceptSync(attempt: SyncAttempt, payload: unknown) {
        if (closed || active?.attempt !== attempt) return;
        const { startedAt } = active;
        active = undefined;
        const reply = asRecord(payload);
        if (reply?.paired === false && wasPaired) {
            close();
            return;
        }
        if (reply?.paired !== true) {
            clearPending('unconfirmed');
            return;
        }
        wasPaired = true;
        const deliveredBatch = pendingList;
        pendingList = [];
        if (deliveredBatch.length > 0) {
            const rawResults = Array.isArray(reply.commandAckResults)
                ? reply.commandAckResults
                : reply.commandAckResult !== undefined
                    ? [reply.commandAckResult]
                    : [];
            const resultsById = new Map<string, boolean>();
            for (const item of rawResults) {
                const rec = asRecord(item);
                if (typeof rec?.requestId === 'string' && typeof rec.accepted === 'boolean') {
                    resultsById.set(rec.requestId, rec.accepted);
                }
            }
            let anyMissingResult = false;
            for (const delivery of deliveredBatch) {
                const accepted = resultsById.get(delivery.requestId);
                if (typeof accepted !== 'boolean') {
                    reject(delivery, delivery.ack.status === 'rejected' ? delivery.ack.reason : 'unconfirmed');
                    anyMissingResult = true;
                    continue;
                }
                if (delivery.ack.status === 'rejected') reject(delivery, delivery.ack.reason);
                else if (!accepted) reject(delivery, 'unconfirmed');
                else executeApprovedDelivery(delivery);
            }
            if (anyMissingResult) return;
        } else if (reply.commandAckResult != null || reply.commandAckResults != null) {
            // There is no local ack that could authorize the extra field in this response.
            return;
        }

        if (closed || seen.size >= MAX_TRACKED_REQUESTS) return;
        const rawIncoming = cap > 1 && Array.isArray(reply.commands)
            ? reply.commands.slice(0, cap)
            : reply.command !== undefined && reply.command !== null
                ? [reply.command]
                : [];
        const evaluatedAt = now();
        for (const rawCmd of rawIncoming) {
            if (seen.size >= MAX_TRACKED_REQUESTS) break;
            const next = readDelivery(rawCmd);
            if (!next || seen.has(next.requestId)) continue;
            seen.add(next.requestId);
            // The server measured remaining TTL sometime after this request began. Starting from
            // the request timestamp is conservative even after a stalled response or a suspended tab.
            const expiresAt = startedAt + Math.min(next.ttlMs, MAX_TTL_MS);
            pendingList.push({ ...next, expiresAt, ack: chooseAck(next, expiresAt, evaluatedAt) });
        }
    }

    function failSync(attempt: SyncAttempt) {
        if (active?.attempt !== attempt) return;
        active = undefined;
        clearPending('unconfirmed');
    }

    return { beginSync, acceptSync, failSync, close, hasPendingAck: () => !closed && pendingList.length > 0 };
}
