'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPluginDeckRelay } from '@/lib/studio/plugin/browserDeckRelay';
import type { DeckDelivery } from '@/lib/studio/plugin/deckProtocol';
import { useGardenComparison } from './GardenComparisonContext';
import styles from './code3d/VibeCoderWorkspace.module.css';
import { gardenVariationRequestSchema } from '@/lib/studio/gardenComparison';
import type { StudioPairedGardenVariation } from '@/lib/studio/gardenPaired';
import { STUDIO_TRACKS, type StudioProject } from '@/lib/studio/commands';
import { arrangementPlanSchema, type StudioArrangementSnapshot } from '@/lib/studio/arrangementPlan';
import { ssnnPresetPlanSchema, type StudioSsnnSnapshot } from '@/lib/studio/ssnnPlan';
import { voicePresetPlanSchema, type StudioVoiceSnapshot } from '@/lib/studio/voicePlan';
import { mixerPlanSchema, type StudioMixerSnapshot } from '@/lib/studio/mixerPlan';
import { browserPairingScopes, canStartBrowserPairing, discoverHostedPairing, resolveBrowserPairingRelay, type BrowserPairingRelay } from '@/lib/studio/browser-pairing-relay';
import { createBrowserPerformSession, type BrowserPerformActivity } from '@/lib/studio/browser-perform';
import { createBrowserStudioControl, type BrowserStudioControl, type BrowserControlPort, type ControlReview } from '@/lib/studio/browser-studio-control';
import type { StudioDirectAck } from '@/lib/studio/browser-pairing-types';
import { browserSharedSnapshot, browserWireAck } from '@/lib/studio/browser-shared-lanes';
import { createDjBrowserSession, isPairedDjDraft, type DjBrowserPort, type DjReview } from '@/lib/studio/browser-dj-session';
import { isHostedBrowserRangeDraft } from '@/lib/studio/browser-range-draft';
import type { StudioTransportAction } from '@/lib/studio/browser-transport';
import type { HostedPairingStatus } from '@/lib/studio/discovery';
import { hostedPendingMultiTrackDraftSchema } from '@/lib/studio/hostedLanes';
import { browserEditorCommandSchema, type StudioEditorCommandAck, type StudioPairedArrangementDraft, type StudioPairedMixerEdit, type StudioPairedMultiTrackDraft, type StudioPairedSsnnPreset, type StudioPairedTrackProposal, type StudioPairedVoicePreset, type StudioPairingAck, type StudioPairingDraft } from '@/lib/studio/browser-pairing-types';
import { editorError, type EditorCommand, type EditorCommandResult } from '@/lib/studio/editorBridge';
import type { CodeEditorBridge } from '@/hooks/useCodeEditorBridge';
import type { StudioPanel } from '@/lib/studio/panelIdentity';

const development = process.env.NODE_ENV === 'development';
const qaPairingOrigin = process.env.NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN;
const button = 'rounded border border-white/15 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-300/60 disabled:opacity-40';
type OwnerCredentials = { sessionId: string; code: string; ownerToken: string; expiresAt: number; pairExpiresAt: number };
type OwnerSession = OwnerCredentials & { decks?: ReturnType<typeof createPluginDeckRelay>; relay: BrowserPairingRelay; direct?: BrowserStudioControl; directResults: Map<string, StudioDirectAck>; allowDraft: boolean; allowEdit: boolean; allowPerform: boolean; shareEditor: boolean; shareArrangement: boolean; shareSsnn: boolean; shareVoice: boolean; shareMixer: boolean; dj: ReturnType<typeof createDjBrowserSession>; shareDj: boolean; shareGarden: boolean; sharePanel: boolean };
type SyncReply = { deckCommand?: DeckDelivery; pending: unknown; paired: boolean; direct?: boolean };
type RequestOptions = { token?: string; signal?: AbortSignal; keepalive?: boolean };
type RemoteActivity = BrowserPerformActivity & { at: number };
type EditorActivity = { requestId: string; action: EditorCommand['action']; result: EditorCommandResult; undone?: boolean };

const editorActionLabels = { apply: 'Apply code', run: 'Run mix', stop: 'Stop playback', undo: 'Undo edit' };
const editorStatusLabels = { applied: 'Code applied.', running: 'Editor playback started.', stopped: 'Editor playback stopped.', undone: 'Previous code restored.' };
const editorPermission = 'flex min-h-11 items-center gap-2 text-[var(--g3d-sage)] has-disabled:opacity-55';
const editorCheckbox = 'h-4 w-4 shrink-0 accent-[var(--g3d-brass)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--g3d-brass)]';

const activityReasons: Record<Extract<BrowserPerformActivity, { status: 'rejected' }>['reason'], string> = {
    user_action_required: 'Start audio in Studio first',
    not_shared: 'DJ sharing is off',
    plan_not_ready: 'Approve the plan, load the decks and prepare their grids and cue first',
    deck_not_playing: 'Start the lead deck first',
    late: 'The command expired',
    unconfirmed: 'The server did not confirm the command',
    disconnected: 'The pairing disconnected',
    execution_failed: 'The transport was unavailable',
};

const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);

function readConnectionRequest(value: string) {
    const input = value.trim();
    if (/^[A-Za-z0-9_-]{40,240}$/.test(input)) return { reference: input, expiresAt: null };
    try {
        const url = new URL(input);
        if (url.origin !== window.location.origin) return null;
        const marker = url.searchParams.get('studioRequest') ?? '';
        if (!/^[A-Za-z0-9_-]{40,240}$/.test(marker)) return null;
        const deadline = Number(url.searchParams.get('studioRequestExpiresAt'));
        const expiresAt = Number.isSafeInteger(deadline) && deadline > 0 && Number.isFinite(new Date(deadline).getTime()) ? deadline : null;
        return { reference: marker, expiresAt };
    } catch { return null; }
}

function isGardenRequest(value: unknown): value is StudioPairedGardenVariation {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'garden') return false;
    const pending = value as StudioPairedGardenVariation;
    return Number.isFinite(pending.expiresAt) && gardenVariationRequestSchema.safeParse(pending.request).success
        && pending.request.requestId === pending.requestId;
}

function isDraft(value: unknown): value is StudioPairingDraft {
    if (!value || typeof value !== 'object' || 'kind' in value) return false;
    const candidate = value as StudioPairingDraft;
    return safeId(candidate.requestId) && STUDIO_TRACKS.some((id) => id === candidate.trackId)
        && typeof candidate.source === 'string' && candidate.source.length <= 4096
        && Number.isSafeInteger(candidate.baseRevision) && candidate.baseRevision >= 0
        && Number.isFinite(candidate.expiresAt);
}

function isArrangementDraft(value: unknown): value is StudioPairedArrangementDraft {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as StudioPairedArrangementDraft;
    return candidate.kind === 'arrangement' && safeId(candidate.requestId)
        && Number.isFinite(candidate.expiresAt) && arrangementPlanSchema.safeParse(candidate.plan).success;
}

function isSsnnDraft(value: unknown): value is StudioPairedSsnnPreset {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as StudioPairedSsnnPreset;
    return candidate.kind === 'ssnn' && safeId(candidate.requestId)
        && Number.isFinite(candidate.expiresAt) && ssnnPresetPlanSchema.safeParse(candidate.plan).success;
}

function isVoiceDraft(value: unknown): value is StudioPairedVoicePreset {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as StudioPairedVoicePreset;
    return candidate.kind === 'voice' && safeId(candidate.requestId)
        && Number.isFinite(candidate.expiresAt) && voicePresetPlanSchema.safeParse(candidate.plan).success;
}

function isMixerDraft(value: unknown): value is StudioPairedMixerEdit {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as StudioPairedMixerEdit;
    return candidate.kind === 'mixer' && safeId(candidate.requestId)
        && Number.isFinite(candidate.expiresAt) && mixerPlanSchema.safeParse(candidate.plan).success;
}

function isMultiTrackDraft(value: unknown): value is StudioPairedMultiTrackDraft {
    return hostedPendingMultiTrackDraftSchema.safeParse(value).success;
}

class PairingRefused extends Error {
    constructor(readonly status: number, readonly code?: string) { super('The Studio pairing service refused this request.'); }
}

function publicApprovalMessage(error: unknown) {
    if (error instanceof PairingRefused) {
        switch (error.code) {
            case 'request_unusable': return 'This link expired or was already used. Ask StrudelAI for a fresh pairing link and paste it into this tab. You can keep using your current sign-in.';
            case 'invalid_origin': return 'Open your pairing link on the studio site that issued it and authorize the project there.';
            case 'insufficient_scope': return 'Select the track and mixer permission in this tab and authorize the session again.';
            case 'pairing_busy': return 'The studio was busy connecting. Try authorizing this session again.';
        }
        if (error.status === 429) return 'The studio received too many pairing requests. Wait a moment and try again.';
    }
    return 'Studio pairing is temporarily unavailable. Keep this tab open and try authorizing again.';
}
async function relay<T>(config: BrowserPairingRelay, path: string, body: object, { token, signal, keepalive }: RequestOptions = {}): Promise<T> {
    const response = await fetch(`${config.origin}${config.prefix}${path}`, {
        method: 'POST', mode: config.origin ? 'cors' : 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', signal, keepalive,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const payload = await response.json() as { ok: true; result: T } | { ok: false; error: { message: string } };
    if (!response.ok || !payload.ok) throw new PairingRefused(response.status);
    return payload.result;
}

function ownerPath(session: OwnerSession, operation: 'revoke' | 'sync') {
    return `/v1/owner/${encodeURIComponent(session.sessionId)}/${operation}`;
}

export function StudioPairingPanel({ getPanel, activateCodeAudio, directPort, project, projectName, draftLabel, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, djPort, djEvents, reviewDj, meter, onGardenExchange, editorBridge, onReviewPending }: {
    getPanel: () => StudioPanel;
    activateCodeAudio: () => Promise<boolean>;
    directPort: BrowserControlPort;
    project: StudioProject;
    projectName: string;
    draftLabel: string;
    onGardenExchange: (request: string, reply: string) => void;
    stageDraft: (draft: StudioPairedTrackProposal) => StudioPairingAck;
    arrangement?: StudioArrangementSnapshot;
    stagePairedArrangement: (draft: StudioPairedArrangementDraft) => StudioPairingAck;
    ssnn?: StudioSsnnSnapshot;
    stagePairedSsnn: (draft: StudioPairedSsnnPreset) => StudioPairingAck;
    voice?: StudioVoiceSnapshot;
    stagePairedVoice: (draft: StudioPairedVoicePreset) => StudioPairingAck;
    mixer?: StudioMixerSnapshot;
    meter: () => StudioMixerSnapshot['levels'];
    djPort: React.RefObject<DjBrowserPort | null>;
    djEvents: React.RefObject<ReturnType<typeof createDjBrowserSession> | null>;
    reviewDj: (draft: DjReview) => void;
    stagePairedMixer: (draft: StudioPairedMixerEdit) => StudioPairingAck;
    isTransportAudioUnlocked: () => boolean;
    performPairedTransport: (action: StudioTransportAction, stillAuthorized: () => boolean) => boolean;
    editorBridge: CodeEditorBridge;
    onReviewPending: (pending: boolean) => void;
}) {
    const [hostedPairing, setHostedPairing] = useState<HostedPairingStatus | null>(null);
    const [canControl, setCanControl] = useState(false);
    const [connectionRequest, setConnectionRequest] = useState<string | null>(null);
    const [requestExpiresAt, setRequestExpiresAt] = useState<number | null>(null);
    const [deckGrant, setDeckGrant] = useState<{document: string; request: string} | null>(null);
    const [consentedDocument, setConsentedDocument] = useState<string | null>(null);
    const consentHintId = useId();
    const panelRef = useRef<HTMLDetailsElement>(null);
    const [review, setReview] = useState<(ControlReview & { direct: boolean; expiresAt: number }) | null>(null);
    const [undoControl, setUndoControl] = useState<(() => boolean) | null>(null);
    const reviewedAcks = useRef(new Map<string, StudioDirectAck>());
    const [canDraft, setCanDraft] = useState(false);
    const [canPerform, setCanPerform] = useState(false);
    const [shareEditor, setShareEditor] = useState(false);
    const [canEditEditor, setCanEditEditor] = useState(false);
    const [shareArrangement, setShareArrangement] = useState(false);
    const [shareSsnn, setShareSsnn] = useState(false);
    const [shareVoice, setShareVoice] = useState(false);
    const [shareMixer, setShareMixer] = useState(false);
    const [shareDj, setShareDj] = useState(false);
    const [shareGarden, setShareGarden] = useState(false);
    const garden = useGardenComparison();
    const [session, setSession] = useState<OwnerSession | null>(null);
    const [busy, setBusy] = useState(false);
    const [paired, setPaired] = useState(false);
    const [notice, setNotice] = useState('');
    const [remoteActivity, setRemoteActivity] = useState<RemoteActivity[]>([]);
    const [editorActivity, setEditorActivity] = useState<EditorActivity[]>([]);
    const currentSession = useRef<OwnerSession | null>(null);
    const performSession = useRef<ReturnType<typeof createBrowserPerformSession> | null>(null);
    const startup = useRef<AbortController | null>(null);
    const currentProps = useRef({ getPanel, directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge });
    const relayConfig = session?.relay ?? resolveBrowserPairingRelay(development, qaPairingOrigin, hostedPairing ?? 'disabled');
    const sameOriginHosted = relayConfig.origin === '';
    const publicForm = connectionRequest !== null;
    const request = connectionRequest ? readConnectionRequest(connectionRequest) : null;
    const deckOptIn = Boolean(request && deckGrant?.request === request.reference && deckGrant.document === directPort.read().id);
    const publicConsent = consentedDocument !== null && consentedDocument === directPort.read().id;

    useEffect(() => {
        if (!review) return;
        onReviewPending(true);
        if (panelRef.current) panelRef.current.open = true;
        const timer = window.setTimeout(() => {
            setReview(null);
            setNotice('This edit expired. Ask for a fresh change to review.');
        }, Math.max(0, review.expiresAt - Date.now()));
        return () => {
            window.clearTimeout(timer);
            onReviewPending(false);
        };
    }, [review, onReviewPending]);

    useEffect(() => {
        const url = new URL(window.location.href);
        if (!url.searchParams.has('studioRequest')) return;
        const incoming = readConnectionRequest(url.href);
        url.searchParams.delete('studioRequest');
        url.searchParams.delete('studioRequestExpiresAt');
        window.history.replaceState(window.history.state, '', url);
        const inner = panelRef.current;
        const outer = inner?.parentElement?.closest('details');
        if (inner) inner.open = true;
        if (outer) outer.open = true;
        setConnectionRequest(incoming?.reference ?? '');
        setRequestExpiresAt(incoming?.expiresAt ?? null);
        if (!incoming) setNotice('This connection request is invalid. Ask StrudelAI for a fresh pairing link and paste it here.');
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        void discoverHostedPairing(AbortSignal.any([controller.signal, AbortSignal.timeout(3000)])).then(status => {
            if (!controller.signal.aborted) setHostedPairing(status);
        });
        return () => controller.abort();
    }, []);

    useLayoutEffect(() => { currentProps.current = { getPanel, directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge }; },
        [getPanel, directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge]);

    useEffect(() => {
        const end = () => {
            startup.current?.abort();
            const active = currentSession.current;
            active?.decks?.close();
            active?.direct?.close();
            currentSession.current = null;
            performSession.current?.close();
            if (active) void relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, keepalive: true }).catch(() => {});
        };
        const leaving = () => { end(); setSession(null); setReview(null); setPaired(false); };
        window.addEventListener('pagehide', leaving);
        return () => { window.removeEventListener('pagehide', leaving); end(); };
    }, []);

    useEffect(() => {
        if (!session) return;
        const controller = new AbortController();
        let timer: number | undefined;
        let ack: StudioDirectAck | StudioEditorCommandAck | undefined;
        const directResults = session.directResults;
        let lastAck: StudioPairingAck | undefined;
        const editorAcks = new Map<string, StudioEditorCommandAck>();
        let wasPaired = false;
        let retryDelay = 750;
        let lastSentDjAck: StudioPairingAck | undefined;
        const isCurrent = () => !controller.signal.aborted && currentSession.current === session;
        const perform = createBrowserPerformSession({
            allowed: Boolean(session.relay.prefix) && session.allowPerform,
            dj: { check: session.dj.check, execute: (command, id, deadline) => isCurrent() && navigator.onLine && Date.now() < session.expiresAt
                && performance.now() < deadline && session.dj.execute(command, id) },
            isAudioUnlocked: () => currentProps.current.isTransportAudioUnlocked(),
            execute: (action, expiresAt) => currentProps.current.performPairedTransport(action,
                () => isCurrent() && navigator.onLine && Date.now() < session.expiresAt && performance.now() < expiresAt),
            onAction: (event) => {
                if (!isCurrent()) return;
                const at = Date.now();
                setRemoteActivity(previous => [{ ...event, at }, ...previous].slice(0, 6));
            },
        });
        performSession.current = perform;
        const poll = async () => {
            if (!isCurrent()) return;
            let attempt: ReturnType<typeof perform.beginSync> | undefined;
            try {
                const now = Date.now();
                if (now >= session.expiresAt || (session.direct && !session.direct.isOpen())) {
                    session.decks?.close();
                    session.direct?.close();
                    void relay(session.relay, ownerPath(session, 'revoke'), {}, { token: session.ownerToken, keepalive: true }).catch(() => {});
                    setReview(null);
                    currentSession.current = null;
                    perform.close();
                    setSession(null);
                    setPaired(false);
                    setNotice('The IDE pairing expired. Start a new one to reconnect.');
                    return;
                }
                if (now >= session.pairExpiresAt && !wasPaired) {
                    setNotice('If this code has not been redeemed, disconnect and create a fresh one.');
                }
                const decks = session.decks?.snapshot();
                const deckAck = session.decks?.ack();
                const djSnapshot = session.dj.snapshot();
                const commandUpdate = session.dj.update();
                const djAck = session.dj.receipt();
                for (const [id, prior] of directResults) {
                    if (prior.status !== 'armed' || reviewedAcks.current.has(id)) continue;
                    const final = session.direct?.receipt(id);
                    if (final && final.status !== 'armed') reviewedAcks.current.set(id, final);
                }
                const reviewed = reviewedAcks.current.values().next().value;
                const outgoing = reviewed ?? ack ?? (djAck !== lastSentDjAck ? djAck : undefined);
                const wireAck = outgoing && ('result' in outgoing
                    ? (session.relay.prefix ? undefined : outgoing)
                    : outgoing.status === 'staged' || outgoing.status === 'rejected' ? browserWireAck(outgoing, Boolean(session.relay.prefix)) : outgoing);
                const plant = session.shareGarden ? garden?.inspect() : null;
                const editor = session.shareEditor ? await currentProps.current.editorBridge.snapshot() : undefined;
                if (!isCurrent()) return;
                const directSnapshot = session.direct?.snapshot();
                attempt = perform.beginSync();
                const result = await relay<SyncReply>(session.relay, ownerPath(session, 'sync'), {
                    snapshot: { ...browserSharedSnapshot(directSnapshot?.project ?? currentProps.current.project, session, { ...currentProps.current, editor, mixer: directSnapshot?.mixer ?? currentProps.current.mixer }, directSnapshot ? undefined : currentProps.current.meter), ...(directSnapshot?.performance ? {performance: directSnapshot.performance} : {}), ...(djSnapshot ? { dj: djSnapshot } : {}), ...(plant ? {garden:plant} : {}), ...(decks ? { decks } : {}) },
                    ...(wireAck ? { ack: wireAck } : {}),
                    ...(commandUpdate ? { commandUpdate } : {}),
                    ...(deckAck ? { deckAck } : {}),
                    ...(attempt.commandAck ? { commandAck: attempt.commandAck } : {}),
                }, { token: session.ownerToken, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
                if (!isCurrent()) return;
                if (deckAck) session.decks?.sent(deckAck);
                if (result.paired && result.deckCommand && navigator.onLine && Date.now() < session.expiresAt) {
                    session.decks?.receive(result.deckCommand);
                }
                if (commandUpdate) session.dj.sent(commandUpdate);
                if (djAck && outgoing === djAck) lastSentDjAck = djAck;
                if (wasPaired && !result.paired) {
                    session.decks?.close();
                    session.dj.close();
                    setReview(null);
                }
                if (navigator.onLine) perform.acceptSync(attempt, result);
                else perform.failSync(attempt);
                attempt = undefined;
                retryDelay = perform.hasPendingAck() ? 100 : 750;
                if (reviewed) {
                    reviewedAcks.current.delete(reviewed.requestId);
                    directResults.set(reviewed.requestId, reviewed);
                    if (ack?.requestId === reviewed.requestId) ack = undefined;
                } else ack = undefined;
                setPaired(result.paired === true);
                wasPaired ||= result.paired === true;
                const pendingEditor = !session.relay.prefix && result.pending ? browserEditorCommandSchema.safeParse(result.pending) : null;
                if (result.direct || (session.direct && (isDraft(result.pending) || isMultiTrackDraft(result.pending)
                    || isHostedBrowserRangeDraft(result.pending) || isMixerDraft(result.pending)))) {
                    const cmd = result.pending;
                    if (!isDraft(cmd) && !isMultiTrackDraft(cmd) && !isHostedBrowserRangeDraft(cmd) && !isMixerDraft(cmd)) {
                        throw new Error('Unsupported direct control request.');
                    }
                    const cached = directResults.get(cmd.requestId);
                    if (cached) ack = cached;
                    else {
                        const timed = 'performance' in cmd && Boolean(cmd.performance);
                        const authorized = () => isCurrent() && result.paired && (timed || navigator.onLine) &&
                            Date.now() < (timed ? session.expiresAt : Math.min(session.expiresAt, cmd.expiresAt));
                        const outcome = session.direct && authorized() && (!isMixerDraft(cmd) || session.shareMixer)
                            ? session.direct.receive(cmd, authorized, !result.direct)
                            : { ack: { requestId: cmd.requestId, status: 'rejected' as const, reason: 'Direct control is unavailable.' } };
                        ack = outcome.ack;
                        directResults.set(cmd.requestId, ack);
                        if (outcome.review) setReview({ ...outcome.review, direct: Boolean(result.direct), expiresAt: Math.min(session.expiresAt, cmd.expiresAt) });
                        if (outcome.undo && ack.status === 'applied') setUndoControl(() => outcome.undo!);
                        setNotice(ack.status === 'applied' ? 'Change applied to your Code workspace.' :
                            ack.status === 'armed' ? 'Change armed for bar ' + ack.targetBar + '.' :
                            ack.status === 'staged' ? 'Compare the proposed edit below.' : ack.reason ?? 'The change could not be applied.');
                    }
                    retryDelay = 100;
                } else if (pendingEditor?.success) {
                    const { requestId, command, expiresAt } = pendingEditor.data;
                    ack = editorAcks.get(requestId);
                    if (!ack) {
                        const stillAuthorized = () => isCurrent() && result.paired && navigator.onLine &&
                            Date.now() < Math.min(session.expiresAt, expiresAt);
                        const outcome = stillAuthorized() ? await currentProps.current.editorBridge.execute(command, {
                            sessionId: session.sessionId, shareEditor: session.shareEditor, allowEdit: session.allowEdit,
                            allowPerform: session.allowPerform, stillAuthorized,
                        }) : editorError('browser_timeout', 'The editor command expired before this tab could run it.');
                        if (!isCurrent()) return;
                        ack = { requestId, status: outcome.ok ? 'done' : 'rejected', result: outcome };
                        editorAcks.set(requestId, ack);
                        setNotice(outcome.ok ? editorStatusLabels[outcome.status] : outcome.error.message);
                        setEditorActivity(previous => [{ requestId, action: command.action, result: outcome }, ...previous].slice(0, 6));
                    }
                    retryDelay = 100;
                } else if (isGardenRequest(result.pending)) {
                    const pending = result.pending;
                    if (lastAck?.requestId === pending.requestId) ack = lastAck;
                    else {
                        if (!result.paired || !session.allowDraft || !session.shareGarden || !garden || pending.expiresAt <= Date.now()) {
                            ack = {requestId:pending.requestId, status:'rejected', reason:'Grow request expired or permission is unavailable.'};
                        } else {
                            const receipt = garden.requestVariations(pending.request);
                            const ready = receipt.status === 'ready';
                            const message = ready ? 'Three variations ready. Compare Original, A, B and C in Grow.'
                                : receipt.reason === 'stale' ? 'Track changed. Grow again.' : 'Grow request declined (' + receipt.reason + ').';
                            ack = {requestId:pending.requestId, status:ready ? 'staged' : 'rejected', garden:receipt, ...(ready ? {} : {reason:message})};
                            setNotice(message);
                            onGardenExchange(pending.request.intent, message);
                        }
                        lastAck = ack;
                    }
                    retryDelay = 100;
                } else if (isPairedDjDraft(result.pending)) {
                    ack = session.dj.receive(result.pending, session.allowDraft);
                    setNotice(ack ? (ack.status === 'staged' ? 'DJ plan approved and both recordings loaded.' : 'DJ plan rejected.') : 'Open DJ to review the proposed decks. No audio was started.');
                } else if (isArrangementDraft(result.pending) || isSsnnDraft(result.pending) || isVoiceDraft(result.pending) || isMixerDraft(result.pending) || isMultiTrackDraft(result.pending) || (session.relay.prefix && isHostedBrowserRangeDraft(result.pending)) || isDraft(result.pending)) {
                    const draft = result.pending;
                    const reject = (reason: string): StudioPairingAck => ({ requestId: draft.requestId, status: 'rejected', reason });
                    let location = 'Track drafts';
                    const route = () => {
                        if (!('kind' in draft) || draft.kind === 'multi_track' || draft.kind === 'range') return currentProps.current.stageDraft(draft);
                        if (draft.kind === 'arrangement') {
                            location = 'Arrange → Arrangement drafts';
                            return session.shareArrangement ? currentProps.current.stagePairedArrangement(draft) : reject('This browser did not share the arrangement.');
                        }
                        if (draft.kind === 'voice') {
                            location = 'Voice → Voice effect drafts';
                            return session.shareVoice ? currentProps.current.stagePairedVoice(draft) : reject('This browser did not share voice settings.');
                        }
                        if (draft.kind === 'mixer') {
                            location = 'Code → Mixer drafts';
                            return session.shareMixer ? currentProps.current.stagePairedMixer(draft) : reject('This browser did not share mixer settings.');
                        }
                        location = 'SSNN → SSNN preset drafts';
                        return session.shareSsnn ? currentProps.current.stagePairedSsnn(draft) : reject('This browser did not share its SSNN settings.');
                    };
                    if (lastAck?.requestId === draft.requestId) {
                        ack = lastAck;
                        retryDelay = 100;
                    } else {
                        if (!session.allowDraft) ack = reject('This browser granted read-only access.');
                        else if (draft.expiresAt <= Date.now()) ack = reject('Draft expired before the browser received it.');
                        else ack = route();
                        setNotice(ack.status === 'staged' ? `An IDE draft is ready in ${location}. It has not been applied.` : `IDE draft not staged: ${ack.reason ?? 'The request could not be accepted.'}`);
                    }
                    lastAck = ack;
                    retryDelay = 100;
                }
            } catch (error) {
                if (!isCurrent()) return;
                if (attempt) perform.failSync(attempt);
                if (error instanceof PairingRefused && (error.status === 401 || error.status === 403)) {
                    session.decks?.close(); session.direct?.close(); session.dj.close(); perform.close(); currentSession.current = null; setSession(null); setPaired(false);
                    setReview(null); setNotice('Pairing is no longer authorized. Remote automation was cancelled.'); return;
                }
                setPaired(false);
                const service = session.relay.origin ? 'The local bridge' : 'The Studio pairing service';
                setNotice(error instanceof TypeError ? `${service} is unreachable. Waiting to reconnect.` : `${service} did not accept this session. Disconnect and try again.`);
                retryDelay = Math.min(6000, Math.max(1500, retryDelay * 2));
            }
            if (isCurrent()) timer = window.setTimeout(() => void poll(), retryDelay);
        };
        void poll();
        return () => {
            controller.abort();
            perform.close();
            session.dj.close();
            if (djEvents.current === session.dj) djEvents.current = null;
            if (performSession.current === perform) performSession.current = null;
            window.clearTimeout(timer);
        };
    }, [session, djEvents, garden, onGardenExchange]);

    const start = async (publicRequest?: string) => {
        if (startup.current || currentSession.current || hostedPairing === null) return;
        if (publicRequest && (!publicConsent || !sameOriginHosted || request?.reference !== publicRequest)) return;
        if (!canStartBrowserPairing(window.location, relayConfig)) {
            setNotice(sameOriginHosted ? 'Studio pairing requires HTTPS, or HTTP on this device. Use a snapshot instead.' : 'Live pairing works only with a locally running copy of the Studio. Use a snapshot on this site.');
            return;
        }
        setBusy(true);
        const controller = new AbortController();
        startup.current = controller;
        try {
            const sharingEditor = !relayConfig.prefix && shareEditor;
            const direct = relayConfig.prefix && (publicRequest ? publicConsent : canControl) ? createBrowserStudioControl(() => currentProps.current.directPort) : undefined;
            const directSnapshot = direct?.snapshot();
            const scopes = browserPairingScopes(relayConfig, canDraft, !publicRequest && canPerform && (Boolean(relayConfig.prefix) || sharingEditor), sharingEditor && canEditEditor, Boolean(direct));
            const sharingDj = !publicRequest && Boolean(relayConfig.prefix) && shareDj;
            const sharingGarden = !relayConfig.prefix && shareGarden;
            const plant = sharingGarden ? garden?.inspect() : null;
            const dj = createDjBrowserSession(sharingDj, () => djPort.current, reviewDj);
            const djSnapshot = dj.snapshot();
            const editor = sharingEditor ? await currentProps.current.editorBridge.snapshot() : undefined;
            const shared = {
                sharePanel: Boolean(publicRequest),
                shareArrangement: !publicRequest && shareArrangement, shareSsnn: !publicRequest && shareSsnn,
                shareVoice: !publicRequest && shareVoice, shareMixer: shareMixer || Boolean(direct), shareEditor: sharingEditor,
            };
            const result = await relay<OwnerCredentials>(relayConfig, '/v1/pair/start', {
                scopes,
                snapshot: { ...browserSharedSnapshot(directSnapshot?.project ?? currentProps.current.project, shared, { ...currentProps.current, editor, mixer: directSnapshot?.mixer ?? currentProps.current.mixer }, direct ? undefined : currentProps.current.meter), ...(directSnapshot?.performance ? {performance: directSnapshot.performance} : {}), ...(djSnapshot ? { dj: djSnapshot } : {}), ...(plant ? {garden:plant} : {}) },
            }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
            if (controller.signal.aborted) return;
            if (!safeId(result.sessionId) || !safeId(result.ownerToken) || typeof result.code !== 'string' || result.code.length > 30
                || !Number.isFinite(result.expiresAt) || !Number.isFinite(result.pairExpiresAt)) {
                throw new Error('Invalid Studio pairing response.');
            }
            const active: OwnerSession = {
                ...result, ...shared, relay: relayConfig, direct, allowDraft: scopes.includes('draft'), allowEdit: scopes.includes('edit'), allowPerform: scopes.includes('perform'),
                ...(publicRequest && deckOptIn ? { decks: createPluginDeckRelay() } : {}),
                directResults: new Map(), shareDj: sharingDj, shareGarden:sharingGarden, dj,
            };
            if (publicRequest) {
                try {
                    const res = await fetch('/api/strudel-plugin/approve', {
                        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ connectionRequest: publicRequest, sessionId: active.sessionId, ownerToken: active.ownerToken, ...(active.decks ? { allowDecks: true } : {}) }),
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
                    });
                    const result = await res.json();
                    if (controller.signal.aborted) throw new Error('Connection approval cancelled.');
                    if (!res.ok || result.approved !== true) {
                        if (result.error?.code === 'request_unusable') {
                            setConnectionRequest('');
                            setRequestExpiresAt(null);
                            setConsentedDocument(null);
                        }
                        throw new PairingRefused(res.status, result.error?.code);
                    }
                    active.code = '';
                    setConnectionRequest(null);
                    setRequestExpiresAt(null);
                    setConsentedDocument(null);
                } catch (error) {
                    await relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, signal: AbortSignal.timeout(2000) }).catch(() => {});
                    throw error;
                }
            }
            currentSession.current = active;
            djEvents.current = dj;
            reviewedAcks.current.clear();
            setReview(null);
            setCanControl(false);
            setDeckGrant(null);
            setShareDj(false);
            setCanPerform(false);
            setShareEditor(false);
            setCanEditEditor(false);
            setRemoteActivity([]);
            setSession(active);
            setPaired(Boolean(publicRequest));
            setNotice(publicRequest ? 'ChatGPT is connected to this Code workspace for this session.' : 'Enter the one-time code in your IDE client.');
            if (publicRequest) {
                const tools = panelRef.current?.parentElement?.closest('details');
                if (tools?.open) {
                    const returnFocus = tools.contains(document.activeElement) || document.activeElement === document.body;
                    tools.open = false;
                    if (returnFocus) tools.querySelector<HTMLElement>(':scope > summary')?.focus({ preventScroll: true });
                }
            }
        } catch (error) {
            if (!controller.signal.aborted) setNotice(publicRequest ? publicApprovalMessage(error) : sameOriginHosted
                ? 'Could not start Studio pairing. Check that the server is available, or use a snapshot.'
                : error instanceof TypeError ? 'Start the local Studio bridge and check its configured origin.' : 'Could not start a local pairing.');
        } finally {
            if (startup.current === controller) {
                startup.current = null;
                if (!controller.signal.aborted) setBusy(false);
            }
        }
    };

    const disconnect = async () => {
        const active = currentSession.current;
        if (!active) return;
        active.decks?.close();
        active.direct?.close();
        active.dj.close();
        setReview(null);
        reviewedAcks.current.clear();
        currentSession.current = null;
        performSession.current?.close();
        setSession(null);
        setPaired(false);
        setBusy(true);
        try {
            // Once revoked there can be no authorized sync. Report cancellation first, but
            // never prevent the revoke if the best-effort terminal update fails.
            const terminal = active.dj.update();
            if (terminal) {
                const dj = active.dj.snapshot();
                await relay(active.relay, ownerPath(active, 'sync'), {
                    snapshot: { ...browserSharedSnapshot(currentProps.current.project, active, currentProps.current), ...(dj ? { dj } : {}) },
                    commandUpdate: terminal,
                }, { token: active.ownerToken, signal: AbortSignal.timeout(1500) }).catch(() => {});
            }
            await relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, signal: AbortSignal.timeout(3000) });
            setNotice('The IDE pairing was revoked.');
        } catch {
            setNotice(active.relay.origin ? 'Stopped sending this tab’s state. The bridge expires idle access; stop it to revoke access immediately.' : 'Stopped sending this tab’s state. The server expires idle access.');
        } finally { setBusy(false); }
    };

    const allowedEditorEdits = session?.allowEdit ?? (shareEditor && canEditEditor);
    const panel = getPanel();
    const undoEditorActivity = async (entry: EditorActivity) => {
        if (!entry.result.ok || !('source' in entry.result) || entry.result.status !== 'applied') return;
        const result = await editorBridge.undoFromPanel(entry.result);
        if (result.ok) setEditorActivity(previous => previous.map(item => item.requestId === entry.requestId ? { ...item, undone: true } : item));
        setNotice(result.ok ? 'Previous code restored.' : result.error.message);
    };

    let consentHint = '';
    if (busy) consentHint = 'Authorizing this studio session…';
    else if (hostedPairing === null) consentHint = 'Checking hosted pairing for this tab…';
    else if (!sameOriginHosted) consentHint = 'Hosted pairing is unavailable in this tab. Copy any unsaved draft before opening a fresh studio link.';
    else if (!request) consentHint = 'Paste a valid pairing link or request from your StrudelAI chat.';
    else if (!publicConsent) consentHint = 'Select the permission above to authorize this tab.';

    return (
        <details ref={panelRef} data-studio-pairing-panel className="shrink-0 border-b border-white/10 px-3 py-2 text-xs text-slate-300">
            <summary className={styles.pairingDisclosure}>{publicForm ? 'Connect ChatGPT to this Code tab' : sameOriginHosted ? 'Connect an IDE to Studio' : 'Connect an IDE locally'}</summary>
            {(sameOriginHosted || publicForm) && <section aria-label="Panel connection" className="my-2 grid gap-1">
                <p>Panel <strong data-studio-panel-id>{panel.id}</strong> · {panel.room} / {panel.draft} · {panel.view.toUpperCase()}</p>
                <dl>
                    <div className="flex gap-2"><dt>Plugin account</dt><dd>{session?.sharePanel ? 'Confirmed at approval' : request ? 'Awaiting confirmation in this tab' : 'Sign in through the plugin'}</dd></div>
                    <div className="flex gap-2"><dt>Panel access</dt><dd>{session?.sharePanel ? (paired ? 'Authorized' : 'Reconnecting') : 'Awaiting approval'}</dd></div>
                    <div className="flex gap-2"><dt>Studio audio</dt><dd>{panel.audioUnlocked ? 'Active' : 'Needs activation'}</dd></div>
                </dl>
                {!session && !request && <a className="underline underline-offset-4" href="codex://new?prompt=Use%20StrudelAI%20to%20pair%20my%20existing%20studio.%20Give%20me%20the%20link%20to%20paste%20in%20my%20current%20panel.">Request a pairing link in Codex</a>}
                {!panel.audioUnlocked && <button type="button" className="optical-key optical-key--secondary justify-self-start" onClick={async () => {
                    if (!await activateCodeAudio()) setNotice('Audio could not start. Check your output device and activate audio again.');
                }}>Activate Code audio</button>}
            </section>}
            {!session && !publicForm && (
                <a href="/install/index.html" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">
                    Get the StrudelAI plugin
                </a>
            )}
            {publicForm
                ? <p className="my-2 max-w-lg">This Code tab will share <strong>{projectName} / {draftLabel}</strong>. ChatGPT can read the five track patterns and adjust their mixer controls for this session.</p>
                : <p className="my-2 max-w-lg text-slate-400">Share this tab’s five track sources and revision with {sameOriginHosted ? 'an IDE client you choose through this Studio’s server' : 'a local client you choose'}. {(session?.direct || canControl) ? 'ChatGPT can directly change labelled Code patterns and mixer gain, mute and solo for this session.' : allowedEditorEdits ? 'Editor changes require your approval in chat. Track drafts still await review in Studio.' : 'The client cannot apply drafts.'} The client has no access to files or your microphone. {relayConfig.prefix ? 'Playback control requires separate permission and audio already unlocked in this tab.' : 'Editor playback requires a separate permission and audio already unlocked in this tab.'}</p>}
            {!session ? (
                <>
                    {(sameOriginHosted || publicForm) && <label className="my-2 grid gap-1">ChatGPT connection request
                        <input aria-label="ChatGPT connection request" className={styles.pairingInput} value={connectionRequest ?? ''} maxLength={1024} autoComplete="off" spellCheck={false}
                            onChange={event => {
                                const value = event.currentTarget.value;
                                setDeckGrant(null);
                                setConnectionRequest(value || null);
                                setRequestExpiresAt(readConnectionRequest(value)?.expiresAt ?? null);
                                setConsentedDocument(null);
                                setNotice('');
                            }} placeholder="Paste request or studio link" disabled={busy}/>
                    </label>}
                    {publicForm ? <>
                        {requestExpiresAt !== null && <p className="my-2">Request expires at <time dateTime={new Date(requestExpiresAt).toISOString()}>{new Date(requestExpiresAt).toLocaleTimeString()}</time>.</p>}
                        <label className={editorPermission}><input className={editorCheckbox} data-studio-pairing-control type="checkbox"
                            checked={publicConsent} disabled={busy || !sameOriginHosted || !request}
                            onChange={event => setConsentedDocument(event.currentTarget.checked ? directPort.read().id : null)} />
                            Allow ChatGPT to edit track patterns and share mixer settings for gain, mute and solo</label>
                        <label className={editorPermission}><input className={editorCheckbox} data-studio-pairing-decks type="checkbox"
                            checked={deckOptIn} disabled={busy || !sameOriginHosted || !request}
                            onChange={event => setDeckGrant(event.currentTarget.checked && request ? { document: directPort.read().id, request: request.reference } : null)} />
                            Allow ChatGPT to control the DJ decks, EQ, filter, echo and crossfader</label>
                        {consentHint && <p id={consentHintId} role="status" className="my-2">{consentHint}</p>}
                        <button type="button" className="optical-key optical-key--commit" disabled={Boolean(consentHint)}
                            aria-describedby={consentHint ? consentHintId : undefined}
                            onClick={() => { if (request) void start(request.reference); }}>Authorize this studio session</button>
                    </> : <>
                        {hostedPairing === 'disabled' && !relayConfig.prefix && <p className="my-2 text-slate-400">Hosted ChatGPT pairing is unavailable in this tab. Copy any unsaved draft before opening a fresh studio link.</p>}
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareArrangement} disabled={busy} onChange={(event) => setShareArrangement(event.currentTarget.checked)} /> Share arrangement lanes, clips and markers (no clip code)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareSsnn} disabled={busy} onChange={(event) => setShareSsnn(event.currentTarget.checked)} /> Share SSNN preset settings (no run or listening status)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareVoice} disabled={busy} onChange={(event) => setShareVoice(event.currentTarget.checked)} /> Share voice effect settings (no clips or text)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareMixer || canControl} disabled={busy || canControl} onChange={(event) => setShareMixer(event.currentTarget.checked)} /> Share mixer settings (no playback access)</label>
                        {!relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareGarden} disabled={busy} onChange={event => setShareGarden(event.currentTarget.checked)}/> Share current Grow plant and variations</label>}
                        {relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareDj} disabled={busy} onChange={event => setShareDj(event.currentTarget.checked)} /> Share DJ with the IDE (bundled track IDs only)</label>}
                    <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={canDraft} disabled={busy} onChange={(event) => setCanDraft(event.currentTarget.checked)} /> Allow the IDE to propose drafts for my review</label>
                    {relayConfig.prefix && <label className={editorPermission}><input className={editorCheckbox} data-studio-pairing-control type="checkbox" checked={canControl} disabled={busy} onChange={event => setCanControl(event.currentTarget.checked)} /> Allow ChatGPT to edit track patterns and mixer gain, mute and solo in this studio session</label>}
                    {relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input data-studio-pairing-perform type="checkbox" checked={canPerform} disabled={busy} onChange={(event) => setCanPerform(event.currentTarget.checked)} /> Allow playback control</label>}
                    {!relayConfig.prefix && <fieldset className="my-2 border-0 p-0">
                        <legend className="sr-only">Code editor permissions</legend>
                        <label className={editorPermission}><input className={editorCheckbox} type="checkbox" checked={shareEditor} disabled={busy} onChange={event => {
                            setShareEditor(event.currentTarget.checked);
                            if (!event.currentTarget.checked) { setCanEditEditor(false); setCanPerform(false); }
                        }} /> Share the Code editor text</label>
                        <label className={editorPermission}><input className={editorCheckbox} type="checkbox" checked={canEditEditor} disabled={busy || !shareEditor} onChange={event => setCanEditEditor(event.currentTarget.checked)} /> Allow edits I approve in chat (Undo available)</label>
                        <label className={editorPermission}><input className={editorCheckbox} type="checkbox" checked={canPerform} disabled={busy || !shareEditor} onChange={event => setCanPerform(event.currentTarget.checked)} /> Allow Run/Stop in this tab</label>
                    </fieldset>}
                    <button type="button" className={button} disabled={busy || hostedPairing === null} onClick={() => void start()}>Create pairing code</button>
                    </>}
                </>
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    <span>{paired ? 'IDE paired' : 'One-time code:'}</span>
                    {session.shareArrangement && <span className="text-slate-400">{arrangement ? 'Arrange shared' : 'Arrange too large or unavailable to share'}</span>}
                    {session.shareSsnn && <span className="text-slate-400">{ssnn ? 'SSNN settings shared' : 'SSNN settings unavailable to share'}</span>}
                    {session.shareVoice && <span className="text-slate-400">{voice ? 'Voice effects shared' : 'Voice settings unavailable to share'}</span>}
                    {session.shareMixer && <span className="text-slate-400">{mixer ? 'Mixer settings shared' : 'Mixer settings unavailable to share'}</span>}
                    {session.allowPerform && <span className="text-slate-400">Playback control allowed</span>}
                    {session.shareEditor && <span className="text-[var(--g3d-sage)]">Code editor shared</span>}
                    {session.direct && <span>ChatGPT controls this Code workspace</span>}
                    {session.allowEdit && <span className="text-[var(--g3d-sage)]">Approved edits allowed</span>}
                    {session.shareDj && <span className="text-slate-400">DJ shared</span>}
                    {session.shareGarden && <span className="text-slate-400">Grow shared</span>}
                    {!paired && session.code && <output aria-label="IDE pairing code" className="select-all rounded bg-black/30 px-2 py-1 font-mono text-cyan-200">{session.code}</output>}
                    <button type="button" className={button} onClick={() => void disconnect()}>Disconnect IDE</button>
                </div>
            )}
            {review && session && <section aria-label="Review studio change" tabIndex={-1} data-studio-change-review>
                <details open><summary>Current</summary><pre className="max-h-36 overflow-auto">{review.before}</pre></details>
                <details open><summary>Proposed</summary><pre className="max-h-36 overflow-auto">{review.after}</pre></details>
                <button type="button" className="optical-key optical-key--commit" onClick={() => {
                    const applied = review.apply();
                    if (review.direct) reviewedAcks.current.set(review.requestId, applied ? { requestId: review.requestId, status: 'applied' } :
                        { requestId: review.requestId, status: 'rejected', reason: 'The pairing or score changed before review.' });
                    if (applied && review.undo) setUndoControl(() => review.undo!);
                    setNotice(applied ? 'Reviewed edit applied.' : 'The pairing or score changed. Request a fresh edit.');
                    setReview(null);
                }}>Apply reviewed change</button>
                <button type="button" className="optical-key optical-key--secondary" onClick={() => {
                    if (review.direct) reviewedAcks.current.set(review.requestId, { requestId: review.requestId, status: 'rejected', reason: 'Musician kept their edit.' });
                    setReview(null); setNotice('Kept your current score.');
                }}>Keep my edit</button>
            </section>}
            {undoControl && <button className="optical-key optical-key--secondary" type="button" onClick={() => {
                setNotice(undoControl() ? 'Last plugin change undone.' : 'The studio changed after this edit. Undo is unavailable.');
                setUndoControl(null);
            }}>Undo last plugin change</button>}
            {notice && <p role="status" className="mt-2">{notice}</p>}
            {!relayConfig.prefix && editorActivity.length > 0 && (
                <ol aria-label="Recent editor actions" className="mt-2 max-h-48 space-y-1 overflow-y-auto text-[11px] text-[var(--g3d-sage)]">
                    {editorActivity.map(entry => (
                        <li key={entry.requestId} className="flex items-center justify-between gap-2">
                            <span>{editorActionLabels[entry.action]} · {entry.undone ? 'Undone' : entry.result.ok ? editorStatusLabels[entry.result.status] : entry.result.error.message}</span>
                            {entry.result.ok && entry.result.status === 'applied' && !entry.undone &&
                                <button type="button" className="optical-key optical-key--secondary" onClick={() => void undoEditorActivity(entry)}>Undo</button>}
                        </li>
                    ))}
                </ol>
            )}
            {remoteActivity.length > 0 && (
                <ol aria-label="Recent remote actions" className="mt-2 max-h-24 space-y-1 overflow-y-auto text-[11px] text-slate-400">
                    {remoteActivity.map(entry => (
                        <li key={entry.requestId} data-remote-transport={entry.action} data-remote-result={entry.status} data-remote-reason={entry.status === 'rejected' ? entry.reason : undefined}>
                            <time dateTime={new Date(entry.at).toISOString()} className="mr-2 tabular-nums">{new Date(entry.at).toLocaleTimeString()}</time>
                            {({ start: 'Start playback', stop: 'Stop playback', dj_play: 'Play DJ deck', dj_stop: 'Stop DJ decks', dj_transition: 'Perform DJ transition' })[entry.action]} — {entry.status === 'executed' ? 'sent to transport' : activityReasons[entry.reason]}
                        </li>
                    ))}
                </ol>
            )}
        </details>
    );
}
