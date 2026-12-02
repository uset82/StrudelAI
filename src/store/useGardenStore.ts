import { create } from 'zustand';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import type { GrowBiasVector } from '@/lib/synplant/growVariations';

/**
 * Garden 3D shared store (contract published in G1, owned by Claude).
 *
 * The canonical Garden state stays inside `SynplantGarden.tsx`. It publishes a read-only `view`
 * snapshot here and registers its `actions`, so the R3F scene, ZCode's panels and the chat can stay in
 * sync without prop-drilling through `SonicInterface.tsx`.
 *
 * High-frequency visual state lives in `transient`, a mutable object read inside `useFrame` via
 * `useGardenStore.getState().transient`. Never subscribe React components to it, and never allocate
 * while updating it.
 */

export type GardenTrackId = 'drums' | 'bass' | 'melody' | 'voice' | 'fx';
export type GardenSlotId = 'Original' | 'A' | 'B' | 'C';
export type GardenDepth = 'gentle' | 'wild' | 'chaos';
export type GardenPageId = 'patches' | 'grow' | 'dna' | 'genopatch' | 'perform';
export type GardenAudioState = 'idle' | 'running' | 'blocked';
export type GardenComparisonView = 'empty' | 'pending' | 'ready' | 'stale' | 'disconnected' | 'error';
export type GardenQuality = 'auto' | 'high' | 'low';
export type GardenAiSource = 'openrouter' | 'local';

export const GARDEN_NOTE_RING = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export interface GardenTimbreSummary {
    synth: string;
    vibe: string;
    cutoffHz: number;
    resonance: number;
    attack: number;
    decay: number;
}

export interface GardenSlotView {
    slot: GardenSlotId;
    /** A/B/C are available only when the comparison is `ready` or `stale`. Original is always available. */
    available: boolean;
    /** "Original" or the candidate's display name. */
    label: string;
    /** "Your current sound", "triangle · 420 Hz", or "Not grown yet". */
    caption: string;
    candidateId: string | null;
    waveform?: Float32Array;
    /** Seed passed to `getGardenPlantSkeleton()` for this slot's plant. */
    plantSeed: string;
    /** 12 growth values (0..1), indexed by pitch class (C = 0, clockwise from 12 o'clock). */
    radii: readonly number[];
    timbre: GardenTimbreSummary | null;
}

export interface GardenView {
    page: GardenPageId;
    track: GardenTrackId;
    /** e.g. "subsoil" */
    seedKey: string;
    depth: GardenDepth;
    /** 0..11, C = 0, clockwise. The selected note equals the selected branch. */
    selectedBranch: number;
    selectedSlot: GardenSlotId;
    soundingSlot: GardenSlotId | null;
    comparison: GardenComparisonView;
    slots: Record<GardenSlotId, GardenSlotView>;
    /** Tone controls of the active slot. A missing field keeps the instrument's native setting. */
    controls: GardenPatchControls;
    /** Mod wheel / Filter+ (0..1). */
    modWheel: number;
    fine: boolean;
    listening: boolean;
    phrasePlaying: boolean;
    audioState: GardenAudioState;
    bpm: number | null;
    musicalKey: string | null;
}

/** Mutable visual state for the render loop. Update fields in place; do not replace the object. */
export interface GardenTransient {
    hoverSector: number | null;
    pressedSector: number | null;
    hoverBranch: number | null;
    draggingBranch: number | null;
    /** Growth of the held branch while dragging (0..1). */
    activeGrowth: number;
    /** 12 pitch-class glow intensities (0..1), fed by scheduled haps and decayed by the scene. */
    noteGlow: Float32Array;
    /** Smoothed audio energy (0..1) from real analysers. */
    energy: number;
    /** Tone-control key being dragged, if any. */
    knobDragging: keyof GardenPatchControls | null;
}

export interface GardenVariationRequestOptions {
    /** From `/api/garden/interpret` (DeepSeek's lane). Clamped to [-1, 1] per axis. */
    biasOverrides?: Partial<GrowBiasVector>;
    /** Suggested tone controls, already clamped to the `gardenPatchControls` ranges. */
    controls?: GardenPatchControls;
    /** A/B/C display names (≤ 28 chars, plain text). */
    names?: [string, string, string];
    source?: GardenAiSource;
}

export interface GardenActionResult {
    ok: boolean;
    /** Short user-facing outcome; the chat shows it verbatim. */
    message: string;
}

/** Registered by SynplantGarden while it is mounted. Everything routes through the existing Garden logic. */
export interface GardenActions {
    playNote(branch: number): void;
    selectSlot(slot: GardenSlotId): void;
    auditionSlot(slot: GardenSlotId): void;
    requestVariations(prompt: string, options?: GardenVariationRequestOptions): Promise<GardenActionResult>;
    /** Apply sound: edits only the target track's sound; undoable. */
    applySound(): Promise<GardenActionResult>;
    /** Apply sound, then push that track to the Playlist on this explicit click; undoable. */
    applyToArrange(): Promise<GardenActionResult>;
    /** Plant the selected variation as the new parent seed. */
    plantSelected(): void;
    setControl(key: keyof GardenPatchControls, value?: number): void;
}

/**
 * Low-frequency pointer state the DOM hit layer publishes for the 3D instrument (hover and press).
 * Only the R3F subtree subscribes, so pointer movement never re-renders SynplantGarden.
 */
export interface GardenVisualState {
    hoverSector: number | null;
    pressedSector: number | null;
    /** Plant branch under the pointer (proximity), or null. */
    hoverBranch: number | null;
    /** Branch being dragged, or null. */
    draggingBranch: number | null;
}

export interface GardenStoreState {
    /** Null until SynplantGarden mounts. */
    view: GardenView | null;
    visual: GardenVisualState;
    setVisual(patch: Partial<GardenVisualState>): void;
    transient: GardenTransient;
    actions: GardenActions | null;
    quality: GardenQuality;
    /** Null follows `prefers-reduced-motion`. */
    reducedMotion: boolean | null;
    publishView(view: GardenView): void;
    registerActions(actions: GardenActions | null): void;
    setQuality(quality: GardenQuality): void;
    setReducedMotion(value: boolean | null): void;
}

export function createGardenTransient(): GardenTransient {
    return {
        hoverSector: null,
        pressedSector: null,
        hoverBranch: null,
        draggingBranch: null,
        activeGrowth: 0,
        noteGlow: new Float32Array(12),
        energy: 0,
        knobDragging: null,
    };
}

export const useGardenStore = create<GardenStoreState>()(set => ({
    view: null,
    visual: { hoverSector: null, pressedSector: null, hoverBranch: null, draggingBranch: null },
    setVisual: patch => set(state => {
        const next = { ...state.visual, ...patch };
        const same = next.hoverSector === state.visual.hoverSector && next.pressedSector === state.visual.pressedSector
            && next.hoverBranch === state.visual.hoverBranch && next.draggingBranch === state.visual.draggingBranch;
        return same ? state : { visual: next };
    }),
    transient: createGardenTransient(),
    actions: null,
    quality: 'auto',
    reducedMotion: null,
    publishView: view => set({ view }),
    registerActions: actions => set({ actions }),
    setQuality: quality => set({ quality }),
    setReducedMotion: reducedMotion => set({ reducedMotion }),
}));
