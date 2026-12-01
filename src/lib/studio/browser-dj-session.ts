import { buildStudioDjSetPlan, type StudioDjSetPlan } from './djSetPlan';
import type { ApprovedBrowserDjCommand, BrowserDjCommand, DjDenial } from './browser-perform';
import type { StudioPairingAck } from './browser-pairing-types';
import { djSmartTransitionSchema, type DjSmartTransition } from './djSmartMixPlan';
import type { DjHardwareReply } from './djChat';

type Deck = 'A' | 'B';
export type DjDeckView = { assetId: StudioDjSetPlan['decks']['A'] | null; playing: boolean; bpm: number | null; bpmSource: 'declared' | 'measured' | 'user' | null };
export type DjView = { decks: Record<Deck, DjDeckView>; crossfader: number; automation: 'idle' | 'scheduled' | 'running' };
type End = 'completed' | 'stopped' | 'manual_override' | 'revoked';
export type DjReview = { id: string; plan: StudioDjSetPlan; expiresAt: number; signal: AbortSignal; settle: (loaded: boolean) => void };
export type DjBrowserPort = {
    view(): DjView; isAudioUnlocked(): boolean;
    ready(plan: StudioDjSetPlan): boolean;
    play(deck: Deck, allowUnlock: false): boolean; perform(intent: { version: 1 } & StudioDjSetPlan['transition']): boolean;
    /** Async implementations must recheck canSchedule immediately before touching the live decks. */
    runSmartTransition?(action: DjSmartTransition, canSchedule?: () => boolean): DjHardwareReply | Promise<DjHardwareReply>;
    stop(): void; cancelRemote(): void;
};
type Update = { requestId: string; status: 'completed' } | { requestId: string; status: 'cancelled'; reason: Exclude<End, 'completed'> };
export type PairedDjDraft = { kind: 'dj'; requestId: string; expiresAt: number; plan: StudioDjSetPlan };
export function isPairedDjDraft(value: unknown): value is PairedDjDraft {
    if (!value || typeof value !== 'object') return false;
    const d = value as PairedDjDraft;
    return d.kind === 'dj' && typeof d.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(d.requestId)
        && Number.isFinite(d.expiresAt) && buildStudioDjSetPlan(d.plan).ok;
}

/** Owned by a single pairing effect, never reused after expiry, revoke, or navigation. */
export function createDjBrowserSession(shared: boolean, port: () => DjBrowserPort | null, review: (draft: DjReview) => void, now = Date.now) {
    let closed = false, revision = 0, previous = '';
    let pending: { draft: PairedDjDraft; controller: AbortController } | undefined;
    let approved: PairedDjDraft | undefined, lastAck: StudioPairingAck | undefined, active: string | undefined;
    let approvedStyle: DjSmartTransition | undefined;
    const updates: Update[] = [];
    const reject = (requestId: string, reason: string): StudioPairingAck => ({ requestId, status: 'rejected', reason });
    function end(reason: End) {
        if (!active) return;
        updates.push(reason === 'completed' ? { requestId: active, status: 'completed' } : { requestId: active, status: 'cancelled', reason });
        active = undefined;
    }
    function snapshot() {
        const view = shared && !closed ? port()?.view() : null;
        if (!view) return undefined;
        // Pre-listen buffers, local source names, and object URLs stay on the deck.
        const publicDeck = ({ assetId, playing, bpm, bpmSource }: DjDeckView) => ({ assetId, playing, bpm, bpmSource });
        const data = { decks: { A: publicDeck(view.decks.A), B: publicDeck(view.decks.B) },
            crossfader: view.crossfader, automation: { state: view.automation, requestId: active ?? null } };
        const key = JSON.stringify(data);
        if (previous && key !== previous) revision++;
        previous = key;
        return { djRevision: revision, ...data };
    }
    function tick() {
        if (pending && now() >= pending.draft.expiresAt) {
            const expired = pending;
            pending = undefined;
            lastAck = reject(expired.draft.requestId, 'DJ draft expired before approval.');
            expired.controller.abort();
        }
    }
    function receive(draft: PairedDjDraft, canDraft: boolean) {
        tick();
        if (closed) return;
        if (lastAck?.requestId === draft.requestId) return lastAck;
        if (pending?.draft.requestId === draft.requestId) return;
        if (!shared || !canDraft || !port() || draft.expiresAt <= now() || pending) return reject(draft.requestId, 'DJ draft unavailable or not shared for review.');
        const slot = { draft, controller: new AbortController() };
        pending = slot;
        review({ id: draft.requestId, plan: draft.plan, expiresAt: draft.expiresAt, signal: slot.controller.signal, settle(loaded) {
            if (closed || pending !== slot) return;
            pending = undefined;
            if (loaded && now() < draft.expiresAt) {
                approved = draft;
                approvedStyle = undefined;
                lastAck = { requestId: draft.requestId, status: 'staged' };
            } else lastAck = reject(draft.requestId, 'DJ draft was not approved and loaded in time.');
        } });
    }
    function sameSources(draft: PairedDjDraft, view: DjView) {
        return draft.plan.decks.A === view.decks.A.assetId && draft.plan.decks.B === view.decks.B.assetId;
    }
    function styleReviewId(action: DjSmartTransition) {
        const p = port();
        if (closed || !shared || active || pending || !approved || now() >= approved.expiresAt || !p?.runSmartTransition) return;
        if (!djSmartTransitionSchema.safeParse(action).success || action.from !== approved.plan.transition.from || action.bars !== approved.plan.transition.bars) return;
        const view = p.view();
        if (view.automation === 'idle' && sameSources(approved, view)) return approved.requestId;
    }
    function check(command: BrowserDjCommand): DjDenial | undefined {
        if (closed || !shared) return 'not_shared';
        const p = port();
        if (!p?.isAudioUnlocked()) return 'user_action_required';
        if (command.action === 'stop') return;
        const v = p.view();
        if (command.action === 'play') return v.decks[command.deck].assetId ? undefined : 'plan_not_ready';
        if (active || v.automation !== 'idle' || !approved || approved.requestId !== command.planRequestId || !sameSources(approved, v)) return 'plan_not_ready';
        if (approvedStyle && (now() >= approved.expiresAt || !p.runSmartTransition)) return 'plan_not_ready';
        if (!v.decks[approved.plan.transition.from].playing) return 'deck_not_playing';
        if (!p.ready(approved.plan)) return 'plan_not_ready';
    }
    return {
        snapshot, receive, check, end, tick, styleReviewId,
        approveStyle(requestId: string, action: DjSmartTransition) {
            if (!requestId || styleReviewId(action) !== requestId) return false;
            approvedStyle = { ...action };
            return true;
        },
        // Both callbacks are invoked by the existing TTL + server-ack handshake.
        execute(command: ApprovedBrowserDjCommand, requestId: string): boolean | Promise<boolean> {
            const p = port();
            if (!p || check(command)) return false;
            if (command.action === 'stop') {
                p.stop();
                // A renderer waiting to schedule may have no hardware transition to cancel yet.
                end('stopped');
                return true;
            }
            if (command.action === 'play') return p.play(command.deck, false);
            if (!approved) return false;
            if (approvedStyle) {
                const draft = approved;
                const style = approvedStyle;
                const stillAuthorized = () => {
                    const current = port();
                    return active === requestId && !closed && approved === draft && approvedStyle === style && now() < draft.expiresAt
                        && (command.canSchedule?.() ?? true) && !!current?.isAudioUnlocked() && sameSources(draft, current.view());
                };
                const canSchedule = () => {
                    const current = port();
                    return stillAuthorized() && !!current?.view().decks[style.from].playing && current.ready(draft.plan);
                };
                const finish = (reply: DjHardwareReply) => {
                    const accepted = reply === true || (typeof reply === 'object' && reply?.ok === true);
                    if (accepted && stillAuthorized()) return true;
                    if (active === requestId) {
                        active = undefined;
                        if (accepted) p.cancelRemote();
                    }
                    return false;
                };
                active = requestId;
                try {
                    if (!canSchedule() || !p.runSmartTransition) return finish(false);
                    const reply = p.runSmartTransition(style, canSchedule);
                    return reply && typeof reply === 'object' && 'then' in reply ? Promise.resolve(reply).then(finish, () => finish(false)) : finish(reply);
                } catch { return finish(false); }
            }
            if (!p.perform({ version: 1, ...approved.plan.transition })) return false;
            active = requestId;
            return true;
        },
        receipt() { tick(); return lastAck; },
        update() { return updates[0]; },
        sent(value: Update) { if (updates[0] === value) updates.shift(); },
        close() {
            closed = true; approved = undefined; approvedStyle = undefined;
            pending?.controller.abort(); pending = undefined;
            if (active) { port()?.cancelRemote(); end('revoked'); }
        },
    };
}
