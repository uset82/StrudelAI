'use client';

import './instruments.css';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InstrumentType, SonicSessionState } from '@/types/sonic';
import {
    TrackGenome,
    MutationDepth,
    GenomeFx,
    seededGenome,
    mutateGenome,
    evolveBranchGenome,
    breedGenomes,
    genomeToPattern,
    summarizeGenome,
    defaultFx,
    normalizeSeedKey,
    stepBranchRadius,
} from '@/lib/synplant/genome';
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
import { editGardenOriginalControls } from '@/lib/studio/gardenSoundEdit';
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
}

type GardenPage = 'patches' | 'grow' | 'dna' | 'genopatch' | 'perform';

interface FeatureMeter {
    label: string;
    value: number;
    readout: string;
}

interface ActiveDragState {
    branch: number;
    lastRawRadius: number;
    effectiveRadius: number;
    pointer: GardenPointerType;
}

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

function makeForest(base: TrackGenome, depth: MutationDepth) {
    const seed = base.seedKey ?? base.id;
    return Array.from({ length: 9 }, (_, i) =>
        mutateGenome(base, depth, `forest-v2|${seed}|${base.trackId}|${depth}|${i}`)
    );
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

export function SynplantGarden({ state, onApplyPattern, patches }: SynplantGardenProps) {
    const comparisonPort = useGardenComparison();

    const initialGarden = useMemo(() => {
        const seedName = 'subsoil';
        const seeded = seededGenome('bass', seedName, 'wild');
        const initialGrowth = NOTE_RING.map(() => 0.25);
        return {
            seedName,
            seeded,
            forest: makeForest(seeded, 'wild'),
            bulbBranches: makeBulbBranches(seeded, initialGrowth),
            bulbGrowth: initialGrowth,
        };
    }, []);

    const [page, setPage] = useState<GardenPage>('grow');
    const [activeTrack, setActiveTrack] = useState<InstrumentType>('bass');
    const [targetDrumSample, setTargetDrumSample] = useState<string>('sd');
    const [seedInput, setSeedInput] = useState(initialGarden.seedName);
    const [depth, setDepth] = useState<MutationDepth>('wild');
    const [parent, setParent] = useState<TrackGenome>(initialGarden.seeded);
    const [forest, setForest] = useState<TrackGenome[]>(initialGarden.forest);
    const [selectedForestId, setSelectedForestId] = useState<string | null>(() => initialGarden.forest[0] ? gardenGenomeFavoriteKey(initialGarden.forest[0]) : null);
    const [bulbBranches, setBulbBranches] = useState<TrackGenome[]>(initialGarden.bulbBranches);
    const [bulbGrowth, setBulbGrowth] = useState<number[]>(initialGarden.bulbGrowth);
    const [selectedBranch, setSelectedBranch] = useState(0);
    const [selectedSlot, setSelectedSlot] = useState<GardenSlot>('Original');
    const [modWheelOverride, setModWheelOverride] = useState<number | null>(null);
    const [comparisonView, setComparisonView] = useState<GardenComparisonView>('empty');
    const [candidatesState, setCandidatesState] = useState<GardenCandidates | null>(null);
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
    const growReqSeqRef = useRef(1);

    // Synchronous instrument snapshot for Codex's `GardenInstrumentPort.inspect()` and `grow()`.
    const liveSnapshotRef = useRef<{
        seed: string;
        depth: MutationDepth;
        plantRevision: number;
        target: GardenTarget;
        selectedBranch: number;
        selectedSlot: GardenSlot;
        candidates: GardenCandidates | null;
        slotSeeds: Record<GardenSlot, TrackGenome>;
        slotRadii: Record<GardenSlot, number[]>;
        grownTrackPattern: string | null;
    }>({
        seed: initialGarden.seedName,
        depth: 'wild',
        plantRevision: 1,
        target: { trackId: 'bass' },
        selectedBranch: 0,
        selectedSlot: 'Original',
        candidates: null,
        slotSeeds: {
            Original: initialGarden.seeded,
            A: initialGarden.seeded,
            B: initialGarden.seeded,
            C: initialGarden.seeded,
        },
        slotRadii: {
            Original: initialGarden.bulbGrowth.slice(),
            A: initialGarden.bulbGrowth.slice(),
            B: initialGarden.bulbGrowth.slice(),
            C: initialGarden.bulbGrowth.slice(),
        },
        grownTrackPattern: null,
    });

    // Keep latest refs so pointer/gesture callbacks never read stale closures.
    const parentRef = useRef(parent);
    const bulbGrowthRef = useRef(bulbGrowth);
    const activeTrackRef = useRef(activeTrack);
    const selectedSlotRef = useRef<GardenSlot>(selectedSlot);
    const stateRef = useRef(state);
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

    // Silence audition immediately if the enclosing Studio workspace pane becomes hidden.
    useEffect(() => {
        const root = rootRef.current;
        if (!root || typeof MutationObserver === 'undefined') return;
        const pane = root.closest('.wb-pane');
        if (!pane) return;
        const observer = new MutationObserver(() => {
            if (pane.hasAttribute('hidden') || root.getClientRects().length === 0) {
                stopAuditionNow(true);
            }
        });
        observer.observe(pane, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
        return () => observer.disconnect();
    }, [stopAuditionNow]);

    // Dispose preview AudioContext and any in-flight phrase capture cleanly on unmount.
    useEffect(() => () => {
        captureAbortRef.current?.abort();
        captureAbortRef.current = null;
        engineRef.current?.dispose();
        engineRef.current = null;
        genopatchBufferRef.current = null;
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
            grow: (request: GardenVariationRequest): GardenCandidates => {
                const snap = liveSnapshotRef.current;
                const origSeed = snap.slotSeeds.Original;
                const family = growCandidateFamily(
                    origSeed,
                    {
                        prompt: request.intent,
                        trackId: request.target.trackId,
                        drumVoice: classifyDrumSampleToken(request.target.drumVoice),
                        requestId: request.requestId,
                        plantRevision: request.plantRevision,
                    },
                    snap.slotRadii.Original,
                );
                const nextCandidates: GardenCandidates = {
                    A: toStudioGardenCandidate(family.slots.A, snap.selectedBranch),
                    B: toStudioGardenCandidate(family.slots.B, snap.selectedBranch),
                    C: toStudioGardenCandidate(family.slots.C, snap.selectedBranch),
                };
                const trackPat = stateRef.current?.tracks?.[request.target.trackId]?.pattern ?? '';
                liveSnapshotRef.current = {
                    ...snap,
                    candidates: nextCandidates,
                    slotSeeds: {
                        Original: origSeed,
                        A: family.slots.A.seedGenome,
                        B: family.slots.B.seedGenome,
                        C: family.slots.C.seedGenome,
                    },
                    slotRadii: {
                        Original: snap.slotRadii.Original.slice(),
                        A: family.slots.A.radii.slice(),
                        B: family.slots.B.radii.slice(),
                        C: family.slots.C.radii.slice(),
                    },
                    grownTrackPattern: trackPat,
                };
                setCandidatesState(nextCandidates);
                setComparisonView('ready');
                setReviewFallbackDraft(null);
                setGrowPrompt(request.intent);
                setActionStatus(`Three variations grown for "${request.intent}"`);
                return nextCandidates;
            },
        });
    }, [comparisonPort]);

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

    const applyGenome = useCallback((trackId: InstrumentType, g: TrackGenome) => {
        stopAuditionNow(false);
        onApplyPattern(trackId, genomeToPattern({ ...g, trackId }));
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

    const growForestAction = useCallback((base: TrackGenome = parent, depthOverride: MutationDepth = depth) => {
        const nextForest = makeForest(base, depthOverride);
        setForest(nextForest);
        const first = nextForest[0];
        setSelectedForestId(first ? gardenGenomeFavoriteKey(first) : null);
        showStatus(`${DEPTH_META[depthOverride].label} forest grown. Select a variant to review it.`);
    }, [depth, parent, showStatus]);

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
            showStatus('First parent marked for breeding');
            return;
        }
        const child = breedGenomes(breedPick, g);
        setBreedPick(null);
        plantSeedGenome(child, activeTrack, 0);
        showStatus('Bred seed planted');
    }, [activeTrack, breedPick, plantSeedGenome, showStatus]);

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

    const applyBranchRadiusState = useCallback((idx: number, radius: number): TrackGenome => {
        const safeIdx = ((idx % 12) + 12) % 12;
        const g = Math.round(clamp(radius, 0, 1) * 1000) / 1000;
        const snap = liveSnapshotRef.current;
        const slot = selectedSlotRef.current;
        const slotSeed = snap.slotSeeds[slot] ?? parentRef.current;
        const evolved = evolveBranchGenome(slotSeed, safeIdx, g);

        const nextRadii = (snap.slotRadii[slot] ?? bulbGrowthRef.current).slice();
        nextRadii[safeIdx] = g;
        const updatedSlotRadii = { ...snap.slotRadii, [slot]: nextRadii };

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
            plantRevision: snap.plantRevision + (slot === 'Original' && g !== snap.slotRadii.Original[safeIdx] ? 1 : 0),
            slotRadii: updatedSlotRadii,
            candidates: nextCandidates,
        };

        setSelectedBranch(safeIdx);
        bulbGrowthRef.current = nextRadii;
        setBulbGrowth(nextRadii);
        setBulbBranches(makeBulbBranches(slotSeed, nextRadii));

        if (engineRef.current?.getStatus().phrasePlaying) {
            engineRef.current.setPatchControls(slotSeed.controls ?? {}, safeIdx, g);
            engineRef.current.switchPhraseSlot(slotToGrowId(slot), evolved);
        }
        return evolved;
    }, []);

    const playRingNote = useCallback((branch: number) => {
        const snap = liveSnapshotRef.current;
        const slot = selectedSlotRef.current;
        const growth = snap.slotRadii[slot][branch];
        const genome = evolveBranchGenome(snap.slotSeeds[slot], branch, growth);
        const noteName = branchNoteName(branch, activeTrackRef.current);
        hoverRef.current = null;
        wheelHoldRef.current = false;
        void getEngine().auditionOnce(genome, {
            noteName,
            branch,
            growth,
            durationMs: 360,
            slot: slotToGrowId(slot),
            sourceLabel: `${NOTE_RING[branch]} sector (${noteName})`,
        });
        showStatus(`Playing ${noteName} at ${Math.round(growth * 100)}% growth`);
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
        hoverRef.current = branch;
        holdAtBranch(branch, last !== null && status.listening);
    }, [holdAtBranch]);

    const handleWheelAudition = useCallback((active: boolean) => {
        const engine = engineRef.current;
        if (!active) {
            if (wheelPhraseRef.current) engine?.stopAll(false);
            else if (wheelHoldRef.current) engine?.stopHold(false);
            wheelPhraseRef.current = false;
            wheelHoldRef.current = false;
            return;
        }
        if (!engine || engine.getStatus().audioState !== 'running' || dragRef.current || wheelHoldRef.current || engine.getStatus().phrasePlaying) return;
        const branch = liveSnapshotRef.current.selectedBranch;
        const transfer = hoverRef.current !== null && engine.getStatus().listening;
        hoverRef.current = null;
        wheelHoldRef.current = true;
        const dryPhrase = dryPhraseRef.current;
        if (dryPhrase) {
            const snap = liveSnapshotRef.current;
            const radius = snap.slotRadii.Original[branch];
            const genome = evolveBranchGenome(snap.slotSeeds.Original, branch, radius);
            wheelPhraseRef.current = true;
            engine.setPatchControls(genome.controls ?? {}, branch, radius);
            void engine.startPhraseLoop(dryPhrase, 'original', genome);
            return;
        }
        holdAtBranch(branch, transfer);
    }, [holdAtBranch]);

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
                lastRawRadius: gesture.radius,
                effectiveRadius: effective,
                pointer: gesture.pointer,
            };
            const evolved = applyBranchRadiusState(safeBranch, effective);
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
            engine.stopHold(true);
            showStatus(`${NOTE_RING[safeBranch]} audition canceled`);
            return;
        }
        const radius = stepBranchRadius({
            previousRaw: active.lastRawRadius, previousEffective: active.effectiveRadius,
            nextRaw: gesture.radius, fine: isFine,
        });
        const evolved = applyBranchRadiusState(safeBranch, radius);
        if (gesture.type === 'move') {
            dragRef.current = { ...active, lastRawRadius: gesture.radius, effectiveRadius: radius };
            engine.updateHold(evolved, { branch: safeBranch, radius, noteName, slot: activeGrowSlot });
            if (engine.getStatus().listening) {
                showStatus(`Auditioning ${NOTE_RING[safeBranch]} (${noteName}) · growth ${radius.toFixed(2)}${isFine ? ' · fine' : ''}`);
            }
        } else if (gesture.type === 'end') {
            dragRef.current = null;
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

    const handleGrowThreeVariations = useCallback((rawIntent?: string) => {
        const intent = (rawIntent ?? growPrompt).trim() || `Give this ${activeTrack} more bite`;
        setReviewFallbackDraft(null);
        if (comparisonPort) {
            const inspected = comparisonPort.inspect();
            if (inspected) {
                const receipt = comparisonPort.requestVariations({
                    version: 1,
                    roomId: inspected.roomId,
                    requestId: `grow_${inspected.plantRevision}_${growReqSeqRef.current++}`,
                    projectRevision: inspected.projectRevision,
                    plantRevision: inspected.plantRevision,
                    target: inspected.target,
                    intent,
                });
                const view = comparisonViewFromReceipt(receipt);
                setComparisonView(view);
                if (receipt.status === 'rejected') {
                    showStatus(`Could not grow variations (${receipt.reason}).`);
                }
                return;
            }
        }
        // Standalone local fallback when no GardenComparisonContext provider wraps SynplantGarden
        const snap = liveSnapshotRef.current;
        const origSeed = snap.slotSeeds.Original;
        const family = growCandidateFamily(
            origSeed,
            {
                prompt: intent,
                trackId: activeTrack,
                drumVoice: activeTrack === 'drums' ? classifyDrumSampleToken(targetDrumSample) : undefined,
                requestId: `local_${growReqSeqRef.current++}`,
                plantRevision: snap.plantRevision,
            },
            snap.slotRadii.Original,
        );
        const nextCandidates: GardenCandidates = {
            A: toStudioGardenCandidate(family.slots.A, snap.selectedBranch),
            B: toStudioGardenCandidate(family.slots.B, snap.selectedBranch),
            C: toStudioGardenCandidate(family.slots.C, snap.selectedBranch),
        };
        liveSnapshotRef.current = {
            ...snap,
            candidates: nextCandidates,
            slotSeeds: {
                Original: origSeed,
                A: family.slots.A.seedGenome,
                B: family.slots.B.seedGenome,
                C: family.slots.C.seedGenome,
            },
            slotRadii: {
                Original: snap.slotRadii.Original.slice(),
                A: family.slots.A.radii.slice(),
                B: family.slots.B.radii.slice(),
                C: family.slots.C.radii.slice(),
            },
            grownTrackPattern: stateRef.current?.tracks?.[activeTrack]?.pattern ?? '',
        };
        setCandidatesState(nextCandidates);
        setComparisonView('ready');
        showStatus(`Three variations grown for "${intent}"`);
    }, [activeTrack, comparisonPort, growPrompt, showStatus, targetDrumSample]);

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

    const handleApplySelectedSound = useCallback(() => {
        const snap = liveSnapshotRef.current;
        const slot = snap.selectedSlot;
        if (slot === 'Original') {
            const seed = snap.slotSeeds.Original;
            if (!seed.controls || !Object.keys(seed.controls).length) return;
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
                showStatus(result?.status === 'applied'
                    ? `Applied Original controls to ${TRACK_LABELS[activeTrack]}`
                    : result?.reason ?? 'Open Grow to apply these controls.');
                return;
            }
            const result = editGardenOriginalControls(stateRef.current?.tracks?.[activeTrack]?.pattern ?? '',
                snap.target, controls, controlPoint);
            if (result.status === 'edited') {
                onApplyPattern(activeTrack, result.source);
                showStatus(`Applied Original controls to ${TRACK_LABELS[activeTrack]}`);
            } else {
                showStatus(result.reason);
            }
            return;
        }
        if (!snap.candidates?.[slot]) return;
        const chosen = snap.candidates[slot];
        stopAuditionNow(false);

        if (comparisonPort) {
            const inspected = comparisonPort.inspect();
            if (!inspected) {
                showStatus('Open Grow to apply the selected sound.');
                return;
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
                showStatus(`Applied ${slot} sound to ${TRACK_LABELS[activeTrack]} (notes preserved)`);
            } else if (res.status === 'stale' || res.status === 'unavailable') {
                setComparisonView('stale');
                showStatus(res.reason);
            } else if (res.status === 'review') {
                setReviewFallbackDraft(res.draft?.referenceSource ?? null);
                showStatus(res.reason);
            }
            return;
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
            showStatus(edited.message);
        } else if (edited.status === 'stale') {
            setComparisonView('stale');
            showStatus(edited.message);
        } else {
            setReviewFallbackDraft(edited.reviewDraft);
            showStatus(edited.message);
        }
    }, [activeTrack, comparisonPort, growPrompt, onApplyPattern, showStatus, stopAuditionNow, targetDrumSample]);

    const selectForestVariant = useCallback((g: TrackGenome) => {
        setSelectedForestId(gardenGenomeFavoriteKey(g));
        showStatus('Forest variant selected');
    }, [showStatus]);

    const auditionGenomePreview = useCallback((g: TrackGenome, label: string, options?: { noteName?: string; plucked?: boolean; durationMs?: number }) => {
        const engine = getEngine();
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

    const toggleFx = useCallback((tag: GenomeFx) => {
        const next = activeFx.includes(tag)
            ? activeFx.filter(f => f !== tag)
            : [...activeFx, tag];
        updateParent({ fx: next });
    }, [activeFx, updateParent]);

    return (
        <div ref={rootRef} className="instrument garden-instrument h-full min-h-0 w-full overflow-hidden" data-garden-page={page} data-garden-listening={auditionStatus.listening ? 'true' : 'false'}>
            <style jsx global>{`
                .garden-mobile-track { display: none; }
                .garden-grow > .garden-seed { align-self: start; }
                .garden-grow .garden-map-well {
                    display: grid;
                    grid-template-columns: minmax(0, 1fr);
                    flex: none;
                    height: auto;
                    min-height: 0;
                    padding: 6px 8px;
                    container: grow-well / inline-size;
                }
                .garden-bulb-frame {
                    width: min(100%, 740px);
                    justify-self: center;
                    position: relative;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    padding: 73px 0 0;
                    --grow-bulb-diameter: min(calc(100% - 152px), clamp(316px, calc(100dvh - 557px), 480px));
                }
                .garden-bulb-frame > #garden-radial-control {
                    width: var(--grow-bulb-diameter);
                    max-width: none;
                    height: auto;
                    aspect-ratio: 1;
                }
                .garden-bulb-frame > #garden-comparison-bar { align-self: stretch; margin-top: 6px; }
                .garden-library-open, .garden-library-close, .garden-library-scrim { display: none !important; }
                @container grow-well (max-width: 532px) {
                    .garden-map-well .garden-bulb-frame { padding: 0; }
                    .garden-map-well .garden-bulb-frame > #garden-radial-control { width: min(100%, 360px); }
                }
                @media (min-width: 768px) and (max-height: 760px) {
                    .garden-grow .garden-map-well { place-items: start center; }
                    .garden-grow .garden-bulb-frame {
                        padding-top: 8px;
                        --grow-bulb-diameter: min(calc(100% - 152px), clamp(300px, calc(100dvh - 420px), 440px));
                    }
                }
                @media (min-width: 768px) and (max-width: 1340px) {
                    .garden-grow .garden-library-open, .garden-grow .garden-library-close {
                        display: inline-flex !important; align-items: center; justify-content: center;
                        min-width: 44px; min-height: 44px;
                    }
                    .garden-grow .garden-library[data-open="false"] { display: none; }
                    .garden-grow .garden-library[data-open="true"] {
                        position: fixed; z-index: 81; top: 0; right: 0; bottom: 0;
                        width: min(360px, calc(100% - 24px)); border-radius: 0;
                        height: 100dvh; min-height: 0; overflow: hidden;
                        box-shadow: -12px 0 40px #0008;
                    }
                    .garden-library .garden-library-list { min-height: 0; overflow-y: auto; }
                    .garden-grow .garden-library-scrim {
                        display: block !important; position: fixed; inset: 0; background: #0008;
                        width: 100%; height: 100%; z-index: 80; border: 0; border-radius: 0;
                    }
                }
                .garden-seed-tools {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 8px;
                    align-items: center;
                    padding: 8px;
                    border-block: 1px solid var(--instrument-edge);
                }
                .garden-seed-tools .garden-seed-controls { padding: 0; gap: 4px; }
                .garden-seed-tools > form { flex: 1 1 220px; padding: 0; }
                @media (max-width: 767px) {
                    [data-garden-page="grow"] .garden-workflow-header { position: relative; padding: 4px 8px; }
                    [data-garden-page="grow"] .garden-name p,
                    [data-garden-page="grow"] .garden-track-buttons { display: none; }
                    [data-garden-page="grow"] .garden-name > div:first-child { width: 32px; height: 32px; }
                    [data-garden-page="grow"] .garden-mobile-track {
                        display: block; width: 96px; min-height: 44px; padding: 0 8px; color: var(--instrument-text);
                    }
                    [data-garden-page="grow"] .garden-workflow-row { margin-top: 2px; gap: 2px; }
                    [data-garden-page="grow"] .garden-workflow-row nav { width: 100%; padding: 0; gap: 0; }
                    [data-garden-page="grow"] .garden-workflow-row nav button {
                        flex: 1 0 auto; justify-content: center; min-height: 44px; padding-inline: 4px;
                    }
                    [data-garden-page="grow"] .garden-workflow-row nav svg { display: none; }
                    [data-garden-page="grow"] .garden-workflow-row [role="status"] {
                        flex: 1 1 0%; width: auto; padding: 2px 4px; border: 0;
                    }
                    [data-garden-page="grow"] .garden-workflow-row button:disabled { display: none; }
                    [data-garden-page="grow"] .garden-workflow-row button[aria-label="Stop Garden audition"] {
                        position: absolute; top: 4px; right: 108px; height: 44px; width: 44px;
                        justify-content: center; padding: 0; gap: 0; font-size: 0;
                    }
                    [data-garden-page="grow"] main { padding: 4px; }
                    [data-garden-page="grow"] .garden-seed > .garden-section-header { padding: 3px 8px; }
                    [data-garden-page="grow"] .garden-seed > .garden-section-header small { display: none; }
                    [data-garden-page="grow"] .garden-seed-heading { min-width: 0; flex: 1; }
                    [data-garden-page="grow"] .garden-seed-heading h4 { text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
                    .garden-grow .garden-library-open, .garden-grow .garden-library-close {
                        display: inline-flex !important; align-items: center; justify-content: center;
                        min-width: 44px; min-height: 44px;
                    }
                    .garden-grow .garden-library[data-open="false"] { display: none; }
                    .garden-grow .garden-library[data-open="true"] {
                        position: fixed; z-index: 81; top: 0; right: 0; bottom: 0;
                        width: min(350px, calc(100% - 24px)); border-radius: 0;
                        height: 100dvh; min-height: 0; overflow: hidden;
                        box-shadow: -12px 0 40px #0008;
                    }
                    .garden-library .garden-library-list { min-height: 0; overflow-y: auto; }
                    .garden-grow .garden-library-scrim {
                        display: block !important; position: fixed; inset: 0; background: #0008;
                        width: 100%; height: 100%; z-index: 80; border: 0; border-radius: 0;
                    }
                }
            `}</style>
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
                                        : `${parent.seedKey ?? 'seed'} · ${parentSummary.vibe} ${parentSummary.synth} · ${parentSummary.cutoffHz} Hz`}
                                </p>
                            </div>
                        </div>

                        {page === 'grow' && <select className="garden-mobile-track" aria-label="Garden target track"
                            value={activeTrack} onChange={event => switchTrack(event.currentTarget.value as InstrumentType)}>
                            {TRACKS.map(track => <option key={track} value={track}>{TRACK_LABELS[track]}</option>)}
                        </select>}
                        {page !== 'patches' && <div className="garden-track-buttons flex max-w-full gap-1 overflow-x-auto rounded-lg border border-white/10 bg-black/25 p-1 studio-scrollbar">
                            {TRACKS.map(t => {
                                const active = activeTrack === t;
                                return (
                                    <button
                                        key={t}
                                        type="button"
                                        onClick={() => switchTrack(t)}
                                        className={`h-8 shrink-0 rounded-md px-3 text-xs font-semibold uppercase tracking-[0.08em] transition-colors ${active
                                            ? 'bg-cyan-300 text-slate-950'
                                            : 'text-slate-500 hover:bg-white/[0.04] hover:text-slate-200'
                                            }`}
                                        aria-pressed={active}
                                    >
                                        {TRACK_LABELS[t]}
                                    </button>
                                );
                            })}
                        </div>}
                    </div>

                    <div className="garden-workflow-row mt-3 flex flex-wrap items-center gap-3">
                        <nav className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-white/10 bg-black/25 p-1 studio-scrollbar" aria-label="Garden workflow">
                            {PAGE_TABS.map(tab => {
                                const active = page === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => switchPage(tab.id)}
                                        className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${active
                                            ? 'bg-slate-100 text-slate-950'
                                            : 'text-slate-500 hover:bg-white/[0.04] hover:text-slate-200'
                                            }`}
                                        aria-pressed={active}
                                    >
                                        {tab.icon}
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </nav>

                        <div role="status" aria-live="polite" className="min-w-0 flex-1 truncate rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400 max-md:w-full max-md:flex-none">
                            {page === 'patches' ? 'Local patch planning · no model or sample upload required' : actionStatus}
                        </div>

                        <button
                            type="button"
                            onClick={() => stopAuditionNow(false)}
                            disabled={!auditionStatus.listening}
                            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors ${auditionStatus.listening
                                ? 'border-emerald-300/45 bg-emerald-300/15 text-emerald-100'
                                : 'border-white/10 bg-white/[0.02] text-slate-500 opacity-50'
                                }`}
                            aria-label="Stop Garden audition"
                        >
                            <Square className="h-3 w-3 fill-current" />
                            {auditionStatus.listening ? 'Stop audition' : 'Idle'}
                        </button>
                    </div>

                    {auditionStatus.unlockError && (
                        <div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-300/45 bg-rose-400/15 px-3 py-2 text-xs text-rose-100">
                            <span className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                {auditionStatus.unlockError}
                            </span>
                            <button
                                type="button"
                                onClick={() => void handleRetryAudio()}
                                className="flex h-8 items-center gap-1.5 rounded border border-rose-200/50 bg-rose-300/20 px-3 text-xs font-semibold text-white hover:bg-rose-300/30"
                            >
                                <RefreshCw className="h-3.5 w-3.5" />
                                Retry audio
                            </button>
                        </div>
                    )}
                </header>

                <main className="min-h-0 flex-1 overflow-hidden p-3">
                    {page === 'patches' && <div className="studio-scrollbar h-full overflow-y-auto rounded-lg border border-white/10 bg-[#0e1218]">{patches}</div>}

                    {page === 'grow' && (
                        <div className="garden-grow studio-scrollbar">
                            <section
                                className="garden-seed"
                                aria-label="Branch editor"
                                data-selected-slot={selectedSlot}
                                data-sounding-slot={activeSoundingSlot}
                                data-phrase-playing={auditionStatus.phrasePlaying ? 'true' : 'false'}
                                data-phrase-beat={auditionStatus.phraseBeat.toFixed(2)}
                                data-phrase-fingerprint={auditionStatus.phraseFingerprint ?? ''}
                            >
                                <header className="garden-section-header flex-wrap">
                                    <div className="garden-seed-heading">
                                        <small>Parent seed · {selectedSlot}</small>
                                        <h4>{TRACK_LABELS[activeTrack]} / {activeSlotSeed.seedKey ?? 'seed'} · {parentSummary.vibe} {parentSummary.synth}</h4>
                                    </div>
                                    <div className="flex items-center gap-1">
                                    <button type="button" className="garden-library-open" ref={libraryButtonRef}
                                        aria-label="Open patch library" aria-expanded={libraryOpen} aria-controls="garden-patch-library"
                                        onClick={() => { stopAuditionNow(true); setLibraryOpen(true); }}><PanelRight size={17}/></button>
                                    <button type="button" onClick={() => void handleRetryAudio()}
                                        disabled={auditionStatus.audioState !== 'idle'}
                                        className="w-32 shrink-0 px-2 text-xs font-semibold disabled:opacity-70">
                                        {auditionStatus.audioState === 'running' ? 'Audio ready'
                                            : auditionStatus.audioState === 'blocked' ? 'Audio unavailable' : 'Enable Garden audio'}
                                    </button>
                                    </div>
                                </header>

                                <div className="garden-map-well">
                                    <div className="garden-bulb-frame">
                                        <GardenRadialControl
                                            id="garden-radial-control"
                                            plantSeed={selectedSlot === 'Original'
                                                ? `${activeTrack}:${activeSlotSeed.seedKey ?? activeSlotSeed.id}`
                                                : candidatesState?.[selectedSlot]?.id ?? activeSlotSeed.id}
                                            modWheel={modWheel}
                                            wheelNeutral={wheelRest}
                                            onModWheelChange={changeModWheel}
                                            onWheelAudition={handleWheelAudition}
                                            proximityEnabled={auditionStatus.audioState === 'running' && !auditionStatus.phrasePlaying}
                                            onProximityChange={handleProximity}
                                            onPlayNote={playRingNote}
                                            branch={selectedBranch}
                                            radius={selectedGrowth}
                                            radii={bulbGrowth}
                                            branchLabels={NOTE_RING}
                                            listening={auditionStatus.listening}
                                            onGesture={handleRadialGesture}
                                            onSelect={selectBranch}
                                            onFineChange={(next) => { fineToggleRef.current = next; }}
                                            onSeed={() => switchPage('dna')}
                                        />
                                        <GardenComparisonBar
                                    id="garden-comparison-bar"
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
                                        <GardenToneControls value={activeSlotSeed.controls ?? {}} onChange={changePatchControl} onAudition={handleWheelAudition}/>
                                    </div>
                                </div>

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
                                            className="flex items-center gap-1"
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
                                                className="h-8 w-24 rounded border border-white/15 bg-black/35 px-2 font-mono text-xs text-white"
                                                placeholder="seed name"
                                            />
                                            <button type="submit">Plant seed</button>
                                        </form>
                                        <button type="button" onClick={newSeed}><Shuffle size={14} />New Seed</button>
                                    </div>
                                    <form
                                        className="flex flex-wrap items-center gap-1.5 px-1"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            handleGrowThreeVariations();
                                        }}
                                    >
                                        <input
                                            type="text"
                                            value={growPrompt}
                                            onChange={(event) => setGrowPrompt(event.currentTarget.value)}
                                            aria-label="Grow variation prompt"
                                            maxLength={200}
                                            className="h-9 min-w-[180px] flex-1 rounded border border-[#2c373d] bg-[#263138] px-2.5 text-xs text-[#edf0ed]"
                                            placeholder={`e.g. Give this ${activeTrack} more bite`}
                                        />
                                        <button
                                            type="submit"
                                            className="h-9 shrink-0 rounded border border-[#727c81] bg-[#4e585e] px-3 text-xs font-semibold text-[#edf0ed]"
                                        >
                                            Grow 3
                                        </button>
                                    </form>
                                </div>

                                {reviewFallbackDraft && (
                                    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#f6b765]/50 bg-[#263138] px-3 py-2 text-xs text-[#edf0ed]">
                                        <span>Live code could not be edited in place; your track was kept intact.</span>
                                        <code className="max-w-full truncate font-mono text-[11px] text-[#cad1d1]">{reviewFallbackDraft.replace(/^expr:/, '')}</code>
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
                                            onClick={() => auditionGenomePreview(selectedGenome, `${NOTE_RING[selectedBranch]} branch`, { noteName: selectedNoteName, durationMs: 420 })}
                                            aria-label="Audition selected branch"
                                        >
                                            <Volume2 size={14} />Audition
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => toggleFavorite(selectedGenome)}
                                            aria-pressed={isFavorite(selectedGenome)}
                                            aria-label="Save branch favorite"
                                        >
                                            <Star size={14} />{isFavorite(selectedGenome) ? 'Saved' : 'Favorite'}
                                        </button>
                                        <button type="button" onClick={replantSelectedBranch}>Replant</button>
                                        <button
                                            type="button"
                                            className="garden-apply"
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
                            </section>

                            {libraryOpen && <button type="button" className="garden-library-scrim"
                                onClick={closeLibrary} aria-label="Close patch library overlay"/>}
                            <aside className="garden-library" id="garden-patch-library" data-open={libraryOpen} aria-label="Mutation library">
                                <header className="garden-section-header">
                                    <div><small>Mutation library</small><h4>{TRACK_LABELS[activeTrack]} patches</h4></div>
                                    <button type="button" onClick={() => { setLibrary('variants'); growForestAction(parent, depth); }}><Shuffle size={14} />Grow Forest</button>
                                    <button type="button" className="garden-library-close" ref={libraryCloseRef}
                                        onClick={closeLibrary} aria-label="Close patch library"><X size={16}/></button>
                                </header>
                                <div className="garden-depth" role="group" aria-label="Mutation depth">
                                    {(Object.keys(DEPTH_META) as MutationDepth[]).map(d => (
                                        <button
                                            key={d}
                                            type="button"
                                            aria-pressed={depth === d}
                                            onClick={() => { setLibrary('variants'); changeDepth(d); }}
                                            title={DEPTH_META[d].description}
                                        >
                                            {DEPTH_META[d].label}
                                        </button>
                                    ))}
                                </div>
                                <div className="garden-library-tabs" role="group" aria-label="Patch collection">
                                    <button type="button" aria-pressed={library === 'variants'} onClick={() => setLibrary('variants')}>Variants <span>{forest.length}</span></button>
                                    <button type="button" aria-pressed={library === 'favorites'} onClick={() => setLibrary('favorites')}>Favorites <span>{favorites.length}</span></button>
                                </div>
                                <div className="garden-library-list studio-scrollbar">
                                    {libraryGenomes.map((g, index) => {
                                        const info = summarizeGenome(g);
                                        return (
                                            <div className="garden-patch-row" key={gardenGenomeFavoriteKey(g)} data-selected={librarySelection === g}>
                                                <button
                                                    className="garden-patch-select"
                                                    type="button"
                                                    onClick={() => selectForestVariant(g)}
                                                    aria-pressed={librarySelection === g}
                                                >
                                                    <span>{String(index + 1).padStart(2, '0')}</span>
                                                    <strong>{info.vibe} {info.synth}</strong>
                                                    <code>{miniPattern(g)}</code>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="garden-star"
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
                                        <div><small>Selected patch</small><h4>{summarizeGenome(librarySelection).vibe} {librarySelection.synth}</h4></div>
                                        <div className="garden-actions">
                                            <button
                                                type="button"
                                                onClick={() => auditionGenomePreview(librarySelection, `${librarySelection.synth} patch`)}
                                            >
                                                Audition
                                            </button>
                                            <button
                                                type="button"
                                                aria-pressed={breedPick?.id === librarySelection.id}
                                                onClick={() => handleBreed(librarySelection)}
                                            >
                                                {breedPick ? 'Breed' : 'Mark'}
                                            </button>
                                            <button type="button" onClick={() => plantSeedGenome(librarySelection, librarySelection.trackId ?? activeTrack, 0)}>Plant</button>
                                            <button
                                                type="button"
                                                className="garden-apply"
                                                title="Replace the track pattern with this patch"
                                                onClick={() => {
                                                    applyGenome(activeTrack, librarySelection);
                                                    showStatus(`Selected patch applied to ${TRACK_LABELS[activeTrack]}`);
                                                }}
                                            >
                                                Apply patch
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </aside>
                        </div>
                    )}

                    {page === 'dna' && (
                        <div className="studio-scrollbar grid h-full min-h-0 gap-3 overflow-y-auto lg:grid-cols-[minmax(320px,0.9fr)_1.1fr]">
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
                                            className="flex h-9 items-center gap-1.5 rounded-md border border-emerald-300/35 bg-emerald-300/12 px-3 text-xs font-semibold text-emerald-100 transition-colors hover:border-emerald-200/55"
                                        >
                                            <Volume2 className="h-3.5 w-3.5" />
                                            Audition DNA
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { applyGenome(activeTrack, parent); showStatus(`Seed DNA applied to ${TRACK_LABELS[activeTrack]}`); }}
                                            className="h-9 rounded-md border border-cyan-300/30 bg-cyan-300/10 px-3 text-xs font-semibold text-cyan-100 transition-colors hover:border-cyan-200/50"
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
                                    <div className="flex flex-wrap gap-2">
                                        {FX_OPTIONS.map(opt => {
                                            const enabled = activeFx.includes(opt.id);
                                            return (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => toggleFx(opt.id)}
                                                    aria-pressed={enabled}
                                                    className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors ${enabled
                                                        ? 'border-cyan-300/55 bg-cyan-300/12 text-cyan-100'
                                                        : 'border-white/10 bg-white/[0.03] text-slate-500 hover:border-cyan-300/35 hover:text-cyan-100'
                                                        }`}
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
                                    <div className="studio-scrollbar max-h-24 overflow-y-auto font-mono text-xs leading-5 text-slate-300">
                                        {genomeToPattern(parent).replace(/^expr:/, '')}
                                    </div>
                                </div>

                                <div className="mt-3 rounded-lg border border-white/8 bg-black/24 p-3">
                                    <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Current {TRACK_LABELS[activeTrack]} track pattern</div>
                                    <div className="studio-scrollbar max-h-24 overflow-y-auto font-mono text-xs leading-5 text-slate-500">
                                        {activePatternPreview}
                                    </div>
                                </div>
                            </section>
                        </div>
                    )}

                    {page === 'genopatch' && (
                        <div className="studio-scrollbar grid h-full min-h-0 gap-3 overflow-y-auto xl:grid-cols-[minmax(300px,0.78fr)_1.22fr]">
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
                                    className="mt-3 h-9 w-full rounded-md border border-white/10 bg-white/[0.03] text-sm font-semibold text-slate-300 transition-colors hover:border-cyan-300/35 hover:text-cyan-100"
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
                                            className="flex h-9 items-center gap-1.5 rounded-md border border-emerald-300/45 bg-emerald-300/15 px-3 text-xs font-semibold text-emerald-100 hover:bg-emerald-300/25"
                                            aria-label="Audition original sample"
                                        >
                                            <Play className="h-3.5 w-3.5 fill-current" />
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
                                                                className={`rounded p-1 transition-colors ${fav ? 'text-amber-300' : 'text-slate-600 hover:text-amber-200'}`}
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
                                                                className="flex items-center justify-center gap-1 rounded-md border border-emerald-300/35 bg-emerald-300/12 py-2 text-[11px] font-semibold text-emerald-100 transition-colors hover:border-emerald-200/55"
                                                            >
                                                                <Volume2 className="h-3.5 w-3.5" />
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
                                                                className="rounded-md border border-fuchsia-300/35 bg-fuchsia-300/12 py-2 text-[11px] font-semibold text-fuchsia-100 transition-colors hover:border-fuchsia-200/55"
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
                                                                className="rounded-md border border-cyan-300/30 bg-cyan-300/10 py-2 text-[11px] font-semibold text-cyan-100 transition-colors hover:border-cyan-200/50"
                                                            >
                                                                Apply to {TRACK_LABELS[activeTrack]}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleFavorite(candidate.genome)}
                                                                className="rounded-md border border-amber-300/25 bg-amber-300/10 py-2 text-[11px] font-semibold text-amber-100 transition-colors hover:border-amber-200/50"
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
                        <div className="studio-scrollbar grid h-full min-h-0 gap-3 overflow-y-auto xl:grid-cols-[1fr_0.9fr]">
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
                                            className="rounded-lg border border-fuchsia-300/25 bg-black/24 p-3 text-left transition-colors hover:border-fuchsia-200/50 hover:bg-fuchsia-300/10"
                                        >
                                            <div className="flex items-center gap-2 text-sm font-semibold text-fuchsia-100">
                                                {preset.icon}
                                                {preset.label}
                                            </div>
                                            <div className="mt-1 text-xs text-fuchsia-200/55">{preset.description}</div>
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
                                        className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-orange-300/35 bg-orange-300/12 text-sm font-semibold text-orange-100 transition-colors hover:border-orange-200/60"
                                    >
                                        <ArrowUp className="h-4 w-4" />
                                        Sweep Out
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => cancelTransitionSweep()}
                                        title="Release the filter"
                                        className="flex h-11 w-full animate-pulse items-center justify-center gap-2 rounded-lg border border-red-300/55 bg-red-400/25 text-sm font-bold text-red-50 transition-colors hover:border-red-200/70"
                                    >
                                        <ArrowDown className="h-4 w-4" />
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
                                    className={`mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-lg border text-sm font-semibold transition-colors ${aiGenerating
                                        ? 'cursor-wait border-violet-300/50 bg-violet-300/15 text-violet-100'
                                        : 'border-violet-300/30 bg-violet-300/10 text-violet-200 hover:border-violet-200/50 hover:bg-violet-300/15'
                                        }`}
                                    title="Generate real instrument audio using MusicGen AI"
                                >
                                    <Wand2 className="h-4 w-4" />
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
                                            className={`shrink-0 rounded-md border px-2.5 py-1.5 text-left transition-colors ${isActive
                                                ? 'border-cyan-300/55 bg-cyan-300/12 text-cyan-100'
                                                : 'border-white/10 bg-white/[0.03] text-slate-400 hover:border-cyan-300/35 hover:text-cyan-100'
                                                }`}
                                        >
                                            <div className="text-xs font-semibold">{summary.vibe} {summary.synth}</div>
                                            <div className="mt-0.5 text-[9px] uppercase tracking-[0.12em] text-slate-600">{TRACK_LABELS[g.trackId]}</div>
                                        </button>
                                    );
                                })}
                            </div>
                            <button
                                type="button"
                                onClick={() => { setFavorites([]); saveFavorites([]); }}
                                className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 text-xs font-semibold text-slate-500 transition-colors hover:border-rose-300/30 hover:text-rose-300"
                            >
                                <Save className="h-3.5 w-3.5" />
                                Clear
                            </button>
                        </div>
                    </footer>
                )}
            </div>
        </div>
    );
}
