'use client';

import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUpRight, Code2, Mic, RotateCcw, Sparkles } from 'lucide-react';
import type { StudioChatMessage } from './StudioChatDock';
import type { useHomeSoundChat } from '@/hooks/useHomeSoundChat';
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
 * Clean Home Chat Panel: scrollable message thread + single sticky bottom composer.
 * Transport, deck, and stem controls live outside in HomeDeckTransport.
 */
export function HomeRequestPanel({
    messages, draft, onDraftChange, onSubmitRequest, onSeeCode, onOpenStudioCode, onRetry, soundChat,
    busy, error, result, usedBuiltInGenerator, examplePrompt = HOME_EXAMPLE_PROMPT,
    inputId = 'home-music-request', className,
}: HomeRequestPanelProps) {
    const field = useRef<HTMLTextAreaElement>(null);
    const chatScroll = useRef<HTMLDivElement>(null);
    const lastPrompt = useRef('');
    const message = error?.trim() ? error : null;
    const state = homeRequestState({ busy, error: message, result });
    const notice = result?.notice ?? (usedBuiltInGenerator ? HOME_BUILTIN_NOTICE : null);

    const scrollChatToBottom = () => {
        const container = chatScroll.current;
        if (container) container.scrollTop = container.scrollHeight;
    };

    useEffect(() => {
        scrollChatToBottom();
    }, [messages, result, message]);

    // Keep the latest message visible when the mobile software keyboard opens.
    useEffect(() => {
        if (typeof window === 'undefined' || !window.visualViewport) return;
        const vv = window.visualViewport;
        const onResize = () => {
            if (document.activeElement === field.current) {
                requestAnimationFrame(scrollChatToBottom);
            }
        };
        vv.addEventListener('resize', onResize);
        return () => vv.removeEventListener('resize', onResize);
    }, []);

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

    return (
        <section
            className={`${styles.panel}${className ? ` ${className}` : ''}`}
            data-state={state}
            data-testid="home-chat-panel"
            aria-label="Music requests"
        >
            <div ref={chatScroll} className={styles.chatBody}>
                {messages.length === 0 && !result && (
                    <div className={styles.emptyChat}>
                        <p className={styles.emptyPrompt}>
                            Describe a beat, groove, mood, or mix edit. Chat stays clean while your controls stay above.
                        </p>
                        {soundChat && !soundChat.proposal && soundChat.suggestions.length > 0 && (
                            <div className={styles.suggestions} role="group" aria-label="Quick ideas">
                                {soundChat.suggestions.map(prompt => (
                                    <button
                                        type="button"
                                        key={prompt}
                                        className={`${styles.suggestionChip} optical-key optical-key--tab`}
                                        disabled={busy}
                                        onClick={() => onSubmitRequest(prompt)}
                                    >
                                        {prompt}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {messages.length > 0 && (
                    <div className={styles.log} role="log" aria-label="Conversation" tabIndex={0}>
                        {messages.map((entry, index) => (
                            <article key={`${entry.role}-${index}`} data-role={entry.role}>
                                <strong>{entry.label}</strong>
                                <p>{entry.body}</p>
                            </article>
                        ))}
                    </div>
                )}

                {message && (
                    <div className={styles.alert} role="alert">
                        <span>{message}</span>
                        <button type="button" onClick={retry}><RotateCcw aria-hidden="true" />Retry</button>
                    </div>
                )}

                {result && (
                    <section className={styles.result} aria-label="Music result" data-result-id={result.id ?? result.prompt}>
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
                                <Code2 aria-hidden="true" />See code
                            </button>
                            {onOpenStudioCode && (
                                <button type="button" className="optical-key optical-key--tab" onClick={() => onOpenStudioCode(result.source, result)}>
                                    Open in Studio
                                </button>
                            )}
                        </div>
                    </section>
                )}

                {soundChat && (soundChat.proposal || soundChat.status) && (
                    <div className={styles.soundOptions}>
                        {soundChat.proposal && (
                            <section aria-label="Sound preview" className={styles.proposal}>
                                <strong>{soundChat.proposal.prompt}</strong>
                                <details>
                                    <summary>Preview code</summary>
                                    <pre>{soundChat.proposal.edits.map(edit => `// ${CHANNEL_NAMES[edit.stem]}\n${edit.pattern}`).join('\n\n')}</pre>
                                </details>
                                {soundChat.stale ? (
                                    <>
                                        <span role="status">The score changed since this preview.</span>
                                        <button type="button" className="optical-key optical-key--tab" disabled={busy} onClick={() => void soundChat.submit(soundChat.proposal!.prompt)}>
                                            Refresh preview
                                        </button>
                                    </>
                                ) : (
                                    <>
                                        <button type="button" className={`optical-key optical-key--tab${soundChat.listening ? ' optical-key--alive' : ''}`} aria-pressed={soundChat.listening} onClick={() => void soundChat.hear()}>
                                            {soundChat.listening ? 'Stop preview' : 'Hear sound'}
                                        </button>
                                        <button type="button" className="optical-key optical-key--commit" onClick={() => void soundChat.apply()}>
                                            Apply to mix
                                        </button>
                                    </>
                                )}
                                <button type="button" className="optical-key optical-key--tab" onClick={soundChat.discard}>Discard</button>
                            </section>
                        )}
                        {soundChat.status && <p role="status">{soundChat.status}</p>}
                    </div>
                )}
            </div>

            <form className={styles.composer} onSubmit={onSubmit}>
                <label htmlFor={inputId}>Music request</label>
                <span className={styles.sparkle} aria-hidden="true"><Sparkles /></span>
                <textarea
                    id={inputId}
                    ref={field}
                    value={draft}
                    onChange={event => onDraftChange(event.target.value)}
                    onKeyDown={onComposerKeyDown}
                    onFocus={() => requestAnimationFrame(scrollChatToBottom)}
                    rows={1}
                    placeholder="Describe the music you want to create..."
                    aria-describedby={`${inputId}-hint`}
                    autoComplete="off"
                    spellCheck={false}
                />
                <button
                    type="button"
                    className={styles.mic}
                    aria-label="Dictate the request"
                    title="Voice input lives in the chat dock"
                    onClick={() => field.current?.focus()}
                >
                    <Mic aria-hidden="true" />
                </button>
                <button type="button" className={styles.example} onClick={useExample}>Use example</button>
                <button type="submit" className={styles.generate} aria-label="Send" disabled={busy || !draft.trim()}>
                    <span className={styles.generateFull}>Generate Music</span>
                    <span className={styles.generateShort} aria-hidden="true">Generate</span>
                    <ArrowUpRight aria-hidden="true" />
                </button>
                <small id={`${inputId}-hint`} className={styles.hint}>Enter to send · Shift+Enter for a new line. Generated music plays when it is ready.</small>
                <p className={styles.status} role="status" aria-live="polite">{status}</p>
            </form>
        </section>
    );
}
