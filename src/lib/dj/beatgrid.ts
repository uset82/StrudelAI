export interface DjBeatgrid {
    bpm: number | null;
    downbeatSec: number | null;
}

export const DJ_GRID_MIN_BPM = 40;
export const DJ_GRID_MAX_BPM = 240;

export function parseDjBeatgrid(payload: unknown, durationSec: number): DjBeatgrid | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const data = payload as Record<string, unknown>;
    const bpm = data.bpm ?? null;
    const milliseconds = data.downbeatMs;
    if (milliseconds != null && typeof milliseconds !== 'number') return null;
    const downbeat = data.downbeatSec ?? data.downbeat ?? (typeof milliseconds === 'number' ? milliseconds / 1000 : null);
    if (bpm !== null && (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < DJ_GRID_MIN_BPM || bpm > DJ_GRID_MAX_BPM)) return null;
    if (downbeat !== null && (typeof downbeat !== 'number' || !Number.isFinite(downbeat) || downbeat < 0 || downbeat >= durationSec)) return null;
    return bpm === null && downbeat === null ? null : { bpm, downbeatSec: downbeat };
}

/** The beat nearest to a place in the track. */
export function nearestBeat(bpm: number, downbeatSec: number, sec: number) {
    const beat = 60 / bpm;
    return downbeatSec + Math.max(Math.ceil(-downbeatSec / beat), Math.round((sec - downbeatSec) / beat)) * beat;
}

/**
 * The place nearest to `toSec` that lies on the same part of its beat as `fromSec`. A jump there keeps the count:
 * pressed a moment late it lands a moment after the cue, pressed early a moment before it.
 */
export function keepBeat(bpm: number, fromSec: number, toSec: number) {
    const beat = 60 / bpm, apart = (fromSec - toSec) / beat, at = toSec + (apart - Math.round(apart)) * beat;
    return at < 0 ? at + beat : at;
}

export interface DjPhaseTimeline {
    bpm: number;
    downbeatSec: number;
    positionSec: number;
    durationSec: number;
    playbackRate: number;
}

/** Plans one aligned beat pair on the shared audio clock. Tempo must already match. */
export function planDjPhaseAlignment(
    now: number,
    leader: DjPhaseTimeline,
    follower: DjPhaseTimeline,
    leadSeconds = 0.060,
) {
    const valid = (t: DjPhaseTimeline) => Number.isFinite(t.bpm) && t.bpm > 0 &&
        Number.isFinite(t.downbeatSec) && t.downbeatSec >= 0 && t.downbeatSec < t.durationSec &&
        Number.isFinite(t.positionSec) && t.positionSec >= 0 && t.positionSec < t.durationSec &&
        Number.isFinite(t.playbackRate) && t.playbackRate > 0;
    if (!Number.isFinite(now) || now < 0 || !Number.isFinite(leadSeconds) || leadSeconds <= 0 ||
        !valid(leader) || !valid(follower)) return null;
    const leaderBeat = 60 / leader.bpm;
    const followerBeat = 60 / follower.bpm;
    const clockPeriod = leaderBeat / leader.playbackRate;
    if (Math.abs(clockPeriod - followerBeat / follower.playbackRate) > 0.00001) return null;

    const nextLeaderBeat = Math.max(0, Math.ceil((leader.positionSec + leadSeconds * leader.playbackRate - leader.downbeatSec) / leaderBeat));
    const leaderOffset = leader.downbeatSec + nextLeaderBeat * leaderBeat;
    const wait = (leaderOffset - leader.positionSec) / leader.playbackRate;
    // Don't wait several bars for a marker that is far ahead or seek past the end.
    if (leaderOffset >= leader.durationSec || wait < 0 || wait > clockPeriod + leadSeconds + 1e-6) return null;

    const followerPredicted = follower.positionSec + wait * follower.playbackRate;
    const nextFollowerBeat = Math.max(0, Math.round((followerPredicted - follower.downbeatSec) / followerBeat));
    const followerOffsetSec = follower.downbeatSec + nextFollowerBeat * followerBeat;
    if (followerOffsetSec >= follower.durationSec || Math.abs(followerOffsetSec - followerPredicted) > followerBeat * 0.51) return null;
    return { when: now + wait, followerOffsetSec, leaderBeatIndex: nextLeaderBeat, followerBeatIndex: nextFollowerBeat };
}
