'use client';

import { useEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowUpRight, Code2, Mic, RotateCcw, Sparkles } from 'lucide-react';
import type { StudioChatMessage } from './StudioChatDock';
import { HomeDeckTransport } from './HomeDeckTransport';
import type { useHomeSoundChat } from '@/hooks/useHomeSoundChat';
import { chatTransport } from '@/lib/agent/requestIntent';
import { CHANNEL_NAMES } from '@/lib/studio/defaultTracks';
import '@/styles/optical-key.css';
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
    /** Receives the exact source string; no trimming or reformatting. */
    onSeeCode: (source: string, result: HomeResult) => void;
    onOpenStudioCode?: (source: string, result: HomeResult) => void;
    soundChat?: ReturnType<typeof useHomeSoundChat>;
    codingCard?: ReactNode;
    onRetry?: () => void;
    busy?: boolean;
    error?: string | null;
    result?: HomeResult | null;
    /** Short built-in-generator notice shown beside the result. */
    usedBuiltInGenerator?: boolean;
    examplePrompt?: string;
    inputId?: string;
    className?: string;
}

/**
 * The Home conversation and its recessed prompt composer, with the shared deck transport.
 */
export function HomeRequestPanel({
    messages, draft, onDraftChange, onSubmitRequest, onSeeCode, onOpenStudioCode, onRetry, soundChat, codingCard,
    busy, error, result, usedBuiltInGenerator, examplePrompt = HOME_EXAMPLE_PROMPT,
    inputId = 'home-music-request', className,
}: HomeRequestPanelProps) {
    const field = useRef<HTMLTextAreaElement>(null);
    const log = useRef<HTMLDivElement>(null);
    const lastPrompt = useRef('');
    const message = error?.trim() ? error : null;
    const state = homeRequestState({ busy, error: message, result });
    const notice = result?.notice ?? (usedBuiltInGenerator ? HOME_BUILTIN_NOTICE : null);
    useEffect(() => {
        const conversation = log.current;
        if (conversation) conversation.scrollTop = conversation.scrollHeight;
    }, [messages]);

    const submit = () => {
        const currentText = draft.trim() ? draft : (field.current?.value ?? '');
        if ((busy && !chatTransport(currentText)) || !currentText.trim()) return;
        lastPrompt.current = currentText;
        onSubmitRequest(currentText);
        onDraftChange('');
        if (field.current && field.current.value) field.current.value = '';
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
        <HomeDeckTransport />
        {messages.length > 0 && <div ref={log} className={styles.log} role="log" aria-label="Conversation" tabIndex={0}>
            {messages.map((entry, index) => <article key={`${entry.role}-${index}`} data-role={entry.role}>
                <strong>{entry.label}</strong><p>{entry.body}</p>
            </article>)}
        </div>}

        {codingCard}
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
                <button type="button" onClick={() => onSeeCode(result.source, result)} disabled={busy}>
                    <Code2 aria-hidden="true"/>See code
                </button>
                {onOpenStudioCode && <button type="button" className="optical-key optical-key--tab" onClick={() => onOpenStudioCode(result.source, result)}>Open in Studio</button>}
            </div>
        </section>}

        {soundChat && <div className={styles.soundOptions}>
            {soundChat.proposal ? <section aria-label="Sound preview" className={styles.proposal}>
                <strong>{soundChat.proposal.prompt}</strong>
                <details><summary>Preview code</summary><pre>{soundChat.proposal.edits.map(edit =>
                    `// ${CHANNEL_NAMES[edit.stem]}\n${edit.pattern}`).join('\n\n')}</pre></details>
                {soundChat.stale ? <>
                    <span role="status">The score changed since this preview.</span>
                    <button type="button" className="optical-key optical-key--tab" disabled={busy} onClick={() => void soundChat.submit(soundChat.proposal!.prompt)}>Refresh preview</button>
                </> : <>
                    <button type="button" className={`optical-key optical-key--tab${soundChat.listening ? ' optical-key--alive' : ''}`} aria-pressed={soundChat.listening} onClick={() => void soundChat.hear()}>{soundChat.listening ? 'Stop preview' : 'Hear sound'}</button>
                    <button type="button" className="optical-key optical-key--commit" onClick={() => void soundChat.apply()}>Apply to mix</button>
                </>}
                <button type="button" className="optical-key optical-key--tab" onClick={soundChat.discard}>Discard</button>
            </section> : <div className={styles.suggestions} role="group" aria-label="Add sounds to this mix">
                {soundChat.suggestions.map(prompt => <button type="button" key={prompt} className="optical-key optical-key--tab" disabled={busy} onClick={() => soundChat.submit(prompt)}>{prompt}</button>)}
            </div>}
            {soundChat.status && <p role="status">{soundChat.status}</p>}
        </div>}

        <form className={styles.composer} onSubmit={onSubmit}>
            <label htmlFor={inputId}>Music request</label>
            <span className={styles.sparkle} aria-hidden="true"><Sparkles /></span>
            <textarea id={inputId} ref={field} value={draft}
                onChange={event => onDraftChange(event.target.value)}
                onInput={event => {
                    const next = event.currentTarget.value;
                    if (next !== draft) onDraftChange(next);
                }}
                onKeyDown={onComposerKeyDown} rows={3} placeholder="Ask for a track, a code edit, or an explanation…"
                aria-describedby={`${inputId}-hint`} autoComplete="off" spellCheck={false}/>
            <button type="button" className={styles.mic} aria-label="Dictate the request" title="Voice input lives in the chat dock"
                onClick={() => field.current?.focus()}><Mic aria-hidden="true"/></button>
            <button type="button" className={styles.example} onClick={useExample}>Use example</button>
            <button type="submit" className={styles.generate} aria-label="Send" disabled={(busy && !chatTransport(draft)) || !draft.trim()}>
                Send <ArrowUpRight aria-hidden="true"/>
            </button>
            <small id={`${inputId}-hint`} className={styles.hint}>Enter to send · Shift+Enter for a new line</small>
            <p className={styles.status} role="status" aria-live="polite">{status}</p>
        </form>
    </section>;
}
