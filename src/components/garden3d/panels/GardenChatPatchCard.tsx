import { Play, Sparkles, Wand2 } from 'lucide-react';
import type { GardenChatPatchCardProps } from './types';
import { MiniWaveform } from './MiniWaveform';
import styles from './GardenPanels.module.css';

export function GardenChatPatchCard({
    name, meta, waveform, playing, onPlay, onAudition, onApplyToArrange,
    applyDisabled, source, sourceLabel, children,
}: GardenChatPatchCardProps) {
    return <section className={styles.patchCard} aria-label={`Patch ${name}`} data-source={source}>
        <h4>{name}</h4>
        <p className={styles.patchMeta}>{meta}</p>
        <MiniWaveform data={waveform} tone="amber" label={`Waveform of ${name}`}/>
        <div className={styles.patchActions}>
            <button type="button" className={styles.button} aria-pressed={playing} onClick={onPlay}>
                <Play aria-hidden="true"/>{playing ? 'Playing' : 'Play'}
            </button>
            <button type="button" className={styles.button} onClick={onAudition}>
                <Wand2 aria-hidden="true"/>Audition
            </button>
            <button type="button" className={`${styles.button} ${styles.brass}`} disabled={applyDisabled} onClick={onApplyToArrange}>
                <Sparkles aria-hidden="true"/>Apply to Arrange
            </button>
        </div>
        {children && <div className={styles.patchExtra}>{children}</div>}
        <p className={styles.patchSource}>{sourceLabel}</p>
    </section>;
}
