'use client';

import { useRef, type KeyboardEvent } from 'react';
import {
    GARDEN_COMPARISON_FIXTURE, GARDEN_VARIATION_IDS, timbreCaption, variationSelectable, variationStatusCopy,
    type GardenComparisonView, type GardenVariationId,
} from './homeGardenContracts';
import type { GardenCandidates } from '../lib/studio/gardenComparison';
import styles from './GardenVariationSelector.module.css';

export interface GardenVariationSelectorProps {
    /** Facts owned by Codex and DeepSeek; this component only presents them. */
    view: GardenComparisonView;
    selected: GardenVariationId;
    onSelect: (id: GardenVariationId) => void;
    /** `GardenCandidates` straight from the shared snapshot; absent until acknowledged. */
    candidates?: GardenCandidates | null;
    disabled?: boolean;
    /** Hide the status sentence when a surrounding panel already shows it. */
    showStatus?: boolean;
    id?: string;
    className?: string;
}

/**
 * The single Original / A / B / C row under the bulb.
 *
 * Selection is an amber edge plus a persistent inset underline. Focus is a
 * separate outline outside the button, so a focused B stays visible while
 * Original is selected. Nothing here plays audio: choosing a slot only reports
 * the choice.
 */
export function GardenVariationSelector({
    view, selected, onSelect, candidates, disabled, showStatus = true, id, className,
}: GardenVariationSelectorProps) {
    const copy = variationStatusCopy(view);
    const row = useRef<HTMLDivElement | null>(null);

    const slots = GARDEN_VARIATION_IDS.map(id => {
        if (id === 'Original') {
            return { id, label: 'Original', caption: 'Your current sound', usable: !disabled && variationSelectable(view, id) };
        }
        const candidate = candidates?.[id];
        return {
            id,
            label: id,
            caption: candidate ? timbreCaption(candidate.timbre.cutoffHz, candidate.timbre.synth) : 'Not grown yet',
            usable: !disabled && variationSelectable(view, id) && Boolean(candidate),
        };
    });

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const usable = slots.filter(slot => slot.usable);
        if (!usable.length) return;
        const current = Math.max(0, usable.findIndex(slot => slot.id === selected));
        let next = -1;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % usable.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + usable.length) % usable.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = usable.length - 1;
        else return;
        event.preventDefault();
        const slot = usable[next];
        onSelect(slot.id);
        row.current?.querySelector<HTMLButtonElement>(`[data-slot="${slot.id}"]`)?.focus();
    };

    return <section id={id} className={`${styles.selector}${className ? ` ${className}` : ''}`}
        aria-label={`Compare ${GARDEN_COMPARISON_FIXTURE.trackLabel} sounds`}>
        {showStatus && <p className={styles.status} role="status" data-view={view}>
            <strong>{copy.title}</strong>
            <span>{copy.detail}</span>
        </p>}
        <div className={styles.row} role="group" aria-label="Sound version" ref={row} onKeyDown={onKeyDown}>
            {slots.map(slot =>
                <button key={slot.id} type="button" data-slot={slot.id}
                    className={styles.slot}
                    aria-pressed={slot.id === selected}
                    disabled={!slot.usable}
                    tabIndex={slot.id === selected && slot.usable ? 0 : -1}
                    onClick={() => { if (slot.usable) onSelect(slot.id); }}>
                    <span className={styles.slotLabel}>{slot.label}</span>
                    <span className={styles.slotCaption}>{slot.caption}</span>
                </button>)}
        </div>
    </section>;
}
