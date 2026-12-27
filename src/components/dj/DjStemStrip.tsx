'use client';

import { useState } from 'react';
import type { DeckPlaybackMode, DeckStemControlState, DjDeckId, DjStemId, HybridDeckSnapshot } from '@/lib/dj/dj4Contracts';
import '@/styles/optical-key.css';
import {
    MODE_LABELS, STEM_LABELS, STEM_ORDER, STEM_TRIM_MAX_DB, STEM_TRIM_MIN_DB, STEM_TRIM_STEP_DB, allStemsDefault, dbToGain, deckSourceLock,
    formatGainDb, gainToTrimDb, stemAudibility,
} from './stemStripModel';
import styles from './DjStemStrip.module.css';

type ChangeResult = { ok: boolean; reason?: string };

export interface DjStemStripProps {
    deck: DjDeckId;
    /** The deck as the hybrid engine reports it. Null while nothing is loaded. */
    snapshot: HybridDeckSnapshot | null;
    /** True while a recording runs, so a deck that is on air cannot change its source. */
    recordingActive?: boolean;
    onStemState?: (stem: DjStemId, patch: Partial<DeckStemControlState>) => ChangeResult;
    onRestoreAll?: () => ChangeResult | void;
    onModeChange?: (mode: DeckPlaybackMode) => ChangeResult;
}

const MODES: readonly DeckPlaybackMode[] = ['stereo', 'stems'];

const stemName = (stem: DjStemId) => STEM_LABELS[stem].toLowerCase();

/**
 * The four stem pads of one deck (DJ4.33). A pad is the stem's mute key; under it sit a gain
 * trim and a solo key. The pads only work in 4-STEM mode: in STEREO the deck plays one file and
 * there are no parts to mix, so the strip stays inert instead of offering controls that would
 * layer a second copy of the track. Exactly one of the two mode keys is ever pressed.
 */
export function DjStemStrip({ deck, snapshot, recordingActive = false, onStemState, onRestoreAll, onModeChange }: DjStemStripProps) {
    const [notice, setNotice] = useState('');
    const label = `Deck ${deck}`;
    const mode = snapshot?.mode ?? 'stereo';
    const stems = snapshot?.stems;
    const idle = !snapshot || snapshot.trackId === null;
    const sourceLock = deckSourceLock(snapshot, recordingActive, deck);
    const stemsActive = Boolean(stems) && !idle && mode === 'stems';
    const report = (result: ChangeResult | void) => setNotice(result && !result.ok ? result.reason ?? 'The deck did not accept that.' : '');

    const apply = (stem: DjStemId, patch: Partial<DeckStemControlState>) => {
        if (!stems || !onStemState) return;
        report(onStemState(stem, patch));
    };
    const padsTitle = idle ? sourceLock.reason : mode === 'stereo' ? `Switch ${label} to 4-STEM to mix its parts` : undefined;
    const padsDisabled = !stemsActive || !onStemState;

    return (
        <div className={styles.strip} data-dj-stem-strip={deck} data-dj-stem-mode={mode} data-dj-stem-active={stemsActive || undefined}>
            <div className={styles.top}>
                <span className={styles.deck}>{label}</span>
                <div className="optical-key-group" role="group" aria-label={`${label} source`}>
                    {MODES.map((option) => {
                        const active = mode === option;
                        const locked = idle || sourceLock.locked;
                        return (
                            <button
                                key={option}
                                type="button"
                                className="optical-key optical-key--tab"
                                aria-pressed={active}
                                disabled={(!active && locked) || (!active && !onModeChange)}
                                title={locked ? sourceLock.reason : `Switch ${label} to ${MODE_LABELS[option]}`}
                                onClick={() => { if (!active) report(onModeChange?.(option)); }}
                            >
                                {MODE_LABELS[option]}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className={styles.stems}>
                {STEM_ORDER.map((stem) => {
                    const state = stems?.[stem];
                    const audibility = stems ? stemAudibility(stems, stem) : 'muted';
                    const part = `${label} ${stemName(stem)}`;
                    return (
                        <div key={stem} className={styles.stem} data-dj-stem={stem} data-audibility={audibility}>
                            <button
                                type="button"
                                className={`optical-key ${styles.pad}`}
                                disabled={padsDisabled}
                                aria-label={`${state?.muted ? 'Unmute' : 'Mute'} ${part}`}
                                title={padsTitle}
                                data-dj-stem-pad={stem}
                                data-muted={state?.muted || undefined}
                                data-solo={state?.solo || undefined}
                                data-held={audibility === 'held' || undefined}
                                onClick={() => { if (state) apply(stem, { muted: !state.muted }); }}
                            >
                                {STEM_LABELS[stem]}
                            </button>
                            <input
                                className={styles.trim}
                                type="range"
                                min={STEM_TRIM_MIN_DB}
                                max={STEM_TRIM_MAX_DB}
                                step={STEM_TRIM_STEP_DB}
                                value={gainToTrimDb(state?.gain)}
                                aria-label={`${part} gain`}
                                data-dj-stem-gain={stem}
                                disabled={padsDisabled}
                                onChange={(event) => apply(stem, { gain: dbToGain(event.currentTarget.valueAsNumber) })}
                            />
                            <button
                                type="button"
                                className={`optical-key optical-key--square ${styles.solo}`}
                                aria-pressed={state?.solo ?? false}
                                aria-label={`Solo ${part}`}
                                data-dj-stem-solo={stem}
                                disabled={padsDisabled}
                                onClick={() => { if (state) apply(stem, { solo: !state.solo }); }}
                            >
                                S
                            </button>
                            <span className={styles.gain} data-dj-stem-gain-db={stem}>
                                <span className={styles.state}>{stateWord(audibility)}</span>
                                {formatGainDb(state?.gain)}
                            </span>
                        </div>
                    );
                })}
            </div>

            <div className={styles.foot}>
                <button
                    type="button"
                    className="optical-key"
                    data-dj-stem-restore
                    disabled={!stemsActive || allStemsDefault(stems) || !onRestoreAll}
                    title={allStemsDefault(stems) ? 'Every stem is already back at unity' : 'Unmute, unsolo and set every stem gain back to 0 dB'}
                    onClick={() => report(onRestoreAll?.())}
                >
                    Restore all
                </button>
                {notice ? <span className={styles.notice} role="alert">{notice}</span>
                    : idle ? <span className={styles.hint}>{sourceLock.reason}</span>
                    : mode === 'stereo' ? <span className={styles.hint}>One stereo file. Switch to 4-STEM to mix the parts</span> : null}
            </div>
        </div>
    );
}

function stateWord(audibility: 'solo' | 'audible' | 'muted' | 'held'): string {
    switch (audibility) {
        case 'solo': return 'SOLO';
        case 'audible': return 'ON';
        case 'held': return 'HELD';
        default: return 'MUTED';
    }
}
