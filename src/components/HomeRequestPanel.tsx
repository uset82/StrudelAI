'use client';

import { useRef, type FormEvent, type KeyboardEvent } from 'react';
import { Code2, Play, RotateCcw, Send, Square } from 'lucide-react';
import { GrooveMark, type StudioChatMessage } from './StudioChatDock';
import {
    HOME_BUILTIN_NOTICE, HOME_EXAMPLE_PROMPT, homeRequestState, type HomeResult,
} from './homeGardenContracts';
import styles from './HomeRequestPanel.module.css';

export interface HomeRequestPanelProps {
    /** Existing conversation, reused from StudioChatDock. */
    messages: StudioChatMessage[];
    draft: string;
    onDraftChange: (text: string) => void;
    /** Receives the exact composed text, including newlines. */
    onSubmitRequest: (prompt: string) => void;
    /** Deliberate audio actions. Nothing here starts audio on mount. */
    onPlay: (result: HomeResult) => void;
    onStop: (result: HomeResult) => void;
    /** Receives the exact source string; no trimming or reformatting. */
    onSeeCode: (source: string, result: HomeResult) => void;
    onRetry?: () => void;
    busy?: boolean;
    error?: string | null;
    result?: HomeResult | null;
    playing?: boolean;
    /** Short built-in-generator notice shown beside the result. */
    usedBuiltInGenerator?: boolean;
    examplePrompt?: string;
    inputId?: string;
    className?: string;
}

/**
 * Home presentation surface. It owns no audio, routes or provider state:
 * Codex mounts it and wires the four callbacks to the existing conversation.
 */
export function HomeRequestPanel({
    messages, draft, onDraftChange, onSubmitRequest, onPlay, onStop, onSeeCode, onRetry,
    busy, error, result, playing, usedBuiltInGenerator, examplePrompt = HOME_EXAMPLE_PROMPT,
    inputId = 'home-music-request', className,
}: HomeRequestPanelProps) {
    const field = useRef<HTMLTextAreaElement>(null);
    const lastPrompt = useRef('');
    const message = error?.trim() ? error : null;
    const state = homeRequestState({ busy, error: message, result });
    const notice = result?.notice ?? (usedBuiltInGenerator ? HOME_BUILTIN_NOTICE : null);

    const submit = () => {
        if (busy || !draft.trim()) return;
        lastPrompt.current = draft;
        onSubmitRequest(draft);
        onDraftChange('');
    };
    const onSubmit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); submit(); };
    const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
    };
    const retry = () => {
        if (onRetry) onRetry();
        else if (lastPrompt.current) onSubmitRequest(lastPrompt.current);
    };
    const useExample = () => { onDraftChange(examplePrompt); field.current?.focus(); };

    const status = state === 'generating' ? 'Generating your music…'
        : state === 'error' ? `Could not finish · ${message}`
            : state === 'ready' ? `Ready · ${result?.label ?? 'music result'}`
                : 'Ready for a music request.';

    return <section className={`${styles.panel}${className ? ` ${className}` : ''}`} data-state={state} aria-label="Music requests">
        <header className={styles.header}>
            <span className={styles.brand}><GrooveMark size={30}/> StrudelAI</span>
            <span className={styles.kicker}>Music requests</span>
        </header>

        <div className={styles.body}>
            <div className={styles.intro}>
                <h1>Make a track from a sentence.</h1>
                <p>Describe the sound, then listen before you open it in Code.</p>
            </div>

            <div className={styles.log} role="log" aria-label="Conversation">
                {messages.length === 0 && <p className={styles.empty}>No music requested yet. Start with a genre, a mood and a tempo.</p>}
                {messages.map((entry, index) => <article key={`${entry.role}-${index}`} data-role={entry.role}>
                    <strong>{entry.label}</strong><p>{entry.body}</p>
                </article>)}
                {busy && <p className={styles.pending} role="status">StrudelAI is composing…</p>}
            </div>

            {message && <div className={styles.alert} role="alert">
                <span>{message}</span>
                <button type="button" onClick={retry}><RotateCcw aria-hidden="true"/>Retry</button>
            </div>}

            {result && <section className={styles.result} aria-label="Music result" data-result-id={result.id ?? result.prompt}>
                <div className={styles.resultHead}>
                    <strong>{result.label ?? result.prompt ?? 'Music result'}</strong>
                    {typeof result.bpm === 'number' && <span className={styles.bpm}>{result.bpm} BPM</span>}
                    {notice && <span className={styles.notice} role="status">{notice}</span>}
                </div>
                {(result.body ?? result.thought) && <p className={styles.response}>{result.body ?? result.thought}</p>}
                <details className={styles.source}>
                    <summary>Source</summary>
                    <pre>{result.source}</pre>
                </details>
                <div className={styles.actions}>
                    <button type="button" className={styles.primary} onClick={() => onPlay(result)} disabled={busy || playing}>
                        <Play aria-hidden="true"/>Play
                    </button>
                    <button type="button" onClick={() => onStop(result)} disabled={!playing}>
                        <Square aria-hidden="true"/>Stop
                    </button>
                    <button type="button" onClick={() => onSeeCode(result.source, result)} disabled={busy}>
                        <Code2 aria-hidden="true"/>See code
                    </button>
                </div>
            </section>}
        </div>

        <form className={styles.composer} onSubmit={onSubmit}>
            <label htmlFor={inputId}>Music request</label>
            <textarea id={inputId} ref={field} value={draft} onChange={event => onDraftChange(event.target.value)}
                onKeyDown={onComposerKeyDown} rows={2} placeholder={examplePrompt}
                aria-describedby={`${inputId}-hint`} autoComplete="off" spellCheck={false}/>
            <small id={`${inputId}-hint`}>Enter to send · Shift+Enter for a new line. Audio stays stopped until you press Play.</small>
            <div className={styles.composerRow}>
                <button type="button" onClick={useExample}>Use example</button>
                <button type="submit" className={styles.primary} disabled={busy || !draft.trim()}>
                    <Send aria-hidden="true"/>Send
                </button>
            </div>
        </form>

        <p className={styles.status} role="status" aria-live="polite">{status}</p>
    </section>;
}
