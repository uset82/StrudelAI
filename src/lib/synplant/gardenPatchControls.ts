import { hashSeed } from './genome';

/** Optional patch overrides. Missing fields preserve the instrument's native settings. */
export interface GardenPatchControls {
    tuningCents?: number;
    atonality?: number;
    effect?: number;
    releaseSeconds?: number;
    volumeDb?: number;
}

export interface ResolvedGardenPatchControls {
    pitchCents: number;
    gain: number;
    room?: number;
    /** Stereo position in Strudel's [0, 1] space. */
    pan?: number;
    release?: number;
}

const limit = (value: number | undefined, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const round = (value: number) => Math.round(value * 1e6) / 1e6;

export function resolveGardenPatchControls(controls: GardenPatchControls | undefined, seed: string,
    branch = 0, growth = 0): ResolvedGardenPatchControls {
    const index = Math.round(limit(branch, 0, 11, 0));
    const length = limit(growth, 0, 1, 0);
    const hash = hashSeed(`garden-interval|${seed}|${index}`);
    const turn = hash & 1 ? 1 : -1;
    const interval = turn * (0.35 + (hash >>> 1) / 0x7fffffff * 0.65) * 1200;
    const tuning = limit(controls?.tuningCents, -600, 600, 0);
    const cents = tuning + limit(controls?.atonality, 0, 1, 0) * length * interval;
    const db = limit(controls?.volumeDb, -60, 6, 0);
    const result: ResolvedGardenPatchControls = {
        pitchCents: round(cents),
        gain: db === -60 ? 0 : round(10 ** (db / 20)),
    };
    if (Number.isFinite(controls?.effect)) {
        const amount = limit(controls?.effect, 0, 1, 0);
        result.room = round(amount);
        result.pan = round(0.5 + turn * 0.38 * amount);
    }
    if (Number.isFinite(controls?.releaseSeconds)) result.release = limit(controls?.releaseSeconds, 0.02, 4, 0.05);
    return result;
}
