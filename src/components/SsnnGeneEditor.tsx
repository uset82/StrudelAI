'use client';

import { Play, RotateCcw, Sprout, Undo2 } from 'lucide-react';
import { SSNN_GENE_CONTROLS, type SsnnGeneKey, type SsnnGenePatch } from '@/lib/ssnn/genes';
import styles from './SsnnSoundLab.module.css';

const groups = Array.from(new Set(SSNN_GENE_CONTROLS.map(control => control.group)));

interface Props {
    patch: SsnnGenePatch;
    canUndo: boolean;
    canReset: boolean;
    branch: number;
    growth: number;
    onGeneChange: (key: SsnnGeneKey, value: number) => void;
    onBeginEdit: () => void;
    onEndEdit: () => void;
    onUndo: () => void;
    onReset: () => void;
    onAudition: (semitones: number) => void;
    onAuditionBranch: () => void;
    onBranchChange: (branch: number) => void;
    onGrowthChange: (amount: number) => void;
    onPlant: () => void;
}

export default function SsnnGeneEditor({
    patch, canUndo, canReset, branch, growth, onGeneChange, onBeginEdit, onEndEdit, onUndo, onReset,
    onAudition, onAuditionBranch, onBranchChange, onGrowthChange, onPlant,
}: Props) {
    return (
        <section className={styles.editor} aria-label="Sound genes">
            <header className={styles.sectionHeader}>
                <h3>Sound genes</h3>
                <div className={styles.actions}>
                    <button className="optical-key optical-key--fit" type="button" onClick={onUndo} disabled={!canUndo}>
                        <Undo2 size={14} aria-hidden="true" /> Undo
                    </button>
                    <button className="optical-key optical-key--fit" type="button" onClick={onReset} disabled={!canReset}>
                        <RotateCcw size={14} aria-hidden="true" /> Reset genes
                    </button>
                </div>
            </header>
            <div className={styles.editorGrid}>
                <div>
                    <div className={styles.actions} aria-label="Patch audition" role="group">
                        <button className="optical-key optical-key--fit" type="button" onClick={() => onAudition(0)}>
                            <Play size={14} aria-hidden="true" /> Audition patch
                        </button>
                        {patch.kind === 'pitched' && <button className="optical-key optical-key--fit" type="button"
                            onClick={() => onAudition(12)}>Audition octave up</button>}
                    </div>
                    <div className={styles.geneGroups}>
                        {groups.map((group, index) => (
                            <details key={group} className={styles.geneGroup} open={index === 0 ? true : undefined}>
                                <summary>{group}</summary>
                                <div className={styles.geneGrid}>
                                    {SSNN_GENE_CONTROLS.filter(control => control.group === group).map(({ key, label }) => (
                                        <div key={key} className={styles.geneControl}>
                                            <div>
                                                <span>{label}</span>
                                                <input key={patch.genes[key]} type="number" aria-label={`${label} value`} min="0" max="1" step="0.01"
                                                    defaultValue={Number(patch.genes[key].toFixed(2))}
                                                    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                                                    onBlur={event => {
                                                        const value = event.currentTarget.valueAsNumber;
                                                        if (Number.isFinite(value) && value !== Number(patch.genes[key].toFixed(2))) {
                                                            onGeneChange(key, Math.max(0, Math.min(value, 1)));
                                                        }
                                                        event.currentTarget.value = Number((Number.isFinite(value)
                                                            ? Math.max(0, Math.min(value, 1)) : patch.genes[key]).toFixed(2)).toString();
                                                    }} />
                                            </div>
                                            <input type="range" aria-label={label} min="0" max="1" step="0.01" value={patch.genes[key]}
                                                onPointerDown={onBeginEdit} onPointerUp={onEndEdit} onPointerCancel={onEndEdit} onBlur={onEndEdit}
                                                onChange={event => onGeneChange(key, event.currentTarget.valueAsNumber)} />
                                        </div>
                                    ))}
                                </div>
                            </details>
                        ))}
                    </div>
                </div>
                <section className={styles.branchPanel} aria-label="Branch variations">
                    <h4><Sprout size={16} aria-hidden="true" /> Branch variations</h4>
                    <div className={styles.branches} role="group" aria-label="Select a branch">
                        {Array.from({ length: 12 }, (_, index) => (
                            <button key={index} type="button" className="optical-key optical-key--square"
                                aria-label={`Branch ${index + 1}`} aria-pressed={branch === index} onClick={() => onBranchChange(index)}>
                                {index + 1}
                            </button>
                        ))}
                    </div>
                    <label className={styles.sliderLabel}>
                        <span>Growth <output>{Math.round(growth * 100)}%</output></span>
                        <input type="range" aria-label="Branch growth" min="0" max="1" step="0.01" value={growth}
                            onChange={event => onGrowthChange(event.currentTarget.valueAsNumber)} />
                    </label>
                    <div className={styles.actions}>
                        <button className="optical-key optical-key--fit" type="button" onClick={onAuditionBranch}>Hear variation</button>
                        <button className="optical-key optical-key--fit" type="button" onClick={onPlant} disabled={growth === 0}>Plant as seed</button>
                    </div>
                </section>
            </div>
        </section>
    );
}
