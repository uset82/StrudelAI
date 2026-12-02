/** A finite event transform that can round-trip through the bounded draft interpreter. */
export interface GardenEventPatch {
    sample?: string;
    banked?: boolean;
    cutoff?: number;
    resonance?: number;
    attack?: number;
    decay?: number;
    freq?: number;
    speed?: number;
    postgain?: number;
    room?: number;
    pan?: number;
    release?: number;
}

const bounds = {
    cutoff: [20, 20000], resonance: [0, 32], attack: [0, 10], decay: [0, 10],
    freq: [0.35, 3], speed: [0.35, 3], postgain: [0, 2], room: [0, 1], pan: [0, 1], release: [0.02, 4],
} as const;
type Field = keyof typeof bounds;
const fields = Object.keys(bounds) as Field[];
const expressions: Partial<Record<Field, string>> = {
    freq: 'midiToFreq(valueToMidi(hit,36)) * ',
    speed: '(hit.speed ?? 1) * ',
    postgain: '(hit.postgain ?? 1) * ',
};

/** Emit valid Strudel for the live editor as well as a fixed grammar for an imported draft. */
export function serializeGardenEventPatch(patch: GardenEventPatch): string {
    const changes = fields.filter(key => patch[key] !== undefined).map(key =>
        key + ': ' + (expressions[key] ?? '') + patch[key]);
    if (!changes.length) return '';
    const object = '{ ...hit, ' + changes.join(', ') + ' }';
    const sampleKey = patch.banked ? "(hit.bank ? hit.bank + '_' + hit.s : hit.s)" : 'hit.s';
    const transform = patch.sample ? sampleKey + " === '" + patch.sample + "' ? " + object + ' : hit' : '(' + object + ')';
    return '.withValue(hit => ' + transform + ')';
}

/** Read only the exact grammar emitted above. No executable expression crosses the draft boundary. */
export function parseGardenEventPatch(source: string): {patch: GardenEventPatch; length: number} | null {
    const prefix = /^\.withValue\(hit => (?:(hit\.s|\(hit\.bank \? hit\.bank \+ '_' \+ hit\.s : hit\.s\)) === '([a-zA-Z0-9_-]{1,96})' \? |\()\{ \.\.\.hit, /.exec(source);
    if (!prefix) return null;
    const suffix = prefix[2] ? ' } : hit)' : ' }))';
    const end = source.indexOf(suffix, prefix[0].length);
    if (end < 0 || end > 720) return null;
    const patch: GardenEventPatch = prefix[2] ? {sample: prefix[2], banked:prefix[1] !== 'hit.s'} : {};
    for (const entry of source.slice(prefix[0].length, end).split(', ')) {
        const key = fields.find(field => entry.startsWith(field + ': ' + (expressions[field] ?? '')));
        if (!key || patch[key] !== undefined) return null;
        const value = Number(entry.slice(key.length + 2 + (expressions[key]?.length ?? 0)));
        if (!Number.isFinite(value) || value < bounds[key][0] || value > bounds[key][1]) return null;
        patch[key] = value;
    }
    const length = end + suffix.length;
    return serializeGardenEventPatch(patch) === source.slice(0, length) ? {patch, length} : null;
}

export function transformGardenHit<T extends Record<string, unknown>>(hit: T, patch: GardenEventPatch,
    frequencyFor: (hit: T) => number): Record<string, unknown> {
    const id = patch.banked && typeof hit.bank === 'string' ? hit.bank + '_' + hit.s : hit.s;
    if (patch.sample && id !== patch.sample) return hit;
    const result: Record<string, unknown> = { ...hit };
    for (const key of fields) {
        const amount = patch[key];
        if (amount === undefined) continue;
        if (key === 'freq') result.freq = frequencyFor(hit) * amount;
        else if (key === 'speed' || key === 'postgain') result[key] = Number(hit[key] ?? 1) * amount;
        else result[key] = amount;
    }
    return result;
}
