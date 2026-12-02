'use client';

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { CheckCircle2, Clipboard, Copy, Play, Sparkles, Square, Undo2, Wand2, X } from 'lucide-react';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import { formatStrudelDisplayCode, subscribeScheduledHaps } from '@/lib/strudel/engine';
import { parseCodeStemSections, validateVibeCoderSyntax } from '@/lib/studio/codeStemSections';
import styles from './StudioChannels.module.css';
import '@/styles/optical-key.css';

export interface CodeDraftTab {
    id: string;
    label: string;
    active: boolean;
    closable?: boolean;
}

interface StrudelCodeViewProps {
    code?: string;
    tracks?: SonicSessionState['tracks'];
    isConnected?: boolean;
    onCodeChange?: (code: string) => void;
    onRun?: (code: string) => void | Promise<void>;
    selectedTrack?: InstrumentType;
    aiDraftTrack?: InstrumentType | null;
    playing?: boolean;
    isAudioReady?: boolean;
    bpm?: number;
    musicalKey?: string | null;
    onUndo?: () => void;
    onStop?: () => void;
    draftTabs?: CodeDraftTab[];
    onSelectDraftTab?: (id: string) => void;
    onCloseDraftTab?: (id: string) => void;
}

function resolveApiBaseUrl() {
    const fallback = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

    if (typeof window === 'undefined') {
        return fallback;
    }

    try {
        const current = new URL(window.location.href);
        const envUrl = process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL) : null;
        const isHttp = current.protocol === 'http:' || current.protocol === 'https:';

        if (!isHttp) {
            if (envUrl) {
                return envUrl.origin;
            }
            console.warn('[StrudelCodeView] Non-HTTP origin detected, defaulting to localhost:3000 for API.');
            return 'http://localhost:3000';
        }

        if (envUrl) {
            if (envUrl.host !== current.host) {
                console.warn('[StrudelCodeView] NEXT_PUBLIC_APP_URL differs from current host. Using window location.');
                return current.origin;
            }
            return envUrl.origin;
        }

        return current.origin;
    } catch (err) {
        console.warn('[StrudelCodeView] Invalid API URL, falling back to env/default.', err);
        return fallback;
    }
}

function resolveApiUrl(path: string) {
    const base = resolveApiBaseUrl();
    try {
        return new URL(path, base).toString();
    } catch {
        return path;
    }
}

export function StrudelCodeView({
    code,
    onCodeChange,
    onRun,
    selectedTrack,
    aiDraftTrack,
    playing = false,
    isAudioReady = false,
    bpm,
    musicalKey,
    onUndo,
    onStop,
    draftTabs,
    onSelectDraftTab,
    onCloseDraftTab,
}: StrudelCodeViewProps) {
    const [editableCode, setEditableCode] = useState(() => formatStrudelDisplayCode(code || ''));
    const [runError, setRunError] = useState<string | null>(null);
    const [isUserEditing, setIsUserEditing] = useState(false);
    const [suggestion, setSuggestion] = useState<string>('');
    const [isLoadingCompletion, setIsLoadingCompletion] = useState(false);
    const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
    const [pasteFeedback, setPasteFeedback] = useState<string | null>(null);
    const [liveCoding, setLiveCoding] = useState(false);
    const [pulsingTracks, setPulsingTracks] = useState<Partial<Record<InstrumentType, number>>>({});
    const lastSyncedPropRef = useRef<string>(formatStrudelDisplayCode(code || '').trim());
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const scrollWrapRef = useRef<HTMLDivElement | null>(null);
    const userEditTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const completionTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const autoRunTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const allowTabExit = useRef(false);

    const stemSections = useMemo(() => parseCodeStemSections(editableCode), [editableCode]);
    const syntaxReport = useMemo(() => validateVibeCoderSyntax(editableCode), [editableCode]);
    const highlightedSection = useMemo(() => {
        const targetTrack = aiDraftTrack ?? selectedTrack;
        if (!targetTrack) return null;
        return stemSections.find((sec) => sec.track === targetTrack) ?? null;
    }, [stemSections, aiDraftTrack, selectedTrack]);

    // Subscribe to real Strudel scheduler haps to pulse gutter activity LEDs when playing
    useEffect(() => {
        if (!playing) return;
        const unsub = subscribeScheduledHaps((event) => {
            if (!event.track) return;
            const trk = event.track;
            setPulsingTracks((prev) => ({ ...prev, [trk]: Date.now() }));
        });
        return unsub;
    }, [playing]);

    // Gently scroll selected stem section into view when clicking a branch in Living Code
    useEffect(() => {
        if (!selectedTrack || !scrollWrapRef.current) return;
        const sec = stemSections.find((s) => s.track === selectedTrack);
        if (!sec) return;
        const targetTop = Math.max(0, sec.headerLine * 24 - 36);
        scrollWrapRef.current.scrollTo({ top: targetTop, behavior: 'smooth' });
    }, [selectedTrack, stemSections]);

    // Sync code prop when an external update arrives (e.g. AI generation or preset loading)
    useEffect(() => {
        const incoming = formatStrudelDisplayCode(code || '').trim();
        if (incoming && incoming !== lastSyncedPropRef.current) {
            lastSyncedPropRef.current = incoming;
            if (!isUserEditing) {
                console.log('[StrudelCodeView] Syncing external code from prop');
                queueMicrotask(() => {
                    setEditableCode(incoming);
                });
            }
        }
    }, [code, isUserEditing]);

    // Keep the editor pinned to its workspace instead of resizing the app shell.
    const resizeTextarea = useCallback(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.style.height = '100%';
    }, []);

    useEffect(() => {
        resizeTextarea();
    }, [editableCode, resizeTextarea]);

    const runManual = useCallback(async (source: string) => {
        try {
            await onRun?.(source);
            setRunError(null);
        } catch (error) {
            setRunError(error instanceof Error ? error.message : 'The studio could not play this code.');
        }
    }, [onRun]);

    useEffect(() => () => {
        if (userEditTimeoutRef.current) clearTimeout(userEditTimeoutRef.current);
        if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
        if (completionTimeoutRef.current) clearTimeout(completionTimeoutRef.current);
    }, []);

    const handleCodeChange = useCallback((newValue: string, triggerAutoRun = true) => {
        setEditableCode(newValue);
        lastSyncedPropRef.current = newValue.trim();
        onCodeChange?.(newValue);
        setIsUserEditing(true);
        setSuggestion('');

        if (userEditTimeoutRef.current) clearTimeout(userEditTimeoutRef.current);
        if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);

        userEditTimeoutRef.current = setTimeout(() => {
            console.log('[StrudelCodeView] User stopped editing');
            setIsUserEditing(false);
        }, 1200);

        if (triggerAutoRun && liveCoding) {
            autoRunTimeoutRef.current = setTimeout(() => {
                console.log('[StrudelCodeView] Auto-running code...');
                void runManual(newValue);
            }, 800);
        }
    }, [onCodeChange, runManual, liveCoding]);

    // Fetch AI completion
    const fetchCompletion = useCallback(async (text: string, cursorPos: number) => {
        if (!text || text.length < 3) {
            setSuggestion('');
            return;
        }

        setIsLoadingCompletion(true);
        try {
            const response = await fetch(resolveApiUrl('/api/complete'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: text, cursorPosition: cursorPos }),
            });

            if (response.ok) {
                const data = await response.json();
                if (data.completion) {
                    setSuggestion(data.completion);
                } else {
                    setSuggestion('');
                }
            }
        } catch (err) {
            console.error('[Completion] Error:', err);
            setSuggestion('');
        } finally {
            setIsLoadingCompletion(false);
        }
    }, []);

    const highlightRef = useRef<HTMLPreElement | null>(null);

    // Auto-fix function for common syntax errors
    const autoFix = useCallback(() => {
        let fixed = editableCode;

        // Balance parentheses
        const openParen = (fixed.match(/\(/g) || []).length;
        const closeParen = (fixed.match(/\)/g) || []).length;

        if (openParen > closeParen) {
            fixed += ')'.repeat(openParen - closeParen);
        } else if (closeParen > openParen) {
            const diff = closeParen - openParen;
            for (let i = 0; i < diff; i++) {
                fixed = fixed.replace(/\)([^)]*?)$/, '$1');
            }
        }

        // Balance square brackets
        const openBracket = (fixed.match(/\[/g) || []).length;
        const closeBracket = (fixed.match(/\]/g) || []).length;

        if (openBracket > closeBracket) {
            fixed += ']'.repeat(openBracket - closeBracket);
        } else if (closeBracket > openBracket) {
            const diff = closeBracket - openBracket;
            for (let i = 0; i < diff; i++) {
                fixed = fixed.replace(/\]([^\]]*?)$/, '$1');
            }
        }

        // Remove trailing commas before closing parentheses
        fixed = fixed.replace(/,\s*\)/g, ')');

        // Fix common spacing issues
        fixed = fixed.replace(/\s+\)/g, ')');
        fixed = fixed.replace(/\(\s+/g, '(');

        handleCodeChange(fixed, true);
        setRunError(null);
        console.log('[StrudelCodeView] Auto-fixed code');
    }, [editableCode, handleCodeChange]);

    const editorLines = editableCode.split('\n');
    const editorLineCount = Math.max(16, editorLines.length + 4);
    const editorContentHeight = editorLineCount * 24 + 24;
    const editorContentWidthCh = Math.max(112, ...editorLines.map((line) => line.length + 20));

    const highlightedCode = highlightJS(editableCode);
    const suggestionHtml = suggestion ? `<span class="bg-lime-300/10 text-lime-200/70">${escapeHtml(suggestion)}</span>` : '';
    const combinedHtml = highlightedCode + suggestionHtml;

    const copyCodeToClipboard = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(editableCode || '');
            setCopyFeedback('Copied!');
            setTimeout(() => setCopyFeedback(null), 2000);
            console.log('[StrudelCodeView] Copied workspace code to clipboard');
        } catch (e) {
            console.warn('[StrudelCodeView] Copy failed', e);
        }
    }, [editableCode]);

    const pasteCodeFromClipboard = useCallback(async () => {
        try {
            const text = await navigator.clipboard.readText();
            if (text) {
                handleCodeChange(text, false);
                setPasteFeedback('Pasted!');
                setTimeout(() => setPasteFeedback(null), 2000);
                if (textareaRef.current) {
                    textareaRef.current.focus();
                }
                console.log('[StrudelCodeView] Pasted clipboard text into workspace, length:', text.length);
            }
        } catch (e) {
            console.warn('[StrudelCodeView] Clipboard read failed, falling back to textarea focus', e);
            textareaRef.current?.focus();
            setPasteFeedback('Press Ctrl+V');
            setTimeout(() => setPasteFeedback(null), 2500);
        }
    }, [handleCodeChange]);

    const replaceWorkspaceCode = useCallback(() => {
        const next = formatStrudelDisplayCode(code || editableCode || '');
        handleCodeChange(next, false);
        setIsUserEditing(false);
        setSuggestion('');
        console.log('[StrudelCodeView] Replaced workspace code from latest generated code');
    }, [code, editableCode, handleCodeChange]);

    const stemByBodyLine = useMemo(() => {
        const map = new Map<number, InstrumentType>();
        for (const sec of stemSections) {
            map.set(sec.bodyStartLine, sec.track);
        }
        return map;
    }, [stemSections]);

    return (
        <div className={`${styles.editor} relative flex h-full min-h-0 min-w-0 flex-col font-mono text-[13px] max-sm:text-base`}>
            {runError && (
                <div role="alert" className={styles.editorErrorBar}>
                    <div>{runError}</div>
                    <button
                        type="button"
                        onClick={autoFix}
                        className={styles.editorErrorBtn}
                    >
                        Auto-Fix
                    </button>
                </div>
            )}

            <div className={`${styles.editorSurface} strudel-code-shell relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-sm border`}>
                {draftTabs && draftTabs.length > 0 && (
                    <div className={styles.editorTabsBar} role="tablist" aria-label="Workspace code drafts">
                        {draftTabs.map((tab) => (
                            <div key={tab.id} className={styles.editorTabItem} data-active={tab.active ? 'true' : undefined}>
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={tab.active}
                                    className={styles.editorTabBtn}
                                    onClick={() => onSelectDraftTab?.(tab.id)}
                                >
                                    {tab.label}
                                </button>
                                {tab.closable && onCloseDraftTab && (
                                    <button
                                        type="button"
                                        className={styles.editorTabClose}
                                        aria-label={`Close ${tab.label}`}
                                        onClick={() => onCloseDraftTab(tab.id)}
                                    >
                                        <X size={11} />
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                <div className={styles.editorToolbar}>
                    <label className={styles.liveToggle}>
                        <input type="checkbox" checked={liveCoding} onChange={(event) => {
                            if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
                            setLiveCoding(event.target.checked);
                        }} />
                        <span>Live typing</span>
                    </label>
                    <div className={styles.toolbarActions}>
                        <button
                            type="button"
                            className={`optical-key optical-key--alive ${styles.runMix}`}
                            title="Run mix (Ctrl+Enter or ⌘+Enter)"
                            onClick={() => void runManual(editableCode)}
                        >
                            <Play size={12} fill="currentColor" aria-hidden="true" />
                            <span>Run mix</span>
                        </button>
                        {isLoadingCompletion && (
                            <span className={styles.suggestStatus}>
                                <span className={styles.editorSuggestDot} />
                                <span>Suggesting</span>
                            </span>
                        )}
                        <button
                            type="button"
                            className="optical-key optical-key--secondary"
                            onClick={replaceWorkspaceCode}
                            aria-label="Replace workspace code"
                            title="Format and sync source"
                        >
                            <Wand2 size={12} aria-hidden="true" />
                            <span>Format source</span>
                        </button>
                        <button
                            type="button"
                            className="optical-key optical-key--secondary"
                            onClick={pasteCodeFromClipboard}
                            title="Paste code from clipboard"
                        >
                            <Clipboard size={12} aria-hidden="true" />
                            <span>{pasteFeedback || 'Paste'}</span>
                        </button>
                        <button
                            type="button"
                            className="optical-key optical-key--secondary"
                            onClick={copyCodeToClipboard}
                            aria-label="Copy code"
                            title="Copy Code"
                        >
                            <Copy size={12} aria-hidden="true" />
                            <span>{copyFeedback || 'Copy'}</span>
                        </button>
                        {onUndo && (
                            <button
                                type="button"
                                className="optical-key optical-key--secondary"
                                onClick={onUndo}
                                title="Undo last edit"
                            >
                                <Undo2 size={12} aria-hidden="true" />
                                <span>Undo</span>
                            </button>
                        )}
                        {onStop && (
                            <button
                                type="button"
                                className="optical-key optical-key--secondary"
                                onClick={onStop}
                                title="Stop audio output"
                            >
                                <Square size={11} fill="currentColor" aria-hidden="true" />
                                <span>Stop audio</span>
                            </button>
                        )}
                    </div>
                </div>

                <div
                    className="relative min-h-0 min-w-0 flex-1 cursor-text"
                    onClick={(e) => {
                        if (e.target !== textareaRef.current) {
                            textareaRef.current?.focus();
                        }
                    }}
                >
                    <div ref={scrollWrapRef} className="studio-scrollbar h-full min-h-0 w-full overflow-auto">
                        <div
                            className="relative min-w-full"
                            style={{
                                minHeight: '100%',
                                height: `${editorContentHeight}px`,
                                width: `${editorContentWidthCh}ch`,
                            }}
                        >
                            {/* Inline warm-brass stem / AI draft highlight box */}
                            {highlightedSection && (
                                <div
                                    className={styles.aiDraftFrame}
                                    data-ai-draft-track={highlightedSection.track}
                                    style={{
                                        top: `${12 + highlightedSection.bodyStartLine * 24 - 2}px`,
                                        height: `${(highlightedSection.endLine - highlightedSection.bodyStartLine + 1) * 24 + 4}px`,
                                    }}
                                    aria-hidden="true"
                                >
                                    <span className={styles.aiDraftBadge}>
                                        <Sparkles size={11} />
                                        {aiDraftTrack ? `AI draft · ${highlightedSection.label} only` : `Active stem · ${highlightedSection.label}`}
                                    </span>
                                </div>
                            )}

                            <div
                                className={`${styles.editorNumbers} pointer-events-none absolute inset-y-0 left-0 z-20 w-14 border-r border-white/10 pr-2.5 pt-3 text-right font-mono text-xs leading-6 max-sm:w-10 max-sm:pr-1.5 select-none`}
                                aria-hidden="true"
                            >
                                {Array.from({ length: editorLineCount }).map((_, index) => {
                                    const stemAtLine = stemByBodyLine.get(index);
                                    const isActiveStem = stemAtLine && (stemAtLine === selectedTrack || Boolean(pulsingTracks[stemAtLine]));
                                    return (
                                        <div key={index} className={styles.gutterRow}>
                                            <span className={styles.gutterNum}>{index + 1}</span>
                                            {stemAtLine ? (
                                                <i
                                                    className={styles.stemLed}
                                                    data-stem-led={stemAtLine}
                                                    data-active={isActiveStem || playing ? 'true' : undefined}
                                                    data-selected={stemAtLine === selectedTrack ? 'true' : undefined}
                                                />
                                            ) : (
                                                <i className={styles.stemLedSpacer} />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Highlighted code view behind the textarea */}
                            <pre
                                ref={highlightRef}
                                className="strudel-code-highlight pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible whitespace-pre py-3 pl-[68px] pr-4 font-mono text-[13px] leading-6 text-[#eef2eb] max-sm:pl-12 max-sm:text-base max-sm:leading-6"
                                dangerouslySetInnerHTML={{ __html: combinedHtml }}
                                aria-hidden="true"
                            />

                            {/* Interactive transparent textarea on top */}
                            <textarea
                                ref={textareaRef}
                                id="strudel-code-editor"
                                name="strudelCode"
                                aria-label="Strudel code editor"
                                title="Run with Ctrl+Enter or ⌘+Enter. Press Escape then Tab to leave the editor."
                                className={`${styles.editorCursor} absolute inset-0 z-10 h-full w-full cursor-text resize-none overflow-hidden whitespace-pre border-none bg-transparent py-3 pl-[68px] pr-4 font-mono text-[13px] leading-6 text-transparent outline-none selection:bg-[#7ee058]/25 selection:text-transparent placeholder:text-[#788f7b] max-sm:pl-12 max-sm:text-base max-sm:leading-6`}
                                value={editableCode}
                                wrap="off"
                                onPaste={(e) => {
                                    setIsUserEditing(true);
                                    const text = e.clipboardData?.getData('text');
                                    console.log('[StrudelCodeView] Native paste received, length:', text?.length || 0);
                                }}
                                onChange={(e) => {
                                    const newValue = e.target.value;
                                    const cursorPos = e.target.selectionStart || newValue.length;
                                    handleCodeChange(newValue, true);

                                    // Trigger completion after 500ms of no typing
                                    if (completionTimeoutRef.current) {
                                        clearTimeout(completionTimeoutRef.current);
                                    }
                                    completionTimeoutRef.current = setTimeout(() => {
                                        console.log('[StrudelCodeView] Triggering completion fetch...');
                                        fetchCompletion(newValue, cursorPos);
                                    }, 500);

                                    resizeTextarea();
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        allowTabExit.current = true;
                                        setSuggestion('');
                                        return;
                                    }
                                    const leaveEditor = e.key === 'Tab' && (e.shiftKey || allowTabExit.current);
                                    allowTabExit.current = false;
                                    if (leaveEditor) return;

                                    // Run on Ctrl+Enter
                                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                        e.preventDefault();
                                        console.log('[StrudelCodeView] Manual run triggered');
                                        void runManual(editableCode);
                                        return;
                                    }

                                    // Handle Tab key (Accept suggestion OR Indent)
                                    if (e.key === 'Tab') {
                                        e.preventDefault(); // Always prevent focus loss

                                        if (suggestion) {
                                            // Accept AI suggestion
                                            const newValue = editableCode + suggestion;
                                            handleCodeChange(newValue, false);

                                            // Move cursor to end
                                            setTimeout(() => {
                                                if (textareaRef.current) {
                                                    textareaRef.current.selectionStart = newValue.length;
                                                    textareaRef.current.selectionEnd = newValue.length;
                                                }
                                            }, 0);
                                        } else {
                                            // Insert indentation (2 spaces)
                                            const start = e.currentTarget.selectionStart;
                                            const end = e.currentTarget.selectionEnd;
                                            const newValue = editableCode.substring(0, start) + '  ' + editableCode.substring(end);

                                            handleCodeChange(newValue, true);

                                            // Move cursor after spaces
                                            setTimeout(() => {
                                                if (textareaRef.current) {
                                                    textareaRef.current.selectionStart = start + 2;
                                                    textareaRef.current.selectionEnd = start + 2;
                                                }
                                            }, 0);
                                        }
                                        return;
                                    }

                                }}
                                placeholder="// Type Strudel code here...
// Example: note(m(&quot;c3 ~ c3 ~&quot;)).s(&quot;square&quot;)
// Try: stack(note(m(&quot;c3*4&quot;)).s(&quot;square&quot;), note(m(&quot;c5*8&quot;)).s(&quot;square&quot;).decay(0.02))
// Press Tab to accept AI suggestions"
                                spellCheck={false}
                                autoComplete="off"
                                autoCorrect="off"
                                autoCapitalize="off"
                            />
                        </div>
                    </div>
                </div>

                <div className={styles.editorFooter} role="status" aria-live="polite">
                    <span className={styles.footerItem} data-valid={syntaxReport.valid ? 'true' : 'false'}>
                        <CheckCircle2 size={12} aria-hidden="true" />
                        <span>{syntaxReport.message}</span>
                    </span>
                    <span className={styles.footerDivider} aria-hidden="true" />
                    <span className={styles.footerItem} data-ready={isAudioReady ? 'true' : undefined}>
                        <i className={styles.footerDot} data-ready={isAudioReady ? 'true' : undefined} />
                        <span>{isAudioReady ? 'Audio engine ready' : 'Audio idle'}</span>
                    </span>
                    <span className={styles.footerDivider} aria-hidden="true" />
                    <span className={styles.footerMetric}>{syntaxReport.activePatterns} active {syntaxReport.activePatterns === 1 ? 'pattern' : 'patterns'}</span>
                    {typeof bpm === 'number' && (
                        <>
                            <span className={styles.footerDivider} aria-hidden="true" />
                            <span className={styles.footerMetric}>{Math.round(bpm)} BPM</span>
                        </>
                    )}
                    {musicalKey && (
                        <>
                            <span className={styles.footerDivider} aria-hidden="true" />
                            <span className={styles.footerMetric}>{musicalKey}</span>
                        </>
                    )}
                    <span className={styles.footerShortcut}>Ctrl / Cmd + Enter to run</span>
                </div>
            </div>

        </div>
    );
}

export function highlightStrudelHtml(code: string): string {
    return highlightJS(code);
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function highlightJS(code: string): string {
    const escaped = escapeHtml(code);
    // Comment group: (\/\/[^\n]*)
    // String group: ('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)
    // Number group: (\b\d+(?:\.\d+)?\b)
    // Keyword group: (\b(?:const|let|var|function|return|import|export)\b)
    // Function/Method group: (\b(?:stack|s|gain|hpf|lpf|note|m|att|decay|room|slow|sound|sample|seq|cat|sine|saw|tri|square|pink|noise|cosine|rand|vowel|distort|resonance|delay|bandpass|highpass|lowpass|pan|speed|coarse|mix|room|size)\b)
    const tokenRegex = /(\/\/[^\n]*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|(\b(?:const|let|var|function|return|import|export)\b)|(\b(?:stack|s|gain|hpf|lpf|note|m|att|decay|sustain|release|room|slow|fast|sound|sample|seq|cat|sine|saw|tri|square|pink|noise|cosine|rand|range|vowel|distort|resonance|delay|bandpass|highpass|lowpass|bandf|cutoff|pan|speed|coarse|mix|size|velocity|trans|add|rev|jux|crush|phaser|chorus|tremolo|leslie|acidenv)\b)|([().,{}\[\]])|(&lt;|&gt;|=&gt;|[-+*/=])/g;

    return escaped.replace(tokenRegex, (match, comment, string, number, keyword, func, punctuation, operator) => {
        if (comment) {
            return `<span class="strudel-token strudel-token-comment">${comment}</span>`;
        }
        if (string) {
            return `<span class="strudel-token strudel-token-string">${string}</span>`;
        }
        if (number) {
            return `<span class="strudel-token strudel-token-number">${number}</span>`;
        }
        if (keyword) {
            return `<span class="strudel-token strudel-token-keyword">${keyword}</span>`;
        }
        if (func) {
            return `<span class="strudel-token strudel-token-function">${func}</span>`;
        }
        if (punctuation) {
            return `<span class="strudel-token strudel-token-punctuation">${punctuation}</span>`;
        }
        if (operator) {
            return `<span class="strudel-token strudel-token-operator">${operator}</span>`;
        }
        return match;
    });
}
