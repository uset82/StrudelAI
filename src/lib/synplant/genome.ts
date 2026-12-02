import { InstrumentType } from '@/types/sonic';
import type { GardenPatchControls } from './gardenPatchControls';
import {
    DEPTH_DRUM_KITS,
    DRUM_KIT_IDS,
    buildDrumKitStrudelExpression,
    getDrumGroove,
    getDrumKit,
    isDrumKitId,
    type DrumKitId,
} from '@/lib/audio/githubDrumCatalog';

export interface TrackGenome {
    id: string;
    /** Stable seed identifier used to derive deterministic branch evolution. */
    seedKey?: string;
    controls?: GardenPatchControls;
    trackId: InstrumentType;
    notes: string;   // mini-notation body (no expr: prefix)
    synth: string;   // Strudel synth or noise type
    vowel: string;   // vowel/formant string
    /** Curated real drum machine / CC0 acoustic percussion kit ID (drums track). */
    drumKit?: DrumKitId;
    /** Groove archetype index within DRUM_GROOVE_TEMPLATES[drumDepth] (0..8). */
    drumGroove?: number;
    /** Mutation depth tier used for drum groove complexity. */
    drumDepth?: MutationDepth;
    /** Round-robin sample take offset for kit variety (0..3). */
    drumTake?: number;
    fx?: GenomeFx[]; // enabled effect tags
    slow: number;    // time stretch
    gain: number;    // amplitude
    room: number;    // reverb amount
    delay: number;   // delay amount
    lpf: number;     // 0..1 low-pass damping (0 = open/bright, 1 = dark)
    density: number; // rhythmic density hint
    spice: number;   // extra harmonic / modulation intensity (0..1)
    /** Optional fine timbre genes derived deterministically when omitted. */
    attack?: number;    // seconds (0.002..0.4)
    decay?: number;     // seconds (0.05..2.0)
    resonance?: number; // filter Q (0.5..16)
    detune?: number;    // cents (0..35)
    fmDepth?: number;   // 0..1 FM harmonic modulation depth
    fmRatio?: number;   // 0.5..6 FM modulator ratio
}

export type MutationDepth = 'gentle' | 'wild' | 'chaos';
export type GenomeFx = 'filter' | 'reverb' | 'delay' | 'neuro';

const VOWELS = ['a', 'e', 'i', 'o', 'u'] as const;

const DEFAULT_FX: Record<InstrumentType, GenomeFx[]> = {
    drums: ['filter', 'reverb', 'delay'],
    bass: ['filter', 'reverb'],
    melody: ['filter', 'reverb', 'delay'],
    voice: ['filter', 'reverb', 'delay', 'neuro'],
    fx: ['filter', 'reverb', 'delay', 'neuro'],
};

export function defaultFx(trackId: InstrumentType): GenomeFx[] {
    return DEFAULT_FX[trackId] ?? ['filter', 'reverb'];
}

function normalizeFx(trackId: InstrumentType, fx?: GenomeFx[]): GenomeFx[] {
    if (!fx || fx.length === 0) return defaultFx(trackId);
    const valid = fx.filter((f): f is GenomeFx => f === 'filter' || f === 'reverb' || f === 'delay' || f === 'neuro');
    return valid.length > 0 ? Array.from(new Set(valid)) : defaultFx(trackId);
}

const SYNTHS: Record<InstrumentType, string[]> = {
    drums: ['square', 'pink', 'triangle'],
    bass: ['triangle', 'sawtooth', 'square'],
    melody: ['sawtooth', 'square', 'sine', 'triangle'],
    voice: ['sawtooth', 'sine', 'triangle'],
    fx: ['sine', 'pink', 'sawtooth'],
};

const NOTE_POOLS: Record<InstrumentType, string[]> = {
    drums: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'g1', 'g2'],
    bass: ['c1', 'c2', 'eb1', 'eb2', 'g1', 'g2', 'bb1', 'bb2'],
    melody: ['c4', 'd4', 'eb4', 'f4', 'g4', 'bb4', 'c5', 'd5', 'eb5', 'g5'],
    voice: ['c4', 'eb4', 'f4', 'g4', 'bb4', 'c5', 'd5', 'eb5', 'f5', 'g5'],
    fx: ['c5', 'eb5', 'g5', 'bb5', 'c6', 'eb6', 'g6'],
};

const DENSITIES = [1, 2, 3, 4, 6, 8, 12, 16];
const FM_RATIOS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

export const FINE_SENSITIVITY_RATIO = 0.25;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const roundTo = (v: number, places = 4) => {
    const f = 10 ** places;
    return Math.round(v * f) / f;
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rand = (min = 0, max = 1) => min + Math.random() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
const choice = <T,>(arr: readonly T[]) => arr[randInt(0, arr.length - 1)];

/** Stable 32-bit FNV-1a hash shared across Node and browsers. */
export function hashSeed(input: string): number {
    let state = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        state = Math.imul(state ^ input.charCodeAt(i), 0x01000193);
    }
    return state >>> 0;
}

/** Deterministic PRNG returning floats in [0, 1). Identical in Node and browsers. */
export function createSeededRng(key: string): () => number {
    let state = hashSeed(key) || 0x85ebca6b;
    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 0x100000000;
    };
}

export function normalizeSeedKey(raw: string, fallback = 'subsoil'): string {
    const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    return cleaned || fallback;
}

function sanitizeVowel(v: string) {
    const token = v.toLowerCase().trim();
    if ((VOWELS as readonly string[]).includes(token)) return token;
    const match = token.match(/[aeiou]/);
    return match ? match[0] : 'a';
}

function makeId() {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
        return crypto.randomUUID();
    }
    return `seed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function escapeMini(src: string) {
    return src.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function deterministicNotes(trackId: InstrumentType, rng: () => number, density?: number): string {
    const pool = NOTE_POOLS[trackId];
    const pickFrom = <T,>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length) % arr.length];
    const steps = 4 + Math.floor(rng() * 5);
    const chordChance = trackId === 'melody' || trackId === 'voice' ? 0.25 : 0.08;
    const restChance = trackId === 'drums' ? 0.15 : 0.22;

    const tokens: string[] = [];
    for (let i = 0; i < steps; i++) {
        if (i === 0) {
            tokens.push(pool[0]);
            continue;
        }
        if (rng() < restChance) {
            tokens.push('~');
            continue;
        }
        if (rng() < chordChance) {
            const chordSize = 2 + Math.floor(rng() * 2);
            const chordNotes = Array.from({ length: chordSize }, () => pickFrom(pool));
            tokens.push(`<${chordNotes.join(' ')}>`);
        } else {
            tokens.push(pickFrom(pool));
        }
    }

    const dens = density ?? pickFrom(DENSITIES);
    if (dens > 1 && dens <= 8 && tokens[0] !== '~') {
        tokens[0] = `${tokens[0]}*${dens}`;
    }

    return tokens.join(' ');
}

function randomNotes(trackId: InstrumentType, density?: number) {
    return deterministicNotes(trackId, Math.random, density);
}

export function resolveTimbreGenes(genome: TrackGenome) {
    const defaultAttack =
        genome.trackId === 'drums' ? 0.003 :
            genome.trackId === 'bass' ? 0.008 :
                genome.trackId === 'melody' ? 0.014 :
                    genome.trackId === 'voice' ? 0.055 : 0.085;
    const defaultDecay =
        genome.trackId === 'drums' ? 0.12 :
            genome.trackId === 'bass' ? 0.24 :
                genome.trackId === 'melody' ? 0.30 :
                    genome.trackId === 'voice' ? 0.45 : 0.55;
    return {
        attack: clamp(genome.attack ?? defaultAttack, 0.002, 0.4),
        decay: clamp(genome.decay ?? defaultDecay, 0.05, 2.0),
        resonance: clamp(genome.resonance ?? (1.2 + genome.spice * 5.5), 0.5, 16),
        detune: clamp(genome.detune ?? (2 + genome.spice * 14), 0, 35),
        fmDepth: clamp(genome.fmDepth ?? (0.04 + genome.spice * 0.35), 0, 1),
        fmRatio: clamp(genome.fmRatio ?? (genome.trackId === 'bass' ? 1 : 2), 0.5, 6),
    };
}

/** Deterministic parent seed constructor for reproducible Garden workflows and QA. */
export function seededGenome(trackId: InstrumentType, seedKey: string, depth: MutationDepth = 'wild'): TrackGenome {
    const normalized = normalizeSeedKey(seedKey);
    const rng = createSeededRng(`synplant-seed-v2|${trackId}|${normalized}|${depth}`);
    const pickFrom = <T,>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length) % arr.length];
    const range = (min: number, max: number) => min + rng() * (max - min);

    const density = pickFrom([1, 2, 3, 4, 6, 8]);
    const spice = depth === 'gentle' ? range(0.08, 0.26) : depth === 'wild' ? range(0.22, 0.52) : range(0.45, 0.72);
    const lpf = trackId === 'bass' ? range(0.55, 0.78) : range(0.35, 0.68);
    const attack = trackId === 'bass' ? range(0.004, 0.015) : trackId === 'drums' ? 0.003 : range(0.01, 0.06);
    const decay = trackId === 'bass' ? range(0.16, 0.34) : trackId === 'drums' ? 0.11 : range(0.22, 0.55);

    const drumPairIdx = trackId === 'drums' ? hashSeed(`drum-pair|${normalized}|${depth}`) % 9 : 0;
    const drumKit = trackId === 'drums'
        ? DEPTH_DRUM_KITS[depth][drumPairIdx % DEPTH_DRUM_KITS[depth].length]
        : undefined;
    const drumGroove = trackId === 'drums' ? drumPairIdx : undefined;
    const drumTake = trackId === 'drums' ? hashSeed(`take|${normalized}`) % 3 : undefined;
    const groovePreview = trackId === 'drums' ? getDrumGroove(depth, drumGroove ?? 0).preview : undefined;

    return {
        id: `seed_${trackId}_${normalized}_${depth}`,
        seedKey: normalized,
        trackId,
        notes: groovePreview ?? deterministicNotes(trackId, rng, density),
        synth: pickFrom(SYNTHS[trackId]),
        vowel: sanitizeVowel(pickFrom(VOWELS)),
        ...(drumKit ? { drumKit, drumGroove, drumDepth: depth, drumTake } : {}),
        fx: defaultFx(trackId),
        slow: trackId === 'drums' ? 1 : roundTo(pickFrom([0.5, 1, 2, 4]) * range(0.85, 1.15), 3),
        gain: roundTo(range(0.65, 0.92), 3),
        room: roundTo(range(0.08, 0.42), 3),
        delay: roundTo(range(0.04, 0.32), 3),
        lpf: roundTo(lpf, 3),
        density,
        spice: roundTo(spice, 3),
        attack: roundTo(attack, 4),
        decay: roundTo(decay, 3),
        resonance: roundTo(range(1.0, 3.2), 3),
        detune: roundTo(range(1.5, 7.5), 2),
        fmDepth: roundTo(range(0.03, 0.16), 3),
        fmRatio: pickFrom([1, 1.5, 2, 3]),
    };
}

export function randomGenome(trackId: InstrumentType, depth: MutationDepth = 'wild'): TrackGenome {
    const density = choice(DENSITIES);
    const spice = depth === 'gentle' ? rand(0.05, 0.28) : depth === 'wild' ? rand(0.18, 0.55) : rand(0.45, 0.8);
    const id = makeId();

    return {
        id,
        seedKey: id.slice(0, 16),
        trackId,
        notes: randomNotes(trackId, density),
        synth: choice(SYNTHS[trackId]),
        vowel: sanitizeVowel(choice(VOWELS)),
        fx: defaultFx(trackId),
        slow: roundTo(choice([0.5, 1, 2, 4]) * rand(0.85, 1.2), 3),
        gain: roundTo(clamp(rand(0.4, 0.85) + spice * 0.2, 0.2, 1.2), 3),
        room: roundTo(clamp(rand(0.08, 0.45) + spice * 0.2, 0, 0.9), 3),
        delay: roundTo(clamp(rand(0.02, 0.35) + spice * 0.18, 0, 0.85), 3),
        lpf: roundTo(clamp(rand(0.25, 0.78), 0.05, 0.92), 3),
        density,
        spice: roundTo(spice, 3),
        attack: roundTo(trackId === 'bass' ? rand(0.004, 0.018) : trackId === 'drums' ? 0.003 : rand(0.01, 0.07), 4),
        decay: roundTo(trackId === 'bass' ? rand(0.16, 0.38) : rand(0.18, 0.55), 3),
        resonance: roundTo(rand(1.0, 3.5), 3),
        detune: roundTo(rand(1.5, 8.0), 2),
        fmDepth: roundTo(rand(0.03, 0.18), 3),
        fmRatio: choice([1, 1.5, 2, 3]),
    };
}

export function mutateGenome(parent: TrackGenome, depth: MutationDepth = 'wild', deterministicKey?: string): TrackGenome {
    const rng = deterministicKey ? createSeededRng(deterministicKey) : Math.random;
    const rngRange = (min: number, max: number) => min + rng() * (max - min);
    const rngPick = <T,>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length) % arr.length];
    const rngJitter = (v: number, amt: number, min: number, max: number) => clamp(v + rngRange(-amt, amt), min, max);

    const d = depth === 'gentle' ? 0.12 : depth === 'wild' ? 0.35 : 0.72;
    const spice = roundTo(clamp(rngJitter(parent.spice, d, 0.02, 0.98), 0, 1), 3);
    const timbre = resolveTimbreGenes(parent);

    const regenNotes = rng() < d * 0.75;
    const regenSynth = rng() < d * 0.5;
    const regenVowel = parent.trackId === 'voice' || parent.trackId === 'fx'
        ? rng() < d * 0.8
        : rng() < d * 0.35;

    const density = rng() < d * 0.5 ? rngPick(DENSITIES) : parent.density;
    const id = deterministicKey ? `mut_${hashSeed(deterministicKey).toString(36)}` : makeId();

    if (parent.trackId === 'drums') {
        const kitPool = DEPTH_DRUM_KITS[depth];
        const variantSeed = deterministicKey ? hashSeed(deterministicKey) : Math.floor(rng() * 0xffffffff);
        const drumKit = kitPool[variantSeed % kitPool.length] ?? DRUM_KIT_IDS[variantSeed % DRUM_KIT_IDS.length];
        const drumGroove = Math.floor(rng() * 9) % 9;
        const drumTake = (variantSeed >>> 4) % 3;
        const groove = getDrumGroove(depth, drumGroove);
        return {
            ...parent,
            id,
            seedKey: parent.seedKey ?? parent.id,
            drumKit,
            drumGroove,
            drumDepth: depth,
            drumTake,
            notes: groove.preview,
            synth: rngPick(SYNTHS.drums),
            vowel: sanitizeVowel(rngPick(VOWELS)),
            slow: 1,
            gain: roundTo(rngJitter(Math.max(0.75, parent.gain), d * 0.18, 0.65, 1.1), 3),
            room: roundTo(clamp(depth === 'gentle' ? rngRange(0.04, 0.22) : depth === 'wild' ? rngRange(0.10, 0.36) : rngRange(0.18, 0.52), 0, 0.9), 3),
            delay: roundTo(clamp(depth === 'gentle' ? rngRange(0, 0.08) : depth === 'wild' ? rngRange(0.02, 0.16) : rngRange(0.06, 0.30), 0, 0.7), 3),
            lpf: roundTo(clamp(depth === 'gentle' ? rngRange(0.10, 0.35) : depth === 'wild' ? rngRange(0.04, 0.32) : rngRange(0.02, 0.42), 0.02, 0.85), 3),
            density,
            spice,
            attack: roundTo(rngJitter(timbre.attack, 0.002, 0.002, 0.012), 4),
            decay: roundTo(rngJitter(timbre.decay, d * 0.18, 0.06, 0.75), 3),
            resonance: roundTo(rngJitter(timbre.resonance, d * 4, 0.8, 10), 3),
            detune: roundTo(rngJitter(timbre.detune, d * 10, 0, 28), 2),
            fmDepth: roundTo(rngJitter(timbre.fmDepth, d * 0.35, 0, 0.85), 3),
            fmRatio: rngPick(FM_RATIOS),
        };
    }

    return {
        ...parent,
        id,
        seedKey: parent.seedKey ?? parent.id,
        notes: regenNotes ? deterministicNotes(parent.trackId, rng, density) : parent.notes,
        synth: regenSynth ? rngPick(SYNTHS[parent.trackId]) : parent.synth,
        vowel: regenVowel ? sanitizeVowel(rngPick(VOWELS)) : sanitizeVowel(parent.vowel),
        slow: roundTo(rngJitter(parent.slow, d * 1.8, 0.25, 8), 3),
        gain: roundTo(rngJitter(parent.gain, d * 0.35, 0.25, 1.25), 3),
        room: roundTo(rngJitter(parent.room, d * 0.55, 0, 0.95), 3),
        delay: roundTo(rngJitter(parent.delay, d * 0.5, 0, 0.85), 3),
        lpf: roundTo(rngJitter(parent.lpf, d * 0.75, 0.02, 0.95), 3),
        density,
        spice,
        attack: roundTo(rngJitter(timbre.attack, d * 0.04, 0.002, 0.35), 4),
        decay: roundTo(rngJitter(timbre.decay, d * 0.25, 0.06, 1.5), 3),
        resonance: roundTo(rngJitter(timbre.resonance, d * 5, 0.6, 14), 3),
        detune: roundTo(rngJitter(timbre.detune, d * 12, 0, 32), 2),
        fmDepth: roundTo(rngJitter(timbre.fmDepth, d * 0.45, 0, 0.95), 3),
        fmRatio: rng() < d * 0.5 ? rngPick(FM_RATIOS) : timbre.fmRatio,
    };
}

/**
 * Deterministic continuous branch evolution derived purely from (parent, branch, growth).
 * - At growth === 0: restores the exact parent seed parameters.
 * - Returning to the same (branch, growth) always yields identical parameters.
 * - Across 0 -> 0.25 -> 0.5 -> 1, filter cutoff, harmonic FM, resonance, detune and
 *   waveform evolve smoothly and audibly on a held note.
 */
export function evolveBranchGenome(parent: TrackGenome, branch: number, growth: number): TrackGenome {
    const safeBranch = ((Math.round(branch) % 12) + 12) % 12;
    const g = roundTo(clamp(Number.isFinite(growth) ? growth : 0, 0, 1), 3);

    // Exact identity at zero growth: returning to 0 restores the seed verbatim.
    if (g <= 0) {
        return { ...parent, fx: parent.fx ? [...parent.fx] : undefined };
    }

    const baseKey = parent.seedKey ?? parent.id;
    const branchKey = `synplant-branch-v2|${baseKey}|${parent.trackId}|${parent.synth}|${parent.notes}|b:${safeBranch}`;
    const rng = createSeededRng(branchKey);
    const range = (min: number, max: number) => min + rng() * (max - min);
    const pickFrom = <T,>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length) % arr.length];

    const timbre = resolveTimbreGenes(parent);
    const synths = SYNTHS[parent.trackId];
    const altSynths = synths.filter(s => s !== parent.synth);
    const outerSynth = altSynths.length > 0 ? pickFrom(altSynths) : parent.synth;
    const midVowel = sanitizeVowel(pickFrom(VOWELS.filter(v => v !== parent.vowel)));
    const outerDensity = pickFrom([2, 3, 4, 6, 8]);
    const midNotes = deterministicNotes(parent.trackId, createSeededRng(`${branchKey}|mid`), parent.density);
    const outerNotes = deterministicNotes(parent.trackId, createSeededRng(`${branchKey}|outer`), outerDensity);

    // Guarantee a clearly audible filter sweep away from the seed along every branch.
    const pushBright = parent.lpf > 0.45 ? true : parent.lpf < 0.25 ? false : (safeBranch % 2 === 0);
    const targetLpf = pushBright
        ? clamp(range(0.02, Math.max(0.08, parent.lpf - 0.42)), 0.02, 0.92)
        : clamp(range(Math.min(0.84, parent.lpf + 0.38), 0.92), 0.08, 0.94);

    // Distinct harmonic/FM/resonance/detune endpoint per branch so every branch sounds unique.
    const targetSpice = clamp(parent.spice < 0.55 ? range(0.76, 0.98) : range(0.06, 0.24), 0.04, 0.98);
    const targetFmDepth = clamp(range(0.38, 0.92), 0.25, 0.95);
    const targetFmRatio = pickFrom(FM_RATIOS.filter(r => r !== timbre.fmRatio));
    const targetResonance = clamp(range(5.2, 13.5), 4.0, 14.5);
    const targetDetune = clamp(range(12, 32), 8, 34);
    const targetRoom = clamp(range(0.15, 0.85), 0, 0.92);
    const targetDelay = clamp(range(0.08, 0.72), 0, 0.85);
    const targetSlow = clamp(range(0.5, 4.5), 0.35, 6);
    const targetGain = clamp(parent.gain + range(-0.12, 0.16), 0.35, 1.15);
    const targetAttack = clamp(timbre.attack * range(0.45, 2.6), 0.002, 0.25);
    const targetDecay = clamp(timbre.decay * range(0.55, 2.2), 0.07, 1.4);

    // Smooth perceptual curve for continuous parameters while keeping 0.25 / 0.5 / 1.0 distinct
    const curve = Math.pow(g, 0.92);
    const fmRatio = g < 0.4 ? timbre.fmRatio : targetFmRatio;
    const synth = g >= 0.72 ? outerSynth : parent.synth;
    const vowel = g >= 0.42 ? midVowel : sanitizeVowel(parent.vowel);
    const notes = g >= 0.72 ? outerNotes : g >= 0.42 ? midNotes : parent.notes;
    const density = g >= 0.72 ? outerDensity : parent.density;

    return {
        ...parent,
        id: `${parent.id}:b${safeBranch}:g${Math.round(g * 1000)}`,
        seedKey: baseKey,
        notes,
        synth,
        vowel,
        fx: parent.fx ? [...parent.fx] : defaultFx(parent.trackId),
        slow: roundTo(lerp(parent.slow, targetSlow, curve), 3),
        gain: roundTo(lerp(parent.gain, targetGain, curve), 3),
        room: roundTo(lerp(parent.room, targetRoom, curve), 3),
        delay: roundTo(lerp(parent.delay, targetDelay, curve), 3),
        lpf: roundTo(lerp(parent.lpf, targetLpf, curve), 3),
        density,
        spice: roundTo(lerp(parent.spice, targetSpice, curve), 3),
        attack: roundTo(lerp(timbre.attack, targetAttack, curve), 4),
        decay: roundTo(lerp(timbre.decay, targetDecay, curve), 3),
        resonance: roundTo(lerp(timbre.resonance, targetResonance, curve), 3),
        detune: roundTo(lerp(timbre.detune, targetDetune, curve), 2),
        fmDepth: roundTo(lerp(timbre.fmDepth, targetFmDepth, curve), 3),
        fmRatio,
    };
}

/** Backwards-compatible continuous evolution helper (defaults to branch 0). */
export function evolveGenome(parent: TrackGenome, growth: number, branch = 0): TrackGenome {
    return evolveBranchGenome(parent, branch, growth);
}

/** Compute next normalized branch radius supporting 4:1 fine-control attenuation without jumps. */
export function stepBranchRadius(input: {
    previousRaw: number;
    previousEffective: number;
    nextRaw: number;
    fine: boolean;
}): number {
    const nextRaw = clamp(Number.isFinite(input.nextRaw) ? input.nextRaw : 0, 0, 1);
    if (!input.fine) {
        return roundTo(nextRaw, 3);
    }
    const delta = (nextRaw - input.previousRaw) * FINE_SENSITIVITY_RATIO;
    return roundTo(clamp(input.previousEffective + delta, 0, 1), 3);
}

/**
 * Build a 9-variant mutation forest for a given seed and depth.
 * For `drums`, guarantees all 9 slots span 9 distinct `(drumKit, drumGroove)` combinations
 * across real GitHub hardware drum machines & CC0 acoustic kits so no two rows repeat the same sound.
 */
export function buildMutationForest(base: TrackGenome, depth: MutationDepth, generation = 0): TrackGenome[] {
    const seed = base.seedKey ?? base.id;
    const genSuffix = generation > 0 ? `|gen:${generation}` : '';
    if (base.trackId !== 'drums') {
        return Array.from({ length: 9 }, (_, i) =>
            mutateGenome(base, depth, `forest-v2|${seed}|${base.trackId}|${depth}|${i}${genSuffix}`),
        );
    }

    const kits = DEPTH_DRUM_KITS[depth];
    const seedOffset = hashSeed(`drum-forest-v3|${seed}|${depth}${genSuffix}`) % 9;
    const grooveShift = generation > 0 ? (hashSeed(`drum-gshift|${seed}|${depth}|${generation}`) % 8) + 1 : 0;
    return Array.from({ length: 9 }, (_, i) => {
        const key = `forest-v3|${seed}|drums|${depth}|${i}${genSuffix}`;
        const mutated = mutateGenome(base, depth, key);
        const kitIdx = (i + seedOffset) % kits.length;
        const drumKit = kits[kitIdx];
        const drumGroove = (i + seedOffset + grooveShift) % 9;
        const drumTake = (i + seedOffset + generation) % 3;
        const groove = getDrumGroove(depth, drumGroove);
        return {
            ...mutated,
            id: `drum_${depth}_${drumKit.toLowerCase()}_${drumGroove}_${hashSeed(key).toString(36).slice(0, 5)}`,
            drumKit,
            drumGroove,
            drumDepth: depth,
            drumTake,
            notes: groove.preview,
            slow: 1,
        };
    });
}

export function breedGenomes(a: TrackGenome, b: TrackGenome): TrackGenome {
    if (a.trackId !== b.trackId) {
        return mutateGenome(a, 'wild');
    }

    const pick = <T,>(x: T, y: T) => (Math.random() < 0.5 ? x : y);
    const mergedFx = Array.from(new Set([
        ...normalizeFx(a.trackId, a.fx),
        ...normalizeFx(b.trackId, b.fx),
    ]));
    const ta = resolveTimbreGenes(a);
    const tb = resolveTimbreGenes(b);
    const id = makeId();

    const bredDrumKit = a.trackId === 'drums' && (a.drumKit || b.drumKit)
        ? {
            drumKit: pick(a.drumKit ?? b.drumKit, b.drumKit ?? a.drumKit),
            drumGroove: pick(a.drumGroove ?? b.drumGroove ?? 0, b.drumGroove ?? a.drumGroove ?? 0),
            drumDepth: pick(a.drumDepth ?? b.drumDepth ?? 'wild', b.drumDepth ?? a.drumDepth ?? 'wild'),
            drumTake: pick(a.drumTake ?? 0, b.drumTake ?? 0),
        }
        : {};

    return {
        id,
        seedKey: `bred_${(a.seedKey ?? a.id).slice(0, 8)}_${(b.seedKey ?? b.id).slice(0, 8)}`,
        trackId: a.trackId,
        notes: bredDrumKit.drumKit
            ? getDrumGroove(bredDrumKit.drumDepth ?? 'wild', bredDrumKit.drumGroove ?? 0).preview
            : pick(a.notes, b.notes),
        synth: pick(a.synth, b.synth),
        vowel: sanitizeVowel(pick(a.vowel, b.vowel)),
        ...bredDrumKit,
        fx: mergedFx,
        slow: bredDrumKit.drumKit ? 1 : roundTo((a.slow + b.slow) / 2, 3),
        gain: roundTo((a.gain + b.gain) / 2, 3),
        room: roundTo((a.room + b.room) / 2, 3),
        delay: roundTo((a.delay + b.delay) / 2, 3),
        lpf: roundTo((a.lpf + b.lpf) / 2, 3),
        density: pick(a.density, b.density),
        spice: roundTo(clamp((a.spice + b.spice) / 2, 0, 1), 3),
        attack: roundTo((ta.attack + tb.attack) / 2, 4),
        decay: roundTo((ta.decay + tb.decay) / 2, 3),
        resonance: roundTo((ta.resonance + tb.resonance) / 2, 3),
        detune: roundTo((ta.detune + tb.detune) / 2, 2),
        fmDepth: roundTo((ta.fmDepth + tb.fmDepth) / 2, 3),
        fmRatio: pick(ta.fmRatio, tb.fmRatio),
    };
}

/** Cutoff frequency in Hz shared by Strudel export and real-time Web Audio audition. */
export function genomeCutoffHz(genome: TrackGenome): number {
    const lpf = clamp(genome.lpf, 0, 1);
    return Math.round(240 * Math.pow(36, 1 - lpf));
}

export function genomeToPattern(genome: TrackGenome): string {
    const mini = escapeMini(genome.notes);
    const fx = normalizeFx(genome.trackId, genome.fx);
    const hasFx = (tag: GenomeFx) => fx.includes(tag);
    const timbre = resolveTimbreGenes(genome);
    const cutoff = genomeCutoffHz(genome);
    const res = clamp(timbre.resonance, 0.5, 16);

    let expr: string;

    switch (genome.trackId) {
        case 'drums': {
            if (isDrumKitId(genome.drumKit)) {
                const kit = getDrumKit(genome.drumKit);
                const groove = getDrumGroove(genome.drumDepth ?? 'wild', genome.drumGroove ?? 0);
                expr = buildDrumKitStrudelExpression(kit, groove, {
                    takeOffset: genome.drumTake ?? 0,
                    hpfHat: Math.round(4400 + genome.spice * 2800),
                });
            } else {
                const bodyDecay = clamp(timbre.decay * 0.85, 0.05, 0.25);
                const attackDecay = clamp(0.015 + genome.spice * 0.025, 0.01, 0.05);
                const body = `note(m("${mini}")).s("triangle").att(0.002).decay(${bodyDecay.toFixed(3)}).lpf(${Math.round(160 + (1 - genome.lpf) * 280)})`;
                const attack = `note(m("${mini}")).s("pink").att(0.001).decay(${attackDecay.toFixed(3)}).hpf(${Math.round(1800 + genome.spice * 2400)}).gain(0.55)`;
                expr = `stack(${body}, ${attack})`;
            }
            break;
        }

        case 'bass': {
            const subGain = clamp(0.62 + (1 - genome.spice) * 0.25, 0.4, 0.9);
            const harmonicGain = clamp(0.32 + genome.spice * 0.3, 0.2, 0.72);
            const att = clamp(timbre.attack, 0.002, 0.08);
            const dec = clamp(timbre.decay, 0.09, 0.8);
            const harmonicCutoff = Math.round(clamp(cutoff * 1.15, 280, 5200));
            const sub = `note(m("${mini}")).s("sine").att(${att.toFixed(3)}).decay(${dec.toFixed(2)}).sustain(0.18).rel(0.06).lpf(150).gain(${subGain.toFixed(2)})`;
            const harmonic = `note(m("${mini}")).s("${genome.synth}").att(${att.toFixed(3)}).decay(${(dec * 0.75).toFixed(2)}).sustain(0.12).rel(0.05).lpf(${harmonicCutoff}).resonance(${Math.min(12, res).toFixed(1)}).gain(${harmonicGain.toFixed(2)})`;
            expr = `stack(${sub}, ${harmonic})`;
            break;
        }

        case 'melody': {
            const attack = clamp(timbre.attack, 0.004, 0.15);
            const decay = clamp(timbre.decay, 0.1, 1.0);
            expr = `note(m("${mini}")).s("${genome.synth}").att(${attack.toFixed(3)}).decay(${decay.toFixed(2)}).sustain(0.25).rel(0.14)`;
            break;
        }

        case 'voice': {
            const attack = clamp(timbre.attack, 0.02, 0.25);
            const decay = clamp(timbre.decay, 0.2, 1.2);
            const vowel1 = sanitizeVowel(genome.vowel);
            const vowel2 = sanitizeVowel(vowel1 === 'a' ? 'o' : vowel1 === 'e' ? 'i' : 'a');
            const voice1 = `note(m("${mini}")).s("${genome.synth}").vowel("${vowel1}").att(${attack.toFixed(3)}).decay(${decay.toFixed(2)})`;
            const voice2 = `note(m("${mini}")).s("sine").vowel("${vowel2}").att(${(attack * 1.2).toFixed(3)}).decay(${(decay * 1.1).toFixed(2)}).gain(0.4)`;
            expr = `stack(${voice1}, ${voice2})`;
            break;
        }

        case 'fx': {
            const attack = clamp(timbre.attack, 0.04, 0.35);
            const decay = clamp(timbre.decay, 0.25, 1.4);
            expr = `note(m("${mini}")).s("${genome.synth}").vowel("${sanitizeVowel(genome.vowel)}").att(${attack.toFixed(3)}).decay(${decay.toFixed(2)})`;
            break;
        }

        default:
            expr = `note(m("${mini}")).s("${genome.synth}")`;
    }

    const isRealDrumKit = genome.trackId === 'drums' && isDrumKitId(genome.drumKit);
    const wrap = (inner: string, suffix: string) => (isRealDrumKit ? `${inner}${suffix}` : `(${inner})${suffix}`);

    if (hasFx('filter')) {
        if (hasFx('neuro') && genome.spice > 0.65) {
            const span = Math.max(180, cutoff * (0.28 + genome.spice * 0.25));
            const low = clamp(cutoff - span, 140, cutoff);
            const high = clamp(cutoff + span * 0.5, low + 60, 12000);
            const rate = clamp(2 + genome.spice * 5, 1.5, 8);
            expr = wrap(expr, `.lpf(sine.range(${low.toFixed(0)}, ${high.toFixed(0)}).slow(${rate.toFixed(2)})).resonance(${Math.min(12, res).toFixed(1)})`);
        } else {
            expr = wrap(expr, `.lpf(${cutoff}).resonance(${Math.min(12, res).toFixed(1)})`);
        }
    }
    if (hasFx('reverb') && genome.room > 0.02) {
        expr = wrap(expr, `.room(${clamp(genome.room, 0, 0.95).toFixed(2)})`);
    }
    if (hasFx('delay') && genome.delay > 0.02) {
        expr = wrap(expr, `.delay(${clamp(genome.delay, 0, 0.85).toFixed(2)})`);
    }
    if (genome.slow && Math.abs(genome.slow - 1) > 0.05) {
        expr = wrap(expr, `.slow(${clamp(genome.slow, 0.25, 8).toFixed(2)})`);
    }
    if (genome.gain && Math.abs(genome.gain - 1) > 0.05) {
        const safeGain = clamp(genome.gain, 0.1, 1.35);
        expr = wrap(expr, `.gain(${safeGain.toFixed(2)})`);
    }

    return `expr:${expr}`;
}

export function summarizeGenome(genome: TrackGenome) {
    const vibesBySpice = [
        ['zen', 'soft', 'gentle', 'calm'],
        ['lush', 'warm', 'mellow', 'dreamy'],
        ['bright', 'groove', 'punchy', 'alive'],
        ['wild', 'fierce', 'bold', 'fire'],
        ['chaos', 'brutal', 'insane', 'riot'],
    ];

    const spiceIndex = Math.min(4, Math.max(0, Math.floor(genome.spice * 5)));
    const category = vibesBySpice[spiceIndex];
    const subIndex = Math.abs(Math.floor((genome.room + genome.delay + genome.lpf) * 1.33)) % category.length;
    const vibe = category[subIndex];

    if (genome.trackId === 'drums' && isDrumKitId(genome.drumKit)) {
        const kit = getDrumKit(genome.drumKit);
        const groove = getDrumGroove(genome.drumDepth ?? 'wild', genome.drumGroove ?? 0);
        return {
            vibe: groove.name,
            synth: kit.shortLabel,
            vowel: genome.vowel,
            slow: genome.slow.toFixed(2),
            room: genome.room.toFixed(2),
            delay: genome.delay.toFixed(2),
            lpf: genome.lpf.toFixed(2),
            cutoffHz: genomeCutoffHz(genome),
            density: genome.density,
        };
    }

    return {
        vibe,
        synth: genome.synth,
        vowel: genome.vowel,
        slow: genome.slow.toFixed(2),
        room: genome.room.toFixed(2),
        delay: genome.delay.toFixed(2),
        lpf: genome.lpf.toFixed(2),
        cutoffHz: genomeCutoffHz(genome),
        density: genome.density,
    };
}
