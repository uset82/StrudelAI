'use client';

import { Braces, Circle, Dna, Download, ListMusic, Play, SlidersHorizontal, Square, Wand2 } from 'lucide-react';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { WORKSTATION_BAR_OPTIONS, WORKSTATION_KEYS, clampBpm, useWorkstationStore, type OledTab } from '@/store/useWorkstationStore';
import { OledCodeMirrorEditor } from './OledCodeMirrorEditor';
import { OledArrangeView, OledGardenView, OledMixView } from './OledSubViews';
import { OledSpectrumAndMeters } from './OledSpectrumAndMeters';
import styles from './TurntableOledScreen.module.css';

const TABS: Array<{ id: OledTab; label: string; icon: typeof Braces }> = [
    { id: 'code', label: 'CODE', icon: Braces },
    { id: 'mix', label: 'MIX', icon: SlidersHorizontal },
    { id: 'arrange', label: 'ARRANGE', icon: ListMusic },
    { id: 'garden', label: 'GARDEN', icon: Dna },
];

const swallow = (event: { stopPropagation(): void }) => event.stopPropagation();

/**
 * The smoked-glass OLED on the deck.
 *
 * Designed for Drei's `<Html transform occlude>` on the hardware display and
 * for the responsive fallback panel: fixed widescreen proportions, one status
 * bar, a hardware tab rail, the four panes, and a bottom transport. Every
 * pointer and key event stops here so editing never orbits the 3D camera.
 */
export function TurntableOledScreen({ compact = false }: { compact?: boolean }) {
    const bpm = useWorkstationStore(state => state.bpm);
    const musicalKey = useWorkstationStore(state => state.musicalKey);
    const bars = useWorkstationStore(state => state.bars);
    const tab = useWorkstationStore(state => state.oledTab);
    const isPlaying = useWorkstationStore(state => state.isPlaying);
    const isRecording = useWorkstationStore(state => state.isRecording);
    const recordedBlobUrl = useWorkstationStore(state => state.recordedBlobUrl);
    const validationError = useWorkstationStore(state => state.validationError);
    const cpuLoad = useWorkstationStore(state => state.cpuLoad);
    const setTab = useWorkstationStore(state => state.setOledTab);
    const play = useWorkstationStore(state => state.play);
    const stop = useWorkstationStore(state => state.stop);
    const toggleRecord = useWorkstationStore(state => state.toggleRecord);
    const setBpm = useWorkstationStore(state => state.setBpm);
    const setMusicalKey = useWorkstationStore(state => state.setMusicalKey);
    const setBars = useWorkstationStore(state => state.setBars);
    const setCode = useWorkstationStore(state => state.setCode);
    const code = useWorkstationStore(state => state.code);
    const evaluate = useWorkstationStore(state => state.evaluateLiveCode);

    const format = () => {
        const checked = validateStrudelDraft(code);
        if (checked.ok) setCode(checked.code);
        else void evaluate();
    };

    return <section className={`${styles.screen}${compact ? ` ${styles.compact}` : ''}`}
        data-testid="turntable-oled" aria-label="Turntable OLED screen"
        onPointerDown={swallow} onKeyDown={swallow} onKeyUp={swallow}>
        <header className={styles.status}>
            <span className={styles.liveChip} data-live={isPlaying || undefined}>{isPlaying ? '● LIVE' : '● STANDBY'}</span>
            <span className={styles.statusValue}>{bpm} BPM</span>
            <span className={styles.statusValue}>{musicalKey.toUpperCase()}</span>
            <span className={styles.statusLabel}>LIVE STRUDEL CODE</span>
            <span className={styles.headroom} title="DSP headroom">
                <i data-heavy={cpuLoad > 0.8 || undefined}>DSP {Math.round(cpuLoad * 100)}</i>
            </span>
        </header>

        <div className={styles.body}>
            <nav className={styles.rail} aria-label="OLED views">
                {TABS.map(({ id, label, icon: Icon }) => <button key={id} type="button" className={styles.tab}
                    aria-pressed={tab === id} aria-label={`${label} view`} onClick={() => setTab(id)}>
                    <Icon aria-hidden="true"/><span>{label}</span>
                </button>)}
            </nav>

            <div className={styles.pane} data-pane={tab}>
                {tab === 'code' && <div className={styles.codePane}>
                    <OledCodeMirrorEditor/>
                    <OledSpectrumAndMeters/>
                </div>}
                {tab === 'mix' && <OledMixView/>}
                {tab === 'arrange' && <OledArrangeView/>}
                {tab === 'garden' && <OledGardenView/>}
            </div>
        </div>

        {validationError && <p className={styles.diagnostics} role="status" data-error="">
            <span title={validationError}>{validationError}</span>
            <button type="button" aria-label="Format or reset the code"
                onClick={() => { if (validationError) useWorkstationStore.getState().resetControls(); else format(); }}>
                <Wand2 aria-hidden="true"/>Format / Reset
            </button>
        </p>}

        <footer className={styles.transport}>
            <button type="button" className={styles.play} aria-label={isPlaying ? 'Stop playback' : 'Play'}
                aria-pressed={isPlaying} onClick={() => (isPlaying ? stop() : play())}>
                {isPlaying ? <Square aria-hidden="true"/> : <Play aria-hidden="true"/>}
            </button>
            <button type="button" className={styles.stop} aria-label="Stop" onClick={stop}><Square aria-hidden="true"/></button>
            <button type="button" className={styles.record} aria-label={isRecording ? 'Stop recording' : 'Record'}
                aria-pressed={isRecording} onClick={() => void toggleRecord()}>
                <Circle aria-hidden="true" fill="currentColor"/>
            </button>
            {recordedBlobUrl && <a className={styles.take} href={recordedBlobUrl} download="strudel-take.webm" aria-label="Download the recorded take">
                <Download aria-hidden="true"/>
            </a>}

            <label className={styles.field}>
                <span>BPM</span>
                <input type="number" min={40} max={240} value={bpm} aria-label="OLED tempo in beats per minute"
                    onChange={event => setBpm(clampBpm(Number(event.target.value)))}/>
                <span className={styles.stepper}>
                    <button type="button" aria-label="Decrease tempo" onClick={() => setBpm(clampBpm(bpm - 1))}>−</button>
                    <button type="button" aria-label="Increase tempo" onClick={() => setBpm(clampBpm(bpm + 1))}>+</button>
                </span>
            </label>

            <label className={styles.field}>
                <span>KEY</span>
                <select value={musicalKey} aria-label="OLED key" onChange={event => setMusicalKey(event.target.value)}>
                    {WORKSTATION_KEYS.map(key => <option key={key} value={key}>{key}</option>)}
                </select>
            </label>

            <label className={styles.field}>
                <span>BARS</span>
                <select value={bars} aria-label="OLED bars" onChange={event => setBars(Number(event.target.value))}>
                    {WORKSTATION_BAR_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
            </label>
        </footer>
    </section>;
}
