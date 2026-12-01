'use client';

import { Undo2, Wand2, X } from 'lucide-react';
import type { ArrangementAgentPatch, RhythmReport } from '@/lib/studio/arrangeChatPlan';
import styles from './ArrangeChatCard.module.css';

export interface ArrangeChatCardProps {
    /** Validated patch actually applied to the playlist, if any. */
    patch: ArrangementAgentPatch | null;
    /** Rhythm/tempo report from the same reply. */
    report: RhythmReport | null;
    onUndo: () => void;
    onApplyTempo: (bpm: number) => void;
    onDismiss: () => void;
}

/**
 * What chat just did to the Arrange view, in one compact card: the lanes and
 * clips it touched, any repair it made, and a one-click tempo correction.
 *
 * Everything here is a report of work already applied; nothing starts
 * playback. The tempo button is offered only when the two clocks really
 * differ, and it is the only action besides Undo and Dismiss.
 */
export function ArrangeChatCard({ patch, report, onUndo, onApplyTempo, onDismiss }: ArrangeChatCardProps) {
    const recommended = report?.recommendedBpm ?? null;
    const tempo = report && recommended !== null && recommended !== report.currentBpm ? recommended : null;
    if (!patch && !report) return null;

    const lanes = patch ? new Set([...patch.clips.map(clip => clip.trackId), ...patch.laneMix.map(lane => lane.trackId)]).size : 0;
    const clipCount = patch?.clips.length ?? 0;
    const filters = patch?.laneMix.filter(lane => lane.filter).length ?? 0;
    const dbLanes = patch?.laneMix.filter(lane => typeof lane.targetDb === 'number').length ?? 0;

    return <section className={styles.card} aria-label="Arrange changes from chat" data-has-patch={patch ? 'true' : undefined}>
        {patch && <div className={styles.head}>
            <Wand2 aria-hidden="true" />
            <p className={styles.summary}>
                <strong>Arrange updated</strong>
                <span>{clipCount} {clipCount === 1 ? 'clip' : 'clips'} · {lanes} {lanes === 1 ? 'lane' : 'lanes'}
                    {dbLanes ? ` · ${dbLanes} dB` : ''}{filters ? ` · ${filters} filter` : ''}</span>
            </p>
            <button type="button" className={styles.undo} onClick={onUndo} aria-label="Undo the Arrange change">
                <Undo2 aria-hidden="true" />Undo
            </button>
        </div>}
        {patch?.summary && <p className={styles.detail}>{patch.summary}</p>}
        {report?.repairedSummary && <p className={styles.detail}>{report.repairedSummary}</p>}

        {tempo !== null && report && <div className={styles.tempo}>
            <p className={styles.reason}>
                <strong>Groove fits {tempo} BPM</strong>
                <span>{report.tempoReason ?? `Playlist is at ${report.currentBpm} BPM.`}</span>
            </p>
            <button type="button" className={styles.apply} onClick={() => onApplyTempo(tempo)} aria-label={`Apply ${tempo} BPM`}>
                Apply {tempo} BPM
            </button>
            <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label="Dismiss the tempo suggestion">
                <X aria-hidden="true" />
            </button>
        </div>}
    </section>;
}
