import { Plus, Shuffle } from 'lucide-react';
import { GARDEN_PANEL_HOOKS, type SelectedBranchPanelProps, type SeedToolsStripProps } from './types';
import { MiniWaveform } from './MiniWaveform';
import styles from './GardenPanels.module.css';

export function SeedToolsStrip({
    track, drumTarget, seedName, onSeedNameChange, onPlantSeed, onNewSeed,
    growPrompt, onGrowPromptChange, onGrow,
}: SeedToolsStripProps) {
    return <div className={`${styles.seedTools} ${GARDEN_PANEL_HOOKS.seedTools.rootClass}`}>
        {drumTarget && <label className={styles.drumTarget}>
            <span className="sr-only">{GARDEN_PANEL_HOOKS.seedTools.drumTargetLabel}</span>
            <select aria-label={GARDEN_PANEL_HOOKS.seedTools.drumTargetLabel} className={styles.input}
                value={drumTarget.value} onChange={event => drumTarget.onChange(event.target.value)}>
                {drumTarget.options.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
        </label>}

        <form onSubmit={event => { event.preventDefault(); onPlantSeed(); }}>
            <input type="text" className={styles.input} aria-label={GARDEN_PANEL_HOOKS.seedTools.seedInputLabel}
                value={seedName} maxLength={40} placeholder="seed name"
                onChange={event => onSeedNameChange(event.target.value)}/>
            <button type="submit" className={styles.button}>Plant seed</button>
            <button type="button" className={styles.button} onClick={onNewSeed}><Shuffle aria-hidden="true"/>New Seed</button>
        </form>

        <form onSubmit={event => { event.preventDefault(); onGrow(); }}>
            <input type="text" className={`${styles.input} ${styles.growInput}`}
                aria-label={GARDEN_PANEL_HOOKS.seedTools.growPromptLabel} value={growPrompt} maxLength={200}
                placeholder={`e.g. Give this ${track} more bite`}
                onChange={event => onGrowPromptChange(event.target.value)}/>
            <button type="submit" className={`${styles.button} ${styles.brass}`}><Plus aria-hidden="true"/>Grow 3</button>
        </form>
    </div>;
}

export function SelectedBranchPanel({
    caption, title, notes, favorite, onAudition, onToggleFavorite, onReplant, onApplyBranch,
    growth, growthInput,
}: SelectedBranchPanelProps) {
    return <>
        <div className={`${styles.selected} ${GARDEN_PANEL_HOOKS.selectedBranch.rootClass}`}>
            <div className={styles.selectedInfo}>
                <small>{caption}</small>
                <h4>{title}</h4>
                <code>{notes}</code>
            </div>
            <div className={styles.selectedActions}>
                <button type="button" className={styles.button} aria-label={GARDEN_PANEL_HOOKS.selectedBranch.auditionLabel} onClick={onAudition}>
                    Audition
                </button>
                <button type="button" className={styles.button} aria-label={GARDEN_PANEL_HOOKS.selectedBranch.favoriteLabel}
                    aria-pressed={favorite} onClick={onToggleFavorite}>
                    {favorite ? 'Saved' : 'Favorite'}
                </button>
                <button type="button" className={styles.button} onClick={onReplant}>Replant</button>
                <button type="button" className={`${styles.button} ${styles.brass}`} onClick={onApplyBranch}>Apply branch</button>
            </div>
        </div>
        <label className={`${styles.growth} ${GARDEN_PANEL_HOOKS.selectedBranch.growthClass}`}>
            <span>Branch growth</span>
            <input type="range" min={0} max={1} step={0.01} value={growth}
                aria-label={GARDEN_PANEL_HOOKS.selectedBranch.growthLabel}
                onPointerDown={growthInput.onPointerDown}
                onChange={event => growthInput.onChange(Number(event.target.value))}
                onPointerUp={growthInput.onPointerUp}
                onPointerCancel={growthInput.onPointerCancel}
                onBlur={growthInput.onBlur}/>
            <output>{Math.round(growth * 100)}%</output>
        </label>
    </>;
}

export interface VariationTrayProps {
    slots: Array<{
        id: 'Original' | 'A' | 'B' | 'C';
        name: string;
        status: string;
        waveform: Float32Array | null;
        selected: boolean;
        disabled?: boolean;
        onSelect(): void;
        onPreview(): void;
    }>;
    onAudition(): void;
    onPlantSeed(): void;
    onCapturePhrase(): void;
    onApplySound(): void;
    capturing?: boolean;
    playing?: boolean;
    applyDisabled?: boolean;
}

export function VariationTray({
    slots, onAudition, onPlantSeed, onCapturePhrase, onApplySound, capturing, playing, applyDisabled,
}: VariationTrayProps) {
    return <div className={styles.tray} id="garden-comparison-bar">
        {slots.map(slot => <button key={slot.id} type="button" className={styles.slot}
            data-slot={slot.id} aria-pressed={slot.selected} disabled={slot.disabled}
            onClick={slot.onSelect}>
            <span className={styles.slotName}>{slot.name}</span>
            <MiniWaveform data={slot.waveform} muted={slot.disabled} tone={slot.selected ? 'amber' : 'emerald'}
                label={`${slot.name} ${slot.status}`}/>
            <span className={styles.slotStatus}>{slot.status}</span>
        </button>)}
        <div className={styles.trayActions}>
            <button type="button" className={styles.button} onClick={onAudition}>{playing ? 'Auditioning…' : 'Audition'}</button>
            <button type="button" className={styles.button} onClick={onPlantSeed}>Plant seed</button>
            <button type="button" className={styles.button} onClick={onCapturePhrase}>{capturing ? 'Capturing…' : 'Capture phrase'}</button>
            <button type="button" className={`${styles.button} ${styles.brass}`} disabled={applyDisabled} onClick={onApplySound}>Apply sound</button>
        </div>
    </div>;
}
