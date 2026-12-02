'use client';

import { Wand2 } from 'lucide-react';
import { validateStrudelDraft } from '@/lib/studio/strudelDraft';
import { useWorkstationStore, type OledTab } from '@/store/useWorkstationStore';
import { OledCodeMirrorEditor } from './OledCodeMirrorEditor';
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
    const cpuLoad = useWorkstationStore(state => state.cpuLoad);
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
            <span className={styles.liveChip} data-live={isPlaying || undefined}>{isPlaying ? '● LIVE' : isCueing ? '● CUEING' : '● STANDBY'}</span>
            <span className={styles.statusValue}>{bpm} BPM</span>
            <span className={styles.statusValue}>{musicalKey.toUpperCase()}</span>
            <span className={styles.statusLabel}>{VIEW_LABELS[tab]}</span>
            <span className={styles.headroom} title="DSP headroom">
                <i data-heavy={cpuLoad > 0.8 || undefined}>DSP {Math.round(cpuLoad * 100)}</i>
            </span>
        </header>

        <div className={styles.pane} data-pane={tab}>
            {tab === 'code' && <div className={styles.codePane}>
                <OledCodeMirrorEditor/>
                <OledSpectrumAndMeters/>
            </div>}
            {tab === 'mix' && <OledMixView/>}
            {tab === 'arrange' && <OledArrangeView/>}
            {tab === 'garden' && <OledGardenView/>}
        </div>

        {validationError && <p className={styles.diagnostics} role="status" data-error="">
            <span title={validationError}>{validationError}</span>
            <button type="button" aria-label="Format or reset the code"
                onClick={() => { if (validationError) useWorkstationStore.getState().resetControls(); else format(); }}>
                <Wand2 aria-hidden="true"/>Format / Reset
            </button>
        </p>}
    </section>;
}
