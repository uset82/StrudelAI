/**
 * Frozen Phase-0 Cross-Lane Contracts for StrudelAI Live AI DJ & Championship (`DJ4.00–DJ4.96`).
 *
 * Owner: `antigravity` (`shared` in `agents.manifest.json`).
 * Consumers: `workbuddy`, `deepseek`, `zcode` (read-only import; request changes via `thedelegator`).
 */

import type { SoundReading } from '@/lib/audio/loudness';
import type { InstrumentType } from '@/types/sonic';

// ── 1. Session Resilience, Startup Acks & Common Monotonic Timeline ─────────

export const PERFORMANCE_TIMELINE_MILESTONES = [
    'pairing',
    'audio_unlock',
    'sample_ready',
    'bar_1',
    'cmd_received',
    'cmd_scheduled',
    'cmd_armed',
    'cmd_applied',
    'audible_verified',
    'control_disconnected',
    'control_restored',
    'revoked',
] as const;

export type PerformanceTimelineMilestone = (typeof PERFORMANCE_TIMELINE_MILESTONES)[number];

export interface PerformanceTimelineEvent {
    id: string;
    milestone: PerformanceTimelineMilestone;
    /** Monotonic timestamp in milliseconds (`performance.now()` or epoch-anchored relative ms). */
    atMs: number;
    bar: number | null;
    beat: number | null;
    meter: string;
    bpm: number;
    requestId?: string;
    deltaMs?: number | null;
    deltaBars?: number | null;
    /** Explicitly marks an unmeasured hop rather than substituting 0. */
    missingObservation?: boolean;
    note?: string;
}

export interface PerformerIntentNote {
    id: string;
    intendedBar: number;
    beat?: number;
    action: string;
    status: 'executed' | 'postponed' | 'abandoned';
    reason?: string;
    relatedRequestId?: string;
}

export interface CommandUpdateItemResult {
    requestId: string;
    accepted: boolean;
    status?: 'applied' | 'completed' | 'cancelled' | 'expired';
    errorCode?: string;
    reason?: string;
}

export interface EarlyMoveRejectionDetail {
    earliestSafeBar: number;
    retryAfterMs: number;
    reason: string;
}

export interface ControllerOwnershipView {
    state: 'ai_active' | 'disconnected_holding' | 'musician_override' | 'idle';
    clientLabel?: string;
    lastSyncAgoMs?: number;
    expiresAt?: number | null;
    controlExpiresAt?: number | null;
}

// ── 2. FOH StudioEars v3 (<60 Hz Sub-Bass), Post-Limiter & Speaker Health ───

export type FohTapPoint =
    | 'pre_limiter'
    | 'post_limiter_master'
    | 'speaker_clock'
    | 'decoded_capture';

/** 4-band FOH breakdown in dBFS separating true sub-bass (<60 Hz) from upper-bass punch (60-200 Hz). */
export interface FohBandsV3 {
    /** True sub-bass energy strictly below 60 Hz. */
    sub: number;
    /** Upper-bass / kick body punch between 60 Hz and 200 Hz. */
    lowMid: number;
    /** Midrange clarity between 200 Hz and 4000 Hz. */
    mid: number;
    /** High-frequency air & transients above 4000 Hz. */
    high: number;
}

export interface HearingMetadataV3 {
    tapPoint: FohTapPoint;
    windowSec: number;
    ageMs: number;
    /** Fraction (0..1) of the requested window with valid audio frames. */
    coverageRatio: number;
    /** Sample tokens that failed to download/decode (never conflated with silent channels). */
    missingSamples: string[];
    /** Valid loaded stems currently resting or muted. */
    silentStems: InstrumentType[];
    staleDuringReconnect?: boolean;
}

export interface BeforeAfterCueDelta {
    requestId?: string;
    affectedPart: InstrumentType | 'deck_a' | 'deck_b' | 'master';
    actualBar: number;
    deltaLufs: number;
    deltaSubDb: number;
    clearBefore?: number;
    clearAfter?: number;
    uncertainty: 'low' | 'medium' | 'high';
    staleDuringReconnect?: boolean;
}

export interface SpeakerHealthReport {
    underrunCount: number;
    underrunTotalMs: number;
    lastUnderrunAtMs: number | null;
    /** Intentional 1-beat/2-beat musical pauses excluded from hardware dropout counts. */
    intentionalRestCount: number;
    captureMode: 'off' | 'wav' | 'wav_video';
    latencyHintSec: number;
    status: 'healthy' | 'degraded' | 'stalled';
}

export interface HearingV3Summary {
    mix: SoundReading & { bands: FohBandsV3; crestFactorDb?: number };
    postLimiter?: SoundReading & { bands: FohBandsV3 };
    meta: HearingMetadataV3;
    speakerHealth?: SpeakerHealthReport;
    beforeAfterDelta?: BeforeAfterCueDelta;
    /** True only when a sub-octave bass stem is active yet <60 Hz energy collapses unexpectedly (not during breakdowns). */
    subBassCollapseWarning?: boolean;
}

// ── 3. Permissioned Crate, 4-Stem Decks & View-Independent Hybrid Engine ────

export const DJ_STEM_IDS = ['drums', 'bass', 'vocals', 'other'] as const;
export type DjStemId = (typeof DJ_STEM_IDS)[number];

export type DjDeckId = 'A' | 'B';
export type DeckPlaybackMode = 'stereo' | 'stems';

export const DJ_TRANSITION_BARS_V4 = [4, 8, 16, 32] as const;
export type DjTransitionBarsV4 = (typeof DJ_TRANSITION_BARS_V4)[number];

export const DJ_TRANSITION_STYLES_V4 = [
    'eq_bass_swap',
    'filter_blend',
    'dub_echo_out',
    'hard_cut',
    'loop_roll_build',
    'spinback',
] as const;
export type DjTransitionStyleV4 = (typeof DJ_TRANSITION_STYLES_V4)[number];

export interface CrateStemAsset {
    stem: DjStemId;
    sha256: string;
    /** Crate-relative identifier only; never a raw OS filesystem path. */
    assetRef: string;
    downbeatOffsetMs: number;
    lufs: number;
    peakDbfs: number;
    residualDriftDb?: number;
}

/** Opaque, prompt-injection-safe track metadata shared with paired AIs. Never carries local OS paths. */
export interface CrateTrackEntry {
    trackId: string;
    title: string;
    artist: string;
    license: string;
    licenseUrl?: string;
    sha256: string;
    durationSec: number;
    bpm: number;
    bpmVerified: boolean;
    downbeatSec: number;
    musicalKey: string;
    camelotKey: string;
    integratedLufs: number;
    phraseBars: number;
    cuePointsSec: number[];
    stems?: Partial<Record<DjStemId, CrateStemAsset>>;
}

export interface CrateManifestV1 {
    version: 1;
    crateId: string;
    analysisVersion: string;
    frozenAtIso: string;
    manifestSha256: string;
    tracks: CrateTrackEntry[];
}

export interface DeckStemControlState {
    muted: boolean;
    solo: boolean;
    gain: number;
}

export interface HybridDeckSnapshot {
    deck: DjDeckId;
    trackId: string | null;
    title: string | null;
    playing: boolean;
    mode: DeckPlaybackMode;
    bpm: number | null;
    effectiveBpm: number | null;
    musicalKey: string | null;
    camelotKey: string | null;
    keyLock: boolean;
    positionSec: number;
    durationSec: number;
    cueSec: number | null;
    loopActive: boolean;
    eq: { low: number; mid: number; high: number };
    filter: number;
    fader: number;
    stems: Record<DjStemId, DeckStemControlState>;
    /** True when audible in the audience mix (cannot hot-swap audio source while recording). */
    onAir: boolean;
}

export interface HybridMasterSnapshot {
    crossfader: number;
    deckA: HybridDeckSnapshot;
    deckB: HybridDeckSnapshot;
    codeStemsActive: InstrumentType[];
    transitionState: 'idle' | 'scheduled' | 'running';
    transitionStyle: DjTransitionStyleV4 | null;
    cueIsolated: boolean;
    recordingActive: boolean;
    recordingElapsedSec: number;
}

/** View-independent hybrid DJ + 4-stem + Code audio port implemented by WorkBuddy and consumed by ZCode & Antigravity. */
export interface HybridDjEnginePort {
    getSnapshot(): HybridMasterSnapshot;
    subscribe(listener: (snapshot: HybridMasterSnapshot) => void): () => void;
    loadTrack(deck: DjDeckId, trackId: string): Promise<{ ok: boolean; reason?: string }>;
    setDeckMode(deck: DjDeckId, mode: DeckPlaybackMode): { ok: boolean; reason?: string };
    setStemState(deck: DjDeckId, stem: DjStemId, patch: Partial<DeckStemControlState>): { ok: boolean; reason?: string };
    restoreAllStems(deck: DjDeckId): { ok: boolean; reason?: string };
    setKeyLock(deck: DjDeckId, enabled: boolean): { ok: boolean; reason?: string };
    setDeckPlay(deck: DjDeckId, playing: boolean, atAudioTime?: number): boolean;
    setCrossfader(value: number): void;
    scheduleHybridTransition(input: {
        from: DjDeckId;
        bars: DjTransitionBarsV4;
        style: DjTransitionStyleV4;
        targetBar?: number;
        meter?: string;
    }): { ok: boolean; targetAudioTime?: number; reason?: string };
    cancelTransition(reason?: string): void;
    stopAllDecks(): void;
}

// ── 4. Universal MCP v1.4 HUD, Atomic Bundles & 3-Round Championship ────────

export interface SegmentedLatencyBreakdown {
    modelThinkMs: number | null;
    ideTransportMs: number | null;
    engineScheduleDelayMs: number | null;
    audibleVerifyMs: number | null;
    unmeasuredMs: number | null;
}

export interface StudioHudV14 {
    protocolVersion: '1.4';
    bar: number;
    beat: number;
    meter: string;
    bpm: number;
    nextSafeBar: number;
    leadTimeMs: number;
    leadTimeBars: number;
    decks: { A: HybridDeckSnapshot; B: HybridDeckSnapshot };
    codeTracks: Record<InstrumentType, { active: boolean; muted: boolean; gain: number }>;
    queuedMoves: Array<{
        requestId: string;
        targetBar: number;
        beat: number;
        kind: 'code' | 'mixer' | 'deck' | 'stem' | 'transition' | 'bundle';
        label?: string;
    }>;
    controller: ControllerOwnershipView;
    audioHealth: SpeakerHealthReport;
    ears: HearingV3Summary | null;
}

export interface AtomicBundleScheduleInput {
    idempotencyKey: string;
    targetBar: number;
    beat?: number;
    label?: string;
    deckOps?: Array<{
        deck: DjDeckId;
        action: 'load' | 'play' | 'pause' | 'cue' | 'loop' | 'eq' | 'filter' | 'fader' | 'key_lock' | 'mode';
        value?: string | number | boolean;
        band?: 'low' | 'mid' | 'high';
    }>;
    stemOps?: Array<{
        deck: DjDeckId;
        stem: DjStemId | 'all';
        action: 'mute' | 'solo' | 'gain' | 'restore';
        value?: number | boolean;
    }>;
    transition?: {
        from: DjDeckId;
        bars: DjTransitionBarsV4;
        style: DjTransitionStyleV4;
    };
    codeEdits?: Array<{ trackId: InstrumentType; source: string }>;
    mixerOps?: Array<{ trackId: InstrumentType | 'master'; control: string; value: number; durationBars?: number }>;
}

export type ChampionshipRoundId = 'perfect_set' | 'live_challenge' | 'recovery_challenge';

export const CHAMPIONSHIP_ROUND_WEIGHTS: Readonly<
    Record<ChampionshipRoundId, Readonly<{ listening: number; technical: number }>>
> = Object.freeze({
    perfect_set: Object.freeze({ listening: 0.7, technical: 0.3 }),
    live_challenge: Object.freeze({ listening: 0.5, technical: 0.5 }),
    recovery_challenge: Object.freeze({ listening: 0.4, technical: 0.6 }),
});

export interface ChampionshipRunManifest {
    schemaVersion: 3;
    round: ChampionshipRoundId;
    taskId: string;
    rubricVersion: string;
    model: string;
    modelVersion: string;
    ide: string;
    ideVersion: string;
    extensionVersion: string;
    toolSetHash: string;
    gitRevision: string;
    promptHash: string;
    crateSha256: string;
    prepBudgetSec: number;
    audioDevice: string;
    sampleRate: number;
    recordingSettings: string;
    startedAtIso: string;
}

export interface ChampionshipBlindBallot {
    ballotId: string;
    blindEntryId: string;
    judgeId: string;
    round: ChampionshipRoundId;
    groove: number;
    musicalDevelopment: number;
    originality: number;
    transitions: number;
    challengeResponse: number;
    /** Overall 0..100 blind listening score. */
    listeningScore: number;
    allowTie?: boolean;
}

export interface ChampionshipRoundEvaluation {
    round: ChampionshipRoundId;
    listeningScore: number | null;
    technicalScore: number | null;
    combinedScore: number | null;
    status: 'scored' | 'held_incomplete_evidence' | 'failed_attempt' | 'non_comparable';
    holdReasons: string[];
}

export interface ChampionshipOverallSummary {
    entrantKey: string;
    rounds: Record<ChampionshipRoundId, ChampionshipRoundEvaluation>;
    overallScore: number | null;
    peoplesScore: number | null;
    technicalScore: number | null;
    displayOverall: string | null;
    status: 'ranked' | 'held_incomplete_evidence';
    holdReasons: string[];
}

/**
 * Pure adaptive round score calculation (`DJ4.60`).
 * Never converts missing listening/technical evidence to 0 and never re-weights.
 * Example check: listening=90, technical=70 -> perfect_set=84, live_challenge=80, recovery_challenge=78.
 */
export function computeAdaptiveRoundScore(
    round: ChampionshipRoundId,
    listeningScore: number | null,
    technicalScore: number | null,
): number | null {
    if (
        listeningScore === null ||
        technicalScore === null ||
        !Number.isFinite(listeningScore) ||
        !Number.isFinite(technicalScore)
    ) {
        return null;
    }
    const clampedL = Math.max(0, Math.min(100, listeningScore));
    const clampedT = Math.max(0, Math.min(100, technicalScore));
    const w = CHAMPIONSHIP_ROUND_WEIGHTS[round];
    return clampedL * w.listening + clampedT * w.technical;
}

/**
 * Unrounded equal average across all 3 championship rounds (`84, 80, 78 -> 80.666...`, displayed `80.67`).
 * Returns `null` if any round is missing or incomplete.
 */
export function computeOverallChampionshipScore(
    roundScores: Partial<Record<ChampionshipRoundId, number | null>>,
): { raw: number; displayed: string } | null {
    const ordered: ChampionshipRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];
    const values: number[] = [];
    for (const id of ordered) {
        const v = roundScores[id];
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        values.push(v);
    }
    const raw = (values[0] + values[1] + values[2]) / 3;
    return { raw, displayed: raw.toFixed(2) };
}
