'use client';

import { Play, Square, AudioLines, Sprout } from 'lucide-react';
import { GardenVariationSelector } from './GardenVariationSelector';
import type { GardenComparisonView, GardenVariationId } from './homeGardenContracts';
import type { GardenCandidates } from '../lib/studio/gardenComparison';
import styles from './GardenComparisonBar.module.css';
import '@/styles/optical-key.css';

export interface GardenComparisonBarProps {
    slots?: import('@/store/useGardenStore').GardenView['slots'];
    onPlant?: () => void;
    view: GardenComparisonView;
    selected: GardenVariationId;
    onSelect: (id: GardenVariationId) => void;
    candidates?: GardenCandidates | null;

    /** Mirrors the engine. This component never creates audio and never starts playback on mount. */
    playing: boolean;
    onPlay?: () => void;
    onStop?: () => void;

    /** Human label of the frozen phrase, e.g. "Two-bar bass riff · 90 BPM". */
    phrase?: string | null;
    onCapturePhrase?: () => void;
    capturing?: boolean;
    /** Shown when there is no phrase yet: the playable reference note or hit. */
    referenceLabel?: string;
    onReference?: () => void;

    /** Apply is its own action, never a side effect of selecting. */
    onApply?: () => void;
    applyDisabled?: boolean;
    canApplyOriginal?: boolean;
    applyHint?: string;

    disabled?: boolean;
    showStatus?: boolean;
    id?: string;
    className?: string;
}

/**
 * The row under the bulb: Original / A / B / C, the phrase it uses, capture,
 * and Apply as a separate action.
 *
 * Audition, capture and apply are three different things a musician does, so
 * they are three different controls. Idle means silent: nothing here starts
 * audio, and Play only reports the request.
 */
export function GardenComparisonBar({
    view, selected, onSelect, candidates, slots, onPlant,
    playing, onPlay, onStop,
    phrase, onCapturePhrase, capturing,
    referenceLabel, onReference,
    onApply, applyDisabled, applyHint, canApplyOriginal,
    disabled, showStatus = true, id, className,
}: GardenComparisonBarProps) {
    const hasPhrase = typeof phrase === 'string' && phrase.trim().length > 0;
    const canPlay = !disabled && hasPhrase && (playing ? Boolean(onStop) : Boolean(onPlay));
    const applyBlocked = disabled || applyDisabled || (selected === 'Original' && !canApplyOriginal) || !onApply;

    return <section id={id} className={`${styles.bar}${className ? ` ${className}` : ''}`} aria-label="Audition and apply">
        <GardenVariationSelector view={view} selected={selected} onSelect={onSelect}
            slots={slots} candidates={candidates} disabled={disabled} showStatus={showStatus}/>

        <div className={styles.transport}>
            {hasPhrase
                ? <button type="button" className={`${styles.play} optical-key optical-key--tab${playing ? ' optical-key--alive' : ''}`} aria-pressed={playing}
                    aria-label={playing ? 'Stop the phrase' : 'Play the phrase'}
                    disabled={!canPlay}
                    onClick={() => (playing ? onStop?.() : onPlay?.())}>
                    {playing ? <Square/> : <Play/>}
                    <span>{playing ? 'Stop' : 'Audition'}</span>
                </button>
                : <button type="button" className={`${styles.play} optical-key optical-key--tab`} disabled={disabled || !onReference}
                    aria-label={referenceLabel ? `Play ${referenceLabel}` : 'Play the reference note'}
                    onClick={() => onReference?.()}>
                    <Play/>
                    <span>Audition</span>
                </button>}

            {onPlant && <button type="button" className="optical-key optical-key--tab" aria-label="Plant selected sound as seed"
                onClick={onPlant}><Sprout/><span>Plant seed</span></button>}
            <p className={styles.source} data-has-phrase={hasPhrase}>
                <span className={styles.sourceLabel}>Phrase</span>
                <span className={styles.sourceValue}>{hasPhrase ? phrase : 'None yet'}</span>
            </p>

            <button type="button" className={`${styles.capture} optical-key optical-key--tab${capturing ? ' optical-key--alive' : ''}`}
                aria-label="Capture the phrase this track just played"
                title="Reads the events the selected track just played. No microphone."
                disabled={disabled || !onCapturePhrase}
                onClick={() => onCapturePhrase?.()}>
                <AudioLines/>
                <span>{capturing ? 'Capturing…' : 'Capture phrase'}</span>
            </button>

            <button type="button" className={`${styles.apply} optical-key optical-key--tab optical-key--commit`}
                aria-label="Apply this sound to the track"
                title={applyHint ?? 'Apply the sound and its settings to the selected track.'}
                disabled={applyBlocked}
                onClick={() => onApply?.()}>
                Apply sound
            </button>
        </div>
    </section>;
}
