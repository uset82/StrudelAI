#!/usr/bin/env node
// DJ4.60 — Adaptive 3-Round Championship ranker (People's / Technical / Overall).
//
// Rules (frozen in src/lib/dj/dj4Contracts.ts and docs/LIVE_DJ_BENCH.md):
//  - Each round combines a 0..100 blind listening score with a 0..100 technical score using the
//    frozen adaptive weights: R1 perfect_set 70/30, R2 live_challenge 50/50, R3 recovery 40/60.
//  - A round score is the UNROUNDED weighted sum. Overall is the UNROUNDED equal average of all
//    three round scores; it is displayed with two decimals (84, 80, 78 -> raw 80.666..., "80.67").
//  - Missing listening ballots, missing original WAVs or missing technical probes put the entrant
//    in HELD_INCOMPLETE_EVIDENCE. A held entrant is never converted to 0, weights never shift,
//    and a held entrant never wins a title. Other complete entrants can still win.
//  - Mixed round task / crate / rubric / rubricVersion signatures make the comparison
//    `non_comparable`: no winner and no titles are declared.
//  - Ties are allowed and shared: equal scores produce multiple entrants in the same title.
//  - `--automated-only` is the CI mode: technical evidence only. It declares a Technical title
//    (when complete) but never a People's or Overall title, because listening evidence is absent.
//
// Evidence JSON (schemaVersion 1) — paths are relative to the evidence file's directory unless
// `baseDir` is set. Inline objects are accepted anywhere a file path is accepted:
//
// {
//   "schemaVersion": 1,
//   "championshipId": "season1-championship",
//   "rubric": "championship-v1",
//   "rubricVersion": "championship-v1.0",
//   "judges": ["judge-1", "judge-2", "judge-3"],
//   "rounds": {                       // optional comparison baseline per round
//     "perfect_set": { "taskId": "championship-r1-perfect-set", "taskHash": "...", "crateSha256": "...", "rubric": "championship-v1", "rubricVersion": "championship-v1.0" },
//     "live_challenge": { ... }, "recovery_challenge": { ... }
//   },
//   "entrants": [{
//     "entrantKey": "entrant-a", "model": "Model X", "ide": "IDE Y",
//     "rounds": {
//       "perfect_set": {
//         "taskId": "championship-r1-perfect-set",
//         "taskHash": "...", "crateSha256": "...", "rubric": "championship-v1", "rubricVersion": "championship-v1.0",
//         "originalWav": "runs/a/r1/master.wav",      // required in full mode; file must exist
//         "originalWavSha256": "...",                  // optional: verified when present
//         "technicalProbe": "runs/a/r1/technical.json", // path to JSON {technicalScore|score, passed?} or inline object
//         "ballots": ["ballots/ballot-<judge>-<entrant>.json", ...], // paths or inline ChampionshipBlindBallot objects
//         "failedAttempt": false                        // optional explicit failure (never scored as 0)
//       },
//       "live_challenge": { ... }, "recovery_challenge": { ... }
//     }
//   }]
// }
//
// Ballot: { ballotId, blindEntryId, judgeId, round, groove?, musicalDevelopment?, originality?,
//           transitions?, challengeResponse?, listeningScore, allowTie? }
// `listeningScore` is used directly when it is a finite 0..100 number; otherwise it is derived
// from the five 0..20 dimension scores (their sum). Ties are simply equal scores.
//
// CLI:
//   node tools/live-dj-bench/championship-rank.mjs --evidence <evidence.json> [--out <out.json|out.md>]
//        [--md <out.md>] [--automated-only]
//   exit 0 = ranked/held output written; exit 2 = non_comparable.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CHAMPIONSHIP_RANKING_VERSION = 'championship-rank-v1';
export const ROUND_IDS = Object.freeze(['perfect_set', 'live_challenge', 'recovery_challenge']);
export const ROUND_WEIGHTS = Object.freeze({
    perfect_set: Object.freeze({ listening: 0.7, technical: 0.3 }),
    live_challenge: Object.freeze({ listening: 0.5, technical: 0.5 }),
    recovery_challenge: Object.freeze({ listening: 0.4, technical: 0.6 }),
});
export const HELD_INCOMPLETE_EVIDENCE = 'held_incomplete_evidence';
export const ROUND_WEIGHT_NOTE = 'R1 70/30, R2 50/50, R3 40/60 (frozen dj4Contracts.CHAMPIONSHIP_ROUND_WEIGHTS)';

const LISTENING_DIMENSIONS = ['groove', 'musicalDevelopment', 'originality', 'transitions', 'challengeResponse'];

export function weightsForRound(round) {
    const weights = ROUND_WEIGHTS[round];
    if (!weights) throw new Error(`Unknown championship round: ${String(round)}`);
    return weights;
}

export function round(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

/** Listening score of one ballot: explicit 0..100 listeningScore, else sum of the five 0..20 dimensions. */
export function deriveListeningScore(ballot) {
    if (!ballot || typeof ballot !== 'object') return null;
    if (typeof ballot.listeningScore === 'number' && Number.isFinite(ballot.listeningScore)) {
        const score = Math.max(0, Math.min(100, ballot.listeningScore));
        return score;
    }
    const dims = LISTENING_DIMENSIONS.map((key) => ballot[key]);
    if (dims.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        const sum = dims.reduce((a, b) => a + b, 0);
        return Math.max(0, Math.min(100, sum));
    }
    return null;
}

/** Unrounded adaptive round score (frozen contract: computeAdaptiveRoundScore). */
export function computeRoundScore(roundId, listeningScore, technicalScore) {
    const w = weightsForRound(roundId);
    if (typeof listeningScore !== 'number' || !Number.isFinite(listeningScore)) return null;
    if (typeof technicalScore !== 'number' || !Number.isFinite(technicalScore)) return null;
    return Math.max(0, Math.min(100, listeningScore)) * w.listening + Math.max(0, Math.min(100, technicalScore)) * w.technical;
}

export function computePeoplesScore(listeningScores) {
    const values = ROUND_IDS.map((id) => listeningScores[id]);
    if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
    return values.reduce((a, b) => a + b, 0) / values.length;
}

export function computeTechnicalAverage(technicalScores) {
    const values = ROUND_IDS.map((id) => technicalScores[id]);
    if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
    return values.reduce((a, b) => a + b, 0) / values.length;
}

export function computeOverall(roundScores) {
    const values = ROUND_IDS.map((id) => roundScores[id]);
    if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
    const raw = (values[0] + values[1] + values[2]) / 3;
    return { raw, displayed: raw.toFixed(2) };
}

function sha256File(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function resolvePath(baseDir, value) {
    if (typeof value !== 'string' || value.length === 0) return null;
    return isAbsolute(value) ? value : resolve(baseDir, value);
}

function loadJsonish(value, baseDir) {
    if (value === null || value === undefined) return { kind: 'missing', value: null };
    if (typeof value === 'string') {
        const path = resolvePath(baseDir, value);
        if (!path || !existsSync(path)) return { kind: 'missing', value: null, path: value };
        try {
            return { kind: 'file', value: JSON.parse(readFileSync(path, 'utf8')), path };
        } catch (error) {
            return { kind: 'invalid', value: null, path: value, error: error?.message ?? 'bad json' };
        }
    }
    if (typeof value === 'object') return { kind: 'inline', value };
    return { kind: 'invalid', value: null };
}

function normalizeRoundSignature(roundId, source) {
    return {
        round: roundId,
        taskId: source?.taskId ?? null,
        taskHash: source?.taskHash ?? source?.promptHash ?? null,
        crateSha256: source?.crateSha256 ?? null,
        rubric: source?.rubric ?? null,
        rubricVersion: source?.rubricVersion ?? null,
    };
}

function compareSignatures(a, b) {
    const fields = ['taskId', 'taskHash', 'crateSha256', 'rubric', 'rubricVersion'];
    return fields.filter((field) => a[field] !== b[field]);
}

// ── Evidence loading ─────────────────────────────────────────────────────────────────────────

export function loadEvidence(evidencePath) {
    const absolutePath = resolve(evidencePath);
    const raw = JSON.parse(readFileSync(absolutePath, 'utf8'));
    const baseDir = raw.baseDir ? resolve(dirname(absolutePath), raw.baseDir) : dirname(absolutePath);
    return { evidence: raw, absolutePath, baseDir };
}

function evaluateEntrantRound(roundId, entry, ctx) {
    const w = weightsForRound(roundId);
    const base = {
        round: roundId,
        listeningScore: null,
        technicalScore: null,
        combinedScore: null,
        status: HELD_INCOMPLETE_EVIDENCE,
        holdReasons: [],
        weights: { ...w },
        weighted: null,
        ballotsUsed: 0,
        judgesExpected: ctx.judges.length,
        judgesMissing: [],
    };
    const hold = (reason) => base.holdReasons.push(reason);

    if (!entry || typeof entry !== 'object') {
        hold('missing_round_entry');
        return base;
    }
    if (entry.failedAttempt === true || entry.attemptFailed === true) {
        base.status = 'failed_attempt';
        hold(entry.failedReason ? `failed_attempt: ${entry.failedReason}` : 'failed_attempt');
        return base;
    }

    // Technical probe: inline (technicalProbe object / technicalScore) or file path.
    let technicalSource = null;
    if (typeof entry.technicalProbe === 'string') {
        const loaded = loadJsonish(entry.technicalProbe, ctx.baseDir);
        if (loaded.kind === 'missing') hold(`missing_technical_probe: ${entry.technicalProbe}`);
        else if (loaded.kind === 'invalid') hold(`invalid_technical_probe: ${entry.technicalProbe} (${loaded.error})`);
        else technicalSource = loaded.value;
    } else if (entry.technicalProbe && typeof entry.technicalProbe === 'object') {
        technicalSource = entry.technicalProbe;
    } else if (typeof entry.technicalScore === 'number') {
        technicalSource = { technicalScore: entry.technicalScore, passed: entry.technicalPassed };
    } else if (entry.technicalProbe === null || entry.technicalProbe === undefined) {
        hold('missing_technical_probe');
    }

    if (technicalSource) {
        const raw = typeof technicalSource.technicalScore === 'number'
            ? technicalSource.technicalScore
            : typeof technicalSource.score === 'number'
              ? technicalSource.score
              : typeof technicalSource.totalScore === 'number'
                ? technicalSource.totalScore
                : null;
        if (typeof raw !== 'number' || !Number.isFinite(raw)) hold('missing_technical_probe: probe has no numeric technicalScore/score');
        else base.technicalScore = Math.max(0, Math.min(100, raw));
        if (technicalSource.passed === false || entry.technicalPassed === false) {
            base.status = 'failed_attempt';
            for (const failure of technicalSource.hardGateFailures ?? []) hold(`technical_hard_gate: ${failure}`);
            if (!base.holdReasons.some((reason) => reason.startsWith('technical_hard_gate'))) hold('technical_hard_gate_failed');
        }
    }

    // Original WAV: required in full mode (not in automated-only). A missing file is incomplete
    // evidence, never a zero.
    if (!ctx.automatedOnly && entry.originalWav !== undefined) {
        const wavPath = resolvePath(ctx.baseDir, entry.originalWav);
        if (!wavPath || !existsSync(wavPath)) {
            hold(`missing_original_wav: ${entry.originalWav}`);
        } else if (entry.originalWavSha256) {
            try {
                if (sha256File(wavPath) !== String(entry.originalWavSha256).toLowerCase()) hold(`original_wav_digest_mismatch: ${entry.originalWav}`);
            } catch (error) {
                hold(`unreadable_original_wav: ${entry.originalWav} (${error?.message ?? error})`);
            }
        }
    } else if (!ctx.automatedOnly && entry.originalWav === undefined) {
        hold('missing_original_wav');
    }

    // Ballots: required in full mode; every judge must have submitted one.
    if (!ctx.automatedOnly) {
        const rawBallots = Array.isArray(entry.ballots) ? entry.ballots : [];
        const ballots = [];
        for (const raw of rawBallots) {
            const loaded = loadJsonish(raw, ctx.baseDir);
            if (loaded.kind === 'missing') hold(`missing_ballot_file: ${typeof raw === 'string' ? raw : '(inline)'}`);
            else if (loaded.kind === 'invalid') hold(`invalid_ballot: ${loaded.error}`);
            else if (loaded.value && typeof loaded.value === 'object') ballots.push(loaded.value);
            else hold('invalid_ballot: not an object');
        }
        if (ballots.length === 0) hold('missing_ballot: no listening ballots');
        const byJudge = new Map();
        for (const ballot of ballots) {
            const judgeId = String(ballot.judgeId ?? '');
            if (!judgeId) {
                hold('invalid_ballot: missing judgeId');
                continue;
            }
            if (ballot.round !== undefined && ballot.round !== roundId) {
                hold(`invalid_ballot: judge ${judgeId} ballot round ${ballot.round} does not match ${roundId}`);
                continue;
            }
            if (byJudge.has(judgeId)) {
                hold(`duplicate_ballot: judge ${judgeId}`);
                continue;
            }
            byJudge.set(judgeId, ballot);
        }
        const expected = ctx.judges.length > 0 ? ctx.judges : [...byJudge.keys()].sort();
        if (ctx.judges.length === 0 && byJudge.size === 0) hold('missing_ballot: no judges configured and no ballots supplied');
        const scores = [];
        for (const judgeId of expected) {
            const ballot = byJudge.get(judgeId);
            if (!ballot) {
                base.judgesMissing.push(judgeId);
                continue;
            }
            const score = deriveListeningScore(ballot);
            if (score === null) {
                hold(`invalid_ballot: judge ${judgeId} has no listeningScore or dimension scores`);
                continue;
            }
            scores.push(score);
        }
        if (base.judgesMissing.length > 0) hold(`missing_ballot: ${base.judgesMissing.join(', ')}`);
        base.ballotsUsed = scores.length;
        if (scores.length > 0 && base.judgesMissing.length === 0 && !base.holdReasons.some((r) => r.startsWith('invalid_ballot') || r.startsWith('duplicate_ballot'))) {
            base.listeningScore = scores.reduce((a, b) => a + b, 0) / scores.length;
        }
    }

    if (base.status === 'failed_attempt') return base;

    // CI mode: only the technical half is assessed. No listening score is invented and no combined
    // score is computed; the round stays 'scored' for technical display only.
    if (ctx.automatedOnly) {
        base.listeningScore = null;
        base.combinedScore = null;
        base.weighted = null;
        base.automatedOnly = true;
        if (base.technicalScore === null) {
            hold('no_usable_round_scores');
            return base;
        }
        if (base.holdReasons.length > 0) {
            base.status = HELD_INCOMPLETE_EVIDENCE;
            return base;
        }
        base.status = 'scored';
        return base;
    }

    if (base.listeningScore === null && base.technicalScore === null) {
        hold('no_usable_round_scores');
        return base;
    }

    if (base.holdReasons.length > 0) {
        // Held: keep every usable verified component for transparency but never compute a
        // combined score from incomplete evidence (weights never shift, missing is never 0).
        return base;
    }

    base.combinedScore = computeRoundScore(roundId, base.listeningScore, base.technicalScore);
    base.weighted = {
        listening: round(base.listeningScore * w.listening, 4),
        technical: round(base.technicalScore * w.technical, 4),
        rawCombined: base.combinedScore,
    };
    base.status = 'scored';
    return base;
}

function titleFor(entrants, pick, format) {
    const candidates = entrants
        .map((entrant) => ({ entrantKey: entrant.entrantKey, value: pick(entrant) }))
        .filter((row) => typeof row.value === 'number' && Number.isFinite(row.value));
    if (candidates.length === 0) return null;
    const best = Math.max(...candidates.map((row) => row.value));
    const winners = candidates.filter((row) => Math.abs(row.value - best) < 1e-9).map((row) => row.entrantKey).sort();
    return {
        entrants: winners,
        score: best,
        display: format === 'twoDecimals' ? best.toFixed(2) : String(Math.round(best * 100) / 100),
        tie: winners.length > 1,
    };
}

/**
 * Rank a championship evidence object.
 * @param {object} evidence Parsed evidence JSON (see file header).
 * @param {{ automatedOnly?: boolean }} [options]
 */
export function rankChampionship(evidence, options = {}) {
    const automatedOnly = options.automatedOnly === true || evidence?.automatedOnly === true;
    const judges = Array.isArray(evidence?.judges) ? evidence.judges.map(String) : [];
    const rawEntrants = Array.isArray(evidence?.entrants) ? evidence.entrants : [];
    const ctx = { baseDir: options.baseDir ?? process.cwd(), judges, automatedOnly };
    const comparisonProblems = [];

    // ── Comparability: every round must share task, crate, rubric and rubric version. ────────
    const baseline = {};
    for (const roundId of ROUND_IDS) {
        const top = evidence?.rounds?.[roundId];
        if (top && typeof top === 'object') baseline[roundId] = normalizeRoundSignature(roundId, { rubric: evidence?.rubric, rubricVersion: evidence?.rubricVersion, ...top });
    }
    for (const entrant of rawEntrants) {
        const key = String(entrant?.entrantKey ?? 'unnamed');
        for (const roundId of ROUND_IDS) {
            const entry = entrant?.rounds?.[roundId];
            if (!entry || typeof entry !== 'object') continue;
            const signature = normalizeRoundSignature(roundId, {
                rubric: evidence?.rubric,
                rubricVersion: evidence?.rubricVersion,
                ...entry,
            });
            if (!baseline[roundId]) baseline[roundId] = signature;
            const differing = compareSignatures(baseline[roundId], signature);
            if (differing.length > 0) {
                comparisonProblems.push(`${key}/${roundId}: ${differing.map((field) => `${field} ${String(baseline[roundId][field])} != ${String(signature[field])}`).join(', ')}`);
            }
        }
    }
    // Top-level rubric sanity (a championship ranking only compares championship-v1 evidence).
    const declaredRubric = evidence?.rubric ?? null;
    const declaredVersion = evidence?.rubricVersion ?? null;
    for (const roundId of ROUND_IDS) {
        const base = baseline[roundId];
        if (!base) continue;
        if (declaredRubric && base.rubric && base.rubric !== declaredRubric) comparisonProblems.push(`rounds/${roundId}: rubric ${base.rubric} != ${declaredRubric}`);
        if (declaredRubric && base.rubric && declaredRubric !== 'championship-v1') comparisonProblems.push(`rubric ${declaredRubric} is not championship-v1`);
        if (declaredVersion && base.rubricVersion && base.rubricVersion !== declaredVersion) comparisonProblems.push(`rounds/${roundId}: rubricVersion ${base.rubricVersion} != ${declaredVersion}`);
        if (!base.taskId) comparisonProblems.push(`rounds/${roundId}: missing taskId`);
        if (!base.rubricVersion) comparisonProblems.push(`rounds/${roundId}: missing rubricVersion`);
    }
    const nonComparable = comparisonProblems.length > 0;

    const entrants = rawEntrants.map((raw) => {
        const entrantKey = String(raw?.entrantKey ?? 'unnamed');
        const roundEvals = {};
        for (const roundId of ROUND_IDS) {
            if (nonComparable) {
                roundEvals[roundId] = {
                    round: roundId,
                    listeningScore: null,
                    technicalScore: null,
                    combinedScore: null,
                    status: 'non_comparable',
                    holdReasons: [...comparisonProblems],
                    weights: { ...ROUND_WEIGHTS[roundId] },
                };
            } else {
                roundEvals[roundId] = evaluateEntrantRound(roundId, raw?.rounds?.[roundId], ctx);
            }
        }
        const listeningScores = Object.fromEntries(ROUND_IDS.map((id) => [id, roundEvals[id].listeningScore]));
        const technicalScores = Object.fromEntries(ROUND_IDS.map((id) => [id, roundEvals[id].technicalScore]));
        const roundScores = Object.fromEntries(ROUND_IDS.map((id) => [id, roundEvals[id].combinedScore]));
        const allScored = !automatedOnly && ROUND_IDS.every((id) => roundEvals[id].status === 'scored' && roundEvals[id].combinedScore !== null);
        const technicalComplete = ROUND_IDS.every((id) => typeof roundEvals[id].technicalScore === 'number') && ROUND_IDS.every((id) => roundEvals[id].status !== 'failed_attempt');
        const overall = allScored ? computeOverall(roundScores) : null;
        const peoples = automatedOnly ? null : allScored ? computePeoplesScore(listeningScores) : null;
        const technicalAvg = technicalComplete ? computeTechnicalAverage(technicalScores) : null;
        const holdReasons = [];
        for (const id of ROUND_IDS) for (const reason of roundEvals[id].holdReasons) holdReasons.push(`${id}: ${reason}`);
        const failedRound = ROUND_IDS.find((id) => roundEvals[id].status === 'failed_attempt');
        const status = allScored ? 'ranked' : HELD_INCOMPLETE_EVIDENCE;
        return {
            entrantKey,
            model: raw?.model ?? 'unknown',
            ide: raw?.ide ?? 'unknown',
            status,
            rankable: automatedOnly ? technicalComplete : allScored,
            technicalComplete,
            failedRound: failedRound ?? null,
            rounds: roundEvals,
            overallScore: overall ? overall.raw : null,
            displayOverall: overall ? overall.displayed : null,
            peoplesScore: peoples,
            technicalScore: technicalAvg,
            holdReasons: nonComparable ? [...comparisonProblems, ...holdReasons] : holdReasons,
        };
    });

    // Ordering: ranked (complete) entrants by raw overall descending (automated-only: technical
    // descending), ties share the same rank; held / failed / non-comparable entrants after them
    // in stable input order and are never given a 0.
    const scoredEntrants = entrants.filter((e) => (automatedOnly ? e.rankable === true : e.status === 'ranked'));
    const heldEntrants = entrants.filter((e) => !scoredEntrants.includes(e));
    scoredEntrants.sort((a, b) => {
        const av = automatedOnly ? a.technicalScore : a.overallScore;
        const bv = automatedOnly ? b.technicalScore : b.overallScore;
        return bv - av || a.entrantKey.localeCompare(b.entrantKey);
    });
    let previousValue = null;
    let previousRank = 0;
    scoredEntrants.forEach((entrant, index) => {
        const value = automatedOnly ? entrant.technicalScore : entrant.overallScore;
        const rank = previousValue !== null && Math.abs(value - previousValue) < 1e-9 ? previousRank : index + 1;
        entrant.rank = rank;
        previousValue = value;
        previousRank = rank;
    });
    for (const entrant of heldEntrants) entrant.rank = null;
    const ordered = [...scoredEntrants, ...heldEntrants];

    const completeRanked = scoredEntrants;
    const technicalCandidates = entrants.filter((e) => e.technicalComplete === true);
    const titles = nonComparable
        ? { overall: null, peoples: null, technical: null }
        : {
              overall: automatedOnly ? null : titleFor(completeRanked, (e) => e.overallScore, 'twoDecimals'),
              peoples: automatedOnly ? null : titleFor(completeRanked, (e) => e.peoplesScore, 'twoDecimals'),
              technical: titleFor(technicalCandidates, (e) => e.technicalScore, 'twoDecimals'),
          };
    const winnerKeys = nonComparable ? [] : titles.overall?.entrants ?? [];
    const winner = winnerKeys.length > 0 ? ordered.filter((e) => winnerKeys.includes(e.entrantKey)).map((e) => ({ entrantKey: e.entrantKey, model: e.model, ide: e.ide, score: titles.overall.score, display: titles.overall.display })) : [];

    return {
        schemaVersion: 1,
        ranker: CHAMPIONSHIP_RANKING_VERSION,
        championshipId: evidence?.championshipId ?? null,
        rubric: evidence?.rubric ?? null,
        rubricVersion: evidence?.rubricVersion ?? null,
        mode: automatedOnly ? 'automated-only' : 'full',
        // Deterministic: no wall-clock timestamp here, so saved evidence recomputes identically.
        generatedAt: evidence?.generatedAt ?? null,
        weights: ROUND_WEIGHT_NOTE,
        status: nonComparable ? 'non_comparable' : 'ranked',
        comparison: {
            status: nonComparable ? 'non_comparable' : 'comparable',
            problems: comparisonProblems,
        },
        completeEntrants: completeRanked.map((e) => e.entrantKey),
        technicalCompleteEntrants: technicalCandidates.map((e) => e.entrantKey),
        heldEntrants: heldEntrants.map((e) => ({ entrantKey: e.entrantKey, status: e.status ?? HELD_INCOMPLETE_EVIDENCE, holdReasons: e.holdReasons, failedRound: e.failedRound ?? null })),
        winner,
        titles,
        entrants: ordered,
        automatedOnly,
        notes: [
            'Round score = listening * listeningWeight + technical * technicalWeight using frozen weights 70/30, 50/50, 40/60 (unrounded).',
            'Overall = unrounded equal average of the three round scores; displayOverall is that raw value with two decimals.',
            'People\'s = average listening score across all three rounds; Technical = average technical score across all three rounds.',
            'Held entrants (missing ballots, original WAV or technical probe) are never scored 0 and never win a title; weights never shift.',
            automatedOnly ? 'automated-only: listening evidence was not assessed; no People\'s or Overall title is declared.' : 'Full mode: blind listening + verified technical evidence.',
        ],
    };
}

export function renderRankingMarkdown(result) {
    const lines = [
        '# AI DJ World Championship — Adaptive Ranking',
        '',
        `- **Status:** \`${result.status}\`${result.mode === 'automated-only' ? ' · **CI mode: automated-only (technical evidence)**' : ''}`,
        `- **Championship:** ${result.championshipId ?? '—'} · **Rubric:** \`${result.rubric ?? '—'}\` (${result.rubricVersion ?? '—'})`,
        `- **Weights:** ${result.weights}`,
        `- **Generated:** ${result.generatedAt ?? 'deterministic recompute (no wall-clock timestamp)'}`,
        '',
    ];
    if (result.status === 'non_comparable') {
        lines.push('## Non-comparable evidence', '', ...result.comparison.problems.map((p) => `- ${p}`), '', 'No winner and no titles are declared.', '');
        return `${lines.join('\n')}\n`;
    }
    const titleLine = (name, title) => title
        ? `| ${name} | ${title.entrants.map((k) => `**${k}**`).join(' / ')} | ${title.display}${title.tie ? ' (tie)' : ''} |`
        : `| ${name} | — | — |`;
    lines.push('## Titles', '', '| Title | Entrants | Score |', '|---|---|---:|');
    lines.push(titleLine('Overall Champion', result.titles.overall));
    lines.push(titleLine("People's (listening average)", result.titles.peoples));
    lines.push(titleLine('Technical (technical average)', result.titles.technical));
    lines.push('');
    lines.push(
        '## Entrants',
        '',
        '| Rank | Entrant | Model | IDE | Overall | Display | People\'s | Technical | R1 (70/30) | R2 (50/50) | R3 (40/60) | Status |',
        '|---:|---|---|---|---:|---:|---:|---:|---|---|---|---|',
    );
    for (const entrant of result.entrants) {
        const cell = (id) => {
            const r = entrant.rounds[id];
            if (r.status === 'scored' && r.combinedScore !== null && r.listeningScore !== null) {
                return `${r.combinedScore.toFixed(2)} (L ${r.listeningScore.toFixed(1)} / T ${r.technicalScore.toFixed(1)})`;
            }
            if (r.status === 'scored' && r.technicalScore !== null) return `T ${r.technicalScore.toFixed(1)} (listening not assessed)`;
            return `— (${r.status})`;
        };
        lines.push(
            `| ${entrant.rank ?? '—'} | \`${entrant.entrantKey}\` | ${entrant.model} | ${entrant.ide} | ${entrant.overallScore ?? '—'} | ${entrant.displayOverall ?? '—'} | ${entrant.peoplesScore ?? '—'} | ${entrant.technicalScore ?? '—'} | ${cell('perfect_set')} | ${cell('live_challenge')} | ${cell('recovery_challenge')} | ${entrant.status} |`,
        );
    }
    lines.push('');
    if (result.heldEntrants.length > 0) {
        lines.push('## Held / incomplete evidence', '');
        for (const held of result.heldEntrants) {
            lines.push(`- \`${held.entrantKey}\` — ${held.status}${held.holdReasons.length ? `: ${held.holdReasons.join('; ')}` : ''}`);
        }
        lines.push('', 'Held entrants are never converted to 0 and never win a title. Complete entrants are still ranked normally.', '');
    }
    lines.push('## Rules', '', ...result.notes.map((n) => `- ${n}`), '');
    return `${lines.join('\n')}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2);
    let evidencePath = null;
    let outPath = null;
    let mdPath = null;
    let automatedOnly = false;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--evidence') evidencePath = argv[++i];
        else if (argv[i] === '--out') outPath = argv[++i];
        else if (argv[i] === '--md') mdPath = argv[++i];
        else if (argv[i] === '--automated-only') automatedOnly = true;
    }
    if (!evidencePath) {
        console.error('Usage: championship-rank.mjs --evidence <evidence.json> [--out <out.json|out.md>] [--md <out.md>] [--automated-only]');
        process.exit(64);
    }
    const { evidence, baseDir } = loadEvidence(evidencePath);
    const result = rankChampionship(evidence, { automatedOnly, baseDir });
    const markdown = renderRankingMarkdown(result);
    if (outPath) {
        const abs = resolve(outPath);
        writeFileSync(abs, extname(abs).toLowerCase() === '.md' ? markdown : `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    }
    if (mdPath) writeFileSync(resolve(mdPath), markdown, 'utf8');
    process.stdout.write(markdown);
    process.exit(result.status === 'non_comparable' ? 2 : 0);
}
