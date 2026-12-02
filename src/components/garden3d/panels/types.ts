import type { PointerEvent, ReactNode } from 'react';
import type {
    GardenAiSource,
    GardenAudioState,
    GardenDepth,
    GardenPageId,
    GardenTrackId,
} from '@/store/useGardenStore';

/**
 * Garden 3D panel contracts (published by Claude in G1, implemented by ZCode in G3).
 *
 * Components are presentational and props-only. They never import the audio engine, never create an
 * AudioContext, and never read the store directly; Claude wires them up inside SynplantGarden.tsx.
 *
 * GARDEN_PANEL_HOOKS lists the class names, ids, aria-labels and exact texts that existing suites
 * select. Render every one of them exactly.
 *
 * Suites that select these hooks:
 * - tools/test-studio-garden-browser.mjs
 * - tools/test-studio-grow-instrument-browser.mjs
 * - tools/test-studio-grow-paired-browser.mjs
 * - test_workbuddy_home_garden.ts
 * - test_zcode_3d_oled_and_grow_ui.ts
 *
 * The variations tray (#garden-comparison-bar, [data-slot]) and the instrument stage are in Claude's lane.
 */
export const GARDEN_PANEL_HOOKS = {
    header: {
        /** Exact texts of the Garden audio button. It must be ≥ 44×44 px and visible in the first 390×844 viewport. */
        audioButtonTexts: ['Enable Garden audio', 'Audio ready', 'Audio unavailable'],
        libraryOpenLabel: 'Open patch library',
        libraryOpenClass: 'garden-library-open',
        /** Track buttons, with exact texts. Tests click "Bass" inside .garden-instrument. */
        trackTexts: ['Drums', 'Bass', 'Melody', 'Voice', 'FX'],
        mobileTrackLabel: 'Garden target track',
        mobileTrackClass: 'garden-mobile-track',
    },
    modeTabs: {
        rowClass: 'garden-workflow-row',
        navLabel: 'Garden workflow',
        texts: ['Patches', 'Grow', 'DNA', 'Genopatch', 'Perform'],
        /** role="status" aria-live="polite" line inside .garden-workflow-row */
        statusRole: 'status',
        stopLabel: 'Stop Garden audition',
        stopTexts: ['Stop audition', 'Idle'],
    },
    library: {
        rootClass: 'garden-library',
        id: 'garden-patch-library',
        label: 'Mutation library',
        dataOpen: 'data-open',
        closeLabel: 'Close patch library',
        closeClass: 'garden-library-close',
        scrimLabel: 'Close patch library overlay',
        scrimClass: 'garden-library-scrim',
        depthClass: 'garden-depth',
        depthGroupLabel: 'Mutation depth',
        collectionLabel: 'Patch collection',
        tabsClass: 'garden-library-tabs',
        listClass: 'garden-library-list',
        rowClass: 'garden-patch-row',
        rowSelectedAttribute: 'data-selected',
        rowSelectClass: 'garden-patch-select',
        starClass: 'garden-star',
        /** e.g. `Save favorite 1` / `Remove favorite 3` */
        starLabel: (favorite: boolean, index: number) => `${favorite ? 'Remove' : 'Save'} favorite ${index + 1}`,
        footerClass: 'garden-library-footer',
        emptyClass: 'garden-empty',
        texts: ['Grow Forest', 'Variants', 'Favorites', 'Audition', 'Mark', 'Breed', 'Plant', 'Apply patch'],
    },
    seedTools: {
        rootClass: 'garden-seed-tools',
        seedInputLabel: 'Garden seed name',
        drumTargetLabel: 'Target drum sound',
        growPromptLabel: 'Grow variation prompt',
        texts: ['Plant seed', 'New Seed', 'Grow 3'],
    },
    selectedBranch: {
        rootClass: 'garden-selected',
        auditionLabel: 'Audition selected branch',
        favoriteLabel: 'Save branch favorite',
        texts: ['Replant', 'Apply branch'],
        growthClass: 'garden-growth-slider',
        growthLabel: 'Branch growth',
    },
} as const;

export interface GardenHeaderProps {
    /** "Synplant Garden" */
    title: string;
    /** Caps subtitle, e.g. "BASS · SUBSOIL · GROOVE SQUARE · 988 HZ" (pass it pre-formatted). */
    subtitle: string;
    audioState: GardenAudioState;
    /** Only clickable when audioState === 'idle'. */
    onEnableAudio(): void;
    track: GardenTrackId;
    onTrackChange(track: GardenTrackId): void;
    /** Grow page on phones: the track buttons collapse into the mobile select. */
    compactTracks: boolean;
    libraryOpen: boolean;
    onOpenLibrary(): void;
    /** The page reports whether the library button applies (Grow only). */
    showLibraryButton: boolean;
}

export interface GardenModeTabsProps {
    page: GardenPageId;
    onPageChange(page: GardenPageId): void;
    /** Text of the role=status line, e.g. "Seed ready · drag any branch to hear growth". */
    status: string;
    auditioning: boolean;
    onStopAudition(): void;
}

export interface MutationLibraryRow {
    /** Stable key (the favourite key of the genome). */
    key: string;
    /** "warm triangle" (vibe + synth) */
    name: string;
    /** Mini pattern, e.g. "c1*4 eb1 bb1 eb2 c1 bb2" */
    pattern: string;
    selected: boolean;
    favorite: boolean;
    /**
     * One period of the patch waveform. Computed by src/lib/synplant/botanical/waveform.ts from the
     * genome (oscillator, FM, filter), never random. Values are in -1..1.
     */
    waveform: Float32Array;
}

export interface MutationLibraryProps {
    /** "Bass" renders as "Bass patches" */
    trackLabel: string;
    open: boolean;
    onClose(): void;
    onGrowForest(): void;
    depth: GardenDepth;
    depthMeta: Record<GardenDepth, { label: string; description: string }>;
    onDepthChange(depth: GardenDepth): void;
    collection: 'variants' | 'favorites';
    onCollectionChange(collection: 'variants' | 'favorites'): void;
    variantCount: number;
    favoriteCount: number;
    rows: MutationLibraryRow[];
    onSelectRow(key: string): void;
    onToggleFavorite(key: string): void;
    /** Per-row play button: a one-shot audition of that row through the existing engine. */
    onAuditionRow(key: string): void;
    /** Footer (only when a row is selected) */
    selectedName: string | null;
    breedArmed: boolean;
    onAuditionSelected(): void;
    onBreedOrMark(): void;
    onPlantSelected(): void;
    onApplySelected(): void;
}

export interface SeedToolsStripProps {
    track: GardenTrackId;
    /** Drums only */
    drumTarget: { value: string; options: string[]; onChange(value: string): void } | null;
    seedName: string;
    onSeedNameChange(value: string): void;
    onPlantSeed(): void;
    onNewSeed(): void;
    growPrompt: string;
    onGrowPromptChange(value: string): void;
    onGrow(): void;
}

export interface SelectedBranchPanelProps {
    /** "Selected branch · C2 · LPF 988 Hz" */
    caption: string;
    /** "C / groove square" */
    title: string;
    notes: string;
    favorite: boolean;
    onAudition(): void;
    onToggleFavorite(): void;
    onReplant(): void;
    onApplyBranch(): void;
    growth: number;
    /** Range input handlers. Pointer down/up start and stop the held voice (Claude wires the engine). */
    growthInput: {
        onPointerDown(event: PointerEvent<HTMLInputElement>): void;
        onChange(value: number): void;
        onPointerUp(): void;
        onPointerCancel(): void;
        onBlur(): void;
    };
}

export interface MiniWaveformProps {
    /** Samples in -1..1 (one period, or a live analyser frame). */
    data: Float32Array | null;
    /** Dim style for unavailable slots and rows. */
    muted?: boolean;
    /** Highlight colour: emerald (default) or amber for the selected state. */
    tone?: 'emerald' | 'amber';
    width?: number;
    height?: number;
    /** Accessible description, e.g. "Waveform of warm triangle". */
    label: string;
}

export interface GardenChatPatchCardProps {
    /** "Warm Sub Square" */
    name: string;
    /** "BASS · C MINOR · 120 BPM" */
    meta: string;
    waveform: Float32Array | null;
    /** True while this card's sound is auditioning. */
    playing: boolean;
    onPlay(): void;
    onAudition(): void;
    onApplyToArrange(): void;
    applyDisabled?: boolean;
    /** The source label is rendered verbatim: "AI · <model>" or "Local interpreter — AI unavailable". */
    source: GardenAiSource;
    sourceLabel: string;
    /** Optional extra row, e.g. A/B/C chips. */
    children?: ReactNode;
}
