'use client';

import { useEffect, useState } from 'react';
import { SONG_KEYS } from '@/lib/studio/songKey';
import type { StudioKeyReadoutProps, StudioTopBarProps } from './studioChromeTypes';
import styles from './StudioTopBar.module.css';

/** Major and minor keys, each in alphabetical order. */
const KEY_GROUPS = ['minor', 'major'].map(mode => [mode, SONG_KEYS.filter(key => key.endsWith(mode)).sort()] as const);

export function StudioKeyReadout({ musicalKey, chosen = null, onChoose }: StudioKeyReadoutProps) {
    const title = chosen ? 'Key chosen by you' : onChoose ? 'Key of the music. Choose one to fix it.' : musicalKey ? 'Session key' : 'Key unassigned';
    const readout = <>
        <small>{chosen ? 'KEY · SET' : 'KEY'}</small>
        <strong>{musicalKey ?? '—'}</strong>
    </>;
    if (!onChoose) return <span className={styles.key} title={title} data-unassigned={musicalKey ? undefined : 'true'}>{readout}</span>;
    return <label className={styles.key} title={title} data-unassigned={musicalKey ? undefined : 'true'} data-studio-key={musicalKey ?? ''}>
        {readout}
        <select aria-label="Key" value={chosen ?? ''} onChange={event => onChoose(event.currentTarget.value || null)}>
            <option value="">Follow the music</option>
            {KEY_GROUPS.map(([mode, keys]) => <optgroup key={mode} label={mode === 'minor' ? 'Minor' : 'Major'}>
                {keys.map(key => <option key={key}>{key}</option>)}
            </optgroup>)}
        </select>
    </label>;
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
