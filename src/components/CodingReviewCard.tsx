'use client';

import { useMemo } from 'react';
import { lineDiff } from '@/lib/studio/editorBridge';
import type { CodingReview, CodingFailure } from '@/lib/studio/codingConversation';
import styles from './CodingReviewCard.module.css';
import '@/styles/optical-key.css';

interface ReviewProps {
    review?: CodingReview | null;
    failure?: CodingFailure | null;
    busy: boolean;
    onPreview(): void; onApply(): void; onPlay(): void; onUndo(): void;
    onDismiss(): void; onRetry(): void; onLocal(): void;
}

export function CodingReviewCard({ review, failure, busy, onPreview, onApply, onPlay, onUndo, onDismiss, onRetry, onLocal }: ReviewProps) {
    const diff = useMemo(() => review && !review.workspace && lineDiff(review.original, review.source).diff, [review]);
    const retry = <button type="button" disabled={busy} className="optical-key" onClick={onRetry}>Retry</button>;
    if (!review && !failure) return null;
    const applied = review?.status === 'playing' || review?.status === 'applied';
    return <section className={styles.card} aria-label="Coding assistant review">
        {failure && <div>
            <p role="status">{failure.message}</p>
            <div className={styles.actions}>{failure.requireChange ? <span>Change your prompt to try again.</span> : retry}
                {failure.builtInAvailable && <button type="button" className="optical-key optical-key--commit" disabled={busy} onClick={onLocal}>Try built-in take</button>}
            </div>
        </div>}
        {review && <div>
            <strong>{review.workspace && applied ? 'Code updated in workspace'
                : `${review.author === 'openrouter' ? 'OpenRouter' : 'Built-in generator'} · ${applied ? 'Applied code' : 'Code draft'}`}</strong>
            {!review.workspace && <details open={!applied} key={review.source}>
                <summary>Code</summary><pre tabIndex={0}>{review.source}</pre>
            </details>}
            {diff && <details><summary>Changes</summary><pre tabIndex={0}>{diff}</pre></details>}
            {review.problem && <p role="status">{review.problem}</p>}
            <div className={styles.actions}>
                {review.status === 'stale' ? (!failure && retry) : <>
                    {!applied && <button type="button" className={'optical-key' + (review.previewing ? ' optical-key--alive' : '')}
                        aria-pressed={review.previewing} disabled={busy} onClick={onPreview}>{review.previewing ? 'Stop preview' : 'Preview'}</button>}
                    {!review.workspace && (review.status === 'locked' || review.status === 'applied') && <button type="button" className="optical-key" disabled={busy} onClick={onPlay}>Play</button>}
                    {!applied && <button type="button" className="optical-key optical-key--commit" disabled={busy} onClick={onApply}>Apply</button>}
                    {review.canUndo && <button type="button" className="optical-key" disabled={busy} onClick={onUndo}>Undo</button>}
                </>}
                <button type="button" className="optical-key" disabled={busy} onClick={onDismiss}>{applied ? 'Dismiss' : 'Discard'}</button>
            </div>
        </div>}
    </section>;
}
