'use client';

import { useEffect, useId, useRef } from 'react';
import type { InstrumentType } from '@/types/sonic';
import styles from './CodeDraftReviewCard.module.css';

export interface CodeDraftReviewSection {
    trackId: InstrumentType;
    before: string;
    after: string;
}

export interface PendingCodeDraftReview {
    requestId: string;
    label: string;
    nextSource: string;
    sections: CodeDraftReviewSection[];
}

export function CodeDraftReviewCard({
    review,
    takeRunning,
    nextPhraseBar,
    error,
    onApplyNow,
    onArmNextPhrase,
    onDiscard,
}: {
    review: PendingCodeDraftReview;
    takeRunning: boolean;
    nextPhraseBar?: number;
    error?: string;
    onApplyNow: () => void;
    onArmNextPhrase: () => void;
    onDiscard: () => void;
}) {
    const cardRef = useRef<HTMLElement>(null);
    const armDescId = useId();

    // F-031: Bring review cards into view and focus cleanly when a new co-pilot draft arrives.
    useEffect(() => {
        const el = cardRef.current;
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        el.focus({ preventScroll: true });
    }, [review.requestId]);

    const armDescription = takeRunning
        ? `Arms the spliced draft on the next 8-bar phrase${nextPhraseBar ? ` (bar ${nextPhraseBar})` : ''}. Shortcut: press A.`
        : 'Start a live take to arm this draft at the next 8-bar phrase.';

    return (
        <section
            ref={cardRef}
            tabIndex={-1}
            className={styles.card}
            aria-label="Co-pilot draft review"
            data-code-draft-review={review.requestId}
        >
            <div className={styles.header}>
                <div className={styles.title}>
                    <span>Co-pilot draft · {review.label}</span>
                    <span>({review.sections.map(s => s.trackId).join(', ')})</span>
                </div>
                <div className={styles.actions}>
                    <button
                        type="button"
                        data-code-draft-apply-now
                        className="optical-key optical-key--commit"
                        onClick={onApplyNow}
                    >
                        Apply now
                    </button>
                    <button
                        type="button"
                        data-code-draft-arm-phrase
                        className="optical-key optical-key--alive"
                        disabled={!takeRunning}
                        aria-describedby={armDescId}
                        title={armDescription}
                        onClick={onArmNextPhrase}
                    >
                        Arm at next phrase
                    </button>
                    <span id={armDescId} className="sr-only">{armDescription}</span>
                    <button
                        type="button"
                        data-code-draft-discard
                        className="optical-key optical-key--secondary"
                        onClick={onDiscard}
                    >
                        Discard
                    </button>
                </div>
                {error && <p role="alert" className={styles.error}>{error}</p>}
            </div>
            {review.sections.map((section) => (
                <div key={section.trackId} className={styles.diffGrid} data-code-draft-section={section.trackId}>
                    <div className={styles.pane}>
                        <div className={styles.paneTitle}>Current · {section.trackId}</div>
                        <pre className={styles.code}>{section.before || '(not in stack yet)'}</pre>
                    </div>
                    <div className={styles.pane}>
                        <div className={styles.paneTitle}>Proposed · {section.trackId}</div>
                        <pre className={styles.code}>{section.after}</pre>
                    </div>
                </div>
            ))}
        </section>
    );
}
