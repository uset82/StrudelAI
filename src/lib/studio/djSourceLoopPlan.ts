import { z } from 'zod';
import { listDjDownloads } from '../dj/downloadCatalog';
import { listStudioDjTracks } from './djSetPlan';

// Publish the same allowlist in the CLI/MCP schema that the browser checks.
// A catalog ID is a credit reference, not a URL or proof of a local import.
const sourceId = z.enum([...listStudioDjTracks(), ...listDjDownloads()].map(entry => entry.id));
const seconds = z.number().nonnegative();
const loopSchema = z.strictObject({ startSec: seconds, endSec: seconds, enabled: z.boolean() })
    .refine(({ startSec, endSec }) => endSec > startSec, 'Loop end must be after loop start.');
const fields = { deck: z.enum(['A', 'B']), sourceId: sourceId.optional(), loop: loopSchema.optional() };
const hasEdit = (value: { sourceId?: string; loop?: unknown }) => value.sourceId !== undefined || value.loop !== undefined;
export const djSourceLoopInputSchema = z.strictObject(fields).refine(hasEdit, 'Choose a source or set a loop.');
const planSchema = z.strictObject({ version: z.literal(1), ...fields }).refine(hasEdit, 'Choose a source or set a loop.');
export type DjSourceLoopPlan = z.infer<typeof planSchema>;

export function buildDjSourceLoopPlan(raw: unknown): { ok: true; plan: DjSourceLoopPlan } | { ok: false; message: string } {
    const result = planSchema.safeParse(raw);
    return result.success ? { ok: true, plan: result.data } : {
        ok: false, message: 'Choose deck A or B, a bundled or reviewed catalog ID, or a loop with start before end.',
    };
}

/** Check the actual decoded recording, including when saving an inactive loop. */
export function validateDjLoopDuration(loop: unknown, duration: number): boolean {
    const checked = loopSchema.safeParse(loop);
    return checked.success && Number.isFinite(duration) && duration > 0 && checked.data.endSec <= duration;
}
