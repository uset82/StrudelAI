import type { GardenHeaderProps, GardenModeTabsProps } from './types';
import type { GardenPageId, GardenTrackId } from '@/store/useGardenStore';
import { Library, Leaf, Square } from 'lucide-react';
import { GARDEN_PANEL_HOOKS } from './types';
import styles from './GardenPanels.module.css';

const TRACK_LABELS: Record<GardenTrackId, string> = {
    drums: 'Drums', bass: 'Bass', melody: 'Melody', voice: 'Voice', fx: 'FX',
};
const TRACKS: GardenTrackId[] = ['drums', 'bass', 'melody', 'voice', 'fx'];

export function GardenHeader({
    title, subtitle, audioState, onEnableAudio, track, onTrackChange, compactTracks,
    libraryOpen, onOpenLibrary, showLibraryButton,
}: GardenHeaderProps) {
    return <header className={styles.header}>
        <div className={styles.identity}>
            <span className={styles.badge}><Leaf aria-hidden="true"/></span>
            <div className={styles.titles}>
                <h1 className={styles.title}>{title}</h1>
                <p className={styles.subtitle}>{subtitle}</p>
            </div>
        </div>

        {compactTracks
            ? <select className={`${styles.mobileTrack} garden-mobile-track`} aria-label={GARDEN_PANEL_HOOKS.header.mobileTrackLabel}
                value={track} onChange={event => onTrackChange(event.target.value as GardenTrackId)}>
                {TRACKS.map(option => <option key={option} value={option}>{TRACK_LABELS[option]}</option>)}
            </select>
            : <div className={styles.trackRow} role="group" aria-label="Garden target track">
                {TRACKS.map(option => <button key={option} type="button" className={`${styles.trackButton} garden-track-button`}
                    aria-pressed={track === option} onClick={() => onTrackChange(option)}>
                    {TRACK_LABELS[option]}
                </button>)}
            </div>}

        {showLibraryButton && <button type="button" className={`${styles.button} ${styles.libraryOpen} garden-library-open`}
            aria-label={GARDEN_PANEL_HOOKS.header.libraryOpenLabel}
            aria-expanded={libraryOpen} aria-controls={GARDEN_PANEL_HOOKS.library.id}
            onClick={onOpenLibrary}>
            <Library aria-hidden="true"/>
        </button>}

        <button type="button" className={styles.audioPill} data-state={audioState}
            disabled={audioState !== 'idle'} onClick={onEnableAudio}>
            {audioState === 'running' ? 'Audio ready'
                : audioState === 'blocked' ? 'Audio unavailable' : 'Enable Garden audio'}
        </button>
    </header>;
}

const PAGE_LABEL: Record<GardenPageId, string> = {
    patches: 'Patches', grow: 'Grow', dna: 'DNA', genopatch: 'Genopatch', perform: 'Perform',
};
const PAGES: GardenPageId[] = ['patches', 'grow', 'dna', 'genopatch', 'perform'];

export function GardenModeTabs({ page, onPageChange, status, auditioning, onStopAudition }: GardenModeTabsProps) {
    return <div className={`${styles.modeRow} ${GARDEN_PANEL_HOOKS.modeTabs.rowClass}`}>
        <nav aria-label={GARDEN_PANEL_HOOKS.modeTabs.navLabel} className={styles.tabs}>
            {PAGES.map(option => <button key={option} type="button" className={styles.tab}
                aria-pressed={page === option} onClick={() => onPageChange(option)}>
                {PAGE_LABEL[option]}
            </button>)}
        </nav>
        <p className={styles.status} role={GARDEN_PANEL_HOOKS.modeTabs.statusRole} aria-live="polite">{status}</p>
        <button type="button" className={`${styles.button} ${styles.stop}`} aria-label={GARDEN_PANEL_HOOKS.modeTabs.stopLabel}
            disabled={!auditioning} data-auditioning={auditioning || undefined} onClick={onStopAudition}>
            <Square aria-hidden="true"/> {auditioning ? 'Stop audition' : 'Idle'}
        </button>
    </div>;
}
