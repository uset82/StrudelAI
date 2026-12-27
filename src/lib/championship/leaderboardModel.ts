/**
 * OC-W1 (DJ4.66b) — Championship leaderboard view model, showcase fixture and JSON loader.
 *
 * Consumes the JSON produced by `tools/live-dj-bench/championship-rank.mjs` (schemaVersion 1)
 * and turns it into the three title cards (Overall World Champion, People's Champion,
 * Technical Champion), adaptive round columns, HELD_INCOMPLETE_EVIDENCE / non_comparable
 * banners and the `(Model × IDE)` latency / token comparison rows.
 */

import type { ChampionshipRoundId } from '@/lib/dj/dj4Contracts';

export const ROUND_IDS: readonly ChampionshipRoundId[] = ['perfect_set', 'live_challenge', 'recovery_challenge'];

export const ROUND_WEIGHT_LABELS: Readonly<Record<ChampionshipRoundId, string>> = {
    perfect_set: 'R1 70/30',
    live_challenge: 'R2 50/50',
    recovery_challenge: 'R3 40/60',
};

export const ROUND_DISPLAY_NAMES: Readonly<Record<ChampionshipRoundId, string>> = {
    perfect_set: 'Round 1 · Perfect Set',
    live_challenge: 'Round 2 · Live Challenge',
    recovery_challenge: 'Round 3 · Recovery Challenge',
};

export const ROUND_WEIGHTS: Readonly<Record<ChampionshipRoundId, Readonly<{ listening: number; technical: number }>>> = {
    perfect_set: { listening: 0.7, technical: 0.3 },
    live_challenge: { listening: 0.5, technical: 0.5 },
    recovery_challenge: { listening: 0.4, technical: 0.6 },
};

export const WEIGHTS_NOTE = 'R1 70/30 · R2 50/50 · R3 40/60 (unrounded weighted round scores)';

export interface RoundEvaluation {
    round?: string;
    listeningScore: number | null;
    technicalScore: number | null;
    combinedScore: number | null;
    status: string;
    holdReasons?: string[];
    weights?: { listening: number; technical: number };
    ballotsUsed?: number;
    judgesExpected?: number;
    judgesMissing?: string[];
    automatedOnly?: boolean;
}

export interface EntrantTelemetry {
    modelThinkMs?: number | null;
    toolLatencyMs?: number | null;
    totalTokens?: number | null;
    costUsd?: number | null;
    llmCalls?: number | null;
}

export interface RankedEntrant {
    entrantKey: string;
    model: string;
    ide: string;
    status: string;
    rank?: number | null;
    rounds: Partial<Record<ChampionshipRoundId, RoundEvaluation>> & Record<string, RoundEvaluation | undefined>;
    overallScore: number | null;
    displayOverall?: string | null;
    peoplesScore: number | null;
    technicalScore: number | null;
    holdReasons: string[];
    failedRound?: string | null;
    rankable?: boolean;
    technicalComplete?: boolean;
    telemetry?: EntrantTelemetry | null;
}

export interface TitleResult {
    entrants: string[];
    score: number;
    display: string;
    tie: boolean;
}

export interface ChampionshipTitles {
    overall: TitleResult | null;
    peoples: TitleResult | null;
    technical: TitleResult | null;
}

export interface HeldEntrantSummary {
    entrantKey: string;
    status: string;
    holdReasons: string[];
    failedRound?: string | null;
}

export interface ChampionshipRankingResult {
    schemaVersion: number;
    ranker: string;
    championshipId?: string | null;
    rubric?: string | null;
    rubricVersion?: string | null;
    mode?: string;
    generatedAt?: string | null;
    weights?: string;
    status: string;
    comparison?: { status: string; problems: string[] };
    completeEntrants?: string[];
    technicalCompleteEntrants?: string[];
    heldEntrants?: HeldEntrantSummary[];
    winner?: Array<{ entrantKey: string; model?: string; ide?: string; score?: number; display?: string }>;
    titles?: ChampionshipTitles;
    entrants: RankedEntrant[];
    automatedOnly?: boolean;
    notes?: string[];
    telemetry?: Array<EntrantTelemetry & { entrantKey: string }>;
}

// ── Numeric helpers ──────────────────────────────────────────────────────────────────────────

export function weightsForRound(round: ChampionshipRoundId): { listening: number; technical: number } {
    return { ...ROUND_WEIGHTS[round] };
}

/** Unrounded adaptive round score (mirrors `dj4Contracts.computeAdaptiveRoundScore`). */
export function combinedRoundScore(round: ChampionshipRoundId, listeningScore: number | null, technicalScore: number | null): number | null {
    if (listeningScore === null || technicalScore === null) return null;
    if (!Number.isFinite(listeningScore) || !Number.isFinite(technicalScore)) return null;
    const weights = ROUND_WEIGHTS[round];
    const l = Math.max(0, Math.min(100, listeningScore));
    const t = Math.max(0, Math.min(100, technicalScore));
    return l * weights.listening + t * weights.technical;
}

/** Overall = unrounded equal average of the three round scores. */
export function overallScoreOf(roundScores: Partial<Record<ChampionshipRoundId, number | null>>): number | null {
    const values: number[] = [];
    for (const round of ROUND_IDS) {
        const value = roundScores[round];
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        values.push(value);
    }
    return (values[0] + values[1] + values[2]) / 3;
}

export function formatScore(value: number | null | undefined, digits = 2): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return value.toFixed(digits);
}

export function formatDisplayScore(entrant: Pick<RankedEntrant, 'displayOverall' | 'overallScore'>): string {
    if (typeof entrant.displayOverall === 'string' && entrant.displayOverall.length > 0) return entrant.displayOverall;
    return formatScore(entrant.overallScore);
}

export function formatMs(value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return `${Math.round(value)} ms`;
}

export function formatTokens(value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return Math.round(value).toLocaleString('en-US');
}

export function formatCostUsd(value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return `$${value.toFixed(4)}`;
}

export function modelIdeLabel(entrant: Pick<RankedEntrant, 'model' | 'ide'>): string {
    return `${entrant.model || 'unknown'} × ${entrant.ide || 'unknown'}`;
}

// ── View model ───────────────────────────────────────────────────────────────────────────────

export interface TitleWinner {
    entrantKey: string;
    model: string;
    ide: string;
    label: string;
}

export interface TitleCardViewModel {
    key: 'overall' | 'peoples' | 'technical';
    label: string;
    title: TitleResult | null;
    winners: TitleWinner[];
    scoreDisplay: string;
    tie: boolean;
    emptyText: string;
}

export interface TelemetryRow {
    entrantKey: string;
    model: string;
    ide: string;
    modelIde: string;
    modelThinkMs: number | null;
    toolLatencyMs: number | null;
    totalTokens: number | null;
    costUsd: number | null;
    llmCalls: number | null;
    hasTelemetry: boolean;
}

export interface ChampionshipViewModel {
    status: string;
    nonComparable: boolean;
    nonComparableProblems: string[];
    held: {
        visible: boolean;
        entries: HeldEntrantSummary[];
    };
    titleCards: TitleCardViewModel[];
    entrants: RankedEntrant[];
    telemetryRows: TelemetryRow[];
    weightsNote: string;
    roundWeightLabels: Record<ChampionshipRoundId, string>;
    workedExample: { rounds: [number, number, number]; display: string };
    automatedOnly: boolean;
    championshipId: string;
    rubricLabel: string;
}

const TITLE_DEFS: ReadonlyArray<{ key: 'overall' | 'peoples' | 'technical'; label: string; field: 'overall' | 'peoples' | 'technical' }> = [
    { key: 'overall', label: 'Overall World Champion', field: 'overall' },
    { key: 'peoples', label: "People's Champion", field: 'peoples' },
    { key: 'technical', label: 'Technical Champion', field: 'technical' },
];

function finiteOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function entrantMap(entrants: RankedEntrant[]): Map<string, RankedEntrant> {
    return new Map(entrants.map((entrant) => [entrant.entrantKey, entrant]));
}

function computeHeldEntries(result: ChampionshipRankingResult): HeldEntrantSummary[] {
    if (result.status === 'non_comparable') return [];
    if (Array.isArray(result.heldEntrants) && result.heldEntrants.length > 0) {
        return result.heldEntrants.map((held) => ({
            entrantKey: held.entrantKey,
            status: held.status || 'held_incomplete_evidence',
            holdReasons: Array.isArray(held.holdReasons) ? held.holdReasons : [],
            failedRound: held.failedRound ?? null,
        }));
    }
    return result.entrants
        .filter((entrant) => entrant.status !== 'ranked')
        .map((entrant) => ({
            entrantKey: entrant.entrantKey,
            status: entrant.status || 'held_incomplete_evidence',
            holdReasons: Array.isArray(entrant.holdReasons) ? entrant.holdReasons : [],
            failedRound: entrant.failedRound ?? null,
        }));
}

function buildTelemetryRows(result: ChampionshipRankingResult): TelemetryRow[] {
    const extras = new Map<string, EntrantTelemetry>();
    if (Array.isArray(result.telemetry)) {
        for (const item of result.telemetry) {
            if (item && typeof item.entrantKey === 'string') extras.set(item.entrantKey, item);
        }
    }
    return result.entrants.map((entrant) => {
        const telemetry = entrant.telemetry ?? extras.get(entrant.entrantKey) ?? null;
        return {
            entrantKey: entrant.entrantKey,
            model: entrant.model || 'unknown',
            ide: entrant.ide || 'unknown',
            modelIde: modelIdeLabel(entrant),
            modelThinkMs: finiteOrNull(telemetry?.modelThinkMs),
            toolLatencyMs: finiteOrNull(telemetry?.toolLatencyMs),
            totalTokens: finiteOrNull(telemetry?.totalTokens),
            costUsd: finiteOrNull(telemetry?.costUsd),
            llmCalls: finiteOrNull(telemetry?.llmCalls),
            hasTelemetry: Boolean(telemetry && Object.keys(telemetry).length > 0),
        };
    });
}

export function buildChampionshipViewModel(result: ChampionshipRankingResult): ChampionshipViewModel {
    const entrants = Array.isArray(result.entrants) ? result.entrants : [];
    const byKey = entrantMap(entrants);
    const nonComparable = result.status === 'non_comparable' || result.comparison?.status === 'non_comparable';
    const problems = Array.isArray(result.comparison?.problems) ? result.comparison.problems : [];
    const heldEntries = computeHeldEntries(result);
    const automatedOnly = result.automatedOnly === true || result.mode === 'automated-only';
    const titles = result.titles;
    const titleCards: TitleCardViewModel[] = TITLE_DEFS.map((def) => {
        const title = titles ? (titles[def.field] ?? null) : null;
        const declared = !nonComparable && title !== null && Array.isArray(title.entrants) && title.entrants.length > 0;
        if (nonComparable) {
            return { key: def.key, label: def.label, title: null, winners: [], scoreDisplay: '—', tie: false, emptyText: 'Not declared — non-comparable evidence' };
        }
        if (!declared) {
            const emptyText = def.key !== 'technical' && automatedOnly
                ? 'Not declared in automated-only mode'
                : 'Awaiting complete evidence';
            return { key: def.key, label: def.label, title, winners: [], scoreDisplay: '—', tie: false, emptyText };
        }
        const winners: TitleWinner[] = title.entrants.map((entrantKey) => {
            const entrant = byKey.get(entrantKey);
            return {
                entrantKey,
                model: entrant?.model ?? 'unknown',
                ide: entrant?.ide ?? 'unknown',
                label: entrant ? modelIdeLabel(entrant) : entrantKey,
            };
        });
        return {
            key: def.key,
            label: def.label,
            title,
            winners,
            scoreDisplay: title.display ?? formatScore(title.score),
            tie: title.tie === true || winners.length > 1,
            emptyText: '',
        };
    });
    const worked: [number, number, number] = [84, 80, 78];
    const workedRaw = (worked[0] + worked[1] + worked[2]) / 3;
    return {
        status: nonComparable ? 'non_comparable' : result.status || 'ranked',
        nonComparable,
        nonComparableProblems: problems,
        held: { visible: heldEntries.length > 0, entries: heldEntries },
        titleCards,
        entrants,
        telemetryRows: buildTelemetryRows(result),
        weightsNote: result.weights || WEIGHTS_NOTE,
        roundWeightLabels: { ...ROUND_WEIGHT_LABELS },
        workedExample: { rounds: worked, display: workedRaw.toFixed(2) },
        automatedOnly,
        championshipId: result.championshipId ?? 'AI DJ World Championship',
        rubricLabel: result.rubric ? `${result.rubric}${result.rubricVersion ? ` (${result.rubricVersion})` : ''}` : 'championship-v1',
    };
}

// ── JSON loader (championship-rank.mjs output) ───────────────────────────────────────────────

export interface RankingParseResult {
    ok: boolean;
    result: ChampionshipRankingResult | null;
    errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseRankingObject(input: unknown): RankingParseResult {
    const errors: string[] = [];
    if (!isRecord(input)) return { ok: false, result: null, errors: ['Ranking JSON is not an object.'] };
    if (typeof input.status !== 'string' || input.status.length === 0) errors.push('Ranking needs status.');
    if (!Array.isArray(input.entrants)) errors.push('Ranking needs an entrants array.');
    if (typeof input.ranker !== 'string' && input.schemaVersion !== 1) errors.push('Ranking needs ranker or schemaVersion 1.');
    if (Array.isArray(input.entrants)) {
        input.entrants.forEach((raw, index) => {
            if (!isRecord(raw)) {
                errors.push(`entrants[${index}] is not an object.`);
                return;
            }
            if (typeof raw.entrantKey !== 'string' || raw.entrantKey.length === 0) errors.push(`entrants[${index}] needs entrantKey.`);
            if (!isRecord(raw.rounds)) errors.push(`entrants[${index}] needs rounds.`);
        });
    }
    if (errors.length > 0) return { ok: false, result: null, errors };
    return { ok: true, result: input as unknown as ChampionshipRankingResult, errors: [] };
}

export function parseRankingJson(text: string): RankingParseResult {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { ok: false, result: null, errors: ['Ranking file is not valid JSON.'] };
    }
    return parseRankingObject(parsed);
}

// ── Built-in showcase fixture (mirrors championship-rank.mjs schemaVersion 1 output) ─────────

function scoredRound(round: ChampionshipRoundId, listeningScore: number, technicalScore: number): RoundEvaluation {
    const w = ROUND_WEIGHTS[round];
    const combined = listeningScore * w.listening + technicalScore * w.technical;
    return {
        round,
        listeningScore,
        technicalScore,
        combinedScore: combined,
        status: 'scored',
        holdReasons: [],
        weights: { ...w },
        ballotsUsed: 3,
        judgesExpected: 3,
        judgesMissing: [],
    };
}

function buildShowcaseRanking(): ChampionshipRankingResult {
    const deepseekRounds = {
        perfect_set: scoredRound('perfect_set', 90, 70),
        live_challenge: scoredRound('live_challenge', 90, 70),
        recovery_challenge: scoredRound('recovery_challenge', 90, 70),
    };
    const rivalRounds = {
        perfect_set: scoredRound('perfect_set', 82, 88),
        live_challenge: scoredRound('live_challenge', 84, 84),
        recovery_challenge: scoredRound('recovery_challenge', 86, 92),
    };
    const heldRounds: RankedEntrant['rounds'] = {
        perfect_set: {
            round: 'perfect_set',
            listeningScore: 80,
            technicalScore: 76,
            combinedScore: null,
            status: 'held_incomplete_evidence',
            holdReasons: ['missing_ballot: judge-3'],
            weights: { ...ROUND_WEIGHTS.perfect_set },
            ballotsUsed: 2,
            judgesExpected: 3,
            judgesMissing: ['judge-3'],
        },
        live_challenge: scoredRound('live_challenge', 80, 76),
        recovery_challenge: scoredRound('recovery_challenge', 80, 76),
    };
    const deepseekOverall = (84 + 80 + 78) / 3;
    const rivalOverall = (83.8 + 84 + 89.6) / 3;
    return {
        schemaVersion: 1,
        ranker: 'championship-rank-v1',
        championshipId: 'season1-championship-showcase',
        rubric: 'championship-v1',
        rubricVersion: 'championship-v1.0',
        mode: 'full',
        generatedAt: null,
        weights: 'R1 70/30, R2 50/50, R3 40/60 (frozen dj4Contracts.CHAMPIONSHIP_ROUND_WEIGHTS)',
        status: 'ranked',
        comparison: { status: 'comparable', problems: [] },
        completeEntrants: ['rival-orbit', 'deepseek-opencode'],
        technicalCompleteEntrants: ['rival-orbit', 'deepseek-opencode', 'held-entry'],
        heldEntrants: [
            { entrantKey: 'held-entry', status: 'held_incomplete_evidence', holdReasons: ['perfect_set: missing_ballot: judge-3'], failedRound: null },
        ],
        winner: [{ entrantKey: 'rival-orbit', model: 'Model X', ide: 'IDE Y', score: rivalOverall, display: '85.80' }],
        titles: {
            overall: { entrants: ['rival-orbit'], score: rivalOverall, display: '85.80', tie: false },
            peoples: { entrants: ['deepseek-opencode'], score: 90, display: '90.00', tie: false },
            technical: { entrants: ['rival-orbit'], score: 88, display: '88.00', tie: false },
        },
        entrants: [
            {
                entrantKey: 'rival-orbit',
                model: 'Model X',
                ide: 'IDE Y',
                status: 'ranked',
                rank: 1,
                rounds: rivalRounds,
                overallScore: rivalOverall,
                displayOverall: '85.80',
                peoplesScore: (82 + 84 + 86) / 3,
                technicalScore: (88 + 84 + 92) / 3,
                holdReasons: [],
                failedRound: null,
                rankable: true,
                technicalComplete: true,
                telemetry: { modelThinkMs: 1320, toolLatencyMs: 980, totalTokens: 26100, costUsd: null, llmCalls: 3 },
            },
            {
                entrantKey: 'deepseek-opencode',
                model: 'DeepSeek V4.1 (Flash)',
                ide: 'OpenCode',
                status: 'ranked',
                rank: 2,
                rounds: deepseekRounds,
                overallScore: deepseekOverall,
                displayOverall: '80.67',
                peoplesScore: 90,
                technicalScore: 70,
                holdReasons: [],
                failedRound: null,
                rankable: true,
                technicalComplete: true,
                telemetry: { modelThinkMs: 840, toolLatencyMs: 1350, totalTokens: 18420, costUsd: 0.00412, llmCalls: 3 },
            },
            {
                entrantKey: 'held-entry',
                model: 'Model Z',
                ide: 'IDE W',
                status: 'held_incomplete_evidence',
                rank: null,
                rounds: heldRounds,
                overallScore: null,
                displayOverall: null,
                peoplesScore: null,
                technicalScore: 76,
                holdReasons: ['perfect_set: missing_ballot: judge-3'],
                failedRound: null,
                rankable: false,
                technicalComplete: true,
                telemetry: null,
            },
        ],
        automatedOnly: false,
        notes: [
            'Showcase fixture: mirrors championship-rank.mjs schemaVersion 1 output. 84/80/78 unrounded average = 80.67.',
            'Held entrants are never converted to 0 and never win a title. Complete entrants are still ranked.',
        ],
    };
}

function buildNonComparableRanking(): ChampionshipRankingResult {
    const problems = [
        'rival-orbit/live_challenge: rubricVersion championship-v1.0 != championship-v1.1',
        'rounds/recovery_challenge: crateSha256 7dcafd… != 9a1f2e…',
    ];
    const nonComparableRound = (round: ChampionshipRoundId): RoundEvaluation => ({
        round,
        listeningScore: null,
        technicalScore: null,
        combinedScore: null,
        status: 'non_comparable',
        holdReasons: [...problems],
        weights: { ...ROUND_WEIGHTS[round] },
    });
    const keys = ['entrant-a', 'entrant-b'];
    return {
        schemaVersion: 1,
        ranker: 'championship-rank-v1',
        championshipId: 'season1-championship-non-comparable-sample',
        rubric: 'championship-v1',
        rubricVersion: 'championship-v1.0',
        mode: 'full',
        generatedAt: null,
        weights: 'R1 70/30, R2 50/50, R3 40/60 (frozen dj4Contracts.CHAMPIONSHIP_ROUND_WEIGHTS)',
        status: 'non_comparable',
        comparison: { status: 'non_comparable', problems },
        completeEntrants: [],
        technicalCompleteEntrants: [],
        heldEntrants: [],
        winner: [],
        titles: { overall: null, peoples: null, technical: null },
        entrants: keys.map((entrantKey, index) => ({
            entrantKey,
            model: index === 0 ? 'Model A' : 'Model B',
            ide: index === 0 ? 'IDE A' : 'IDE B',
            status: 'non_comparable',
            rank: null,
            rounds: {
                perfect_set: nonComparableRound('perfect_set'),
                live_challenge: nonComparableRound('live_challenge'),
                recovery_challenge: nonComparableRound('recovery_challenge'),
            },
            overallScore: null,
            displayOverall: null,
            peoplesScore: null,
            technicalScore: null,
            holdReasons: [...problems],
            failedRound: null,
            rankable: false,
            technicalComplete: false,
            telemetry: null,
        })),
        automatedOnly: false,
        notes: ['Non-comparable sample: mixed task/crate/rubric signatures. No winner and no titles are declared.'],
    };
}

export const SHOWCASE_CHAMPIONSHIP_RANKING: ChampionshipRankingResult = buildShowcaseRanking();
export const SHOWCASE_NON_COMPARABLE_RANKING: ChampionshipRankingResult = buildNonComparableRanking();
