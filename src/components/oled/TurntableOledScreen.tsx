'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { HomeVoiceControls } from '@/components/HomeVoiceControls';
import { effectiveWorkstationBpm, useWorkstationStore, type OledTab } from '@/store/useWorkstationStore';
import { OledCodeMirrorEditor, runOledCode } from './OledCodeMirrorEditor';
import { OledCodeAssistant } from './OledCodeAssistant';
import { inspectStrudel } from './strudelCodeAssist';
import { readLiveWorkstationPhase } from '@/lib/audio/barBeatPhase';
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
    const bars = useWorkstationStore(state => state.bars);
    const pitchRatio = useWorkstationStore(state => state.pitchRatio);
    const musicalKey = useWorkstationStore(state => state.musicalKey);
    const tab = useWorkstationStore(state => state.oledTab);
    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const isCueing = useWorkstationStore(state => state.isCueing);
    const quantizeMode = useWorkstationStore(state => state.quantizeMode);
    const armedQuantizeLabel = useWorkstationStore(state => state.armedQuantizeLabel);
    const setQuantizeMode = useWorkstationStore(state => state.setQuantizeMode);
    const validationError = useWorkstationStore(state => state.validationError);
    const audioError = useWorkstationStore(state => state.audioError);
    const selected = useWorkstationStore(state => state.selectedStem);
    const setTab = useWorkstationStore(state => state.setOledTab);
    const code = useWorkstationStore(state => state.code);
    const editor = useRef<EditorView | null>(null);
    const screen = useRef<HTMLElement>(null);
    const expandButton = useRef<HTMLButtonElement>(null);
    const playStartedAtRef = useRef<number | null>(null);
    const [phaseLabel, setPhaseLabel] = useState('01 : 01');
    const [expanded, setExpanded] = useState(false);
    const [assist, setAssist] = useState(false);
    const issues = useMemo(() => inspectStrudel(code), [code]);
    const issue = issues[0];
    const diagnostic = (tab === 'code' ? (issue?.message || validationError) : validationError) || audioError;

    useEffect(() => {
        if (!isPlaying) {
            playStartedAtRef.current = null;
            return;
        }
        if (playStartedAtRef.current === null && typeof performance !== 'undefined') {
            playStartedAtRef.current = performance.now();
        }
        const updatePhase = () => {
            const effBpm = effectiveWorkstationBpm(bpm, pitchRatio);
            setPhaseLabel(readLiveWorkstationPhase(bars, effBpm, playStartedAtRef.current).label);
        };
        updatePhase();
        const timer = window.setInterval(updatePhase, 120);
        return () => window.clearInterval(timer);
    }, [bars, bpm, isPlaying, pitchRatio]);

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
    useEffect(() => {
        if (!expanded) return;
        const el = screen.current;
        if (!el) return;
        const root = el.closest('[data-testid="studio-presentation"]') ?? document.body;
        const touched: HTMLElement[] = [];
        let branch: HTMLElement | null = el;
        while (branch && branch !== root) {
            const parentEl: HTMLElement | null = branch.parentElement;
            if (!parentEl) break;
            for (const sibling of Array.from(parentEl.children)) {
                if (
                    sibling !== branch &&
                    sibling instanceof HTMLElement &&
                    sibling.tagName !== 'LINK' &&
                    sibling.tagName !== 'STYLE' &&
                    !sibling.inert
                ) {
                    sibling.inert = true;
                    touched.push(sibling);
                }
            }
            branch = parentEl;
        }
        return () => {
            for (const node of touched) {
                node.inert = false;
            }
        };
    }, [expanded]);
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
            <span className={styles.phaseChip} data-live={isPlaying || undefined} data-testid="oled-bar-beat" aria-label="Bar and beat phase">{isPlaying ? phaseLabel : '01 : 01'}</span>
            <button
                type="button"
                className={styles.quantizeBtn}
                data-live={isPlaying && quantizeMode === '1bar' ? 'true' : undefined}
                aria-pressed={quantizeMode === '1bar'}
                aria-label="Quantize launches to 1 bar"
                title="Quantize stem mutes and live drops to the next 1-bar downbeat"
                onClick={() => setQuantizeMode(quantizeMode === '1bar' ? 'off' : '1bar')}
            >
                Q: {quantizeMode === '1bar' ? '1 BAR' : 'OFF'}
            </button>
            {armedQuantizeLabel && <span className={styles.armedBadge} role="status">{armedQuantizeLabel}</span>}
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
