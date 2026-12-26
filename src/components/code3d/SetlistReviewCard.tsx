'use client';

import { useEffect, useRef } from 'react';
import type { HostedPendingSetlistDraft, HostedSetlistCue } from '@/lib/studio/hostedLanes';
import { tempoLabel } from '@/lib/studio/liveSetlist';
import { controlRange } from '@/lib/studio/stripControls';
import styles from './CodeDraftReviewCard.module.css';

function describeCue(cue: HostedSetlistCue): string {
    if (cue.kind === 'score') {
        if (cue.edits?.length) {
            return cue.edits.map((e) => `${e.trackId}: ${e.source}`).join('\n');
        }
        return cue.source ?? '';
    }
    if (cue.kind === 'ramp') {
        if (cue.ramps?.length) {
            return cue.ramps.map((r) => `${r.trackId} from ${r.from.toFixed(2)} over ${r.durationBars} bars`).join(' · ');
        }
        return `${cue.trackId ?? 'stem'} ${cue.from?.toFixed(2) ?? 'current'} → ${cue.to?.toFixed(2) ?? '1.00'} (${cue.durationBars ?? 1} bars)`;
    }
    if (cue.kind === 'mixer') {
        const ops = (cue.operations ?? []).map((op) =>
            op.type === 'set_gain'
                ? `${op.trackId} gain → ${op.gain.toFixed(2)}`
                : op.type === 'set_mute'
                    ? `${op.trackId} mute ${op.muted ? 'on' : 'off'}`
                    : op.type === 'set_solo'
                        ? `${op.trackId} solo ${op.solo ? 'on' : 'off'}`
                        : `${op.trackId} ${controlRange(op.control).label.toLowerCase()} → ${op.value}${op.durationBars ? ` over ${op.durationBars} bars` : ''}`,
        );
        const ramps = (cue.ramps ?? []).map((r) => `${r.trackId} ramp from ${r.from.toFixed(2)} (${r.durationBars}b)`);
        return [...ops, ...ramps].join(' · ');
    }
    if (cue.kind === 'slot') {
        const details: string[] = [`Co-pilot slot on ${cue.trackId ?? 'stem'}`];
        if (cue.fillBy) details.push(`fill by bar ${cue.fillBy}`);
        if (cue.constraints?.key) details.push(`key ${cue.constraints.key}`);
        else if (cue.constraints?.scale) details.push(`scale ${cue.constraints.scale}`);
        if (cue.constraints?.maxGain !== undefined) details.push(`max gain ${cue.constraints.maxGain}`);
        if (cue.constraints?.maxEventsPerBar !== undefined) details.push(`max ${cue.constraints.maxEventsPerBar} events/bar`);
        if (cue.constraints?.sounds?.length) details.push(`sounds: ${cue.constraints.sounds.join(', ')}`);
        return details.join(' · ');
    }
    if (cue.kind === 'tempo') return tempoLabel({ bpm: cue.bpm!, bars: cue.durationBars });
    return `Gate: ${cue.gate ?? 'stop'}`;
}

export function SetlistReviewCard({
    draft,
    currentSource,
    takeRunning,
    currentBar,
    error,
    onApprove,
    onDiscard,
}: {
    draft: HostedPendingSetlistDraft;
    currentSource: string;
    takeRunning: boolean;
    currentBar: number;
    error?: string;
    onApprove: () => void;
    onDiscard: () => void;
}) {
    const cardRef = useRef<HTMLElement>(null);
    useEffect(() => {
        const el = cardRef.current;
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        el.focus({ preventScroll: true });
    }, [draft.requestId]);

    const { plan } = draft;
    const startMixSummary = plan.startMix
        ? Object.entries(plan.startMix).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' · ')
        : '';

    return (
        <section
            ref={cardRef}
            tabIndex={-1}
            className={styles.card}
            aria-label="Review proposed live setlist"
            data-setlist-review={draft.requestId}
        >
            <div className={styles.header}>
                <div>
                    <span className={styles.badge}>Setlist proposal</span>
                    <strong className={styles.title}>{plan.name}</strong>
                    <span className={styles.subtitle}>
                        {plan.cues.length} {plan.cues.length === 1 ? 'cue' : 'cues'}
                        {plan.bpm ? ` · ${plan.bpm} BPM` : ''}
                        {plan.endBar ? ` · ${plan.endBar} bars` : ''}
                        {startMixSummary ? ` · start mix ${startMixSummary}` : ''}
                        {takeRunning ? ` · live bar ${currentBar}` : ' · saved for next take'}
                    </span>
                </div>
                <div className={styles.actions}>
                    <button
                        type="button"
                        className="optical-key optical-key--commit"
                        data-setlist-approve
                        onClick={onApprove}
                    >
                        Approve setlist
                    </button>
                    <button
                        type="button"
                        className="optical-key optical-key--secondary"
                        data-setlist-discard
                        onClick={onDiscard}
                    >
                        Discard
                    </button>
                </div>
            </div>
            <div className={styles.diffs}>
                {plan.cues.map((cue) => (
                    <div key={cue.id} className={styles.section} data-setlist-cue-diff={cue.id}>
                        <span className={styles.sectionLabel}>
                            Bar {cue.bar} · {cue.kind} · {cue.label}
                        </span>
                        <div className={styles.columns}>
                            <div className={styles.pane}>
                                <span className={styles.paneTag}>Current</span>
                                <pre className={styles.pre}>
                                    {cue.kind === 'score'
                                        ? (currentSource.slice(0, 260) + (currentSource.length > 260 ? '…' : ''))
                                        : cue.kind === 'slot'
                                            ? '(co-pilot slot; fills automatically once validated)'
                                            : '(scheduled on audio clock)'}
                                </pre>
                            </div>
                            <div className={styles.pane}>
                                <span className={styles.paneTag}>Proposed</span>
                                <pre className={styles.pre}>{describeCue(cue)}</pre>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
            {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>
    );
}
