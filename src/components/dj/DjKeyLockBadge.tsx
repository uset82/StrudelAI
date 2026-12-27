'use client';

import { useState } from 'react';
import type { DjDeckId, HybridDeckSnapshot } from '@/lib/dj/dj4Contracts';
import '@/styles/optical-key.css';
import { formatCents, keyLockPitchCents } from './stemStripModel';
import styles from './DjKeyLockBadge.module.css';

export interface DjKeyLockBadgeProps {
    deck: DjDeckId;
    /** The deck as the hybrid engine reports it. Null while nothing is loaded. */
    snapshot: HybridDeckSnapshot | null;
    onToggle?: (enabled: boolean) => { ok: boolean; reason?: string };
}

/**
 * The key and pitch lock of one deck (DJ4.34). It shows the Camelot and musical key, and the
 * pitch lock key: on, the deck holds its key while the tempo moves; off, the key follows the
 * tempo, and the badge says by how many cents it has moved.
 */
export function DjKeyLockBadge({ deck, snapshot, onToggle }: DjKeyLockBadgeProps) {
    const [notice, setNotice] = useState('');
    const locked = snapshot?.keyLock ?? false;
    const cents = keyLockPitchCents(snapshot?.bpm ?? null, snapshot?.effectiveBpm ?? null, locked);
    const idle = !snapshot || snapshot.trackId === null;

    return (
        <div className={styles.badge} data-dj-key-lock={deck} data-locked={locked || undefined}>
            <span className={styles.camelot} data-dj-key-lock-camelot>{snapshot?.camelotKey ?? '--'}</span>
            <span className={styles.musical} data-dj-key-lock-musical>{snapshot?.musicalKey ?? `Deck ${deck}: no key yet`}</span>
            <button
                type="button"
                className="optical-key optical-key--tab"
                aria-pressed={locked}
                aria-label={`Key lock, Deck ${deck}`}
                disabled={idle || !onToggle}
                title={idle
                    ? `Load a track on Deck ${deck} first`
                    : locked ? `Deck ${deck} holds its key while the tempo changes` : `Deck ${deck} follows the tempo: ${formatCents(cents)}`}
                onClick={() => {
                    const result = onToggle?.(!locked);
                    setNotice(result && !result.ok ? result.reason ?? 'The deck did not accept that.' : '');
                }}
            >
                Key lock
            </button>
            <span className={styles.pitch} data-dj-key-lock-cents={cents ?? undefined}>
                {locked ? 'key held' : formatCents(cents)}
            </span>
            {notice && <span className={styles.notice} role="alert">{notice}</span>}
        </div>
    );
}
