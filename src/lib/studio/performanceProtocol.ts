import { z } from 'zod';
import type { LiveTakeSnapshot } from './liveTake';
import { STUDIO_TRACKS } from './commands';

const bar = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** A place inside a bar: 1 is the downbeat, 4.5 the last off-beat. Quarter steps are sixteenth notes. */
export const liveBeatSchema = z.number().min(1).max(4.75).multipleOf(.25);
/** How long a mixer move stays before the control goes back to where it was. */
export const liveHoldSchema = z.number().min(.25).max(64).multipleOf(.25);
/** Whole bars, or parts of one: .25 is one beat. */
export const liveDurationSchema = z.number().min(.0625).max(256).multipleOf(.0625);
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const liveTimingSchema = z.strictObject({
    takeId: requestId,
    afterBar: bar,
    quantize: z.enum(['next_beat', 'next_bar', 'next_phrase']),
    beat: liveBeatSchema.optional(),
    forBeats: liveHoldSchema.optional(),
}).refine(timing => timing.beat === undefined || timing.quantize !== 'next_beat', {
    message: 'next_beat finds its own beat. Use beat with next_bar or next_phrase.', path: ['beat'],
});
export const liveRampSchema = z.strictObject({
    trackId: z.enum(STUDIO_TRACKS),
    from: z.number().min(0).max(1),
    durationBars: liveDurationSchema,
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
        takeId: take.takeId,
        bar: take.bar,
        section: take.section.slice(0, maxLabel),
        recording: take.recording,
        state: take.state,
        endBar: take.endBar,
        elapsedSeconds: take.elapsedSeconds,
        next: take.next && {
            requestId: take.next.requestId,
            label: take.next.label.slice(0, maxLabel),
            targetBar: take.next.targetBar,
            ...(take.next.beat !== undefined ? { beat: take.next.beat } : {}),
        },
        ledger: take.ledger.slice(-recentEntries).map(entry => ({
            requestId: entry.requestId,
            label: entry.label.slice(0, maxLabel),
            bar: entry.bar,
            ...(entry.beat !== undefined ? { beat: entry.beat } : {}),
            seconds: entry.seconds,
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
    next: z.strictObject({requestId, label: z.string().max(maxLabel), targetBar: bar, beat: liveBeatSchema.optional()}).nullable(),
    ledger: z.array(z.strictObject({
        requestId, label: z.string().max(maxLabel), bar, beat: liveBeatSchema.optional(), seconds: z.number().nonnegative(),
        changes: z.array(z.strictObject({ track: z.string().max(80), kind: z.string().max(80),
            value: z.union([z.string().max(32768), z.number(), z.boolean()]) })).max(24),
    })).max(recentEntries),
});
