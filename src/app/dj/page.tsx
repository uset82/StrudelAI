'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { MessageSquare, Play, Square } from 'lucide-react';
import { DJMixerView } from '@/components/DJMixerView';
import { GROOVE_ICON, GrooveMark, StudioChatDock, toStudioChatMessage, useStudioDjChat, type StudioChatPreview } from '@/components/StudioChatDock';
import { StudioDraftPanel } from '@/components/StudioDraftPanel';
import type { DJSetProposal } from '@/components/DJSetDraftPanel';
import { useSonicSocket } from '@/hooks/useSonicSocket';
import { useSsnnPresetDraft } from '@/hooks/useSsnnPresetDraft';
import { DEFAULT_DJ_SET, parseDjLocalAction, type DjLocalActions } from '@/lib/studio/djChat';
import { buildStudioDjSetPlan, listStudioDjTracks } from '@/lib/studio/djSetPlan';
import { describeDjDownloadCatalog, isDjDownloadCatalogRequest } from '@/lib/dj/downloadCatalog';
import { studioViewSchema } from '@/lib/studio/viewLink';
import styles from '@/components/StudioChatDock.module.css';
import '@/components/workstation.css';

const preference = 'strudelai.dj.assistant';
const widthKey = 'strudelai.dj.assistantWidth';
const clampWidth = (width: number) => Math.max(340, Math.min(640, width));

export default function DJPage() {
    const actions = useRef<DjLocalActions | null>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const variationStartedPlayback = useRef(false);
    const [open, setOpen] = useState(false);
    const [overlay, setOverlay] = useState(false);
    const [width, setWidth] = useState(360);
    const [draft, setDraft] = useState('');
    const [setProposal, setSetProposal] = useState<DJSetProposal | null>(null);
    const resize = useRef<{ start: number; width: number } | null>(null);
    const ssnn = useSsnnPresetDraft();
    const session = useSonicSocket({ readSsnn: ssnn.readState, receiveSsnn: ssnn.applyIncoming });
    const { logLocalExchange } = session;
    const dj = useStudioDjChat(actions, logLocalExchange);
    const messages = useMemo(() => session.messages.map(toStudioChatMessage).filter(message => message !== null).slice(-80), [session.messages]);
    useEffect(() => {
        const compact = window.matchMedia('(max-width: 1099px)');
        const wide = window.matchMedia('(min-width: 1200px)');
        const update = () => {
            setOverlay(compact.matches);
            let saved: string | null = null;
            try {
                saved = localStorage.getItem(preference);
                const storedWidth = localStorage.getItem(widthKey);
                if (storedWidth && Number.isFinite(Number(storedWidth))) setWidth(clampWidth(Number(storedWidth)));
            } catch { /* Private browsing can disable storage. */ }
            setOpen(!compact.matches && (saved === null ? wide.matches : saved === 'true'));
        };
        update(); compact.addEventListener('change', update); wide.addEventListener('change', update);
        return () => { compact.removeEventListener('change', update); wide.removeEventListener('change', update); };
    }, []);
    const changeOpen = useCallback((next: boolean) => {
        setOpen(next);
        if (!overlay) { try { localStorage.setItem(preference, String(next)); } catch { /* Storage is optional. */ } }
        if (!next) requestAnimationFrame(() => trigger.current?.focus());
    }, [overlay]);
    useEffect(() => {
        if (!open || !overlay) return;
        panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
        const handle = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); changeOpen(false); return; }
            if (event.key !== 'Tab') return;
            const targets = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, select, summary, a[href], audio[controls], [tabindex="0"]') ?? []).filter(el => el.getClientRects().length);
            if (!targets.length) return;
            const first = targets[0], last = targets[targets.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        };
        document.addEventListener('keydown', handle);
        return () => document.removeEventListener('keydown', handle);
    }, [open, overlay, changeOpen]);
    const saveWidth = (value: number) => {
        const next = clampWidth(value);
        setWidth(next);
        try { localStorage.setItem(widthKey, String(next)); } catch { /* Storage is optional. */ }
    };
    const notice = useCallback((message: string) => logLocalExchange(null, 'DJ: ' + message), [logLocalExchange]);
    const send = (text: string) => {
        if (dj.handleSmartCommand(text)) return;
        if (/^\/view(?:\s|$)/i.test(text)) {
            const view = studioViewSchema.safeParse(text.slice(5).trim().toLowerCase());
            if (view.success) window.location.assign('/#studio=' + view.data);
            else logLocalExchange(text, 'Choose arrange, code, dj, voice, garden, ssnn or hub.');
            return;
        }
        if (isDjDownloadCatalogRequest(text)) {
            const names = describeDjDownloadCatalog().tracks.map(track => track.title);
            logLocalExchange(text, 'DJ: ' + names.join(', ') + '. Open Find downloadable music in the mixer to choose a recording.');
            return;
        }
        const demo = /^load the bundled demo dj set into decks a and b\.?$/i.test(text);
        if (!demo && !/^\/dj(?:\s|$)/i.test(text)) { void session.sendCommand(text); return; }
        const command = demo ? 'load demo' : text.slice(3).trim();
        const action = parseDjLocalAction(command);
        let reply: string;
        if (action) reply = actions.current?.run(action) ?? 'The decks are starting. Try again.';
        else if (/^list$/i.test(command)) reply = listStudioDjTracks().map(track => `${track.title} · ${track.bpm} BPM`).join(', ') + '. Type /dj load demo to review the set.';
        else {
            try {
                if (command.length > 4096) throw new Error();
                const candidate: unknown = /^(load|prepare) (demo|a\/b)$/i.test(command) ? DEFAULT_DJ_SET : JSON.parse(command);
                const result = buildStudioDjSetPlan(candidate && typeof candidate === 'object' ? { version: 1, ...candidate } : candidate);
                if (result.ok) {
                    setSetProposal({ id: crypto.randomUUID(), plan: result.plan });
                    reply = `Review ${result.tracks.A.title} on Deck A and ${result.tracks.B.title} on Deck B under DJ set drafts.`;
                } else reply = result.message;
            } catch { reply = 'Use /dj grids for deck status, /dj list for recordings, or /dj load demo to stage a set.'; }
        }
        logLocalExchange(text, 'DJ: ' + reply);
    };
    const endVariationPlayback = () => {
        if (variationStartedPlayback.current) session.setLocalTransport('stop');
        variationStartedPlayback.current = false;
    };
    const variation: StudioChatPreview | null = session.variation ? {
        label: 'Strudel variation', listening: session.variation === 'auditioning',
        onListen: session.variation === 'auditioning' ? () => { session.revertVariation(); endVariationPlayback(); } : async () => {
            if (!session.isTransportAudioUnlocked() && !await session.startSession()) return;
            session.auditionVariation();
            if (!session.state?.isPlaying) { variationStartedPlayback.current = true; session.setLocalTransport('start'); }
        },
        onApply: session.variation === 'auditioning' ? () => { session.keepVariation(); endVariationPlayback(); } : undefined,
        onDiscard: () => {
            if (session.variation === 'auditioning') session.revertVariation();
            endVariationPlayback();
            session.discardVariation();
        },
    } : null;
    const chat = <StudioChatDock mode="dj" messages={messages} djActions={actions} draft={draft} onDraftChange={setDraft} onSend={send}
        onClose={() => changeOpen(false)} inputId={overlay ? 'mobile-command-input' : 'command-input'} inputRef={input} busy={session.isThinking}
        preview={dj.preview ?? variation}>
        {session.state && Object.values(session.state.tracks).some(track => track.pattern) && <button type="button" className={styles.previewSession}
            onClick={() => session.setLocalTransport(session.state?.isPlaying ? 'stop' : 'start')}>{session.state.isPlaying ? <Square/> : <Play/>}{session.state.isPlaying ? 'Stop session preview' : 'Play session preview'}</button>}
        <StudioDraftPanel placement="chat" project={session.studioProject} feedback={session.studioFeedback} auditioning={session.studioAuditioning}
            onOpen={session.openStudioDraft} onEdit={session.setStudioDraftSource} onAction={session.controlStudioDraft} onImport={session.importStudioDraft}/>
    </StudioChatDock>;
    return <main className={`dj-standalone ${styles.standalone}`} style={{ '--dj-chat-width': width + 'px' } as CSSProperties}>
        <link rel="icon" href={GROOVE_ICON}/>
        <header className={`dj-standalone-bar ${styles.standaloneHeader}`} inert={open && overlay}>
            <GrooveMark size={25}/><h1>DJ Mixer</h1><Link href="/#studio=dj">Open in workstation</Link>
            <button ref={trigger} className={styles.trigger} aria-label="Studio assistant" aria-expanded={open} aria-controls={open ? 'dj-chat-panel' : undefined}
                onClick={() => changeOpen(!open)}><MessageSquare/>Chat</button>
        </header>
        <div className={styles.layout}>
            <div className={styles.decks} inert={open && overlay}><DJMixerView bpm={128} ownsClock actionsRef={actions}
                transitionProposal={session.transitionProposal} djSetProposal={setProposal} onDjNotice={notice}
                onDismissDjSet={id => setSetProposal(prev => prev?.id === id ? null : prev)}/></div>
            {open && !overlay && <>
                <div className={styles.separator} role="separator" aria-label="Resize Strudel chat" aria-orientation="vertical"
                    aria-valuemin={340} aria-valuemax={640} aria-valuenow={width} tabIndex={0}
                    onPointerDown={e => { resize.current = { start: e.clientX, width }; e.currentTarget.setPointerCapture(e.pointerId); }}
                    onPointerMove={e => { if (resize.current) setWidth(clampWidth(resize.current.width + resize.current.start - e.clientX)); }}
                    onPointerUp={e => { if (resize.current) saveWidth(resize.current.width + resize.current.start - e.clientX); resize.current = null; }}
                    onLostPointerCapture={() => { resize.current = null; }}
                    onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); saveWidth(width + (e.key === 'ArrowLeft' ? 16 : -16)); } }}/>
                <aside className={styles.standaloneDock} id="dj-chat-panel" aria-label="Studio assistant">{chat}</aside>
            </>}
        </div>
        {open && overlay && <div className={styles.overlay} onMouseDown={e => { if (e.currentTarget === e.target) changeOpen(false); }}>
            <div ref={panel} id="dj-chat-panel" className={styles.sheet} role="dialog" aria-modal="true" aria-label="Studio assistant">{chat}</div>
        </div>}
    </main>;
}
