'use client';

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUpRight, Code2, LoaderCircle, Mic, RotateCcw, Sparkles } from 'lucide-react';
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
    onToggleVoice?: () => void;
    voiceActive?: boolean;
    voiceError?: string | null;
    busy?: boolean;
    error?: string | null;
    result?: HomeResult | null;
    /** Short built-in-generator notice shown beside the result. */
    usedBuiltInGenerator?: boolean;
    examplePrompt?: string;
    inputId?: string;
    className?: string;
}

const compactChatQuery = '(max-width: 899px), (max-width: 1024px) and (pointer: coarse), (max-height: 499px) and (orientation: landscape)';
const promptPlaceholder = 'Describe the music you want to create...';

function subscribeToCompactChat(onChange: () => void) {
    const query = window.matchMedia(compactChatQuery);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
}

function fitPrompt(field: HTMLTextAreaElement) {
    field.style.setProperty('--home-prompt-height', '44px');
    if (!field.value) return;
    // The compact field has a one-pixel border and a CSS cap of four lines.
    field.style.setProperty('--home-prompt-height', `${field.scrollHeight + 2}px`);
}

export function HomeRequestPanel({
    messages, draft, onDraftChange, onSubmitRequest, onSeeCode, onOpenStudioCode, onRetry, soundChat,
    onToggleVoice, voiceActive, voiceError,
    busy, error, result, usedBuiltInGenerator, examplePrompt = HOME_EXAMPLE_PROMPT,
    inputId = 'home-music-request', className,
}: HomeRequestPanelProps) {
    const field = useRef<HTMLTextAreaElement>(null);
    const chatScroll = useRef<HTMLDivElement>(null);
    const lastPrompt = useRef('');
    const compact = useSyncExternalStore(subscribeToCompactChat, () => window.matchMedia(compactChatQuery).matches, () => false);
    const message = error?.trim() ? error : null;
    const state = homeRequestState({ busy, error: message, result });
    const notice = result?.notice ?? (usedBuiltInGenerator ? HOME_BUILTIN_NOTICE : null);
    const showWelcome = messages.length === 0 && !result;

    const scrollChatToBottom = () => {
        const container = chatScroll.current;
        if (container) container.scrollTop = container.scrollHeight;
    };

    useEffect(() => {
        scrollChatToBottom();
    }, [messages, result, message, voiceError, soundChat?.proposal, soundChat?.status]);

    useLayoutEffect(() => {
        if (field.current && compact) fitPrompt(field.current);
    }, [compact, draft]);

    // Resizing the composer or visual viewport changes the log's available height.
    useEffect(() => {
        const input = field.current;
        const log = chatScroll.current;
        if (!input || !log) return;
        let width = 0;
        const observer = new ResizeObserver(() => {
            if (compact && input.clientWidth !== width) {
                width = input.clientWidth;
                fitPrompt(input);
            }
            if (compact || document.activeElement === input) scrollChatToBottom();
        });
        observer.observe(log);
        observer.observe(input);
        return () => observer.disconnect();
    }, [compact]);

    const submit = () => {
        if (busy || !draft.trim()) return;
        lastPrompt.current = draft;
        onSubmitRequest(draft);
        onDraftChange('');
    };
    const onSubmit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); submit(); };
    const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
        }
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
            <div ref={chatScroll} className={styles.chatBody} data-testid="home-chat-messages">
                {showWelcome && (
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

                {(showWelcome || messages.length > 0) && (
                    <div className={`${styles.log}${showWelcome ? ` ${styles.welcomeLog}` : ''}`} role="log" aria-label="Conversation" tabIndex={0}>
                        {showWelcome && (
                            <article data-role="assistant">
                                <strong>StrudelAI</strong>
                                <p>Hey! I am Aether Sonic, your algorithmic music and Strudel synthesis assistant. What kind of track, groove, or sound do you want to create today?</p>
                            </article>
                        )}
                        {messages.map((entry, index) => (
                            <article key={`${entry.role}-${index}`} data-role={entry.role}>
                                <strong>{entry.label}</strong>
                                <p>{entry.body}</p>
                            </article>
                        ))}
                    </div>
                )}

                {voiceError && <p className={styles.voiceError} role="alert">{voiceError}</p>}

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

            <form className={styles.composer} data-testid="home-chat-composer" onSubmit={onSubmit}>
                <div className={styles.mobileIdeas}>
                    <div className={styles.mobileSuggestions} data-testid="home-chat-suggestions" role="group" aria-label="Quick ideas">
                        {soundChat?.suggestions.map(prompt => (
                            <button type="button" key={prompt} className={`${styles.mobileChip} optical-key optical-key--tab`}
                                disabled={busy} onClick={() => onSubmitRequest(prompt)}>{prompt}</button>
                        ))}
                        <button type="button" className={`${styles.mobileChip} ${styles.exampleChip} optical-key optical-key--tab`}
                            onClick={useExample}>Use example</button>
                    </div>
                </div>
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
                    placeholder={promptPlaceholder}
                    aria-describedby={`${inputId}-hint`}
                    autoComplete="off"
                    spellCheck={false}
                />
                <span className={styles.promptPlaceholder} aria-hidden="true">{promptPlaceholder}</span>
                <button
                    type="button"
                    className={`${styles.mic}${voiceActive ? ` ${styles.micActive}` : ''}`}
                    aria-label={voiceActive ? 'Stop dictation' : 'Dictate the request'}
                    aria-pressed={voiceActive}
                    title={voiceActive ? 'Stop dictation' : 'Dictate the request'}
                    onClick={() => {
                        if (onToggleVoice && (voiceActive || compact)) onToggleVoice();
                        else field.current?.focus();
                    }}
                >
                    <Mic aria-hidden="true" />
                </button>
                <button type="button" className={styles.example} onClick={useExample}>Use example</button>
                <button
                    type="submit"
                    className={styles.generate}
                    aria-label={busy ? 'Generando…' : compact ? 'Generate Music' : 'Send'}
                    aria-busy={busy || undefined}
                    title="Generate Music"
                    disabled={busy || !draft.trim()}
                >
                    <span className={styles.generateFull}>Generate Music</span>
                    <ArrowUpRight className={styles.generateIcon} aria-hidden="true" />
                    {busy && <LoaderCircle className={styles.generateProgress} aria-hidden="true" />}
                </button>
                <small id={`${inputId}-hint`} className={styles.hint}>Enter to send · Shift+Enter for a new line. Generated music plays when it is ready.</small>
                <p className={styles.status} role="status" aria-live="polite">{status}</p>
            </form>
        </section>
    );
}
