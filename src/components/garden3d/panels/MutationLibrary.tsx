import { Play, Star, X } from 'lucide-react';
import { GARDEN_PANEL_HOOKS, type MutationLibraryProps } from './types';
import { MiniWaveform } from './MiniWaveform';
import styles from './GardenPanels.module.css';

export function MutationLibrary({
    trackLabel, open, onClose, onGrowForest, depth, depthMeta, onDepthChange,
    collection, onCollectionChange, variantCount, favoriteCount, rows,
    onSelectRow, onToggleFavorite, onAuditionRow, selectedName, breedArmed,
    onAuditionSelected, onBreedOrMark, onPlantSelected, onApplySelected,
}: MutationLibraryProps) {
    return <>{
        open && <button type="button" className={`${styles.scrim} ${GARDEN_PANEL_HOOKS.library.scrimClass}`}
            aria-label={GARDEN_PANEL_HOOKS.library.scrimLabel} onClick={onClose}/>
    }
        <aside className={`${styles.library} ${GARDEN_PANEL_HOOKS.library.rootClass}`}
            id={GARDEN_PANEL_HOOKS.library.id}
            role="region" aria-label={GARDEN_PANEL_HOOKS.library.label}
            data-open={open ? 'true' : 'false'}>
            <header className={styles.libraryHead}>
                <h2 className={styles.libraryTitle}>{trackLabel} patches</h2>
                <button type="button" className={`${styles.button} ${styles.brass}`} onClick={onGrowForest}>
                    Grow Forest
                </button>
                <button type="button" className={`${styles.button} ${styles.libraryClose} garden-library-close`}
                    aria-label={GARDEN_PANEL_HOOKS.library.closeLabel} onClick={onClose}>
                    <X aria-hidden="true"/>
                </button>
            </header>

            <div className={styles.libraryControls}>
                <div className={`${styles.depth} ${GARDEN_PANEL_HOOKS.library.depthClass}`} role="group" aria-label={GARDEN_PANEL_HOOKS.library.depthGroupLabel}>
                    {(Object.keys(depthMeta) as Array<keyof typeof depthMeta>).map(key =>
                        <button key={key} type="button" aria-pressed={depth === key} onClick={() => onDepthChange(key)}>
                            {depthMeta[key].label}
                        </button>)}
                </div>
                <p className={styles.depthDescription}>{depthMeta[depth]?.description ?? ''}</p>
                <div className={`${styles.tabsRow} ${GARDEN_PANEL_HOOKS.library.tabsClass}`} role="group" aria-label={GARDEN_PANEL_HOOKS.library.collectionLabel}>
                    <button type="button" aria-pressed={collection === 'variants'} onClick={() => onCollectionChange('variants')}>
                        Variants <span>{variantCount}</span>
                    </button>
                    <button type="button" aria-pressed={collection === 'favorites'} onClick={() => onCollectionChange('favorites')}>
                        Favorites <span>{favoriteCount}</span>
                    </button>
                </div>
            </div>

            <div className={`${styles.list} ${GARDEN_PANEL_HOOKS.library.listClass}`}>
                {rows.length === 0
                    ? <p className={`${styles.empty} ${GARDEN_PANEL_HOOKS.library.emptyClass}`}>
                        {collection === 'favorites' ? 'No favorites yet. Star a variant to keep it here.' : 'Grow a forest to hear new patches.'}
                    </p>
                    : rows.map(row => <div key={row.key} className={`${styles.row} ${GARDEN_PANEL_HOOKS.library.rowClass}`}
                        data-selected={row.selected ? 'true' : undefined}>
                        <button type="button" className={styles.rowPlay} aria-label={`Audition ${row.name}`}
                            onClick={() => onAuditionRow(row.key)}>
                            <Play aria-hidden="true"/>
                        </button>
                        <button type="button" className={`${styles.rowSelect} ${GARDEN_PANEL_HOOKS.library.rowSelectClass}`}
                            aria-pressed={row.selected} onClick={() => onSelectRow(row.key)}>
                            <strong>{row.name}</strong>
                            <MiniWaveform data={row.waveform} muted={!row.selected && !row.favorite} label={`Waveform of ${row.name}`}/>
                            <code>{row.pattern}</code>
                        </button>
                        <button type="button" className={`${styles.star} ${GARDEN_PANEL_HOOKS.library.starClass}`}
                            aria-pressed={row.favorite}
                            aria-label={GARDEN_PANEL_HOOKS.library.starLabel(row.favorite, row.key === selectedName ? 0 : rows.indexOf(row))}
                            onClick={() => onToggleFavorite(row.key)}>
                            <Star aria-hidden="true"/>
                        </button>
                    </div>)}
            </div>

            {selectedName && <footer className={`${styles.footer} ${GARDEN_PANEL_HOOKS.library.footerClass}`}>
                <button type="button" className={styles.button} onClick={onAuditionSelected}>Audition</button>
                <button type="button" className={styles.button} aria-pressed={breedArmed} onClick={onBreedOrMark}>
                    {breedArmed ? 'Breed' : 'Mark'}
                </button>
                <button type="button" className={styles.button} onClick={onPlantSelected}>Plant</button>
                <button type="button" className={`${styles.button} ${styles.brass}`} onClick={onApplySelected}>Apply patch</button>
            </footer>}
        </aside></>;
}
