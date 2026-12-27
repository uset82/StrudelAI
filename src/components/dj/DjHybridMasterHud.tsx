'use client';

import type { HybridMasterSnapshot } from '@/lib/dj/dj4Contracts';
import { cueIsolation, formatClock, masterSummary } from './stemStripModel';
import styles from './DjHybridMasterHud.module.css';

export interface DjHybridMasterHudProps {
    /** The whole hybrid console as the engine reports it. Null until an engine is bound. */
    master: HybridMasterSnapshot | null;
}

/**
 * The master bus of the hybrid console (DJ4.34): which sources reach the one limiter, whether the
 * private cue stays out of the audience mix, and what the console is doing right now.
 */
export function DjHybridMasterHud({ master }: DjHybridMasterHudProps) {
    const cue = master ? cueIsolation(master) : { label: 'No hybrid engine bound', tone: 'none' as const };
    const transition = master && master.transitionState !== 'idle' ? master.transitionStyle : null;
    return (
        <div
            className={styles.hud}
            data-dj-hybrid-master
            data-dj-cue-isolated={master?.cueIsolated}
            data-dj-transition={master?.transitionState}
            data-dj-recording={master?.recordingActive || undefined}
        >
            <span className={styles.flow}>{master ? masterSummary(master) : 'Hybrid master: no engine bound'}</span>
            <span className={`${styles.pill} ${styles[cue.tone]}`} data-dj-cue>{cue.label}</span>
            {transition && master && (
                <span className={`${styles.pill} ${styles.warn}`} data-dj-transition-style={transition}>
                    Transition · {transition.replace(/_/g, ' ')} · {master.transitionState}
                </span>
            )}
            {master?.recordingActive && (
                <span className={`${styles.pill} ${styles.ok}`} data-dj-recording-time>Recording {formatClock(master.recordingElapsedSec)}</span>
            )}
        </div>
    );
}
