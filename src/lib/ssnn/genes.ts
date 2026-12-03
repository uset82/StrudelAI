export const SSNN_GENE_CONTROLS = [
    { key: 'shape', label: 'Oscillator shape', group: 'Tone' },
    { key: 'mix', label: 'Oscillator blend', group: 'Tone' },
    { key: 'fm', label: 'FM depth', group: 'Tone' },
    { key: 'fmRatio', label: 'FM ratio', group: 'Tone' },
    { key: 'noise', label: 'Noise', group: 'Tone' },
    { key: 'pitchSweep', label: 'Pitch sweep', group: 'Envelope' },
    { key: 'attack', label: 'Attack', group: 'Envelope' },
    { key: 'decay', label: 'Decay', group: 'Envelope' },
    { key: 'sustain', label: 'Sustain', group: 'Envelope' },
    { key: 'release', label: 'Release', group: 'Envelope' },
    { key: 'cutoff', label: 'Filter cutoff', group: 'Filter' },
    { key: 'resonance', label: 'Resonance', group: 'Filter' },
    { key: 'drive', label: 'Drive', group: 'Effects' },
    { key: 'wet', label: 'Echo mix', group: 'Effects' },
    { key: 'spread', label: 'Echo spacing', group: 'Effects' },
    { key: 'neural', label: 'Spike modulation', group: 'Performance' },
] as const;

export type SsnnGeneKey = typeof SSNN_GENE_CONTROLS[number]['key'];
export type SsnnGeneKind = 'pitched' | 'drum';

export interface SsnnGenePatch {
    version: 1;
    kind: SsnnGeneKind;
    rootHz: number;
    seed: number;
    branchSeed?: number;
    genes: Record<SsnnGeneKey, number>;
}

export const SSNN_GENE_ROOT_MIN = 20;
export const SSNN_GENE_ROOT_MAX = 4000;

const PITCHED: SsnnGenePatch['genes'] = {
    shape: 0.31, mix: 0.17, fm: 0.05, fmRatio: 0.5, noise: 0.025,
    pitchSweep: 0, attack: 0.28, decay: 0.49, sustain: 0.47, release: 0.53,
    cutoff: 0.78, resonance: 0.18, drive: 0.07, wet: 0.06, spread: 0.4, neural: 0,
};

const DRUM: SsnnGenePatch['genes'] = {
    shape: 0.08, mix: 0.16, fm: 0.04, fmRatio: 0.48, noise: 0.32,
    pitchSweep: 0.64, attack: 0.06, decay: 0.53, sustain: 0.12, release: 0.5,
    cutoff: 0.85, resonance: 0.11, drive: 0.08, wet: 0.04, spread: 0.3, neural: 0,
};

export function createSsnnGenePatch(kind: SsnnGeneKind, rootHz?: number, seed = 297291331): SsnnGenePatch {
    const base = rootHz !== undefined && Number.isFinite(rootHz) ? rootHz : kind === 'pitched' ? 130.81 : 72;
    return {
        version: 1,
        kind,
        rootHz: Math.min(SSNN_GENE_ROOT_MAX, Math.max(SSNN_GENE_ROOT_MIN, base)),
        seed: seed >>> 0,
        genes: { ...(kind === 'pitched' ? PITCHED : DRUM) },
    };
}

export function sanitizeSsnnGenePatch(value: unknown): SsnnGenePatch | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const { version, kind, rootHz, seed, branchSeed, genes } = value as Partial<SsnnGenePatch>;
    if (version !== 1 || (kind !== 'pitched' && kind !== 'drum')
        || typeof rootHz !== 'number' || !Number.isFinite(rootHz) || rootHz < SSNN_GENE_ROOT_MIN || rootHz > SSNN_GENE_ROOT_MAX
        || typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff
        || (branchSeed !== undefined && (!Number.isInteger(branchSeed) || branchSeed < 0 || branchSeed > 0xffffffff))
        || !genes || typeof genes !== 'object' || Array.isArray(genes)) return null;
    const clean = {} as SsnnGenePatch['genes'];
    for (const { key } of SSNN_GENE_CONTROLS) {
        const value = genes[key];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null;
        clean[key] = value;
    }
    return { version, kind, rootHz, seed, ...(branchSeed === undefined ? {} : { branchSeed }), genes: clean };
}

const MUTABLE_TIMBRE = [
    ['shape', 0.25], ['mix', 0.22], ['fm', 0.18], ['fmRatio', 0.17],
    ['noise', 0.15], ['cutoff', 0.29], ['resonance', 0.21], ['drive', 0.20],
    ['wet', 0.16], ['spread', 0.17],
] as const;

export function growSsnnGenePatch(patch: SsnnGenePatch, branch: number, amount: number): SsnnGenePatch {
    const strength = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0));
    let mutationSeed = ((patch.branchSeed ?? patch.seed) ^ Math.imul(branch + 1, 0x9e3779b1)) >>> 0;
    const genes = { ...patch.genes };
    for (const [key, scale] of MUTABLE_TIMBRE) {
        mutationSeed = (Math.imul(mutationSeed, 1664525) + 1013904223) >>> 0;
        const delta = (mutationSeed / 0x80000000 - 1) * scale * strength;
        genes[key] = Math.min(1, Math.max(0, genes[key] + delta));
    }
    return { ...patch, genes };
}

export function plantSsnnGeneBranch(patch: SsnnGenePatch, branch: number, amount: number): SsnnGenePatch {
    const grown = growSsnnGenePatch(patch, branch, amount);
    const branchSeed = (Math.imul((patch.branchSeed ?? patch.seed) + branch + 1, 1664525) + 1013904223) >>> 0;
    return { ...grown, branchSeed };
}
