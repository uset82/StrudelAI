'use client';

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
    error,
    onApplyNow,
    onArmNextPhrase,
    onDiscard,
}: {
    review: PendingCodeDraftReview;
    takeRunning: boolean;
    error?: string;
    onApplyNow: () => void;
    onArmNextPhrase: () => void;
    onDiscard: () => void;
}) {
    return (
        <section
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
                        title={takeRunning ? 'Arm spliced draft on the next 8-bar phrase' : 'Start a live take to arm at next phrase'}
                        onClick={onArmNextPhrase}
                    >
                        Arm at next phrase
                    </button>
                    <button
                        type="button"
                        data-code-draft-discard
                        className="optical-key optical-key--secondary"
                        onClick={onDiscard}
                    >
                        Discard
                    </button>
                </div>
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
            {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>
    );
}
