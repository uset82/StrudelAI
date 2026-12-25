import type { LiveCueStatus } from './liveTake';
import type { TakeCheckReport } from './takeArchive';

/** The browser's own count of the moments when the speakers ran out of sound. */
export type DropoutReading = { events: number; seconds: number; watchedSeconds: number; at: number };
export type DropoutCount = { dropouts: number | null; dropoutMs: number | null };

// Chromium's counter. TypeScript's DOM library doesn't describe it yet.
type PlaybackStats = { underrunEvents: number; underrunDuration: number; totalDuration: number };

/** Null in browsers that don't count dropouts. */
export function readDropouts(context: BaseAudioContext): DropoutReading | null {
    const stats = (context as BaseAudioContext & { playbackStats?: PlaybackStats }).playbackStats;
    if (!stats || ![stats.underrunEvents, stats.underrunDuration, stats.totalDuration].every(Number.isFinite)) return null;
    return {
        events: stats.underrunEvents,
        seconds: stats.underrunDuration,
        watchedSeconds: stats.totalDuration,
        at: context.currentTime,
    };
}

// The counter updates about once a second. It stands still while the tab is hidden and never
// catches up, so "none counted" means "none" only when it watched the whole take.
const UNWATCHED_SECONDS = 2;

export function dropoutsBetween(start: DropoutReading | null, end: DropoutReading | null): DropoutCount {
    const notMeasured = { dropouts: null, dropoutMs: null };
    if (!start || !end || end.events < start.events) return notMeasured;
    const dropouts = end.events - start.events;
    const unwatched = (end.at - start.at) - (end.watchedSeconds - start.watchedSeconds);
    if (dropouts === 0 && unwatched > UNWATCHED_SECONDS) return notMeasured;
    return { dropouts, dropoutMs: Math.round((end.seconds - start.seconds) * 1000) };
}

/** Expired cues and clipping damage the recording. Late cues and dropouts are only heard in the room. */
export function buildTakeCheckReport({ cues, peakDbfs, lateQueriesLastSec, dropouts, drumSampleStatus }: {
    cues: Pick<LiveCueStatus, 'status' | 'lateMs'>[];
    peakDbfs: number | null;
    lateQueriesLastSec: number;
    dropouts: DropoutCount;
    drumSampleStatus: TakeCheckReport['drumSampleStatus'];
}): TakeCheckReport {
    const cuesExpired = cues.filter(cue => cue.status === 'expired').length;
    const maxLateMs = cues.reduce((max, cue) => Math.max(max, cue.lateMs ?? 0), 0);
    const clipped = peakDbfs !== null && peakDbfs > -0.05;
    return {
        verdict: cuesExpired > 0 || clipped ? 'fail'
            : maxLateMs > 25 || lateQueriesLastSec > 0 || (dropouts.dropouts ?? 0) > 0 ? 'warn' : 'pass',
        cuesApplied: cues.filter(cue => cue.status === 'applied').length,
        cuesExpired,
        cuesTotal: cues.length,
        maxLateMs,
        lateQueriesLastSec,
        peakDbfs,
        clipped,
        ...dropouts,
        drumSampleStatus,
        checkedAt: Date.now(),
    };
}

export function dropoutLabel({ dropouts, dropoutMs }: Pick<TakeCheckReport, 'dropouts' | 'dropoutMs'>): string {
    if (dropouts === null || dropouts === undefined) return 'not measured';
    return dropouts === 0 ? '0' : `${dropouts} (${dropoutMs} ms), speakers only`;
}
