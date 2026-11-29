import { z } from 'zod';
import { validateStrudelDraft } from './strudelDraft';

const trackId = z.enum(['drums', 'bass', 'melody', 'voice', 'fx']);
const seed = z.string().trim().toLowerCase().min(1).max(40).regex(/^[a-z0-9][a-z0-9_-]*$/);
const depth = z.enum(['gentle', 'wild', 'chaos']);
const branch = z.number().int().min(0).max(8);
export const gardenPatchInputSchema = z.strictObject({ trackId, seed, depth, branch });
export const gardenPatchPlanSchema = gardenPatchInputSchema.extend({ version: z.literal(1) });
export type StudioGardenPatchPlan = z.infer<typeof gardenPatchPlanSchema>;
type GardenPatchSummary = { synth: string; notes: string; gain: number };
type GardenPatch = { source: string; summary: GardenPatchSummary };
type GardenPatchResult = ({ ok: true; plan: StudioGardenPatchPlan } & GardenPatch)
    | { ok: false; message: string };

const mutation = { gentle: 0, wild: 1, chaos: 2 } as const;

function seededRandom(key: string) {
    // Fixed-width arithmetic makes a portable seed replay identically in Node and browsers.
    let state = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 0x01000193);
    if (state === 0) state = 0x85ebca6b;
    return (limit: number) => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) % limit;
    };
}

function fixed(value: number, places = 3) {
    return Number(value.toFixed(places));
}

function oneOf<T>(items: readonly T[], draw: (limit: number) => number): T {
    return items[draw(items.length)];
}

function replaceAt(pattern: string[], at: number, value: string) {
    pattern[at] = value;
}

function growDrums(level: number, index: number, draw: (limit: number) => number): GardenPatch {
    const kick = 'aether_rock_kick';
    const snare = 'aether_rock_snare';
    const hat = 'aether_rock_hat';
    const accentKick = (i: number) => `${kick}:${(draw(2) + i) % 4}`;
    const accentSnare = (i: number) => `${snare}:${(draw(2) + i) % 4}`;
    const accentHat = (i: number) => `${hat}:${(draw(2) + i) % 4}`;
    const kicks = [accentKick(2), '~', '~', '~', accentKick(index % 3), '~', '~', '~'];
    const snares = ['~', '~', accentSnare(2), '~', '~', '~', accentSnare(3), '~'];
    const hats = ['~', accentHat(1), '~', accentHat(0), '~', accentHat(1), '~', accentHat(0)];
    if (index % 3 === 1 || level > 0) replaceAt(kicks, 3, accentKick(0));
    if (index % 3 === 2 || level === 2) replaceAt(kicks, 5, accentKick(1));
    if (level > 0) replaceAt(hats, 4, accentHat(3));
    if (level === 2) replaceAt(hats, 7, `[${accentHat(0)} ${accentHat(1)}]`);
    const gain = fixed(0.46 + index * 0.007 + draw(5) * 0.004);
    const k = kicks.join(' ');
    const s = snares.join(' ');
    const h = hats.join(' ');
    return {
        source: `stack(s("${k}").gain(${gain}), s("${s}").gain(0.26), s("${h}").gain(0.13))`,
        summary: { synth: 'Recorded drum kit', notes: `${k} | ${s} | ${h}`, gain },
    };
}

function growBass(level: number, index: number, draw: (limit: number) => number): GardenPatch {
    const synth = oneOf(level === 0 ? ['triangle', 'sine'] : ['triangle', 'sawtooth', 'square'], draw);
    const riff = index % 3 === 0 ? ['c2', '~', 'c2', '~', 'g1', '~', 'c2', '~']
        : index % 3 === 1 ? ['c2', '~', 'g1', 'c2', '~', '~', 'c2', '~']
            : ['c2', 'g1', '~', 'c2', '~', 'g1', '~', '~'];
    if (level > 0) replaceAt(riff, 5, oneOf(['c2', 'eb2', 'g1'], draw));
    if (level === 2 || index > 5) replaceAt(riff, 7, oneOf(['g1', 'bb1', 'eb2'], draw));
    const notes = riff.join(' ');
    const gain = fixed(0.32 + index * 0.006 + draw(5) * 0.01);
    const cutoff = 340 + draw(160) + level * 70;
    return {
        source: `note("${notes}").s("${synth}").att(0.012).decay(0.18).sustain(0.22).rel(0.07).lpf(${cutoff}).gain(${gain})`,
        summary: { synth, notes, gain },
    };
}

function growMelody(level: number, index: number, draw: (limit: number) => number): GardenPatch {
    const synth = oneOf(['triangle', 'sine', 'sawtooth'], draw);
    const third = oneOf(['eb4', 'g4'], draw);
    const tail = oneOf(level === 2 ? ['d5', 'bb4', 'eb5'] : ['c5', 'g4', 'eb4'], draw);
    const riff = index % 3 === 0 ? ['c4', '~', third, '~', 'g4', '~', tail, '~']
        : index % 3 === 1 ? ['~', 'g4', third, '~', 'c5', '~', tail, '~']
            : ['c4', '~', third, 'g4', '~', '~', tail, '~'];
    if (level > 0) replaceAt(riff, 5, oneOf(['f4', 'g4', 'bb4'], draw));
    if (level === 2) replaceAt(riff, 7, 'c4');
    const notes = riff.join(' ');
    const gain = fixed(0.17 + index * 0.005 + draw(5) * 0.009);
    return {
        source: `note("${notes}").s("${synth}").att(0.017).decay(0.23).rel(0.15).hpf(150).lpf(${1900 + draw(900)}).room(${fixed(0.14 + level * 0.06)}).gain(${gain})`,
        summary: { synth, notes, gain },
    };
}

function growVoice(level: number, index: number, draw: (limit: number) => number): GardenPatch {
    const synth = oneOf(['triangle', 'sawtooth'], draw);
    const vowel = oneOf(['a', 'e', 'i', 'o', 'u'], draw);
    const vowelNotes = index % 3 === 0 ? ['~', 'g4', '~', 'eb4']
        : index % 3 === 1 ? ['c4', '~', 'eb4', '~']
            : ['~', 'bb3', '~', 'c4'];
    if (level === 2) replaceAt(vowelNotes, 3, oneOf(['c4', 'f4', 'g4'], draw));
    const notes = vowelNotes.join(' ');
    const gain = fixed(0.102 + index * 0.003 + draw(5) * 0.006);
    return {
        source: `note("${notes}").s("${synth}").vowel("${vowel}").att(0.065).decay(0.24).rel(0.24).lpf(${1200 + draw(850)}).room(0.18).slow(${level === 2 ? 2 : 4}).gain(${gain})`,
        summary: { synth, notes, gain },
    };
}

function growFx(level: number, index: number, draw: (limit: number) => number): GardenPatch {
    const synth = oneOf(['pink', 'white'], draw);
    const texture = ['~', '~', '~', '~', '~', '~', '~', '~'];
    replaceAt(texture, 5 + index % 3, synth);
    if (level === 2) replaceAt(texture, 3, synth);
    const notes = texture.join(' ');
    const gain = fixed(0.052 + index * 0.003 + draw(5) * 0.004);
    return {
        source: `s("${notes}").att(0.06).decay(0.19).rel(0.14).hpf(${1300 + draw(950)}).lpf(4800).room(0.25).delay(${fixed(0.11 + level * 0.04)}).delayfeedback(0.18).slow(2).gain(${gain})`,
        summary: { synth, notes, gain },
    };
}

const grow = { drums: growDrums, bass: growBass, melody: growMelody, voice: growVoice, fx: growFx } as const;

/** No project, process or audio state is read or changed by the portable plan. */
export function buildStudioGardenPatch(raw: unknown): GardenPatchResult {
    const checked = gardenPatchPlanSchema.safeParse(raw);
    if (!checked.success) return {
        ok: false,
        message: 'Use a version 1 Garden plan with a track, a 1–40 character seed (letters, numbers, hyphens or underscores), a depth, and a branch from 0 to 8.',
    };
    const plan = checked.data;
    const draw = seededRandom(`garden-v1|${plan.trackId}|${plan.seed}|${plan.depth}|${plan.branch}`);
    const patch = grow[plan.trackId](mutation[plan.depth], plan.branch, draw);
    if (!validateStrudelDraft(patch.source).ok) return { ok: false, message: 'The generated Garden patch did not pass Studio validation.' };
    return { ok: true, plan, ...patch };
}
