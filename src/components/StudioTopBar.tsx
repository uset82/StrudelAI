'use client';

import { useEffect, useState } from 'react';
import type { StudioKeyReadoutProps, StudioTopBarProps } from './studioChromeTypes';
import styles from './StudioTopBar.module.css';

export function StudioKeyReadout({ musicalKey }: StudioKeyReadoutProps) {
    return <span className={styles.key} title={musicalKey ? 'Session key' : 'Key unassigned'} data-unassigned={musicalKey ? undefined : 'true'}>
        <small>KEY</small>
        <strong>{musicalKey ?? '—'}</strong>
    </span>;
}

/**
 * The single 56 px studio row. It owns no transport, no tabs and no meters: it
 * arranges the slots Claude hands over (brand, nav, transport, readouts,
 * meters, status, docks, settings) and forwards the transport data
 * attributes unchanged, so every existing selector and shortcut keeps
 * working.
 */
export function StudioTopBar({
    transportAttributes, brand, nav, transport, readouts, meters, status, docks, settings,
}: StudioTopBarProps) {
    return <header className={`wb-transport ${styles.bar}`} {...transportAttributes}>
        <div className={styles.brand}>{brand}</div>
        <div className={styles.nav}>{nav}</div>
        <div className={styles.transport}>{transport}</div>
        <div className={styles.readouts}>{readouts}</div>
        <div className={styles.meters}>{meters}</div>
        <div className={styles.status}>{status}</div>
        <div className={styles.docks}>{docks}</div>
        <div className={styles.settings}>{settings}</div>
    </header>;
}

/** Progressive disclosure for the settings popover slot (used by Claude). */
export function useOutsideClose(open: boolean, close: () => void) {
    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, close]);
    return useState(open);
}
