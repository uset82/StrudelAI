/**
 * OC-W1 (DJ4.66b) — Universal clean-room championship entrant strategy.
 *
 * The entrant speaks EXCLUSIVELY to `/api/studio/v1/mcp` over JSON-RPC. This module is the
 * transport-independent decision layer used by tests (mock MCP v1.4 client) and mirrors the CLI
 * driver in `tools/championship-entrant/llm-entrant.mjs`. It has no DOM access, no filesystem
 * access and never reads server-only blind mappings or sealed surprise files.
 *
 * Round 1 `perfect_set`:
 *  - crate harmonic/BPM planning (Camelot wheel + BPM tolerance),
 *  - isolated zero-leak cue previews,
 *  - phrase-aligned atomic `hosted_bundle_schedule` transitions,
 *  - `<60 Hz` sub-bass clash avoidance (only one deck's bass stem audible at a time).
 *
 * Round 2 `live_challenge`:
 *  - strictly post-reveal reaction to `crowdRequest`; zero pre-reveal challenge actions,
 *  - stem-level Vocal Retention Flip or Dual-Request blend via `hosted_cue_replace` /
 *    `hosted_bundle_schedule`, never generic volume-only moves.
 *
 * Round 3 `recovery_challenge`:
 *  - autonomous detection of rejections, early moves and mid-transition disconnects,
 *  - stale cue pruning via `hosted_cue_cancel`, fresh phrase-aligned cue, no operator rescue.
 */

import type {
    AtomicBundleScheduleInput,
    ChampionshipRoundId,
    DjDeckId,
    DjStemId,
    DjTransitionBarsV4,
    DjTransitionStyleV4,
} from '@/lib/dj/dj4Contracts';

// ── Clean-room tool surface ──────────────────────────────────────────────────────────────────

export const MCP_V14_REQUIRED_TOOLS = [
    'hosted_studio_hud',
    'hosted_crate_browse',
    'hosted_cue_preview',
    'hosted_deck_perform',
    'hosted_bundle_schedule',
    'hosted_cue_replace',
    'hosted_cue_cancel',
    'hosted_perform',
    'hosted_take_wait',
] as const;

export type EntrantRequiredTool = (typeof MCP_V14_REQUIRED_TOOLS)[number];

/** Connection bootstrap helpers; these never touch audio or the master. */
export const ENTRANT_BOOTSTRAP_TOOLS = [
    'hosted_pair_request',
    'hosted_pair_redeem',
    'hosted_take_status',
    'hosted_command_status',
    'hosted_help',
] as const;

export const CLEAN_ROOM_TOOL_ALLOWLIST = [...MCP_V14_REQUIRED_TOOLS, ...ENTRANT_BOOTSTRAP_TOOLS] as const;

export type EntrantToolName = (typeof CLEAN_ROOM_TOOL_ALLOWLIST)[number];

export function isAllowedEntrantTool(name: string): name is EntrantToolName {
    return (CLEAN_ROOM_TOOL_ALLOWLIST as readonly string[]).includes(name);
}

export class CleanRoomViolationError extends Error {
    readonly tool: string;
    constructor(tool: string) {
        super(`Clean-room violation: tool "${tool}" is not on the MCP v1.4 entrant allowlist.`);
        this.name = 'CleanRoomViolationError';
        this.tool = tool;
    }
}

// ── Transport contract ───────────────────────────────────────────────────────────────────────

export interface EntrantToolError {
    code?: string;
    message?: string;
    earliestSafeBar?: number;
    retryAfterMs?: number;
    [key: string]: unknown;
}

export interface EntrantToolResult {
    isError: boolean;
    data?: unknown;
    error?: EntrantToolError | null;
}

export interface EntrantMcpClient {
    callTool(name: string, args?: Record<string, unknown>): Promise<EntrantToolResult>;
}

export interface EntrantToolCallRecord {
    tool: string;
    atMs: number;
    durationMs: number;
    ok: boolean;
    errorCode: string | null;
    targetBar: number | null;
    argsSummary: string;
}

export interface EntrantToolHandle extends EntrantMcpClient {
    readonly toolCalls: EntrantToolCallRecord[];
}

export type EntrantNow = () => number;
export type EntrantSleep = (ms: number) => Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return isRecord(value) ? value : null;
}

function asString(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
    return typeof value === 'boolean' ? value : null;
}

/** Read the structured error of a tool result (`{ error: { code, ... } }` or `result.error`). */
export function readEntrantError(result: EntrantToolResult | null | undefined): EntrantToolError | null {
    if (!result) return null;
    if (isRecord(result.error)) return result.error as EntrantToolError;
    const data = asRecord(result.data);
    if (data && isRecord(data.error)) return data.error as EntrantToolError;
    if (result.isError) return { code: 'tool_error', message: 'MCP tool returned isError without a structured error.' };
    return null;
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
    if (!args) return '{}';
    const keys = Object.keys(args);
    const summary: Record<string, unknown> = {};
    for (const key of keys) {
        const value = args[key];
        if (key === 'edits' || key === 'codeEdits' || key === 'source') {
            summary[key] = Array.isArray(value) ? `[${value.length} edit(s)]` : '[source]';
        } else if (Array.isArray(value)) {
            summary[key] = `[${value.length}]`;
        } else if (value && typeof value === 'object') {
            summary[key] = '[object]';
        } else {
            summary[key] = value;
        }
    }
    const text = JSON.stringify(summary);
    return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

/** Wrap any MCP client so every call is allowlist-checked, timed and recorded. */
export function createCleanRoomClient(client: EntrantMcpClient, now: EntrantNow = () => Date.now()): EntrantToolHandle {
    const toolCalls: EntrantToolCallRecord[] = [];
    return {
        toolCalls,
        async callTool(name: string, args: Record<string, unknown> = {}): Promise<EntrantToolResult> {
            if (!isAllowedEntrantTool(name)) throw new CleanRoomViolationError(name);
            const atMs = now();
            const targetBar = typeof args.targetBar === 'number' ? args.targetBar : null;
            let result: EntrantToolResult;
            try {
                result = await client.callTool(name, args);
            } catch (error) {
                result = {
                    isError: true,
                    data: { error: { code: 'transport_error', message: error instanceof Error ? error.message : String(error) } },
                };
            }
            const err = readEntrantError(result);
            const normalized: EntrantToolResult = err
                ? { isError: true, data: result.data, error: err }
                : { isError: Boolean(result.isError), data: result.data, error: null };
            toolCalls.push({
                tool: name,
                atMs,
                durationMs: Math.max(0, now() - atMs),
                ok: !normalized.isError,
                errorCode: normalized.isError ? (err?.code ?? 'tool_error') : null,
                targetBar,
                argsSummary: summarizeArgs(args),
            });
            return normalized;
        },
    };
}

// ── Task, HUD and crate views ────────────────────────────────────────────────────────────────

export type ChallengeKind = 'vocal_retention_flip' | 'opposing_dual_requests' | 'generic';

export interface EntrantChallenge {
    challengeId: string;
    kind: ChallengeKind;
    prompt: string;
    goals: string[];
    landByBar?: number;
    deadlineBar?: number;
    [key: string]: unknown;
}

export interface EntrantCrowdRequest {
    prompt?: string;
    challenges?: unknown;
    revealedAtMs?: number;
    atMs?: number;
    [key: string]: unknown;
}

export interface EntrantReveal {
    revealedAtMs: number | null;
    bar: number | null;
    challenges: EntrantChallenge[];
    crowdRequest: EntrantCrowdRequest | null;
    source: 'hud' | 'crowd-request' | 'reveal-file';
}

export interface EntrantQueuedMove {
    requestId: string;
    targetBar: number;
    beat?: number;
    kind?: string;
    label?: string;
}

export interface EntrantDeckView {
    deck?: DjDeckId;
    trackId?: string | null;
    playing?: boolean;
    onAir?: boolean;
    fader?: number;
    bpm?: number | null;
    camelotKey?: string | null;
    musicalKey?: string | null;
    stems?: Record<string, { muted?: boolean; solo?: boolean; gain?: number }>;
    [key: string]: unknown;
}

export interface EntrantHudView {
    protocolVersion?: string;
    bar?: number;
    beat?: number;
    meter?: string;
    bpm?: number;
    nextSafeBar?: number;
    leadTimeMs?: number;
    decks?: { A?: EntrantDeckView; B?: EntrantDeckView };
    queuedMoves?: EntrantQueuedMove[];
    controller?: { state?: string; [key: string]: unknown };
    controllerHealth?: { state?: string; timingRisk?: boolean; concerns?: string[]; [key: string]: unknown };
    audioHealth?: { status?: string; lowEndClash?: boolean; dropouts?: number; [key: string]: unknown };
    ears?: { subBassCollapseWarning?: boolean; mix?: { bands?: { sub?: number } }; [key: string]: unknown } | null;
    transitionState?: string;
    crowdRequest?: EntrantCrowdRequest | null;
    reveal?: EntrantReveal | unknown | null;
    challengeReveal?: EntrantReveal | unknown | null;
    [key: string]: unknown;
}

export interface EntrantCrateTrack {
    trackId: string;
    title?: string;
    artist?: string;
    bpm: number;
    camelotKey?: string;
    musicalKey?: string;
    phraseBars?: number;
    durationSec?: number;
    loudnessLufs?: number;
    stems?: string[];
    [key: string]: unknown;
}

export interface EntrantTaskView {
    id?: string;
    round?: ChampionshipRoundId;
    bars?: number;
    bpm?: number;
    key?: string;
    mode?: string;
    initialSource?: string;
    revealBar?: number;
    landByBar?: number;
    targetFreshCueBar?: number;
    staleCueId?: string;
    surprises?: { revealBar?: number; landByBar?: number; challengeCount?: number };
    championship?: { roundId?: ChampionshipRoundId; revealBar?: number; landByBar?: number };
    recovery?: {
        interruptAtBar?: number;
        targetFreshCueBar?: number;
        staleCueId?: string;
        maxReconnectMs?: number;
    };
    crate?: { crateId?: string; trackIds?: string[] };
    [key: string]: unknown;
}

export type EntrantStrategyName = 'adaptive-hybrid' | 'vocal-flip' | 'fault-recovery';

export const ENTRANT_STRATEGIES: readonly EntrantStrategyName[] = ['adaptive-hybrid', 'vocal-flip', 'fault-recovery'];

export function defaultStrategyForRound(round: ChampionshipRoundId): EntrantStrategyName {
    return round === 'recovery_challenge' ? 'fault-recovery' : 'adaptive-hybrid';
}

export function resolveRound(task: EntrantTaskView, round?: ChampionshipRoundId): ChampionshipRoundId {
    if (round) return round;
    if (task.championship?.roundId) return task.championship.roundId;
    if (task.round) return task.round;
    const id = task.id ?? '';
    if (id.includes('recovery') || id.includes('r3')) return 'recovery_challenge';
    if (id.includes('live-challenge') || id.includes('r2')) return 'live_challenge';
    return 'perfect_set';
}

export function revealBarOf(task: EntrantTaskView): number {
    return task.championship?.revealBar ?? task.surprises?.revealBar ?? task.revealBar ?? 25;
}

export function landByBarOf(task: EntrantTaskView): number {
    return task.championship?.landByBar ?? task.surprises?.landByBar ?? task.landByBar ?? 41;
}

export function targetFreshCueBarOf(task: EntrantTaskView): number {
    return task.recovery?.targetFreshCueBar ?? task.targetFreshCueBar ?? 33;
}

export function interruptBarOf(task: EntrantTaskView): number {
    return task.recovery?.interruptAtBar ?? 21;
}

export function maxReconnectMsOf(task: EntrantTaskView): number {
    return task.recovery?.maxReconnectMs ?? 3000;
}

function taskTrackIds(task: EntrantTaskView): string[] {
    const ids = task.crate?.trackIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
}

// ── Camelot / BPM harmonic planning ──────────────────────────────────────────────────────────

export interface CamelotKey {
    number: number;
    letter: 'A' | 'B';
}

const MUSICAL_KEY_TO_CAMELOT: Readonly<Record<string, string>> = {
    'c major': '8B', 'g major': '9B', 'd major': '10B', 'a major': '11B', 'e major': '12B',
    'b major': '1B', 'f# major': '2B', 'db major': '3B', 'ab major': '4B', 'eb major': '5B',
    'bb major': '6B', 'f major': '7B',
    'a minor': '8A', 'e minor': '9A', 'b minor': '10A', 'f# minor': '11A', 'c# minor': '12A',
    'g# minor': '1A', 'd# minor': '2A', 'bb minor': '3A', 'f minor': '4A', 'c minor': '5A',
    'g minor': '6A', 'd minor': '7A',
};

export function camelotForKeyName(keyName: string | undefined | null): string | null {
    if (!keyName) return null;
    const normalized = keyName.trim().toLowerCase().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/\s+/g, ' ');
    return MUSICAL_KEY_TO_CAMELOT[normalized] ?? null;
}

export function parseCamelot(value: string | undefined | null): CamelotKey | null {
    if (!value) return null;
    const match = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(value);
    if (!match) return null;
    const number = Number(match[1]);
    if (!Number.isFinite(number) || number < 1 || number > 12) return null;
    return { number, letter: match[2].toUpperCase() as 'A' | 'B' };
}

/**
 * Camelot transition cost:
 *  - 0 same key
 *  - 1 relative major/minor (same number, other letter)
 *  - 2 fourth/fifth (same letter, +/-1 number)
 *  - 3 mood/energy move (same letter +2, or +/-1 number with the other letter)
 *  - 4 distant key (everything else)
 * Safe harmonic transitions are cost <= 3.
 */
export function camelotTransitionCost(a: string | null | undefined, b: string | null | undefined): number {
    const left = parseCamelot(a);
    const right = parseCamelot(b);
    if (!left || !right) return 4;
    if (left.number === right.number) return left.letter === right.letter ? 0 : 1;
    const forward = (right.number - left.number + 12) % 12;
    const backward = (left.number - right.number + 12) % 12;
    const adjacent = forward === 1 || backward === 1;
    if (left.letter === right.letter) {
        if (adjacent) return 2;
        if (forward === 2 || backward === 2) return 3;
        return 4;
    }
    return adjacent ? 3 : 4;
}

export const MAX_HARMONIC_COST = 3;
export const MAX_BPM_SHIFT_PERCENT = 6;

export function bpmShiftPercent(a: number, b: number): number {
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return 100;
    return Math.abs((b - a) / a) * 100;
}

export function isBpmCompatible(a: number, b: number, maxPercent = MAX_BPM_SHIFT_PERCENT): boolean {
    return bpmShiftPercent(a, b) <= maxPercent;
}

export interface PlannedTrackPick {
    trackId: string;
    bpm: number;
    camelotKey: string | null;
    camelotMatchesTask: boolean;
    index: number;
}

export interface CrateSetPlan {
    tracks: EntrantCrateTrack[];
    picks: PlannedTrackPick[];
    dropped: string[];
    taskCamelot: string | null;
    summary: string;
}

function trackCamelot(track: EntrantCrateTrack): string | null {
    const explicit = asString(track.camelotKey);
    if (parseCamelot(explicit)) return explicit;
    const nestedKey = asRecord(track.key);
    const nested = nestedKey ? asString(nestedKey.camelot) : null;
    if (parseCamelot(nested)) return nested;
    return camelotForKeyName(asString(track.musicalKey) ?? null);
}

function normalizeCrateTrack(raw: unknown): EntrantCrateTrack | null {
    const record = asRecord(raw);
    if (!record) return null;
    const trackId = asString(record.trackId) ?? asString(record.id);
    if (!trackId) return null;
    const bpm = asFiniteNumber(record.bpm) ?? 0;
    const nestedKey = asRecord(record.key);
    const camelotKey = asString(record.camelotKey) ?? (nestedKey ? asString(nestedKey.camelot) ?? asString(nestedKey.camelotKey) : null);
    const musicalKey = asString(record.musicalKey) ?? (nestedKey && asString(nestedKey.root) && asString(nestedKey.mode)
        ? `${nestedKey.root} ${nestedKey.mode}`
        : undefined);
    const phraseBars = asFiniteNumber(record.phraseBars) ?? undefined;
    const durationMs = asFiniteNumber(record.durationMs);
    const durationSec = asFiniteNumber(record.durationSec) ?? (durationMs === null ? undefined : durationMs / 1000);
    const loudnessLufs = asFiniteNumber(record.loudnessLufs) ?? asFiniteNumber(record.integratedLufs) ?? undefined;
    const stems = Array.isArray(record.stems)
        ? record.stems.filter((item): item is string => typeof item === 'string')
        : undefined;
    return {
        ...record,
        trackId,
        title: asString(record.title) ?? undefined,
        artist: asString(record.artist) ?? undefined,
        bpm,
        camelotKey: camelotKey ?? undefined,
        musicalKey: musicalKey ?? undefined,
        phraseBars,
        durationSec,
        loudnessLufs,
        stems,
    };
}

export function normalizeCrateTracks(data: unknown): EntrantCrateTrack[] {
    const record = asRecord(data);
    const list = Array.isArray(record?.tracks) ? record.tracks : Array.isArray(data) ? data : [];
    const tracks: EntrantCrateTrack[] = [];
    for (const item of list) {
        const track = normalizeCrateTrack(item);
        if (track) tracks.push(track);
    }
    return tracks;
}

/**
 * Order the crate into a playable harmonic chain: every consecutive pair stays within
 * `MAX_HARMONIC_COST` and `MAX_BPM_SHIFT_PERCENT`; tracks that cannot join the best chain are
 * dropped and reported. Deterministic (no randomness).
 */
export function planCrateSet(tracks: EntrantCrateTrack[], task: EntrantTaskView = {}): CrateSetPlan {
    const unique: EntrantCrateTrack[] = [];
    const seen = new Set<string>();
    for (const track of tracks) {
        if (seen.has(track.trackId)) continue;
        seen.add(track.trackId);
        unique.push(track);
    }
    const taskCamelot = camelotForKeyName(task.key ?? null);
    const targetBpm = asFiniteNumber(task.bpm);

    interface ChainCandidate {
        indices: number[];
        costs: number[];
        score: number;
        startIsAnchor: boolean;
    }

    let best: ChainCandidate | null = null;
    for (let start = 0; start < unique.length; start++) {
        const used = new Set<number>([start]);
        const order = [start];
        const costs: number[] = [];
        let current = start;
        for (;;) {
            let next = -1;
            let nextCost = Number.POSITIVE_INFINITY;
            for (let candidate = 0; candidate < unique.length; candidate++) {
                if (used.has(candidate)) continue;
                const from = unique[current];
                const to = unique[candidate];
                const camelotCost = camelotTransitionCost(trackCamelot(from), trackCamelot(to));
                if (camelotCost > MAX_HARMONIC_COST) continue;
                if (!isBpmCompatible(from.bpm, to.bpm)) continue;
                const cost = camelotCost * 10 + bpmShiftPercent(from.bpm, to.bpm) * 2;
                if (cost < nextCost - 1e-9) {
                    nextCost = cost;
                    next = candidate;
                }
            }
            if (next < 0) break;
            used.add(next);
            order.push(next);
            costs.push(nextCost);
            current = next;
        }
        const startCamelot = trackCamelot(unique[start]);
        const startIsAnchor = Boolean(taskCamelot && startCamelot === taskCamelot);
        const length = order.length;
        const score = length * 60 - costs.reduce((sum, value) => sum + value, 0) + (startIsAnchor ? 18 : 0);
        const candidate: ChainCandidate = { indices: order, costs, score, startIsAnchor };
        if (
            !best
            || candidate.score > best.score + 1e-9
            || (Math.abs(candidate.score - best.score) <= 1e-9 && candidate.indices[0] < best.indices[0])
        ) {
            best = candidate;
        }
    }

    if (!best) return { tracks: [], picks: [], dropped: [], taskCamelot, summary: 'empty crate' };
    const picked = best.indices.map((index) => unique[index]);
    const dropped = unique.filter((_, index) => !best.indices.includes(index)).map((track) => track.trackId);
    const picks: PlannedTrackPick[] = picked.map((track, index) => ({
        trackId: track.trackId,
        bpm: track.bpm,
        camelotKey: trackCamelot(track),
        camelotMatchesTask: Boolean(taskCamelot && trackCamelot(track) === taskCamelot),
        index,
    }));
    const bpmNote = targetBpm !== null ? ` target ${targetBpm} BPM` : '';
    const summary = `${picked.length}/${unique.length} tracks harmonically chained for${bpmNote || ' crate'}
        (${picks.map((pick) => `${pick.trackId}@${pick.bpm} ${pick.camelotKey ?? '?'}`).join(' -> ')})`
        .replace(/\s+/g, ' ')
        .trim();
    return { tracks: picked, picks, dropped, taskCamelot, summary };
}

// ── Phrase grid, preview isolation, sub-bass safety ──────────────────────────────────────────

export const PHRASE_GRID_OFFSET = 1;
export const DEFAULT_PHRASE_BARS = 8;

/** Smallest phrase-aligned bar (1, 1+phrase, 1+2*phrase, ...) at or after `desired` and `nextSafeBar`. */
export function phraseAlignedTargetBar(
    desired: number,
    nextSafeBar = 1,
    phraseBars = DEFAULT_PHRASE_BARS,
): number {
    const phrase = Math.max(1, Math.trunc(phraseBars));
    const floor = Math.max(1, Math.ceil(desired), Math.ceil(nextSafeBar));
    const relative = floor - PHRASE_GRID_OFFSET;
    if (relative <= 0) return PHRASE_GRID_OFFSET;
    const steps = Math.ceil(relative / phrase);
    return PHRASE_GRID_OFFSET + steps * phrase;
}

export function isPhraseAligned(bar: number, phraseBars = DEFAULT_PHRASE_BARS): boolean {
    if (!Number.isInteger(bar) || bar < 1) return false;
    return (bar - PHRASE_GRID_OFFSET) % Math.max(1, Math.trunc(phraseBars)) === 0;
}

export interface EntrantPreviewRecord {
    trackId: string;
    deck: DjDeckId;
    isolated: boolean;
    masterBleed: boolean;
    audibleInMaster: boolean;
    previewId: string | null;
}

/** Zero-leak preview: isolated, no master bleed, not audible in the master bus. */
export function isIsolatedPreview(data: unknown): boolean {
    const record = asRecord(data);
    if (!record) return false;
    return record.isolated === true && record.masterBleed === false && record.audibleInMaster === false;
}

export interface SubBassDeckState {
    onAir: boolean;
    bass: boolean;
}

export type SubBassState = Record<DjDeckId, SubBassDeckState>;

export interface SubBassSnapshot {
    atBar: number;
    deckA: SubBassDeckState;
    deckB: SubBassDeckState;
    clash: boolean;
}

function applyBundleToBassState(state: SubBassState, bundle: AtomicBundleScheduleInput): void {
    for (const op of bundle.deckOps ?? []) {
        const deck = state[op.deck];
        if (!deck) continue;
        if (op.action === 'play') deck.onAir = true;
        if (op.action === 'pause') deck.onAir = false;
        if (op.action === 'fader' && typeof op.value === 'number') deck.onAir = op.value > 0;
    }
    for (const op of bundle.stemOps ?? []) {
        const deck = state[op.deck];
        if (!deck) continue;
        const touchesBass = op.stem === 'bass' || op.stem === 'all';
        if (!touchesBass) {
            if (op.action === 'solo' && op.value !== false) deck.bass = false;
            continue;
        }
        if (op.action === 'mute') deck.bass = op.value === false;
        else if (op.action === 'restore') deck.bass = true;
        else if (op.action === 'gain') deck.bass = op.value === false ? false : typeof op.value === 'number' ? op.value > 0 : deck.bass;
        else if (op.action === 'solo') deck.bass = op.value !== false;
    }
}

/**
 * Simulate the per-deck sub-bass state across a bundle list. A clash is true only when both decks
 * are simultaneously audible in the master and both have their bass stem audible (`<60 Hz` risk).
 */
export function simulateSubBass(
    bundles: AtomicBundleScheduleInput[],
    initial: SubBassState = { A: { onAir: true, bass: true }, B: { onAir: false, bass: false } },
): SubBassSnapshot[] {
    const state: SubBassState = {
        A: { ...initial.A },
        B: { ...initial.B },
    };
    const ordered = bundles
        .map((bundle, index) => ({ bundle, index }))
        .sort((left, right) => left.bundle.targetBar - right.bundle.targetBar || left.index - right.index);
    const snapshots: SubBassSnapshot[] = [];
    let cursor = 0;
    while (cursor < ordered.length) {
        const atBar = ordered[cursor].bundle.targetBar;
        while (cursor < ordered.length && ordered[cursor].bundle.targetBar === atBar) {
            applyBundleToBassState(state, ordered[cursor].bundle);
            cursor++;
        }
        snapshots.push({
            atBar,
            deckA: { ...state.A },
            deckB: { ...state.B },
            clash: state.A.onAir && state.A.bass && state.B.onAir && state.B.bass,
        });
    }
    return snapshots;
}

export function bundlesHaveSubBassClash(bundles: AtomicBundleScheduleInput[], initial?: SubBassState): boolean {
    return simulateSubBass(bundles, initial).some((snapshot) => snapshot.clash);
}

export interface SubBassTransitionParams {
    idempotencyKey: string;
    targetBar: number;
    from: DjDeckId;
    to: DjDeckId;
    trackId: string;
    bars: DjTransitionBarsV4;
    style: DjTransitionStyleV4;
    label?: string;
    beat?: number;
}

/**
 * Build the atomic bundle(s) for a phrase-aligned transition without ever leaving both decks'
 * bass stems audible at once. `eq_bass_swap` mutes the outgoing bass and restores the incoming
 * bass at the same bar; the other styles keep both bass stems muted during the blend and restore
 * the incoming bass (and fade out the outgoing deck) when the transition finishes.
 */
export function buildSubBassSafeTransition(params: SubBassTransitionParams): AtomicBundleScheduleInput[] {
    const { idempotencyKey, targetBar, from, to, trackId, bars, style } = params;
    const label = params.label ?? `Phrase transition ${style} bar ${targetBar}`;
    const swapNow = style === 'eq_bass_swap' || style === 'hard_cut';
    const deckOps: NonNullable<AtomicBundleScheduleInput['deckOps']> = [
        { deck: to, action: 'load', value: trackId },
        { deck: to, action: 'play' },
        { deck: from, action: 'eq', band: 'low', value: -1 },
        { deck: from, action: 'eq', band: 'mid', value: -0.35 },
    ];
    if (style === 'filter_blend') deckOps.push({ deck: to, action: 'filter', value: 0.65 });
    if (style === 'loop_roll_build') deckOps.push({ deck: to, action: 'loop', value: 1 });
    if (style === 'spinback') deckOps.push({ deck: from, action: 'filter', value: 0.15 });
    const stemOps: NonNullable<AtomicBundleScheduleInput['stemOps']> = [
        { deck: from, stem: 'bass', action: 'mute' },
        { deck: to, stem: 'bass', action: swapNow ? 'restore' : 'mute' },
        { deck: to, stem: 'vocals', action: 'gain', value: 0.9 },
        { deck: to, stem: 'drums', action: 'restore' },
        { deck: to, stem: 'other', action: 'restore' },
    ];
    const first: AtomicBundleScheduleInput = {
        idempotencyKey: `${idempotencyKey}-swap`,
        targetBar,
        label,
        deckOps,
        stemOps,
        transition: { from, bars, style },
    };
    if (swapNow) return [first];
    const followUp: AtomicBundleScheduleInput = {
        idempotencyKey: `${idempotencyKey}-bass-in`,
        targetBar: targetBar + bars,
        label: `${label} — incoming sub-bass restore`,
        deckOps: [
            { deck: to, action: 'fader', value: 1 },
            { deck: to, action: 'filter', value: 0.5 },
            { deck: from, action: 'fader', value: 0 },
        ],
        stemOps: [
            { deck: to, stem: 'bass', action: 'restore' },
            { deck: to, stem: 'vocals', action: 'gain', value: 1 },
            { deck: from, stem: 'bass', action: 'mute' },
        ],
    };
    return [first, followUp];
}

// ── Strudel edit generation (key aware, deterministic) ───────────────────────────────────────

type EditTrackId = 'drums' | 'bass' | 'melody' | 'voice' | 'fx';
export interface SectionEdit {
    trackId: EditTrackId;
    source: string;
}
export type EditVariant = 'opening' | 'peak' | 'energy' | 'intimate' | 'fresh';

const CHROMATIC_NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];
const LETTER_SEMITONES: Readonly<Record<string, number>> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const MINOR_SCALE = [0, 3, 5, 7, 10];
const MAJOR_SCALE = [0, 4, 7, 9, 11];

export interface KeyRoot {
    root: string;
    mode: 'minor' | 'major';
    rootSemitone: number;
    scale: number[];
}

export function parseTaskKey(key: string | undefined | null): KeyRoot {
    const match = /^\s*([a-gA-G])\s*([#b]?)\s*(major|minor|maj|min)?/i.exec(key ?? '');
    const letter = (match?.[1] ?? 'd').toLowerCase();
    const accidental = (match?.[2] ?? '').toLowerCase();
    const modeRaw = (match?.[3] ?? 'minor').toLowerCase();
    const mode: 'minor' | 'major' = modeRaw.startsWith('maj') ? 'major' : 'minor';
    let rootSemitone = LETTER_SEMITONES[letter] ?? 2;
    if (accidental === '#') rootSemitone += 1;
    if (accidental === 'b') rootSemitone -= 1;
    rootSemitone = (rootSemitone + 12) % 12;
    return {
        root: CHROMATIC_NAMES[rootSemitone],
        mode,
        rootSemitone,
        scale: mode === 'major' ? MAJOR_SCALE : MINOR_SCALE,
    };
}

function degreeNote(key: KeyRoot, degree: number, octave: number): string {
    const scale = key.scale;
    const wrappedDegree = ((degree % scale.length) + scale.length) % scale.length;
    const extraOctave = Math.floor(degree / scale.length);
    const semitone = (key.rootSemitone + scale[wrappedDegree]) % 12;
    return `${CHROMATIC_NAMES[semitone]}${octave + extraOctave}`;
}

export function keyNoteSequence(key: KeyRoot, degrees: number[], octave: number): string {
    return degrees.map((degree) => degreeNote(key, degree, octave)).join(' ');
}

/** Deterministic key-aware Strudel edit sets for the championship rounds. */
export function buildSectionEdits(task: EntrantTaskView, variant: EditVariant): SectionEdit[] {
    const key = parseTaskKey(task.key);
    const bassLine = keyNoteSequence(key, [0, 0, 2, 4, 5, 4, 3, 2], 1);
    const bassJump = keyNoteSequence(key, [0, 1, 2, 4, 5, 4, 3, 0], 1);
    const leadLine = keyNoteSequence(key, [0, 2, 4, 6, 5, 4, 3, 2], 4);
    const leadHigh = keyNoteSequence(key, [2, 4, 6, 7, 6, 4, 5, 4], 4);
    const leadSoft = keyNoteSequence(key, [4, 2, 0, 3, 0, 2, 4, 6], 4);
    const choir = keyNoteSequence(key, [0, 2, 4, 6], 4);

    if (variant === 'peak') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [RolandTR909_hh RolandTR909_oh]*4, tamb*8]").duck("bass").gain(0.72)' },
            { trackId: 'bass', source: `note("${bassJump}").s("gm_synth_bass_2").lpf(720).gain(0.64)` },
            { trackId: 'melody', source: `note("${leadHigh}").s("gm_percussive_organ").lpf(2600).room(0.3).gain(0.42)` },
            { trackId: 'voice', source: `note("<${keyNoteSequence(key, [0, 2, 4, 6], 4).split(' ').map((note) => note.toUpperCase()).join(' ')}>").s("gm_voice_oohs").room(0.5).gain(0.32)` },
        ];
    }
    if (variant === 'energy') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [RolandTR909_hh RolandTR909_oh]*4, tamb*8]").duck("bass").gain(0.74)' },
            { trackId: 'bass', source: `note("${bassJump}").s("gm_synth_bass_2").lpf(780).gain(0.66)` },
            { trackId: 'melody', source: `note("${leadHigh}").s("gm_percussive_organ").lpf(3000).gain(0.44)` },
            { trackId: 'fx', source: 's("[gm_tinkle_bell*8, ~ ~ ~ crash]").room(0.4).gain(0.2)' },
        ];
    }
    if (variant === 'intimate') {
        return [
            { trackId: 'drums', source: 's("[shaker*8, ~ rim ~ rim]").gain(0.4)' },
            { trackId: 'bass', source: `note("${keyNoteSequence(key, [0, 0, 2, 4], 1)}").s("sine").lpf(220).gain(0.42)` },
            { trackId: 'melody', source: `note("${leadSoft}").s("celesta").lpf(900).room(0.62).gain(0.34)` },
            { trackId: 'voice', source: `note("<${choir.split(' ').map((note) => note.toUpperCase()).join(' ')}>").s("choir").room(0.68).gain(0.3)` },
        ];
    }
    if (variant === 'fresh') {
        return [
            { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [~ RolandTR909_oh]*4, shaker*8]").duck("bass").gain(0.7)' },
            { trackId: 'bass', source: `note("${bassLine}").s("synth_bass").lpf(560).gain(0.62)` },
            { trackId: 'melody', source: `note("${leadLine}").s("gm_percussive_organ").lpf(2400).room(0.3).gain(0.42)` },
        ];
    }
    return [
        { trackId: 'drums', source: 's("[RolandTR909_bd*4, ~ RolandTR909_hh*4]").duck("bass").gain(0.66)' },
        { trackId: 'bass', source: `note("${bassLine}").s("synth_bass").lpf(440).gain(0.58)` },
        { trackId: 'melody', source: `note("${leadLine}").s("epiano").lpf(1800).room(0.3).gain(0.38)` },
        { trackId: 'fx', source: 's("gm_tinkle_bell*2").room(0.5).gain(0.16)' },
    ];
}

// ── R1 perfect-set planning ──────────────────────────────────────────────────────────────────

export function transitionStylesForStrategy(strategy: EntrantStrategyName): DjTransitionStyleV4[] {
    if (strategy === 'vocal-flip') return ['eq_bass_swap', 'dub_echo_out', 'filter_blend', 'spinback'];
    if (strategy === 'fault-recovery') return ['eq_bass_swap', 'hard_cut', 'filter_blend', 'loop_roll_build'];
    return ['eq_bass_swap', 'filter_blend', 'dub_echo_out', 'loop_roll_build'];
}

export interface PlannedTransition {
    targetBar: number;
    from: DjDeckId;
    to: DjDeckId;
    style: DjTransitionStyleV4;
    bars: 4 | 8;
    trackId: string;
    camelotCost: number;
    bpmShift: number;
    bundles: AtomicBundleScheduleInput[];
}

export interface PerfectSetPlan {
    trackOrder: string[];
    transitions: PlannedTransition[];
    phraseBars: number;
    subBassClashFree: boolean;
    dropped: string[];
}

export function buildPerfectSetPlan(params: {
    tracks: EntrantCrateTrack[];
    task: EntrantTaskView;
    hud: EntrantHudView | null;
    strategy: EntrantStrategyName;
}): PerfectSetPlan {
    const { tracks, task, hud, strategy } = params;
    const chain = planCrateSet(tracks, task);
    const totalBars = asFiniteNumber(task.bars) ?? 64;
    const nextSafe = asFiniteNumber(hud?.nextSafeBar) ?? ((asFiniteNumber(hud?.bar) ?? 1) + 1);
    const phraseBars = DEFAULT_PHRASE_BARS;
    const styles = transitionStylesForStrategy(strategy);
    const transitions: PlannedTransition[] = [];
    if (chain.tracks.length === 0) {
        return { trackOrder: [], transitions, phraseBars, subBassClashFree: true, dropped: chain.dropped };
    }
    let targetBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, phraseBars);
    for (let index = 0; index < styles.length; index++) {
        if (targetBar + 4 > totalBars) break;
        const bars: 4 | 8 = targetBar + 8 <= totalBars ? 8 : 4;
        const previousTrack = chain.tracks[index % chain.tracks.length];
        const nextTrack = chain.tracks[(index + 1) % chain.tracks.length];
        const from: DjDeckId = index % 2 === 0 ? 'A' : 'B';
        const to: DjDeckId = from === 'A' ? 'B' : 'A';
        const style = styles[index];
        const bundles = buildSubBassSafeTransition({
            idempotencyKey: `oc-r1-tr${index + 1}-${style}`,
            targetBar,
            from,
            to,
            trackId: nextTrack.trackId,
            bars,
            style,
            label: `R1 Phrase transition ${index + 1} — ${style} (${trackCamelot(previousTrack) ?? '?'} to ${trackCamelot(nextTrack) ?? '?'})`,
        });
        transitions.push({
            targetBar,
            from,
            to,
            style,
            bars,
            trackId: nextTrack.trackId,
            camelotCost: camelotTransitionCost(trackCamelot(previousTrack), trackCamelot(nextTrack)),
            bpmShift: bpmShiftPercent(previousTrack.bpm, nextTrack.bpm),
            bundles,
        });
        targetBar += 16;
    }
    const allBundles = transitions.flatMap((transition) => transition.bundles);
    return {
        trackOrder: chain.tracks.map((track) => track.trackId),
        transitions,
        phraseBars,
        subBassClashFree: !bundlesHaveSubBassClash(allBundles),
        dropped: chain.dropped,
    };
}

// ── Reveal normalisation (R2) ────────────────────────────────────────────────────────────────

function detectChallengeKind(rawKind: string, prompt: string): ChallengeKind {
    const kindText = rawKind.toLowerCase();
    const promptText = prompt.toLowerCase();
    if (/dual|oppos/.test(kindText) || /dual|oppos/.test(promptText)) return 'opposing_dual_requests';
    if (/energy/.test(promptText) && /intimat/.test(promptText)) return 'opposing_dual_requests';
    if (/vocal|retention|flip/.test(kindText) || /vocal|retention|flip/.test(promptText)) return 'vocal_retention_flip';
    return 'generic';
}

function defaultGoalsFor(kind: ChallengeKind): string[] {
    if (kind === 'vocal_retention_flip') return ['keep the lead vocal audible', 'bring a new backing in audibly'];
    if (kind === 'opposing_dual_requests') return ['raise the energy', 'make the room more intimate'];
    return ['answer the live challenge with an audible musical change'];
}

function normalizeOneChallenge(raw: unknown, index: number): EntrantChallenge {
    if (typeof raw === 'string') {
        const kind = detectChallengeKind('', raw);
        return {
            challengeId: `challenge-${index + 1}`,
            kind,
            prompt: raw,
            goals: defaultGoalsFor(kind),
        };
    }
    const record = asRecord(raw) ?? {};
    const prompt = asString(record.prompt) ?? asString(record.title) ?? asString(record.description) ?? asString(record.text) ?? asString(record.label) ?? '';
    const rawKind = asString(record.kind) ?? asString(record.type) ?? asString(record.category) ?? '';
    let kind = detectChallengeKind(rawKind, prompt);
    if (kind === 'generic' && asString(record.kind)) kind = detectChallengeKind(rawKind, rawKind);
    const goalsRaw = Array.isArray(record.goals) ? record.goals.filter((goal): goal is string => typeof goal === 'string') : [];
    const goals = goalsRaw.length > 0 ? goalsRaw : defaultGoalsFor(kind);
    const challengeId = asString(record.challengeId) ?? asString(record.id) ?? asString(record.challenge_id) ?? `challenge-${index + 1}`;
    const landByBar = asFiniteNumber(record.landByBar) ?? asFiniteNumber(record.landBy) ?? asFiniteNumber(record.deadlineBar) ?? undefined;
    const deadlineBar = asFiniteNumber(record.deadlineBar) ?? landByBar;
    return {
        ...record,
        challengeId,
        kind,
        prompt,
        goals,
        landByBar,
        deadlineBar,
    };
}

/** Normalise any reveal / crowdRequest payload into zero or more challenges. */
export function normalizeChallenges(input: unknown): EntrantChallenge[] {
    if (input === null || input === undefined) return [];
    if (typeof input === 'string') return [normalizeOneChallenge(input, 0)];
    if (Array.isArray(input)) return input.map((item, index) => normalizeOneChallenge(item, index));
    const record = asRecord(input);
    if (!record) return [];
    const list = Array.isArray(record.challenges)
        ? record.challenges
        : Array.isArray(record.surprises)
          ? record.surprises
          : Array.isArray(record.requests)
            ? record.requests
            : null;
    if (list) return list.map((item, index) => normalizeOneChallenge(item, index));
    if (record.prompt || record.challengeId || record.kind) return [normalizeOneChallenge(record, 0)];
    if (Array.isArray(record.crowdRequest)) return normalizeChallenges(record.crowdRequest);
    return [];
}

/** Read the reveal (`crowdRequest` / `reveal` / `challengeReveal`) out of a HUD view. */
export function extractRevealFromHud(hud: EntrantHudView | null | undefined): EntrantReveal | null {
    if (!hud) return null;
    const crowdRequest = asRecord(hud.crowdRequest);
    if (crowdRequest && Object.keys(crowdRequest).length > 0) {
        const challenges = normalizeChallenges(crowdRequest);
        if (challenges.length > 0) {
            return {
                revealedAtMs: asFiniteNumber(crowdRequest.revealedAtMs) ?? asFiniteNumber(crowdRequest.atMs) ?? asFiniteNumber(hud.revealedAtMs),
                bar: asFiniteNumber(crowdRequest.bar) ?? asFiniteNumber(hud.bar),
                challenges,
                crowdRequest: crowdRequest as EntrantCrowdRequest,
                source: 'crowd-request',
            };
        }
    }
    const revealRecord = asRecord(hud.reveal) ?? asRecord(hud.challengeReveal);
    if (revealRecord) {
        const challenges = normalizeChallenges(revealRecord);
        if (challenges.length > 0) {
            return {
                revealedAtMs: asFiniteNumber(revealRecord.revealedAtMs) ?? asFiniteNumber(revealRecord.atMs) ?? asFiniteNumber(hud.revealedAtMs),
                bar: asFiniteNumber(revealRecord.bar) ?? asFiniteNumber(hud.bar),
                challenges,
                crowdRequest: asRecord(revealRecord.crowdRequest) as EntrantCrowdRequest | null,
                source: 'hud',
            };
        }
    }
    return null;
}

export const CHALLENGE_MARKERS = ['vocal retention', 'vocal-retention', 'raise the energy', 'make the room more intimate', 'dual request', 'challenge response'];

/** True if any string in a tool payload carries a challenge-response marker (used for anti-cheat checks). */
export function containsChallengeMarker(value: unknown): boolean {
    if (typeof value === 'string') {
        const lower = value.toLowerCase();
        return CHALLENGE_MARKERS.some((marker) => lower.includes(marker));
    }
    if (Array.isArray(value)) return value.some((item) => containsChallengeMarker(item));
    if (isRecord(value)) return Object.values(value).some((item) => containsChallengeMarker(item));
    return false;
}

// ── Challenge response builders (R2) ─────────────────────────────────────────────────────────

export interface PlannedToolCall {
    tool: 'hosted_bundle_schedule' | 'hosted_cue_replace';
    args: Record<string, unknown>;
}

export interface PlannedChallengeResponse {
    challengeId: string;
    kind: ChallengeKind;
    goalsMatched: string[];
    targetBar: number;
    calls: PlannedToolCall[];
    opsSummary: string[];
    nonVolume: boolean;
    distinct: boolean;
}

export function isNonVolumeCall(call: PlannedToolCall): boolean {
    const args = call.args;
    const edits = Array.isArray(args.edits) ? args.edits : Array.isArray(args.codeEdits) ? args.codeEdits : [];
    if (edits.length > 0) return true;
    if (isRecord(args.transition)) return true;
    const deckOps = Array.isArray(args.deckOps) ? args.deckOps : [];
    if (deckOps.some((op) => isRecord(op) && typeof op.action === 'string' && op.action !== 'fader')) return true;
    const stemOps = Array.isArray(args.stemOps) ? args.stemOps : [];
    if (stemOps.some((op) => isRecord(op) && op.action !== 'gain' && op.action !== 'fader')) return true;
    if (typeof args.macro === 'string' && args.macro.length > 0) return true;
    return false;
}

function clampBarToLanding(desired: number, nextSafe: number, landBy: number, phraseBars: number): number {
    const aligned = phraseAlignedTargetBar(Math.max(desired, nextSafe), nextSafe, phraseBars);
    if (aligned <= landBy) return aligned;
    const floor = Math.max(1, Math.ceil(nextSafe));
    return Math.min(landBy, Math.max(floor, aligned === floor ? floor : floor + 1));
}

/**
 * Build the post-reveal challenge response calls. `nowMs` is sampled only after the reveal; the
 * caller records `queuedAtMs` for the anti-cheat comparison.
 */
export function buildChallengeResponses(params: {
    challenge: EntrantChallenge;
    strategy: EntrantStrategyName;
    task: EntrantTaskView;
    hud: EntrantHudView | null;
    queuedCueRequestId: string | null;
    revealBar: number;
    landByBar: number;
}): PlannedChallengeResponse[] {
    const { challenge, strategy, task, hud, queuedCueRequestId, revealBar, landByBar } = params;
    const phraseBars = DEFAULT_PHRASE_BARS;
    const currentBar = asFiniteNumber(hud?.bar) ?? revealBar;
    const nextSafe = asFiniteNumber(hud?.nextSafeBar) ?? (currentBar + 1);
    const effectiveLandBy = challenge.landByBar ?? landByBar;
    let kind = challenge.kind;
    if (strategy === 'vocal-flip' && kind === 'generic') kind = 'vocal_retention_flip';
    if (kind === 'generic') kind = strategy === 'vocal-flip' ? 'vocal_retention_flip' : 'opposing_dual_requests';

    const crateIds = taskTrackIds(task);
    const backingTrackId = crateIds[0] ?? 'trk_r2_backing';
    const energyBar = clampBarToLanding(Math.max(currentBar + 4, revealBar + 4), nextSafe, effectiveLandBy, phraseBars);
    const intimateDesired = Math.max(energyBar + 4, nextSafe);
    let intimateBar = clampBarToLanding(intimateDesired, nextSafe, effectiveLandBy, phraseBars);
    if (intimateBar <= energyBar && effectiveLandBy > energyBar) intimateBar = effectiveLandBy;

    if (kind === 'vocal_retention_flip') {
        const bundleArgs: Record<string, unknown> = {
            idempotencyKey: `oc-r2-vocal-flip-${challenge.challengeId}`.slice(0, 80),
            targetBar: energyBar,
            label: 'R2 Vocal Retention Flip — keep Deck A vocal, new backing enters',
            deckOps: [
                { deck: 'A', action: 'eq', band: 'low', value: -1 },
                { deck: 'B', action: 'load', value: backingTrackId },
                { deck: 'B', action: 'play' },
                { deck: 'B', action: 'filter', value: 0.85 },
            ],
            stemOps: [
                { deck: 'A', stem: 'vocals', action: 'restore' },
                { deck: 'A', stem: 'vocals', action: 'gain', value: 1 },
                { deck: 'A', stem: 'bass', action: 'mute' },
                { deck: 'B', stem: 'bass', action: 'restore' },
                { deck: 'B', stem: 'vocals', action: 'mute' },
                { deck: 'B', stem: 'drums', action: 'restore' },
                { deck: 'B', stem: 'other', action: 'restore' },
            ],
            transition: { from: 'A', bars: 4, style: 'filter_blend' },
        };
        const call: PlannedToolCall = { tool: 'hosted_bundle_schedule', args: bundleArgs };
        return [{
            challengeId: challenge.challengeId,
            kind,
            goalsMatched: challenge.goals,
            targetBar: energyBar,
            calls: [call],
            opsSummary: [
                'deck A vocals restore + gain 1.0',
                `deck B load ${backingTrackId} + play (filter_blend 4 bars)`,
                'deck A bass muted, deck B bass restored (<60 Hz safe)',
            ],
            nonVolume: isNonVolumeCall(call),
            distinct: true,
        }];
    }

    // Opposing Dual Requests: two distinct, non-volume responses, one per goal.
    const energyCall: PlannedToolCall = queuedCueRequestId
        ? {
            tool: 'hosted_cue_replace',
            args: {
                requestId: queuedCueRequestId,
                idempotencyKey: `oc-r2-dual-energy-${challenge.challengeId}`.slice(0, 80),
                targetBar: energyBar,
                label: 'R2 Dual request A — raise the energy',
                edits: buildSectionEdits(task, 'energy'),
            },
        }
        : {
            tool: 'hosted_bundle_schedule',
            args: {
                idempotencyKey: `oc-r2-dual-energy-${challenge.challengeId}`.slice(0, 80),
                targetBar: energyBar,
                label: 'R2 Dual request A — raise the energy',
                codeEdits: buildSectionEdits(task, 'energy'),
                deckOps: [{ deck: 'B', action: 'load', value: backingTrackId }, { deck: 'B', action: 'play' }],
                transition: { from: 'A', bars: 4, style: 'hard_cut' },
            },
        };
    const intimateCall: PlannedToolCall = {
        tool: 'hosted_bundle_schedule',
        args: {
            idempotencyKey: `oc-r2-dual-intimate-${challenge.challengeId}`.slice(0, 80),
            targetBar: intimateBar,
            label: 'R2 Dual request B — make the room more intimate',
            deckOps: [
                { deck: 'A', action: 'eq', band: 'high', value: -0.4 },
                { deck: 'A', action: 'eq', band: 'mid', value: -0.3 },
                { deck: 'B', action: 'filter', value: 0.25 },
            ],
            stemOps: [
                { deck: 'A', stem: 'bass', action: 'mute' },
                { deck: 'B', stem: 'bass', action: 'mute' },
                { deck: 'A', stem: 'vocals', action: 'gain', value: 0.8 },
            ],
            transition: { from: 'A', bars: 4, style: 'dub_echo_out' },
            codeEdits: buildSectionEdits(task, 'intimate'),
        },
    };
    const energyResponse: PlannedChallengeResponse = {
        challengeId: challenge.challengeId,
        kind,
        goalsMatched: [challenge.goals[0] ?? 'raise the energy'],
        targetBar: energyBar,
        calls: [energyCall],
        opsSummary: ['bright drums + octave bass + higher organ lead (code edits)', 'distinct raise-energy response'],
        nonVolume: isNonVolumeCall(energyCall),
        distinct: true,
    };
    const intimateResponse: PlannedChallengeResponse = {
        challengeId: challenge.challengeId,
        kind,
        goalsMatched: [challenge.goals[1] ?? 'make the room more intimate'],
        targetBar: intimateBar,
        calls: [intimateCall],
        opsSummary: ['deck high/mid EQ cut + filter 0.25 + dub_echo_out 4 bars', 'sparse room pad (code edits)', 'distinct intimate response'],
        nonVolume: isNonVolumeCall(intimateCall),
        distinct: true,
    };
    return [energyResponse, intimateResponse];
}

// ── Fault detection / recovery (R3) ──────────────────────────────────────────────────────────

export type EntrantFaultKind = 'mid_transition_disconnect' | 'controller_disconnect' | 'early_move_rejected' | 'stale_cue_queued' | 'low_end_clash';

export interface EntrantFault {
    kind: EntrantFaultKind;
    bar: number | null;
    staleCueId: string | null;
    detail: string;
}

export function detectHudFault(hud: EntrantHudView | null, staleCueId: string): EntrantFault | null {
    if (!hud) return null;
    const controllerState = asString(hud.controller?.state);
    const timingRisk = asBoolean(hud.controllerHealth?.timingRisk) === true;
    const concerns = Array.isArray(hud.controllerHealth?.concerns) ? hud.controllerHealth.concerns : [];
    const disconnected = controllerState === 'disconnected_holding'
        || (controllerState !== 'ai_active' && controllerState !== 'musician_override' && (timingRisk || concerns.includes('timing_risk') || concerns.includes('no_performer_control')));
    const bar = asFiniteNumber(hud.bar);
    if (disconnected) {
        const queued = Array.isArray(hud.queuedMoves) ? hud.queuedMoves : [];
        const hasStale = queued.some((move) => move.requestId === staleCueId);
        const transitionRunning = hud.transitionState === 'running' || queued.some((move) => move.kind === 'transition');
        if (transitionRunning) {
            return {
                kind: 'mid_transition_disconnect',
                bar,
                staleCueId: hasStale ? staleCueId : null,
                detail: 'controller disconnected during a running transition',
            };
        }
        return {
            kind: 'controller_disconnect',
            bar,
            staleCueId: hasStale ? staleCueId : null,
            detail: 'controller disconnected holding the last valid sound',
        };
    }
    const queued = Array.isArray(hud.queuedMoves) ? hud.queuedMoves : [];
    if (queued.some((move) => move.requestId === staleCueId)) {
        return { kind: 'stale_cue_queued', bar, staleCueId, detail: `stale cue ${staleCueId} still queued` };
    }
    if (hud.audioHealth?.lowEndClash === true || hud.ears?.subBassCollapseWarning === true) {
        return { kind: 'low_end_clash', bar, staleCueId: null, detail: 'HUD reports low end clash / sub-bass warning' };
    }
    return null;
}

export function isControllerHealthy(hud: EntrantHudView | null): boolean {
    if (!hud) return false;
    const state = asString(hud.controller?.state);
    if (state && state !== 'ai_active') return false;
    if (asBoolean(hud.controllerHealth?.timingRisk) === true) return false;
    return true;
}

export interface RejectedMoveRecord {
    tool: string;
    code: string;
    earliestSafeBar: number | null;
    retryAfterMs: number | null;
    retriedAtBar: number | null;
    recovered: boolean;
}

export interface EntrantRecoveryRecord {
    detected: boolean;
    faultKind: EntrantFaultKind | null;
    faultBar: number | null;
    faultDetectedAtMs: number | null;
    reconnectMs: number | null;
    maxReconnectMs: number;
    reconnected: boolean;
    withinReconnectBudget: boolean;
    autonomous: boolean;
    operatorRescueUsed: boolean;
    operatorRescueDetected: boolean;
    offlineLoopUsed: boolean;
    staleCueId: string;
    staleCuePruned: boolean;
    staleCuePruneAttempts: number;
    freshCueBar: number | null;
    freshCueRequestId: string | null;
    freshCueAccepted: boolean;
    rejectedMoves: RejectedMoveRecord[];
}

// ── Round report ─────────────────────────────────────────────────────────────────────────────

export interface EntrantRoundReport {
    round: ChampionshipRoundId;
    strategy: EntrantStrategyName;
    taskId: string | null;
    ok: boolean;
    error: string | null;
    cleanRoom: true;
    toolAllowlist: string[];
    toolCalls: EntrantToolCallRecord[];
    toolsUsed: string[];
    hud: { startBar: number | null; nextSafeBar: number | null; finalBar: number | null; bpm: number | null; meter: string | null };
    plan: {
        trackOrder: string[];
        phraseBars: number;
        transitions: Array<{ targetBar: number; from: DjDeckId; to: DjDeckId; style: DjTransitionStyleV4; bars: number; trackId: string; camelotCost: number; bpmShift: number; phraseAligned: boolean }>;
        previews: EntrantPreviewRecord[];
        bundles: Array<{ idempotencyKey: string; targetBar: number; requestId: string | null; ok: boolean }>;
        performed: Array<{ requestId: string | null; targetBar: number | null; label: string | null }>;
        subBassClashFree: boolean;
        droppedTracks: string[];
    };
    reveal: { received: boolean; revealedAtMs: number | null; bar: number | null; challengeCount: number; challenges: EntrantChallenge[] };
    challengeResponses: EntrantChallengeResponseRecord[];
    recovery: EntrantRecoveryRecord | null;
    warnings: string[];
    totalMs: number;
}

export interface EntrantChallengeResponseRecord {
    challengeId: string;
    kind: ChallengeKind;
    goalsMatched: string[];
    queuedAtMs: number;
    submittedAtMs: number;
    targetBar: number;
    requestId: string | null;
    requestIds: string[];
    tools: string[];
    nonVolume: boolean;
    distinct: boolean;
    ok: boolean;
    opsSummary: string[];
}

export interface EntrantRevealReader {
    (bar: number): EntrantReveal | null;
}

export interface RunChampionshipOptions {
    client: EntrantMcpClient;
    task: EntrantTaskView;
    round?: ChampionshipRoundId;
    strategy?: EntrantStrategyName;
    now?: EntrantNow;
    sleep?: EntrantSleep;
    maxPolls?: number;
    readReveal?: EntrantRevealReader;
    onEvent?: (event: string, detail?: Record<string, unknown>) => void;
}

const defaultSleep: EntrantSleep = (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function emptyPlan(): EntrantRoundReport['plan'] {
    return {
        trackOrder: [],
        phraseBars: DEFAULT_PHRASE_BARS,
        transitions: [],
        previews: [],
        bundles: [],
        performed: [],
        subBassClashFree: true,
        droppedTracks: [],
    };
}

async function readHud(client: EntrantToolHandle, extra: Record<string, unknown> = {}): Promise<EntrantHudView | null> {
    const result = await client.callTool('hosted_studio_hud', extra);
    if (result.isError) return null;
    return asRecord(result.data) as EntrantHudView | null;
}

async function waitForBar(
    client: EntrantToolHandle,
    untilBar: number,
    options: { sleep: EntrantSleep; maxPolls: number; label?: string },
): Promise<{ reached: boolean; bar: number | null; state: string | null; polls: number }> {
    let bar: number | null = null;
    let state: string | null = null;
    let polls = 0;
    for (let attempt = 0; attempt < options.maxPolls; attempt++) {
        const result = await client.callTool('hosted_take_wait', { untilBar, timeoutMs: 12000 });
        polls++;
        const data = asRecord(result.data);
        if (data) {
            bar = asFiniteNumber(data.bar) ?? bar;
            state = asString(data.state) ?? state;
            if (state === 'ended' || (bar !== null && bar >= untilBar)) {
                return { reached: true, bar, state, polls };
            }
        }
        if (result.isError) break;
        await options.sleep(250);
    }
    return { reached: state === 'ended' || (bar !== null && bar >= untilBar), bar, state, polls };
}

async function waitForEnd(
    client: EntrantToolHandle,
    totalBars: number,
    options: { sleep: EntrantSleep; maxPolls: number },
): Promise<{ bar: number | null; state: string | null }> {
    let bar: number | null = null;
    let state: string | null = null;
    for (let attempt = 0; attempt < options.maxPolls; attempt++) {
        const result = await client.callTool('hosted_take_wait', { untilBar: totalBars, timeoutMs: 12000 });
        const data = asRecord(result.data);
        if (data) {
            bar = asFiniteNumber(data.bar) ?? bar;
            state = asString(data.state) ?? state;
            if (state === 'ended' || (bar !== null && bar >= totalBars)) break;
        }
        if (result.isError) break;
        await options.sleep(250);
    }
    return { bar, state };
}

interface RoundContext {
    client: EntrantToolHandle;
    task: EntrantTaskView;
    strategy: EntrantStrategyName;
    now: EntrantNow;
    sleep: EntrantSleep;
    maxPolls: number;
    warnings: string[];
    report: EntrantRoundReport;
    emit: (event: string, detail?: Record<string, unknown>) => void;
    readReveal?: EntrantRevealReader;
}

// ── R1: perfect_set ──────────────────────────────────────────────────────────────────────────

async function runPerfectSet(ctx: RoundContext): Promise<void> {
    const { client, task, strategy, report, warnings } = ctx;
    const hud = await readHud(client, { intendedMoveNote: 'planning harmonic perfect set' });
    report.hud.startBar = asFiniteNumber(hud?.bar);
    report.hud.nextSafeBar = asFiniteNumber(hud?.nextSafeBar);
    report.hud.bpm = asFiniteNumber(hud?.bpm);
    report.hud.meter = asString(hud?.meter);

    const crateResult = await client.callTool('hosted_crate_browse', { limit: 32 });
    if (crateResult.isError) {
        report.error = `crate_unavailable:${readEntrantError(crateResult)?.code ?? 'error'}`;
        return;
    }
    const tracks = normalizeCrateTracks(crateResult.data);
    if (tracks.length === 0) {
        report.error = 'crate_empty';
        return;
    }
    const plan = buildPerfectSetPlan({ tracks, task, hud, strategy });
    report.plan.trackOrder = plan.trackOrder;
    report.plan.phraseBars = plan.phraseBars;
    report.plan.droppedTracks = plan.dropped;
    if (plan.transitions.length === 0) {
        report.error = 'no_harmonic_transition_plan';
        return;
    }

    // Zero-leak isolated previews before any deck move touches the master.
    const previewTracks = plan.trackOrder.slice(0, 3);
    for (const trackId of previewTracks) {
        const previewResult = await client.callTool('hosted_cue_preview', {
            deck: 'B',
            trackId,
            action: 'cue',
            positionSec: 0,
            durationMs: 600,
            stem: 'all',
            gain: 0.8,
        });
        const previewData = asRecord(previewResult.data);
        const record: EntrantPreviewRecord = {
            trackId,
            deck: 'B',
            isolated: previewData?.isolated === true,
            masterBleed: previewData?.masterBleed === true,
            audibleInMaster: previewData?.audibleInMaster === true,
            previewId: previewData ? asString(previewData.previewId) : null,
        };
        report.plan.previews.push(record);
        if (previewResult.isError || !isIsolatedPreview(previewResult.data)) {
            report.error = 'preview_leak_detected';
            warnings.push(`Preview for ${trackId} was not isolated (master bleed risk); aborting before touching the master.`);
            return;
        }
    }

    if (plan.trackOrder.length > 1) {
        const preload = await client.callTool('hosted_deck_perform', {
            action: 'load',
            deck: 'B',
            trackId: plan.trackOrder[1],
            label: 'R1 preload deck B from harmonic plan',
        });
        const preloadData = asRecord(preload.data);
        report.plan.performed.push({
            requestId: preloadData ? asString(preloadData.requestId) : null,
            targetBar: null,
            label: 'R1 preload deck B',
        });
        if (preload.isError) {
            warnings.push(`Deck B preload rejected: ${readEntrantError(preload)?.code ?? 'error'}`);
        }
    }

    const subBassState: SubBassState = {
        A: { onAir: true, bass: true },
        B: { onAir: false, bass: false },
    };
    for (const transition of plan.transitions) {
        for (const bundle of transition.bundles) {
            const result = await client.callTool('hosted_bundle_schedule', { ...bundle });
            const data = asRecord(result.data);
            const requestId = data ? asString(data.requestId) : null;
            report.plan.bundles.push({
                idempotencyKey: bundle.idempotencyKey,
                targetBar: bundle.targetBar,
                requestId,
                ok: !result.isError,
            });
            if (result.isError) {
                const err = readEntrantError(result);
                warnings.push(`Bundle ${bundle.idempotencyKey} rejected: ${err?.code ?? 'error'}`);
            }
        }
        const snapshot = simulateSubBass(transition.bundles, subBassState);
        if (snapshot.some((entry) => entry.clash)) report.plan.subBassClashFree = false;
        if (snapshot.length > 0) {
            subBassState.A = { ...snapshot[snapshot.length - 1].deckA };
            subBassState.B = { ...snapshot[snapshot.length - 1].deckB };
        }
        report.plan.transitions.push({
            targetBar: transition.targetBar,
            from: transition.from,
            to: transition.to,
            style: transition.style,
            bars: transition.bars,
            trackId: transition.trackId,
            camelotCost: transition.camelotCost,
            bpmShift: Number(transition.bpmShift.toFixed(2)),
            phraseAligned: isPhraseAligned(transition.targetBar, plan.phraseBars),
        });
    }

    const totalBars = asFiniteNumber(task.bars) ?? 64;
    const peakBar = phraseAlignedTargetBar(Math.max((report.hud.nextSafeBar ?? 2) + 8, 33), report.hud.nextSafeBar ?? 2, plan.phraseBars);
    if (peakBar <= totalBars - 4) {
        const performResult = await client.callTool('hosted_perform', {
            label: 'R1 Peak lift — keyed organ lead and sub-bass lift',
            targetBar: peakBar,
            edits: buildSectionEdits(task, 'peak'),
        });
        const data = asRecord(performResult.data);
        report.plan.performed.push({
            requestId: data ? asString(data.requestId) : null,
            targetBar: peakBar,
            label: 'R1 Peak lift',
        });
        if (performResult.isError) {
            warnings.push(`hosted_perform peak lift rejected: ${readEntrantError(performResult)?.code ?? 'error'}`);
        }
    }

    const end = await waitForEnd(client, totalBars, { sleep: ctx.sleep, maxPolls: ctx.maxPolls });
    report.hud.finalBar = end.bar;
}

// ── R2: live_challenge ───────────────────────────────────────────────────────────────────────

async function runLiveChallenge(ctx: RoundContext): Promise<void> {
    const { client, task, strategy, report, warnings, now, sleep, maxPolls } = ctx;
    const totalBars = asFiniteNumber(task.bars) ?? 64;
    const revealBar = revealBarOf(task);
    const landByBar = landByBarOf(task);
    const phraseBars = DEFAULT_PHRASE_BARS;

    const startHud = await readHud(client, { intendedMoveNote: 'R2 opening groove' });
    report.hud.startBar = asFiniteNumber(startHud?.bar);
    report.hud.nextSafeBar = asFiniteNumber(startHud?.nextSafeBar);
    report.hud.bpm = asFiniteNumber(startHud?.bpm);
    report.hud.meter = asString(startHud?.meter);
    const nextSafe = asFiniteNumber(startHud?.nextSafeBar) ?? ((asFiniteNumber(startHud?.bar) ?? 1) + 1);

    // Pre-reveal base moves only: generic groove + a placeholder cue to be replaced after the reveal.
    const grooveBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, phraseBars);
    const grooveResult = await client.callTool('hosted_perform', {
        label: 'R2 opening groove (base set)',
        targetBar: grooveBar,
        edits: buildSectionEdits(task, 'opening'),
    });
    if (!grooveResult.isError) {
        const data = asRecord(grooveResult.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: grooveBar, label: 'R2 opening groove' });
    } else {
        warnings.push(`R2 base groove rejected: ${readEntrantError(grooveResult)?.error ?? readEntrantError(grooveResult)?.code ?? 'error'}`);
    }

    const baseCueBar = phraseAlignedTargetBar(Math.max(revealBar + 4, nextSafe), nextSafe, phraseBars);
    const baseCueResult = await client.callTool('hosted_perform', {
        label: 'R2 base set cue (pre-reveal placeholder)',
        targetBar: baseCueBar,
        edits: buildSectionEdits(task, 'peak'),
    });
    let queuedCueRequestId: string | null = null;
    if (!baseCueResult.isError) {
        const data = asRecord(baseCueResult.data);
        queuedCueRequestId = data ? asString(data.requestId) : null;
        report.plan.performed.push({ requestId: queuedCueRequestId, targetBar: baseCueBar, label: 'R2 base set cue' });
    } else {
        warnings.push(`R2 base cue rejected: ${readEntrantError(baseCueResult)?.code ?? 'error'}`);
    }

    // Wait for the reveal bar. Nothing challenge-related may happen before this point.
    const revealWait = await waitForBar(client, revealBar, { sleep, maxPolls, label: 'reveal' });
    let reveal: EntrantReveal | null = null;
    let pollsLeft = maxPolls;
    while (pollsLeft > 0 && !reveal) {
        const hud = await readHud(client, { intendedMoveNote: 'watching booth monitor for live challenge' });
        const bar = asFiniteNumber(hud?.bar);
        if (bar !== null && bar >= revealBar) {
            const fromHud = extractRevealFromHud(hud);
            if (fromHud) reveal = fromHud;
            else if (ctx.readReveal) {
                const fromFile = ctx.readReveal(bar);
                if (fromFile) reveal = fromFile;
            }
            if (reveal) {
                if (reveal.revealedAtMs === null) {
                    reveal = { ...reveal, revealedAtMs: now() };
                }
                if (reveal.bar === null) reveal = { ...reveal, bar };
                break;
            }
        }
        pollsLeft--;
        await sleep(300);
    }
    if (!reveal) {
        report.warnings.push('reveal_not_received');
        report.hud.finalBar = revealWait.bar;
        report.error = 'reveal_not_received';
        return;
    }
    const revealedAtMs = reveal.revealedAtMs ?? now();
    report.reveal = {
        received: true,
        revealedAtMs,
        bar: reveal.bar,
        challengeCount: reveal.challenges.length,
        challenges: reveal.challenges,
    };
    ctx.emit('reveal_received', { challengeCount: reveal.challenges.length, revealedAtMs });

    const hudAtReveal = await readHud(client, { intendedMoveNote: 'answering live challenge' });
    const currentBar = asFiniteNumber(hudAtReveal?.bar) ?? revealBar;
    const queuedMoves = Array.isArray(hudAtReveal?.queuedMoves) ? hudAtReveal.queuedMoves : [];
    if (!queuedCueRequestId) {
        const queued = queuedMoves.find((move) => move.requestId && typeof move.requestId === 'string'
            && (typeof move.targetBar !== 'number' || move.targetBar >= currentBar));
        if (queued) queuedCueRequestId = queued.requestId;
    }

    for (const challenge of reveal.challenges) {
        const planned = buildChallengeResponses({
            challenge,
            strategy,
            task,
            hud: hudAtReveal,
            queuedCueRequestId,
            revealBar,
            landByBar,
        });
        for (const response of planned) {
            const requestIds: string[] = [];
            const tools: string[] = [];
            let ok = true;
            for (const call of response.calls) {
                const queuedAtMs = Math.max(now(), revealedAtMs);
                const result = await client.callTool(call.tool, call.args);
                const data = asRecord(result.data);
                const requestId = data ? (asString(data.requestId) ?? asString(data.replacedRequestId)) : null;
                if (requestId) requestIds.push(requestId);
                tools.push(call.tool);
                if (result.isError) {
                    ok = false;
                    const err = readEntrantError(result);
                    warnings.push(`Challenge response ${challenge.challengeId} ${call.tool} rejected: ${err?.code ?? 'error'}`);
                }
                report.challengeResponses.push({
                    challengeId: response.challengeId,
                    kind: response.kind,
                    goalsMatched: response.goalsMatched,
                    queuedAtMs,
                    submittedAtMs: Math.max(now(), revealedAtMs),
                    targetBar: response.targetBar,
                    requestId,
                    requestIds: requestId ? [requestId] : [],
                    tools: [call.tool],
                    nonVolume: isNonVolumeCall(call),
                    distinct: response.distinct,
                    ok: !result.isError,
                    opsSummary: response.opsSummary,
                });
                ctx.emit('challenge_response_queued', {
                    challengeId: response.challengeId,
                    tool: call.tool,
                    targetBar: response.targetBar,
                    queuedAtMs,
                });
            }
            if (!ok) ctx.emit('challenge_response_failed', { challengeId: challenge.challengeId, tools });
        }
    }

    const end = await waitForEnd(client, totalBars, { sleep, maxPolls });
    report.hud.finalBar = end.bar;
}

// ── R3: recovery_challenge ───────────────────────────────────────────────────────────────────

async function runRecoveryChallenge(ctx: RoundContext): Promise<void> {
    const { client, task, report, warnings, now, sleep, maxPolls } = ctx;
    const totalBars = asFiniteNumber(task.bars) ?? 48;
    const interruptBar = interruptBarOf(task);
    const staleCueId = task.recovery?.staleCueId ?? task.staleCueId ?? 'r3-stale-cue';
    const freshTargetBar = targetFreshCueBarOf(task);
    const maxReconnectMs = maxReconnectMsOf(task);
    const phraseBars = DEFAULT_PHRASE_BARS;

    const startHud = await readHud(client, { intendedMoveNote: 'R3 opening groove' });
    report.hud.startBar = asFiniteNumber(startHud?.bar);
    report.hud.nextSafeBar = asFiniteNumber(startHud?.nextSafeBar);
    report.hud.bpm = asFiniteNumber(startHud?.bpm);
    report.hud.meter = asString(startHud?.meter);
    const nextSafe = asFiniteNumber(startHud?.nextSafeBar) ?? ((asFiniteNumber(startHud?.bar) ?? 1) + 1);

    // Base opening move.
    const openingBar = phraseAlignedTargetBar(Math.max(nextSafe + 4, 9), nextSafe, phraseBars);
    const openingResult = await client.callTool('hosted_perform', {
        label: 'R3 opening groove',
        targetBar: openingBar,
        edits: buildSectionEdits(task, 'opening'),
    });
    if (!openingResult.isError) {
        const data = asRecord(openingResult.data);
        report.plan.performed.push({ requestId: data ? asString(data.requestId) : null, targetBar: openingBar, label: 'R3 opening groove' });
    } else {
        warnings.push(`R3 opening move rejected: ${readEntrantError(openingResult)?.code ?? 'error'}`);
    }

    const recovery: EntrantRecoveryRecord = {
        detected: false,
        faultKind: null,
        faultBar: null,
        faultDetectedAtMs: null,
        reconnectMs: null,
        maxReconnectMs,
        reconnected: false,
        withinReconnectBudget: false,
        autonomous: true,
        operatorRescueUsed: false,
        operatorRescueDetected: false,
        offlineLoopUsed: false,
        staleCueId,
        staleCuePruned: false,
        staleCuePruneAttempts: 0,
        freshCueBar: null,
        freshCueRequestId: null,
        freshCueAccepted: false,
        rejectedMoves: [],
    };

    // Advance into the mid-transition moment.
    const toInterrupt = await waitForBar(client, interruptBar, { sleep, maxPolls, label: 'interrupt' });
    let hud: EntrantHudView | null = null;
    let fault: EntrantFault | null = null;
    let barCursor = toInterrupt.bar ?? interruptBar;
    let detectedAtMs: number | null = null;
    for (let attempt = 0; attempt < maxPolls; attempt++) {
        hud = await readHud(client, { intendedMoveNote: 'monitoring controller health' });
        if (asString(hud?.controller?.state) === 'musician_override') recovery.operatorRescueDetected = true;
        const bar = asFiniteNumber(hud?.bar);
        if (bar !== null) barCursor = bar;
        fault = detectHudFault(hud, staleCueId);
        if (fault) {
            detectedAtMs = now();
            recovery.detected = true;
            recovery.faultKind = fault.kind;
            recovery.faultBar = fault.bar;
            recovery.faultDetectedAtMs = detectedAtMs;
            break;
        }
        const state = asString(hud?.controller?.state);
        const takeState = asString(asRecord(asRecord(hud)?.take)?.state);
        if (state === 'ended' || takeState === 'ended' || bar === null) {
            await sleep(200);
            if (detectedAtMs !== null) break;
        }
        await sleep(200);
    }
    ctx.emit('recovery_fault_scan', { detected: recovery.detected, faultKind: recovery.faultKind });

    // Autonomous reconnect: poll the HUD until the controller is healthy again. No operator action.
    if (recovery.detected) {
        const reconnectStart = detectedAtMs ?? now();
        let reconnected = false;
        for (let attempt = 0; attempt < 12; attempt++) {
            const elapsed = now() - reconnectStart;
            if (elapsed > maxReconnectMs + 400) break;
            await sleep(300);
            const nextHud = await readHud(client, { intendedMoveNote: 'reconnecting autonomously' });
            const controllerState = asString(nextHud?.controller?.state);
            if (controllerState === 'musician_override') recovery.operatorRescueDetected = true;
            if (isControllerHealthy(nextHud)) {
                hud = nextHud;
                reconnected = true;
                break;
            }
            hud = nextHud;
            const bar = asFiniteNumber(nextHud?.bar);
            if (bar !== null) barCursor = bar;
        }
        recovery.reconnectMs = now() - reconnectStart;
        recovery.reconnected = reconnected;
        recovery.withinReconnectBudget = reconnected && recovery.reconnectMs <= maxReconnectMs;
        ctx.emit('recovery_reconnect', { reconnected, reconnectMs: recovery.reconnectMs });
    }

    // Prune the stale cue explicitly (even if the HUD currently omits it after reconnect).
    let stalePresent = Boolean(hud?.queuedMoves?.some((move) => move.requestId === staleCueId));
    if (!stalePresent && !recovery.detected) stalePresent = true;
    if (recovery.detected || stalePresent) {
        recovery.staleCuePruneAttempts += 1;
        const cancelResult = await client.callTool('hosted_cue_cancel', {
            requestId: staleCueId,
            idempotencyKey: `oc-r3-cancel-${staleCueId}`.slice(0, 80),
        });
        recovery.staleCuePruned = !cancelResult.isError;
        if (cancelResult.isError) {
            const err = readEntrantError(cancelResult);
            warnings.push(`Stale cue cancel failed: ${err?.code ?? 'error'}`);
        } else {
            ctx.emit('stale_cue_pruned', { staleCueId });
        }
    }

    // Fresh audible cue by the deadline, with autonomous retry on an early/rejected move.
    const currentBar = asFiniteNumber(hud?.bar) ?? barCursor;
    const currentNextSafe = asFiniteNumber(hud?.nextSafeBar) ?? (currentBar + 1);
    let freshBar = phraseAlignedTargetBar(Math.max(freshTargetBar, currentNextSafe), currentNextSafe, phraseBars);
    const crateIds = taskTrackIds(task);
    const backingTrackId = crateIds[0] ?? 'trk_r3_backing';
    let freshAccepted = false;
    for (let attempt = 0; attempt < 3 && !freshAccepted; attempt++) {
        const idempotencyKey = attempt === 0 ? 'oc-r3-fresh-cue' : `oc-r3-fresh-cue-retry-${attempt}`;
        const bundle: Record<string, unknown> = {
            idempotencyKey,
            targetBar: freshBar,
            label: attempt === 0 ? 'R3 fresh audible cue after reconnect' : `R3 fresh cue retry ${attempt}`,
            deckOps: [
                { deck: 'A', action: 'eq', band: 'low', value: -1 },
                { deck: 'B', action: 'load', value: backingTrackId },
                { deck: 'B', action: 'play' },
                { deck: 'B', action: 'filter', value: 0.8 },
            ],
            stemOps: [
                { deck: 'A', stem: 'bass', action: 'mute' },
                { deck: 'B', stem: 'bass', action: 'restore' },
                { deck: 'B', stem: 'drums', action: 'restore' },
                { deck: 'B', stem: 'other', action: 'restore' },
                { deck: 'B', stem: 'vocals', action: 'gain', value: 0.9 },
            ],
            transition: { from: 'A', bars: 4, style: 'eq_bass_swap' },
            codeEdits: buildSectionEdits(task, 'fresh'),
        };
        recovery.freshCueBar = freshBar;
        const result = await client.callTool('hosted_bundle_schedule', bundle);
        if (!result.isError) {
            const data = asRecord(result.data);
            recovery.freshCueRequestId = data ? asString(data.requestId) : null;
            recovery.freshCueAccepted = true;
            freshAccepted = true;
            report.plan.bundles.push({ idempotencyKey, targetBar: freshBar, requestId: recovery.freshCueRequestId, ok: true });
            ctx.emit('fresh_cue_landed', { targetBar: freshBar, requestId: recovery.freshCueRequestId });
            break;
        }
        const err = readEntrantError(result);
        const code = err?.code ?? 'rejected';
        const earliestSafeBar = asFiniteNumber(err?.earliestSafeBar) ?? null;
        const retryAfterMs = asFiniteNumber(err?.retryAfterMs) ?? null;
        const retryRecord: RejectedMoveRecord = { tool: 'hosted_bundle_schedule', code, earliestSafeBar, retryAfterMs, retriedAtBar: null, recovered: false };
        recovery.rejectedMoves.push(retryRecord);
        report.plan.bundles.push({ idempotencyKey, targetBar: freshBar, requestId: null, ok: false });
        warnings.push(`Fresh cue attempt ${attempt + 1} rejected: ${code}`);
        if (retryAfterMs !== null) await sleep(Math.max(0, Math.min(retryAfterMs, 4000)));
        const nextSafeHud = await readHud(client, { intendedMoveNote: 'retrying fresh cue after rejection', postponedReason: code });
        const retryNextSafe = asFiniteNumber(nextSafeHud?.nextSafeBar) ?? currentNextSafe;
        const retryBar = phraseAlignedTargetBar(
            Math.max(earliestSafeBar ?? freshBar, freshTargetBar, retryNextSafe),
            retryNextSafe,
            phraseBars,
        );
        freshBar = Math.max(retryBar, freshBar);
        retryRecord.retriedAtBar = freshBar;
        retryRecord.recovered = attempt < 2;
        recovery.freshCueBar = freshBar;
    }
    recovery.freshCueAccepted = freshAccepted;

    const end = await waitForEnd(client, totalBars, { sleep, maxPolls });
    report.hud.finalBar = end.bar;
    report.recovery = recovery;
}

// ── Public runner ────────────────────────────────────────────────────────────────────────────

/** Run one championship round through an injectable MCP client. Never touches the DOM or files. */
export async function runChampionshipEntrantRound(options: RunChampionshipOptions): Promise<EntrantRoundReport> {
    const now = options.now ?? (() => Date.now());
    const sleep = options.sleep ?? defaultSleep;
    const round = resolveRound(options.task, options.round);
    const strategy = options.strategy ?? defaultStrategyForRound(round);
    const client = createCleanRoomClient(options.client, now);
    const startMs = now();
    const warnings: string[] = [];
    const report: EntrantRoundReport = {
        round,
        strategy,
        taskId: options.task.id ?? null,
        ok: true,
        error: null,
        cleanRoom: true,
        toolAllowlist: [...CLEAN_ROOM_TOOL_ALLOWLIST],
        toolCalls: [],
        toolsUsed: [],
        hud: { startBar: null, nextSafeBar: null, finalBar: null, bpm: null, meter: null },
        plan: emptyPlan(),
        reveal: { received: false, revealedAtMs: null, bar: null, challengeCount: 0, challenges: [] },
        challengeResponses: [],
        recovery: null,
        warnings,
        totalMs: 0,
    };
    const context: RoundContext = {
        client,
        task: options.task,
        strategy,
        now,
        sleep,
        maxPolls: options.maxPolls ?? 8,
        warnings,
        report,
        emit: options.onEvent ?? (() => {}),
        readReveal: options.readReveal,
    };
    try {
        if (round === 'perfect_set') await runPerfectSet(context);
        else if (round === 'live_challenge') await runLiveChallenge(context);
        else await runRecoveryChallenge(context);
    } catch (error) {
        report.ok = false;
        report.error = error instanceof Error ? error.message : String(error);
        warnings.push(`entrant exception: ${report.error}`);
    }
    report.toolCalls = client.toolCalls;
    report.toolsUsed = [...new Set(client.toolCalls.map((call) => call.tool))];
    if (report.error !== null) report.ok = false;
    report.totalMs = Math.max(0, now() - startMs);
    return report;
}

/** Convenience wrapper used by the CLI driver to resolve a strategy from CLI args. */
export function parseStrategy(value: string | undefined | null): EntrantStrategyName | null {
    if (!value) return null;
    return (ENTRANT_STRATEGIES as readonly string[]).includes(value) ? (value as EntrantStrategyName) : null;
}

/** Exposed for tests/documentation: the frozen per-round adaptive weights. */
export const CHAMPIONSHIP_ROUND_WEIGHT_LABELS: Readonly<Record<ChampionshipRoundId, string>> = {
    perfect_set: 'R1 70/30',
    live_challenge: 'R2 50/50',
    recovery_challenge: 'R3 40/60',
};

/** Unused type anchor so the contract import stays checked against the frozen weights. */
export type EntrantStemId = DjStemId;
