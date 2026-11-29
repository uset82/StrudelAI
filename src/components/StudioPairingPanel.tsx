'use client';

import { useEffect, useRef, useState } from 'react';
import { STUDIO_TRACKS, type StudioProject } from '@/lib/studio/commands';
import { arrangementPlanSchema, type StudioArrangementSnapshot } from '@/lib/studio/arrangementPlan';
import { ssnnPresetPlanSchema, type StudioSsnnSnapshot } from '@/lib/studio/ssnnPlan';
import { voicePresetPlanSchema, type StudioVoiceSnapshot } from '@/lib/studio/voicePlan';
import { mixerPlanSchema, type StudioMixerSnapshot } from '@/lib/studio/mixerPlan';
import { canStartBrowserPairing, discoverHostedPairing, resolveBrowserPairingRelay, type BrowserPairingRelay } from '@/lib/studio/browser-pairing-relay';
import type { HostedPairingStatus } from '@/lib/studio/discovery';
import type { StudioPairedArrangementDraft, StudioPairedMixerEdit, StudioPairedSsnnPreset, StudioPairedVoicePreset, StudioPairingAck, StudioPairingDraft, StudioPairingPending } from '@/lib/studio/browser-pairing-types';

const development = process.env.NODE_ENV === 'development';
const qaPairingOrigin = process.env.NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN;
const button = 'rounded border border-white/15 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-300/60 disabled:opacity-40';
type Snapshot = Pick<StudioProject, 'tracks' | 'revision'> & { arrangement?: StudioArrangementSnapshot; ssnn?: StudioSsnnSnapshot; voice?: StudioVoiceSnapshot; mixer?: StudioMixerSnapshot };
type OwnerCredentials = { sessionId: string; code: string; ownerToken: string; expiresAt: number; pairExpiresAt: number };
type OwnerSession = OwnerCredentials & { relay: BrowserPairingRelay; allowDraft: boolean; shareArrangement: boolean; shareSsnn: boolean; shareVoice: boolean; shareMixer: boolean };
type SyncReply = { pending: StudioPairingPending | null; paired: boolean };
type RequestOptions = { token?: string; signal?: AbortSignal; keepalive?: boolean };

const getSnapshot = (relay: BrowserPairingRelay, { tracks, revision }: StudioProject, arrangement?: StudioArrangementSnapshot, ssnn?: StudioSsnnSnapshot, voice?: StudioVoiceSnapshot, mixer?: StudioMixerSnapshot): Snapshot => ({
    tracks, revision, ...(!relay.prefix ? {
        ...(arrangement ? { arrangement } : {}), ...(ssnn ? { ssnn } : {}), ...(voice ? { voice } : {}), ...(mixer ? { mixer } : {}),
    } : {}),
});
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);

function isDraft(value: unknown): value is StudioPairingDraft {
    if (!value || typeof value !== 'object') return false;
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

async function relay<T>(config: BrowserPairingRelay, path: string, body: object, { token, signal, keepalive }: RequestOptions = {}): Promise<T> {
    const response = await fetch(`${config.origin}${config.prefix}${path}`, {
        method: 'POST', mode: config.origin ? 'cors' : 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', signal, keepalive,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const payload = await response.json() as { ok: true; result: T } | { ok: false; error: { message: string } };
    if (!response.ok || !payload.ok) throw new Error('The Studio pairing service refused this request.');
    return payload.result;
}

function ownerPath(session: OwnerSession, operation: 'revoke' | 'sync') {
    return `/v1/owner/${encodeURIComponent(session.sessionId)}/${operation}`;
}

export function StudioPairingPanel({ project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer }: {
    project: StudioProject;
    stageDraft: (draft: StudioPairingDraft) => StudioPairingAck;
    arrangement?: StudioArrangementSnapshot;
    stagePairedArrangement: (draft: StudioPairedArrangementDraft) => StudioPairingAck;
    ssnn?: StudioSsnnSnapshot;
    stagePairedSsnn: (draft: StudioPairedSsnnPreset) => StudioPairingAck;
    voice?: StudioVoiceSnapshot;
    stagePairedVoice: (draft: StudioPairedVoicePreset) => StudioPairingAck;
    mixer?: StudioMixerSnapshot;
    stagePairedMixer: (draft: StudioPairedMixerEdit) => StudioPairingAck;
}) {
    const [hostedPairing, setHostedPairing] = useState<HostedPairingStatus | null>(null);
    const [canDraft, setCanDraft] = useState(false);
    const [shareArrangement, setShareArrangement] = useState(false);
    const [shareSsnn, setShareSsnn] = useState(false);
    const [shareVoice, setShareVoice] = useState(false);
    const [shareMixer, setShareMixer] = useState(false);
    const [session, setSession] = useState<OwnerSession | null>(null);
    const [busy, setBusy] = useState(false);
    const [paired, setPaired] = useState(false);
    const [notice, setNotice] = useState('');
    const currentSession = useRef<OwnerSession | null>(null);
    const startup = useRef<AbortController | null>(null);
    const currentProps = useRef({ project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer });
    const relayConfig = session?.relay ?? resolveBrowserPairingRelay(development, qaPairingOrigin, hostedPairing ?? 'disabled');
    const sameOriginHosted = relayConfig.origin === '';

    useEffect(() => {
        const controller = new AbortController();
        void discoverHostedPairing(AbortSignal.any([controller.signal, AbortSignal.timeout(3000)])).then(status => {
            if (!controller.signal.aborted) setHostedPairing(status);
        });
        return () => controller.abort();
    }, []);

    useEffect(() => { currentProps.current = { project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer }; },
        [project, stageDraft, arrangement, stagePairedArrangement, ssnn, stagePairedSsnn, voice, stagePairedVoice, mixer, stagePairedMixer]);

    useEffect(() => () => {
        startup.current?.abort();
        const active = currentSession.current;
        if (active) void relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, keepalive: true }).catch(() => {});
        currentSession.current = null;
    }, []);

    useEffect(() => {
        if (!session) return;
        const controller = new AbortController();
        let timer: number | undefined;
        let ack: StudioPairingAck | undefined;
        let lastAck: StudioPairingAck | undefined;
        let wasPaired = false;
        let retryDelay = 750;
        const poll = async () => {
            if (controller.signal.aborted || currentSession.current !== session) return;
            try {
                const now = Date.now();
                if (now >= session.expiresAt) {
                    currentSession.current = null;
                    setSession(null);
                    setPaired(false);
                    setNotice('The IDE pairing expired. Start a new one to reconnect.');
                    return;
                }
                if (now >= session.pairExpiresAt && !wasPaired) {
                    setNotice('If this code has not been redeemed, disconnect and create a fresh one.');
                }
                const result = await relay<SyncReply>(session.relay, ownerPath(session, 'sync'), {
                    snapshot: getSnapshot(session.relay, currentProps.current.project, session.shareArrangement ? currentProps.current.arrangement : undefined,
                        session.shareSsnn ? currentProps.current.ssnn : undefined, session.shareVoice ? currentProps.current.voice : undefined,
                        session.shareMixer ? currentProps.current.mixer : undefined), ...(ack ? { ack } : {}),
                }, { token: session.ownerToken, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
                if (controller.signal.aborted || currentSession.current !== session) return;
                retryDelay = 750;
                ack = undefined;
                setPaired(result.paired === true);
                wasPaired ||= result.paired === true;
                if (result.pending && (isArrangementDraft(result.pending) || isSsnnDraft(result.pending) || isVoiceDraft(result.pending) || isMixerDraft(result.pending) || isDraft(result.pending))) {
                    const draft = result.pending;
                    const reject = (reason: string): StudioPairingAck => ({ requestId: draft.requestId, status: 'rejected', reason });
                    let location = 'Track drafts';
                    const route = () => {
                        if (!('kind' in draft)) return currentProps.current.stageDraft(draft);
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
                if (controller.signal.aborted || currentSession.current !== session) return;
                setPaired(false);
                const service = session.relay.origin ? 'The local bridge' : 'The Studio pairing service';
                setNotice(error instanceof TypeError ? `${service} is unreachable. Waiting to reconnect.` : `${service} did not accept this session. Disconnect and try again.`);
                retryDelay = Math.min(6000, Math.max(1500, retryDelay * 2));
            }
            if (!controller.signal.aborted && currentSession.current === session) timer = window.setTimeout(() => void poll(), retryDelay);
        };
        void poll();
        return () => {
            controller.abort();
            window.clearTimeout(timer);
        };
    }, [session]);

    const start = async () => {
        if (startup.current || currentSession.current || hostedPairing === null) return;
        if (!canStartBrowserPairing(window.location, relayConfig)) {
            setNotice(sameOriginHosted ? 'Studio pairing requires HTTPS, or HTTP on this device. Use a snapshot instead.' : 'Live pairing works only with a locally running copy of the Studio. Use a snapshot on this site.');
            return;
        }
        setBusy(true);
        const controller = new AbortController();
        startup.current = controller;
        try {
            const result = await relay<OwnerCredentials>(relayConfig, '/v1/pair/start', {
                scopes: canDraft ? ['read', 'draft'] : ['read'],
                snapshot: getSnapshot(relayConfig, currentProps.current.project, shareArrangement ? currentProps.current.arrangement : undefined, shareSsnn ? currentProps.current.ssnn : undefined,
                    shareVoice ? currentProps.current.voice : undefined, shareMixer ? currentProps.current.mixer : undefined),
            }, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
            if (controller.signal.aborted) return;
            if (!safeId(result.sessionId) || !safeId(result.ownerToken) || typeof result.code !== 'string' || result.code.length > 30
                || !Number.isFinite(result.expiresAt) || !Number.isFinite(result.pairExpiresAt)) {
                throw new Error('Invalid Studio pairing response.');
            }
            const shareExtra = !relayConfig.prefix;
            const active = {
                ...result, relay: relayConfig, allowDraft: canDraft, shareArrangement: shareExtra && shareArrangement,
                shareSsnn: shareExtra && shareSsnn, shareVoice: shareExtra && shareVoice, shareMixer: shareExtra && shareMixer,
            };
            currentSession.current = active;
            setSession(active);
            setPaired(false);
            setNotice('Enter the one-time code in your IDE client.');
        } catch (error) {
            if (!controller.signal.aborted) setNotice(sameOriginHosted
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
        currentSession.current = null;
        setSession(null);
        setPaired(false);
        setBusy(true);
        try {
            await relay(active.relay, ownerPath(active, 'revoke'), {}, { token: active.ownerToken, signal: AbortSignal.timeout(3000) });
            setNotice('The IDE pairing was revoked.');
        } catch {
            setNotice(active.relay.origin ? 'Stopped sending this tab’s state. The bridge expires idle access; stop it to revoke access immediately.' : 'Stopped sending this tab’s state. The server expires idle access.');
        } finally { setBusy(false); }
    };

    return (
        <details data-studio-pairing-panel className="shrink-0 border-b border-white/10 px-3 py-2 text-xs text-slate-300">
            <summary className="cursor-pointer font-medium text-slate-100">{sameOriginHosted ? 'Connect an IDE to Studio' : 'Connect an IDE locally'}</summary>
            <p className="my-2 max-w-lg text-slate-400">Share this tab’s five track sources and revision with {sameOriginHosted ? 'an IDE client you choose through this Studio’s server' : 'a local client you choose'}. The client cannot apply a draft, start playback, or access your files or microphone.</p>
            {!session ? (
                <>
                    {!relayConfig.prefix && <>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareArrangement} disabled={busy} onChange={(event) => setShareArrangement(event.currentTarget.checked)} /> Share arrangement lanes, clips and markers (no clip code)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareSsnn} disabled={busy} onChange={(event) => setShareSsnn(event.currentTarget.checked)} /> Share SSNN preset settings (no run or listening status)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareVoice} disabled={busy} onChange={(event) => setShareVoice(event.currentTarget.checked)} /> Share voice effect settings (no clips or text)</label>
                        <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={shareMixer} disabled={busy} onChange={(event) => setShareMixer(event.currentTarget.checked)} /> Share mixer settings (no playback access)</label>
                    </>}
                    <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={canDraft} disabled={busy} onChange={(event) => setCanDraft(event.currentTarget.checked)} /> Allow the IDE to propose drafts for my review</label>
                    <button type="button" className={button} disabled={busy || hostedPairing === null} onClick={() => void start()}>Create pairing code</button>
                </>
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    <span>{paired ? 'IDE paired' : 'One-time code:'}</span>
                    {session.shareArrangement && <span className="text-slate-400">{arrangement ? 'Arrange shared' : 'Arrange too large or unavailable to share'}</span>}
                    {session.shareSsnn && <span className="text-slate-400">{ssnn ? 'SSNN settings shared' : 'SSNN settings unavailable to share'}</span>}
                    {session.shareVoice && <span className="text-slate-400">{voice ? 'Voice effects shared' : 'Voice settings unavailable to share'}</span>}
                    {session.shareMixer && <span className="text-slate-400">{mixer ? 'Mixer settings shared' : 'Mixer settings unavailable to share'}</span>}
                    {!paired && <output aria-label="IDE pairing code" className="select-all rounded bg-black/30 px-2 py-1 font-mono text-cyan-200">{session.code}</output>}
                    <button type="button" className={button} onClick={() => void disconnect()}>Disconnect IDE</button>
                </div>
            )}
            {notice && <p role="status" className="mt-2">{notice}</p>}
        </details>
    );
}
