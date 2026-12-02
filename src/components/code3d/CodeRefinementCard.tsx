'use client';

import React, { useMemo, useState } from 'react';
import { AudioLines, Check, ChevronDown, ChevronRight, Layers, Play, Square } from 'lucide-react';
import { highlightStrudelHtml } from '@/components/StrudelCodeView';
import styles from './CodeRefinementCard.module.css';
import '@/styles/optical-key.css';

export interface CodeRefinementCardProps {
    title: string;
    trackLabel: string;
    code: string;
    auditioning: boolean;
    tempoUnchanged?: boolean;
    otherTracksPreserved?: boolean;
    onListen: () => void;
    onApply: () => void;
    onDiscard: () => void;
}

export function CodeRefinementCard({
    title,
    trackLabel,
    code,
    auditioning,
    tempoUnchanged = true,
    otherTracksPreserved = true,
    onListen,
    onApply,
    onDiscard,
}: CodeRefinementCardProps) {
    const [open, setOpen] = useState(true);
    const lines = useMemo(() => code.trim().split('\n'), [code]);
    const highlightedLines = useMemo(() => lines.map((line) => highlightStrudelHtml(line || ' ')), [lines]);

    return (
        <section className={styles.card} aria-label={`${trackLabel} refinement review`} data-code-refinement-card="true">
            <button
                type="button"
                className={styles.header}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
            >
                <span className={styles.titleWrap}>
                    <AudioLines size={14} aria-hidden="true" />
                    <strong>{title}</strong>
                </span>
                {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            </button>

            {open && (
                <div className={styles.codeWell} role="region" aria-label="Staged Strudel snippet">
                    {highlightedLines.map((html, idx) => (
                        <div key={idx} className={styles.codeLine}>
                            <span className={styles.lineNo} aria-hidden="true">{idx + 1}</span>
                            <code dangerouslySetInnerHTML={{ __html: html }} />
                        </div>
                    ))}
                </div>
            )}

            <ul className={styles.checks} aria-label="Refinement verification summary">
                <li>
                    <Check size={13} aria-hidden="true" />
                    <span>{trackLabel} track updated</span>
                </li>
                {otherTracksPreserved && (
                    <li>
                        <Check size={13} aria-hidden="true" />
                        <span>Other tracks preserved</span>
                    </li>
                )}
                {tempoUnchanged && (
                    <li>
                        <Check size={13} aria-hidden="true" />
                        <span>Tempo unchanged</span>
                    </li>
                )}
                <li>
                    <Check size={13} aria-hidden="true" />
                    <span>{auditioning ? 'Preview playing' : 'Ready for preview'}</span>
                </li>
            </ul>

            <div className={styles.actions}>
                <button
                    type="button"
                    className={`optical-key ${auditioning ? 'optical-key--alive' : 'optical-key--secondary'} ${styles.listenBtn}`}
                    onClick={onListen}
                >
                    {auditioning ? <Square size={11} fill="currentColor" aria-hidden="true" /> : <Play size={11} fill="currentColor" aria-hidden="true" />}
                    <span>{auditioning ? 'Stop preview' : 'Listen to preview'}</span>
                </button>
                <button
                    type="button"
                    className={`optical-key optical-key--commit ${styles.applyBtn}`}
                    onClick={onApply}
                >
                    <Layers size={12} aria-hidden="true" />
                    <span>Apply changes</span>
                </button>
                <button
                    type="button"
                    className={`optical-key optical-key--secondary ${styles.discardBtn}`}
                    onClick={onDiscard}
                >
                    <span>Discard</span>
                </button>
            </div>
        </section>
    );
}
