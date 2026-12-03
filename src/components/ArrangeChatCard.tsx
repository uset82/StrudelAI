'use client';

import { useId } from 'react';
import { Check, Layers, Play, Sprout, Square, Undo2, X } from 'lucide-react';
import {
    buildChangesSummaryFromPatch,
    buildEnergyCurveFromPatch,
    type ArrangementAgentPatch,
    type RhythmReport,
} from '@/lib/studio/arrangeChatPlan';
import styles from './ArrangeChatCard.module.css';

export interface ArrangeChatCardProps {
    /** Validated patch staged for review or already applied to the playlist. */
    patch: ArrangementAgentPatch | null;
    /** Rhythm/tempo report from the same reply. */
    report: RhythmReport | null;
    /** True when the patch is staged and awaiting explicit confirmation onto the main board. */
    staged?: boolean;
    /** True while live audio preview of the staged arrangement is playing. */
    previewing?: boolean;
    onPreview?: () => void;
    onApplyPatch?: () => void;
    onDiscardPatch?: () => void;
    onUndo: () => void;
    onApplyTempo: (bpm: number) => void;
    onDismiss: () => void;
}

function buildSplinePaths(values: number[], width: number, height: number) {
    const padX = 8;
    const padY = 9;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const pts = values.map((v, i) => ({
        x: padX + (values.length <= 1 ? 0 : (i / (values.length - 1)) * innerW),
        y: padY + (1 - Math.max(0, Math.min(1, v))) * innerH,
    }));
    if (pts.length < 2) return { line: '', area: '', dots: pts };
    let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        line += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    const area = `${line} L ${last.x.toFixed(1)} ${height} L ${pts[0].x.toFixed(1)} ${height} Z`;
    const dotStep = Math.max(1, Math.floor((pts.length - 1) / 4));
    const dots = pts.filter((_, i) => i === 0 || i === pts.length - 1 || i % dotStep === 0).slice(0, 5);
    return { line, area, dots };
}

/**
 * Living Arrangement Update card inside Strudel chat.
 * Displays an energy-curve SVG, structured emerald checkmark diff rows,
 * live `Preview changes` auditioning, CNC brass `Apply to arrangement`,
 * `Discard` (when staged), `Undo` (when applied), and optional BPM sync.
 */
export function ArrangeChatCard({
    patch,
    report,
    staged = false,
    previewing = false,
    onPreview,
    onApplyPatch,
    onDiscardPatch,
    onUndo,
    onApplyTempo,
    onDismiss,
}: ArrangeChatCardProps) {
    const gradientId = useId();
    const recommended = report?.recommendedBpm ?? null;
    const tempo = report && recommended !== null && recommended !== report.currentBpm ? recommended : null;
    if (!patch && !report) return null;

    const lanes = patch ? new Set([...patch.clips.map(clip => clip.trackId), ...patch.laneMix.map(lane => lane.trackId)]).size : 0;
    const clipCount = patch?.clips.length ?? 0;
    const filters = patch?.laneMix.filter(lane => lane.filter).length ?? 0;
    const dbLanes = patch?.laneMix.filter(lane => typeof lane.targetDb === 'number').length ?? 0;
    const changes = patch ? buildChangesSummaryFromPatch(patch) : [];
    const curve = patch
        ? (patch.energyCurve && patch.energyCurve.length >= 4 ? patch.energyCurve : buildEnergyCurveFromPatch(patch))
        : [];
    const spline = curve.length >= 2 ? buildSplinePaths(curve, 260, 48) : null;

    return (
        <section
            className={styles.card}
            aria-label="Arrange changes from chat"
            data-has-patch={patch ? 'true' : undefined}
            data-staged={staged ? 'true' : undefined}
            data-testid="arrange-chat-card"
        >
            {patch && (
                <>
                    <div className={styles.head}>
                        <Sprout className={styles.sproutIcon} aria-hidden="true" />
                        <p className={styles.summary}>
                            <strong>{staged ? 'Arrangement Update' : 'Arrange updated'}</strong>
                            <span>
                                {clipCount} {clipCount === 1 ? 'clip' : 'clips'} · {lanes} {lanes === 1 ? 'lane' : 'lanes'}
                                {dbLanes ? ` · ${dbLanes} dB` : ''}
                                {filters ? ` · ${filters} filter` : ''}
                            </span>
                        </p>
                        {!staged ? (
                            <button
                                type="button"
                                className={styles.undo}
                                onClick={onUndo}
                                aria-label="Undo the Arrange change"
                            >
                                <Undo2 aria-hidden="true" />
                                Undo
                            </button>
                        ) : onDiscardPatch ? (
                            <button
                                type="button"
                                className={styles.discardIcon}
                                onClick={onDiscardPatch}
                                aria-label="Discard staged arrangement"
                                title="Discard proposal"
                            >
                                <X aria-hidden="true" />
                            </button>
                        ) : null}
                    </div>

                    {spline && (
                        <div className={styles.curveWrap} aria-hidden="true">
                            <svg className={styles.curveSvg} viewBox="0 0 260 48" preserveAspectRatio="none">
                                <defs>
                                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="#7ee058" stopOpacity="0.34" />
                                        <stop offset="100%" stopColor="#7ee058" stopOpacity="0.02" />
                                    </linearGradient>
                                </defs>
                                <line x1="0" y1="16" x2="260" y2="16" className={styles.gridLine} />
                                <line x1="0" y1="32" x2="260" y2="32" className={styles.gridLine} />
                                <path d={spline.area} fill={`url(#${gradientId})`} />
                                <path d={spline.line} className={styles.curveLine} />
                                {spline.dots.map((pt, idx) => (
                                    <circle
                                        key={idx}
                                        cx={pt.x}
                                        cy={pt.y}
                                        r={2.8}
                                        className={styles.curveDot}
                                    />
                                ))}
                            </svg>
                        </div>
                    )}

                    {changes.length > 0 ? (
                        <ul className={styles.changeList}>
                            {changes.map((item, idx) => (
                                <li key={`${item.label}-${idx}`} className={styles.changeItem}>
                                    <Check className={styles.checkIcon} aria-hidden="true" />
                                    <span className={styles.changeLabel}>{item.label}:</span>
                                    <span className={styles.changeDetail}>{item.detail}</span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        patch.summary && <p className={styles.detail}>{patch.summary}</p>
                    )}

                    {staged && (onPreview || onApplyPatch) && (
                        <div className={styles.actions}>
                            {onPreview && (
                                <button
                                    type="button"
                                    className={styles.previewBtn}
                                    data-active={previewing ? 'true' : undefined}
                                    aria-pressed={previewing}
                                    onClick={onPreview}
                                >
                                    {previewing ? <Square aria-hidden="true" /> : <Play fill="currentColor" aria-hidden="true" />}
                                    <span>{previewing ? 'Stop preview' : 'Preview changes'}</span>
                                </button>
                            )}
                            {onApplyPatch && (
                                <button
                                    type="button"
                                    className={styles.commitBtn}
                                    onClick={onApplyPatch}
                                >
                                    <Layers aria-hidden="true" />
                                    <span>Apply to arrangement</span>
                                </button>
                            )}
                        </div>
                    )}
                </>
            )}

            {report?.repairedSummary && <p className={styles.detail}>{report.repairedSummary}</p>}

            {tempo !== null && report && (
                <div className={styles.tempo}>
                    <p className={styles.reason}>
                        <strong>Groove fits {tempo} BPM</strong>
                        <span>{report.tempoReason ?? `Playlist is at ${report.currentBpm} BPM.`}</span>
                    </p>
                    <button
                        type="button"
                        className={styles.apply}
                        onClick={() => onApplyTempo(tempo)}
                        aria-label={`Apply ${tempo} BPM`}
                    >
                        Apply {tempo} BPM
                    </button>
                    <button
                        type="button"
                        className={styles.dismiss}
                        onClick={onDismiss}
                        aria-label="Dismiss the tempo suggestion"
                    >
                        <X aria-hidden="true" />
                    </button>
                </div>
            )}
        </section>
    );
}
