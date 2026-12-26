'use client';

import dynamic from 'next/dynamic';
import { createPortal } from 'react-dom';
import { useEffect, useState, useRef, useCallback, useMemo, useSyncExternalStore, type DragEvent, type KeyboardEvent } from 'react';
import { AudioLines, CheckCircle2, Clipboard, Copy, Play, Sparkles, Square, Undo2, VolumeX, Wand2, WrapText, X, Zap } from 'lucide-react';
import type { InstrumentType, SonicSessionState } from '@/types/sonic';
import { formatStrudelDisplayCode, subscribeScheduledHaps, type DrumSampleStatus } from '@/lib/strudel/engine';
import { ownSoundFacts, ownSoundLine, ownSounds, type OwnSound } from '@/lib/audio/ownSounds';
import { meterOf, METERS, quartersIn, withMeter } from '@/lib/strudel/meter';
import { isRegisteredSound } from '@/lib/audio/studioSampleLoader';
import { parseCodeStemSections, validateVibeCoderSyntax } from '@/lib/studio/codeStemSections';
import type { FoundSound } from '@/lib/studio/soundFinder';
import { closestSound, missingSounds, noSoundCalled, soundAt, type MissingSound } from '@/lib/studio/soundNames';
import { expandStrudelCompletion, strudelCompletionRange, type StrudelCompletion } from '@/lib/strudel/editorCompletions';
import styles from './StudioChannels.module.css';
import '@/styles/optical-key.css';

const NO_SOUNDS: readonly OwnSound[] = [];
const SoundFinder = dynamic(() => import('./SoundFinder'), { ssr: false });

export interface CodeDraftTab {
    id: string;
    label: string;
    active: boolean;
    closable?: boolean;
}

interface StrudelCodeViewProps {
    code: string;
    tracks?: SonicSessionState['tracks'];
    isConnected?: boolean;
    onCodeChange: (code: string) => void;
    onRun?: (code: string) => void | Promise<void>;
    selectedTrack?: InstrumentType;
    aiDraftTrack?: InstrumentType | null;
    playing?: boolean;
    isAudioReady?: boolean;
    drumSampleStatus?: DrumSampleStatus;
    bpm?: number;
    musicalKey?: string | null;
    onUndo?: () => void;
    onStop?: () => void;
    draftTabs?: CodeDraftTab[];
    onSelectDraftTab?: (id: string) => void;
    onCloseDraftTab?: (id: string) => void;
}

interface CompletionMenu {
    source: string;
    caret: number;
    from: number;
    to: number;
    options: StrudelCompletion[];
    active: number;
}

export function StrudelCodeView({
    code: editableCode,
    onCodeChange,
    onRun,
    selectedTrack,
    aiDraftTrack,
    playing = false,
    isAudioReady = false,
    drumSampleStatus = 'idle',
    bpm,
    musicalKey,
    onUndo,
    onStop,
    draftTabs,
    onSelectDraftTab,
    onCloseDraftTab,
}: StrudelCodeViewProps) {
    const [lastRunError, setRunError] = useState<{ source: string; message: string } | null>(null);
    const runError = lastRunError?.source === editableCode ? lastRunError.message : null;
    const runSequence = useRef(0);
    const [menu, setMenu] = useState<CompletionMenu | null>(null);
    const activeMenu = menu?.source === editableCode ? menu : null;
    const listRef = useRef<HTMLDivElement>(null);
    const [isLoadingCompletion, setIsLoadingCompletion] = useState(false);
    const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
    const [pasteFeedback, setPasteFeedback] = useState<string | null>(null);
    const [liveCoding, setLiveCoding] = useState(false);
    const [softWrap, setSoftWrap] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.innerWidth < 768 : false,
    );
    const [pulsingTracks, setPulsingTracks] = useState<Partial<Record<InstrumentType, number>>>({});
    const previousTrack = useRef(selectedTrack);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const scrollWrapRef = useRef<HTMLDivElement | null>(null);
    const completionRequest = useRef<AbortController | null>(null);
    const autoRunTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const allowTabExit = useRef(false);
    /** Where the sound finder is open: beside the code, so the code stays in view. */
    const [finderHost, setFinderHost] = useState<Element | null>(null);
    const [caret, setCaret] = useState(0);
    const soundsKey = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const list = listRef.current;
        const row = activeMenu && list?.children[activeMenu.active];
        if (list && row instanceof HTMLElement) {
            if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
            else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
                list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
            }
        }
    }, [activeMenu]);

    const stemSections = useMemo(() => parseCodeStemSections(editableCode), [editableCode]);
    const syntaxReport = useMemo(() => validateVibeCoderSyntax(editableCode), [editableCode]);
    // Half a name is not a mistake yet, so look for unknown sounds once typing pauses.
    const [checkedCode, setCheckedCode] = useState(editableCode);
    useEffect(() => {
        const pause = setTimeout(() => setCheckedCode(editableCode), 600);
        return () => clearTimeout(pause);
    }, [editableCode]);
    const own = useSyncExternalStore(ownSounds.subscribe, ownSounds.snapshot, () => NO_SOUNDS);
    const [ownNote, setOwnNote] = useState<{ text: string; ok: boolean } | null>(null);
    useEffect(() => { void ownSounds.restore(); }, []);
    // `own` counts too: the musician's sounds of an earlier visit arrive a moment after the code.
    const missing = useMemo(() => own && checkedCode === editableCode ? missingSounds(checkedCode, isRegisteredSound) : [], [checkedCode, editableCode, own]);
    const replacement = missing.length ? closestSound(missing[0].name) : undefined;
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
        if (selectedTrack === previousTrack.current) return;
        previousTrack.current = selectedTrack;
        if (!selectedTrack || !scrollWrapRef.current) return;
        const sec = stemSections.find((s) => s.track === selectedTrack);
        if (!sec) return;
        const targetTop = Math.max(0, sec.headerLine * 24 - 36);
        scrollWrapRef.current.scrollTo({ top: targetTop, behavior: 'smooth' });
    }, [selectedTrack, stemSections]);

    // Keep the active cursor line scrolled above the on-screen keyboard on mobile.
    const scrollCaretIntoView = useCallback(() => {
        const textarea = textareaRef.current;
        const scroller = scrollWrapRef.current;
        if (!textarea || !scroller || document.activeElement !== textarea) return;
        const pos = textarea.selectionStart ?? 0;
        const lineIndex = textarea.value.slice(0, pos).split('\n').length - 1;
        const approxCaretTop = 12 + lineIndex * 24;
        const viewTop = scroller.scrollTop;
        const viewHeight = scroller.clientHeight;
        if (viewHeight <= 0) return;
        if (approxCaretTop < viewTop + 28) {
            scroller.scrollTop = Math.max(0, approxCaretTop - 28);
        } else if (approxCaretTop > viewTop + viewHeight - 56) {
            scroller.scrollTop = Math.max(0, approxCaretTop - viewHeight + 68);
        }
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined' || !window.visualViewport) return;
        const vv = window.visualViewport;
        const onViewportResize = () => {
            requestAnimationFrame(scrollCaretIntoView);
        };
        vv.addEventListener('resize', onViewportResize);
        return () => vv.removeEventListener('resize', onViewportResize);
    }, [scrollCaretIntoView]);

    const runManual = useCallback(async (source: string) => {
        if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
        const sequence = ++runSequence.current;
        const report = validateVibeCoderSyntax(source);
        if (!report.valid) {
            setRunError({ source, message: report.message });
            return;
        }
        try {
            await onRun?.(source);
            if (sequence === runSequence.current) setRunError(null);
        } catch (error) {
            if (sequence === runSequence.current) {
                setRunError({ source, message: error instanceof Error ? error.message : 'The studio could not play this code.' });
            }
        }
    }, [onRun]);

    useEffect(() => () => {
        if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
        completionRequest.current?.abort();
    }, []);

    const dismissCompletion = useCallback(() => {
        completionRequest.current?.abort();
        completionRequest.current = null;
        setIsLoadingCompletion(false);
        setMenu(null);
    }, []);

    const handleCodeChange = useCallback((newValue: string, triggerAutoRun = true) => {
        dismissCompletion();
        onCodeChange(newValue);
        if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
        if (triggerAutoRun && liveCoding && validateVibeCoderSyntax(newValue).valid) {
            autoRunTimeoutRef.current = setTimeout(() => void runManual(newValue), 800);
        }
    }, [dismissCompletion, onCodeChange, runManual, liveCoding]);

    function suggestLocal(field: HTMLTextAreaElement, explicit = false) {
        if (field.selectionStart !== field.selectionEnd) return;
        const range = strudelCompletionRange(field.value, field.selectionStart, explicit);
        setMenu(range ? { ...range, options: range.options.slice(0, 8), active: 0, source: field.value, caret: field.selectionStart } : null);
    }

    async function suggestWithAI(field: HTMLTextAreaElement) {
        dismissCompletion();
        const source = field.value;
        const caret = field.selectionStart;
        if (!source || caret !== field.selectionEnd) return;
        const controller = new AbortController();
        completionRequest.current = controller;
        setIsLoadingCompletion(true);
        try {
            const response = await fetch('/api/complete', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: source, cursorPosition: caret }), signal: controller.signal,
            });
            if (!response.ok) return;
            const { completion } = await response.json();
            if (!controller.signal.aborted && typeof completion === 'string' && completion
                && document.activeElement === field && field.value === source && field.selectionStart === caret && field.selectionEnd === caret) {
                setMenu({ source, caret, from: caret, to: caret, active: 0,
                    options: [{ label: completion, type: 'constant', detail: 'AI suggestion' }] });
            }
        } catch {
            // Local suggestions remain available when an inference request fails or is cancelled.
        } finally {
            if (completionRequest.current === controller) {
                completionRequest.current = null;
                setIsLoadingCompletion(false);
            }
        }
    }

    function insertAt(field: HTMLTextAreaElement, from: number, to: number, text: string, start: number, end: number) {
        field.focus();
        field.setSelectionRange(from, to);
        // Native insertion keeps the accepted change on the browser's typing undo stack.
        if (!document.execCommand('insertText', false, text)) {
            field.setRangeText(text, from, to, 'end');
            handleCodeChange(field.value);
        }
        field.setSelectionRange(from + start, from + end);
        dismissCompletion();
    }

    function acceptCompletion(index: number) {
        const field = textareaRef.current;
        if (!field || !activeMenu || field.value !== activeMenu.source
            || field.selectionStart !== activeMenu.caret || field.selectionEnd !== activeMenu.caret) return;
        const insertion = expandStrudelCompletion(activeMenu.options[index], field.value.slice(activeMenu.to));
        insertAt(field, activeMenu.from, activeMenu.to, insertion.text, insertion.start, insertion.end);
    }

    function editorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (event.nativeEvent.isComposing) return;
        const { key, currentTarget } = event;
        if (key === 'Escape') {
            dismissCompletion();
            allowTabExit.current = true;
            return;
        }
        const leaveEditor = key === 'Tab' && (event.shiftKey || allowTabExit.current);
        allowTabExit.current = false;
        if (leaveEditor) return;
        if (key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            dismissCompletion();
            void runManual(currentTarget.value);
        } else if (event.code === 'Space' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            if (event.altKey) void suggestWithAI(currentTarget);
            else suggestLocal(currentTarget, true);
        } else if (activeMenu && (key === 'ArrowDown' || key === 'ArrowUp')) {
            event.preventDefault();
            const count = activeMenu.options.length;
            setMenu({ ...activeMenu, active: (activeMenu.active + (key === 'ArrowDown' ? 1 : count - 1)) % count });
        } else if (activeMenu && (key === 'Tab' || key === 'Enter')) {
            event.preventDefault();
            acceptCompletion(activeMenu.active);
        } else if (key === 'Tab') {
            event.preventDefault();
            insertAt(currentTarget, currentTarget.selectionStart, currentTarget.selectionEnd, '  ', 2, 2);
        }
    }

    const repair = syntaxReport.repair;
    const canRepair = repair !== undefined && repair !== editableCode && validateVibeCoderSyntax(repair).valid;

    const editorLines = useMemo(() => editableCode.split('\n'), [editableCode]);
    const editorLineCount = Math.max(16, editorLines.length + 4);
    const editorContentHeight = editorLineCount * 24 + 24;
    const editorContentWidthCh = Math.max(112, ...editorLines.map((line) => line.length + 20));

    const markedCode = useMemo(() => markMissing(editableCode, missing), [editableCode, missing]);
    const highlightedCode = useMemo(() => softWrap ? '' : highlightJS(markedCode), [markedCode, softWrap]);
    const wrappedLineHtml = useMemo(() => softWrap ? markedCode.split('\n').map(line => highlightJS(line) || '\u200b') : [], [markedCode, softWrap]);
    const useClosestSound = () => handleCodeChange(missing.filter(({ name }) => name === missing[0].name)
        .reduceRight((code, { from, to }) => code.slice(0, from) + replacement + code.slice(to), editableCode));

    const soundHere = finderHost ? soundAt(editableCode, caret) : null;
    const meter = meterOf(editableCode), barQuarters = quartersIn(meter ?? '4/4');
    const addOwnSounds = async (files: File[]) => {
        for (const file of files) {
            setOwnNote({ text: `Reading ${file.name}…`, ok: true });
            try {
                const { sound, kept } = await ownSounds.add(file, barQuarters);
                setOwnNote({ text: `${sound.name} is ready. ${ownSoundFacts(sound)}.${kept ? '' : ' This browser can’t store it, so it lasts until you close the page.'}`, ok: true });
            } catch (error) { setOwnNote({ text: error instanceof Error ? error.message : `${file.name} could not be read.`, ok: false }); }
        }
    };
    const dropSounds = (event: DragEvent<HTMLElement>) => {
        const files = [...event.dataTransfer.files];
        if (!files.length) return;
        event.preventDefault();
        setFinderHost(event.currentTarget.closest('[data-code-split]') ?? document.body);
        void addOwnSounds(files);
    };
    const placeSound = async (sound: Pick<FoundSound, 'name'>, line?: string) => {
        if (soundHere) {
            handleCodeChange(editableCode.slice(0, soundHere.from) + sound.name + editableCode.slice(soundHere.to));
            setCaret(soundHere.from);
            return;
        }
        const text = line ?? (await import('@/lib/studio/soundFinder')).soundExample(sound as FoundSound);
        await navigator.clipboard.writeText(text).then(() => setCopyFeedback('Copied!'), () => setCopyFeedback('Not copied'));
        setTimeout(() => setCopyFeedback(null), 2000);
    };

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

    async function pasteCodeFromClipboard() {
        const field = textareaRef.current;
        if (!field) return;
        const source = field.value;
        const start = field.selectionStart, end = field.selectionEnd;
        try {
            const text = await navigator.clipboard.readText();
            if (!text || textareaRef.current !== field || field.value !== source
                || field.selectionStart !== start || field.selectionEnd !== end) return;
            insertAt(field, start, end, text, text.length, text.length);
            setPasteFeedback('Pasted!');
            setTimeout(() => setPasteFeedback(null), 2000);
        } catch {
            field.focus();
            setPasteFeedback('Press Ctrl+V');
            setTimeout(() => setPasteFeedback(null), 2500);
        }
    }

    function undoEditorChange() {
        textareaRef.current?.focus();
        if (!document.execCommand('undo')) onUndo?.();
    }

    const replaceWorkspaceCode = useCallback(() => {
        handleCodeChange(formatStrudelDisplayCode(editableCode), false);
    }, [editableCode, handleCodeChange]);

    const stemByBodyLine = useMemo(() => {
        const map = new Map<number, InstrumentType>();
        for (const sec of stemSections) {
            map.set(sec.bodyStartLine, sec.track);
        }
        return map;
    }, [stemSections]);

    return (
        <div className={`${styles.editor} relative flex h-full min-h-0 min-w-0 flex-col font-mono text-[13px]`}>
            {runError && (
                <div role="alert" className={styles.editorErrorBar}>
                    <div>{runError}</div>
                    {canRepair && <button
                        type="button"
                        onClick={() => { handleCodeChange(repair); setRunError(null); }}
                        className={styles.editorErrorBtn}
                    >
                        Auto-Fix
                    </button>}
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

                <div className={styles.editorToolbar} data-testid="vibecoder-editor-toolbar">
                    <div className={styles.toolbarPrimary}>
                        <button
                            type="button"
                            data-code-run-mix="true"
                            className={`optical-key optical-key--alive ${styles.runMix}`}
                            title="Run mix (Ctrl+Enter or ⌘+Enter)"
                            onClick={() => void runManual(editableCode)}
                        >
                            <Play size={12} fill="currentColor" aria-hidden="true" />
                            <span>Run mix</span>
                        </button>
                        {onStop && (
                            <button
                                type="button"
                                data-code-stop="true"
                                className="optical-key optical-key--secondary"
                                onClick={() => {
                                    if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
                                    onStop();
                                }}
                                aria-label="Stop audio"
                                title="Stop audio output"
                            >
                                <Square size={11} fill="currentColor" aria-hidden="true" />
                                <span className={styles.stopFull}>Stop audio</span>
                                <span className={styles.stopShort} aria-hidden="true">Stop</span>
                            </button>
                        )}
                        {isLoadingCompletion && (
                            <span className={styles.suggestStatus}>
                                <span className={styles.editorSuggestDot} />
                                <span>Suggesting</span>
                            </span>
                        )}
                    </div>

                    <div className={styles.toolbarSecondary}>
                        <button
                            ref={soundsKey}
                            type="button"
                            data-code-sounds="true"
                            className="optical-key optical-key--secondary"
                            onClick={event => {
                                setCaret(textareaRef.current?.selectionStart ?? 0);
                                setFinderHost(finderHost ? null : event.currentTarget.closest('[data-code-split]') ?? document.body);
                            }}
                            aria-expanded={finderHost !== null}
                            aria-label="Find a sound"
                            title="Search, preview and use any sound"
                        >
                            <AudioLines size={13} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>Sounds</span>
                        </button>
                        <label className={styles.liveToggle} title="Auto-run while typing">
                            <input id="code-live-typing" name="code-live-typing" type="checkbox" aria-label="Live typing" checked={liveCoding} onChange={(event) => {
                                if (autoRunTimeoutRef.current) clearTimeout(autoRunTimeoutRef.current);
                                setLiveCoding(event.target.checked);
                            }} />
                            <Zap size={12} className={styles.liveIcon} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>Live typing</span>
                        </label>
                        <button
                            type="button"
                            className={`optical-key ${softWrap ? 'optical-key--alive' : 'optical-key--secondary'}`}
                            aria-pressed={softWrap}
                            aria-label={softWrap ? 'Disable line wrap' : 'Enable line wrap'}
                            title={softWrap ? 'Soft line wrap: ON' : 'Soft line wrap: OFF'}
                            data-wrap-toggle="true"
                            onClick={() => setSoftWrap((prev) => !prev)}
                        >
                            <WrapText size={13} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>Wrap</span>
                        </button>
                        <button
                            type="button"
                            className="optical-key optical-key--secondary"
                            onClick={replaceWorkspaceCode}
                            aria-label="Format source"
                            title="Format and sync source"
                        >
                            <Wand2 size={13} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>Format source</span>
                        </button>
                        <button
                            type="button"
                            className="optical-key optical-key--secondary"
                            onClick={pasteCodeFromClipboard}
                            aria-label="Paste code"
                            title="Paste at the cursor or replace the selection"
                        >
                            <Clipboard size={13} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>{pasteFeedback || 'Paste'}</span>
                        </button>
                        {onUndo && (
                            <button
                                type="button"
                                data-code-undo="true"
                                className="optical-key optical-key--secondary"
                                onClick={undoEditorChange}
                                aria-label="Undo last edit"
                                title="Undo last edit"
                            >
                                <Undo2 size={13} aria-hidden="true" />
                                <span className={styles.toolbarBtnLabel}>Undo</span>
                            </button>
                        )}
                        <button
                            type="button"
                            data-code-copy="true"
                            className="optical-key optical-key--secondary"
                            onClick={copyCodeToClipboard}
                            aria-label="Copy code"
                            title="Copy code"
                        >
                            <Copy size={13} aria-hidden="true" />
                            <span className={styles.toolbarBtnLabel}>{copyFeedback || 'Copy'}</span>
                        </button>
                    </div>
                </div>

                <div
                    className={`${styles.codeCanvasHost} relative min-h-0 min-w-0 flex-1 cursor-text`}
                    data-code-canvas="true"
                    data-soft-wrap={softWrap ? 'true' : 'false'}
                >
                    <div ref={scrollWrapRef} className="studio-scrollbar h-full min-h-0 w-full overflow-auto">
                        <div className={softWrap ? styles.wrapStage : 'relative min-w-full'}
                            style={softWrap ? undefined : { minHeight: '100%', height: editorContentHeight, width: editorContentWidthCh + 'ch' }}>
                            {softWrap ? (
                                <div className={styles.wrapMirror} aria-hidden="true">
                                    {wrappedLineHtml.map((lineHtml, index) => {
                                        const stemAtLine = stemByBodyLine.get(index);
                                        const isActiveStem = stemAtLine && (stemAtLine === selectedTrack || Boolean(pulsingTracks[stemAtLine]));
                                        return (
                                            <div key={index} className={styles.wrapLineRow}>
                                                <div className={`${styles.editorNumbers} ${styles.wrapGutter}`}>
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
                                                <div
                                                    className={`${styles.wrapCode} strudel-code-highlight`}
                                                    dangerouslySetInnerHTML={{ __html: lineHtml }}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : <>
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
                                    className="strudel-code-highlight pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible whitespace-pre py-3 pl-[68px] pr-4 font-mono text-[13px] leading-6 text-[#eef2eb] max-sm:pl-12 max-sm:text-[13px] max-sm:leading-6"
                                    dangerouslySetInnerHTML={{ __html: highlightedCode }}
                                    aria-hidden="true"
                                />
                            </>}
                            <textarea
                                ref={textareaRef}
                                id="strudel-code-editor"
                                name="strudelCode"
                                aria-label="Strudel code editor"
                                aria-autocomplete="list"
                                aria-controls={activeMenu ? 'strudel-completions' : undefined}
                                aria-activedescendant={activeMenu ? 'strudel-completion-' + activeMenu.active : undefined}
                                title="Ctrl+Space for Strudel suggestions. Ctrl+Alt+Space for AI. Ctrl+Enter or ⌘+Enter to run. Escape then Tab leaves the editor."
                                className={softWrap ? styles.wrapTextarea : styles.sourceTextarea}
                                value={editableCode}
                                wrap={softWrap ? 'soft' : 'off'}
                                onPointerDown={dismissCompletion}
                                onBlur={dismissCompletion}
                                onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
                                onDrop={dropSounds}
                                onSelect={event => {
                                    const field = event.currentTarget;
                                    setCaret(field.selectionStart);
                                    if (activeMenu && (field.selectionStart !== activeMenu.caret || field.selectionEnd !== activeMenu.caret)) dismissCompletion();
                                }}
                                onChange={event => {
                                    const field = event.currentTarget;
                                    handleCodeChange(field.value);
                                    if (!(event.nativeEvent as InputEvent).isComposing) suggestLocal(field);
                                    requestAnimationFrame(scrollCaretIntoView);
                                }}
                                onKeyDown={editorKeyDown}
                                onKeyUp={() => requestAnimationFrame(scrollCaretIntoView)}
                                placeholder="// Type Strudel code here…"
                                spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off"
                            />
                        </div>
                    </div>
                    {activeMenu && <div ref={listRef} className={styles.completions} role="listbox" aria-label="Strudel suggestions" id="strudel-completions">
                        {activeMenu.options.map((option, index) => <button
                            key={option.label} type="button" role="option" tabIndex={-1} id={'strudel-completion-' + index}
                            aria-selected={activeMenu.active === index}
                            onMouseDown={event => event.preventDefault()} onClick={() => acceptCompletion(index)}
                        ><strong>{option.label}</strong><small>{option.detail}</small></button>)}
                    </div>}
                    {finderHost && createPortal(<SoundFinder
                        replaces={soundHere?.name ?? null}
                        musicPlaying={playing}
                        own={own}
                        barQuarters={barQuarters}
                        ownNote={ownNote}
                        onAddFiles={files => void addOwnSounds(files)}
                        onUse={sound => void placeSound(sound)}
                        onUseOwn={sound => void placeSound(sound, ownSoundLine(sound))}
                        onClose={() => { setFinderHost(null); soundsKey.current?.focus(); }}
                    />, finderHost)}
                </div>

                <div className={styles.editorFooter} role="status" aria-live="polite">
                    {syntaxReport.valid && missing.length > 0 ? (
                        <span className={styles.footerItem} data-valid="false" data-missing-sound={missing[0].name}>
                            <VolumeX size={12} aria-hidden="true" />
                            <span>{noSoundCalled(missing[0].name)}</span>
                            {replacement && <button type="button" className={styles.footerFix} onClick={useClosestSound}>Use {replacement}</button>}
                        </span>
                    ) : (
                        <span className={styles.footerItem} data-valid={syntaxReport.valid ? 'true' : 'false'}>
                            <CheckCircle2 size={12} aria-hidden="true" />
                            <span>{syntaxReport.message}</span>
                        </span>
                    )}
                    <span className={styles.footerDivider} aria-hidden="true" />
                    <span className={styles.footerItem} data-ready={isAudioReady ? 'true' : undefined}>
                        <i className={styles.footerDot} data-ready={isAudioReady ? 'true' : undefined} />
                        <span>{isAudioReady ? 'Audio engine ready' : 'Audio idle'}</span>
                    </span>
                    {(isAudioReady || drumSampleStatus !== 'idle') && (
                        <>
                            <span className={styles.footerDivider} aria-hidden="true" />
                            <span className={styles.footerMetric} data-drum-samples={drumSampleStatus === 'samples' ? 'samples' : 'fallback'}>
                                {drumSampleStatus === 'samples' ? 'Drums: samples' : 'Drums: synth fallback'}
                            </span>
                        </>
                    )}
                    <span className={styles.footerDivider} aria-hidden="true" />
                    <span className={styles.footerMetric}>{syntaxReport.activePatterns} active {syntaxReport.activePatterns === 1 ? 'pattern' : 'patterns'}</span>
                    {typeof bpm === 'number' && (
                        <>
                            <span className={styles.footerDivider} aria-hidden="true" />
                            <span className={styles.footerMetric}>{Math.round(bpm)} BPM</span>
                        </>
                    )}
                    <select className={styles.footerMeter} value={meter ?? ''} aria-label="Meter" title="Beats in a bar. BPM counts quarter notes." data-code-meter={meter ?? 'unknown'} onChange={event => handleCodeChange(withMeter(editableCode, event.target.value))}>
                        {!meter && <option value="" disabled>Meter?</option>}
                        {[...METERS, ...(meter && !(METERS as readonly string[]).includes(meter) ? [meter] : [])].map(each => <option key={each} value={each}>{each}</option>)}
                    </select>
                    {musicalKey && (
                        <>
                            <span className={styles.footerDivider} aria-hidden="true" />
                            <span className={styles.footerMetric}>{musicalKey}</span>
                        </>
                    )}
                    <span className={styles.footerShortcut}>Ctrl+Space to suggest · Ctrl / Cmd + Enter to run</span>
                </div>
            </div>

        </div>
    );
}

/** Private characters around each unknown sound, which the highlighter turns into an underline. */
const MISSING_START = '\ue000', MISSING_END = '\ue001';
function markMissing(code: string, missing: MissingSound[]): string {
    return missing.reduceRight((text, { from, to }) => text.slice(0, from) + MISSING_START + text.slice(from, to) + MISSING_END + text.slice(to), code);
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
            const text = string.replaceAll(MISSING_START, '<span class="strudel-missing-sound">').replaceAll(MISSING_END, '</span>');
            return `<span class="strudel-token strudel-token-string">${text}</span>`;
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
