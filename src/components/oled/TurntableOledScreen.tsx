'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { HomeVoiceControls } from '@/components/HomeVoiceControls';
import { useWorkstationStore, type OledTab } from '@/store/useWorkstationStore';
import { OledCodeMirrorEditor, runOledCode } from './OledCodeMirrorEditor';
import { OledCodeAssistant } from './OledCodeAssistant';
import { inspectStrudel } from './strudelCodeAssist';
import { OledArrangeView, OledGardenView, OledMixView } from './OledSubViews';
import { OledSpectrumAndMeters } from './OledSpectrumAndMeters';
import styles from './TurntableOledScreen.module.css';

const VIEW_LABELS: Record<OledTab, string> = {
    code: 'LIVE STRUDEL CODE',
    mix: 'STEM MIXER',
    arrange: 'ARRANGEMENT',
    garden: 'SOUND GARDEN',
};

const swallow = (event: { stopPropagation(): void }) => event.stopPropagation();

/** Interactive glass display for the projected hardware and compact layouts. */
export function TurntableOledScreen({ compact = false }: { compact?: boolean }) {
    const bpm = useWorkstationStore(state => state.bpm);
    const musicalKey = useWorkstationStore(state => state.musicalKey);
    const tab = useWorkstationStore(state => state.oledTab);
    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const isCueing = useWorkstationStore(state => state.isCueing);
    const validationError = useWorkstationStore(state => state.validationError);
    const audioError = useWorkstationStore(state => state.audioError);
    const selected = useWorkstationStore(state => state.selectedStem);
    const setTab = useWorkstationStore(state => state.setOledTab);
    const code = useWorkstationStore(state => state.code);
    const editor = useRef<EditorView | null>(null);
    const screen = useRef<HTMLElement>(null);
    const expandButton = useRef<HTMLButtonElement>(null);
    const [expanded, setExpanded] = useState(false);
    const [assist, setAssist] = useState(false);
    const issues = useMemo(() => inspectStrudel(code), [code]);
    const issue = issues[0];
    const diagnostic = (tab === 'code' && (issue?.message || validationError)) || audioError;

    // Keep the same editor, selection and history when the browser promotes the screen to its top layer.
    const expand = () => {
        const el = screen.current;
        if (!el || el.matches(':popover-open')) return;
        el.setAttribute('popover', 'auto');
        el.showPopover();
        setExpanded(true);
    };
    useEffect(() => {
        const el = screen.current;
        if (!el) return;
        const changed = () => {
            const open = el.matches(':popover-open');
            setExpanded(open);
            if (!open) {
                el.removeAttribute('popover');
                setAssist(false);
                expandButton.current?.focus({ preventScroll: true });
            }
            editor.current?.requestMeasure();
        };
        el.addEventListener('toggle', changed);
        return () => el.removeEventListener('toggle', changed);
    }, []);
    const returnToCode = () => {
        setTab('code');
        requestAnimationFrame(() => { editor.current?.requestMeasure(); editor.current?.focus(); });
    };
    const quickFix = () => {
        if (!issue?.fix || !editor.current) return;
        editor.current.dispatch({ changes: { from: issue.from, to: issue.to, insert: issue.fix.replacement }, userEvent: 'input.fix' });
        editor.current.focus();
    };

    return <section ref={screen} className={`${styles.screen}${compact ? ` ${styles.compact}` : ''}`} data-expanded={expanded || undefined}
        data-testid="turntable-oled" aria-label="Turntable OLED screen"
        onPointerDown={swallow} onKeyDown={event => {
            swallow(event);
            if (event.key === 'Escape' && !event.defaultPrevented && !expanded && tab !== 'code') returnToCode();
        }} onKeyUp={swallow}>
        <div className={styles.heading}>
        <header className={styles.status}>
            <span className={styles.liveChip} data-live={isPlaying || undefined}>{isPlaying ? '● LIVE' : isCueing ? '● CUEING' : '● STANDBY'}</span>
            <span className={styles.statusValue}>{bpm} BPM</span>
            <span className={styles.statusValue}>{musicalKey.toUpperCase()}</span>
            <span className={styles.statusLabel}>{VIEW_LABELS[tab]}{tab === 'code' && selected ? ' · ' + selected : ''}</span>
            <span className={styles.actions}>
                {tab === 'code' ? <>
                    <button type="button" onClick={() => setTab('mix')}>Mixer</button>
                    <button type="button" onClick={() => { expand(); setAssist(!assist); }} aria-expanded={assist}>Code assist</button>
                    <button type="button" onClick={runOledCode} className={styles.commit} title="Run Strudel code (Ctrl/⌘ + Enter)">Run</button>
                </> : <button type="button" onClick={returnToCode}>Back to code</button>}
                <button ref={expandButton} type="button" aria-expanded={expanded} onClick={() => {
                    if (expanded) screen.current?.hidePopover();
                    else { expand(); requestAnimationFrame(() => { editor.current?.requestMeasure(); if (tab === 'code') editor.current?.focus(); }); }
                }}>{expanded ? 'Collapse' : 'Expand'}</button>
            </span>
        </header>
        <HomeVoiceControls/>
        </div>
        <div className={styles.pane} data-pane={tab}>
            <div className={styles.codeWorkspace} hidden={tab !== 'code'}>
                <div className={styles.codePane}>
                    <OledCodeMirrorEditor editorRef={editor}/>
                    {tab === 'code' && <OledSpectrumAndMeters/>}
                </div>
                {assist && tab === 'code' && <OledCodeAssistant editorRef={editor} onClose={() => { setAssist(false); editor.current?.focus(); }}/>}
            </div>
            {tab === 'mix' && <OledMixView/>}
            {tab === 'arrange' && <OledArrangeView/>}
            {tab === 'garden' && <OledGardenView/>}
        </div>

        {diagnostic && <p className={styles.diagnostics} role="status" data-error="">
            <span title={diagnostic}>{diagnostic}</span>
            {tab === 'code' && issue?.fix && <button type="button" onClick={quickFix}>Quick fix · {issue.fix.label}</button>}
        </p>}
    </section>;
}
