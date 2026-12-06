import { z } from 'zod';
import { STUDIO_TRACKS } from './commands';

const bar = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const liveTimingSchema = z.strictObject({
    takeId: requestId,
    afterBar: bar,
    quantize: z.enum(['next_bar', 'next_phrase']),
});
export const liveRampSchema = z.strictObject({
    trackId: z.enum(STUDIO_TRACKS),
    from: z.number().min(0).max(1),
    durationBars: z.number().int().min(1).max(256),
});
export const liveCommandSchema = z.strictObject({
    timing: liveTimingSchema,
    ramps: z.array(liveRampSchema).min(1).max(5).optional(),
});
export type LiveCommandOptions = z.infer<typeof liveCommandSchema>;
export const liveTakeSnapshotSchema = z.strictObject({
    takeId: z.string().max(80), bar, section: z.string().max(160),
    recording: z.boolean(), state: z.enum(['idle', 'running', 'tail', 'ended']),
    endBar: bar, elapsedSeconds: z.number().nonnegative(),
    next: z.strictObject({requestId, label: z.string().max(160), targetBar: bar}).nullable(),
    ledger: z.array(z.strictObject({
        requestId, label: z.string().max(160), bar, seconds: z.number().nonnegative(),
        changes: z.array(z.strictObject({ track: z.string().max(80), kind: z.string().max(80),
            value: z.union([z.string().max(32768), z.number(), z.boolean()]) })).max(24),
    })).max(12),
});
