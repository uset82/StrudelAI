'use client';

import { useState } from 'react';
import type { CrateManifestV1, DjDeckId, HybridDeckSnapshot } from '@/lib/dj/dj4Contracts';
import '@/styles/optical-key.css';
import {
    bpmShiftPercent, camelotMatch, clip, downbeatVerified, hasStemSet, pickLoadDeck, referenceDeck, safeLicenseUrl, shiftLabel,
} from './crateBrowserModel';
import styles from './DjCrateBrowserPanel.module.css';

export interface DjCrateBrowserPanelProps {
    /** The crate the musician shared. Null while none is. */
    crate: CrateManifestV1 | null;
    /** Both decks as the hybrid engine reports them, to match keys and to pick the deck a track may go to. */
    decks: { A: HybridDeckSnapshot | null; B: HybridDeckSnapshot | null };
    /** True while a recording runs: a deck that is live on air is then locked. */
    recordingActive?: boolean;
    onLoadTrack?: (deck: DjDeckId, trackId: string) => void | Promise<unknown>;
}

const number = (value: number) => (Number.isFinite(value) ? String(value) : '--');

/**
 * The shared crate (DJ4.34): each track with its licence, tempo, Camelot and musical key, and
 * whether its downbeat was verified. A key that fits the deck that is playing is highlighted.
 * Every row loads onto the one deck that is idle, never onto a deck that is live on air while a
 * recording runs.
 */
export function DjCrateBrowserPanel({ crate, decks, recordingActive = false, onLoadTrack }: DjCrateBrowserPanelProps) {
    const [busy, setBusy] = useState('');
    const [notice, setNotice] = useState('');
    const tracks = crate?.tracks ?? [];
    const playing = referenceDeck(decks);

    const load = async (deck: DjDeckId, trackId: string) => {
        if (!onLoadTrack) return;
        setBusy(trackId);
        setNotice('');
        try {
            await onLoadTrack(deck, trackId);
        } catch {
            setNotice(`Deck ${deck} could not load that track. The mix is unchanged.`);
        } finally {
            setBusy('');
        }
    };

    return (
        <section className={styles.panel} aria-label="Crate" data-dj-crate-panel data-dj-crate-id={crate?.crateId} data-dj-crate-tracks={tracks.length}>
            <header className={styles.head}>
                <h3 className={styles.title}>Crate</h3>
                {crate && <span className={styles.meta}>{tracks.length} tracks · analysis {clip(crate.analysisVersion, 40)}</span>}
            </header>
            {!crate ? (
                <p className={styles.empty}>No crate is shared. Share a collection to browse it here.</p>
            ) : tracks.length === 0 ? (
                <p className={styles.empty}>This crate has no tracks.</p>
            ) : (
                <ul className={styles.list}>
                    {tracks.map((track, index) => {
                        const target = pickLoadDeck(track, decks, recordingActive);
                        const match = camelotMatch(track.camelotKey, playing?.snapshot.camelotKey);
                        const shift = playing ? bpmShiftPercent(track.bpm, playing.snapshot.effectiveBpm) : null;
                        const verified = downbeatVerified(track);
                        const licenseUrl = safeLicenseUrl(track.licenseUrl);
                        const license = clip(track.license, 32) || 'Licence not stated';
                        const keyTitle = !playing ? undefined
                            : match === 'same' ? `Same key as Deck ${playing.deck}` : match === 'compatible' ? `Harmonically compatible with Deck ${playing.deck}` : `A different key from Deck ${playing.deck}`;
                        const loading = busy === track.trackId;
                        return (
                            <li key={`${track.trackId}:${index}`} className={styles.row} data-dj-crate-track={track.trackId} data-key-match={match}>
                                <div className={styles.main}>
                                    <span className={styles.name} title={clip(track.title)}>{clip(track.title) || 'Untitled'}</span>
                                    <span className={styles.artist}>{clip(track.artist)}</span>
                                </div>
                                <div className={styles.facts}>
                                    {licenseUrl
                                        ? <a className={styles.license} href={licenseUrl} target="_blank" rel="noopener noreferrer" data-crate-license title={`Licence: ${license}`}>{license}</a>
                                        : <span className={styles.license} data-crate-license title={`Licence: ${license}`}>{license}</span>}
                                    <span className={styles.fact}>
                                        {number(track.bpm)} BPM
                                        {shift !== null && <span className={styles.shift} data-crate-bpm-shift={shift}> {shiftLabel(shift)}</span>}
                                    </span>
                                    <span
                                        className={match === 'none' ? styles.fact : `${styles.fact} ${styles.keyMatch}`}
                                        data-crate-key={track.camelotKey}
                                        data-crate-musical-key={track.musicalKey}
                                        title={keyTitle}
                                    >
                                        {clip(track.camelotKey, 8) || 'no key'} · {clip(track.musicalKey, 24) || '--'}
                                    </span>
                                    <span className={`${styles.fact} ${verified ? '' : styles.unverified}`} data-crate-downbeat={verified ? 'verified' : 'unverified'}
                                        title={verified ? 'The crate checked the tempo and placed the first downbeat' : 'The first downbeat or the tempo has not been verified'}>
                                        {verified ? `Downbeat ${track.downbeatSec.toFixed(2)} s` : 'Downbeat unverified'}
                                    </span>
                                    {hasStemSet(track) && <span className={styles.fact}>4 stems</span>}
                                </div>
                                <button
                                    type="button"
                                    className="optical-key"
                                    data-dj-crate-load={target.deck ?? undefined}
                                    aria-label={target.deck ? `Load idle deck, Deck ${target.deck}: ${clip(track.title, 60)}` : target.reason}
                                    disabled={!target.deck || !onLoadTrack || busy !== ''}
                                    title={target.deck ? `Load on Deck ${target.deck}` : target.reason}
                                    onClick={() => { if (target.deck) void load(target.deck, track.trackId); }}
                                >
                                    {loading ? 'Loading…' : target.deck ? `Load Deck ${target.deck}` : 'No idle deck'}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {notice && <p className={styles.notice} role="alert">{notice}</p>}
        </section>
    );
}
