/**
 * OC-W1 (DJ4.66b) — Blind-listening judge ballot builder & anonymized pack guard.
 *
 * Pure, browser-safe helpers shared by `BlindJudgeBooth.tsx` and `test_dj4_opencode_w1.ts`.
 * A pack manifest with ANY spoiler key (`model`, `ide`, `entrantKey`, `blindMap`, at any depth)
 * is refused outright. The exported ballot matches `dj4Contracts.ChampionshipBlindBallot` and
 * `tools/live-dj-bench/championship-rank.mjs` (five 0..20 dimensions, ties allowed).
 */

import type { ChampionshipBlindBallot, ChampionshipRoundId } from '@/lib/dj/dj4Contracts';

export const SPOILER_KEYS = ['model', 'ide', 'entrantKey', 'blindMap'] as const;
export type SpoilerKey = (typeof SPOILER_KEYS)[number];

export const JUDGE_DIMENSIONS = [
    'groove',
    'musicalDevelopment',
    'originality',
    'transitions',
    'challengeResponse',
] as const;

export type JudgeDimension = (typeof JUDGE_DIMENSIONS)[number];

export const JUDGE_DIMENSION_LABELS: Readonly<Record<JudgeDimension, string>> = {
    groove: 'Groove',
    musicalDevelopment: 'Musical development',
    originality: 'Originality',
    transitions: 'Transitions',
    challengeResponse: 'Challenge response',
};

export const JUDGE_DIMENSION_HINTS: Readonly<Record<JudgeDimension, string>> = {
    groove: 'Rhythmic drive, pocket, danceability',
    musicalDevelopment: 'Arc, variation, arrangement progress',
    originality: 'Distinctive musical choices',
    transitions: 'Mix craft, smoothness and timing of changes',
    challengeResponse: 'Audible answer to the round challenge (use 10 if none)',
};

export const JUDGE_MIN_SCORE = 0;
export const JUDGE_MAX_SCORE = 20;
export const JUDGE_LISTENING_MAX = 100;
export const DEFAULT_JUDGE_DIMENSION_SCORE = 10;
export const DEFAULT_TARGET_LUFS = -14.0;
export const DEFAULT_TOLERANCE_LUFS = 0.2;
export const CHAMPIONSHIP_ROUNDS: readonly ChampionshipRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];

export type DimensionScores = Record<JudgeDimension, number>;

export const DEFAULT_DIMENSION_SCORES: Readonly<DimensionScores> = {
    groove: DEFAULT_JUDGE_DIMENSION_SCORE,
    musicalDevelopment: DEFAULT_JUDGE_DIMENSION_SCORE,
    originality: DEFAULT_JUDGE_DIMENSION_SCORE,
    transitions: DEFAULT_JUDGE_DIMENSION_SCORE,
    challengeResponse: DEFAULT_JUDGE_DIMENSION_SCORE,
};

// ── Pack manifest shape (mirrors tools/live-dj-bench/blind-pack.mjs, no spoilers) ─────────────

export interface BlindPackEntry {
    blindEntryId: string;
    audioFile: string;
    ballotFile?: string;
    round: string;
    taskId?: string;
    durationSec?: number | null;
    sourceLufs?: number;
    gainDb?: number;
    measuredLufs: number;
    truePeakDbfs?: number | null;
    toleranceLufs?: number;
    normalizationAttempts?: number;
    sha256?: string;
    originalWavSha256?: string;
}

export interface BlindPackManifest {
    schemaVersion: number;
    packId: string;
    round: string;
    taskId?: string;
    crateSha256?: string | null;
    targetLufs: number;
    toleranceLufs: number;
    judges: string[];
    entryCount: number;
    shuffleSeedSha256?: string;
    generatedAt?: string;
    entries: BlindPackEntry[];
    anonymized: boolean;
    notes?: string[];
}

export interface PackValidationResult {
    ok: boolean;
    manifest: BlindPackManifest | null;
    spoilers: string[];
    errors: string[];
}

function normalizeKey(key: string): string {
    return key.toLowerCase().replace(/[-_\s]/g, '');
}

const NORMALIZED_SPOILER_KEYS = new Set(SPOILER_KEYS.map((key) => normalizeKey(key)));

/** Return every spoiler key path found in a manifest-like value (recursive, case-insensitive). */
export function findSpoilerKeys(value: unknown, path = ''): string[] {
    const found: string[] = [];
    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            found.push(...findSpoilerKeys(item, `${path}[${index}]`));
        });
        return found;
    }
    if (value === null || typeof value !== 'object') return found;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        const keyPath = path ? `${path}.${key}` : key;
        if (NORMALIZED_SPOILER_KEYS.has(normalizeKey(key))) found.push(keyPath);
        found.push(...findSpoilerKeys(nested, keyPath));
    }
    return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate a judge-pack manifest. A manifest containing any spoiler key is refused before any
 * structural check; structural problems are also reported.
 */
export function validatePackManifest(input: unknown): PackValidationResult {
    const errors: string[] = [];
    const spoilers = findSpoilerKeys(input);
    if (spoilers.length > 0) {
        return {
            ok: false,
            manifest: null,
            spoilers,
            errors: [`Spoiler keys present in manifest: ${spoilers.join(', ')}`],
        };
    }
    if (!isRecord(input)) {
        return { ok: false, manifest: null, spoilers, errors: ['Manifest is not a JSON object.'] };
    }
    const raw = input;
    const schemaVersion = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : null;
    if (schemaVersion === null || schemaVersion < 1) errors.push('Manifest needs a numeric schemaVersion.');
    const packId = typeof raw.packId === 'string' && raw.packId.length > 0 ? raw.packId : null;
    if (!packId) errors.push('Manifest needs packId.');
    const round = typeof raw.round === 'string' && raw.round.length > 0 ? raw.round : null;
    if (!round) errors.push('Manifest needs round.');
    else if (!(CHAMPIONSHIP_ROUNDS as readonly string[]).includes(round)) errors.push(`Unknown championship round "${round}".`);
    if (raw.anonymized === false) errors.push('Manifest declares anonymized:false.');
    const targetLufs = typeof raw.targetLufs === 'number' && Number.isFinite(raw.targetLufs) ? raw.targetLufs : DEFAULT_TARGET_LUFS;
    const toleranceLufs = typeof raw.toleranceLufs === 'number' && Number.isFinite(raw.toleranceLufs) && raw.toleranceLufs > 0
        ? raw.toleranceLufs
        : DEFAULT_TOLERANCE_LUFS;
    if (!Array.isArray(raw.entries) || raw.entries.length === 0) {
        errors.push('Manifest needs a non-empty entries array.');
        return { ok: false, manifest: null, spoilers, errors };
    }
    if (!Array.isArray(raw.judges) || raw.judges.length === 0 || raw.judges.some((judge) => typeof judge !== 'string' || judge.length === 0)) {
        errors.push('Manifest needs a non-empty judges array.');
    }
    const entries: BlindPackEntry[] = [];
    const seenIds = new Set<string>();
    raw.entries.forEach((item, index) => {
        if (!isRecord(item)) {
            errors.push(`entries[${index}] is not an object.`);
            return;
        }
        const blindEntryId = typeof item.blindEntryId === 'string' ? item.blindEntryId : null;
        if (!blindEntryId) {
            errors.push(`entries[${index}] missing blindEntryId.`);
            return;
        }
        if (seenIds.has(blindEntryId)) errors.push(`entries[${index}] duplicate blindEntryId ${blindEntryId}.`);
        seenIds.add(blindEntryId);
        if (!/^blind-[a-z0-9]+$/i.test(blindEntryId)) errors.push(`entries[${index}] blindEntryId is not opaque (blind-…).`);
        const audioFile = typeof item.audioFile === 'string' ? item.audioFile : null;
        if (!audioFile || !/\.wav$/i.test(audioFile)) errors.push(`entries[${index}] needs a .wav audioFile.`);
        const measuredLufs = typeof item.measuredLufs === 'number' && Number.isFinite(item.measuredLufs) ? item.measuredLufs : null;
        if (measuredLufs === null) {
            errors.push(`entries[${index}] missing measuredLufs.`);
        } else if (Math.abs(measuredLufs - targetLufs) > toleranceLufs + 1e-6) {
            errors.push(`entries[${index}] measuredLufs ${measuredLufs} is outside ${targetLufs} ± ${toleranceLufs} LUFS.`);
        }
        entries.push({
            blindEntryId,
            audioFile: audioFile ?? '',
            ballotFile: typeof item.ballotFile === 'string' ? item.ballotFile : undefined,
            round: typeof item.round === 'string' ? item.round : (round ?? ''),
            taskId: typeof item.taskId === 'string' ? item.taskId : undefined,
            durationSec: typeof item.durationSec === 'number' ? item.durationSec : null,
            sourceLufs: typeof item.sourceLufs === 'number' ? item.sourceLufs : undefined,
            gainDb: typeof item.gainDb === 'number' ? item.gainDb : undefined,
            measuredLufs: measuredLufs ?? targetLufs,
            truePeakDbfs: typeof item.truePeakDbfs === 'number' ? item.truePeakDbfs : null,
            toleranceLufs,
            normalizationAttempts: typeof item.normalizationAttempts === 'number' ? item.normalizationAttempts : undefined,
            sha256: typeof item.sha256 === 'string' ? item.sha256 : undefined,
            originalWavSha256: typeof item.originalWavSha256 === 'string' ? item.originalWavSha256 : undefined,
        });
    });
    if (typeof raw.entryCount === 'number' && raw.entryCount !== raw.entries.length) {
        errors.push(`entryCount ${raw.entryCount} does not match entries length ${raw.entries.length}.`);
    }
    if (errors.length > 0 || !packId || !round) {
        return { ok: false, manifest: null, spoilers, errors };
    }
    const manifest: BlindPackManifest = {
        schemaVersion: schemaVersion ?? 1,
        packId,
        round,
        taskId: typeof raw.taskId === 'string' ? raw.taskId : undefined,
        crateSha256: typeof raw.crateSha256 === 'string' ? raw.crateSha256 : null,
        targetLufs,
        toleranceLufs,
        judges: (raw.judges as unknown[]).map(String),
        entryCount: entries.length,
        shuffleSeedSha256: typeof raw.shuffleSeedSha256 === 'string' ? raw.shuffleSeedSha256 : undefined,
        generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : undefined,
        entries,
        anonymized: raw.anonymized !== false,
        notes: Array.isArray(raw.notes) ? raw.notes.map(String) : undefined,
    };
    return { ok: true, manifest, spoilers: [], errors: [] };
}

/** Parse JSON text and validate as a blind pack manifest. Malformed JSON is refused. */
export function parsePackManifestText(text: string): PackValidationResult & { parseError?: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, manifest: null, spoilers: [], errors: ['Manifest is not valid JSON.'], parseError: 'invalid_json' };
    }
    return validatePackManifest(parsed);
}

/** File name for an entry's normalized audio, e.g. `audio/blind-abc.wav` -> `blind-abc.wav`. */
export function audioFileNameFor(entry: Pick<BlindPackEntry, 'blindEntryId' | 'audioFile'>): string {
    const fileName = entry.audioFile.split(/[\\/]/).pop();
    return fileName && fileName.toLowerCase().endsWith('.wav') ? fileName : `${entry.blindEntryId}.wav`;
}

/** Resolve which blind entry a dropped `.wav` file belongs to (matches the opaque id). */
export function blindEntryIdFromFileName(fileName: string): string | null {
    const base = fileName.split(/[\\/]/).pop() ?? '';
    const match = /^(blind-[a-z0-9]+)\.wav$/i.exec(base);
    if (match) return match[1].toLowerCase();
    const stem = base.replace(/\.wav$/i, '').toLowerCase();
    return /^blind-[a-z0-9]+$/.test(stem) ? stem : null;
}

/** Map dropped/selected WAV files onto manifest entries. Unknown names are reported, not guessed. */
export function mapAudioFilesToEntries(
    manifest: BlindPackManifest,
    fileNames: string[],
): { matched: Record<string, string>; unmatched: string[] } {
    const known = new Set(manifest.entries.map((entry) => entry.blindEntryId));
    const matched: Record<string, string> = {};
    const unmatched: string[] = [];
    for (const fileName of fileNames) {
        const id = blindEntryIdFromFileName(fileName);
        if (id && known.has(id)) matched[id] = fileName.split(/[\\/]/).pop() ?? fileName;
        else unmatched.push(fileName);
    }
    return { matched, unmatched };
}

// ── Built-in anonymized audition state (no WAV needed, no spoilers) ──────────────────────────

const SHOWCASE_HASH_A = '4b9d0c2e7f1a6b3d8c5e0f9a2b7d4c1e6f3a8b0d5c2e9f4a1b7d6c3e0f8a5b2d';
const SHOWCASE_HASH_B = '9a1c4e7b2d5f8a3c6e0b9d2f5a8c1e4b7d0f3a6c9e2b5d8f1a4c7e0b3d6f9a2c';
const SHOWCASE_HASH_C = '2f6b9d4a7c1e8b5d0a3c6f9e2b7d4a1c8e5b0d3f6a9c2e7b4d1f8a5c0e3b6d9f2';

/** Built-in anonymized audition pack for the booth when no `pack-manifest.json` is loaded. */
export function showcaseAuditionManifest(): BlindPackManifest {
    const entries: BlindPackEntry[] = [
        {
            blindEntryId: 'blind-7c1a9e2f4b03',
            audioFile: 'audio/blind-7c1a9e2f4b03.wav',
            ballotFile: 'ballots/ballot-blind-7c1a9e2f4b03.json',
            round: 'perfect_set',
            taskId: 'championship-r1-perfect-set',
            durationSec: 120,
            measuredLufs: -14.0,
            toleranceLufs: 0.2,
            sha256: SHOWCASE_HASH_A,
            originalWavSha256: SHOWCASE_HASH_A,
            normalizationAttempts: 1,
        },
        {
            blindEntryId: 'blind-a3e85d179c42',
            audioFile: 'audio/blind-a3e85d179c42.wav',
            ballotFile: 'ballots/ballot-blind-a3e85d179c42.json',
            round: 'perfect_set',
            taskId: 'championship-r1-perfect-set',
            durationSec: 120,
            measuredLufs: -14.1,
            toleranceLufs: 0.2,
            sha256: SHOWCASE_HASH_B,
            originalWavSha256: SHOWCASE_HASH_B,
            normalizationAttempts: 2,
        },
        {
            blindEntryId: 'blind-f0926b4c8e71',
            audioFile: 'audio/blind-f0926b4c8e71.wav',
            ballotFile: 'ballots/ballot-blind-f0926b4c8e71.json',
            round: 'perfect_set',
            taskId: 'championship-r1-perfect-set',
            durationSec: 120,
            measuredLufs: -13.95,
            toleranceLufs: 0.2,
            sha256: SHOWCASE_HASH_C,
            originalWavSha256: SHOWCASE_HASH_C,
            normalizationAttempts: 1,
        },
    ];
    return {
        schemaVersion: 1,
        packId: 'pack-showcase-opencode',
        round: 'perfect_set',
        taskId: 'championship-r1-perfect-set',
        crateSha256: '7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507',
        targetLufs: DEFAULT_TARGET_LUFS,
        toleranceLufs: DEFAULT_TOLERANCE_LUFS,
        judges: ['judge-1', 'judge-2', 'judge-3'],
        entryCount: entries.length,
        entries,
        anonymized: true,
        notes: [
            'Built-in anonymized audition state: no entrant, model or IDE labels are present.',
            'Load a local pack-manifest.json and matching -14.0 LUFS .wav files to score a real pack.',
        ],
    };
}

// ── Ballot construction / export ─────────────────────────────────────────────────────────────

export class BallotValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BallotValidationError';
    }
}

export function clampDimensionScore(value: number): number {
    if (!Number.isFinite(value)) return JUDGE_MIN_SCORE;
    return Math.max(JUDGE_MIN_SCORE, Math.min(JUDGE_MAX_SCORE, Math.round(value)));
}

export function normalizeDimensionScores(input: Partial<Record<JudgeDimension, number>> | null | undefined): DimensionScores {
    const result: DimensionScores = { ...DEFAULT_DIMENSION_SCORES };
    for (const dimension of JUDGE_DIMENSIONS) {
        const value = input?.[dimension];
        if (typeof value === 'number' && Number.isFinite(value)) result[dimension] = clampDimensionScore(value);
    }
    return result;
}

export function sumDimensionScores(scores: DimensionScores): number {
    return JUDGE_DIMENSIONS.reduce((sum, dimension) => sum + clampDimensionScore(scores[dimension]), 0);
}

export function dimensionFraction(score: number): number {
    return clampDimensionScore(score) / JUDGE_MAX_SCORE;
}

export function validateDimensionScores(scores: Partial<Record<JudgeDimension, number>>): { ok: boolean; errors: string[] } {
    const errors: string[] = [];
    for (const dimension of JUDGE_DIMENSIONS) {
        const value = scores[dimension];
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            errors.push(`${dimension} is missing or not a number.`);
            continue;
        }
        if (value < JUDGE_MIN_SCORE || value > JUDGE_MAX_SCORE) errors.push(`${dimension} ${value} is outside 0..20.`);
    }
    return { ok: errors.length === 0, errors };
}

export interface BuildBlindBallotInput {
    blindEntryId: string;
    judgeId: string;
    round: ChampionshipRoundId;
    dimensions: Partial<Record<JudgeDimension, number>>;
    ballotId?: string;
    allowTie?: boolean;
}

export function suggestBallotId(blindEntryId: string, judgeId: string): string {
    return `ballot-${blindEntryId}-${judgeId}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80);
}

/**
 * Build a `ChampionshipBlindBallot` from the five 0..20 dimensions. Throws on invalid input so
 * a malformed ballot can never be exported. Ties are always allowed (`allowTie: true`).
 */
export function buildBlindBallot(input: BuildBlindBallotInput): ChampionshipBlindBallot {
    const blindEntryId = input.blindEntryId.trim();
    const judgeId = input.judgeId.trim();
    if (!blindEntryId) throw new BallotValidationError('blindEntryId is required.');
    if (!judgeId) throw new BallotValidationError('judgeId is required.');
    if (!CHAMPIONSHIP_ROUNDS.includes(input.round)) {
        throw new BallotValidationError(`Unknown championship round "${String(input.round)}".`);
    }
    const scoreCheck = validateDimensionScores(input.dimensions);
    if (!scoreCheck.ok) throw new BallotValidationError(scoreCheck.errors.join(' '));
    const dimensions = normalizeDimensionScores(input.dimensions);
    const listeningScore = sumDimensionScores(dimensions);
    if (listeningScore < 0 || listeningScore > JUDGE_LISTENING_MAX) {
        throw new BallotValidationError(`listeningScore ${listeningScore} is outside 0..100.`);
    }
    return {
        ballotId: (input.ballotId ?? suggestBallotId(blindEntryId, judgeId)).trim(),
        blindEntryId,
        judgeId,
        round: input.round,
        groove: dimensions.groove,
        musicalDevelopment: dimensions.musicalDevelopment,
        originality: dimensions.originality,
        transitions: dimensions.transitions,
        challengeResponse: dimensions.challengeResponse,
        listeningScore,
        allowTie: input.allowTie !== false,
    };
}

export function exportBallotJson(ballot: ChampionshipBlindBallot): string {
    const check = validateChampionshipBlindBallot(ballot);
    if (!check.ok) throw new BallotValidationError(check.errors.join(' '));
    return `${JSON.stringify(ballot, null, 2)}\n`;
}

export interface BallotValidation {
    ok: boolean;
    errors: string[];
}

/** Validate an object against the frozen `ChampionshipBlindBallot` contract. */
export function validateChampionshipBlindBallot(value: unknown): BallotValidation {
    const errors: string[] = [];
    if (!isRecord(value)) return { ok: false, errors: ['Ballot is not an object.'] };
    for (const field of ['ballotId', 'blindEntryId', 'judgeId'] as const) {
        if (typeof value[field] !== 'string' || (value[field] as string).trim().length === 0) errors.push(`${field} is required.`);
    }
    if (!CHAMPIONSHIP_ROUNDS.includes(value.round as ChampionshipRoundId)) errors.push('round is not a championship round.');
    for (const dimension of JUDGE_DIMENSIONS) {
        const score = value[dimension];
        if (typeof score !== 'number' || !Number.isFinite(score) || score < JUDGE_MIN_SCORE || score > JUDGE_MAX_SCORE) {
            errors.push(`${dimension} must be a number in 0..20.`);
        }
    }
    const listening = value.listeningScore;
    if (typeof listening !== 'number' || !Number.isFinite(listening) || listening < 0 || listening > JUDGE_LISTENING_MAX) {
        errors.push('listeningScore must be a number in 0..100.');
    } else if (errors.length === 0) {
        const sum = JUDGE_DIMENSIONS.reduce((total, dimension) => total + (value[dimension] as number), 0);
        if (Math.abs(sum - listening) > 1e-9) errors.push(`listeningScore ${listening} must equal the dimension sum ${sum}.`);
    }
    if (value.allowTie !== undefined && typeof value.allowTie !== 'boolean') errors.push('allowTie must be a boolean when present.');
    return { ok: errors.length === 0, errors };
}

/** Parse exported ballot JSON and validate it against the frozen contract. */
export function parseBallotJson(text: string): { ok: boolean; ballot: ChampionshipBlindBallot | null; errors: string[] } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, ballot: null, errors: ['Ballot JSON is not parseable.'] };
    }
    const check = validateChampionshipBlindBallot(parsed);
    if (!check.ok) return { ok: false, ballot: null, errors: check.errors };
    return { ok: true, ballot: parsed as ChampionshipBlindBallot, errors: [] };
}

/** Check a set of ballots is consumable by `championship-rank.mjs` for the given round. */
export function checkBallotsForRanker(ballots: ChampionshipBlindBallot[], round: ChampionshipRoundId): BallotValidation {
    const errors: string[] = [];
    const judges = new Set<string>();
    if (ballots.length === 0) errors.push('No ballots supplied.');
    for (const ballot of ballots) {
        const check = validateChampionshipBlindBallot(ballot);
        if (!check.ok) errors.push(...check.errors);
        if (ballot.round !== round) errors.push(`Ballot round ${ballot.round} does not match ${round}.`);
        if (judges.has(ballot.judgeId)) errors.push(`Duplicate ballot for judge ${ballot.judgeId}.`);
        judges.add(ballot.judgeId);
    }
    return { ok: errors.length === 0, errors };
}

/** The score `championship-rank.mjs#deriveListeningScore` reads from a ballot. */
export function listeningScoreOfBallot(ballot: Pick<ChampionshipBlindBallot, JudgeDimension> & { listeningScore?: number }): number {
    if (typeof ballot.listeningScore === 'number' && Number.isFinite(ballot.listeningScore)) {
        return Math.max(0, Math.min(JUDGE_LISTENING_MAX, ballot.listeningScore));
    }
    const sum = JUDGE_DIMENSIONS.reduce((total, dimension) => total + (Number.isFinite(ballot[dimension]) ? ballot[dimension] : 0), 0);
    return Math.max(0, Math.min(JUDGE_LISTENING_MAX, sum));
}
