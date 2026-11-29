import { z } from 'zod';
import demoTracks from '../dj/demo-tracks.json';
import { studioDjTransitionInput } from './transitionPlan';

const demoTrackId = z.enum(['dj-demo-extended', 'dj-demo-drama']);
type DjDemoTrackId = z.infer<typeof demoTrackId>;
// Include both legal assignments in the published JSON schema, rather than
// hiding the distinct-track requirement in a runtime-only refinement.
const decks = z.discriminatedUnion('A', [
    z.strictObject({ A: z.literal('dj-demo-extended'), B: z.literal('dj-demo-drama') }),
    z.strictObject({ A: z.literal('dj-demo-drama'), B: z.literal('dj-demo-extended') }),
]);
export const djSetInputSchema = z.strictObject({ decks, transition: studioDjTransitionInput });
export const djSetPlanSchema = djSetInputSchema.extend({ version: z.literal(1) });
export type StudioDjSetPlan = z.infer<typeof djSetPlanSchema>;

export type StudioDjDemoTrack = {
    id: DjDemoTrackId;
    title: string;
    artist: string;
    bpm: number;
    license: 'CC0-1.0';
    sourcePage: string;
    licenseUrl: string;
};

/** Artist/title, authored BPM and provenance only. No resolved media URL or path. */
export function listStudioDjTracks(): StudioDjDemoTrack[] {
    const tracks: StudioDjDemoTrack[] = [];
    for (const { id, title, artist, bpm, license, sourcePage, licenseUrl } of demoTracks) {
        const known = demoTrackId.safeParse(id);
        if (known.success && license === 'CC0-1.0') {
            tracks.push({ id: known.data, title, artist, bpm, license, sourcePage, licenseUrl });
        }
    }
    return tracks;
}

type BuildResult = { ok: true; plan: StudioDjSetPlan; tracks: Record<'A' | 'B', StudioDjDemoTrack> }
    | { ok: false; message: string };

/** Describe a bundled set only; never read audio, time, or the playing decks. */
export function buildStudioDjSetPlan(raw: unknown): BuildResult {
    const checked = djSetPlanSchema.safeParse(raw);
    if (!checked.success) {
        return { ok: false, message: 'Choose two distinct bundled demo tracks and a 4-, 8-, or 16-bar transition.' };
    }
    const plan = checked.data;
    const catalog = listStudioDjTracks();
    const A = catalog.find(({ id }) => id === plan.decks.A);
    const B = catalog.find(({ id }) => id === plan.decks.B);
    if (!A || !B) return { ok: false, message: 'A demo track in this plan is unavailable.' };
    return { ok: true, plan, tracks: { A, B } };
}
