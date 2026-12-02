import { z } from 'zod';
import { gardenPatchControlsSchema, gardenTargetSchema, gardenTimbreSchema } from './gardenComparison';
import { buildMutationForest, seededGenome, type TrackGenome } from '../synplant/genome';
import { isDrumKitId, type DrumKitId } from '../audio/githubDrumCatalog';

const genome = z.object({
    id: z.string(), seedKey: z.string().optional(), trackId: z.enum(['bass', 'drums', 'melody', 'voice', 'fx']),
    notes: z.string(), synth: z.string(), vowel: z.string(),
    drumKit: z.string().transform((v): DrumKitId | undefined => (isDrumKitId(v) ? v : undefined)).optional(),
    drumGroove: z.number().int().min(0).max(32).optional(),
    drumDepth: z.enum(['gentle', 'wild', 'chaos']).optional(),
    drumTake: z.number().int().min(0).max(16).optional(),
    slow: z.number(), gain: z.number(), room: z.number(), delay: z.number(), lpf: z.number(), density: z.number(), spice: z.number(),
    attack: z.number().optional(), decay: z.number().optional(), resonance: z.number().optional(),
    detune: z.number().optional(), fmDepth: z.number().optional(), fmRatio: z.number().optional(),
    controls: gardenPatchControlsSchema.optional(), fx: z.array(z.enum(['filter', 'reverb', 'delay', 'neuro'])).optional(),
});
const radii = z.array(z.number().min(0).max(1)).length(12);
const candidate = z.object({ id: z.string(), timbre: gardenTimbreSchema });
const snapshotSchema = z.object({
    seed: z.string(), depth: z.enum(['gentle', 'wild', 'chaos']), plantRevision: z.number().int().positive(),
    target: gardenTargetSchema, selectedBranch: z.number().int().min(0).max(11),
    selectedSlot: z.enum(['Original', 'A', 'B', 'C']),
    candidates: z.object({ A: candidate, B: candidate, C: candidate }).nullable(),
    slotSeeds: z.object({ Original: genome, A: genome, B: genome, C: genome }),
    slotRadii: z.object({ Original: radii, A: radii, B: radii, C: radii }),
    grownTrackPattern: z.string().nullable(),
});
const sessionSchema = z.object({
    snapshot: snapshotSchema,
    names: z.array(z.string()).length(3).nullable(),
    wheel: z.number().min(0).max(1).nullable(),
    forest: z.array(genome).max(32), forestKey: z.string().nullable(),
});
export type GardenSessionSnapshot = z.infer<typeof snapshotSchema>;
export type GardenSession = z.infer<typeof sessionSchema>;

export function readGardenSession(projectId?: string): GardenSession | null {
    if (!projectId || typeof window === 'undefined') return null;
    try {
        const data = localStorage.getItem('synplant:session:v1:' + projectId);
        if (!data) return null;
        const parsed = sessionSchema.safeParse(JSON.parse(data));
        if (!parsed.success) return null;
        const { snapshot } = parsed.data;
        if (snapshot.slotSeeds.Original.trackId !== snapshot.target.trackId ||
            (snapshot.selectedSlot !== 'Original' && !snapshot.candidates)) return null;
        // Rescue sessions stuck below -20 dB from the legacy -60..+6 dB linear slider curve.
        for (const slot of ['Original', 'A', 'B', 'C'] as const) {
            const vol = snapshot.slotSeeds[slot].controls?.volumeDb;
            if (typeof vol === 'number' && vol < -20 && vol !== -60) {
                snapshot.slotSeeds[slot].controls = { ...snapshot.slotSeeds[slot].controls, volumeDb: 0 };
            }
        }
        // Upgrade legacy synthetic 'pink' drum forests saved before real GitHub drum kits shipped.
        if (snapshot.target.trackId === 'drums' && parsed.data.forest.every(item => !item.drumKit)) {
            if (!snapshot.slotSeeds.Original.drumKit) {
                const upgraded = seededGenome('drums', snapshot.seed, snapshot.depth);
                snapshot.slotSeeds.Original = { ...snapshot.slotSeeds.Original, drumKit: upgraded.drumKit, drumGroove: upgraded.drumGroove, drumDepth: upgraded.drumDepth, drumTake: upgraded.drumTake, notes: upgraded.notes };
            }
            parsed.data.forest = buildMutationForest(snapshot.slotSeeds.Original, snapshot.depth);
            parsed.data.forestKey = parsed.data.forest[0]?.id ?? null;
        }
        return parsed.data;
    } catch { return null; }
}

export function writeGardenSession(projectId: string | undefined, session: GardenSession) {
    if (!projectId) return;
    try { localStorage.setItem('synplant:session:v1:' + projectId, JSON.stringify(session)); } catch { /* Private storage can be unavailable. */ }
}

export function subsoilStarter(): GardenSessionSnapshot {
    const seed: TrackGenome = { ...seededGenome('bass', 'subsoil', 'wild'), synth: 'square',
        controls: { tuningCents: 333, atonality: 0.49, effect: 0.45, releaseSeconds: 3.12, volumeDb: 0 } };
    const growth = [0.86, 0.95, 0.69, 0.82, 0.76, 0.92, 0.71, 0.89, 0.78, 0.91, 0.73, 0.84];
    return { seed: 'subsoil', depth: 'chaos', plantRevision: 1, target: { trackId: 'bass' },
        selectedBranch: 1, selectedSlot: 'Original', candidates: null, grownTrackPattern: null,
        slotSeeds: { Original: seed, A: seed, B: seed, C: seed },
        slotRadii: { Original: growth, A: [...growth], B: [...growth], C: [...growth] } };
}
