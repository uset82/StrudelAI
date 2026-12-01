import { InstrumentType } from '@/types/sonic';
import type { GardenCandidate, GardenPhrase } from '@/lib/studio/gardenComparison';
import type { GardenPatchControls } from './gardenPatchControls';
import { buildGardenSoundReview, editGardenSound } from '@/lib/studio/gardenSoundEdit';
import {
    TrackGenome,
    createSeededRng,
    defaultFx,
    evolveBranchGenome,
    genomeCutoffHz,
    genomeToPattern,
    hashSeed,
    normalizeSeedKey,
    resolveTimbreGenes,
    seededGenome,
} from './genome';

export type GrowSlotId = 'original' | 'A' | 'B' | 'C';
export const GROW_SLOT_IDS: readonly GrowSlotId[] = ['original', 'A', 'B', 'C'] as const;

export type DrumKitVoice = 'kick' | 'snare' | 'hat' | 'clap' | 'perc';
export const DRUM_KIT_VOICES: readonly DrumKitVoice[] = ['kick', 'snare', 'hat', 'clap', 'perc'] as const;

export type PairedGrowStatus = 'idle' | 'pending' | 'ready' | 'stale' | 'disconnected';

export interface GrowBiasVector {
    /** Harmonic edge, filter Q, and FM grit (-1 smooth .. +1 aggressive bite). */
    bite: number;
    /** Filter openness (-1 dark/sub .. +1 bright/open). */
    brightness: number;
    /** Sub weight and low-mid body (-1 thin .. +1 warm/full). */
    warmth: number;
    /** Transient snap and tighter decay (-1 soft pad .. +1 plucky snap). */
    punch: number;
    /** Reverb/delay air (-1 dry/close .. +1 lush/wide). */
    space: number;
    /** Detune and harmonic motion (-1 static .. +1 animated). */
    movement: number;
}

export interface GrowChangeRequest {
    prompt: string;
    trackId: InstrumentType;
    drumVoice?: DrumKitVoice;
    requestId?: string;
    plantRevision?: number;
    biasOverrides?: Partial<GrowBiasVector>;
}

export interface GrowCandidateSlot {
    slot: GrowSlotId;
    /** Stable, deterministic ID for IDE/browser correlation (e.g. cand_bass_subsoil_r1_A). */
    candidateId: string;
    label: string;
    character: string;
    seedGenome: TrackGenome;
    /** Independent 12-branch growth values (0..1) for this slot. */
    radii: number[];
}

export interface GrowCandidateFamily {
    requestId: string;
    plantRevision: number;
    trackId: InstrumentType;
    drumVoice?: DrumKitVoice;
    prompt: string;
    bias: GrowBiasVector;
    slots: Record<GrowSlotId, GrowCandidateSlot>;
}

export interface BotanicalForkSegment {
    depth: 1 | 2;
    /** Normalized attachment point along parent trunk [0..1]. */
    attachAt: number;
    /** Angle offset in radians from trunk angle. */
    angleOffsetRad: number;
    /** Normalized length relative to bulb radius [0..1]. */
    lengthRatio: number;
    /** Stroke width in 200-unit viewBox coordinates. */
    strokeWidth: number;
}

export interface BotanicalBranchTopology {
    branch: number;
    label: string;
    growth: number;
    active: boolean;
    /** Base angle on the 12-note clock (branch 0 at 12 o'clock, clockwise). */
    angleRad: number;
    /** Deterministic organic curve bend in radians (anchored at root, steady on pause). */
    bendRad: number;
    /** Normalized trunk reach in [0.16 .. 0.88] of bulb radius. */
    reachRatio: number;
    rootWidth: number;
    tipWidth: number;
    cutoffHz: number;
    forks: readonly BotanicalForkSegment[];
}

export interface BotanicalPlantSnapshot {
    slot: GrowSlotId;
    candidateId: string;
    seedKey: string;
    trackId: InstrumentType;
    selectedBranch: number;
    branches: readonly BotanicalBranchTopology[];
}

export interface ComparisonPhraseEvent {
    onsetBeats: number;
    durationBeats: number;
    note?: string;
    drumVoice?: DrumKitVoice;
    sampleToken?: string;
    sampleIndex?: number;
    gain?: number;
    controls?: GardenPhrase['events'][number]['controls'];
    velocity: number;
}

export interface ComparisonPhrase {
    id: string;
    label: string;
    sourceKind: 'captured' | 'track-pattern' | 'reference';
    trackId: InstrumentType;
    targetDrumVoice?: DrumKitVoice;
    /** Exact Strudel sample token when targeting a single drum sample ID (e.g. 'sd', 'aether_rock_snare'). */
    targetSampleToken?: string;
    bpm: number;
    lengthBeats: number;
    events: readonly ComparisonPhraseEvent[];
}

export interface GardenTimbreDescriptor {
    controls?: GardenPatchControls;
    candidateId: string;
    slot: GrowSlotId;
    seedKey: string;
    branch: number;
    growth: number;
    synth: string;
    vowel: string;
    cutoffHz: number;
    lpf: number;
    resonance: number;
    attack: number;
    decay: number;
    room: number;
    delay: number;
    spice: number;
    fmDepth: number;
    fmRatio: number;
    detune: number;
}

export interface GardenApplySoundRequest {
    targetSampleToken?: string;
    trackId: InstrumentType;
    drumVoice?: DrumKitVoice;
    expectedTrackPattern?: string;
    plantRevision: number;
    timbre: GardenTimbreDescriptor;
    reviewableFallbackDraft: string;
}

export type GardenApplySoundResult =
    | { status: 'applied'; nextPattern: string; message: string }
    | { status: 'stale'; message: string }
    | { status: 'unsafe_source'; reviewDraft: string; message: string };

const BRANCH_LABELS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const roundTo = (v: number, places = 4) => {
    const f = 10 ** places;
    return Math.round(v * f) / f;
};

/**
 * Deterministic musical intent parser turning natural prompts such as
 * "Give this bass more bite" or "warmer deeper sub" into bounded [-1, 1] bias traits.
 */
export function parseGrowRequestBias(
    prompt: string,
    overrides?: Partial<GrowBiasVector>,
): GrowBiasVector {
    const text = (prompt || '').toLowerCase();
    let bite = 0;
    let brightness = 0;
    let warmth = 0;
    let punch = 0;
    let space = 0;
    let movement = 0;

    if (/\b(bite|grit|growl|edge|aggressive|teeth|raspy|drive|harsh|acid|snarl|crunch|distort)\b/.test(text)) {
        bite += 0.8;
        brightness += 0.45;
        punch += 0.35;
        warmth -= 0.15;
    }
    if (/\b(smooth|clean|pure|gentle|polite|round|mellow|velvet)\b/.test(text)) {
        bite -= 0.65;
        warmth += 0.55;
        brightness -= 0.35;
    }
    if (/\b(bright|brighter|crisp|air|open|sizzle|sparkle|sharp|presence|cut)\b/.test(text)) {
        brightness += 0.75;
    }
    if (/\b(dark|darker|warm|warmer|deep|deeper|sub|muted|low|murky|dub)\b/.test(text)) {
        brightness -= 0.7;
        warmth += 0.75;
    }
    if (/\b(punch|punchy|snap|snappy|tight|pluck|plucky|short|attack|percussive|transient|crack)\b/.test(text)) {
        punch += 0.8;
        space -= 0.2;
    }
    if (/\b(long|sustain|pad|bloom|swell|legato|slow)\b/.test(text)) {
        punch -= 0.7;
        space += 0.35;
    }
    if (/\b(wide|space|spacious|wet|lush|ambient|hall|echo|reverb|airy)\b/.test(text)) {
        space += 0.75;
        movement += 0.3;
    }
    if (/\b(dry|close|tight|intimate|direct|dead)\b/.test(text)) {
        space -= 0.7;
    }
    if (/\b(wobble|move|movement|chorus|detune|shimmer|alive|organic|drift|hollow|metallic)\b/.test(text)) {
        movement += 0.75;
        if (/\b(metallic|hollow)\b/.test(text)) bite += 0.45;
    }

    // Default subtle forward exploration when prompt has no known keywords
    if (bite === 0 && brightness === 0 && warmth === 0 && punch === 0 && space === 0 && movement === 0) {
        bite = 0.35;
        brightness = 0.25;
        punch = 0.2;
    }

    return {
        bite: roundTo(clamp(overrides?.bite ?? bite, -1, 1), 3),
        brightness: roundTo(clamp(overrides?.brightness ?? brightness, -1, 1), 3),
        warmth: roundTo(clamp(overrides?.warmth ?? warmth, -1, 1), 3),
        punch: roundTo(clamp(overrides?.punch ?? punch, -1, 1), 3),
        space: roundTo(clamp(overrides?.space ?? space, -1, 1), 3),
        movement: roundTo(clamp(overrides?.movement ?? movement, -1, 1), 3),
    };
}

function canonicalBiasKey(bias: GrowBiasVector): string {
    return `bi:${bias.bite}|br:${bias.brightness}|wa:${bias.warmth}|pu:${bias.punch}|sp:${bias.space}|mv:${bias.movement}`;
}

function cloneGenomeVerbatim(genome: TrackGenome): TrackGenome {
    return {
        ...genome,
        ...(genome.controls ? { controls: { ...genome.controls } } : {}),
        fx: genome.fx ? [...genome.fx] : undefined,
    };
}

export function gardenGenomeFavoriteKey(genome: TrackGenome): string {
    const controls = genome.controls;
    if (!controls || !Object.values(controls).some(value => value !== undefined)) return genome.id;
    const settings = [controls.tuningCents, controls.atonality, controls.effect, controls.releaseSeconds, controls.volumeDb];
    return genome.id + ':' + JSON.stringify(settings);
}

function pickBiasedSynth(
    parentSynth: string,
    trackId: InstrumentType,
    bias: GrowBiasVector,
    slotIndex: 0 | 1 | 2,
): string {
    if (bias.bite >= 0.3 || bias.brightness >= 0.45) {
        const edgyOrder =
            trackId === 'drums'
                ? ['square', 'pink', 'triangle']
                : ['sawtooth', 'square', 'sawtooth'];
        return edgyOrder[slotIndex];
    }
    if (bias.warmth >= 0.45 && bias.brightness <= -0.25) {
        const warmOrder = ['triangle', 'sine', 'triangle'];
        return warmOrder[slotIndex];
    }
    const balanced = ['sawtooth', 'triangle', 'square'];
    const candidate = balanced[slotIndex];
    return candidate === parentSynth && slotIndex === 1 ? 'square' : candidate;
}

/**
 * Task 03: Deterministically grows three related, audibly distinct candidate genomes (A, B, C)
 * from the active parent seed and a typed change request while preserving an independent Original.
 * - Replaying the same seed + request + slot always reproduces the exact same candidateId and parameters.
 * - Each candidate keeps the parent's musical notes intact while biasing timbre toward the request.
 */
export function growCandidateFamily(
    originalSeed: TrackGenome,
    request: GrowChangeRequest,
    initialRadii?: readonly number[],
): GrowCandidateFamily {
    const cleanPrompt = (request.prompt || 'Give this sound more character').trim();
    const bias = parseGrowRequestBias(cleanPrompt, request.biasOverrides);
    const baseSeedKey = normalizeSeedKey(originalSeed.seedKey ?? originalSeed.id, 'subsoil');
    const plantRevision = Number.isInteger(request.plantRevision) && (request.plantRevision as number) >= 0
        ? (request.plantRevision as number)
        : 1;
    const biasKey = canonicalBiasKey(bias);
    const familyHash = hashSeed(
        `grow-family-v1|${request.trackId}|${request.drumVoice ?? 'all'}|${baseSeedKey}|${cleanPrompt.toLowerCase()}|${biasKey}`
    ).toString(36).slice(0, 6);
    const requestId = request.requestId?.trim() || `req_${familyHash}`;

    const baseRadii = Array.from({ length: 12 }, (_, idx) =>
        roundTo(clamp(initialRadii?.[idx] ?? 0.25, 0, 1), 3)
    );

    const originalClone = cloneGenomeVerbatim(originalSeed);
    const baseTimbre = resolveTimbreGenes(originalClone);

    const slotConfigs: Array<{
        slot: 'A' | 'B' | 'C';
        slotIndex: 0 | 1 | 2;
        archetype: string;
        biteScale: number;
        brightScale: number;
        punchScale: number;
        fmRatioChoices: readonly number[];
    }> = [
        {
            slot: 'A',
            slotIndex: 0,
            archetype: bias.bite >= 0.25 ? 'Focused bite' : bias.warmth >= 0.35 ? 'Warm body' : 'Crisp contour',
            biteScale: 0.68,
            brightScale: 0.62,
            punchScale: 0.85,
            fmRatioChoices: [1, 1.5],
        },
        {
            slot: 'B',
            slotIndex: 1,
            archetype: bias.bite >= 0.25 ? 'Harmonic growl' : bias.warmth >= 0.35 ? 'Deep sub velvet' : 'Resonant punch',
            biteScale: 1.0,
            brightScale: 0.95,
            punchScale: 1.0,
            fmRatioChoices: [2, 1.5],
        },
        {
            slot: 'C',
            slotIndex: 2,
            archetype: bias.bite >= 0.25 ? 'Aggressive edge' : bias.warmth >= 0.35 ? 'Dark formant' : 'Wide overtone',
            biteScale: 1.28,
            brightScale: 1.22,
            punchScale: 0.72,
            fmRatioChoices: [3, 2.5, 4],
        },
    ];

    const builtSlots: Record<GrowSlotId, GrowCandidateSlot> = {
        original: {
            slot: 'original',
            candidateId: `orig_${request.trackId}_${baseSeedKey}_rev${plantRevision}`,
            label: 'Original',
            character: 'Active parent seed',
            seedGenome: originalClone,
            radii: [...baseRadii],
        },
        A: null as unknown as GrowCandidateSlot,
        B: null as unknown as GrowCandidateSlot,
        C: null as unknown as GrowCandidateSlot,
    };

    for (const cfg of slotConfigs) {
        const slotRng = createSeededRng(`grow-slot-v1|${familyHash}|${cfg.slot}|${biasKey}`);
        const jitter = (span: number) => (slotRng() - 0.5) * 2 * span;

        const synth = pickBiasedSynth(originalClone.synth, request.trackId, bias, cfg.slotIndex);
        const vowels = ['a', 'e', 'i', 'o', 'u'] as const;
        const vowel = bias.brightness >= 0.25
            ? (['e', 'i', 'a'] as const)[cfg.slotIndex]
            : bias.warmth >= 0.3
                ? (['o', 'u', 'a'] as const)[cfg.slotIndex]
                : vowels[(vowels.indexOf(originalClone.vowel as typeof vowels[number]) + cfg.slotIndex + 1) % vowels.length];

        // Positive brightness lowers `lpf` damping (opening cutoff Hz upward); warmth raises `lpf` damping.
        const lpfShift = -bias.brightness * 0.34 * cfg.brightScale + bias.warmth * 0.16 + jitter(0.03);
        // Guarantee distinct filter cutoffs across A, B, C even on neutral requests
        const slotLpfSpread = (cfg.slotIndex - 1) * -0.09;
        const lpf = roundTo(clamp(originalClone.lpf + lpfShift + slotLpfSpread, 0.06, 0.90), 3);

        const spice = roundTo(
            clamp(originalClone.spice + bias.bite * 0.34 * cfg.biteScale + cfg.slotIndex * 0.08 + jitter(0.03), 0.06, 0.96),
            3,
        );
        const resonance = roundTo(
            clamp(baseTimbre.resonance + bias.bite * 4.6 * cfg.biteScale + cfg.slotIndex * 1.35 + jitter(0.35), 0.9, 13.5),
            3,
        );
        const fmDepth = roundTo(
            clamp(baseTimbre.fmDepth + Math.max(0, bias.bite) * 0.38 * cfg.biteScale + cfg.slotIndex * 0.11 + jitter(0.025), 0.02, 0.88),
            3,
        );
        const fmRatio = cfg.fmRatioChoices[Math.floor(slotRng() * cfg.fmRatioChoices.length) % cfg.fmRatioChoices.length];

        const attackScale = bias.punch >= 0 ? Math.max(0.28, 1 - bias.punch * 0.55 * cfg.punchScale) : 1 + (-bias.punch) * 0.9;
        const decayScale = bias.punch >= 0 ? Math.max(0.45, 1 - bias.punch * 0.30 * cfg.punchScale) : 1 + (-bias.punch) * 0.65;
        const attack = roundTo(clamp(baseTimbre.attack * attackScale + jitter(0.0015), 0.002, 0.28), 4);
        const decay = roundTo(clamp(baseTimbre.decay * decayScale + cfg.slotIndex * 0.025 + jitter(0.015), 0.06, 1.35), 3);

        const detune = roundTo(
            clamp(baseTimbre.detune + bias.movement * 9.5 + cfg.slotIndex * 3.2 + jitter(1.2), 0.5, 30),
            2,
        );
        const room = roundTo(clamp(originalClone.room + bias.space * 0.28 + jitter(0.03), 0, 0.88), 3);
        const delay = roundTo(clamp(originalClone.delay + bias.space * 0.22 + jitter(0.025), 0, 0.78), 3);

        const candidateSeedKey = normalizeSeedKey(`${baseSeedKey}-${cfg.slot.toLowerCase()}-${familyHash}`);
        const candidateId = `cand_${request.trackId}_${baseSeedKey}_${familyHash}_${cfg.slot}`;

        const candidateGenome: TrackGenome = {
            ...originalClone,
            id: candidateId,
            seedKey: candidateSeedKey,
            trackId: request.trackId,
            // Preserve the parent's note pattern verbatim; variations are pure sound/timbre seeds!
            notes: originalClone.notes,
            synth,
            vowel,
            fx: originalClone.fx ? [...originalClone.fx] : defaultFx(request.trackId),
            lpf,
            spice,
            attack,
            decay,
            resonance,
            detune,
            fmDepth,
            fmRatio,
            room,
            delay,
            // Keep nominal gain normalized; matched-loudness engine trims perceptual differences.
            gain: originalClone.gain,
        };

        // Distinct but modest branch growth silhouette per candidate so switching Original/A/B/C visibly updates the plant
        const slotRadii = baseRadii.map((r, bIdx) => {
            const wave = 0.08 * Math.sin((bIdx * 1.15) + (cfg.slotIndex + 1) * 1.35);
            return roundTo(clamp(r + wave + Math.max(0, bias.bite) * 0.06 * (cfg.slotIndex + 1), 0.08, 0.72), 3);
        });

        builtSlots[cfg.slot] = {
            slot: cfg.slot,
            candidateId,
            label: cfg.slot,
            character: cfg.archetype,
            seedGenome: candidateGenome,
            radii: slotRadii,
        };
    }

    return {
        requestId,
        plantRevision,
        trackId: request.trackId,
        drumVoice: request.drumVoice,
        prompt: cleanPrompt,
        bias,
        slots: builtSlots,
    };
}

/**
 * Updates ONLY the single targeted branch (0..11) on the given slot,
 * holding the seed and the other 11 branches completely steady.
 */
export function updateFamilyBranchGrowth(
    family: GrowCandidateFamily,
    slot: GrowSlotId,
    branch: number,
    growth: number,
): GrowCandidateFamily {
    const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
    const clampedGrowth = roundTo(clamp(Number.isFinite(growth) ? growth : 0, 0, 1), 3);
    const currentSlot = family.slots[slot];
    const nextRadii = currentSlot.radii.slice();
    nextRadii[safeBranch] = clampedGrowth;

    return {
        ...family,
        slots: {
            ...family.slots,
            [slot]: {
                ...currentSlot,
                radii: nextRadii,
            },
        },
    };
}

/**
 * Resolves the active genome for (slot, branch) at its current branch growth.
 * At growth === 0, returns `slot.seedGenome` verbatim.
 */
export function getSlotBranchGenome(
    family: GrowCandidateFamily,
    slot: GrowSlotId,
    branch: number,
): TrackGenome {
    const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
    const slotData = family.slots[slot];
    const growth = slotData.radii[safeBranch] ?? 0;
    return evolveBranchGenome(slotData.seedGenome, safeBranch, growth);
}

/**
 * Perceptual loudness compensation scalar so Original, A, B, and C compare at
 * matched RMS/LUFS levels (~within 1.5 dB) instead of letting a brighter/louder
 * waveform win by default.
 */
export function computeMatchedAuditionGain(genome: TrackGenome): number {
    const timbre = resolveTimbreGenes(genome);
    const cutoff = genomeCutoffHz(genome);

    const waveFactor =
        genome.synth === 'sine' ? 1.18 :
            genome.synth === 'triangle' ? 1.12 :
                genome.synth === 'sawtooth' ? 0.85 :
                    genome.synth === 'square' ? 0.72 : 0.88;

    // Bright open filters pass more harmonic energy; very low cutoffs attenuate upper partials.
    const normCutoff = clamp(Math.log2(Math.max(180, cutoff) / 700) / 3.2, -1, 1);
    const filterFactor = normCutoff >= 0
        ? 1 / (1 + normCutoff * 0.28)
        : 1 + (-normCutoff) * 0.22;

    const resonanceFactor = 1 / (1 + Math.max(0, timbre.resonance - 2.0) * 0.038);
    const fmFactor = 1 / (1 + timbre.fmDepth * 0.20);
    const delayFactor = 1 / (1 + clamp(genome.delay, 0, 0.9) * 0.12);

    return roundTo(clamp(0.44 * waveFactor * filterFactor * resonanceFactor * fmFactor * delayFactor, 0.18, 0.72), 4);
}

/**
 * Deterministic 12-branch botanical topology derived strictly from `(seedGenome, radii, selectedBranch, slot)`.
 * - Zero `Math.random()`: a paused pointer yields an immutable shape, and switching `Original -> B -> Original`
 *   restores the exact initial silhouette.
 * - Anchored trunk roots with progressive fork splits as growth increases (`0%` -> `50%` -> `100%`).
 */
export function derivePlantTopology(
    seedGenome: TrackGenome,
    radii: readonly number[],
    selectedBranch: number,
    slot: GrowSlotId = 'original',
    candidateId?: string,
): BotanicalPlantSnapshot {
    const safeSelected = ((Math.round(selectedBranch) % 12) + 12) % 12;
    const seedKey = seedGenome.seedKey ?? seedGenome.id;

    const branches: BotanicalBranchTopology[] = Array.from({ length: 12 }, (_, idx) => {
        const growth = roundTo(clamp(radii[idx] ?? 0, 0, 1), 3);
        const evolved = evolveBranchGenome(seedGenome, idx, growth);
        const timbre = resolveTimbreGenes(evolved);
        const cutoffHz = genomeCutoffHz(evolved);

        const rng = createSeededRng(`botanical-v1|${seedKey}|${seedGenome.synth}|b:${idx}`);
        const angleRad = roundTo((idx * Math.PI * 2) / 12 - Math.PI / 2, 5);
        // Subtle organic curve anchored at root; scales smoothly with growth without moving the root
        const baseBend = (rng() - 0.5) * 0.34;
        const bendRad = roundTo(baseBend * (0.25 + 0.75 * growth), 4);
        const reachRatio = roundTo(0.18 + 0.68 * growth, 4);
        const rootWidth = roundTo(2.6 + 0.7 * growth, 2);
        const tipWidth = roundTo(Math.max(0.85, 1.7 - 0.55 * growth), 2);

        const forks: BotanicalForkSegment[] = [];
        if (growth >= 0.22) {
            const primaryScale = clamp((growth - 0.2) / 0.8, 0.12, 1);
            const spread = 0.28 + (timbre.resonance / 24) * 0.25;
            forks.push(
                {
                    depth: 1,
                    attachAt: roundTo(0.52 + rng() * 0.12, 3),
                    angleOffsetRad: roundTo(spread, 4),
                    lengthRatio: roundTo((0.14 + rng() * 0.08) * primaryScale, 4),
                    strokeWidth: roundTo(1.55, 2),
                },
                {
                    depth: 1,
                    attachAt: roundTo(0.60 + rng() * 0.12, 3),
                    angleOffsetRad: roundTo(-spread * 0.92, 4),
                    lengthRatio: roundTo((0.13 + rng() * 0.08) * primaryScale, 4),
                    strokeWidth: roundTo(1.45, 2),
                },
            );
        }
        if (growth >= 0.62) {
            const fineScale = clamp((growth - 0.6) / 0.4, 0.15, 1);
            const fineSpread = 0.36 + timbre.fmDepth * 0.26;
            forks.push(
                {
                    depth: 2,
                    attachAt: 0.78,
                    angleOffsetRad: roundTo(fineSpread, 4),
                    lengthRatio: roundTo(0.11 * fineScale, 4),
                    strokeWidth: 1.05,
                },
                {
                    depth: 2,
                    attachAt: 0.84,
                    angleOffsetRad: roundTo(-fineSpread * 0.88, 4),
                    lengthRatio: roundTo(0.10 * fineScale, 4),
                    strokeWidth: 1.0,
                },
            );
        }

        return {
            branch: idx,
            label: BRANCH_LABELS[idx],
            growth,
            active: idx === safeSelected,
            angleRad,
            bendRad,
            reachRatio,
            rootWidth,
            tipWidth,
            cutoffHz,
            forks,
        };
    });

    return {
        slot,
        candidateId: candidateId ?? seedGenome.id,
        seedKey,
        trackId: seedGenome.trackId,
        selectedBranch: safeSelected,
        branches,
    };
}

/**
 * Supplies the canonical Bass / D# (branch 3) specimen at 0%, 50%, and 100% growth
 * while holding the parent seed and the other 11 branches completely steady.
 */
export function buildBassDSharpSpecimens(seedName = 'subsoil', prompt = 'Give this bass more bite') {
    const baseSeed = seededGenome('bass', seedName, 'wild');
    const steadyRadii = Array.from({ length: 12 }, () => 0.25);
    const family0 = growCandidateFamily(baseSeed, { prompt, trackId: 'bass', requestId: 'r1', plantRevision: 7 }, steadyRadii);

    const atGrowth = (slot: GrowSlotId, growth: 0 | 0.5 | 1) => {
        const updated = updateFamilyBranchGrowth(family0, slot, 3, growth);
        const slotObj = updated.slots[slot];
        return {
            growth,
            genome: getSlotBranchGenome(updated, slot, 3),
            topology: derivePlantTopology(slotObj.seedGenome, slotObj.radii, 3, slot, slotObj.candidateId),
        };
    };

    return {
        family: family0,
        specimens: {
            original: [atGrowth('original', 0), atGrowth('original', 0.5), atGrowth('original', 1)],
            B: [atGrowth('B', 0), atGrowth('B', 0.5), atGrowth('B', 1)],
        },
    };
}

/** Canonical listening fixtures from `STUDIO_GROW_MASTER_CHECKLIST.md` ("The common listening test"). */
export const COMMON_BASS_PHRASE: ComparisonPhrase = {
    id: 'fixture-bass-riff-96',
    label: 'Bass riff · 2 bars · rest + sustain + accent',
    sourceKind: 'captured',
    trackId: 'bass',
    bpm: 96,
    lengthBeats: 8,
    events: [
        { onsetBeats: 0.0, durationBeats: 0.75, note: 'C2', velocity: 0.78 },
        // Beat 1.0 is an explicit rest
        { onsetBeats: 1.5, durationBeats: 0.50, note: 'Eb2', velocity: 0.72 },
        // Sustained note across beats 2.0..3.6
        { onsetBeats: 2.0, durationBeats: 1.60, note: 'G1', velocity: 0.80 },
        // Accented hit on beat 4.0 (bar 2 downbeat)
        { onsetBeats: 4.0, durationBeats: 0.85, note: 'C2', velocity: 1.0 },
        { onsetBeats: 5.5, durationBeats: 0.65, note: 'Bb1', velocity: 0.74 },
        { onsetBeats: 6.5, durationBeats: 1.10, note: 'Eb2', velocity: 0.86 },
    ],
};

export const COMMON_DRUM_PHRASE: ComparisonPhrase = {
    id: 'fixture-drum-kit-96',
    label: 'Drum groove · kick + snare + hats',
    sourceKind: 'captured',
    trackId: 'drums',
    targetDrumVoice: 'snare',
    bpm: 96,
    lengthBeats: 4,
    events: [
        { onsetBeats: 0.0, durationBeats: 0.35, drumVoice: 'kick', sampleToken: 'bd', velocity: 0.92 },
        { onsetBeats: 0.0, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.55 },
        { onsetBeats: 0.5, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.46 },
        { onsetBeats: 1.0, durationBeats: 0.32, drumVoice: 'snare', sampleToken: 'sd', velocity: 0.86 },
        { onsetBeats: 1.0, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.54 },
        { onsetBeats: 1.5, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.46 },
        { onsetBeats: 2.0, durationBeats: 0.35, drumVoice: 'kick', sampleToken: 'bd', velocity: 0.88 },
        { onsetBeats: 2.0, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.55 },
        { onsetBeats: 2.5, durationBeats: 0.35, drumVoice: 'kick', sampleToken: 'bd', velocity: 0.78 },
        { onsetBeats: 2.5, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.48 },
        // Accented backbeat snare on beat 3
        { onsetBeats: 3.0, durationBeats: 0.36, drumVoice: 'snare', sampleToken: 'sd:2', velocity: 1.0 },
        { onsetBeats: 3.0, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.56 },
        { onsetBeats: 3.5, durationBeats: 0.18, drumVoice: 'hat', sampleToken: 'hh', velocity: 0.50 },
    ],
};

/**
 * Computes a deterministic fingerprint of a frozen comparison phrase so QA can
 * verify that Original, A, B, and C play the exact same musical events, rests, and accents.
 */
export function computePhraseEventFingerprint(phrase: ComparisonPhrase): string {
    const serialized = JSON.stringify(phrase.events.map(e => [
        e.onsetBeats, e.durationBeats, e.note, e.drumVoice, e.sampleToken, e.sampleIndex, e.gain, e.velocity,
    ]));
    const digest = hashSeed(`${phrase.trackId}|${phrase.targetDrumVoice ?? 'all'}|${phrase.bpm}|${phrase.lengthBeats}|${serialized}`).toString(16);
    return `fp_${phrase.events.length}ev_${phrase.lengthBeats}b_${digest}`;
}

export function createReferencePhrase(
    trackId: InstrumentType,
    drumVoice?: DrumKitVoice,
    bpm = 96,
): ComparisonPhrase {
    if (trackId === 'drums') {
        const voice = drumVoice ?? 'snare';
        return {
            id: `ref-drums-${voice}`,
            label: `Reference hit (${voice})`,
            sourceKind: 'reference',
            trackId: 'drums',
            targetDrumVoice: voice,
            bpm,
            lengthBeats: 2,
            events: [
                { onsetBeats: 0, durationBeats: 0.35, drumVoice: voice, sampleToken: voice, velocity: 0.9 },
            ],
        };
    }
    const refNote = trackId === 'bass' ? 'C2' : 'C4';
    return {
        id: `ref-${trackId}-${refNote.toLowerCase()}`,
        label: `Reference note (${refNote})`,
        sourceKind: 'reference',
        trackId,
        bpm,
        lengthBeats: 2,
        events: [
            { onsetBeats: 0, durationBeats: 1.1, note: refNote, velocity: 0.85 },
        ],
    };
}

function classifyDrumToken(token: string): DrumKitVoice | null {
    const clean = token.toLowerCase().split(':')[0];
    if (/(^|_)(bd|kick|808bd)$/.test(clean)) return 'kick';
    if (/(^|_)(sd|snare|rim)$/.test(clean)) return 'snare';
    if (/(^|_)(hh|oh|ch|hat|hihat)$/.test(clean)) return 'hat';
    if (/(^|_)(cp|clap)$/.test(clean)) return 'clap';
    if (/(^|_)(lt|mt|ht|tom|perc|cb|cr|rd)$/.test(clean)) return 'perc';
    return null;
}

/**
 * Extracts a bounded, frozen `ComparisonPhrase` from a Strudel track pattern.
 * - Resolves `|` choice or `?` chance operators ONCE using `takeSeed` so all four
 *   candidates (`Original / A / B / C`) replay the exact same resolved take.
 * - Returns `null` when the pattern is empty, `'silence'`, or contains no attributable events.
 */
export function extractPhraseFromTrackPattern(
    rawPattern: string | null | undefined,
    trackId: InstrumentType,
    bpm = 96,
    options?: { takeSeed?: string; targetDrumVoice?: DrumKitVoice },
): ComparisonPhrase | null {
    const cleaned = (rawPattern ?? '').replace(/^expr:/, '').trim();
    if (!cleaned || cleaned === 'silence' || /^s\(\s*['"]~['"]\s*\)$/.test(cleaned)) {
        return null;
    }

    const rng = createSeededRng(`phrase-take-v1|${options?.takeSeed ?? 'default'}|${cleaned}`);
    const safeBpm = clamp(Number.isFinite(bpm) ? bpm : 96, 40, 220);

    if (trackId === 'drums') {
        const sMatches = Array.from(cleaned.matchAll(/\bs\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/g));
        if (sMatches.length === 0) return null;
        const events: ComparisonPhraseEvent[] = [];
        const lengthBeats = 4;

        for (const match of sMatches) {
            const body = match[2].trim();
            const rawSteps = body.split(/\s+/).filter(Boolean);
            if (rawSteps.length === 0) continue;
            const stepDur = lengthBeats / rawSteps.length;

            rawSteps.forEach((rawToken, stepIdx) => {
                let token = rawToken.replace(/^\[|\]$/g, '');
                if (token === '~' || token === '-') return;
                if (token.includes('?') && rng() < 0.5) return;
                token = token.replace(/\?/g, '');
                if (token.includes('|')) {
                    const choices = token.split('|').filter(Boolean);
                    token = choices[Math.floor(rng() * choices.length) % choices.length];
                }
                const multMatch = /^([^*]+)\*(\d+)$/.exec(token);
                const subCount = multMatch ? clamp(Number(multMatch[2]), 1, 8) : 1;
                const baseToken = multMatch ? multMatch[1] : token;
                const voice = classifyDrumToken(baseToken);
                if (!voice) return;
                const variantIdx = Number(baseToken.split(':')[1] ?? '0');
                const accent = Number.isFinite(variantIdx) && variantIdx >= 2 ? 1.0 : (stepIdx % 2 === 0 ? 0.86 : 0.66);

                for (let sub = 0; sub < subCount; sub++) {
                    events.push({
                        onsetBeats: roundTo(stepIdx * stepDur + (sub * stepDur) / subCount, 3),
                        durationBeats: roundTo(Math.min(0.4, (stepDur / subCount) * 0.85), 3),
                        drumVoice: voice,
                        sampleToken: baseToken,
                        velocity: roundTo(sub === 0 ? accent : accent * 0.78, 3),
                    });
                }
            });
        }

        if (events.length === 0) return null;
        events.sort((a, b) => a.onsetBeats - b.onsetBeats);
        return {
            id: `captured-drums-${hashSeed(cleaned).toString(36).slice(0, 6)}`,
            label: `Captured drum phrase · ${events.length} hits`,
            sourceKind: 'track-pattern',
            trackId: 'drums',
            targetDrumVoice: options?.targetDrumVoice,
            bpm: safeBpm,
            lengthBeats,
            events,
        };
    }

    const noteMatch = /\bnote\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/.exec(cleaned);
    if (!noteMatch) return null;
    const rawBody = noteMatch[2].trim();
    if (!rawBody) return null;

    // Resolve `<a b>` alternation or `a|b` choice deterministically once per take
    const normalizedBody = rawBody.replace(/<([^>]+)>/g, (_, inner: string) => {
        const opts = inner.trim().split(/\s+/).filter(Boolean);
        return opts[Math.floor(rng() * opts.length) % opts.length] ?? '~';
    });
    const tokens = normalizedBody.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;

    const lengthBeats = tokens.length > 4 ? 8 : 4;
    const stepBeats = lengthBeats / tokens.length;
    const events: ComparisonPhraseEvent[] = [];

    for (let i = 0; i < tokens.length; i++) {
        let tok = tokens[i];
        if (tok === '~' || tok === '-') continue;
        if (tok.includes('?')) {
            if (rng() < 0.45) continue;
            tok = tok.replace(/\?/g, '');
        }
        if (tok.includes('|')) {
            const alts = tok.split('|').filter(Boolean);
            tok = alts[Math.floor(rng() * alts.length) % alts.length];
        }
        const multMatch = /^([a-gA-G][#bB]?-?\d)\*(\d+)$/.exec(tok);
        if (multMatch) {
            const pitch = multMatch[1].toUpperCase();
            const count = clamp(Number(multMatch[2]), 1, 8);
            for (let c = 0; c < count; c++) {
                events.push({
                    onsetBeats: roundTo(i * stepBeats + (c * stepBeats) / count, 3),
                    durationBeats: roundTo((stepBeats / count) * 0.82, 3),
                    note: pitch,
                    velocity: c === 0 ? 0.92 : 0.72,
                });
            }
            continue;
        }
        const holdMatch = /^([a-gA-G][#bB]?-?\d)(?:@(\d+(?:\.\d+)?))?(!)?$/.exec(tok);
        if (!holdMatch) continue;
        const pitch = holdMatch[1].toUpperCase();
        const weight = holdMatch[2] ? clamp(Number(holdMatch[2]), 0.25, 4) : 1;
        const accented = Boolean(holdMatch[3]) || i === 0 || i === Math.floor(tokens.length / 2);
        events.push({
            onsetBeats: roundTo(i * stepBeats, 3),
            durationBeats: roundTo(stepBeats * weight * 0.88, 3),
            note: pitch,
            velocity: accented ? 0.96 : 0.74,
        });
    }

    if (events.length === 0) return null;
    return {
        id: `captured-${trackId}-${hashSeed(cleaned).toString(36).slice(0, 6)}`,
        label: `Captured ${trackId} phrase · ${events.length} notes`,
        sourceKind: 'track-pattern',
        trackId,
        bpm: safeBpm,
        lengthBeats,
        events,
    };
}

/** Extracts ONLY timbre parameters (never notes/rhythm) for Task 09 sound-only Apply. */
export function extractTimbreDescriptor(
    genome: TrackGenome,
    slot: GrowSlotId,
    branch: number,
    growth: number,
    candidateId?: string,
): GardenTimbreDescriptor {
    const timbre = resolveTimbreGenes(genome);
    return {
        candidateId: candidateId ?? genome.id,
        ...(genome.controls ? { controls: { ...genome.controls } } : {}),
        slot,
        seedKey: genome.seedKey ?? genome.id,
        branch: ((Math.round(branch) % 12) + 12) % 12,
        growth: roundTo(clamp(growth, 0, 1), 3),
        synth: genome.synth,
        vowel: genome.vowel,
        cutoffHz: genomeCutoffHz(genome),
        lpf: genome.lpf,
        resonance: roundTo(timbre.resonance, 2),
        attack: roundTo(timbre.attack, 4),
        decay: roundTo(timbre.decay, 3),
        room: roundTo(genome.room, 2),
        delay: roundTo(genome.delay, 2),
        spice: roundTo(genome.spice, 3),
        fmDepth: roundTo(timbre.fmDepth, 3),
        fmRatio: timbre.fmRatio,
        detune: roundTo(timbre.detune, 2),
    };
}

function upsertChainCall(expr: string, method: string, formattedArg: string): string {
    const re = new RegExp(`\\.${method}\\(\\s*[^()]*\\)`, 'g');
    if (re.test(expr)) {
        return expr.replace(re, `.${method}(${formattedArg})`);
    }
    return `${expr}.${method}(${formattedArg})`;
}

function splitTopLevelStackArgs(inner: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let quote: string | null = null;
    let start = 0;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (quote) {
            if (ch === '\\') { i++; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
        else if (ch === ',' && depth === 0) {
            parts.push(inner.slice(start, i).trim());
            start = i + 1;
        }
    }
    const tail = inner.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
}

function layerMatchesDrumVoice(layerSource: string, targetVoice: DrumKitVoice): boolean {
    const sMatch = /\bs\(\s*(?:m\(\s*)?(['"])([^'"]+)\1/.exec(layerSource);
    if (!sMatch) return false;
    const tokens = sMatch[2].split(/\s+/).map(t => t.replace(/[~*\[\]<>?]/g, '')).filter(Boolean);
    return tokens.some(tok => classifyDrumToken(tok) === targetVoice);
}

/**
 * Task 09: Surgical timbre-only Strudel pattern editor.
 * - Verifies `expectedTrackPattern` first and returns `stale` if the track changed.
 * - Preserves every pitch, timing, duration, rest, accent, `.gain(...)`, `.slow(...)`,
 *   chance combinator (`.sometimes(...)`, `?`, `|`), and unrelated drum voices in `stack(...)`.
 * - Never overwrites a hand-written or unparseable source with `genomeToPattern`; returns
 *   `unsafe_source` with a separate `reviewDraft` when no safe timbre edit point exists.
 */
export function applyTimbreToTrackPattern(
    currentPattern: string,
    request: GardenApplySoundRequest,
): GardenApplySoundResult {
    if (
        request.expectedTrackPattern !== undefined &&
        currentPattern !== request.expectedTrackPattern
    ) {
        return {
            status: 'stale',
            message: 'Track changed. Grow again.',
        };
    }

    const hasExprPrefix = currentPattern.trimStart().startsWith('expr:');
    const body = currentPattern.replace(/^expr:/, '').trim();

    if (!body || body === 'silence') {
        return {
            status: 'unsafe_source',
            reviewDraft: request.reviewableFallbackDraft,
            message: 'Track has no editable pattern yet. Candidate kept; reviewable draft ready.',
        };
    }

    const { timbre } = request;
    if (timbre.controls) {
        const target = {trackId: request.trackId, drumVoice: request.targetSampleToken};
        const sound = {synth:timbre.synth, cutoffHz:timbre.cutoffHz, resonance:timbre.resonance, attack:timbre.attack,
            decay:timbre.decay, controls:timbre.controls, controlPoint:{seed:timbre.seedKey, branch:timbre.branch, growth:timbre.growth}};
        const edited = editGardenSound(currentPattern, target, sound);
        if (edited.status === 'edited') return {status:'applied', nextPattern:edited.source,
            message:`Applied ${timbre.slot} sound to ${target.drumVoice ?? target.trackId}.`};
        const review = buildGardenSoundReview(target, sound);
        return {status:'unsafe_source', reviewDraft:review.status === 'edited' ? review.source : request.reviewableFallbackDraft,
            message:edited.reason};
    }
    const cutoff = Math.round(clamp(timbre.cutoffHz, 160, 12000));
    const q = clamp(timbre.resonance, 0.7, 12).toFixed(1);
    const att = clamp(timbre.attack, 0.002, 0.25).toFixed(3);
    const dec = clamp(timbre.decay, 0.06, 1.4).toFixed(2);

    // Targeted single drum-voice edit inside a multi-voice `stack(...)`
    if (request.trackId === 'drums' && request.drumVoice) {
        const stackMatch = /^stack\(([\s\S]*)\)$/.exec(body);
        if (stackMatch) {
            const layers = splitTopLevelStackArgs(stackMatch[1]);
            let matchedCount = 0;
            const updatedLayers = layers.map(layer => {
                if (!layerMatchesDrumVoice(layer, request.drumVoice!)) {
                    return layer; // Preserve kick/hat/other kit pieces character-for-character!
                }
                matchedCount++;
                let next = layer;
                next = upsertChainCall(next, 'lpf', String(cutoff));
                next = upsertChainCall(next, 'decay', dec);
                if (timbre.room > 0.08) {
                    next = upsertChainCall(next, 'room', clamp(timbre.room, 0, 0.85).toFixed(2));
                }
                return next;
            });
            if (matchedCount > 0) {
                const rebuilt = `stack(${updatedLayers.join(', ')})`;
                return {
                    status: 'applied',
                    nextPattern: hasExprPrefix ? `expr:${rebuilt}` : rebuilt,
                    message: `Applied ${timbre.slot === 'original' ? 'Original' : timbre.slot} timbre to ${request.drumVoice} only.`,
                };
            }
        }
        if (layerMatchesDrumVoice(body, request.drumVoice)) {
            let next = body;
            next = upsertChainCall(next, 'lpf', String(cutoff));
            next = upsertChainCall(next, 'decay', dec);
            return {
                status: 'applied',
                nextPattern: hasExprPrefix ? `expr:${next}` : next,
                message: `Applied ${timbre.slot === 'original' ? 'Original' : timbre.slot} timbre to ${request.drumVoice}.`,
            };
        }
        return {
            status: 'unsafe_source',
            reviewDraft: request.reviewableFallbackDraft,
            message: `Could not isolate ${request.drumVoice} safely in current drum code. Candidate kept; reviewable draft ready.`,
        };
    }

    // Melodic / single-chain `note(...)` or `n(...)` pattern with `.s("...")`
    const hasNoteRoot = /\b(?:note|n)\s*\(/.test(body);
    const sCallRe = /\.s\(\s*(['"])([^'"]+)\1\s*\)/g;
    const sMatches = Array.from(body.matchAll(sCallRe));

    // Reject multi-layer melodic `stack(...)` with ambiguous `.s(...)` voices unless safe single chain
    if (!hasNoteRoot || sMatches.length !== 1 || /^stack\s*\(/.test(body)) {
        return {
            status: 'unsafe_source',
            reviewDraft: request.reviewableFallbackDraft,
            message: 'Could not isolate timbre safely without risking live structure. Candidate kept; reviewable draft ready.',
        };
    }

    let patched = body.replace(sCallRe, `.s("${timbre.synth}")`);
    patched = upsertChainCall(patched, 'att', att);
    patched = upsertChainCall(patched, 'decay', dec);
    patched = upsertChainCall(patched, 'lpf', String(cutoff));
    patched = upsertChainCall(patched, 'resonance', q);
    if (request.trackId === 'voice' || /\.vowel\(/.test(patched)) {
        patched = upsertChainCall(patched, 'vowel', `"${timbre.vowel}"`);
    }
    if (timbre.room > 0.08 || /\.room\(/.test(patched)) {
        patched = upsertChainCall(patched, 'room', clamp(timbre.room, 0, 0.9).toFixed(2));
    }
    if (timbre.delay > 0.08 || /\.delay\(/.test(patched)) {
        patched = upsertChainCall(patched, 'delay', clamp(timbre.delay, 0, 0.85).toFixed(2));
    }

    return {
        status: 'applied',
        nextPattern: hasExprPrefix ? `expr:${patched}` : patched,
        message: `Applied ${timbre.slot === 'original' ? 'Original' : timbre.slot} sound to ${request.trackId} (notes preserved).`,
    };
}

export function classifyDrumSampleToken(token?: string | null): DrumKitVoice | undefined {
    if (!token) return undefined;
    return classifyDrumToken(token) ?? 'perc';
}

export function midiNumberToNoteName(midi: number): string {
    const safe = clamp(Math.round(midi), 12, 108);
    const name = BRANCH_LABELS[((safe % 12) + 12) % 12];
    const octave = Math.floor(safe / 12) - 1;
    return `${name}${octave}`;
}

/**
 * Converts a `GrowCandidateSlot` (optionally evolved at `branch`) into Codex's strict
 * `GardenCandidate` (`{ id, timbre: { synth, cutoffHz, resonance, attack, decay } }`).
 */
export function toStudioGardenCandidate(
    slotData: GrowCandidateSlot,
    branch = 0,
    controls = slotData.seedGenome.controls,
): GardenCandidate {
    const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
    const growth = slotData.radii[safeBranch] ?? 0;
    const active = evolveBranchGenome(slotData.seedGenome, safeBranch, growth);
    return {id: slotData.candidateId, timbre: gardenTimbreForGenome(active, controls, safeBranch, growth)};
}

export function gardenTimbreForGenome(active: TrackGenome, controls = active.controls, branch = 0, growth = 0): GardenCandidate['timbre'] {
    const timbre = resolveTimbreGenes(active);
    const validSynths = new Set(['sine', 'triangle', 'sawtooth', 'square', 'supersaw', 'pink', 'white', 'brown']);
    const synth = validSynths.has(active.synth) ? active.synth : 'sawtooth';
    return {
        synth,
        ...(controls ? { controls: { ...controls }, controlPoint: { seed: active.seedKey ?? active.id, branch, growth } } : {}),
        cutoffHz: clamp(genomeCutoffHz(active), 20, 20000),
        resonance: roundTo(clamp(timbre.resonance, 0, 32), 2),
        attack: roundTo(clamp(timbre.attack, 0, 10), 4),
        decay: roundTo(clamp(timbre.decay, 0, 10), 3),
    };
}

/**
 * Converts Codex's cycle-based `GardenPhrase` into a beat-indexed `ComparisonPhrase`
 * while preserving every silent gap, note/MIDI pitch, sample ID, duration, and velocity.
 */
export function fromStudioGardenPhrase(
    phrase: GardenPhrase,
    targetSampleToken?: string,
): ComparisonPhrase {
    const cycles = Math.max(0.25, Number.isFinite(phrase.cycles) && phrase.cycles > 0 ? phrase.cycles : 1);
    const lengthBeats = roundTo(cycles * 4, 3);
    const safeBpm = clamp(Number.isFinite(phrase.bpm) ? phrase.bpm : 120, 40, 240);
    const targetDrumVoice = classifyDrumSampleToken(targetSampleToken);

    const events: ComparisonPhraseEvent[] = phrase.events.map(ev => {
        const noteStr =
            typeof ev.note === 'number'
                ? midiNumberToNoteName(ev.note)
                : typeof ev.note === 'string' && ev.note.trim()
                    ? ev.note.trim()
                    : undefined;
        const rawSound = ev.sound?.trim() || undefined;
        const drumVoice = phrase.trackId === 'drums'
            ? (classifyDrumSampleToken(rawSound) ?? 'snare')
            : undefined;
        return {
            onsetBeats: ev.onset * 4,
            durationBeats: ev.duration * 4,
            note: noteStr,
            drumVoice,
            sampleToken: rawSound,
            sampleIndex: ev.sampleIndex,
            controls: ev.controls,
            gain: ev.gain,
            velocity: ev.velocity,
        };
    });

    const bars = Math.max(1, Math.round(cycles));
    const sourceText = phrase.source === 'capture' ? 'Captured phrase' : 'Track phrase';
    return {
        id: `studio-${phrase.source}-${phrase.trackId}-${events.length}-${Math.round(safeBpm)}`,
        label: `${sourceText} · ${bars} ${bars === 1 ? 'bar' : 'bars'} · ${Math.round(safeBpm)} BPM`,
        sourceKind: phrase.source === 'capture' ? 'captured' : 'track-pattern',
        trackId: phrase.trackId,
        targetDrumVoice,
        targetSampleToken: targetSampleToken || undefined,
        bpm: safeBpm,
        lengthBeats,
        events,
    };
}

/** Helper building a full `GardenApplySoundRequest` from a family slot + branch. */
export function buildApplySoundRequest(
    family: GrowCandidateFamily,
    slot: GrowSlotId,
    branch: number,
    expectedTrackPattern?: string,
): GardenApplySoundRequest {
    const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
    const slotData = family.slots[slot];
    const growth = slotData.radii[safeBranch] ?? 0;
    const activeGenome = evolveBranchGenome(slotData.seedGenome, safeBranch, growth);
    return {
        trackId: family.trackId,
        drumVoice: family.drumVoice,
        expectedTrackPattern,
        plantRevision: family.plantRevision,
        timbre: extractTimbreDescriptor(activeGenome, slot, safeBranch, growth, slotData.candidateId),
        reviewableFallbackDraft: genomeToPattern(activeGenome),
    };
}
