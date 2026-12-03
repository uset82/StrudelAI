import { genomeFromAudioFeatures } from '../synplant/genopatch';
import {
    createSsnnGenePatch, SSNN_GENE_CONTROLS, SSNN_GENE_ROOT_MAX, SSNN_GENE_ROOT_MIN,
    type SsnnGeneKey, type SsnnGeneKind, type SsnnGenePatch,
} from './genes';
import { renderSsnnGene } from './geneVoice';
import {
    clampUnit, prepareSsnnReference, SSNN_FIT_SAMPLE_RATE,
    type SsnnReferenceAnalysis,
} from './geneMatchAnalysis';

export type { SsnnReferenceAnalysis } from './geneMatchAnalysis';

export interface SsnnGeneMatchInput {
    samples: Float32Array;
    sampleRate: number;
    kind: SsnnGeneKind;
    rootHz?: number;
    seed?: number;
    budget?: number;
}

export interface SsnnGeneMatchCandidate {
    id: string;
    patch: SsnnGenePatch;
    score: number;
    metrics: {
        spectral: number;
        envelope: number;
        pitch: number | null;
    };
}

export interface SsnnGeneMatchProgress {
    evaluated: number;
    budget: number;
    candidates: SsnnGeneMatchCandidate[];
    done: boolean;
    analysis: SsnnReferenceAnalysis;
}

export const SSNN_MATCH_DEFAULT_BUDGET = 144;
const MAX_BUDGET = 288;
const SEARCH_GENES = SSNN_GENE_CONTROLS.map(control => control.key).filter(key => key !== 'neural');
const PITCHED_FOCUS: readonly SsnnGeneKey[] = [
    'shape', 'fm', 'fmRatio', 'noise', 'cutoff', 'attack', 'decay', 'sustain', 'release', 'mix',
];
const DRUM_FOCUS: readonly SsnnGeneKey[] = [
    'noise', 'pitchSweep', 'cutoff', 'shape', 'attack', 'decay', 'release', 'mix', 'resonance',
];

type Reference = ReturnType<typeof prepareSsnnReference>;

const toLogGene = (value: number, min: number, ratio: number) => clampUnit(Math.log(Math.max(min, value) / min) / Math.log(ratio));
const toRoot = (value: number) => Math.max(SSNN_GENE_ROOT_MIN, Math.min(SSNN_GENE_ROOT_MAX, value));
const roundGene = (value: number) => Math.round(clampUnit(value) * 1000) / 1000;

function initialGuess(reference: Reference, input: SsnnGeneMatchInput, seed: number) {
    const { analysis, bodyPitch, attackPitch, sustain, zeroCrossingRate } = reference;
    const drum = input.kind === 'drum';
    const estimate = genomeFromAudioFeatures(drum ? 'drums' : 'bass', {
        rms: analysis.rms, centroid: analysis.centroid, duration: analysis.duration, peak: analysis.peak,
        attackMs: analysis.attackMs, decayMs: analysis.decayMs, zcr: zeroCrossingRate,
        pluckiness: clampUnit(1 - analysis.decayMs / 560),
    }, 'ssnn-match');
    const bodyHz = bodyPitch && bodyPitch.confidence > 0.76 ? bodyPitch.hz : undefined;
    const sourceRoot = toRoot(input.rootHz ?? (drum ? bodyHz ?? 72 : analysis.pitchHz ?? 130.81));
    const patch = createSsnnGenePatch(input.kind, sourceRoot, seed);
    const { genes } = patch;
    genes.shape = estimate.synth === 'triangle' ? 1 / 3 : estimate.synth === 'sawtooth' ? 2 / 3 : estimate.synth === 'square' ? 1 : 0.12;
    genes.attack = toLogGene(Math.max(1, analysis.attackMs) / 1000, 0.001, 200);
    genes.decay = toLogGene(Math.max(12, analysis.decayMs) / 1000, drum ? 0.012 : 0.016, drum ? 100 : 38);
    genes.release = toLogGene(Math.max(10, analysis.decayMs * 0.34) / 1000, 0.006, 100);
    genes.cutoff = toLogGene(Math.max(sourceRoot * 2, analysis.centroid * 2.1), 100, 150);
    genes.sustain = drum ? 0.1 : clampUnit(sustain);
    genes.fm = Math.min(0.32, (estimate.fmDepth ?? 0) * 0.72);
    genes.fmRatio = toLogGene(estimate.fmRatio ?? 2, 0.5, 16);
    genes.wet = 0.015;
    if (drum) {
        genes.noise = clampUnit(0.1 + 0.62 * analysis.centroid / 4400 + (bodyHz ? 0 : 0.27));
        genes.shape = bodyHz && analysis.centroid < 950 ? 0.04 : genes.shape;
        const semitones = bodyHz && attackPitch ? Math.max(0, 12 * Math.log2(attackPitch.hz / bodyHz)) : analysis.centroid < 700 ? 17 : 0;
        genes.pitchSweep = Math.sqrt(clampUnit(semitones / 30));
    } else {
        genes.noise = clampUnit(zeroCrossingRate * (analysis.pitchHz ? 0.26 : 1.6));
    }
    return patch;
}

function seededRandom(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

function distance(first: SsnnGenePatch, second: SsnnGenePatch) {
    const roots = Math.min(1, Math.abs(Math.log2(first.rootHz / second.rootHz)));
    const keys = first.kind === 'drum' ? DRUM_FOCUS : PITCHED_FOCUS;
    return roots * (first.kind === 'drum' ? 0.14 : 0.08)
        + keys.reduce((total, key) => total + Math.abs(first.genes[key] - second.genes[key]), 0) / keys.length;
}

function auditionList(ranked: readonly SsnnGeneMatchCandidate[]) {
    const selected: SsnnGeneMatchCandidate[] = [];
    for (const entry of ranked) {
        if (selected.length >= 4) break;
        if (selected.every(previous => distance(previous.patch, entry.patch) >= 0.085)) selected.push(entry);
    }
    return selected;
}

interface MatchOptions {
    strategy?: 'refine' | 'random' | 'initial';
    startingPatch?: SsnnGenePatch;
    /** Worker may publish less frequently. Main-thread fallback may yield every candidate. */
    reportEvery?: number;
}

/**
 * Compare the actual PCM made by each playable patch. Each call owns its deterministic
 * search, making goldens and an equal-budget random baseline possible without a server.
 */
export function* fitSsnnReference(input: SsnnGeneMatchInput, options: MatchOptions = {}): Generator<SsnnGeneMatchProgress, void, void> {
    if (input.kind !== 'pitched' && input.kind !== 'drum') throw new Error('Choose a synth note or a drum hit.');
    if (input.rootHz !== undefined && (!Number.isFinite(input.rootHz) || toRoot(input.rootHz) !== input.rootHz)) {
        throw new Error(`Enter a root frequency between ${SSNN_GENE_ROOT_MIN} and ${SSNN_GENE_ROOT_MAX} Hz.`);
    }
    const strategy = options.strategy ?? 'refine';
    const requested = Number.isFinite(input.budget) ? Math.round(input.budget!) : SSNN_MATCH_DEFAULT_BUDGET;
    const budget = strategy === 'initial' ? 1 : Math.max(8, Math.min(MAX_BUDGET, requested));
    const reportEvery = Math.max(1, options.reportEvery ?? 6);
    const reference = prepareSsnnReference(input.samples, input.sampleRate, input.kind);
    const seed = (input.seed ?? 3208821) >>> 0;
    const random = seededRandom(seed);
    const guess = initialGuess(reference, input, seed);
    const focus = input.kind === 'drum' ? DRUM_FOCUS : PITCHED_FOCUS;
    const canSearchRoot = input.kind === 'drum' && input.rootHz === undefined;
    const requestedPitch = input.kind === 'pitched' ? input.rootHz ?? reference.analysis.pitchHz ?? undefined : undefined;
    const ranked: SsnnGeneMatchCandidate[] = [];
    const leaders: Array<SsnnGeneMatchCandidate | undefined> = Array(4).fill(undefined);

    const sources: SsnnGenePatch[] = [
        guess,
        { ...guess, genes: { ...guess.genes, shape: 0, fm: 0.025, mix: 0.10, cutoff: Math.min(0.78, guess.genes.cutoff) } },
        { ...guess, genes: { ...guess.genes, shape: input.kind === 'drum' ? 0.21 : 0.68, noise: roundGene(guess.genes.noise + 0.21), cutoff: 0.91, drive: 0.18 } },
        { ...guess, genes: { ...guess.genes, shape: 0.44, fm: 0.52, mix: 0.31, fmRatio: 0.54, resonance: 0.27 } },
    ];
    if (canSearchRoot) {
        sources[1].rootHz = toRoot(guess.rootHz * 0.72);
        sources[3].rootHz = toRoot(guess.rootHz * 1.51);
    }
    if (strategy === 'refine' && options.startingPatch?.kind === input.kind) {
        sources[3] = {
            ...guess,
            genes: { ...options.startingPatch.genes, neural: 0 },
            rootHz: canSearchRoot ? options.startingPatch.rootHz : guess.rootHz,
        };
    }
    yield { evaluated: 0, budget, candidates: [], done: false, analysis: reference.analysis };

    function randomCandidate() {
        const genes = { ...guess.genes };
        for (const key of SEARCH_GENES) genes[key] = roundGene(random());
        const rootHz = canSearchRoot ? toRoot(guess.rootHz * 2 ** (random() * 4 - 2)) : guess.rootHz;
        return { ...guess, genes, rootHz };
    }

    function nextCandidate(index: number, family: number) {
        if (index < sources.length) return sources[index];
        if (strategy === 'random') return randomCandidate();
        const broad = index < budget * 0.6;
        const parent = (index % 13 === 0 ? ranked[0] : leaders[family])?.patch ?? sources[family];
        const genes = { ...parent.genes };
        const scope = (1 - index / budget) ** 1.2;
        const amount = 0.045 + 0.37 * scope;
        const count = broad ? (index % 4 === 0 ? 5 : 2) : (index % 4 === 0 ? 3 : 1);
        for (let gene = 0; gene < count; gene++) {
            const pool = random() < 0.76 ? focus : SEARCH_GENES;
            const key = pool[Math.floor(random() * pool.length)];
            genes[key] = roundGene(genes[key] + (random() - random()) * amount);
        }
        const rootHz = canSearchRoot && index % 5 === 0
            ? toRoot(parent.rootHz * 2 ** ((random() - random()) * amount * 2.2))
            : parent.rootHz;
        return { ...parent, rootHz, genes };
    }

    for (let i = 0; i < budget; i++) {
        const family = i % sources.length;
        const patch = nextCandidate(i, family);
        const samples = renderSsnnGene(patch, {
            sampleRate: SSNN_FIT_SAMPLE_RATE, duration: reference.comparisonSeconds, frequency: patch.rootHz,
        });
        const metrics = reference.compare(samples, requestedPitch);
        const score = metrics.pitch === null
            ? 0.62 * metrics.spectral + 0.38 * metrics.envelope
            : 0.53 * metrics.spectral + 0.32 * metrics.envelope + 0.15 * metrics.pitch;
        const result = { id: `match-${seed.toString(36)}-${i + 1}`, patch, score, metrics };
        const leader = leaders[family];
        if (!leader || score > leader.score) leaders[family] = result;
        const insertAt = ranked.findIndex(candidate => result.score > candidate.score);
        if (insertAt === -1) ranked.push(result);
        else ranked.splice(insertAt, 0, result);
        if ((i + 1) % reportEvery === 0 || i === budget - 1) {
            yield { evaluated: i + 1, budget, candidates: auditionList(ranked), done: i === budget - 1, analysis: reference.analysis };
        }
    }
}
