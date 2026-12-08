'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AudioLines, Guitar, Layers, UserRound, Check, CornerDownRight, Disc3, Headphones, MessageSquare, Mic, MoreHorizontal, Play, Send, Square, X } from 'lucide-react';
import { STUDIO_QUICK_PROMPTS } from '@/lib/dj/djQuickPrompts';
import { chatTransport } from '@/lib/agent/requestIntent';
import { dispatchDjSmartAction, parseDjSmartActions, type DjLocalActions } from '@/lib/studio/djChat';
import { transitionPreview, type DjSmartAction } from '@/lib/studio/djSmartMixPlan';
import type { DjView } from '@/lib/studio/browser-dj-session';
import type { StudioChatDockExtensionProps } from './studioChromeTypes';
import styles from './StudioChatDock.module.css';

const GROOVE_PATH = 'M82 17H44C24 17 13 27 13 41s11 23 29 23h13c8 0 12 4 12 9s-4 9-13 9H21 M77 32H43c-9 0-15 3-15 10s6 10 15 10h12c18 0 28 9 28 22S71 96 53 96H16';
export const GROOVE_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 112"><rect width="100" height="112" rx="16" fill="#1d2b23"/><path d="' + GROOVE_PATH + '" fill="none" stroke="#efac54" stroke-width="8" stroke-linecap="round"/></svg>');
export function GrooveMark({ size }: { size: number }) {
    return <svg width={size} height={size} viewBox="0 0 100 112" fill="none" aria-hidden="true" className="wb-groove-mark">
        <path d={GROOVE_PATH} stroke="currentColor" strokeWidth="8" strokeLinecap="round"/>
    </svg>;
}

export type StudioChatMessage = {
    role: 'user' | 'assistant' | 'dj' | 'system' | 'error';
    label: string;
    body: string;
};

export function toStudioChatMessage(line: string): StudioChatMessage | null {
    const text = line.trim();
    if (!text) return null;
    if (/^(?:Aether: |AI: )?DJ:/.test(text)) return { role: 'dj', label: 'DJ action', body: text.replace(/^(?:Aether: |AI: )?DJ:\s*/, '') };
    if (text.startsWith('You:')) return { role: 'user', label: 'You', body: text.slice(4).trim() };
    if (/^(AI Thought|AI|Aether):/.test(text)) return { role: 'assistant', label: 'StrudelAI', body: text.replace(/^[^:]+:\s*/, '') };
    if (/^(Error|Syntax error|Error persists):/.test(text)) return { role: 'error', label: 'Error', body: text.replace(/^[^:]+:\s*/, '') };
    if (text.startsWith('Fixed code:')) return { role: 'assistant', label: 'Correction', body: text.slice(11).trim() };
    const body = text.replace(/^System:\s*/, '');
    if (/^(Reconnecting|Connected|Disconnected|WebSocket unavailable|Engine applied)/.test(body)) return null;
    return { role: 'system', label: 'Status', body };
}

export type StudioChatPreview = {
    label: string;
    detail?: string;
    audioUrl?: string;
    peakDbfs?: number | null;
    listening?: boolean;
    reviewOnly?: boolean;
    onListen?: () => void;
    playAudio?: (onEnded: () => void) => Promise<{ ok: boolean; message: string }>;
    stopAudio?: () => void;
    onApply?: () => void;
    onApproveForIde?: () => void;
    onDiscard?: () => void;
    applyLabel?: string;
};

type DjPort = RefObject<DjLocalActions | null>;
type LogExchange = (message: string | null, reply: string) => void;
type SmartTransition = Extract<DjSmartAction, { type: 'dj_smart_transition' }>;
type ListenAction = Extract<DjSmartAction, { type: 'dj_listen_preview' }>;
type Review = { listen: ListenAction; transition?: SmartTransition; assets: string; detail: string; audioUrl?: string; wavBlob?: Blob; peakDbfs?: number | null; pending: boolean };
type EditReview = { action: Exclude<DjSmartAction, ListenAction | SmartTransition>; assets: string; detail: string; pending: boolean };
type IdeStyleReview = {
    styleReviewId(action: SmartTransition): string | undefined;
    approveStyle(requestId: string, action: SmartTransition): boolean;
};
// The pairing port deliberately hides local files and synthetic decks. The local monitor
// can still mirror the mixer's accessible platters without publishing their contents.
function platterDisplay(deck: 'A' | 'B') {
    const panel = document.querySelector<HTMLElement>(`[role="region"][data-deck="${deck}"]`);
    const platter = panel?.querySelector<HTMLElement>(`[aria-label="${deck} platter"]`);
    const label = platter?.textContent ?? '';
    const bpm = /BPM\s*(\d+(?:\.\d+)?)/i.exec(label)?.[1];
    const name = panel?.querySelector<HTMLElement>('.truncate')?.textContent ?? '';
    return { name, bpm: bpm ? Number(bpm) : null, playing: platter?.getAttribute('aria-pressed') };
}
const deckSources = (port: DjLocalActions) => {
    const { decks } = port.view();
    return JSON.stringify([decks.A.assetId ?? platterDisplay('A').name, decks.B.assetId ?? platterDisplay('B').name]);
};

/** Shared by both DJ surfaces. Only an explicit confirmation can perform a staged mix. */
export function useStudioDjChat(actions: DjPort, log: LogExchange, active = true, pairedDj?: RefObject<IdeStyleReview | null>) {
    const [review, setReview] = useState<Review | null>(null);
    const [edit, setEdit] = useState<EditReview | null>(null);
    const ticket = useRef(0);
    const invalidate = useCallback(() => ++ticket.current, []);
    const clearPreview = useCallback(() => { ticket.current++; setReview(null); setEdit(null); }, []);
    const stopAudio = useCallback(() => actions.current?.stopPreview?.(), [actions]);
    useEffect(() => {
        const cleanup = !active ? window.setTimeout(clearPreview, 0) : undefined;
        return () => { window.clearTimeout(cleanup); invalidate(); };
    }, [active, clearPreview, invalidate]);
    useEffect(() => {
        const url = review?.audioUrl;
        return () => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); };
    }, [review?.audioUrl]);

    const listen = useCallback(async (staged: Review, prompt: string | null = null) => {
        const port = actions.current;
        if (!port || deckSources(port) !== staged.assets) {
            clearPreview();
            log(prompt, 'DJ: The deck selection changed. Stage the preview again.');
            return;
        }
        const id = ++ticket.current;
        setReview({ ...staged, pending: true, audioUrl: undefined, detail: 'Preparing monitor audio…' });
        try {
            const result = await dispatchDjSmartAction(port, staged.listen);
            if (ticket.current !== id || !actions.current || deckSources(actions.current) !== staged.assets) {
                if (result.audioUrl?.startsWith('blob:')) URL.revokeObjectURL(result.audioUrl);
                if (ticket.current === id) clearPreview();
                return;
            }
            setReview({ ...staged, pending: false, detail: result.message, audioUrl: result.audioUrl, wavBlob: result.wavBlob, peakDbfs: result.peakDbfs });
            log(prompt, 'DJ: ' + result.message);
        } catch {
            if (ticket.current !== id) return;
            const detail = 'The monitor could not prepare this audio. Check the loaded decks and retry.';
            setReview({ ...staged, pending: false, detail });
            log(prompt, 'DJ: ' + detail);
        }
    }, [actions, clearPreview, log]);

    const handleSmartCommand = useCallback((text: string): boolean => {
        const commands = active ? parseDjSmartActions(text) : null;
        if (!commands?.length) {
            if (active && /^\/dj\s+(stop|load|deck|edit|grid|perform)(?:\s|$)/i.test(text.trim())) clearPreview();
            return false;
        }
        const port = actions.current;
        if (!port) { log(text, 'DJ: Open the DJ mixer to use its decks.'); return true; }
        clearPreview();
        const sequence = ticket.current;
        void (async () => {
            const replies: string[] = [];
            for (const action of commands) {
                if (ticket.current !== sequence) return;
                if (action.type === 'dj_smart_transition' || action.type === 'dj_listen_preview') {
                    const monitor = action.type === 'dj_listen_preview' ? action : transitionPreview(action);
                    const transition: SmartTransition | undefined = action.type === 'dj_smart_transition' ? action :
                        monitor.target === 'transition' && monitor.bars !== 2 ? { type: 'dj_smart_transition', from: monitor.from ?? 'A', bars: monitor.bars, style: monitor.style } : undefined;
                    const staged = { listen: monitor, transition, assets: deckSources(port), detail: 'Ready for an independent monitor preview.', pending: false };
                    if (action.type === 'dj_listen_preview') await listen(staged, text);
                    else {
                        setReview(staged);
                        replies.push('Mix staged. Listen to the preview or select Perform mix.');
                        log(text, 'DJ: ' + replies.join(' '));
                    }
                    return;
                }
                if (/^\/dj\s+review\s+/i.test(text.trim())) {
                    const detail = Object.entries(action).filter(([name]) => name !== 'type' && name !== 'deck')
                        .map(([name, value]) => name + ' ' + value).join(' · ');
                    setEdit({ action, assets: deckSources(port), detail, pending: false });
                    log(text, 'DJ: Deck ' + action.deck + ' edit staged for review.');
                    return;
                }
                const result = await dispatchDjSmartAction(port, action);
                replies.push(result.message);
                if (!result.ok) break;
            }
            if (ticket.current === sequence) log(text, 'DJ: ' + replies.join(' '));
        })().catch(() => { if (ticket.current === sequence) log(text, 'DJ: The deck command could not finish. Check the mixer and retry.'); });
        return true;
    }, [actions, active, clearPreview, listen, log]);

    const perform = async () => {
        const port = actions.current;
        const current = edit ?? review;
        const action = edit?.action ?? review?.transition;
        if (!port || !current || !action) return;
        if (deckSources(port) !== current.assets) {
            clearPreview(); log(null, 'DJ: The deck selection changed. Stage the mix again.'); return;
        }
        const id = ++ticket.current;
        if (edit) setEdit({ ...edit, pending: true });
        else if (review) setReview({ ...review, pending: true });
        const failed = (detail: string) => {
            if (edit) setEdit({ ...edit, pending: false, detail });
            else if (review) setReview({ ...review, pending: false, detail });
        };
        try {
            const result = await dispatchDjSmartAction(port, action);
            if (id !== ticket.current) return;
            log(null, 'DJ: ' + result.message);
            if (result.ok) clearPreview();
            else failed(result.message);
        } catch {
            if (id === ticket.current) failed('The mixer could not complete this action. Check the decks and retry.');
        }
    };
    const proposal = review?.transition;
    const pairedRequest = active && proposal ? pairedDj?.current?.styleReviewId(proposal) : undefined;
    const approveForIde = pairedRequest && proposal ? () => {
        const port = actions.current;
        const ok = port && review && deckSources(port) === review.assets && pairedDj?.current?.approveStyle(pairedRequest, proposal);
        log(null, ok ? 'DJ: This transition is approved for the paired IDE. The decks are unchanged.' : 'DJ: The approved deck set changed. Review the paired request again.');
    } : undefined;
    const preview: StudioChatPreview | null = !active ? null : edit ? {
        label: 'Deck ' + edit.action.deck + ' · edit review', detail: edit.detail, onDiscard: clearPreview,
        onApply: edit.pending ? undefined : () => { void perform(); }, applyLabel: 'Apply deck edit', reviewOnly: true,
    } : !review ? null : {
        label: review.listen.target === 'transition'
            ? `${review.transition?.bars ?? review.listen.bars}-bar ${review.listen.style.replaceAll('_', ' ')} · ${review.listen.from ?? 'A'} → ${review.listen.from === 'B' ? 'A' : 'B'}`
            : `Deck ${review.listen.target} · ${review.listen.bars} bars`,
        detail: review.detail, audioUrl: review.audioUrl, peakDbfs: review.peakDbfs,
        playAudio: review.audioUrl ? async onEnded => {
            const port = actions.current;
            if (!port || deckSources(port) !== review.assets) {
                return { ok: false, message: 'The decks changed. Prepare a new preview.' };
            }
            return review.wavBlob && port.playPreview
                ? port.playPreview(review.wavBlob, onEnded)
                : { ok: false, message: 'Preview playback is unavailable. Prepare it again.' };
        } : undefined,
        stopAudio,
        onListen: review.pending ? undefined : () => { void listen(review); },
        onApply: review.transition && !review.pending ? () => { void perform(); } : undefined,
        onApproveForIde: review.pending ? undefined : approveForIde,
        applyLabel: 'Perform mix', onDiscard: clearPreview,
    };
    return { preview, handleSmartCommand, clearPreview };
}

type SpeechSession = {
    lang: string; continuous: boolean; interimResults: boolean;
    start(): void; stop(): void; abort(): void;
    onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
    onend: (() => void) | null;
    onerror: ((event: { error: string }) => void) | null;
};
type DockProps = {
    mode: 'dj' | 'strudel';
    messages: StudioChatMessage[];
    bpm?: number;
    scale?: string;
    djActions?: DjPort;
    draft: string;
    onDraftChange: (text: string) => void;
    onSend: (text: string) => boolean | void;
    onClose: () => void;
    inputRef?: RefObject<HTMLInputElement | null>;
    inputId?: string;
    busy?: boolean;
    error?: string | null;
    preview?: StudioChatPreview | null;
    /** Arrange/rhythm result card, owned by SonicInterface. */
    arrangeCard?: ReactNode;
    children?: ReactNode;
} & StudioChatDockExtensionProps;

function Monitor({ preview }: { preview: StudioChatPreview }) {
    const audio = useRef<HTMLAudioElement>(null);
    const playTicket = useRef(0);
    const [playing, setPlaying] = useState(false);
    const [outputStatus, setOutputStatus] = useState('');
    const stopAudio = preview.stopAudio;
    const stop = () => {
        playTicket.current++;
        stopAudio?.();
        audio.current?.pause();
        setPlaying(false);
    };
    useEffect(() => () => {
        playTicket.current++;
        stopAudio?.();
    }, [stopAudio]);
    const play = async () => {
        if (!preview.playAudio) return;
        if (playing) { stop(); return; }
        const id = ++playTicket.current;
        setPlaying(true);
        setOutputStatus('');
        const result = await preview.playAudio(() => {
            if (playTicket.current === id) setPlaying(false);
        }).catch(() => ({ ok: false, message: 'The selected output could not play the preview.' }));
        if (playTicket.current !== id) return;
        if (!result.ok) setPlaying(false);
        setOutputStatus(result.message);
    };
    const peak = typeof preview.peakDbfs === 'number' && Number.isFinite(preview.peakDbfs) ? preview.peakDbfs.toFixed(1) : '—';
    return <section className={styles.monitor} aria-label={preview.reviewOnly ? 'Deck edit review' : 'Listen First'} data-dj-preview={preview.playAudio ? preview.audioUrl : undefined}>
        <div className={styles.monitorHeading}>{preview.reviewOnly ? <><Disc3/>Deck edit</> : <><Headphones aria-hidden="true"/>Listen First <span>{peak} dBFS</span></>}</div>
        <strong>{preview.label}</strong>
        {preview.detail && <p role="status">{preview.detail}</p>}
        {outputStatus && <p role="status">{outputStatus}</p>}
        {preview.audioUrl && !preview.playAudio && <audio ref={audio} controls preload="metadata" src={preview.audioUrl} aria-label="Listen to staged preview"/>}
        <div className={styles.monitorButtons}>
            {!preview.audioUrl && preview.onListen && <button type="button" onClick={preview.onListen}>{preview.listening ? <Square/> : <Play/>}{preview.listening ? 'Stop preview' : 'Listen to preview'}</button>}
            {preview.playAudio && <button type="button" onClick={() => { void play(); }}>{playing ? <Square/> : <Headphones/>}{playing ? 'Stop preview' : 'Play preview on selected output'}</button>}
            {preview.onApply && <button type="button" onClick={() => { stop(); preview.onApply?.(); }}><Check/>{preview.applyLabel ?? 'Apply'}</button>}
            {preview.onApproveForIde && <button type="button" onClick={preview.onApproveForIde}>Approve for paired IDE</button>}
            {preview.onDiscard && <button type="button" onClick={() => { stop(); preview.onDiscard?.(); }}>Discard</button>}
        </div>
    </section>;
}

function Telemetry({ mode, bpm, scale, djActions }: Pick<DockProps, 'mode' | 'bpm' | 'scale' | 'djActions'>) {
    const [decks, setDecks] = useState<DjView | null>(null);
    useEffect(() => {
        if (mode !== 'dj' || !djActions) return;
        let previous = '';
        const update = () => {
            const shared = djActions.current?.view();
            const view = shared ? { ...shared, decks: { ...shared.decks } } : null;
            if (view) {
                for (const id of ['A', 'B'] as const) {
                    const local = platterDisplay(id);
                    view.decks[id] = { ...view.decks[id], bpm: local.bpm ?? view.decks[id].bpm,
                        playing: local.playing === null || local.playing === undefined ? view.decks[id].playing : local.playing === 'true' };
                }
            }
            const key = JSON.stringify(view);
            if (previous !== key) { previous = key; setDecks(view); }
        };
        update();
        const timer = window.setInterval(update, 300);
        return () => window.clearInterval(timer);
    }, [mode, djActions]);
    return <div className={styles.telemetry} aria-label={mode === 'dj' ? 'DJ telemetry' : 'Session telemetry'}>
        {mode === 'dj' ? <>
            {(['A', 'B'] as const).map(id => <span key={id} data-playing={decks?.decks[id].playing || undefined}
                title={decks?.decks[id].playing ? 'Playing' : 'Stopped'}><i aria-hidden="true"/><b>Deck {id}</b> {decks?.decks[id].bpm ?? '—'} BPM<span className={styles.srOnly}>{decks?.decks[id].playing ? 'playing' : 'stopped'}</span></span>)}
            <span title="Crossfader position, A to B"><b>Fade</b> {decks ? `${Math.round(decks.crossfader * 100)}%` : '—'}</span>
        </> : <><span><AudioLines/><b>{bpm ?? '—'}</b> BPM</span><span>{scale || 'Key unassigned'}</span></>}
    </div>;
}

export function StudioChatDock({ mode, messages, bpm, scale, djActions, draft, onDraftChange, onSend, onClose, inputRef,
    inputId = 'command-input', busy, error, preview, arrangeCard, connected, subtitle, instrument, placeholder,
    gardenCard, codeCard, quickSuggestions, menuTools, children }: DockProps) {
    const fallbackRef = useRef<HTMLInputElement>(null);
    const field = inputRef ?? fallbackRef;
    const scroll = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    const speech = useRef<SpeechSession | null>(null);
    const [listening, setListening] = useState(false);
    const [micError, setMicError] = useState('');
    const lastMessage = messages.at(-1)?.body;
    useEffect(() => {
        const log = scroll.current;
        if (log && follow.current && (mode !== 'dj' || messages.length > 0 || busy || preview?.label)) {
            log.scrollTop = log.scrollHeight;
        }
    }, [mode, messages.length, lastMessage, busy, preview?.label, preview?.audioUrl]);
    useEffect(() => () => {
        const active = speech.current;
        if (active) { active.onend = active.onresult = active.onerror = null; active.abort(); }
    }, []);
    function startMic() {
        if (speech.current) return;
        const browsers = window as unknown as { SpeechRecognition?: new () => SpeechSession; webkitSpeechRecognition?: new () => SpeechSession };
        const Recognition = browsers.SpeechRecognition ?? browsers.webkitSpeechRecognition;
        if (!Recognition) { setMicError('Voice dictation is unavailable in this browser. Type your message below.'); return; }
        const recognition = new Recognition();
        speech.current = recognition;
        setMicError('');
        recognition.lang = document.documentElement.lang || navigator.language;
        recognition.continuous = true;
        recognition.interimResults = true;
        const prefix = draft.trimEnd();
        recognition.onresult = event => {
            const said = Array.from(event.results, result => result[0]?.transcript.trim()).filter(Boolean).join(' ');
            onDraftChange([prefix, said].filter(Boolean).join(' '));
        };
        recognition.onerror = event => {
            if (event.error !== 'aborted') setMicError(event.error === 'not-allowed' ? 'Microphone access was denied. Allow dictation or type your message.' : 'Dictation stopped. Try again or type your message.');
        };
        recognition.onend = () => { speech.current = null; setListening(false); };
        try { recognition.start(); setListening(true); }
        catch { speech.current = null; setListening(false); setMicError('The microphone could not start. Check its permission and retry.'); }
    }
    function stopMic() {
        try { speech.current?.stop(); } catch { /* Recognition can finish before pointer release. */ }
    }
    const chips = STUDIO_QUICK_PROMPTS.filter(chip => chip.mode === mode);
    const isCodeMode = Boolean(codeCard || quickSuggestions?.length);
    const isGardenMode = Boolean(instrument) && !isCodeMode;
    return <div className={styles.dock} data-studio-chat-dock={mode} data-garden={isGardenMode ? 'true' : undefined}>
        <header className={styles.header}>
            <span className={styles.iconTile}><MessageSquare/></span>
            <div className={styles.titleGroup}>
                <h2>Strudel chat</h2>
                {subtitle && <span className={styles.subtitle}>{subtitle}</span>}
            </div>
            {typeof connected === 'boolean' && <span className={styles.presence} data-connected={connected || undefined}
                role="status"
                title={connected ? 'Live studio session connected' : 'Cloud studio ready (HTTP)'}
                aria-label={connected ? 'Connected to the studio' : 'Cloud studio ready (HTTP)'}/>
            }
            <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Close assistant"><X/></button>
            {menuTools && <details className={styles.menu}>
                <summary className={styles.iconButton} aria-label="Chat tools"><MoreHorizontal/></summary>
                <div className={styles.menuBody}>{menuTools}</div>
            </details>}
        </header>
        {(typeof bpm === 'number' || scale || instrument) && <div className={styles.pills}>
            {typeof bpm === 'number' && <span className={styles.pill}><AudioLines/>{Math.round(bpm)} BPM</span>}
            {scale && <span className={styles.pill}>{scale}</span>}
            {instrument && <span className={styles.pill} data-instrument="">{instrument === 'Arrange' ? <Layers/> : <Guitar/>}{instrument}</span>}
        </div>}
        {mode === 'dj' && <Telemetry mode={mode} bpm={bpm} scale={scale} djActions={djActions}/>}
        <div className={styles.scroll} ref={scroll} onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 30; }}>
            {!messages.length && !isGardenMode && !codeCard && <div className={styles.welcome}><strong>{mode === 'dj' ? 'What’s your next mix?' : 'What are we making?'}</strong>
                <p>{mode === 'dj' ? 'Prepare a transition, cue a deck, or write a Strudel pattern.' : 'Describe a sound, paste Strudel code, or refine a stem.'}</p></div>}
            {isGardenMode && !messages.some(message => message.role === 'assistant' || message.role === 'user') && <div className={styles.gardenWelcome}>
                <button type="button" className={styles.suggestion} onClick={() => { onDraftChange('Give this ' + instrument + ' more punch and make it warmer.'); field.current?.focus(); }}>
                    Give this {instrument} more punch and make it warmer.
                </button>
                <div><span className={styles.agentMark}><GrooveMark size={24}/></span><strong>StrudelAI</strong></div>
                <p>Describe how you want this sound to change. I can grow three variations for you to audition.</p>
            </div>}
            <div role="log" aria-label="Studio conversation" aria-live="polite" className={styles.log}>
                {messages.map((message, index) => <article key={index} data-role={message.role}>
                    <span className={styles.avatar} aria-hidden="true">{message.role === 'user' ? <UserRound/> : <GrooveMark size={22}/>}</span>
                    <strong>{message.role === 'dj' && <Disc3/>}{message.label}</strong><p>{message.body}</p></article>)}
                {busy && <p role="status" className={styles.busy}>Generating music…</p>}
            </div>
            {codeCard && <div className={styles.codeCard} data-code-card="">{codeCard}</div>}
            {preview && !codeCard && <Monitor key={preview.audioUrl ?? preview.label} preview={preview}/>}
            {arrangeCard && <div className={styles.arrangeCard} data-arrange-card="">{arrangeCard}</div>}
            {gardenCard && <div className={styles.gardenCard} data-garden-card="">{gardenCard}</div>}
            {children && <div className={styles.tools}>{children}</div>}
            {mode === 'dj' && <section className={styles.djSuggestions} aria-label="Quick prompts">
                <h3><CornerDownRight aria-hidden="true"/>Quick suggestions</h3>
                {chips.map(chip => <button type="button" key={chip.id}
                    onClick={() => { onDraftChange(chip.prompt); field.current?.focus(); }}>
                    {chip.listenFirst && <Headphones aria-hidden="true"/>}{chip.label}
                </button>)}
            </section>}
        </div>
        <div className={styles.composeArea}>
            {quickSuggestions && quickSuggestions.length > 0 ? (
                <div className={styles.quickBlock} aria-label="Quick suggestions">
                    <div className={styles.quickHeading}>
                        <CornerDownRight aria-hidden="true"/>
                        <span>Quick suggestions</span>
                    </div>
                    <div className={styles.quickGrid}>
                        {quickSuggestions.map(item => (
                            <button type="button" key={item.id} className={styles.quickBtn}
                                onClick={() => { onDraftChange(item.prompt); field.current?.focus(); }}>
                                {item.label}
                            </button>
                        ))}
                    </div>
                </div>
            ) : !isGardenMode && mode !== 'dj' && <div className={styles.chips} aria-label="Quick prompts">{chips.map(chip => <button type="button" key={chip.id}
                onClick={() => { onDraftChange(chip.prompt); field.current?.focus(); }}>{chip.listenFirst && <Headphones/>}{chip.label}</button>)}</div>}
            {(micError || error) && <p className={styles.error} role="alert">{micError || error}</p>}
            <form className={styles.form} onSubmit={e => { e.preventDefault(); if (draft.trim() && (!busy || chatTransport(draft)) && onSend(draft.trim()) !== false) { follow.current = true; onDraftChange(''); } }}>
                <input name="music-prompt" ref={field} id={inputId} aria-label="Chat command input" value={draft}
                    autoComplete="off" placeholder={listening ? 'Listening…' : (placeholder ?? 'Message StrudelAI…')} onChange={e => onDraftChange(e.target.value)}/>
                <button type="button" aria-label={listening ? 'Stop listening' : 'Start voice input'} aria-pressed={listening} title="Hold to dictate" className={styles.mic}
                    onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); startMic(); }}
                    onPointerUp={stopMic} onPointerCancel={stopMic} onLostPointerCapture={stopMic} onBlur={stopMic}
                    onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) startMic(); } }}
                    onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); stopMic(); } }}
                    onClick={e => { if (e.detail === 0) { if (speech.current) stopMic(); else startMic(); } }}><Mic/></button>
                <button type="submit" aria-label="Send prompt" title="Send prompt" className={styles.send} disabled={(busy && !chatTransport(draft)) || !draft.trim()}><Send/></button>
            </form>
        </div>
    </div>;
}
