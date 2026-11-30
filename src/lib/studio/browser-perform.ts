export type BrowserPerformAction = 'start' | 'stop';
type RelayRejection = 'user_action_required' | 'late';

export type BrowserPerformAck = Readonly<
    { requestId: string; status: 'scheduled' }
    | { requestId: string; status: 'rejected'; reason: RelayRejection }
>;

export type BrowserPerformActivity = { requestId: string; action: BrowserPerformAction } & (
    { status: 'executed' }
    | { status: 'rejected'; reason: RelayRejection | 'unconfirmed' | 'disconnected' | 'execution_failed' }
);

type SyncAttempt = Readonly<{ commandAck?: BrowserPerformAck }>;
type Delivery = { requestId: string; action: BrowserPerformAction; expiresAt: number; ack: BrowserPerformAck };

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

function readDelivery(value: unknown) {
    const delivery = asRecord(value);
    const command = asRecord(delivery?.command);
    const requestId = delivery?.requestId;
    const ttlMs = delivery?.ttlMs;
    if (typeof requestId !== 'string' || requestId.length < 1 || requestId.length > 80 || /[^A-Za-z0-9_-]/.test(requestId)
        || typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || command?.type !== 'transport'
        || (command.action !== 'start' && command.action !== 'stop')) return;
    return { requestId, ttlMs, action: command.action } as const;
}

export function createBrowserPerformSession({ allowed, isAudioUnlocked, execute, onAction, now = () => performance.now() }: {
    allowed: boolean;
    isAudioUnlocked: () => boolean;
    execute: (action: BrowserPerformAction, expiresAtMonotonic: number) => boolean;
    onAction?: (event: BrowserPerformActivity) => void;
    now?: () => number;
}) {
    let closed = false;
    let wasPaired = false;
    let pending: Delivery | undefined;
    let active: { attempt: SyncAttempt; startedAt: number } | undefined;
    const seen = new Set<string>();

    function unlocked() {
        try { return isAudioUnlocked(); } catch { return false; }
    }

    function reject(delivery: Delivery, reason: Extract<BrowserPerformActivity, { status: 'rejected' }>['reason']) {
        onAction?.({ requestId: delivery.requestId, action: delivery.action, status: 'rejected', reason });
    }

    function clearPending(reason: 'disconnected' | 'unconfirmed') {
        const delivery = pending;
        pending = undefined;
        if (delivery) reject(delivery, delivery.ack.status === 'rejected' ? delivery.ack.reason : reason);
    }

    function close() {
        closed = true;
        active = undefined;
        clearPending('disconnected');
        seen.clear();
    }

    function chooseAck(requestId: string, expiresAt: number, at: number): BrowserPerformAck {
        if (!unlocked()) return Object.freeze({ requestId, status: 'rejected', reason: 'user_action_required' });
        if (expiresAt - at <= BROWSER_PERFORM_ACK_SLACK_MS) return Object.freeze({ requestId, status: 'rejected', reason: 'late' });
        return Object.freeze({ requestId, status: 'scheduled' });
    }

    function beginSync(): SyncAttempt {
        const startedAt = now();
        if (!allowed || closed) return Object.freeze({});
        // There should be one poll at a time. Superseding an in-flight ack cannot allow a later replay.
        if (active) clearPending('unconfirmed');
        if (pending?.ack.status === 'scheduled') pending.ack = chooseAck(pending.requestId, pending.expiresAt, startedAt);
        const attempt = Object.freeze(pending ? { commandAck: pending.ack } : {});
        active = { attempt, startedAt };
        return attempt;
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
        const delivery = pending;
        pending = undefined;
        if (delivery) {
            const result = asRecord(reply.commandAckResult);
            if (result?.requestId !== delivery.requestId || typeof result.accepted !== 'boolean') {
                reject(delivery, delivery.ack.status === 'rejected' ? delivery.ack.reason : 'unconfirmed');
                return;
            }
            if (delivery.ack.status === 'rejected') reject(delivery, delivery.ack.reason);
            else if (!result.accepted) reject(delivery, 'unconfirmed');
            else if (now() >= delivery.expiresAt) reject(delivery, 'late');
            else if (!unlocked()) reject(delivery, 'user_action_required');
            else {
                let executed = false;
                try { executed = execute(delivery.action, delivery.expiresAt); } catch { /* Keep a rejected outcome. */ }
                if (executed) onAction?.({ requestId: delivery.requestId, action: delivery.action, status: 'executed' });
                else reject(delivery, 'execution_failed');
            }
        } else if (reply.commandAckResult != null) {
            // There is no local ack that could authorize the extra field in this response.
            return;
        }

        if (closed || seen.size >= MAX_TRACKED_REQUESTS) return;
        const next = readDelivery(reply.command);
        if (!next || seen.has(next.requestId)) return;
        seen.add(next.requestId);
        // The server measured remaining TTL sometime after this request began. Starting from
        // the request timestamp is conservative even after a stalled response or a suspended tab.
        const expiresAt = startedAt + Math.min(next.ttlMs, MAX_TTL_MS);
        pending = { requestId: next.requestId, action: next.action, expiresAt, ack: chooseAck(next.requestId, expiresAt, now()) };
    }

    function failSync(attempt: SyncAttempt) {
        if (active?.attempt !== attempt) return;
        active = undefined;
        clearPending('unconfirmed');
    }

    return { beginSync, acceptSync, failSync, close, hasPendingAck: () => !closed && Boolean(pending) };
}
