'use client';

import './instruments.css';
import '@/styles/optical-key.css';
import './garden-console.css';
import { readGardenSession, writeGardenSession, subsoilStarter } from '@/lib/studio/gardenSession';
import { useGardenStore, type GardenActionResult, type GardenSlotView, type GardenVariationRequestOptions } from '@/store/useGardenStore';
import { renderGenomeWaveform } from '@/lib/synplant/botanical/waveform';
import { MiniWaveform } from './garden3d/panels/MiniWaveform';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { InstrumentType, SonicSessionState } from '@/types/sonic';
import {
    TrackGenome,
    MutationDepth,
    GenomeFx,
    seededGenome,
    buildMutationForest,
    evolveBranchGenome,
    breedGenomes,
    genomeToPattern,
    summarizeGenome,
    resolveTimbreGenes,
    defaultFx,
    normalizeSeedKey,
    stepBranchRadius,
} from '@/lib/synplant/genome';
import {
    DRUM_BRANCH_ARTICULATIONS,
    GITHUB_DRUM_KITS,
    type DrumKitId,
    getDrumKit,
    isDrumKitId,
} from '@/lib/audio/githubDrumCatalog';
import {
    AudioFeatures,
    GenopatchCandidate,
    generateGenopatchCandidates,
} from '@/lib/synplant/genopatch';
import {
    GENOPATCH_TEST_NOTES,
    GardenAuditionEngine,
    GardenAuditionStatus,
    branchNoteName,
    createGardenAuditionEngine,
    defaultTestNoteForTrack,
} from '@/lib/synplant/auditionEngine';
import { GardenRadialControl } from './GardenRadialControl';
import { GardenToneControls } from './GardenToneControls';
import { GardenInstrumentStage, type GardenInstrumentVisual } from './garden3d/GardenInstrumentStage';
import { botanicalTraits } from '@/lib/synplant/botanical/botanicalGenome';
import { publishLiveGrowth } from '@/lib/synplant/liveGrowthBus';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import { gardenWheelRestPosition } from '@/lib/synplant/gardenFilterWheel';
import { GardenComparisonBar } from './GardenComparisonBar';
import { useGardenComparison } from './GardenComparisonContext';
import {
    GARDEN_BRANCH_LABELS,
    comparisonViewFromReceipt,
    type GardenComparisonView,
    type GardenGesture,
    type GardenPointerType,
} from './homeGardenContracts';
import type {
    GardenCandidates,
    GardenSlot,
    GardenTarget,
    GardenVariationRequest,
} from '@/lib/studio/gardenComparison';
import { editGardenOriginalControls, editGardenSound } from '@/lib/studio/gardenSoundEdit';
import {
    ComparisonPhrase,
    GrowSlotId,
    applyTimbreToTrackPattern,
    buildApplySoundRequest,
    classifyDrumSampleToken,
    extractPhraseFromTrackPattern,
    fromStudioGardenPhrase,
    gardenGenomeFavoriteKey,
    growCandidateFamily,
    toStudioGardenCandidate,
} from '@/lib/synplant/growVariations';
import {
    startTransitionSweep,
    cancelTransitionSweep,
    isTransitionSweepActive,
    getTransitionSweepProgress,
} from '@/lib/strudel/engine';
import {
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    Dna,
    Gauge,
    Music2,
    Play,
    PanelRight,
    Radio,
    RefreshCw,
    Save,
    Shuffle,
    Skull,
    Sparkles,
    Sprout,
    Square,
    Star,
    Upload,
    Volume2,
    Wand2,
    Waves,
    X,
    Zap,
} from 'lucide-react';

const BUILD_UP_PRESETS: Array<{ id: string; label: string; icon: React.ReactNode; pattern: string; description: string }> = [
    {
        id: 'riser',
        label: 'Riser',
        icon: <ArrowUp className="h-3.5 w-3.5" />,
        pattern: 'stack(s("pink").hpf(sine.range(200, 15000).slow(8)).gain(sine.range(0.05, 0.55).slow(8)), note(m("c5 c5 c5 c5 c5 c5 c5 c5")).s("square").hpf(2000).decay(0.02).fast(sine.range(0.5, 8).slow(8)).gain(sine.range(0.05, 0.35).slow(8)))',
        description: 'Full noise riser - 8 bar build',
    },
    {
        id: 'drop',
        label: 'Drop',
        icon: <ArrowDown className="h-3.5 w-3.5" />,
        pattern: 'stack(note(m("c1")).s("sine").att(0.001).decay(1.2).lpf(80).gain(1.0), note(m("c2")).s("square").att(0.001).decay(0.3).lpf(200).gain(0.5), s("pink").hpf(50).lpf(200).decay(0.4).gain(0.6)).slow(8)',
        description: 'Sub bass impact',
    },
    {
        id: 'sweep',
        label: 'Sweep',
        icon: <Waves className="h-3.5 w-3.5" />,
        pattern: 'note(m("c3 c3 c3 c3")).s("sawtooth").lpf(sine.range(150, 6000).slow(4)).resonance(18).distort(0.1).room(0.15).gain(0.45)',
        description: 'Resonant filter sweep',
    },
    {
        id: 'tension',
        label: 'Tension',
        icon: <Gauge className="h-3.5 w-3.5" />,
        pattern: 'stack(note(m("c5*16")).s("pink").hpf(1500).decay(0.01).fast(sine.range(0.5, 4).slow(4)).gain(sine.range(0.2, 0.6).slow(4)), s("pink").hpf(sine.range(400, 8000).slow(4)).gain(sine.range(0.1, 0.3).slow(4)))',
        description: 'Snare roll build-up',
    },
    {
        id: 'downlifter',
        label: 'Downlifter',
        icon: <ArrowDown className="h-3.5 w-3.5" />,
        pattern: 'stack(s("pink").hpf(sine.range(12000, 150).slow(2)).gain(sine.range(0.5, 0.05).slow(2)), note(m("c6")).s("sine").hpf(sine.range(8000, 200).slow(2)).decay(0.01).gain(sine.range(0.3, 0.05).slow(2)))',
        description: 'Reverse cymbal fade',
    },
    {
        id: 'pitchrise',
        label: 'Pitch Rise',
        icon: <ArrowUp className="h-3.5 w-3.5" />,
        pattern: 'note(m("c3 d3 e3 f3 g3 a3 b3 c4 d4 e4 f4 g4 a4 b4 c5 c5")).s("supersaw").att(0.01).decay(0.1).lpf(sine.range(800, 8000).slow(4)).resonance(10).room(0.3).gain(sine.range(0.2, 0.55).slow(4)).slow(2)',
        description: 'Ascending pitch rise',
    },
];

interface SynplantGardenProps {
    state: SonicSessionState | null;
    onApplyPattern: (trackId: InstrumentType, pattern: string, play?: boolean) => void;
    patches: React.ReactNode;
    projectId?: string;
    onArrangePattern?: (trackId: InstrumentType, pattern: string) => GardenActionResult;
}

type GardenPage = 'patches' | 'grow' | 'dna' | 'genopatch' | 'perform';

interface FeatureMeter {
    label: string;
    value: number;
    readout: string;
}

interface ActiveDragState {
    branch: number;
    startRadius: number;
    lastRawRadius: number;
    effectiveRadius: number;
    pointer: GardenPointerType;
}

const EMPTY_PATCH_CONTROLS: GardenPatchControls = {};

const slotToGrowId = (slot: GardenSlot): GrowSlotId => (slot === 'Original' ? 'original' : slot);
const growIdToSlot = (id: GrowSlotId): GardenSlot => (id === 'original' ? 'Original' : id);

function extractDrumTokensFromPattern(pattern?: string | null): string[] {
    const raw = (pattern ?? '').replace(/^expr:/, '');
    const tokens = new Set<string>();
    for (const match of raw.matchAll(/\bs\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/g)) {
        for (const id of match[2].match(/[a-zA-Z_][a-zA-Z0-9_-]*/g) ?? []) {
            tokens.add(id);
        }
    }
    return tokens.size > 0 ? Array.from(tokens) : ['bd', 'sd', 'hh'];
}

const DEPTH_META: Record<MutationDepth, { label: string; icon: React.ReactNode; accent: string; description: string }> = {
    gentle: {
        label: 'Gentle',
        icon: <Sprout className="h-3.5 w-3.5" />,
        accent: 'border-emerald-300/55 bg-emerald-300/12 text-emerald-100',
        description: 'close to parent',
    },
    wild: {
        label: 'Wild',
        icon: <Sparkles className="h-3.5 w-3.5" />,
        accent: 'border-cyan-300/55 bg-cyan-300/12 text-cyan-100',
        description: 'musical drift',
    },
    chaos: {
        label: 'Chaos',
        icon: <Skull className="h-3.5 w-3.5" />,
        accent: 'border-fuchsia-300/55 bg-fuchsia-300/12 text-fuchsia-100',
        description: 'far mutations',
    },
};

const TRACKS: InstrumentType[] = ['drums', 'bass', 'melody', 'voice', 'fx'];
const TRACK_LABELS: Record<InstrumentType, string> = {
    drums: 'Drums',
    bass: 'Bass',
    melody: 'Melody',
    voice: 'Voice',
    fx: 'FX',
};

const NOTE_RING = GARDEN_BRANCH_LABELS;
const PAGE_TABS: Array<{ id: GardenPage; label: string; icon: React.ReactNode }> = [
    { id: 'patches', label: 'Patches', icon: <Music2 className="h-3.5 w-3.5" /> },
    { id: 'grow', label: 'Grow', icon: <Sprout className="h-3.5 w-3.5" /> },
    { id: 'dna', label: 'DNA', icon: <Dna className="h-3.5 w-3.5" /> },
    { id: 'genopatch', label: 'Genopatch', icon: <Upload className="h-3.5 w-3.5" /> },
    { id: 'perform', label: 'Perform', icon: <Radio className="h-3.5 w-3.5" /> },
];

const FX_OPTIONS: Array<{ id: GenomeFx; label: string }> = [
    { id: 'filter', label: 'Filter' },
    { id: 'reverb', label: 'Reverb' },
    { id: 'delay', label: 'Delay' },
    { id: 'neuro', label: 'Neuro' },
];

const MACRO_CONTROLS: Array<{ key: keyof Pick<TrackGenome, 'slow' | 'gain' | 'room' | 'delay' | 'lpf' | 'spice'>; label: string; min: number; max: number; step: number; accent: string }> = [
    { key: 'slow', label: 'Time', min: 0.25, max: 8, step: 0.01, accent: 'accent-cyan-300' },
    { key: 'gain', label: 'Volume', min: 0.1, max: 1.4, step: 0.01, accent: 'accent-emerald-300' },
    { key: 'room', label: 'Effect', min: 0, max: 1, step: 0.01, accent: 'accent-violet-300' },
    { key: 'delay', label: 'Delay', min: 0, max: 0.9, step: 0.01, accent: 'accent-sky-300' },
    { key: 'lpf', label: 'Filter', min: 0, max: 1, step: 0.01, accent: 'accent-amber-300' },
    { key: 'spice', label: 'Atonality', min: 0, max: 1, step: 0.01, accent: 'accent-fuchsia-300' },
];

const FAVORITES_KEY = 'synplant:favorites';

function loadFavorites(): TrackGenome[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(FAVORITES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as TrackGenome[]) : [];
    } catch {
        return [];
    }
}

function saveFavorites(favs: TrackGenome[]) {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
    } catch {
        // Local persistence should never block sound design.
    }
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function makeForest(base: TrackGenome, depth: MutationDepth, generation = 0) {
    return buildMutationForest(base, depth, generation);
}

function makeBulbBranches(base: TrackGenome, growthByBranch: readonly number[]) {
    return NOTE_RING.map((_, index) => evolveBranchGenome(base, index, growthByBranch[index] ?? 0));
}

function meter(value: number) {
    return `${Math.round(clamp(value, 0, 1) * 100)}%`;
}

function featureMeters(features: AudioFeatures | null): FeatureMeter[] {
    if (!features) return [];
    const brightness = clamp(features.centroid / 4500, 0, 1);
    const loudness = clamp(features.rms * 3.2, 0, 1);
    const pluck = clamp(features.pluckiness ?? 0, 0, 1);
    const attack = clamp(1 - (features.attackMs ?? 15) / 50, 0, 1);
    return [
        { label: 'Brightness', value: brightness, readout: `${Math.round(features.centroid)} Hz` },
        { label: 'Pluck attack', value: attack, readout: `${(features.attackMs ?? 0).toFixed(1)} ms` },
        { label: 'Pluck character', value: pluck, readout: meter(pluck) },
        { label: 'Loudness', value: loudness, readout: meter(loudness) },
        { label: 'Pitch / Duration', value: clamp(features.duration / 2, 0, 1), readout: `${features.estimatedNote ?? 'C2'} · ${features.duration.toFixed(2)}s` },
    ];
}

function miniPattern(g: TrackGenome) {
    return g.notes.length > 56 ? `${g.notes.slice(0, 56)}...` : g.notes;
}

export function SynplantGarden({ state, onApplyPattern, onArrangePattern, projectId, patches }: SynplantGardenProps) {
    const comparisonPort = useGardenComparison();
    const [saved] = useState(() => readGardenSession(projectId));
    const [initial] = useState(() => saved?.snapshot ?? subsoilStarter());
    const initialSeed = initial.slotSeeds.Original;
    const initialRadii = initial.slotRadii[initial.selectedSlot];
    const [slotNames, setSlotNames] = useState<string[] | null>(saved?.names ?? null);
    const pendingOptions = useRef<GardenVariationRequestOptions | undefined>(undefined);
    const [fine, setFine] = useState(false);

    const [page, setPage] = useState<GardenPage>('grow');
    const [activeTrack, setActiveTrack] = useState<InstrumentType>(initial.target.trackId);
    const [targetDrumSample, setTargetDrumSample] = useState<string>(initial.target.drumVoice ?? 'sd');
    const [seedInput, setSeedInput] = useState(initial.seed);
    const [depth, setDepth] = useState<MutationDepth>(initial.depth);
    const [parent, setParent] = useState<TrackGenome>(initialSeed);
    const [forest, setForest] = useState<TrackGenome[]>(() => saved?.forest ?? makeForest(initialSeed, initial.depth));
    const [selectedForestId, setSelectedForestId] = useState<string | null>(() => saved?.forestKey ?? (forest[0] ? gardenGenomeFavoriteKey(forest[0]) : null));
    const [bulbBranches, setBulbBranches] = useState<TrackGenome[]>(() => makeBulbBranches(initial.slotSeeds[initial.selectedSlot], initialRadii));
    const [bulbGrowth, setBulbGrowth] = useState<number[]>(initialRadii);
    const [selectedBranch, setSelectedBranch] = useState(initial.selectedBranch);
    const [selectedSlot, setSelectedSlot] = useState<GardenSlot>(initial.selectedSlot);
    /** False while the Studio pane is hidden. The 3D canvas unmounts so it costs no GPU off-screen. */
    const [paneVisible, setPaneVisible] = useState(false);
    /** 'r3f' once the 3D instrument has rendered; 'booting' avoids flashing the legacy 2D scene while R3F mounts. */
    const [instrumentVisual, setInstrumentVisual] = useState<GardenInstrumentVisual>('booting');
    const [modWheelOverride, setModWheelOverride] = useState<number | null>(saved?.wheel ?? null);
    const [comparisonView, setComparisonView] = useState<GardenComparisonView>(initial.candidates ? 'ready' : 'empty');
    const [candidatesState, setCandidatesState] = useState<GardenCandidates | null>(initial.candidates);
    const [growPrompt, setGrowPrompt] = useState('Give this bass more bite');
    const [capturedPhrase, setCapturedPhrase] = useState<ComparisonPhrase | null>(null);
    const [isCapturingPhrase, setIsCapturingPhrase] = useState(false);
    const [reviewFallbackDraft, setReviewFallbackDraft] = useState<string | null>(null);
    const [favorites, setFavorites] = useState<TrackGenome[]>(() => loadFavorites());
    const [library, setLibrary] = useState<'variants' | 'favorites'>('variants');
    const [libraryOpen, setLibraryOpen] = useState(false);
    const [breedPick, setBreedPick] = useState<TrackGenome | null>(null);
    const [sweepActive, setSweepActive] = useState(false);
    const [sweepProgress, setSweepProgress] = useState(0);
    const [aiGenerating, setAiGenerating] = useState(false);
    const [aiMessage, setAiMessage] = useState<string | null>(null);
    const [actionStatus, setActionStatus] = useState('Seed ready · drag any branch to hear growth');
    const [genopatchStatus, setGenopatchStatus] = useState('Load a short audio sample to grow 4 candidate strands.');
    const [genopatchError, setGenopatchError] = useState<string | null>(null);
    const [genopatchFeatures, setGenopatchFeatures] = useState<AudioFeatures | null>(null);
    const [genopatchCandidates, setGenopatchCandidates] = useState<GenopatchCandidate[]>([]);
    const [genopatchFileName, setGenopatchFileName] = useState<string | null>(null);
    const [genopatchTestNote, setGenopatchTestNote] = useState<string>('C2');
    const [hasOriginalBuffer, setHasOriginalBuffer] = useState(false);

    const [auditionStatus, setAuditionStatus] = useState<GardenAuditionStatus>({
        audioState: 'idle',
        listening: false,
        phrasePlaying: false,
        soundingSlot: null,
        phraseBeat: 0,
        phraseFingerprint: null,
        sourceLabel: null,
        unlockError: null,
        activeBranch: null,
        activeRadius: null,
        activeNote: null,
    });

    const rootRef = useRef<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const engineRef = useRef<GardenAuditionEngine | null>(null);
    const wheelPositionRef = useRef(0);
    const genopatchBufferRef = useRef<AudioBuffer | null>(null);
    const dragRef = useRef<ActiveDragState | null>(null);
    const hoverRef = useRef<number | null>(null);
    const wheelHoldRef = useRef(false);
    const wheelPhraseRef = useRef(false);
    const dryPhraseRef = useRef<ComparisonPhrase | null>(null);
    const libraryButtonRef = useRef<HTMLButtonElement | null>(null);
    const libraryCloseRef = useRef<HTMLButtonElement | null>(null);
    const captureAbortRef = useRef<AbortController | null>(null);
    const shiftHeldRef = useRef(false);
    const fineToggleRef = useRef(false);
    const seedCounterRef = useRef(1);
    const forestGenRef = useRef(0);
    const growReqSeqRef = useRef(Date.now());

    // Synchronous instrument snapshot for Codex's `GardenInstrumentPort.inspect()` and `grow()`.
    const liveSnapshotRef = useRef(initial);

    // Keep latest refs so pointer/gesture callbacks never read stale closures.
    const parentRef = useRef(parent);
    const bulbGrowthRef = useRef(bulbGrowth);
    const activeTrackRef = useRef(activeTrack);
    const selectedSlotRef = useRef<GardenSlot>(selectedSlot);
    const stateRef = useRef(state);
    const instrumentVisualRef = useRef<GardenInstrumentVisual>(instrumentVisual);
    instrumentVisualRef.current = instrumentVisual;
    parentRef.current = parent;
    bulbGrowthRef.current = bulbGrowth;
    activeTrackRef.current = activeTrack;
    selectedSlotRef.current = selectedSlot;
    stateRef.current = state;

    const getEngine = useCallback((): GardenAuditionEngine => {
        if (!engineRef.current) {
            const engine = createGardenAuditionEngine();
            engine.setFilterWheel(wheelPositionRef.current);
            engine.subscribe(next => setAuditionStatus(next));
            engineRef.current = engine;
        }
        return engineRef.current;
    }, []);

    const stopAuditionNow = useCallback((immediate = false) => {
        dragRef.current = null;
        hoverRef.current = null;
        wheelHoldRef.current = false;
        wheelPhraseRef.current = false;
        engineRef.current?.stopAll(immediate);
    }, []);

    const changeModWheel = useCallback((position: number) => {
        wheelPositionRef.current = position;
        setModWheelOverride(position);
        engineRef.current?.setFilterWheel(position);
    }, []);

    const closeLibrary = useCallback(() => {
        setLibraryOpen(false);
        libraryButtonRef.current?.focus();
    }, []);

    useEffect(() => {
        if (!libraryOpen) return;
        libraryCloseRef.current?.focus();
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') closeLibrary();
        };
        window.addEventListener('keydown', closeOnEscape);
        return () => window.removeEventListener('keydown', closeOnEscape);
    }, [closeLibrary, libraryOpen]);

    // Track Shift globally for pointer fine-control even when the SVG spoke was pressed directly.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Shift') shiftHeldRef.current = true;
            if (event.key === 'Escape' && rootRef.current?.getClientRects().length &&
                (engineRef.current || dragRef.current)) {
                stopAuditionNow(true);
                setActionStatus('Branch audition canceled');
            }
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.key === 'Shift') shiftHeldRef.current = false;
        };
        const onBlurOrHidden = () => {
            shiftHeldRef.current = false;
            stopAuditionNow(true);
        };
        const onVisibility = () => {
            if (document.hidden) onBlurOrHidden();
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);
        window.addEventListener('blur', onBlurOrHidden);
        window.addEventListener('hashchange', onBlurOrHidden);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('blur', onBlurOrHidden);
            window.removeEventListener('hashchange', onBlurOrHidden);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [stopAuditionNow]);

    // Silence audition immediately if the enclosing Studio workspace pane becomes hidden. The same
    // observer tells the 3D instrument stage when to mount: the canvas only lives while Garden shows.
    useLayoutEffect(() => {
        const root = rootRef.current;
        if (!root || typeof MutationObserver === 'undefined') return;
        const pane = root.closest('.wb-pane');
        if (!pane) return;
        const check = () => {
            const hidden = pane.hasAttribute('hidden') || root.getClientRects().length === 0;
            setPaneVisible(!hidden);
            return hidden;
        };
        // Check synchronously before paint so direct #studio=garden loads mount 3D immediately
        check();
        const observer = new MutationObserver(() => {
            if (check()) stopAuditionNow(true);
        });
        observer.observe(pane, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
        const initial = requestAnimationFrame(check);
        return () => {
            cancelAnimationFrame(initial);
            observer.disconnect();
        };
    }, [stopAuditionNow]);

    // Dispose preview AudioContext and any in-flight phrase capture cleanly on unmount.
    useEffect(() => () => {
        captureAbortRef.current?.abort();
        captureAbortRef.current = null;
        engineRef.current?.dispose();
        engineRef.current = null;
        genopatchBufferRef.current = null;
    }, []);

    const growFamily = useCallback((request: GardenVariationRequest, options?: GardenVariationRequestOptions): GardenCandidates => {
        const snap = liveSnapshotRef.current;
        const family = growCandidateFamily(snap.slotSeeds.Original, {
            prompt: request.intent, trackId: request.target.trackId, drumVoice: classifyDrumSampleToken(request.target.drumVoice),
            requestId: request.requestId, plantRevision: request.plantRevision, biasOverrides: options?.biasOverrides,
        }, snap.slotRadii.Original);
        for (const slot of ['A', 'B', 'C'] as const) {
            if (options?.controls) family.slots[slot].seedGenome = { ...family.slots[slot].seedGenome,
                controls: { ...family.slots[slot].seedGenome.controls, ...options.controls } };
        }
        const candidates = {
            A: toStudioGardenCandidate(family.slots.A, snap.selectedBranch),
            B: toStudioGardenCandidate(family.slots.B, snap.selectedBranch),
            C: toStudioGardenCandidate(family.slots.C, snap.selectedBranch),
        };
        const slotSeeds = { Original: snap.slotSeeds.Original, A: family.slots.A.seedGenome,
            B: family.slots.B.seedGenome, C: family.slots.C.seedGenome };
        const slotRadii = { Original: snap.slotRadii.Original, A: family.slots.A.radii.slice(),
            B: family.slots.B.radii.slice(), C: family.slots.C.radii.slice() };
        liveSnapshotRef.current = { ...snap, candidates, slotSeeds, slotRadii,
            grownTrackPattern: stateRef.current?.tracks?.[request.target.trackId]?.pattern ?? '' };
        setBulbGrowth(slotRadii[snap.selectedSlot]);
        setBulbBranches(makeBulbBranches(slotSeeds[snap.selectedSlot], slotRadii[snap.selectedSlot]));
        setCandidatesState(candidates);
        setSlotNames(options?.names ?? null);
        setComparisonView('ready');
        setReviewFallbackDraft(null);
        setGrowPrompt(request.intent);
        setActionStatus('Three variations grown for “' + request.intent + '”');
        return candidates;
    }, []);

    // Register synchronous `GardenInstrumentPort` with Codex's `GardenComparisonContext` when present.
    useEffect(() => {
        if (!comparisonPort) return;
        return comparisonPort.registerInstrument({
            inspect: () => {
                const snap = liveSnapshotRef.current;
                return {
                    seed: snap.seed,
                    depth: snap.depth,
                    sounding: engineRef.current?.getStatus().listening ?? false,
                    plantRevision: snap.plantRevision,
                    target: snap.target,
                    selectedBranch: snap.selectedBranch,
                    growth: snap.slotRadii.Original.slice(),
                    selectedSlot: snap.selectedSlot,
                    candidates: snap.candidates,
                };
            },
            grow: request => growFamily(request, pendingOptions.current),
        });
    }, [comparisonPort, growFamily]);

    // Detect external track edits after variations were grown so the comparison bar shows honest stale state.
    useEffect(() => {
        const snap = liveSnapshotRef.current;
        if (!snap.candidates || snap.grownTrackPattern === null) return;
        const latestPattern = state?.tracks?.[activeTrack]?.pattern ?? '';
        if (latestPattern !== snap.grownTrackPattern && comparisonView === 'ready') {
            setComparisonView('stale');
        }
    }, [activeTrack, comparisonView, state]);

    useEffect(() => {
        const id = setInterval(() => {
            const active = isTransitionSweepActive();
            setSweepActive(active);
            setSweepProgress(active ? getTransitionSweepProgress() : 0);
        }, 100);
        return () => clearInterval(id);
    }, []);

    useEffect(() => {
        saveFavorites(favorites);
    }, [favorites]);

    const showStatus = useCallback((message: string) => {
        setActionStatus(message);
    }, []);

    const switchPage = useCallback((nextPage: GardenPage) => {
        stopAuditionNow(true);
        setLibraryOpen(false);
        if (nextPage !== 'grow') engineRef.current?.setFilterWheel(0);
        setPage(nextPage);
    }, [stopAuditionNow]);

    const applyGenome = useCallback((trackId: InstrumentType, g: TrackGenome, play = true) => {
        stopAuditionNow(false);
        onApplyPattern(trackId, genomeToPattern({ ...g, trackId }), play);
    }, [onApplyPattern, stopAuditionNow]);

    const resetPlantSnapshotForNewSeed = useCallback((
        nextGenome: TrackGenome,
        nextTrack: InstrumentType,
        nextDepth: MutationDepth,
        initialGrowth: number[],
        nextDrumSample?: string,
    ) => {
        const clamped = NOTE_RING.map((_, idx) => clamp(initialGrowth[idx] ?? 0, 0, 1));
        const seedKey = normalizeSeedKey(nextGenome.seedKey ?? nextGenome.id, 'subsoil');
        const drumSample = nextTrack === 'drums'
            ? (nextDrumSample ?? targetDrumSample)
            : undefined;
        const nextTarget: GardenTarget = nextTrack === 'drums' && drumSample
            ? { trackId: 'drums', drumVoice: drumSample }
            : { trackId: nextTrack };
        liveSnapshotRef.current = {
            seed: seedKey,
            depth: nextDepth,
            plantRevision: liveSnapshotRef.current.plantRevision + 1,
            target: nextTarget,
            selectedBranch: 0,
            selectedSlot: 'Original',
            candidates: null,
            slotSeeds: {
                Original: nextGenome,
                A: nextGenome,
                B: nextGenome,
                C: nextGenome,
            },
            slotRadii: {
                Original: clamped.slice(),
                A: clamped.slice(),
                B: clamped.slice(),
                C: clamped.slice(),
            },
            grownTrackPattern: null,
        };
        selectedSlotRef.current = 'Original';
        setModWheelOverride(null);
        setSelectedSlot('Original');
        setCandidatesState(null);
        setComparisonView('empty');
        setCapturedPhrase(null);
        setReviewFallbackDraft(null);
        setBulbGrowth(clamped);
        bulbGrowthRef.current = clamped;
        setBulbBranches(makeBulbBranches(nextGenome, clamped));
        setSelectedBranch(0);
    }, [targetDrumSample]);

    const plantSeedGenome = useCallback((g: TrackGenome, trackOverride: InstrumentType = g.trackId ?? activeTrack, initialRadius = 0) => {
        stopAuditionNow(true);
        const nextGenome: TrackGenome = {
            ...g,
            trackId: trackOverride,
            seedKey: g.seedKey ?? normalizeSeedKey(g.id),
        };
        const tokens = trackOverride === 'drums'
            ? extractDrumTokensFromPattern(stateRef.current?.tracks?.drums?.pattern)
            : [];
        const drumTok = trackOverride === 'drums'
            ? (tokens.includes(targetDrumSample) ? targetDrumSample : (tokens.find(t => /sd|snare/i.test(t)) ?? tokens[0] ?? 'sd'))
            : undefined;
        if (trackOverride !== activeTrack) {
            setActiveTrack(trackOverride);
            setGenopatchTestNote(defaultTestNoteForTrack(trackOverride));
            if (drumTok) setTargetDrumSample(drumTok);
        }
        setParent(nextGenome);
        parentRef.current = nextGenome;
        if (nextGenome.seedKey) setSeedInput(nextGenome.seedKey);
        const nextForest = makeForest(nextGenome, depth);
        setForest(nextForest);
        setSelectedForestId(nextForest[0] ? gardenGenomeFavoriteKey(nextForest[0]) : null);
        resetPlantSnapshotForNewSeed(nextGenome, trackOverride, depth, NOTE_RING.map(() => initialRadius), drumTok);
        setBreedPick(null);
        showStatus(`${TRACK_LABELS[trackOverride]} seed planted in Grow (not applied to track)`);
    }, [activeTrack, depth, resetPlantSnapshotForNewSeed, showStatus, stopAuditionNow, targetDrumSample]);

    const switchTrack = useCallback((t: InstrumentType) => {
        stopAuditionNow(true);
        const seedKey = normalizeSeedKey(seedInput, 'subsoil');
        const seeded = seededGenome(t, seedKey, depth);
        const tokens = t === 'drums' ? extractDrumTokensFromPattern(stateRef.current?.tracks?.drums?.pattern) : [];
        const drumTok = t === 'drums'
            ? (tokens.includes(targetDrumSample) ? targetDrumSample : (tokens.find(tok => /sd|snare/i.test(tok)) ?? tokens[0] ?? 'sd'))
            : undefined;
        setActiveTrack(t);
        activeTrackRef.current = t;
        if (drumTok) setTargetDrumSample(drumTok);
        setGenopatchTestNote(defaultTestNoteForTrack(t));
        setGrowPrompt(t === 'drums' ? `Make the ${drumTok ?? 'snare'} crisper with more snap` : `Give this ${t} more bite`);
        setParent(seeded);
        parentRef.current = seeded;
        const nextForest = makeForest(seeded, depth);
        setForest(nextForest);
        setSelectedForestId(nextForest[0] ? gardenGenomeFavoriteKey(nextForest[0]) : null);
        resetPlantSnapshotForNewSeed(seeded, t, depth, NOTE_RING.map(() => 0.25), drumTok);
        setBreedPick(null);
        showStatus(`${TRACK_LABELS[t]} seed "${seedKey}" ready`);
    }, [depth, resetPlantSnapshotForNewSeed, seedInput, showStatus, stopAuditionNow, targetDrumSample]);

    const plantNamedSeed = useCallback((rawName: string) => {
        const normalized = normalizeSeedKey(rawName, 'subsoil');
        const seeded = seededGenome(activeTrack, normalized, depth);
        setSeedInput(normalized);
        plantSeedGenome(seeded, activeTrack, 0);
        showStatus(`Seed "${normalized}" planted (${TRACK_LABELS[activeTrack]})`);
    }, [activeTrack, depth, plantSeedGenome, showStatus]);

    const growForestAction = useCallback((base: TrackGenome = parent, depthOverride: MutationDepth = depth, advanceGeneration = false) => {
        if (advanceGeneration) forestGenRef.current += 1;
        const nextForest = makeForest(base, depthOverride, forestGenRef.current);
        setForest(nextForest);
        const first = nextForest[0];
        setSelectedForestId(first ? gardenGenomeFavoriteKey(first) : null);
        if (advanceGeneration && first) {
            const snap = liveSnapshotRef.current;
            const keptRadii = snap.slotRadii.Original.some(r => r > 0.05) ? snap.slotRadii.Original : NOTE_RING.map(() => 0.32);
            setParent(first);
            parentRef.current = first;
            resetPlantSnapshotForNewSeed(first, first.trackId ?? activeTrack, depthOverride, keptRadii);
            const info = summarizeGenome(first);
            const label = `${info.vibe} ${info.synth}`;
            const engine = getEngine();
            if (first.trackId === 'drums' && isDrumKitId(first.drumKit)) {
                void engine.auditionDrumKitPreview(first, { bpm: stateRef.current?.bpm ?? 118, sourceLabel: label });
            } else {
                void engine.auditionOnce(first, { noteName: defaultTestNoteForTrack(first.trackId), durationMs: 520, sourceLabel: label });
            }
            showStatus(`New ${DEPTH_META[depthOverride].label} forest · ${label}`);
            return;
        }
        showStatus(`${DEPTH_META[depthOverride].label} forest ready · click any patch to load & hear it`);
    }, [activeTrack, depth, getEngine, parent, resetPlantSnapshotForNewSeed, showStatus]);

    const changeDepth = useCallback((d: MutationDepth) => {
        setDepth(d);
        liveSnapshotRef.current = {
            ...liveSnapshotRef.current,
            depth: d,
            plantRevision: liveSnapshotRef.current.plantRevision + 1,
            candidates: null,
            selectedSlot: 'Original',
            grownTrackPattern: null,
        };
        selectedSlotRef.current = 'Original';
        setSelectedSlot('Original');
        setCandidatesState(null);
        setComparisonView('empty');
        growForestAction(parent, d);
        setBreedPick(null);
    }, [growForestAction, parent]);

    const newSeed = useCallback(() => {
        const nextIdx = seedCounterRef.current++;
        const nextKey = normalizeSeedKey(`sprout-${activeTrack}-${nextIdx}`);
        const seeded = seededGenome(activeTrack, nextKey, depth);
        setSeedInput(nextKey);
        plantSeedGenome(seeded, activeTrack, 0.25);
        showStatus(`New seed "${nextKey}" planted`);
    }, [activeTrack, depth, plantSeedGenome, showStatus]);

    const toggleFavorite = useCallback((g: TrackGenome) => {
        const key = gardenGenomeFavoriteKey(g);
        setFavorites(prev => {
            const exists = prev.some(f => gardenGenomeFavoriteKey(f) === key);
            if (exists) {
                showStatus('Favorite removed');
                return prev.filter(f => gardenGenomeFavoriteKey(f) !== key);
            }
            showStatus('Saved to Garden favorites');
            return [g, ...prev].slice(0, 32);
        });
    }, [showStatus]);

    const isFavorite = useCallback((g: TrackGenome) => favorites.some(f => gardenGenomeFavoriteKey(f) === gardenGenomeFavoriteKey(g)), [favorites]);

    const handleBreed = useCallback((g: TrackGenome) => {
        if (!breedPick) {
            setBreedPick(g);
            const info = summarizeGenome(g);
            showStatus(`Marked "${info.vibe} ${info.synth}" — select another patch and click Breed`);
            return;
        }
        if (breedPick.id === g.id) {
            setBreedPick(null);
            showStatus('Breeding mark cleared');
            return;
        }
        const child: TrackGenome = { ...breedGenomes(breedPick, g), trackId: activeTrack };
        setBreedPick(null);
        const keptRadii = bulbGrowthRef.current.some(r => r > 0.05) ? bulbGrowthRef.current : NOTE_RING.map(() => 0.35);
        setParent(child);
        parentRef.current = child;
        setForest(prev => [child, ...prev.slice(0, 8)]);
        setSelectedForestId(gardenGenomeFavoriteKey(child));
        resetPlantSnapshotForNewSeed(child, activeTrack, depth, keptRadii);
        const childInfo = summarizeGenome(child);
        const label = `${childInfo.vibe} ${childInfo.synth}`;
        const engine = getEngine();
        if (child.trackId === 'drums' && isDrumKitId(child.drumKit)) {
            void engine.auditionDrumKitPreview(child, { bpm: stateRef.current?.bpm ?? 118, sourceLabel: label });
        } else {
            void engine.auditionOnce(child, { noteName: defaultTestNoteForTrack(activeTrack), durationMs: 520, sourceLabel: label });
        }
        showStatus(`Bred hybrid "${label}" loaded into plant`);
    }, [activeTrack, breedPick, depth, getEngine, resetPlantSnapshotForNewSeed, showStatus]);

    const selectBranch = useCallback((idx: number) => {
        const safeIdx = ((idx % 12) + 12) % 12;
        setSelectedBranch(safeIdx);
        const snap = liveSnapshotRef.current;
        let nextCandidates = snap.candidates;
        if (nextCandidates) {
            nextCandidates = {
                A: toStudioGardenCandidate({ slot: 'A', candidateId: nextCandidates.A.id, label: 'A', character: '', seedGenome: snap.slotSeeds.A, radii: snap.slotRadii.A }, safeIdx),
                B: toStudioGardenCandidate({ slot: 'B', candidateId: nextCandidates.B.id, label: 'B', character: '', seedGenome: snap.slotSeeds.B, radii: snap.slotRadii.B }, safeIdx),
                C: toStudioGardenCandidate({ slot: 'C', candidateId: nextCandidates.C.id, label: 'C', character: '', seedGenome: snap.slotSeeds.C, radii: snap.slotRadii.C }, safeIdx),
            };
            setCandidatesState(nextCandidates);
        }
        liveSnapshotRef.current = { ...snap, selectedBranch: safeIdx, candidates: nextCandidates };
        showStatus(`${NOTE_RING[safeIdx]} branch selected (${branchNoteName(safeIdx, activeTrackRef.current)})`);
    }, [showStatus]);

    const applyBranchRadiusState = useCallback((
        idx: number,
        radius: number,
        options?: { deferHeavy?: boolean; liveOnly?: boolean; baselineRadius?: number },
    ): TrackGenome => {
        const safeIdx = ((idx % 12) + 12) % 12;
        const g = Math.round(clamp(radius, 0, 1) * 1000) / 1000;
        const snap = liveSnapshotRef.current;
        const slot = selectedSlotRef.current;
        const slotSeed = snap.slotSeeds[slot] ?? parentRef.current;
        const evolved = evolveBranchGenome(slotSeed, safeIdx, g);

        const nextRadii = (snap.slotRadii[slot] ?? bulbGrowthRef.current).slice();
        const baseline = options?.baselineRadius ?? snap.slotRadii.Original[safeIdx];
        nextRadii[safeIdx] = g;
        const updatedSlotRadii = { ...snap.slotRadii, [slot]: nextRadii };
        bulbGrowthRef.current = nextRadii;

        if (options?.deferHeavy || options?.liveOnly) {
            snap.selectedBranch = safeIdx;
            snap.slotRadii = updatedSlotRadii;
            publishLiveGrowth(nextRadii, safeIdx);
        } else {
            let nextCandidates = snap.candidates;
            if (nextCandidates && slot !== 'Original') {
                nextCandidates = {
                    ...nextCandidates,
                    [slot]: toStudioGardenCandidate(
                        { slot, candidateId: nextCandidates[slot].id, label: slot, character: '', seedGenome: slotSeed, radii: nextRadii },
                        safeIdx,
                    ),
                };
                setCandidatesState(nextCandidates);
            }

            liveSnapshotRef.current = {
                ...snap,
                selectedBranch: safeIdx,
                plantRevision: snap.plantRevision + (slot === 'Original' && g !== baseline ? 1 : 0),
                slotRadii: updatedSlotRadii,
                candidates: nextCandidates,
            };
        }

        if (!options?.liveOnly) {
            setSelectedBranch(safeIdx);
            setBulbGrowth(nextRadii);
            setBulbBranches(prev => {
                if (prev.length === 12) {
                    const next = prev.slice();
                    next[safeIdx] = evolved;
                    return next;
                }
                return makeBulbBranches(slotSeed, nextRadii);
            });
        }

        if (engineRef.current?.getStatus().phrasePlaying) {
            engineRef.current.setPatchControls(slotSeed.controls ?? EMPTY_PATCH_CONTROLS, safeIdx, g);
            engineRef.current.switchPhraseSlot(slotToGrowId(slot), evolved);
        }
        return evolved;
    }, []);

    const playRingNote = useCallback((branch: number) => {
        const snap = liveSnapshotRef.current;
        const slot = selectedSlotRef.current;
        const growth = snap.slotRadii[slot][branch];
        const genome = evolveBranchGenome(snap.slotSeeds[slot], branch, growth);
        const isDrumKit = activeTrackRef.current === 'drums' && isDrumKitId(genome.drumKit);
        const noteName = branchNoteName(branch, activeTrackRef.current);
        const kit = isDrumKit ? getDrumKit(genome.drumKit) : null;
        const art = isDrumKit ? DRUM_BRANCH_ARTICULATIONS[((branch % 12) + 12) % 12] : null;
        const label = kit && art ? `${kit.shortLabel} · ${art.label}` : `${NOTE_RING[branch]} sector (${noteName})`;
        hoverRef.current = null;
        wheelHoldRef.current = false;
        void getEngine().auditionOnce(genome, {
            noteName: art?.label ?? noteName,
            branch,
            growth,
            durationMs: 360,
            slot: slotToGrowId(slot),
            sourceLabel: label,
        });
        showStatus(
            kit && art
                ? `Playing ${kit.shortLabel} · ${art.label} at ${Math.round(growth * 100)}% growth`
                : `Playing ${noteName} at ${Math.round(growth * 100)}% growth`,
        );
    }, [getEngine, showStatus]);

    const holdAtBranch = useCallback((branch: number, update = false) => {
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        const radius = snap.slotRadii[slot][branch] ?? 0;
        const genome = evolveBranchGenome(snap.slotSeeds[slot], branch, radius);
        const engine = getEngine();
        const options = { branch, radius, noteName: branchNoteName(branch, snap.target.trackId), slot: slotToGrowId(slot) };
        if (update) engine.updateHold(genome, options);
        else void engine.startHold(genome, options);
    }, [getEngine]);

    const handleSectorHover = useCallback((branch: number | null) => {
        if (branch === null) return;
        if (dragRef.current || wheelHoldRef.current) return;
        const existing = engineRef.current;
        if (existing?.getStatus().phrasePlaying) return;
        const alreadyRunning = existing?.getStatus().audioState === 'running';
        const userActivated = typeof navigator !== 'undefined' && Boolean(navigator.userActivation?.hasBeenActive);
        if (!alreadyRunning && !userActivated) return;

        const snap = liveSnapshotRef.current;
        const slot = selectedSlotRef.current;
        const growth = snap.slotRadii[slot][branch] ?? 0;
        const genome = evolveBranchGenome(snap.slotSeeds[slot], branch, growth);
        const isDrumKit = activeTrackRef.current === 'drums' && isDrumKitId(genome.drumKit);
        const noteName = branchNoteName(branch, activeTrackRef.current);
        const kit = isDrumKit ? getDrumKit(genome.drumKit) : null;
        const art = isDrumKit ? DRUM_BRANCH_ARTICULATIONS[((branch % 12) + 12) % 12] : null;
        const label = kit && art ? `${kit.shortLabel} · ${art.label}` : `${NOTE_RING[branch]} sector (${noteName})`;
        hoverRef.current = null;
        void getEngine().triggerSectorHover(genome, {
            branch,
            growth,
            noteName: art?.label ?? noteName,
            slot: slotToGrowId(slot),
            sourceLabel: label,
            allowSilentUnlock: userActivated,
        }).then(res => {
            if (res.ok) {
                showStatus(
                    kit && art
                        ? `${kit.shortLabel} · ${art.label} (${NOTE_RING[branch]})`
                        : `${NOTE_RING[branch]} (${noteName}) · ${Math.round(growth * 100)}% growth`,
                );
            }
        });
    }, [getEngine, showStatus]);

    const handleProximity = useCallback((branch: number | null) => {
        const engine = engineRef.current;
        if (!engine || dragRef.current || wheelHoldRef.current) return;
        const last = hoverRef.current;
        if (last === branch) return;
        if (branch === null) {
            hoverRef.current = null;
            if (last !== null) engine.stopHold(false);
            return;
        }
        const status = engine.getStatus();
        if (status.audioState !== 'running' || status.phrasePlaying) return;
        const snap = liveSnapshotRef.current;
        // Keep moving inside the inner plant glass silent on Drums so branches can be
        // hovered and dragged freely without triggering C..B drum beats.
        if (snap.target.trackId === 'drums') return;
        hoverRef.current = branch;
        holdAtBranch(branch, last !== null && status.listening);
    }, [holdAtBranch]);

    const handleWheelAudition = useCallback((active: boolean, allowUnlock = false) => {
        const engine = engineRef.current;
        if (!active) {
            if (wheelPhraseRef.current) engine?.stopAll(false);
            else if (wheelHoldRef.current) engine?.stopHold(false);
            wheelPhraseRef.current = false;
            wheelHoldRef.current = false;
            return;
        }
        if (dragRef.current || wheelHoldRef.current || engine?.getStatus().phrasePlaying) return;
        const preview = allowUnlock ? getEngine() : engine;
        if (!preview || (!allowUnlock && preview.getStatus().audioState !== 'running')) return;
        const branch = liveSnapshotRef.current.selectedBranch;
        const transfer = hoverRef.current !== null && preview.getStatus().listening;
        hoverRef.current = null;
        wheelHoldRef.current = true;
        const dryPhrase = allowUnlock ? null : dryPhraseRef.current;
        if (dryPhrase) {
            const snap = liveSnapshotRef.current;
            const radius = snap.slotRadii.Original[branch];
            const genome = evolveBranchGenome(snap.slotSeeds.Original, branch, radius);
            wheelPhraseRef.current = true;
            preview.setPatchControls(genome.controls ?? {}, branch, radius);
            void preview.startPhraseLoop(dryPhrase, 'original', genome);
            return;
        }
        holdAtBranch(branch, transfer);
    }, [getEngine, holdAtBranch]);

    const handleToneAudition = useCallback((active: boolean) => handleWheelAudition(active, true), [handleWheelAudition]);
    const handleTonePrepare = useCallback(() => {
        const engine = getEngine();
        if (engine.getStatus().audioState !== 'running') void engine.unlock();
    }, [getEngine]);
    const handleToneTap = useCallback(() => {
        if (dragRef.current || engineRef.current?.getStatus().phrasePlaying) return;
        playRingNote(liveSnapshotRef.current.selectedBranch);
    }, [playRingNote]);

    const changePatchControl = useCallback((key: keyof GardenPatchControls, value?: number) => {
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        const branch = snap.selectedBranch;
        const seed = snap.slotSeeds[slot];
        const radii = snap.slotRadii[slot];
        if (seed.controls?.[key] === value) return;
        const controls = { ...seed.controls };
        if (value === undefined) delete controls[key];
        else controls[key] = value;
        const nextSeed = { ...seed, controls };
        const candidates = snap.candidates && slot !== 'Original'
            ? { ...snap.candidates, [slot]: toStudioGardenCandidate({
                slot, candidateId: snap.candidates[slot].id, label: slot, character: '', seedGenome: nextSeed, radii,
            }, branch) }
            : snap.candidates;
        liveSnapshotRef.current = { ...snap, slotSeeds: { ...snap.slotSeeds, [slot]: nextSeed }, candidates };
        if (candidates !== snap.candidates) setCandidatesState(candidates);
        setBulbBranches(makeBulbBranches(nextSeed, radii));
        engineRef.current?.setPatchControls(controls, branch, radii[branch]);
    }, []);

    /** Branch growth is independent of pitch-ring auditions and wheel modulation. */
    const handleRadialGesture = useCallback((gesture: GardenGesture) => {
        const safeBranch = ((Math.round(gesture.branch) % 12) + 12) % 12;
        const isFine = Boolean(gesture.fine || fineToggleRef.current || shiftHeldRef.current);
        const noteName = branchNoteName(safeBranch, activeTrackRef.current);
        const activeGrowSlot = slotToGrowId(selectedSlotRef.current);
        const engine = getEngine();

        // Keyboard gestures emit start -> move -> end synchronously; play a crisp bounded audition.
        if (gesture.pointer === 'keyboard') {
            if (gesture.type === 'cancel') {
                stopAuditionNow(true);
                showStatus('Branch audition canceled');
                return;
            }
            const evolved = applyBranchRadiusState(safeBranch, gesture.radius);
            if (gesture.type === 'end') {
                void engine.auditionOnce(evolved, {
                    noteName,
                    durationMs: 280,
                    slot: activeGrowSlot,
                    sourceLabel: `${NOTE_RING[safeBranch]} (${noteName})`,
                });
                showStatus(`${NOTE_RING[safeBranch]} · ${noteName} · growth ${gesture.radius.toFixed(2)}${isFine ? ' (fine)' : ''}`);
            }
            return;
        }

        if (gesture.type === 'start') {
            const transfer = hoverRef.current === safeBranch && engine.getStatus().listening;
            hoverRef.current = null;
            const currentStored = bulbGrowthRef.current[safeBranch] ?? 0;
            const effective = isFine ? currentStored : gesture.radius;
            dragRef.current = {
                branch: safeBranch,
                startRadius: currentStored,
                lastRawRadius: gesture.radius,
                effectiveRadius: effective,
                pointer: gesture.pointer,
            };
            const evolved = applyBranchRadiusState(safeBranch, effective, { deferHeavy: true });
            const options = { branch: safeBranch, radius: effective, noteName, slot: activeGrowSlot };
            if (transfer) engine.updateHold(evolved, options);
            else void engine.startHold(evolved, options);
            showStatus(engine.getStatus().listening
                ? `Auditioning ${NOTE_RING[safeBranch]} (${noteName}) · growth ${effective.toFixed(2)}`
                : 'Starting Garden audio…');
            return;
        }

        const active = dragRef.current;
        if (!active || active.branch !== safeBranch || active.pointer !== gesture.pointer) return;
        if (gesture.type === 'cancel') {
            dragRef.current = null;
            applyBranchRadiusState(safeBranch, active.effectiveRadius, { deferHeavy: false, baselineRadius: active.startRadius });
            engine.stopHold(true);
            showStatus(`${NOTE_RING[safeBranch]} audition canceled`);
            return;
        }
        const radius = stepBranchRadius({
            previousRaw: active.lastRawRadius, previousEffective: active.effectiveRadius,
            nextRaw: gesture.radius, fine: isFine,
        });
        if (gesture.type === 'move') {
            const evolved = applyBranchRadiusState(safeBranch, radius, {
                deferHeavy: true,
                liveOnly: instrumentVisualRef.current === 'r3f',
            });
            dragRef.current = { ...active, lastRawRadius: gesture.radius, effectiveRadius: radius };
            engine.updateHold(evolved, { branch: safeBranch, radius, noteName, slot: activeGrowSlot });
        } else if (gesture.type === 'end') {
            dragRef.current = null;
            applyBranchRadiusState(safeBranch, radius, { deferHeavy: false, baselineRadius: active.startRadius });
            engine.stopHold(false);
            if (active.pointer === 'touch' && engine.getStatus().audioState === 'idle') {
                // Touchend may confer activation. The released hold must never start afterwards.
                void engine.unlock().then(result => {
                    if (result.ok && !dragRef.current && engineRef.current === engine) showStatus('Garden audio ready');
                });
                return;
            }
            showStatus(`${NOTE_RING[safeBranch]} branch set to ${radius.toFixed(2)} (audition stopped)`);
        }
    }, [applyBranchRadiusState, getEngine, showStatus, stopAuditionNow]);

    const handleSliderGrowth = useCallback((value: number, keepHold = false) => {
        const evolved = applyBranchRadiusState(selectedBranch, value);
        const noteName = branchNoteName(selectedBranch, activeTrackRef.current);
        if (keepHold && engineRef.current?.getStatus().listening) {
            engineRef.current.updateHold(evolved, { branch: selectedBranch, radius: value, noteName });
        }
        showStatus(`${NOTE_RING[selectedBranch]} branch growth ${value.toFixed(2)}`);
    }, [applyBranchRadiusState, selectedBranch, showStatus]);

    const replantSelectedBranch = useCallback(() => {
        const branch = bulbBranches[selectedBranch];
        if (!branch) return;
        const replantedSeed: TrackGenome = {
            ...branch,
            seedKey: normalizeSeedKey(`${parent.seedKey ?? 'seed'}-${NOTE_RING[selectedBranch].replace('#', 's')}`),
        };
        plantSeedGenome(replantedSeed, activeTrack, 0);
        setPage('grow');
        showStatus(`${NOTE_RING[selectedBranch]} replanted as seed (not applied to track)`);
    }, [activeTrack, bulbBranches, parent.seedKey, plantSeedGenome, selectedBranch, showStatus]);

    const updateParent = useCallback((patch: Partial<TrackGenome>) => {
        const next: TrackGenome = { ...parent, ...patch };
        setParent(next);
        parentRef.current = next;
        const nextForest = makeForest(next, depth);
        setForest(nextForest);
        setSelectedForestId(nextForest[0] ? gardenGenomeFavoriteKey(nextForest[0]) : null);
        resetPlantSnapshotForNewSeed(next, activeTrack, depth, bulbGrowthRef.current);
        showStatus('Seed DNA updated in Garden. Apply DNA to change the track.');
    }, [activeTrack, depth, parent, resetPlantSnapshotForNewSeed, showStatus]);

    const handleSelectVariationSlot = useCallback((nextSlot: GardenSlot) => {
        const snap = liveSnapshotRef.current;
        if (nextSlot !== 'Original' && !snap.candidates?.[nextSlot]) return;
        if (hoverRef.current !== null || wheelHoldRef.current || dragRef.current) stopAuditionNow(true);
        const nextSeed = snap.slotSeeds[nextSlot] ?? parentRef.current;
        const nextRadii = (snap.slotRadii[nextSlot] ?? bulbGrowthRef.current).slice();
        liveSnapshotRef.current = {
            ...snap,
            selectedSlot: nextSlot,
        };
        selectedSlotRef.current = nextSlot;
        setSelectedSlot(nextSlot);
        bulbGrowthRef.current = nextRadii;
        setBulbGrowth(nextRadii);
        setBulbBranches(makeBulbBranches(nextSeed, nextRadii));

        // Only morph an ALREADY-running phrase loop; selecting while idle stays 100% silent (0 AudioContexts)!
        if (engineRef.current?.getStatus().phrasePlaying) {
            const growth = nextRadii[snap.selectedBranch] ?? 0;
            const activeGenome = evolveBranchGenome(nextSeed, snap.selectedBranch, growth);
            engineRef.current.setPatchControls(nextSeed.controls ?? {}, snap.selectedBranch, growth);
            engineRef.current.switchPhraseSlot(slotToGrowId(nextSlot), activeGenome);
            showStatus(`Comparing ${nextSlot} (loop position preserved)`);
        } else {
            showStatus(`${nextSlot} selected (silent until Play)`);
        }
    }, [showStatus, stopAuditionNow]);

    const handleChangeDrumSample = useCallback((sampleToken: string) => {
        stopAuditionNow(true);
        setTargetDrumSample(sampleToken);
        const snap = liveSnapshotRef.current;
        liveSnapshotRef.current = {
            ...snap,
            plantRevision: snap.plantRevision + 1,
            target: { trackId: 'drums', drumVoice: sampleToken },
            selectedSlot: 'Original',
            candidates: null,
            grownTrackPattern: null,
        };
        selectedSlotRef.current = 'Original';
        setSelectedSlot('Original');
        setCandidatesState(null);
        setComparisonView('empty');
        setCapturedPhrase(null);
        setGrowPrompt(`Make the ${sampleToken} crisper with more snap`);
        showStatus(`Drum target set to "${sampleToken}"`);
    }, [showStatus, stopAuditionNow]);

    const handleGrowThreeVariations = useCallback((rawIntent?: string, options?: GardenVariationRequestOptions): GardenActionResult => {
        const intent = (rawIntent ?? growPrompt).trim() || `Give this ${activeTrack} more bite`;
        const snap = liveSnapshotRef.current;
        const inspected = comparisonPort?.inspect();
        const request: GardenVariationRequest = {
            version: 1, roomId: inspected?.roomId ?? 'local', requestId: `grow_${snap.plantRevision}_${growReqSeqRef.current++}`,
            projectRevision: inspected?.projectRevision ?? 0, plantRevision: snap.plantRevision, target: snap.target, intent,
        };
        if (!comparisonPort) {
            growFamily(request, options);
            return { ok: true, message: 'Three variations ready.' };
        }
        if (!inspected) return { ok: false, message: 'Open Grow to request variations.' };
        pendingOptions.current = options;
        try {
            const receipt = comparisonPort.requestVariations(request);
            setComparisonView(comparisonViewFromReceipt(receipt));
            if (receipt.status === 'ready') return { ok: true, message: 'Three variations ready.' };
            const message = `Could not grow variations (${receipt.reason}).`;
            showStatus(message);
            return { ok: false, message };
        } finally { pendingOptions.current = undefined; }
    }, [activeTrack, comparisonPort, growFamily, growPrompt, showStatus]);

    const resolvedPhraseSource = useMemo(() => {
        const currentTarget: GardenTarget = activeTrack === 'drums'
            ? { trackId: 'drums', drumVoice: targetDrumSample }
            : { trackId: activeTrack };

        if (capturedPhrase && capturedPhrase.trackId === activeTrack) {
            return {
                phrase: {
                    ...capturedPhrase,
                    targetSampleToken: activeTrack === 'drums' ? targetDrumSample : undefined,
                    targetDrumVoice: activeTrack === 'drums' ? classifyDrumSampleToken(targetDrumSample) : undefined,
                },
                referenceLabel: activeTrack === 'drums' ? `Reference ${targetDrumSample}` : `Reference ${defaultTestNoteForTrack(activeTrack)}`,
            };
        }

        if (comparisonPort) {
            const source = comparisonPort.auditionSource(currentTarget);
            if (source.kind === 'phrase') {
                return {
                    phrase: fromStudioGardenPhrase(source.phrase, currentTarget.drumVoice),
                    referenceLabel: activeTrack === 'drums' ? `Reference ${targetDrumSample}` : `Reference ${defaultTestNoteForTrack(activeTrack)}`,
                };
            }
            const refLabel = 'note' in source
                ? `Reference ${source.note.toUpperCase()}`
                : `Reference ${source.hit}`;
            return { phrase: null, referenceLabel: refLabel };
        }

        const localPhrase = extractPhraseFromTrackPattern(
            state?.tracks?.[activeTrack]?.pattern,
            activeTrack,
            state?.bpm ?? 120,
            { targetDrumVoice: activeTrack === 'drums' ? classifyDrumSampleToken(targetDrumSample) : undefined },
        );
        return {
            phrase: localPhrase
                ? { ...localPhrase, targetSampleToken: activeTrack === 'drums' ? targetDrumSample : undefined }
                : null,
            referenceLabel: activeTrack === 'drums' ? `Reference ${targetDrumSample}` : `Reference ${defaultTestNoteForTrack(activeTrack)}`,
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTrack, capturedPhrase, comparisonPort, state, targetDrumSample, candidatesState, selectedSlot]);

    const handlePlayComparisonPhrase = useCallback(() => {
        const phrase = resolvedPhraseSource.phrase;
        if (!phrase) return;
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        const slotSeed = snap.slotSeeds[slot] ?? parentRef.current;
        const growth = snap.slotRadii[slot]?.[snap.selectedBranch] ?? 0;
        const activeGenome = evolveBranchGenome(slotSeed, snap.selectedBranch, growth);
        const engine = getEngine();
        engine.setPatchControls(slotSeed.controls ?? {}, snap.selectedBranch, growth);
        void engine.startPhraseLoop(phrase, slotToGrowId(slot), activeGenome).then(result => {
            if (result.ok && engine.getStatus().phrasePlaying) showStatus(`Looping ${phrase.label}`);
        });
    }, [getEngine, resolvedPhraseSource.phrase, showStatus]);

    const handleStopComparisonPhrase = useCallback(() => {
        engineRef.current?.stopPhraseLoop(false);
        showStatus('Phrase comparison stopped');
    }, [showStatus]);

    const handlePlayReferenceSound = useCallback(() => {
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        const slotSeed = snap.slotSeeds[slot] ?? parentRef.current;
        const growth = snap.slotRadii[slot]?.[snap.selectedBranch] ?? 0;
        const activeGenome = evolveBranchGenome(slotSeed, snap.selectedBranch, growth);
        const engine = getEngine();
        engine.setPatchControls(slotSeed.controls ?? {}, snap.selectedBranch, growth);
        const drumVoice = classifyDrumSampleToken(targetDrumSample) ?? 'snare';
        void engine.auditionReferenceHit(activeTrack, activeGenome, slotToGrowId(slot), drumVoice, targetDrumSample).then(result => {
            if (result.ok && engine.getStatus().listening) showStatus(`Playing ${resolvedPhraseSource.referenceLabel} on ${slot}`);
        });
    }, [activeTrack, getEngine, resolvedPhraseSource.referenceLabel, showStatus, targetDrumSample]);

    const handleCaptureTrackPhrase = useCallback(async () => {
        if (isCapturingPhrase) return;
        const currentTarget: GardenTarget = activeTrack === 'drums'
            ? { trackId: 'drums', drumVoice: targetDrumSample }
            : { trackId: activeTrack };
        captureAbortRef.current?.abort();
        const ctrl = new AbortController();
        captureAbortRef.current = ctrl;
        setIsCapturingPhrase(true);
        try {
            if (comparisonPort) {
                const taken = await comparisonPort.capture(currentTarget, ctrl.signal);
                if (ctrl.signal.aborted) return;
                if (taken && taken.events.length > 0) {
                    const converted = fromStudioGardenPhrase(taken, currentTarget.drumVoice);
                    setCapturedPhrase(converted);
                    if (engineRef.current?.getStatus().phrasePlaying) {
                        const snap = liveSnapshotRef.current;
                        const slot = snap.selectedSlot;
                        const activeGenome = evolveBranchGenome(
                            snap.slotSeeds[slot] ?? parentRef.current,
                            snap.selectedBranch,
                            snap.slotRadii[slot]?.[snap.selectedBranch] ?? 0,
                        );
                        engineRef.current.switchPhraseSlot(slotToGrowId(slot), activeGenome, converted);
                    }
                    showStatus(`Captured ${converted.events.length} events for comparison`);
                } else {
                    showStatus('Empty take · reference preview remains ready');
                }
                return;
            }
            const fallbackTake = extractPhraseFromTrackPattern(
                stateRef.current?.tracks?.[activeTrack]?.pattern,
                activeTrack,
                stateRef.current?.bpm ?? 120,
                {
                    takeSeed: `take_${Date.now()}`,
                    targetDrumVoice: activeTrack === 'drums' ? classifyDrumSampleToken(targetDrumSample) : undefined,
                },
            );
            if (fallbackTake) {
                setCapturedPhrase({
                    ...fallbackTake,
                    sourceKind: 'captured',
                    targetSampleToken: activeTrack === 'drums' ? targetDrumSample : undefined,
                });
                showStatus(`Captured ${fallbackTake.events.length} events for comparison`);
            } else {
                showStatus('Empty take · reference preview remains ready');
            }
        } finally {
            if (captureAbortRef.current === ctrl) {
                captureAbortRef.current = null;
            }
            setIsCapturingPhrase(false);
        }
    }, [activeTrack, comparisonPort, isCapturingPhrase, showStatus, targetDrumSample]);

    const handleApplySelectedSound = useCallback((): GardenActionResult => {
        const report = (ok: boolean, message: string) => { showStatus(message); return { ok, message }; };
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        if (slot === 'Original') {
            const seed = snap.slotSeeds.Original;
            if (!seed.controls || !Object.keys(seed.controls).length) return report(false, 'Choose a sound control to apply.');
            const controls = seed.controls;
            const branch = snap.selectedBranch;
            const controlPoint = { seed: seed.seedKey ?? seed.id, branch, growth: snap.slotRadii.Original[branch] };
            stopAuditionNow(true);
            if (comparisonPort) {
                const current = comparisonPort.inspect();
                const result = current && comparisonPort.applyOriginalControls?.({
                    roomId: current.roomId,
                    projectRevision: current.projectRevision,
                    plantRevision: current.plantRevision,
                    target: current.target,
                    controls,
                    controlPoint,
                });
                return report(result?.status === 'applied', result?.status === 'applied'
                    ? `Applied Original controls to ${TRACK_LABELS[activeTrack]}`
                    : result?.reason ?? 'Open Grow to apply these controls.');
            }
            const result = editGardenOriginalControls(stateRef.current?.tracks?.[activeTrack]?.pattern ?? '',
                snap.target, controls, controlPoint);
            if (result.status === 'edited') {
                onApplyPattern(activeTrack, result.source);
                return report(true, `Applied Original controls to ${TRACK_LABELS[activeTrack]}`);
            } else {
                return report(false, result.reason);
            }
        }
        if (!snap.candidates?.[slot]) return report(false, 'Grow this variation first.');
        const chosen = snap.candidates[slot];
        stopAuditionNow(false);

        if (comparisonPort) {
            const inspected = comparisonPort.inspect();
            if (!inspected) {
                return report(false, 'Open Grow to apply the selected sound.');
            }
            const res = comparisonPort.apply({
                roomId: inspected.roomId,
                projectRevision: inspected.projectRevision,
                plantRevision: inspected.plantRevision,
                target: inspected.target,
                slot,
                candidateId: chosen.id,
            });
            if (res.status === 'applied') {
                setReviewFallbackDraft(null);
                const updatedTrackPat = stateRef.current?.tracks?.[activeTrack]?.pattern ?? snap.grownTrackPattern;
                liveSnapshotRef.current = { ...liveSnapshotRef.current, grownTrackPattern: updatedTrackPat };
                return report(true, `Applied ${slot} sound to ${TRACK_LABELS[activeTrack]} (notes preserved)`);
            } else if (res.status === 'stale' || res.status === 'unavailable') {
                setComparisonView('stale');
                return report(false, res.reason);
            } else if (res.status === 'review') {
                setReviewFallbackDraft(res.draft?.referenceSource ?? null);
                return report(false, res.reason);
            }
            return report(false, 'The sound could not be applied.');
        }

        // Standalone timbre-only fallback when no GardenComparisonContext wraps SynplantGarden
        const currentPattern = stateRef.current?.tracks?.[activeTrack]?.pattern ?? '';
        const slotSeed = snap.slotSeeds[slot] ?? parentRef.current;
        const familyStub = growCandidateFamily(
            snap.slotSeeds.Original,
            {
                prompt: growPrompt,
                trackId: activeTrack,
                drumVoice: activeTrack === 'drums' ? classifyDrumSampleToken(targetDrumSample) : undefined,
                plantRevision: snap.plantRevision,
            },
            snap.slotRadii.Original,
        );
        familyStub.slots[slot] = {
            ...familyStub.slots[slot],
            candidateId: chosen.id,
            seedGenome: slotSeed,
            radii: snap.slotRadii[slot].slice(),
        };
        const req = buildApplySoundRequest(familyStub, slot, snap.selectedBranch, snap.grownTrackPattern ?? undefined);
        const edited = applyTimbreToTrackPattern(currentPattern, { ...req, targetSampleToken: snap.target.drumVoice });
        if (edited.status === 'applied') {
            setReviewFallbackDraft(null);
            onApplyPattern(activeTrack, edited.nextPattern);
            liveSnapshotRef.current = { ...liveSnapshotRef.current, grownTrackPattern: edited.nextPattern };
            return report(true, edited.message);
        } else if (edited.status === 'stale') {
            setComparisonView('stale');
            return report(false, edited.message);
        } else {
            setReviewFallbackDraft(edited.reviewDraft);
            return report(false, edited.message);
        }
    }, [activeTrack, comparisonPort, growPrompt, onApplyPattern, showStatus, stopAuditionNow, targetDrumSample]);

    const selectForestVariant = useCallback((g: TrackGenome, autoAudition = true) => {
        const nextSeed: TrackGenome = {
            ...g,
            trackId: g.trackId ?? activeTrackRef.current,
            seedKey: g.seedKey ?? parentRef.current.seedKey ?? normalizeSeedKey(g.id),
        };
        setSelectedForestId(gardenGenomeFavoriteKey(g));
        setParent(nextSeed);
        parentRef.current = nextSeed;
        const snap = liveSnapshotRef.current;
        const keptRadii = snap.slotRadii.Original.some(r => r > 0.05) ? snap.slotRadii.Original.slice() : NOTE_RING.map(() => 0.32);
        resetPlantSnapshotForNewSeed(nextSeed, nextSeed.trackId, depth, keptRadii);
        const info = summarizeGenome(nextSeed);
        const label = `${info.vibe} ${info.synth}`;
        if (autoAudition) {
            const engine = getEngine();
            if (nextSeed.trackId === 'drums' && isDrumKitId(nextSeed.drumKit)) {
                void engine.auditionDrumKitPreview(nextSeed, { bpm: stateRef.current?.bpm ?? 118, sourceLabel: label }).then(res => {
                    if (res.ok) showStatus(`Loaded & playing ${label}`);
                });
            } else {
                const noteName = defaultTestNoteForTrack(nextSeed.trackId);
                void engine.auditionOnce(nextSeed, { noteName, durationMs: 540, sourceLabel: label }).then(res => {
                    if (res.ok) showStatus(`Loaded & playing ${label} (${noteName})`);
                });
            }
        } else {
            showStatus(`Loaded ${label} into plant`);
        }
    }, [depth, getEngine, resetPlantSnapshotForNewSeed, showStatus]);

    const handleChangePlantSound = useCallback((value: string) => {
        stopAuditionNow(true);
        if (activeTrack === 'drums' && isDrumKitId(value)) {
            const kitDef = GITHUB_DRUM_KITS[value];
            const nextSeed: TrackGenome = {
                ...parentRef.current,
                trackId: 'drums',
                drumKit: value,
                drumDepth: depth,
                drumGroove: parentRef.current.drumGroove ?? 0,
                synth: kitDef.shortLabel,
            };
            setParent(nextSeed);
            parentRef.current = nextSeed;
            forestGenRef.current += 1;
            const nextForest = makeForest(nextSeed, depth, forestGenRef.current);
            // Put an exact variant of the chosen kit first so the library reflects the chosen drum machine
            const kitFirst: TrackGenome = {
                ...nextForest[0],
                drumKit: value,
                id: `drum_${depth}_${value.toLowerCase()}_${nextForest[0].drumGroove ?? 0}_sel`,
            };
            const mergedForest = [kitFirst, ...nextForest.slice(1)];
            setForest(mergedForest);
            setSelectedForestId(gardenGenomeFavoriteKey(kitFirst));
            const keptRadii = bulbGrowthRef.current.some(r => r > 0.05) ? bulbGrowthRef.current : NOTE_RING.map(() => 0.35);
            resetPlantSnapshotForNewSeed(kitFirst, 'drums', depth, keptRadii);
            const info = summarizeGenome(kitFirst);
            void getEngine().auditionDrumKitPreview(kitFirst, {
                bpm: stateRef.current?.bpm ?? 118,
                sourceLabel: `${info.vibe} ${kitDef.shortLabel}`,
            });
            showStatus(`Plant drum kit set to ${kitDef.label}`);
            return;
        }
        const nextSeed: TrackGenome = { ...parentRef.current, synth: value };
        setParent(nextSeed);
        parentRef.current = nextSeed;
        forestGenRef.current += 1;
        const nextForest = makeForest(nextSeed, depth, forestGenRef.current);
        const synthFirst: TrackGenome = { ...nextForest[0], synth: value, id: `${nextForest[0].id}_${value}` };
        const mergedForest = [synthFirst, ...nextForest.slice(1)];
        setForest(mergedForest);
        setSelectedForestId(gardenGenomeFavoriteKey(synthFirst));
        const keptRadii = bulbGrowthRef.current.some(r => r > 0.05) ? bulbGrowthRef.current : NOTE_RING.map(() => 0.35);
        resetPlantSnapshotForNewSeed(synthFirst, activeTrack, depth, keptRadii);
        const noteName = defaultTestNoteForTrack(activeTrack);
        const info = summarizeGenome(synthFirst);
        void getEngine().auditionOnce(synthFirst, {
            noteName,
            durationMs: 520,
            sourceLabel: `${info.vibe} ${info.synth}`,
        });
        showStatus(`Plant synth set to ${value}`);
    }, [activeTrack, depth, getEngine, resetPlantSnapshotForNewSeed, showStatus, stopAuditionNow]);

    const auditionGenomePreview = useCallback((g: TrackGenome, label: string, options?: { noteName?: string; plucked?: boolean; durationMs?: number }) => {
        const engine = getEngine();
        if (g.trackId === 'drums' && isDrumKitId(g.drumKit)) {
            void engine.auditionDrumKitPreview(g, {
                bpm: stateRef.current?.bpm ?? 118,
                sourceLabel: label,
            }).then(res => {
                if (res.ok) showStatus(`Auditioning ${label}`);
            });
            return;
        }
        const noteName = options?.noteName ?? defaultTestNoteForTrack(g.trackId);
        void engine.auditionOnce(g, {
            noteName,
            plucked: options?.plucked,
            durationMs: options?.durationMs ?? 540,
            sourceLabel: label,
        }).then(res => {
            if (res.ok) showStatus(`Auditioning ${label} (${noteName})`);
        });
    }, [getEngine, showStatus]);

    const handleRetryAudio = useCallback(async () => {
        const engine = getEngine();
        const res = engine.getStatus().audioState === 'blocked' ? await engine.retryUnlock() : await engine.unlock();
        if (res.ok) {
            showStatus('Garden audio unlocked and ready');
        } else if (res.error) {
            showStatus(res.error);
        }
    }, [getEngine, showStatus]);

    const handleGenopatchFile = useCallback(async (file: File) => {
        stopAuditionNow(true);
        setGenopatchError(null);
        setGenopatchStatus(`Analyzing ${file.name}...`);
        try {
            if (file.size === 0) {
                throw new Error('The selected file is empty.');
            }
            const buf = await file.arrayBuffer();
            const Ctx =
                window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!Ctx) throw new Error('AudioContext is not available in this browser.');
            const ctx = new Ctx();
            let audioBuffer: AudioBuffer;
            try {
                audioBuffer = await ctx.decodeAudioData(buf.slice(0));
            } finally {
                void ctx.close?.().catch(() => {});
            }

            const { features, candidates } = generateGenopatchCandidates(activeTrack, audioBuffer, file.name);
            if (!Number.isFinite(features.rms) || features.rms < 1e-4) {
                throw new Error('The file decoded to silence. Choose a short sample with audible signal.');
            }
            genopatchBufferRef.current = audioBuffer;
            setHasOriginalBuffer(true);
            setGenopatchFileName(file.name);
            setGenopatchFeatures(features);
            setGenopatchCandidates(candidates);
            const suggestedNote = features.estimatedNote && (GENOPATCH_TEST_NOTES as readonly string[]).includes(features.estimatedNote)
                ? features.estimatedNote
                : defaultTestNoteForTrack(activeTrack);
            setGenopatchTestNote(suggestedNote);
            setGenopatchStatus(`Analyzed ${file.name}: ${candidates.length} candidate strands ready for ${TRACK_LABELS[activeTrack]} (test note ${suggestedNote}).`);
        } catch (err) {
            console.error('[SynplantGarden] Genopatch failed:', err);
            genopatchBufferRef.current = null;
            setHasOriginalBuffer(false);
            setGenopatchFileName(null);
            setGenopatchFeatures(null);
            setGenopatchCandidates([]);
            const reason = err instanceof Error && err.message && !/Unable to decode audio data/i.test(err.message)
                ? err.message
                : `Could not decode "${file.name}". Choose a short valid WAV, MP3, OGG, or AIFF audio file.`;
            setGenopatchError(reason);
            setGenopatchStatus('Sample analysis failed. Load another short audio file to try again.');
        }
    }, [activeTrack, stopAuditionNow]);

    const handleDrop = useCallback((event: React.DragEvent<HTMLLabelElement>) => {
        event.preventDefault();
        const file = event.dataTransfer.files?.[0];
        if (file) void handleGenopatchFile(file);
    }, [handleGenopatchFile]);

    const auditionOriginalSample = useCallback(() => {
        const buffer = genopatchBufferRef.current;
        if (!buffer) return;
        const engine = getEngine();
        void engine.auditionBuffer(buffer, {
            targetRms: 0.22,
            sourceLabel: genopatchFileName ? `Original: ${genopatchFileName}` : 'Original sample',
        }).then(res => {
            if (res.ok) setGenopatchStatus(`Auditioning original sample (${genopatchFileName ?? 'imported'})`);
        });
    }, [genopatchFileName, getEngine]);

    const generateRealAudio = useCallback(async () => {
        if (aiGenerating) return;
        setAiGenerating(true);
        setAiMessage(`Generating real ${activeTrack} audio...`);
        try {
            const promptMap: Record<InstrumentType, string> = {
                drums: 'real drums electronic techno 909 kick snare hihat',
                bass: 'real bass synth deep sub bass electronic',
                melody: 'real melody synth lead electronic arpeggios',
                voice: 'real choir angelic voices ethereal orchestral strings',
                fx: 'real ambient pad atmospheric textures',
            };
            const response = await fetch('/api/agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: `real ${activeTrack}: ${promptMap[activeTrack]}` }),
            });
            const data = await response.json();
            if (data.type === 'musicgen' && data.audio_base64) {
                setAiMessage(`Generated real ${activeTrack}.`);
                setTimeout(() => setAiMessage(null), 5000);
            } else {
                setAiMessage('MusicGen server is not available.');
                setTimeout(() => setAiMessage(null), 8000);
            }
        } catch (err) {
            console.error('[SynplantGarden] MusicGen error:', err);
            setAiMessage('Real audio generation failed.');
            setTimeout(() => setAiMessage(null), 5000);
        } finally {
            setAiGenerating(false);
        }
    }, [activeTrack, aiGenerating]);

    const activeSlotSeed = liveSnapshotRef.current.slotSeeds[selectedSlot] ?? parent;
    const parentSummary = useMemo(() => summarizeGenome(activeSlotSeed), [activeSlotSeed]);
    // One seed key for the DOM hit layer and the 3D plant, so both always show the same skeleton.
    const gardenPlantSeed = selectedSlot === 'Original'
        ? `${activeTrack}:${activeSlotSeed.seedKey ?? activeSlotSeed.id}`
        : candidatesState?.[selectedSlot]?.id ?? activeSlotSeed.id;
    const activeSlotControls = activeSlotSeed.controls ?? EMPTY_PATCH_CONTROLS;
    // Botanical DNA: the active slot's genome and tone controls shape the leaves, roots, moss and tendrils.
    const plantTraits = useMemo(() => botanicalTraits(activeSlotSeed, activeSlotControls), [activeSlotSeed, activeSlotControls]);
    const selectedGenome = bulbBranches[selectedBranch] ?? activeSlotSeed;
    const selectedSummary = useMemo(() => summarizeGenome(selectedGenome), [selectedGenome]);
    const phraseCutoff = resolvedPhraseSource.phrase?.events.find(event =>
        activeTrack !== 'drums' || event.sampleToken === targetDrumSample)?.controls?.cutoff;
    const wheelRest = selectedSlot === 'Original' && resolvedPhraseSource.phrase
        ? gardenWheelRestPosition(typeof phraseCutoff === 'number' ? phraseCutoff : undefined)
        : gardenWheelRestPosition(selectedSummary.cutoffHz);
    const modWheel = modWheelOverride ?? wheelRest;
    dryPhraseRef.current = selectedSlot === 'Original' && wheelRest === 1 ? resolvedPhraseSource.phrase : null;
    useEffect(() => {
        wheelPositionRef.current = page === 'grow' ? modWheel : 0;
        engineRef.current?.setFilterWheel(wheelPositionRef.current);
    }, [auditionStatus.audioState, page, modWheel]);
    useEffect(() => {
        if (auditionStatus.audioState !== 'running') return;
        if (activeTrack === 'drums' && isDrumKitId(activeSlotSeed.drumKit)) {
            engineRef.current?.prewarmDrumKit(activeSlotSeed);
        }
    }, [auditionStatus.audioState, activeTrack, activeSlotSeed]);
    const selectedGrowth = bulbGrowth[selectedBranch] ?? 0;
    const selectedNoteName = branchNoteName(selectedBranch, activeTrack);
    const currentTrackPattern = state?.tracks?.[activeTrack]?.pattern || 'silence';
    const activePatternPreview = currentTrackPattern.replace(/^expr:/, '');
    const drumSampleOptions = useMemo(
        () => extractDrumTokensFromPattern(state?.tracks?.drums?.pattern),
        [state?.tracks?.drums?.pattern],
    );
    const activeSoundingSlot = auditionStatus.listening && auditionStatus.soundingSlot
        ? growIdToSlot(auditionStatus.soundingSlot)
        : '';
    const activeFx = useMemo(() => parent.fx ?? defaultFx(parent.trackId), [parent.fx, parent.trackId]);
    const meters = useMemo(() => featureMeters(genopatchFeatures), [genopatchFeatures]);
    const libraryGenomes = library === 'variants' ? forest : favorites;
    const librarySelection = libraryGenomes.find(genome => gardenGenomeFavoriteKey(genome) === selectedForestId) ?? libraryGenomes[0];
    const isAuditioning = (label: string) => auditionStatus.listening && auditionStatus.sourceLabel === label;
    const auditionKey = (label: string) => `optical-key optical-key--tab${isAuditioning(label) ? ' optical-key--alive' : ''}`;
    const branchAuditionLabel = `${NOTE_RING[selectedBranch]} branch`;
    const librarySelectionInfo = librarySelection ? summarizeGenome(librarySelection) : null;
    const patchAuditionLabel = librarySelectionInfo ? `${librarySelectionInfo.vibe} ${librarySelectionInfo.synth}` : '';
    const sampleAuditionLabel = genopatchFileName ? `Original: ${genopatchFileName}` : 'Original sample';

    const snapshot = liveSnapshotRef.current;
    useEffect(() => {
        writeGardenSession(projectId, { snapshot, names: slotNames, wheel: modWheelOverride, forest, forestKey: selectedForestId });
    }, [projectId, snapshot, slotNames, modWheelOverride, forest, selectedForestId]);

    const slotViews = useMemo(() => {
        function viewFor(slot: GardenSlot): GardenSlotView {
            const seed = snapshot.slotSeeds[slot];
            const radii = snapshot.slotRadii[slot];
            const genome = evolveBranchGenome(seed, snapshot.selectedBranch, radii[snapshot.selectedBranch]);
            const summary = summarizeGenome(genome);
            const candidate = slot !== 'Original' ? snapshot.candidates?.[slot] : undefined;
            const available = slot === 'Original' || Boolean(candidate);
            return { slot, available, candidateId: candidate?.id ?? null, radii,
                plantSeed: candidate?.id ?? `${seed.trackId}:${seed.seedKey ?? seed.id}`,
                label: slot === 'Original' ? 'Original' : slotNames?.['ABC'.indexOf(slot)] ?? `${summary.vibe} ${summary.synth}`,
                caption: slot === 'Original' ? 'Your current sound' : available ? `${summary.synth} · ${summary.cutoffHz} Hz` : 'Not grown yet',
                timbre: available ? { ...summary, ...resolveTimbreGenes(genome) } : null,
                waveform: available ? renderGenomeWaveform(genome, { branch: snapshot.selectedBranch }) : undefined };
        }
        return { Original: viewFor('Original'), A: viewFor('A'), B: viewFor('B'), C: viewFor('C') };
    }, [snapshot, slotNames]);
    useEffect(() => {
        useGardenStore.getState().publishView({ page, track: activeTrack, seedKey: snapshot.seed, depth,
            selectedBranch, selectedSlot, soundingSlot: activeSoundingSlot || null, comparison: comparisonView,
            slots: slotViews, controls: activeSlotSeed.controls ?? {}, modWheel, fine,
            listening: auditionStatus.listening, phrasePlaying: auditionStatus.phrasePlaying,
            audioState: auditionStatus.audioState, bpm: state?.bpm ?? null, musicalKey: state?.scale ?? null });
    }, [page, activeTrack, snapshot, depth, selectedBranch, selectedSlot, activeSoundingSlot, comparisonView,
        slotViews, activeSlotSeed, modWheel, fine, auditionStatus, state?.bpm, state?.scale]);

    const plantCurrent = useCallback(() => {
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        plantSeedGenome(snap.slotSeeds[slot], snap.target.trackId, snap.slotRadii[slot][snap.selectedBranch]);
    }, [plantSeedGenome]);

    useEffect(() => {
        useGardenStore.getState().registerActions({
            playNote: playRingNote, selectSlot: handleSelectVariationSlot,
            auditionSlot(slot) {
                if (slot !== 'Original' && !liveSnapshotRef.current.candidates?.[slot]) return;
                handleSelectVariationSlot(slot);
                if (resolvedPhraseSource.phrase) handlePlayComparisonPhrase(); else handlePlayReferenceSound();
            },
            requestVariations: async (prompt, options) => handleGrowThreeVariations(prompt, options),
            applySound: async () => handleApplySelectedSound(),
            applyToArrange: async () => {
                const snap = liveSnapshotRef.current;
                const slot = snap.selectedSlot;
                const seed = snap.slotSeeds[slot];
                const current = stateRef.current?.tracks[snap.target.trackId]?.pattern ?? '';
                const branch = snap.selectedBranch;
                const point = { seed: seed.seedKey ?? seed.id, branch, growth: snap.slotRadii[slot][branch] };
                if (!onArrangePattern) return { ok: false, message: 'Open the Studio arrangement first.' };
                if (slot !== 'Original' && (!snap.candidates || comparisonView !== 'ready' || current !== snap.grownTrackPattern))
                    return { ok: false, message: 'This track has changed. Grow new variations first.' };
                const source = current.trim() || genomeToPattern(seed);
                // A new, empty lane starts with this actual patch. An existing lane retains its phrase.
                const edit = slot !== 'Original' && snap.candidates
                    ? editGardenSound(source, snap.target, snap.candidates[slot].timbre)
                    : editGardenOriginalControls(source, snap.target, seed.controls ?? {}, point);
                return edit.status === 'edited' ? onArrangePattern(snap.target.trackId, edit.source) : { ok: false, message: edit.reason };
            },
            plantSelected: plantCurrent, setControl: changePatchControl,
        });
        return () => useGardenStore.getState().registerActions(null);
    }, [playRingNote, handleSelectVariationSlot, resolvedPhraseSource.phrase, handlePlayComparisonPhrase,
        handlePlayReferenceSound, handleGrowThreeVariations, handleApplySelectedSound, comparisonView,
        onArrangePattern, plantCurrent, changePatchControl]);

    const toggleFx = useCallback((tag: GenomeFx) => {
        const next = activeFx.includes(tag)
            ? activeFx.filter(f => f !== tag)
            : [...activeFx, tag];
        updateParent({ fx: next });
    }, [activeFx, updateParent]);

    useEffect(() => {
        const activeSubTab = rootRef.current?.querySelector<HTMLElement>('.garden-workflow-row nav button[aria-pressed="true"]');
        activeSubTab?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, [page]);

    const trackButtons = <div className="garden-track-buttons optical-key-group max-w-full overflow-x-auto studio-scrollbar" role="group" aria-label="Garden tracks">
        {TRACKS.map(track => <button key={track} type="button" className="optical-key optical-key--tab shrink-0"
            onClick={() => switchTrack(track)} aria-pressed={activeTrack === track}>
            {TRACK_LABELS[track]}
        </button>)}
    </div>;

    return (
        <div ref={rootRef} className="instrument garden-instrument h-full min-h-0 w-full overflow-hidden" data-garden-page={page} data-garden-listening={auditionStatus.listening ? 'true' : 'false'}>
            <div className="flex h-full min-h-0 flex-col">
                <header className="garden-workflow-header shrink-0 border-b border-white/10 bg-[#10151c] px-4 py-3 max-sm:px-3">
                    <div className="garden-heading flex flex-wrap items-center justify-between gap-3">
                        <div className="garden-name flex min-w-0 items-center gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-300/25 bg-cyan-300/10 text-cyan-200">
                                <Sprout className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                                <h3 className="truncate text-base font-semibold tracking-tight text-white">Synplant Garden</h3>
                                <p className="truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                                    {page === 'patches'
                                        ? 'Reproducible track patches'
                                        : `${TRACK_LABELS[activeTrack]} · ${parent.seedKey ?? 'seed'} · ${parentSummary.vibe} ${parentSummary.synth} · ${parentSummary.cutoffHz} Hz`}
                                </p>
                            </div>
                        </div>

                        <div className="garden-heading-actions">
                        {page !== 'patches' && <select className="garden-mobile-track" aria-label="Garden target track" title="Choose which Studio track the plant controls"
                            value={activeTrack} onChange={event => switchTrack(event.currentTarget.value as InstrumentType)}>
                            {TRACKS.map(track => <option key={track} value={track}>{TRACK_LABELS[track]}</option>)}
                        </select>}
                        {page === 'grow' && (
                            activeTrack === 'drums' ? (
                                <select
                                    className="garden-sound-select"
                                    aria-label="Plant sound"
                                    title="Change the drum kit loaded in the plant"
                                    value={isDrumKitId(activeSlotSeed.drumKit) ? activeSlotSeed.drumKit : 'RolandTR909'}
                                    onChange={event => handleChangePlantSound(event.currentTarget.value)}
                                >
                                    {Object.values(GITHUB_DRUM_KITS).map(kit => (
                                        <option key={kit.id} value={kit.id}>{kit.label}</option>
                                    ))}
                                </select>
                            ) : (
                                <select
                                    className="garden-sound-select"
                                    aria-label="Plant sound"
                                    title="Change the oscillator timbre loaded in the plant"
                                    value={activeSlotSeed.synth}
                                    onChange={event => handleChangePlantSound(event.currentTarget.value)}
                                >
                                    <option value="sawtooth">Sawtooth</option>
                                    <option value="square">Square</option>
                                    <option value="triangle">Triangle</option>
                                    <option value="sine">Sine</option>
                                    <option value="pink">Pink Noise</option>
                                </select>
                            )
                        )}
                                    <button type="button" className="garden-library-open optical-key optical-key--square" ref={libraryButtonRef}
                                        aria-label="Open patch library" aria-expanded={libraryOpen} aria-controls="garden-patch-library"
                                        onClick={() => { stopAuditionNow(true); setLibraryOpen(true); }}><PanelRight size={17}/></button>
                                    <button type="button" onClick={() => auditionStatus.listening ? stopAuditionNow(false) : void handleRetryAudio()}
                                        aria-label={auditionStatus.listening ? 'Stop Garden audition' : auditionStatus.audioState === 'idle' ? 'Enable Garden audio' : undefined}
                                        disabled={!auditionStatus.listening && auditionStatus.audioState !== 'idle'}
                                        className={`garden-audio-state optical-key optical-key--tab shrink-0${auditionStatus.listening ? ' optical-key--alive' : ''}`}>
                                        {auditionStatus.listening ? <Square className="h-3 w-3 fill-current" aria-hidden="true"/> : <i aria-hidden="true"/>}
                                        {auditionStatus.listening ? 'Stop audition' : auditionStatus.audioState === 'running' ? 'Audio ready'
                                            : auditionStatus.audioState === 'blocked' ? 'Audio unavailable' : 'Enable audio'}
                                    </button>
                        </div>
                    </div>

                    <div className="garden-workflow-row mt-3 flex flex-wrap items-center gap-3">
                        <nav className="optical-key-group max-w-full overflow-x-auto studio-scrollbar" aria-label="Garden workflow">
                            {PAGE_TABS.map(tab => {
                                const active = page === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => switchPage(tab.id)}
                                        className="optical-key optical-key--tab shrink-0"
                                        aria-pressed={active}
                                    >
                                        {tab.icon}
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </nav>

                        <div role="status" aria-live="polite" title={actionStatus} className="garden-action-status min-w-0 flex-1 truncate rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400 max-md:w-full max-md:flex-none">
                            {page === 'patches' ? 'Local patch planning · no model or sample upload required' : actionStatus}
                        </div>
                    </div>

                    {page !== 'grow' && page !== 'patches' && trackButtons}

                    {auditionStatus.unlockError && (
                        <div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-300/45 bg-rose-400/15 px-3 py-2 text-xs text-rose-100">
                            <span className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                {auditionStatus.unlockError}
                            </span>
                            <button
                                type="button"
                                onClick={() => void handleRetryAudio()}
                                className="optical-key optical-key--tab"
                            >
                                <RefreshCw />
                                Retry audio
                            </button>
                        </div>
                    )}
                </header>

                <main className="min-h-0 flex-1 overflow-hidden p-3">
                    {page === 'patches' && <div className="studio-scrollbar h-full overflow-y-auto rounded-lg border border-white/10 bg-[#0e1218]">{patches}</div>}

                    {page === 'grow' && (
                        <div className="garden-grow studio-scrollbar">
                            {reviewFallbackDraft && (
                                <div
                                    role="status"
                                    aria-live="polite"
                                    data-testid="garden-review-fallback-notice"
                                    style={{
                                        gridColumn: '1 / -1',
                                        display: 'flex',
                                        flexWrap: 'wrap',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: '8px 12px',
                                        padding: '6px 12px',
                                        borderRadius: '8px',
                                        border: '1px solid rgba(246, 183, 101, 0.48)',
                                        background: '#18231d',
                                        color: '#eef2eb',
                                        fontSize: '12px',
                                    }}
                                >
                                    <span>Live code uses dynamic modulation, so your track was kept intact. Reference patch:</span>
                                    <code style={{ fontFamily: 'var(--g3d-mono, monospace)', fontSize: '11px', color: '#f6b765' }}>
                                        {reviewFallbackDraft.replace(/^expr:/, '')}
                                    </code>
                                    <button
                                        type="button"
                                        className="optical-key optical-key--tab"
                                        onClick={() => setReviewFallbackDraft(null)}
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            )}
                            <section
                                className="garden-seed"
                                aria-label="Branch editor"
                                data-selected-slot={selectedSlot}
                                data-sounding-slot={activeSoundingSlot}
                                data-phrase-playing={auditionStatus.phrasePlaying ? 'true' : 'false'}
                                data-phrase-beat={auditionStatus.phraseBeat.toFixed(2)}
                                data-phrase-fingerprint={auditionStatus.phraseFingerprint ?? ''}
                            >
                                <div className="garden-map-well" data-g3d-region="instrument">
                                    <div className="garden-bulb-frame" style={{ position: 'relative' }}>
                                        <GardenInstrumentStage
                                            active={page === 'grow' && paneVisible}
                                            seedKey={gardenPlantSeed}
                                            radii={bulbGrowth}
                                            selectedSector={selectedBranch}
                                            controls={activeSlotControls}
                                            traits={plantTraits}
                                            onVisualChange={setInstrumentVisual}
                                        />
                                        <GardenRadialControl
                                            id="garden-radial-control"
                                            visual={instrumentVisual}
                                            plantSeed={gardenPlantSeed}
                                            modWheel={modWheel}
                                            wheelNeutral={wheelRest}
                                            onModWheelChange={changeModWheel}
                                            onWheelAudition={handleWheelAudition}
                                            proximityEnabled={auditionStatus.audioState === 'running' && !auditionStatus.phrasePlaying && activeTrack !== 'drums'}
                                            onProximityChange={handleProximity}
                                            onPlayNote={playRingNote}
                                            onSectorHover={handleSectorHover}
                                            branch={selectedBranch}
                                            radius={selectedGrowth}
                                            radii={bulbGrowth}
                                            branchLabels={NOTE_RING}
                                            listening={auditionStatus.listening}
                                            onGesture={handleRadialGesture}
                                            onSelect={selectBranch}
                                            onFineChange={(next) => { fineToggleRef.current = next; setFine(next); }}
                                            onSeed={() => switchPage('dna')}
                                        />
                                        <GardenToneControls value={activeSlotSeed.controls ?? {}} onChange={changePatchControl}
                                            onPrepare={handleTonePrepare} onAudition={handleToneAudition} onTap={handleToneTap} visual={instrumentVisual === 'r3f' ? 'r3f' : 'svg'}/>
                                    </div>
                                </div>

                            </section>

                            {libraryOpen && <button type="button" className="garden-library-scrim"
                                onClick={closeLibrary} aria-label="Close patch library overlay"/>}
                            <aside className="garden-library" id="garden-patch-library" data-g3d-region="library" data-open={libraryOpen} aria-label="Mutation library">
                                <header className="garden-section-header">
                                    <div><small>Mutation library</small><h4>{TRACK_LABELS[activeTrack]} patches</h4></div>
                                    <button type="button" className="optical-key optical-key--tab" onClick={() => { setLibrary('variants'); growForestAction(parent, depth, true); }}><Sprout size={16} />Grow Forest</button>
                                    <button type="button" className="garden-library-close optical-key optical-key--square" ref={libraryCloseRef}
                                        onClick={closeLibrary} aria-label="Close patch library"><X size={16}/></button>
                                </header>
                                <div className="garden-depth" role="group" aria-label="Mutation depth">
                                    <div className="optical-key-group optical-key-group--fill flex-1">
                                        {(Object.keys(DEPTH_META) as MutationDepth[]).map(d => (
                                            <button
                                                key={d}
                                                type="button"
                                                className="optical-key optical-key--tab"
                                                aria-pressed={depth === d}
                                                onClick={() => { setLibrary('variants'); changeDepth(d); }}
                                                title={DEPTH_META[d].description}
                                            >
                                                {DEPTH_META[d].label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <div className="garden-library-tabs pb-2" role="group" aria-label="Patch collection">
                                    <div className="optical-key-group optical-key-group--fill flex-1">
                                        <button type="button" className="optical-key optical-key--tab" aria-pressed={library === 'variants'} onClick={() => setLibrary('variants')}>Variants <span>{forest.length}</span></button>
                                        <button type="button" className="optical-key optical-key--tab" aria-pressed={library === 'favorites'} onClick={() => setLibrary('favorites')}>Favorites <span>{favorites.length}</span></button>
                                    </div>
                                </div>
                                <div className="garden-library-list studio-scrollbar">
                                    {libraryGenomes.map((g, index) => {
                                        const info = summarizeGenome(g);
                                        const rowLabel = `${info.vibe} ${info.synth}`;
                                        const rowPlaying = isAuditioning(rowLabel);
                                        const rowMarked = breedPick?.id === g.id;
                                        return (
                                            <div className="garden-patch-row" key={gardenGenomeFavoriteKey(g)} data-selected={librarySelection === g} data-playing={rowPlaying || undefined} data-marked={rowMarked || undefined}>
                                                <button type="button" className="garden-row-play" aria-label={rowPlaying ? `Stop ${rowLabel}` : `Audition ${rowLabel}`}
                                                    onClick={() => {
                                                        if (rowPlaying) {
                                                            stopAuditionNow(false);
                                                            showStatus(`Stopped ${rowLabel}`);
                                                            return;
                                                        }
                                                        selectForestVariant(g, true);
                                                    }}>
                                                    {rowPlaying ? <Square size={12} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                                                </button>
                                                <button
                                                    className="garden-patch-select optical-key optical-key--tab"
                                                    type="button"
                                                    onClick={() => selectForestVariant(g, true)}
                                                    aria-pressed={librarySelection === g}
                                                >

                                                    <strong>{info.vibe} {info.synth}</strong>
                                                    <code>{miniPattern(g)}</code>
                                                    <MiniWaveform width={62} height={19} data={renderGenomeWaveform(g)} label={`Waveform of ${info.synth}`}/>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="garden-star optical-key optical-key--square"
                                                    aria-label={`${isFavorite(g) ? 'Remove' : 'Save'} favorite ${index + 1}`}
                                                    aria-pressed={isFavorite(g)}
                                                    onClick={() => toggleFavorite(g)}
                                                >
                                                    <Star size={15} />
                                                </button>
                                            </div>
                                        );
                                    })}
                                    {libraryGenomes.length === 0 && <p className="garden-empty">Star a variant to save it here.</p>}
                                </div>
                                {librarySelection && (
                                    <div className="garden-library-footer">
                                        <div className="garden-library-live-status" data-listening={auditionStatus.listening ? 'true' : 'false'}>
                                            <span className="truncate">{actionStatus}</span>
                                        </div>
                                        <div className="garden-actions">
                                            <button
                                                type="button"
                                                className={auditionKey(patchAuditionLabel)}
                                                onClick={() => {
                                                    if (isAuditioning(patchAuditionLabel)) {
                                                        stopAuditionNow(false);
                                                        showStatus(`Stopped ${patchAuditionLabel}`);
                                                        return;
                                                    }
                                                    auditionGenomePreview(librarySelection, patchAuditionLabel);
                                                }}
                                            >
                                                {isAuditioning(patchAuditionLabel) ? 'Stop' : 'Audition'}
                                            </button>
                                            <button
                                                type="button"
                                                className="optical-key optical-key--tab"
                                                aria-pressed={breedPick?.id === librarySelection.id}
                                                onClick={() => handleBreed(librarySelection)}
                                            >
                                                {breedPick ? (breedPick.id === librarySelection.id ? 'Marked' : 'Breed') : 'Mark'}
                                            </button>
                                            <button
                                                type="button"
                                                className="optical-key optical-key--tab"
                                                title="Re-seed the plant and generate 9 fresh mutations from this patch"
                                                onClick={() => {
                                                    forestGenRef.current += 1;
                                                    plantSeedGenome(librarySelection, librarySelection.trackId ?? activeTrack, 0.35);
                                                    auditionGenomePreview(librarySelection, patchAuditionLabel);
                                                    showStatus(`Planted ${patchAuditionLabel} & grew 9 new mutations`);
                                                }}
                                            >
                                                Plant
                                            </button>
                                            <button
                                                type="button"
                                                className="garden-apply optical-key optical-key--tab optical-key--commit"
                                                title="Apply this patch to the Studio track and play it now"
                                                onClick={() => {
                                                    selectForestVariant(librarySelection, false);
                                                    applyGenome(activeTrack, librarySelection, true);
                                                    showStatus(`✓ Applied ${patchAuditionLabel} to ${TRACK_LABELS[activeTrack]} (playing)`);
                                                }}
                                            >
                                                Apply patch
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </aside>
                            <GardenComparisonBar
                                    id="garden-comparison-bar"
                                    slots={slotViews}
                                    onPlant={plantCurrent}
                                    view={comparisonView}
                                    selected={selectedSlot}
                                    onSelect={handleSelectVariationSlot}
                                    candidates={candidatesState}
                                    playing={auditionStatus.phrasePlaying}
                                    onPlay={handlePlayComparisonPhrase}
                                    onStop={handleStopComparisonPhrase}
                                    phrase={resolvedPhraseSource.phrase?.label ?? null}
                                    onCapturePhrase={() => void handleCaptureTrackPhrase()}
                                    capturing={isCapturingPhrase}
                                    referenceLabel={resolvedPhraseSource.referenceLabel}
                                    onReference={handlePlayReferenceSound}
                                    onApply={handleApplySelectedSound}
                                    canApplyOriginal={Boolean(Object.keys(activeSlotSeed.controls ?? {}).length)}
                                    applyDisabled={selectedSlot !== 'Original' && (comparisonView === 'stale' || comparisonView === 'pending')}
                                        />
                            <details className="garden-extra"><summary>Seed and branch tools</summary>
                                {trackButtons}
                                <div className="garden-seed-tools">
                                    <div className="garden-section-header garden-seed-controls flex flex-wrap items-center gap-1.5">
                                        {activeTrack === 'drums' && (
                                            <label className="flex items-center gap-1 text-xs text-slate-300">
                                                <span className="sr-only">Target drum sound</span>
                                                <select
                                                    aria-label="Target drum sound"
                                                    value={targetDrumSample}
                                                    onChange={(e) => handleChangeDrumSample(e.currentTarget.value)}
                                                    className="h-8 rounded border border-white/15 bg-black/35 px-2 font-mono text-xs text-white"
                                                >
                                                    {drumSampleOptions.map(tok => (
                                                        <option key={tok} value={tok}>{tok}</option>
                                                    ))}
                                                </select>
                                            </label>
                                        )}
                                        <form
                                            className="command-row command-row--bare min-w-0 grow basis-56"
                                            onSubmit={(event) => {
                                                event.preventDefault();
                                                plantNamedSeed(seedInput);
                                            }}
                                        >
                                            <input
                                                type="text"
                                                value={seedInput}
                                                onChange={(event) => setSeedInput(event.currentTarget.value)}
                                                aria-label="Garden seed name"
                                                maxLength={40}
                                                className="command-row__input command-row__input--seed"
                                                placeholder="seed name"
                                            />
                                            <button type="submit" className="optical-key optical-key--tab optical-key--commit">Plant seed</button>
                                        </form>
                                        <button type="button" className="optical-key optical-key--tab" onClick={newSeed}><Shuffle size={14} />New Seed</button>
                                    </div>
                                    <form
                                        className="command-row mx-1"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            handleGrowThreeVariations();
                                        }}
                                    >
                                        <span className="command-row__prompt" aria-hidden="true">›</span>
                                        <input
                                            type="text"
                                            value={growPrompt}
                                            onChange={(event) => setGrowPrompt(event.currentTarget.value)}
                                            aria-label="Grow variation prompt"
                                            maxLength={200}
                                            className="command-row__input"
                                            placeholder={`e.g. Give this ${activeTrack} more bite`}
                                        />
                                        <button
                                            type="submit"
                                            className="optical-key optical-key--tab optical-key--commit"
                                        >
                                            Grow 3
                                        </button>
                                    </form>
                                </div>

                                {reviewFallbackDraft && (
                                    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#f6b765]/50 bg-[#18231d] px-3 py-2 text-xs text-[#eef2eb]">
                                        <span>Live code could not be edited in place; your track was kept intact.</span>
                                        <code className="max-w-full truncate font-mono text-[11px] text-[#f6b765]">{reviewFallbackDraft.replace(/^expr:/, '')}</code>
                                    </div>
                                )}

                                <div className="garden-selected flex-wrap">
                                    <div>
                                        <small>Selected branch · {selectedNoteName} · LPF {selectedSummary.cutoffHz} Hz</small>
                                        <h4>{NOTE_RING[selectedBranch]} / {selectedSummary.vibe} {selectedSummary.synth}</h4>
                                        <code>{selectedGenome.notes}</code>
                                    </div>
                                    <div className="garden-actions">
                                        <button
                                            type="button"
                                            className={auditionKey(branchAuditionLabel)}
                                            onClick={() => auditionGenomePreview(selectedGenome, branchAuditionLabel, { noteName: selectedNoteName, durationMs: 420 })}
                                            aria-label="Audition selected branch"
                                        >
                                            <Volume2 size={14} />Audition
                                        </button>
                                        <button
                                            type="button"
                                            className="optical-key optical-key--tab"
                                            onClick={() => toggleFavorite(selectedGenome)}
                                            aria-pressed={isFavorite(selectedGenome)}
                                            aria-label="Save branch favorite"
                                        >
                                            <Star size={14} />{isFavorite(selectedGenome) ? 'Saved' : 'Favorite'}
                                        </button>
                                        <button type="button" className="optical-key optical-key--tab" onClick={replantSelectedBranch}>Replant</button>
                                        <button
                                            type="button"
                                            className="garden-apply optical-key optical-key--tab optical-key--commit"
                                            title="Replace the track pattern with this branch"
                                            onClick={() => {
                                                applyGenome(activeTrack, selectedGenome);
                                                showStatus(`${NOTE_RING[selectedBranch]} branch applied to ${TRACK_LABELS[activeTrack]}`);
                                            }}
                                        >
                                            Apply branch
                                        </button>
                                    </div>
                                </div>

                                <label className="garden-growth-slider">
                                    <span>Branch growth</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        value={selectedGrowth}
                                        aria-label="Branch growth"
                                        onPointerDown={(event) => {
                                            try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
                                            const engine = getEngine();
                                            void engine.startHold(selectedGenome, {
                                                branch: selectedBranch,
                                                radius: selectedGrowth,
                                                noteName: selectedNoteName,
                                            });
                                        }}
                                        onChange={event => handleSliderGrowth(event.currentTarget.valueAsNumber, true)}
                                        onPointerUp={() => engineRef.current?.stopHold(false)}
                                        onPointerCancel={() => engineRef.current?.stopHold(true)}
                                        onLostPointerCapture={() => engineRef.current?.stopHold(true)}
                                        onBlur={() => engineRef.current?.stopHold(false)}
                                    />
                                    <output>{selectedGrowth.toFixed(2)}</output>
                                </label>
                            </details>
                        </div>
                    )}

                    {page === 'dna' && (
                        <div className="garden-subview-grid studio-scrollbar grid h-full min-h-0 min-w-0 grid-cols-1 gap-3 overflow-y-auto lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
                            <section className="rounded-lg border border-white/10 bg-[#0d1218] p-4">
                                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                                    <div>
                                        <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-cyan-300">DNA editor</div>
                                        <h4 className="mt-1 text-lg font-semibold text-white">
                                            {parent.seedKey ?? 'seed'} · {parentSummary.vibe} {parentSummary.synth} ({parentSummary.cutoffHz} Hz)
                                        </h4>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <button
                                            type="button"
                                            onClick={() => auditionGenomePreview(parent, 'Seed DNA', { noteName: defaultTestNoteForTrack(activeTrack), durationMs: 560 })}
                                            className={auditionKey('Seed DNA')}
                                        >
                                            <Volume2 />
                                            Audition DNA
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { applyGenome(activeTrack, parent); showStatus(`Seed DNA applied to ${TRACK_LABELS[activeTrack]}`); }}
                                            className="optical-key optical-key--tab optical-key--commit"
                                        >
                                            Apply DNA
                                        </button>
                                    </div>
                                </div>

                                <label className="block text-xs font-medium text-slate-400">
                                    Notes
                                    <textarea
                                        value={parent.notes}
                                        onChange={(e) => updateParent({ notes: e.currentTarget.value })}
                                        rows={5}
                                        className="studio-scrollbar mt-2 w-full resize-none rounded-lg border border-white/10 bg-black/45 p-3 font-mono text-sm text-white outline-none transition-colors focus:border-cyan-300/45"
                                    />
                                </label>

                                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                                    {activeTrack === 'drums' && isDrumKitId(parent.drumKit) ? (
                                        <label className="text-xs font-medium text-slate-400">
                                            Drum kit
                                            <select
                                                value={parent.drumKit}
                                                onChange={(e) => {
                                                    const nextKit = e.currentTarget.value as DrumKitId;
                                                    const def = GITHUB_DRUM_KITS[nextKit];
                                                    if (def) updateParent({ drumKit: nextKit, synth: def.shortLabel });
                                                }}
                                                className="mt-2 w-full rounded-lg border border-white/10 bg-black/45 p-3 text-sm text-white outline-none transition-colors focus:border-cyan-300/45"
                                            >
                                                {Object.values(GITHUB_DRUM_KITS).map(kit => (
                                                    <option key={kit.id} value={kit.id}>{kit.label}</option>
                                                ))}
                                            </select>
                                        </label>
                                    ) : (
                                        <label className="text-xs font-medium text-slate-400">
                                            Synth
                                            <select
                                                value={parent.synth}
                                                onChange={(e) => updateParent({ synth: e.currentTarget.value })}
                                                className="mt-2 w-full rounded-lg border border-white/10 bg-black/45 p-3 text-sm text-white outline-none transition-colors focus:border-cyan-300/45"
                                            >
                                                {['sine', 'triangle', 'square', 'sawtooth', 'pink'].map(s => (
                                                    <option key={s} value={s}>{s}</option>
                                                ))}
                                            </select>
                                        </label>
                                    )}

                                    {(activeTrack === 'voice' || activeTrack === 'fx') && (
                                        <label className="text-xs font-medium text-slate-400">
                                            Vowel
                                            <select
                                                value={parent.vowel}
                                                onChange={(e) => updateParent({ vowel: e.currentTarget.value })}
                                                className="mt-2 w-full rounded-lg border border-white/10 bg-black/45 p-3 text-sm text-white outline-none transition-colors focus:border-cyan-300/45"
                                            >
                                                {['a', 'e', 'i', 'o', 'u'].map(v => (
                                                    <option key={v} value={v}>{v}</option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                </div>

                                <div className="mt-4">
                                    <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-fuchsia-300">FX genes</div>
                                    <div className="optical-key-group optical-key-group--wrap" role="group" aria-label="FX genes">
                                        {FX_OPTIONS.map(opt => {
                                            const enabled = activeFx.includes(opt.id);
                                            return (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => toggleFx(opt.id)}
                                                    aria-pressed={enabled}
                                                    className="optical-key optical-key--tab"
                                                >
                                                    {opt.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </section>

                            <section className="rounded-lg border border-white/10 bg-[#0d1218] p-4">
                                <div className="mb-4 text-[10px] font-semibold uppercase tracking-[0.16em] text-fuchsia-300">Macro genes</div>
                                <div className="grid gap-4 sm:grid-cols-2">
                                    {MACRO_CONTROLS.map(({ key, label, min, max, step, accent }) => {
                                        const value = parent[key];
                                        return (
                                            <label key={key} className="rounded-lg border border-white/8 bg-black/24 p-3 text-xs font-medium text-slate-400">
                                                <div className="mb-2 flex justify-between">
                                                    <span>{label}</span>
                                                    <span className="font-mono text-slate-500">{value.toFixed(2)}</span>
                                                </div>
                                                <input
                                                    type="range"
                                                    min={min}
                                                    max={max}
                                                    step={step}
                                                    value={value}
                                                    onChange={(e) => updateParent({ [key]: parseFloat(e.currentTarget.value) } as Partial<TrackGenome>)}
                                                    className={`studio-range w-full ${accent}`}
                                                />
                                            </label>
                                        );
                                    })}
                                </div>

                                <div className="mt-4 rounded-lg border border-white/8 bg-black/24 p-3">
                                    <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-cyan-300">Seed Strudel source</div>
                                    <div className="studio-scrollbar max-h-24 overflow-y-auto font-mono text-xs leading-5 text-slate-300 [overflow-wrap:anywhere]">
                                        {genomeToPattern(parent).replace(/^expr:/, '')}
                                    </div>
                                </div>

                                <div className="mt-3 rounded-lg border border-white/8 bg-black/24 p-3">
                                    <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Current {TRACK_LABELS[activeTrack]} track pattern</div>
                                    <div className="studio-scrollbar max-h-24 overflow-y-auto font-mono text-xs leading-5 text-slate-500 [overflow-wrap:anywhere]">
                                        {activePatternPreview}
                                    </div>
                                </div>
                            </section>
                        </div>
                    )}

                    {page === 'genopatch' && (
                        <div className="garden-subview-grid studio-scrollbar grid h-full min-h-0 min-w-0 grid-cols-1 gap-3 overflow-y-auto xl:grid-cols-[minmax(0,0.78fr)_minmax(0,1.22fr)]">
                            <section className="rounded-lg border border-white/10 bg-[#0d1218] p-4">
                                <div className="mb-4 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">
                                    <Upload className="h-4 w-4" />
                                    Genopatch
                                </div>
                                <label
                                    onDragOver={(event) => event.preventDefault()}
                                    onDrop={handleDrop}
                                    className="flex min-h-40 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-cyan-300/35 bg-cyan-300/8 p-5 text-center transition-colors hover:border-cyan-200/60 hover:bg-cyan-300/12"
                                >
                                    <Upload className="h-8 w-8 text-cyan-200" />
                                    <span className="mt-3 text-sm font-semibold text-white">Load reference audio</span>
                                    <span className="mt-1 text-xs leading-5 text-slate-500">Drop a short plucked or tonal sample here or browse from disk.</span>
                                    <input
                                        ref={fileInputRef}
                                        type="file"
                                        accept="audio/*"
                                        aria-label="Import reference audio sample"
                                        className="hidden"
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            if (file) void handleGenopatchFile(file);
                                            e.currentTarget.value = '';
                                        }}
                                    />
                                </label>
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    className="optical-key mt-3 w-full"
                                >
                                    Browse Audio
                                </button>

                                {genopatchError && (
                                    <div role="alert" className="mt-3 rounded-lg border border-rose-300/45 bg-rose-400/15 p-3 text-xs text-rose-100">
                                        {genopatchError}
                                    </div>
                                )}

                                <div role="status" className="mt-3 rounded-lg border border-white/8 bg-black/24 p-3 text-xs text-slate-400">
                                    {genopatchStatus}
                                </div>

                                {hasOriginalBuffer && (
                                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300/25 bg-black/30 p-3">
                                        <button
                                            type="button"
                                            onClick={auditionOriginalSample}
                                            className={auditionKey(sampleAuditionLabel)}
                                            aria-label="Audition original sample"
                                        >
                                            <Play className="fill-current" />
                                            Audition Original
                                        </button>
                                        <label className="ml-auto flex items-center gap-2 text-xs text-slate-300">
                                            <span>Test note</span>
                                            <select
                                                aria-label="Genopatch test note"
                                                value={genopatchTestNote}
                                                onChange={(e) => setGenopatchTestNote(e.currentTarget.value)}
                                                className="h-8 rounded border border-white/15 bg-black/45 px-2 font-mono text-xs text-white"
                                            >
                                                {GENOPATCH_TEST_NOTES.map(note => (
                                                    <option key={note} value={note}>{note}</option>
                                                ))}
                                            </select>
                                        </label>
                                    </div>
                                )}

                                {meters.length > 0 && (
                                    <div className="mt-4 grid gap-2">
                                        <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">Feature summary</div>
                                        {meters.map(item => (
                                            <div key={item.label}>
                                                <div className="mb-1 flex justify-between text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                                                    <span>{item.label}</span>
                                                    <span>{item.readout}</span>
                                                </div>
                                                <div className="h-2 overflow-hidden rounded-full bg-black/45">
                                                    <div className="h-full rounded-full bg-cyan-300" style={{ width: meter(item.value) }} />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </section>

                            <section className="flex min-h-[360px] flex-col overflow-hidden rounded-lg border border-white/10 bg-[#0d1218] p-4">
                                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                                    <div>
                                        <h4 className="text-sm font-semibold text-white">Candidate strands</h4>
                                        <p className="text-xs text-slate-500">
                                            {genopatchCandidates.length > 0
                                                ? `${genopatchCandidates.length} level-matched candidates · audition at ${genopatchTestNote} · planting in Grow leaves tracks unchanged`
                                                : '0 generated patches'}
                                        </p>
                                    </div>
                                </div>
                                <div className="studio-scrollbar min-h-0 flex-1 overflow-y-auto pr-1">
                                    {genopatchCandidates.length === 0 ? (
                                        <div className="flex h-full min-h-48 items-center justify-center rounded-lg border border-dashed border-white/10 bg-white/[0.025] p-6 text-center text-sm text-slate-500">
                                            Candidate strands appear here after audio analysis.
                                        </div>
                                    ) : (
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            {genopatchCandidates.map(candidate => {
                                                const summary = summarizeGenome(candidate.genome);
                                                const fav = isFavorite(candidate.genome);
                                                const isPlucked = (genopatchFeatures?.pluckiness ?? 0) >= 0.35 || (candidate.genome.attack ?? 0.02) <= 0.02;
                                                return (
                                                    <div key={candidate.id} className="rounded-lg border border-white/10 bg-black/24 p-3" data-genopatch-strand={candidate.label}>
                                                        <div className="mb-2 flex items-start justify-between gap-3">
                                                            <div>
                                                                <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">
                                                                    {candidate.label} · {candidate.subtitle}
                                                                </div>
                                                                <div className="mt-1 text-base font-semibold text-white">
                                                                    {summary.vibe} {summary.synth} · {summary.cutoffHz} Hz
                                                                </div>
                                                                <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                                                                    Att {Math.round((candidate.genome.attack ?? 0.008) * 1000)} ms · Dec {Math.round((candidate.genome.decay ?? 0.24) * 1000)} ms · FM {Math.round((candidate.genome.fmDepth ?? 0.15) * 100)}%
                                                                </div>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleFavorite(candidate.genome)}
                                                                className="optical-key optical-key--square shrink-0"
                                                                title={fav ? 'Saved' : 'Save'}
                                                                aria-label={`Save ${candidate.label} favorite`}
                                                                aria-pressed={fav}
                                                            >
                                                                <Star className="h-4 w-4" />
                                                            </button>
                                                        </div>
                                                        <div className="truncate font-mono text-[11px] text-cyan-500">{miniPattern(candidate.genome)}</div>
                                                        <div className="mt-3 grid grid-cols-2 gap-2">
                                                            <button
                                                                type="button"
                                                                aria-label={`Audition ${candidate.label}`}
                                                                onClick={() => auditionGenomePreview(candidate.genome, candidate.label, {
                                                                    noteName: genopatchTestNote,
                                                                    plucked: isPlucked,
                                                                    durationMs: 620,
                                                                })}
                                                                className={`${auditionKey(candidate.label)} optical-key--fit`}
                                                            >
                                                                <Volume2 />
                                                                Audition ({genopatchTestNote})
                                                            </button>
                                                            <button
                                                                type="button"
                                                                aria-label={`Plant ${candidate.label} in Grow`}
                                                                onClick={() => {
                                                                    plantSeedGenome(candidate.genome, activeTrack, 0);
                                                                    setPage('grow');
                                                                    showStatus(`${candidate.label} planted as Grow seed (track unchanged)`);
                                                                }}
                                                                className="optical-key optical-key--tab optical-key--fit"
                                                            >
                                                                Plant in Grow
                                                            </button>
                                                            <button
                                                                type="button"
                                                                aria-label={`Apply ${candidate.label} to track`}
                                                                onClick={() => {
                                                                    applyGenome(activeTrack, candidate.genome);
                                                                    setGenopatchStatus(`${candidate.label} applied to ${TRACK_LABELS[activeTrack]}`);
                                                                }}
                                                                className="optical-key optical-key--tab optical-key--fit optical-key--commit"
                                                            >
                                                                Apply to {TRACK_LABELS[activeTrack]}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleFavorite(candidate.genome)}
                                                                className={`optical-key optical-key--tab optical-key--fit${fav ? ' is-selected' : ''}`}
                                                            >
                                                                {fav ? 'Saved' : 'Save'}
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </section>
                        </div>
                    )}

                    {page === 'perform' && (
                        <div className="garden-subview-grid studio-scrollbar grid h-full min-h-0 min-w-0 grid-cols-1 gap-3 overflow-y-auto xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
                            <section className="rounded-lg border border-fuchsia-300/20 bg-[#0d1218] p-4">
                                <div className="mb-4 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-fuchsia-200">
                                    <Zap className="h-4 w-4" />
                                    Build-ups / drops
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                    {BUILD_UP_PRESETS.map(preset => (
                                        <button
                                            key={preset.id}
                                            type="button"
                                            onClick={() => onApplyPattern('fx', `expr:${preset.pattern}`, true)}
                                            title={preset.description}
                                            className="optical-key optical-key--stack optical-key--tile"
                                        >
                                            <span className="flex items-center gap-2 text-sm">
                                                {preset.icon}
                                                {preset.label}
                                            </span>
                                            <span className="mt-1 text-xs text-[color:var(--g3d-sage)]">{preset.description}</span>
                                        </button>
                                    ))}
                                </div>
                            </section>

                            <section className="rounded-lg border border-orange-300/20 bg-[#0d1218] p-4">
                                <div className="mb-4 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-orange-200">
                                    <Radio className="h-4 w-4" />
                                    Transition tools
                                </div>
                                {!sweepActive ? (
                                    <button
                                        type="button"
                                        onClick={() => startTransitionSweep('main', 8, state?.bpm || 128)}
                                        title="Start HPF sweep"
                                        className="optical-key optical-key--hero optical-key--commit w-full"
                                    >
                                        <ArrowUp />
                                        Sweep Out
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => cancelTransitionSweep()}
                                        title="Release the filter"
                                        className="optical-key optical-key--hero optical-key--alive w-full"
                                    >
                                        <ArrowDown />
                                        Drop It
                                    </button>
                                )}

                                <div className="mt-4 flex items-center gap-3">
                                    <div className="h-3 flex-1 overflow-hidden rounded-full border border-white/10 bg-black/35">
                                        <div
                                            className="h-full rounded-full bg-gradient-to-r from-orange-400 via-fuchsia-400 to-red-400 transition-all duration-100"
                                            style={{ width: `${sweepProgress * 100}%` }}
                                        />
                                    </div>
                                    <span className="w-12 text-right font-mono text-sm text-orange-200 tabular-nums">{Math.round(sweepProgress * 100)}%</span>
                                </div>

                                <button
                                    type="button"
                                    onClick={generateRealAudio}
                                    disabled={aiGenerating}
                                    aria-busy={aiGenerating}
                                    className="optical-key mt-4 w-full"
                                    title="Generate real instrument audio using MusicGen AI"
                                >
                                    <Wand2 />
                                    {aiGenerating ? 'Generating' : 'Real Audio'}
                                </button>

                                {aiMessage && (
                                    <div className="mt-4 flex items-center gap-2 rounded-lg border border-violet-300/30 bg-violet-300/10 px-3 py-2 text-sm font-medium text-violet-100">
                                        <Music2 className="h-4 w-4 animate-pulse" />
                                        {aiMessage}
                                    </div>
                                )}
                            </section>
                        </div>
                    )}
                </main>

                {favorites.length > 0 && (
                    <footer className="shrink-0 border-t border-white/10 bg-[#10151c] px-3 py-2">
                        <div className="flex items-center gap-3">
                            <div className="hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-cyan-300 sm:block">Garden Shelf</div>
                            <div className="studio-scrollbar flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
                                {favorites.map((g) => {
                                    const summary = summarizeGenome(g);
                                    const isActive = gardenGenomeFavoriteKey(parent) === gardenGenomeFavoriteKey(g);
                                    return (
                                        <button
                                            key={gardenGenomeFavoriteKey(g)}
                                            type="button"
                                            onClick={() => {
                                                plantSeedGenome(g, g.trackId, 0);
                                                setPage('grow');
                                            }}
                                            className={`optical-key optical-key--stack shrink-0${isActive ? ' is-selected' : ''}`}
                                        >
                                            <span className="text-xs">{summary.vibe} {summary.synth}</span>
                                            <span className="mt-0.5 text-[10px] text-[color:var(--g3d-sage)]">{TRACK_LABELS[g.trackId]}</span>
                                        </button>
                                    );
                                })}
                            </div>
                            <button
                                type="button"
                                onClick={() => { setFavorites([]); saveFavorites([]); }}
                                className="optical-key optical-key--tab shrink-0"
                            >
                                <Save />
                                Clear
                            </button>
                        </div>
                    </footer>
                )}
            </div>
        </div>
    );
}
