'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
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
import { createBrowserPerformSession, type BrowserCuePort, type BrowserPerformActivity, type BrowserPerformerPort, type BrowserRehearsePort, type BrowserSlotFillPort, type BrowserTakeControlPort } from '@/lib/studio/browser-perform';
import { createBrowserStudioControl, type BrowserStudioControl, type BrowserControlPort, type ControlReview } from '@/lib/studio/browser-studio-control';
import type { StudioDirectAck } from '@/lib/studio/browser-pairing-types';
import { browserSharedSnapshot, browserWireAck } from '@/lib/studio/browser-shared-lanes';
import { createDjBrowserSession, isPairedDjDraft, type DjBrowserPort, type DjReview } from '@/lib/studio/browser-dj-session';
import { isHostedBrowserRangeDraft } from '@/lib/studio/browser-range-draft';
import type { StudioTransportAction } from '@/lib/studio/browser-transport';
import type { HostedPairingStatus } from '@/lib/studio/discovery';
import { hostedPendingMultiTrackDraftSchema, hostedPendingSetlistDraftSchema, type HostedCommandUpdate, type HostedPendingSetlistDraft, type HostedTakeStatus } from '@/lib/studio/hostedLanes';
import type { HostedPendingPairRequestView, HostedReissueCodeResult, HostedRenewResult, HostedRevokeControlResult } from '@/lib/studio/hosted/types';
import { peekStudioWorkerTicker } from '@/lib/strudel/workerTicker';
import { browserEditorCommandSchema, type StudioEditorCommandAck, type StudioPairedArrangementDraft, type StudioPairedMixerEdit, type StudioPairedMultiTrackDraft, type StudioPairedSsnnPreset, type StudioPairedTrackProposal, type StudioPairedVoicePreset, type StudioPairingAck, type StudioPairingDraft } from '@/lib/studio/browser-pairing-types';
import { editorError, type EditorCommand, type EditorCommandResult } from '@/lib/studio/editorBridge';
import type { CodeEditorBridge } from '@/hooks/useCodeEditorBridge';
import type { ControllerOwnershipView } from '@/lib/dj/dj4Contracts';
import {
    controllerOwnershipLabel, countRefusedSync, deriveControllerOwnership, DETERMINISTIC_REFUSAL_STATUSES, emptyPairingSyncTrace, MAX_REFUSED_SYNCS, readCommandUpdateResults, readControllerState,
    refusedCommandUpdates, rejectedUpdateRow, settleCommandUpdates, traceControlGranted, traceMusicianOverride, tracePaired,
    traceRejectedCommandUpdates, traceSyncFailed, traceSyncSucceeded, type PairingSyncTrace, type PairingTimelineMarks,
} from './dj/pairingSyncTrace';

const development = process.env.NODE_ENV === 'development';
const qaPairingOrigin = process.env.NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN;
const button = 'rounded border border-white/15 px-2 py-1 text-[11px] text-[var(--g3d-bone)] hover:border-[var(--g3d-brass)] disabled:opacity-40';
type OwnerCredentials = { sessionId: string; code: string; ownerToken: string; expiresAt: number; pairExpiresAt: number };
type OwnerSession = OwnerCredentials & { relay: BrowserPairingRelay; scopes: string[]; controlExpiresAt?: number | null; clientLabel?: string; direct?: BrowserStudioControl; directResults: Map<string, StudioDirectAck>; allowDraft: boolean; allowEdit: boolean; allowPerform: boolean; allowControl: boolean; shareEditor: boolean; shareArrangement: boolean; shareSsnn: boolean; shareVoice: boolean; shareMixer: boolean; dj: ReturnType<typeof createDjBrowserSession>; shareDj: boolean; shareGarden: boolean };
/** Wire fields stay `unknown` until one of the readers in `pairingSyncTrace` has checked them. */
type SyncReply = { pending: unknown; paired: boolean; direct?: boolean; expiresAt?: number; controlExpiresAt?: number | null; scopes?: string[]; commandUpdateResults?: unknown; controllerState?: unknown };

export interface PerformerModeStatus {
    active: boolean;
    clientLabel: string;
    controlExpiresAt: number | null;
    revokeControl: () => Promise<void>;
}

export interface IdePairApprovalHandle {
    approve: (req: HostedPendingPairRequestView, decision: { grantControl: boolean; performerMinutes: number }) => Promise<void>;
    deny: (req: HostedPendingPairRequestView) => Promise<void>;
    revokeControl: () => Promise<void>;
}

const PAIRING_PREFS_KEY = 'aether:pairing-prefs:v1';
type PairingPrefs = {
    canDraft: boolean;
    canPerform: boolean;
    shareEditor: boolean;
    canEditEditor: boolean;
    shareArrangement: boolean;
    shareSsnn: boolean;
    shareVoice: boolean;
    shareMixer: boolean;
    shareDj: boolean;
    shareGarden: boolean;
};
const DEFAULT_PAIRING_PREFS: PairingPrefs = {
    canDraft: false,
    canPerform: false,
    shareEditor: false,
    canEditEditor: false,
    shareArrangement: false,
    shareSsnn: false,
    shareVoice: false,
    shareMixer: false,
    shareDj: false,
    shareGarden: false,
};

function readPairingPrefs(): PairingPrefs {
    if (typeof window === 'undefined') return { ...DEFAULT_PAIRING_PREFS };
    try {
        const raw = window.sessionStorage.getItem(PAIRING_PREFS_KEY);
        if (!raw) return { ...DEFAULT_PAIRING_PREFS };
        const parsed = JSON.parse(raw) as Partial<PairingPrefs> | null;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PAIRING_PREFS };
        return {
            canDraft: Boolean(parsed.canDraft),
            canPerform: Boolean(parsed.canPerform),
            shareEditor: Boolean(parsed.shareEditor),
            canEditEditor: Boolean(parsed.canEditEditor),
            shareArrangement: Boolean(parsed.shareArrangement),
            shareSsnn: Boolean(parsed.shareSsnn),
            shareVoice: Boolean(parsed.shareVoice),
            shareMixer: Boolean(parsed.shareMixer),
            shareDj: Boolean(parsed.shareDj),
            shareGarden: Boolean(parsed.shareGarden),
        };
    } catch {
        return { ...DEFAULT_PAIRING_PREFS };
    }
}

function writePairingPrefs(prefs: PairingPrefs) {
    if (typeof window === 'undefined') return;
    try {
        window.sessionStorage.setItem(PAIRING_PREFS_KEY, JSON.stringify(prefs));
    } catch { /* ignore private-mode storage errors */ }
}
type RequestOptions = { token?: string; signal?: AbortSignal; keepalive?: boolean };
type RemoteActivity = BrowserPerformActivity & { at: number };
type EditorActivity = { requestId: string; action: EditorCommand['action']; result: EditorCommandResult; undone?: boolean };

const editorActionLabels = { apply: 'Apply code', run: 'Run mix', stop: 'Stop playback', undo: 'Undo edit' };
const editorStatusLabels = { applied: 'Code applied.', running: 'Editor playback started.', stopped: 'Editor playback stopped.', undone: 'Previous code restored.' };
const editorPermission = 'flex min-h-11 items-center gap-2 text-[var(--g3d-sage)] has-disabled:opacity-55';
const editorCheckbox = 'h-4 w-4 shrink-0 accent-[var(--g3d-brass)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--g3d-brass)]';
/** Chlorophyll only while the AI is in control, amber while the last mix holds, no lit colour when idle. */
const controllerLed: Record<ControllerOwnershipView['state'], string> = {
    ai_active: 'bg-[var(--g3d-chlorophyll)]',
    disconnected_holding: 'bg-[var(--g3d-amber)]',
    musician_override: 'bg-[var(--g3d-bone)]',
    idle: 'bg-[var(--g3d-seam)]',
};

const activityReasons: Record<Extract<BrowserPerformActivity, { status: 'rejected' }>['reason'], string> = {
    user_action_required: 'Start audio in Studio first',
    not_shared: 'DJ sharing is off',
    plan_not_ready: 'Approve the plan, load the decks and prepare their grids and cue first',
    deck_not_playing: 'Start the lead deck first',
    setlist_not_approved: 'Approve the setlist in the Code view first',
    draft_not_approved: 'Review the draft in the Code view first',
    cue_already_fired: 'That cue bar has already passed',
    no_active_take: 'Start a live take before arming timed cues',
    slot_not_found: 'That co-pilot slot is not in an approved setlist',
    slot_deadline_passed: 'The fill deadline for that co-pilot slot already passed',
    constraint_violation: 'The slot pattern violated the approved constraints',
    control_expired: 'Performer mode has expired or was stopped',
    rate_cap_exceeded: 'Performer mode per-bar rate cap was exceeded',
    invalid_draft: 'The proposed Strudel pattern failed validation',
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

function isSetlistDraft(value: unknown): value is HostedPendingSetlistDraft {
    return hostedPendingSetlistDraftSchema.safeParse(value).success;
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

function ownerPath(session: OwnerSession, operation: 'revoke' | 'sync' | 'renew' | 'reissue-code' | 'revoke-control') {
    return `/v1/owner/${encodeURIComponent(session.sessionId)}/${operation}`;
}

export function StudioPairingPanel({ directPort, project, projectName, draftLabel, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, djPort, djEvents, reviewDj, meter, onGardenExchange, editorBridge, onReviewPending, draftAckQueueRef, commandUpdateQueueRef, onStatusSummary, livePerformance, takeStatus, stagePairedSetlist, cuePort, slotFillPort, performerPort, takeControlPort, rehearsePort, pairApprovalRef, onPerformerStateChange, onIdePairDecided, onSyncRttMs, onPairingTimeline, activeRoom }: {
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
    draftAckQueueRef?: React.MutableRefObject<StudioDirectAck[]>;
    commandUpdateQueueRef?: React.MutableRefObject<HostedCommandUpdate[]>;
    onStatusSummary?: (summary: string) => void;
    livePerformance?: () => ReturnType<BrowserStudioControl['snapshot']>['performance'];
    takeStatus?: () => HostedTakeStatus | undefined;
    stagePairedSetlist?: (draft: HostedPendingSetlistDraft) => StudioPairingAck;
    cuePort?: BrowserCuePort;
    slotFillPort?: BrowserSlotFillPort;
    performerPort?: BrowserPerformerPort;
    takeControlPort?: BrowserTakeControlPort;
    rehearsePort?: BrowserRehearsePort;
    pairApprovalRef?: React.MutableRefObject<IdePairApprovalHandle | null>;
    onPerformerStateChange?: (status: PerformerModeStatus | null) => void;
    onIdePairDecided?: (requestId: string) => void;
    onSyncRttMs?: (rttMs: number) => void;
    /** DJ4.30: when this session paired and when it last came back, for the common timeline. */
    onPairingTimeline?: (marks: PairingTimelineMarks) => void;
    activeRoom?: string | null;
}) {
    const [hostedPairing, setHostedPairing] = useState<HostedPairingStatus | null>(null);
    const [canControl, setCanControl] = useState(false);
    const [connectionRequest, setConnectionRequest] = useState<string | null>(null);
    const [requestExpiresAt, setRequestExpiresAt] = useState<number | null>(null);
    const [consentedDocument, setConsentedDocument] = useState<string | null>(null);
    const consentHintId = useId();
    const panelRef = useRef<HTMLDetailsElement>(null);
    const [review, setReview] = useState<(ControlReview & { direct: boolean; expiresAt: number }) | null>(null);
    const [undoControl, setUndoControl] = useState<(() => boolean) | null>(null);
    const reviewedAcks = useRef(new Map<string, StudioDirectAck>());
    const initialPrefs = useRef<PairingPrefs | null>(null);
    if (!initialPrefs.current) initialPrefs.current = readPairingPrefs();
    const [canDraft, setCanDraft] = useState(() => initialPrefs.current!.canDraft);
    const [canPerform, setCanPerform] = useState(() => initialPrefs.current!.canPerform);
    const [shareEditor, setShareEditor] = useState(() => initialPrefs.current!.shareEditor);
    const [canEditEditor, setCanEditEditor] = useState(() => initialPrefs.current!.canEditEditor);
    const [shareArrangement, setShareArrangement] = useState(() => initialPrefs.current!.shareArrangement);
    const [shareSsnn, setShareSsnn] = useState(() => initialPrefs.current!.shareSsnn);
    const [shareVoice, setShareVoice] = useState(() => initialPrefs.current!.shareVoice);
    const [shareMixer, setShareMixer] = useState(() => initialPrefs.current!.shareMixer);
    const [shareDj, setShareDj] = useState(() => initialPrefs.current!.shareDj);
    const [shareGarden, setShareGarden] = useState(() => initialPrefs.current!.shareGarden);
    useEffect(() => {
        writePairingPrefs({
            canDraft, canPerform, shareEditor, canEditEditor,
            shareArrangement, shareSsnn, shareVoice, shareMixer, shareDj, shareGarden,
        });
    }, [canDraft, canPerform, shareEditor, canEditEditor, shareArrangement, shareSsnn, shareVoice, shareMixer, shareDj, shareGarden]);
    const garden = useGardenComparison();
    const [session, setSession] = useState<OwnerSession | null>(null);
    const [busy, setBusy] = useState(false);
    const [paired, setPaired] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [notice, setNotice] = useState('');
    const [pendingPairRequests, setPendingPairRequests] = useState<HostedPendingPairRequestView[]>([]);
    const [remoteActivity, setRemoteActivity] = useState<RemoteActivity[]>([]);
    const [editorActivity, setEditorActivity] = useState<EditorActivity[]>([]);
    const [trace, setTrace] = useState<PairingSyncTrace>(() => emptyPairingSyncTrace());
    const currentSession = useRef<OwnerSession | null>(null);
    const lastExpiresRenderAt = useRef(0);
    const performSession = useRef<ReturnType<typeof createBrowserPerformSession> | null>(null);
    const startup = useRef<AbortController | null>(null);
    const lastAutoRenewAt = useRef(0);
    const currentProps = useRef({ directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge, draftAckQueueRef, commandUpdateQueueRef, livePerformance, takeStatus, stagePairedSetlist, cuePort, slotFillPort, performerPort, takeControlPort, rehearsePort, onPerformerStateChange, onIdePairDecided, onSyncRttMs, onPairingTimeline });
    const rootApprovalManaged = Boolean(pairApprovalRef);
    const relayConfig = session?.relay ?? resolveBrowserPairingRelay(development, qaPairingOrigin, hostedPairing ?? 'disabled');
    const sameOriginHosted = relayConfig.origin === '';
    const publicForm = connectionRequest !== null;
    const request = connectionRequest ? readConnectionRequest(connectionRequest) : null;
    const publicConsent = consentedDocument !== null && consentedDocument === directPort.read().id;

    useEffect(() => {
        if (!session) {
            onStatusSummary?.('');
            return;
        }
        const updateSummary = () => {
            const now = Date.now();
            setNowMs(now);
            const minsLeft = Math.max(0, Math.ceil((session.expiresAt - now) / 60_000));
            onStatusSummary?.(`IDE · ${paired ? 'paired' : 'code ready'} · ${session.scopes.join(', ')} · ${minsLeft} min left`);
        };
        updateSummary();
        const timer = window.setInterval(updateSummary, 1000);
        return () => window.clearInterval(timer);
    }, [session, paired, onStatusSummary]);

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

    useLayoutEffect(() => { currentProps.current = { directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge, draftAckQueueRef, commandUpdateQueueRef, livePerformance, takeStatus, stagePairedSetlist, cuePort, slotFillPort, performerPort, takeControlPort, rehearsePort, onPerformerStateChange, onIdePairDecided, onSyncRttMs, onPairingTimeline }; },
        [directPort, project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer, isTransportAudioUnlocked, performPairedTransport, meter, editorBridge, draftAckQueueRef, commandUpdateQueueRef, livePerformance, takeStatus, stagePairedSetlist, cuePort, slotFillPort, performerPort, takeControlPort, rehearsePort, onPerformerStateChange, onIdePairDecided, onSyncRttMs, onPairingTimeline]);

    // The lead stamps these on the common timeline (`pairing`, `control_restored`).
    useEffect(() => {
        currentProps.current.onPairingTimeline?.({ pairedAtMs: trace.pairedAtMs, reconnectedAtMs: trace.reconnectedAtMs });
    }, [trace.pairedAtMs, trace.reconnectedAtMs]);

    // F-017: Poll pending IDE-initiated pairing requests only when NOT lifted to root IdePairApprovalSheet (F-030).
    const relayOriginKey = relayConfig.origin;
    const relayPrefixKey = relayConfig.prefix;
    const relayHostedFixtureKey = relayConfig.hostedFixture;
    useEffect(() => {
        if (rootApprovalManaged || !relayPrefixKey || hostedPairing !== 'enabled') {
            setPendingPairRequests([]);
            return;
        }
        const stableRelay: BrowserPairingRelay = {
            origin: relayOriginKey,
            prefix: relayPrefixKey,
            hostedFixture: relayHostedFixtureKey,
        } as BrowserPairingRelay;
        let cancelled = false;
        let timer: number | undefined;
        let delayMs = 3000;
        const schedule = (ms: number) => {
            if (cancelled) return;
            window.clearTimeout(timer);
            timer = window.setTimeout(() => void pollRequests(), ms);
        };
        const pollRequests = async () => {
            if (cancelled) return;
            if (document.visibilityState === 'hidden' || navigator.onLine === false) {
                schedule(3000);
                return;
            }
            try {
                const res = await relay<{ requests: HostedPendingPairRequestView[] }>(
                    stableRelay,
                    '/v1/owner/pair-requests',
                    {},
                    { signal: AbortSignal.timeout(3000) },
                );
                if (!cancelled && Array.isArray(res?.requests)) {
                    setPendingPairRequests(res.requests);
                }
                delayMs = 3000;
            } catch {
                // Non-fatal while server or pairing endpoint is unavailable; back off gently.
                delayMs = Math.min(15_000, delayMs * 2);
            }
            schedule(delayMs);
        };
        const onOnline = () => {
            delayMs = 3000;
            schedule(250);
        };
        window.addEventListener('online', onOnline);
        void pollRequests();
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            window.removeEventListener('online', onOnline);
        };
    }, [rootApprovalManaged, relayOriginKey, relayPrefixKey, relayHostedFixtureKey, hostedPairing]);

    useEffect(() => {
        const end = () => {
            startup.current?.abort();
            const active = currentSession.current;
            active?.direct?.close();
            currentSession.current = null;
            performSession.current?.close();
            if (active) void relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, keepalive: true }).catch(() => {});
        };
        const leaving = () => { end(); setSession(null); setReview(null); setPaired(false); setTrace(emptyPairingSyncTrace()); };
        window.addEventListener('pagehide', leaving);
        return () => { window.removeEventListener('pagehide', leaving); end(); };
    }, []);

    useEffect(() => {
        if (!session) return;
        const controller = new AbortController();
        let timer: number | undefined;
        let timerUsingWorker = false;
        const clearPollTimer = () => {
            if (timer === undefined) return;
            const ticker = peekStudioWorkerTicker();
            if (timerUsingWorker && ticker) ticker.clearInterval(timer);
            else window.clearTimeout(timer);
            timer = undefined;
            timerUsingWorker = false;
        };
        const schedulePoll = (ms: number, preferWorker: boolean) => {
            if (!isCurrent()) return;
            clearPollTimer();
            const ticker = preferWorker ? peekStudioWorkerTicker() : null;
            if (ticker?.isWorkerBacked()) {
                timerUsingWorker = true;
                timer = ticker.setInterval(() => {
                    clearPollTimer();
                    void poll();
                }, ms);
            } else {
                timerUsingWorker = false;
                timer = window.setTimeout(() => {
                    timer = undefined;
                    void poll();
                }, ms);
            }
        };
        let ack: StudioDirectAck | StudioEditorCommandAck | undefined;
        const directResults = session.directResults;
        let lastAck: StudioPairingAck | undefined;
        const editorAcks = new Map<string, StudioEditorCommandAck>();
        let wasPaired = false;
        let retryDelay = 750;
        let lastSentDjAck: StudioPairingAck | undefined;
// DJ4.30: one batch the server keeps refusing is dropped after a bounded number of tries.
let refused: { head: HostedCommandUpdate | null; count: number } = { head: null, count: 0 };
// DJ4.30: the reviewed ack can be refused independently of the command-update batch.
// Track its refusals with a separate counter so a poisoned reviewed ack is evicted
// after MAX_REFUSED_SYNCS even when the batch is empty.
let reviewedRefusals: { head: string | null; count: number } = { head: null, count: 0 };
const isCurrent = () => !controller.signal.aborted && currentSession.current === session;
        const perform = createBrowserPerformSession({
            allowed: Boolean(session.relay.prefix),
            batchLimit: session.relay.prefix ? 8 : 1,
            dj: {
                check: (command) => session.allowPerform ? session.dj.check(command) : 'not_shared',
                execute: (command, id, deadline) => session.allowPerform && isCurrent() && navigator.onLine && Date.now() < session.expiresAt
                    && performance.now() < deadline && session.dj.execute(command, id),
            },
            cue: {
                check: (cmd) => session.allowPerform && currentProps.current.cuePort
                    ? currentProps.current.cuePort.check(cmd)
                    : { ok: false, reason: 'setlist_not_approved' },
                execute: (cmd, id, deadline) => session.allowPerform && isCurrent() && navigator.onLine && Date.now() < session.expiresAt
                    && performance.now() < deadline && Boolean(currentProps.current.cuePort?.execute(cmd, id, deadline)),
            },
            slotFill: {
                check: (cmd) => session.allowPerform && currentProps.current.slotFillPort
                    ? currentProps.current.slotFillPort.check(cmd)
                    : { ok: false, reason: 'setlist_not_approved' },
                execute: (cmd, id, deadline) => session.allowPerform && isCurrent() && navigator.onLine && Date.now() < session.expiresAt
                    && performance.now() < deadline && Boolean(currentProps.current.slotFillPort?.execute(cmd, id, deadline)),
            },
            performer: {
                check: (cmd) => {
                    const controlValid = session.allowControl && (!session.controlExpiresAt || session.controlExpiresAt > Date.now());
                    if (!controlValid) return { ok: false, reason: 'control_expired' };
                    return currentProps.current.performerPort
                        ? currentProps.current.performerPort.check(cmd)
                        : { ok: false, reason: 'control_expired' };
                },
                execute: (cmd, id, deadline) => {
                    const controlValid = session.allowControl && (!session.controlExpiresAt || session.controlExpiresAt > Date.now());
                    if (!controlValid || !isCurrent() || !navigator.onLine || Date.now() >= session.expiresAt || performance.now() >= deadline) return false;
                    return currentProps.current.performerPort?.execute(cmd, id, deadline) ?? false;
                },
            },
            takeControl: {
                check: (cmd) => {
                    const controlValid = session.allowControl && (!session.controlExpiresAt || session.controlExpiresAt > Date.now());
                    if (!controlValid) return { ok: false, reason: 'control_expired' };
                    return currentProps.current.takeControlPort
                        ? currentProps.current.takeControlPort.check(cmd)
                        : { ok: false, reason: 'control_expired' };
                },
                execute: (cmd, id, deadline) => {
                    const controlValid = session.allowControl && (!session.controlExpiresAt || session.controlExpiresAt > Date.now());
                    if (!controlValid || !isCurrent() || !navigator.onLine || Date.now() >= session.expiresAt || performance.now() >= deadline) return false;
                    return currentProps.current.takeControlPort?.execute(cmd, id, deadline) ?? false;
                },
            },
            rehearse: {
                check: (cmd) => currentProps.current.rehearsePort
                    ? currentProps.current.rehearsePort.check(cmd)
                    : { ok: false, reason: 'invalid_draft' },
                execute: (cmd, id, deadline) => {
                    if (!isCurrent() || !navigator.onLine || Date.now() >= session.expiresAt || performance.now() >= deadline) return false;
                    return currentProps.current.rehearsePort?.execute(cmd, id, deadline) ?? false;
                },
            },
            isAudioUnlocked: () => session.allowPerform && currentProps.current.isTransportAudioUnlocked(),
            execute: (action, expiresAt) => session.allowPerform && currentProps.current.performPairedTransport(action,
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
            let sentCommandUpdates: HostedCommandUpdate[] = [];
            let sentDjUpdate: ReturnType<typeof session.dj.update> | undefined;
            let sentReviewedRequestId: string | null = null;
            try {
                const now = Date.now();
                if (now >= session.expiresAt || (session.direct && !session.direct.isOpen())) {
                    session.direct?.close();
                    void relay(session.relay, ownerPath(session, 'revoke'), {}, { token: session.ownerToken, keepalive: true }).catch(() => {});
                    setReview(null);
                    currentSession.current = null;
                    perform.close();
                    setSession(null);
                    setPaired(false);
                    setTrace(emptyPairingSyncTrace());
                    setNotice('The IDE pairing expired. Start a new one to reconnect.');
                    return;
                }
                if (now >= session.pairExpiresAt && !wasPaired) {
                    setNotice('If this code has not been redeemed, disconnect and create a fresh one.');
                }
                const djSnapshot = session.dj.snapshot();
                const djUpdate = session.dj.update();
                const queuedUpdatesBatch = !djUpdate
                    ? (currentProps.current.commandUpdateQueueRef?.current.slice(0, 8) ?? [])
                    : [];
                const commandUpdate = djUpdate ?? queuedUpdatesBatch[0];
                const commandUpdates = !djUpdate && queuedUpdatesBatch.length > 1 ? queuedUpdatesBatch : undefined;
                sentCommandUpdates = djUpdate ? [djUpdate] : queuedUpdatesBatch;
                sentDjUpdate = djUpdate;
                const djAck = session.dj.receipt();
                for (const [id, prior] of directResults) {
                    if (prior.status !== 'armed' || reviewedAcks.current.has(id)) continue;
                    const final = session.direct?.receipt(id);
                    if (final && final.status !== 'armed') reviewedAcks.current.set(id, final);
                }
                const externalQueue = currentProps.current.draftAckQueueRef?.current;
                if (externalQueue?.length) {
                    const nextExternal = externalQueue.shift()!;
                    reviewedAcks.current.set(nextExternal.requestId, nextExternal);
                }
                const decided = reviewedAcks.current.values().next().value;
                // The server hears that a proposal arrived before it hears what the musician decided, however quick the click.
                const reviewed = decided && ack?.requestId !== decided.requestId ? decided : undefined;
                if (reviewed) sentReviewedRequestId = reviewed.requestId;
                const outgoing = reviewed ?? ack ?? (djAck !== lastSentDjAck ? djAck : undefined);
                const wireAck = outgoing && ('result' in outgoing
                    ? (session.relay.prefix ? undefined : outgoing)
                    : outgoing.status === 'staged' || outgoing.status === 'rejected' ? browserWireAck(outgoing, Boolean(session.relay.prefix)) : outgoing);
                const plant = session.shareGarden ? garden?.inspect() : null;
                const editor = session.shareEditor ? await currentProps.current.editorBridge.snapshot() : undefined;
                if (!isCurrent()) return;
                const directSnapshot = session.direct?.snapshot();
                const perfSnapshot = directSnapshot?.performance ?? currentProps.current.livePerformance?.();
                const tsSnapshot = currentProps.current.takeStatus?.();
                attempt = perform.beginSync();
                const syncStartedMs = performance.now();
                const result = await relay<SyncReply>(session.relay, ownerPath(session, 'sync'), {
                    snapshot: { ...browserSharedSnapshot(directSnapshot?.project ?? currentProps.current.project, session, { ...currentProps.current, editor, mixer: directSnapshot?.mixer ?? currentProps.current.mixer }, directSnapshot ? undefined : currentProps.current.meter), ...(perfSnapshot ? { performance: perfSnapshot } : {}), ...(tsSnapshot ? { takeStatus: tsSnapshot } : {}), ...(djSnapshot ? { dj: djSnapshot } : {}), ...(plant ? {garden:plant} : {}) },
                    ...(wireAck ? { ack: wireAck } : {}),
                    ...(commandUpdates ? { commandUpdates } : commandUpdate ? { commandUpdate } : {}),
                    ...(attempt.maxCommands ? { maxCommands: attempt.maxCommands } : {}),
                    ...(attempt.commandAcks ? { commandAcks: attempt.commandAcks } : attempt.commandAck ? { commandAck: attempt.commandAck } : {}),
                }, { token: session.ownerToken, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
                if (!isCurrent()) return;
                currentProps.current.onSyncRttMs?.(Math.max(1, performance.now() - syncStartedMs));
                if (typeof result.expiresAt === 'number' && Number.isFinite(result.expiresAt) && result.expiresAt > session.expiresAt) {
                    session.expiresAt = result.expiresAt;
                    const nowTs = Date.now();
                    if (nowTs - lastExpiresRenderAt.current >= 5000) {
                        lastExpiresRenderAt.current = nowTs;
                        setNowMs(nowTs);
                    }
                }
                if (Array.isArray(result.scopes)) {
                    session.scopes = [...result.scopes];
                    session.allowControl = result.scopes.includes('control');
                }
                if (result.controlExpiresAt !== undefined) {
                    const prevControl = session.controlExpiresAt ?? null;
                    session.controlExpiresAt = result.controlExpiresAt;
                    const activeControl = Boolean(session.allowControl && result.controlExpiresAt && result.controlExpiresAt > Date.now());
                    if (!activeControl && prevControl) {
                        session.allowControl = false;
                        currentProps.current.onPerformerStateChange?.(null);
                    }
                } else if (session.controlExpiresAt && session.controlExpiresAt <= Date.now()) {
                    session.controlExpiresAt = null;
                    session.allowControl = false;
                    session.scopes = session.scopes.filter((s) => s !== 'control');
                    currentProps.current.onPerformerStateChange?.(null);
                }
                // F-016: auto-renew in the background when < 5 min remain on a hosted session (capped at 4h server-side).
                if (session.relay.prefix && session.expiresAt - now < 5 * 60_000 && now - lastAutoRenewAt.current > 30_000) {
                    lastAutoRenewAt.current = now;
                    void relay<HostedRenewResult>(session.relay, ownerPath(session, 'renew'), {}, {
                        token: session.ownerToken,
                        signal: AbortSignal.timeout(3000),
                    }).then((renewed) => {
                        if (isCurrent() && typeof renewed?.expiresAt === 'number' && renewed.expiresAt > session.expiresAt) {
                            session.expiresAt = renewed.expiresAt;
                            setNowMs(Date.now());
                        }
                    }).catch(() => {});
                }
                // DJ4.30: the reply settles exactly what was sent, accepted or refused, and each refusal gets a row.
                const queueRef = currentProps.current.commandUpdateQueueRef;
                const settled = settleCommandUpdates(djUpdate || !queueRef ? [] : queueRef.current, sentCommandUpdates, readCommandUpdateResults(result.commandUpdateResults), Date.now());
                if (djUpdate) session.dj.sent(djUpdate);
                else if (queueRef && settled.queue.length !== queueRef.current.length) queueRef.current = settled.queue;
                refused = { head: null, count: 0 };
                reviewedRefusals = { head: null, count: 0 };
                setTrace((previous) => traceRejectedCommandUpdates(previous, settled.rejected));
                setTrace((previous) => traceSyncSucceeded(previous, { paired: result.paired === true, controllerState: readControllerState(result.controllerState) }, Date.now()));
                if (djAck && outgoing === djAck) lastSentDjAck = djAck;
                if (wasPaired && !result.paired) {
                    session.dj.close();
                    setReview(null);
                }
                if (navigator.onLine) perform.acceptSync(attempt, result);
                else perform.failSync(attempt);
                attempt = undefined;
                const takeRunningNow = tsSnapshot?.state === 'running';
                retryDelay = perform.hasPendingAck() ? 100 : takeRunningNow ? 380 : 750;
                if (reviewed) {
                    reviewedAcks.current.delete(reviewed.requestId);
                    directResults.set(reviewed.requestId, reviewed);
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
                            allowPerform: session.allowPerform, stillAuthorized, expiresAt: Math.min(session.expiresAt, expiresAt),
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
                } else if (isSetlistDraft(result.pending)) {
                    const draft = result.pending;
                    if (lastAck?.requestId === draft.requestId) {
                        ack = lastAck;
                    } else if (!session.allowDraft) {
                        ack = { requestId: draft.requestId, status: 'rejected', reason: 'This browser granted read-only access.' };
                    } else if (draft.expiresAt <= Date.now()) {
                        ack = { requestId: draft.requestId, status: 'rejected', reason: 'Setlist proposal expired before receipt.' };
                    } else if (!currentProps.current.stagePairedSetlist) {
                        ack = { requestId: draft.requestId, status: 'rejected', reason: 'Setlist review is unavailable in this view.' };
                    } else {
                        ack = currentProps.current.stagePairedSetlist(draft);
                        setNotice(ack.status === 'staged'
                            ? `Setlist "${draft.plan.name}" is ready for approval in the Code view.`
                            : `Setlist rejected: ${ack.reason ?? 'Could not stage setlist.'}`);
                    }
                    lastAck = ack;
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
                    session.direct?.close(); session.dj.close(); perform.close(); currentSession.current = null; setSession(null); setPaired(false);
                    currentProps.current.onPerformerStateChange?.(null);
                    setTrace(emptyPairingSyncTrace());
                    setReview(null); setNotice('Pairing is no longer authorized. Remote automation was cancelled.'); return;
                }
                // DJ4.30: a batch the server refuses again and again must not hold the lease. Drop it once,
                // with a row that says so, and let the updates behind it through.
                const refusal = countRefusedSync(refused, sentCommandUpdates, error instanceof PairingRefused ? error.status : null);
                refused = { head: refusal.head, count: refusal.count };
                if (refusal.drop && error instanceof PairingRefused) {
                    // Evict a poisoned reviewed ack so it is not re-sent on every poll,
                    // which would keep earning the same deterministic 409 forever.
                    if (sentReviewedRequestId) {
                        reviewedAcks.current.delete(sentReviewedRequestId);
                        sentReviewedRequestId = null;
                    }
                    if (sentDjUpdate) session.dj.sent(sentDjUpdate);
                    const queueRef = currentProps.current.commandUpdateQueueRef;
                    if (queueRef) queueRef.current = queueRef.current.filter((item) => !sentCommandUpdates.includes(item));
                    setTrace((previous) => traceRejectedCommandUpdates(previous, refusedCommandUpdates(sentCommandUpdates, error.status, Date.now())));
                }
                // Track deterministic refusals for the reviewed ack independently of the command-update batch.
                // A poisoned reviewed ack can be refused with 400/409 even when the batch is empty,
                // so it needs its own counter to evict it after MAX_REFUSED_SYNCS refusals.
                if (error instanceof PairingRefused && DETERMINISTIC_REFUSAL_STATUSES.includes(error.status) && sentReviewedRequestId) {
                    const head = sentReviewedRequestId;
                    const count = reviewedRefusals.head === head ? reviewedRefusals.count + 1 : 1;
                    if (count >= MAX_REFUSED_SYNCS) {
                        reviewedAcks.current.delete(head);
                        sentReviewedRequestId = null;
                        reviewedRefusals = { head: null, count: 0 };
                    } else {
                        reviewedRefusals = { head, count };
                    }
                }
                setTrace((previous) => traceSyncFailed(previous));
                setPaired(false);
                const service = session.relay.origin ? 'The local bridge' : 'The Studio pairing service';
                setNotice(error instanceof TypeError ? `${service} is unreachable. Waiting to reconnect.` : `${service} did not accept this session. Disconnect and try again.`);
                retryDelay = Math.min(6000, Math.max(1500, retryDelay * 2));
            }
            const takeRunningAfter = currentProps.current.takeStatus?.()?.state === 'running';
            if (isCurrent()) schedulePoll(retryDelay, Boolean(takeRunningAfter));
        };
        void poll();
        return () => {
            controller.abort();
            perform.close();
            session.dj.close();
            if (djEvents.current === session.dj) djEvents.current = null;
            if (performSession.current === perform) performSession.current = null;
            clearPollTimer();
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
            // F-007a: allow read-only editor sharing on the hosted relay too; edit scope stays local-only.
            const sharingEditor = shareEditor;
            const direct = relayConfig.prefix && (publicRequest ? publicConsent : canControl) ? createBrowserStudioControl(() => currentProps.current.directPort) : undefined;
            const directSnapshot = direct?.snapshot();
            const scopes = browserPairingScopes(relayConfig, canDraft, !publicRequest && canPerform && (Boolean(relayConfig.prefix) || sharingEditor), !relayConfig.prefix && sharingEditor && canEditEditor, Boolean(direct));
            const sharingDj = !publicRequest && Boolean(relayConfig.prefix) && shareDj;
            const sharingGarden = !relayConfig.prefix && shareGarden;
            const plant = sharingGarden ? garden?.inspect() : null;
            const dj = createDjBrowserSession(sharingDj, () => djPort.current, reviewDj);
            const djSnapshot = dj.snapshot();
            const editor = sharingEditor ? await currentProps.current.editorBridge.snapshot() : undefined;
            const perfSnapshot = directSnapshot?.performance ?? currentProps.current.livePerformance?.();
            const tsSnapshot = currentProps.current.takeStatus?.();
            const shared = {
                shareArrangement: !publicRequest && shareArrangement, shareSsnn: !publicRequest && shareSsnn,
                shareVoice: !publicRequest && shareVoice, shareMixer: shareMixer || Boolean(direct), shareEditor: sharingEditor,
            };
            const result = await relay<OwnerCredentials>(relayConfig, '/v1/pair/start', {
                scopes,
                snapshot: { ...browserSharedSnapshot(directSnapshot?.project ?? currentProps.current.project, shared, { ...currentProps.current, editor, mixer: directSnapshot?.mixer ?? currentProps.current.mixer }, direct ? undefined : currentProps.current.meter), ...(perfSnapshot ? { performance: perfSnapshot } : {}), ...(tsSnapshot ? { takeStatus: tsSnapshot } : {}), ...(djSnapshot ? { dj: djSnapshot } : {}), ...(plant ? {garden:plant} : {}) },
            }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
            if (controller.signal.aborted) return;
            if (!safeId(result.sessionId) || !safeId(result.ownerToken) || typeof result.code !== 'string' || result.code.length > 30
                || !Number.isFinite(result.expiresAt) || !Number.isFinite(result.pairExpiresAt)) {
                throw new Error('Invalid Studio pairing response.');
            }
            const active: OwnerSession = {
                ...result, ...shared, scopes: [...scopes], relay: relayConfig, direct, allowDraft: scopes.includes('draft'), allowEdit: scopes.includes('edit'), allowPerform: scopes.includes('perform'), allowControl: scopes.includes('control'),
                directResults: new Map(), shareDj: sharingDj, shareGarden:sharingGarden, dj,
            };
            if (publicRequest) {
                try {
                    const res = await fetch('/api/strudel-plugin/approve', {
                        method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ connectionRequest: publicRequest, sessionId: active.sessionId, ownerToken: active.ownerToken }),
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
            // F-008: keep perform & share permissions sticky per tab; only reset direct control.
            setCanControl(false);
            setRemoteActivity([]);
            setTrace(emptyPairingSyncTrace());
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
        active.direct?.close();
        active.dj.close();
        setReview(null);
        reviewedAcks.current.clear();
        currentSession.current = null;
        performSession.current?.close();
        setSession(null);
        setPaired(false);
        setTrace(emptyPairingSyncTrace());
        currentProps.current.onPerformerStateChange?.(null);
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

    const renewSessionNow = async () => {
        const active = currentSession.current;
        if (!active || !active.relay.prefix) return;
        setBusy(true);
        try {
            const renewed = await relay<HostedRenewResult>(active.relay, ownerPath(active, 'renew'), {}, {
                token: active.ownerToken,
                signal: AbortSignal.timeout(4000),
            });
            active.expiresAt = renewed.expiresAt;
            setNowMs(Date.now());
            const mins = Math.max(1, Math.ceil((renewed.expiresAt - Date.now()) / 60_000));
            setNotice(`Session renewed (${mins} min remaining; 4 h session cap).`);
        } catch {
            setNotice('Could not renew this session.');
        } finally {
            setBusy(false);
        }
    };

    const reissueCodeForSession = async () => {
        const active = currentSession.current;
        if (!active || !active.relay.prefix) return;
        setBusy(true);
        try {
            const reissued = await relay<HostedReissueCodeResult>(active.relay, ownerPath(active, 'reissue-code'), {}, {
                token: active.ownerToken,
                signal: AbortSignal.timeout(4000),
            });
            active.code = reissued.code;
            active.pairExpiresAt = reissued.pairExpiresAt;
            active.expiresAt = reissued.expiresAt;
            setPaired(false);
            setNowMs(Date.now());
            setNotice('Issued a new 5-minute code for this session without disconnecting.');
        } catch {
            setNotice('Could not issue a new code for this session.');
        } finally {
            setBusy(false);
        }
    };

    const revokePerformerControl = async () => {
        const active = currentSession.current;
        if (!active) {
            currentProps.current.onPerformerStateChange?.(null);
            return;
        }
        // Immediately strip Performer mode locally so UI & gates respond with zero lag while playback keeps running.
        active.allowControl = false;
        active.controlExpiresAt = null;
        active.scopes = active.scopes.filter((scope) => scope !== 'control');
        currentProps.current.onPerformerStateChange?.(null);
        setTrace((previous) => traceMusicianOverride(previous, true));
        setNowMs(Date.now());
        if (!active.relay.prefix) return;
        try {
            const res = await relay<HostedRevokeControlResult>(active.relay, ownerPath(active, 'revoke-control'), {}, {
                token: active.ownerToken,
                signal: AbortSignal.timeout(4000),
            });
            if (Array.isArray(res?.scopes)) {
                active.scopes = [...res.scopes];
            }
            setNotice('Performer mode stopped. Music keeps playing; AI is back to review-gated access.');
        } catch {
            setNotice('Performer mode stopped locally. Music keeps playing.');
        }
    };

    const decideIdePairRequest = async (
        req: HostedPendingPairRequestView,
        decision: 'approve' | 'deny',
        options?: { grantControl?: boolean; performerMinutes?: number },
    ) => {
        if (!relayConfig.prefix) return;
        setBusy(true);
        try {
            if (decision === 'deny') {
                await relay(relayConfig, `/v1/owner/pair-requests/${encodeURIComponent(req.requestId)}/decide`, { decision: 'deny' }, {
                    signal: AbortSignal.timeout(4000),
                });
                setPendingPairRequests((prev) => prev.filter((item) => item.requestId !== req.requestId));
                currentProps.current.onIdePairDecided?.(req.requestId);
                setNotice(`Denied IDE connection request "${req.phrase}".`);
                return;
            }
            const grantControl = Boolean(options?.grantControl);
            const performerMinutes = grantControl
                ? Math.max(5, Math.min(60, Math.round(options?.performerMinutes ?? req.performerMinutes ?? 15)))
                : undefined;
            let active = currentSession.current;
            if (!active) {
                const baseScopes = req.scopes.filter((s): s is 'read' | 'draft' | 'perform' => s !== 'control');
                if (!baseScopes.includes('read')) baseScopes.unshift('read');
                if (grantControl && !baseScopes.includes('perform')) baseScopes.push('perform');
                const sharingEditor = shareEditor;
                const editor = sharingEditor ? await currentProps.current.editorBridge.snapshot() : undefined;
                const perfSnapshot = currentProps.current.livePerformance?.();
                const tsSnapshot = currentProps.current.takeStatus?.();
                const shared = {
                    shareArrangement, shareSsnn, shareVoice, shareMixer, shareEditor: sharingEditor,
                };
                const dj = createDjBrowserSession(Boolean(relayConfig.prefix) && shareDj, () => djPort.current, reviewDj);
                const djSnapshot = dj.snapshot();
                const started = await relay<OwnerCredentials>(relayConfig, '/v1/pair/start', {
                    scopes: baseScopes,
                    snapshot: {
                        ...browserSharedSnapshot(currentProps.current.project, shared, { ...currentProps.current, editor, mixer: currentProps.current.mixer }, currentProps.current.meter),
                        ...(perfSnapshot ? { performance: perfSnapshot } : {}),
                        ...(tsSnapshot ? { takeStatus: tsSnapshot } : {}),
                        ...(djSnapshot ? { dj: djSnapshot } : {}),
                    },
                }, { signal: AbortSignal.timeout(4000) });
                active = {
                    ...started, ...shared,
                    scopes: grantControl ? [...baseScopes, 'control'] : [...baseScopes],
                    controlExpiresAt: grantControl && performerMinutes ? Date.now() + performerMinutes * 60_000 : null,
                    clientLabel: req.clientLabel || 'Paired IDE',
                    relay: relayConfig,
                    allowDraft: baseScopes.includes('draft'), allowEdit: false, allowPerform: baseScopes.includes('perform') || grantControl, allowControl: grantControl,
                    directResults: new Map(), shareDj: Boolean(relayConfig.prefix) && shareDj, shareGarden: false, dj,
                };
                currentSession.current = active;
                djEvents.current = dj;
                setSession(active);
            } else {
                active.clientLabel = req.clientLabel || active.clientLabel || 'Paired IDE';
                if (grantControl) {
                    active.allowControl = true;
                    active.allowPerform = true;
                    if (!active.scopes.includes('control')) active.scopes = [...active.scopes, 'control'];
                    active.controlExpiresAt = Date.now() + (performerMinutes ?? 15) * 60_000;
                }
            }
            const decided = await relay<{ decision: string; controlExpiresAt?: number | null }>(
                relayConfig,
                `/v1/owner/pair-requests/${encodeURIComponent(req.requestId)}/decide`,
                {
                    decision: 'approve',
                    sessionId: active.sessionId,
                    ownerToken: active.ownerToken,
                    ...(grantControl ? { grantControl: true, performerMinutes } : {}),
                },
                { signal: AbortSignal.timeout(4000) },
            );
            active.code = '';
            if (grantControl) {
                const exp = typeof decided?.controlExpiresAt === 'number'
                    ? decided.controlExpiresAt
                    : active.controlExpiresAt ?? (Date.now() + (performerMinutes ?? 15) * 60_000);
                active.controlExpiresAt = exp;
                active.allowControl = true;
                currentProps.current.onPerformerStateChange?.({
                    active: true,
                    clientLabel: active.clientLabel || 'Paired IDE',
                    controlExpiresAt: exp,
                    revokeControl: () => revokePerformerControl(),
                });
            }
            setPaired(true);
            setTrace((previous) => (grantControl ? traceControlGranted : tracePaired)(previous, Date.now()));
            setPendingPairRequests((prev) => prev.filter((item) => item.requestId !== req.requestId));
            currentProps.current.onIdePairDecided?.(req.requestId);
            setNotice(
                grantControl
                    ? `Performer mode enabled for ${active.clientLabel || 'Paired IDE'} (${performerMinutes} min). Press Esc or Stop AI anytime.`
                    : `Approved IDE connection "${req.phrase}" (${active.scopes.join(', ')}).`,
            );
        } catch (err) {
            setNotice('Could not complete the IDE connection request.');
            throw err;
        } finally {
            setBusy(false);
        }
    };

    if (pairApprovalRef) {
        pairApprovalRef.current = {
            approve: (req, decision) => decideIdePairRequest(req, 'approve', decision),
            deny: (req) => decideIdePairRequest(req, 'deny'),
            revokeControl: () => revokePerformerControl(),
        };
    }

    const allowedEditorEdits = session?.allowEdit ?? (shareEditor && canEditEditor);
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

    const minsLeft = session ? Math.max(0, Math.ceil((session.expiresAt - nowMs) / 60_000)) : 0;
    const codeSecsLeft = session ? Math.max(0, Math.ceil((session.pairExpiresAt - nowMs) / 1000)) : 0;
    const liveSummaryText = session
        ? `IDE · ${paired ? 'paired' : 'code ready'} · ${session.scopes.join(', ')} · ${minsLeft} min left`
        : '';
    const ownership = session
        ? deriveControllerOwnership({
            trace,
            controlActive: Boolean(session.allowControl && (!session.controlExpiresAt || session.controlExpiresAt > nowMs)),
            clientLabel: session.clientLabel,
            expiresAt: session.expiresAt,
            controlExpiresAt: session.controlExpiresAt ?? null,
        })
        : null;

    return (
        <details ref={panelRef} data-studio-pairing-panel className="shrink-0 border-b border-white/10 px-3 py-2 text-xs text-[var(--g3d-sage)]">
            <summary className={styles.pairingDisclosure} data-pairing-summary>
                {session
                    ? liveSummaryText
                    : publicForm ? 'Connect ChatGPT to this Code tab' : sameOriginHosted ? 'Connect an IDE to Studio' : 'Connect an IDE locally'}
            </summary>
            {activeRoom && (
                <p className="my-1.5 text-[11px] text-[var(--g3d-lichen-text)]" data-pairing-room={activeRoom}>
                    Active studio room: <code className="rounded bg-black/40 px-1.5 py-0.5 text-[var(--g3d-bone)]">{activeRoom}</code>
                </p>
            )}
            {!session && !publicForm && (
                <a href="/install/index.html" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">
                    Get the StrudelAI plugin
                </a>
            )}
            {publicForm
                ? <p className="my-2 max-w-lg">This Code tab will share <strong>{projectName} / {draftLabel}</strong>. ChatGPT can read the five track patterns and adjust their mixer controls for this session.</p>
                : <p className="my-2 max-w-lg text-[var(--g3d-lichen-text)]">Share this tab’s five track sources and revision with {sameOriginHosted ? 'an IDE client you choose through this Studio’s server' : 'a local client you choose'}. {(session?.direct || canControl) ? 'ChatGPT can directly change labelled Code patterns and mixer gain, mute and solo for this session.' : allowedEditorEdits ? 'Editor changes require your approval in chat. Track drafts still await review in Studio.' : 'The client cannot apply drafts.'} The client has no access to files or your microphone. {relayConfig.prefix ? 'Playback control requires separate permission and audio already unlocked in this tab.' : 'Editor playback requires a separate permission and audio already unlocked in this tab.'}</p>}
            {!session ? (
                <>
                    {(sameOriginHosted || publicForm) && <label className="my-2 grid gap-1">ChatGPT connection request
                        <input aria-label="ChatGPT connection request" className={styles.pairingInput} value={connectionRequest ?? ''} maxLength={1024} autoComplete="off" spellCheck={false}
                            onChange={event => {
                                const value = event.currentTarget.value;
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
                        {consentHint && <p id={consentHintId} role="status" className="my-2">{consentHint}</p>}
                        <button type="button" className="optical-key optical-key--commit" disabled={Boolean(consentHint)}
                            aria-describedby={consentHint ? consentHintId : undefined}
                            onClick={() => { if (request) void start(request.reference); }}>Authorize this studio session</button>
                    </> : <>
                        {hostedPairing === 'disabled' && !relayConfig.prefix && <p className="my-2 text-[var(--g3d-lichen-text)]">Hosted ChatGPT pairing is unavailable in this tab. Copy any unsaved draft before opening a fresh studio link.</p>}
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareArrangement} disabled={busy} onChange={(event) => setShareArrangement(event.currentTarget.checked)} /> Share arrangement lanes, clips and markers (no clip code)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareSsnn} disabled={busy} onChange={(event) => setShareSsnn(event.currentTarget.checked)} /> Share SSNN preset settings (no run or listening status)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareVoice} disabled={busy} onChange={(event) => setShareVoice(event.currentTarget.checked)} /> Share voice effect settings (no clips or text)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareMixer || canControl} disabled={busy || canControl} onChange={(event) => setShareMixer(event.currentTarget.checked)} /> Share mixer settings (no playback access)</label>
                        {!relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareGarden} disabled={busy} onChange={event => setShareGarden(event.currentTarget.checked)}/> Share current Grow plant and variations</label>}
                        {relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareDj} disabled={busy} onChange={event => setShareDj(event.currentTarget.checked)} /> Share DJ with the IDE (bundled track IDs only)</label>}
                    <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={canDraft} disabled={busy} onChange={(event) => setCanDraft(event.currentTarget.checked)} /> Allow the IDE to propose drafts for my review</label>
                    {relayConfig.prefix && <label className="my-2 flex items-center gap-2"><input data-studio-pairing-share-editor type="checkbox" checked={shareEditor} disabled={busy} onChange={(event) => setShareEditor(event.currentTarget.checked)} /> Share the Code editor text (read-only)</label>}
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
                <>
                <div className="flex flex-wrap items-center gap-2">
                    <span>{paired ? 'IDE paired' : 'One-time code:'}</span>
                    <div className="flex flex-wrap items-center gap-1" aria-label="Granted scopes">
                        {session.scopes.map(scope => (
                            <span key={scope} data-pairing-scope-chip={scope} className="rounded-full border border-[var(--g3d-brass)]/50 bg-black/30 px-2 py-0.5 text-[10px] uppercase tracking-wide text-[var(--g3d-bone)]">{scope}</span>
                        ))}
                    </div>
                    <span className="tabular-nums text-[var(--g3d-sage)]" data-pairing-countdown>{minsLeft} min left{session.relay.prefix ? ' · renews while this tab is open' : ''}</span>
                    {!paired && codeSecsLeft > 0 && <span className="tabular-nums text-[var(--g3d-brass)]" data-pairing-code-countdown>Code: {codeSecsLeft}s</span>}
                    {session.allowControl && (
                        <button type="button" data-pairing-revoke-control className="optical-key optical-key--secondary" disabled={busy} onClick={() => void revokePerformerControl()}>
                            Stop AI
                        </button>
                    )}
                    {session.shareArrangement && <span className="text-[var(--g3d-lichen-text)]">{arrangement ? 'Arrange shared' : 'Arrange too large or unavailable to share'}</span>}
                    {session.shareSsnn && <span className="text-[var(--g3d-lichen-text)]">{ssnn ? 'SSNN settings shared' : 'SSNN settings unavailable to share'}</span>}
                    {session.shareVoice && <span className="text-[var(--g3d-lichen-text)]">{voice ? 'Voice effects shared' : 'Voice settings unavailable to share'}</span>}
                    {session.shareMixer && <span className="text-[var(--g3d-lichen-text)]">{mixer ? 'Mixer settings shared' : 'Mixer settings unavailable to share'}</span>}
                    {session.allowPerform && <span className="text-[var(--g3d-lichen-text)]">Playback control allowed</span>}
                    {session.shareEditor && <span className="text-[var(--g3d-sage)]">Code editor shared</span>}
                    {session.direct && <span>ChatGPT controls this Code workspace</span>}
                    {session.allowEdit && <span className="text-[var(--g3d-sage)]">Approved edits allowed</span>}
                    {session.shareDj && <span className="text-[var(--g3d-lichen-text)]">DJ shared</span>}
                    {session.shareGarden && <span className="text-[var(--g3d-lichen-text)]">Grow shared</span>}
                    {!paired && session.code && <output aria-label="IDE pairing code" className="select-all rounded bg-black/30 px-2 py-1 font-mono text-[var(--g3d-brass)]">{session.code}</output>}
                    {session.relay.prefix && <button type="button" data-pairing-renew className={button} disabled={busy} onClick={() => void renewSessionNow()}>Renew</button>}
                    {session.relay.prefix && <button type="button" data-pairing-new-code className={button} disabled={busy} onClick={() => void reissueCodeForSession()}>New code for this session</button>}
                    <button type="button" className={button} onClick={() => void disconnect()}>Disconnect IDE</button>
                </div>
                {/* Not a `status` role on purpose: the suites read the panel's first status row as its notice. */}
                {ownership && (
                    <p aria-live="polite" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1" data-pairing-controller={ownership.state}>
                        <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${controllerLed[ownership.state]}`} />
                        <span>{controllerOwnershipLabel(ownership)}</span>
                        {trace.pairedAtMs !== null && (
                            <time dateTime={new Date(trace.pairedAtMs).toISOString()} data-pairing-paired-at={trace.pairedAtMs} className="tabular-nums text-[var(--g3d-lichen-text)]">
                                Paired {new Date(trace.pairedAtMs).toLocaleTimeString()}
                            </time>
                        )}
                        {trace.reconnectedAtMs !== null && (
                            <time dateTime={new Date(trace.reconnectedAtMs).toISOString()} data-pairing-reconnected-at={trace.reconnectedAtMs} className="tabular-nums text-[var(--g3d-lichen-text)]">
                                Reconnected {new Date(trace.reconnectedAtMs).toLocaleTimeString()}
                            </time>
                        )}
                    </p>
                )}
                {trace.rejected.length > 0 && (
                    <ol aria-label="Rejected command updates" className="mt-2 max-h-24 space-y-1 overflow-y-auto text-[11px] text-[var(--g3d-rust)]">
                        {trace.rejected.map((entry) => (
                            <li key={`${entry.atMs}:${entry.requestId}`} data-command-update-rejected={entry.requestId} data-command-update-error={entry.errorCode}>
                                <time dateTime={new Date(entry.atMs).toISOString()} className="mr-2 tabular-nums">{new Date(entry.atMs).toLocaleTimeString()}</time>
                                {rejectedUpdateRow(entry)}
                            </li>
                        ))}
                    </ol>
                )}
                </>
            )}
            {pendingPairRequests.length > 0 && (
                <div className="mt-2 space-y-2" aria-label="Incoming IDE connection requests">
                    {pendingPairRequests.map((req) => (
                        <div key={req.requestId} data-ide-pair-request={req.requestId} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--g3d-brass)]/50 bg-black/30 px-2 py-1.5">
                            <span>
                                An IDE asks to connect: <strong data-ide-pair-phrase>{req.phrase}</strong> · {req.scopes.join(', ')}
                            </span>
                            <span className="flex items-center gap-1.5">
                                <button type="button" data-ide-pair-approve className="optical-key optical-key--commit" disabled={busy} onClick={() => void decideIdePairRequest(req, 'approve')}>Approve</button>
                                <button type="button" data-ide-pair-deny className="optical-key optical-key--secondary" disabled={busy} onClick={() => void decideIdePairRequest(req, 'deny')}>Deny</button>
                            </span>
                        </div>
                    ))}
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
                <ol aria-label="Recent remote actions" className="mt-2 max-h-24 space-y-1 overflow-y-auto text-[11px] text-[var(--g3d-lichen-text)]">
                    {remoteActivity.map(entry => (
                        <li key={entry.requestId} data-remote-transport={entry.action} data-remote-result={entry.status} data-remote-reason={entry.status === 'rejected' ? entry.reason : undefined}>
                            <time dateTime={new Date(entry.at).toISOString()} className="mr-2 tabular-nums">{new Date(entry.at).toLocaleTimeString()}</time>
                            {({ start: 'Start playback', stop: 'Stop playback', dj_play: 'Play DJ deck', dj_stop: 'Stop DJ decks', dj_transition: 'Perform DJ transition', cue_arm: 'Arm timed cue', cue_cancel: 'Cancel timed cue', slot_fill: 'Fill co-pilot slot', perform: 'Performer live move', rehearse: 'Rehearse score in memory', take_start: 'Start live take', take_stop: 'Stop live take', take_save_loop: 'Save a safe loop', take_go_back: 'Go back to the safe loop' })[entry.action]} — {entry.status === 'executed' ? 'sent to transport' : activityReasons[entry.reason]}
                        </li>
                    ))}
                </ol>
            )}
        </details>
    );
}
