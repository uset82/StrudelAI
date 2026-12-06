import { z } from 'zod';
import type { LiveTakeSnapshot } from './liveTake';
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
const maxLabel = 160;
const recentEntries = 12;

/** Keep browser heartbeats small even when the locally recorded score contains full revisions. */
export function sharedLiveTake(take: LiveTakeSnapshot): LiveTakeSnapshot {
    let remainingText = 16_384;
    return {
        ...take, section: take.section.slice(0, maxLabel),
        next: take.next && {...take.next, label: take.next.label.slice(0, maxLabel)},
        ledger: take.ledger.slice(-recentEntries).map(entry => ({
            ...entry, label: entry.label.slice(0, maxLabel),
            changes: entry.changes.map(change => {
                if (typeof change.value !== 'string') return change;
                if (change.value.length <= 4096 && change.value.length <= remainingText) {
                    remainingText -= change.value.length;
                    return change;
                }
                return {...change, value: `[${change.value.length} characters saved in the studio take log]`};
            }),
        })),
    };
}

export const liveTakeSnapshotSchema = z.strictObject({
    takeId: z.string().max(80), bar, section: z.string().max(maxLabel),
    recording: z.boolean(), state: z.enum(['idle', 'running', 'tail', 'ended']),
    endBar: bar, elapsedSeconds: z.number().nonnegative(),
    next: z.strictObject({requestId, label: z.string().max(maxLabel), targetBar: bar}).nullable(),
    ledger: z.array(z.strictObject({
        requestId, label: z.string().max(maxLabel), bar, seconds: z.number().nonnegative(),
        changes: z.array(z.strictObject({ track: z.string().max(80), kind: z.string().max(80),
            value: z.union([z.string().max(32768), z.number(), z.boolean()]) })).max(24),
    })).max(recentEntries),
});
