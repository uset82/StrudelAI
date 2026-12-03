import type { SSNNEngineType, SSNNState } from '../../types/ssnn';
import { sanitizeSsnnGenePatch } from './genes';

const engines = new Set<SSNNEngineType>(['pulse', 'modal', 'synaptic', 'granular', 'fm', 'comb', 'tape', 'arpeg']);
const isEngine = (value: unknown): value is SSNNEngineType => engines.has(value as SSNNEngineType);
const ranges = {
    morph: [0, 1], sweight: [-1, 1], inputGain: [0, 20], bernoulli: [0, 1], tau: [0.1, 10], spikeDec: [0, 1],
    wCoef: [0, 10], g4: [0, 5], updateRate: [0.1, 50], buffLen: [1000, 50000], balanceTh: [0, 1],
    spectralShift: [0, 10], mgain: [0, 1.5], spikeQth: [0, 1], envStq: [1, 256], qntRnd: [0, 100],
    decay: [0, 1], wetDry: [0, 1], cfGain: [0, 2], reson: [0, 1], modDepth: [0, 1], decayFact: [0, 1],
} as const;
const inRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** Restoring or suggesting sound settings never grants a microphone, listener, or run permission. */
export function sanitizeIncomingSsnnConfig(raw: unknown): Partial<SSNNState> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const value = raw as Record<string, unknown>;
    const next: Partial<SSNNState> = {};
    for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
        const candidate = value[key];
        const [min, max] = ranges[key];
        if (inRange(candidate, min, max)) next[key] = candidate;
    }
    for (const key of ['spikeVis', 'voiceAlloc', 'spikeQ', 'tune', 'loPass'] as const) {
        if (typeof value[key] === 'boolean') next[key] = value[key];
    }
    if (typeof value.tuningScale === 'string' && /^[a-z0-9_-]{1,32}$/i.test(value.tuningScale)) next.tuningScale = value.tuningScale;
    if (typeof value.arpeggiatorPattern === 'string' && /^[a-z0-9_-]{1,24}$/i.test(value.arpeggiatorPattern)) next.arpeggiatorPattern = value.arpeggiatorPattern;
    if (Array.isArray(value.activeEngines) && value.activeEngines.length <= engines.size && value.activeEngines.every(isEngine)) {
        next.activeEngines = [...new Set(value.activeEngines)];
    }
    if (Array.isArray(value.freqs) && value.freqs.length === 4 && value.freqs.every((frequency) => inRange(frequency, 20, 8000))) {
        next.freqs = [...value.freqs];
    }
    if (Array.isArray(value.columns) && value.columns.length === 4) {
        const columns = value.columns.map((column: unknown) => {
            if (!column || typeof column !== 'object') return null;
            const { activeEngine, gain, pan, gainMod, pitchMod, genePatch } = column as Record<string, unknown>;
            if (!isEngine(activeEngine) || !inRange(gain, 0, 1.5) || !inRange(pan, -1, 1) || typeof gainMod !== 'boolean' || typeof pitchMod !== 'boolean') return null;
            const sound = genePatch === undefined ? undefined : sanitizeSsnnGenePatch(genePatch);
            if (sound === null) return null;
            return { activeEngine, gain, pan, gainMod, pitchMod, ...(sound ? { genePatch: sound } : {}) };
        });
        if (columns.every((column) => column !== null)) next.columns = columns;
    }
    return next;
}
