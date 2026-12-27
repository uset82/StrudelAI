#!/usr/bin/env node
// DJ4.61 — Deterministic championship recompute audit.
//
// Reads saved evidence, re-hashes every referenced input file, re-runs the adaptive ranking and
// recomputes every cue's expected downbeat time from bpm/meter/plannedBar (dj4Contracts meter
// rules: tempo counts quarter notes). A recorded cue time that differs from the recomputed
// boundary by more than toleranceMs is reported as `disputed`. Missing observations are reported
// as `missing_observation`, never as 0.
//
// Determinism: the report contains no wall-clock timestamp and no absolute machine paths; the
// same saved evidence produces the same inputDigest and auditDigest on every run.
//
// Evidence: same schema as championship-rank.mjs, plus optional cue observations:
//   "cueObservations": [
//     { "round": "perfect_set", "entrantKey": "a", "bpm": 120, "meter": "4/4", "toleranceMs": 50,
//       "cues": [ { "id": "c1", "plannedBar": 9, "recordedAtMs": 16000 } ] }
//   ]
// Cue groups are also collected from `entrant.rounds[round].cueTimings` (array) with optional
// `bpm` / `meter` / `toleranceMs` on the round entry; bpm falls back to the round baseline, then
// to the top-level `bpm`, then 120. Meter defaults to 4/4. Cue fields: id|requestId|bar,
// plannedBar|targetBar, recordedAtMs|audibleAtMs.
//
// CLI:
//   node tools/live-dj-bench/recompute-audit.mjs --evidence <evidence.json> --out <report.json>
//        [--fail-on-disputes] [--fail-on-incomplete]
//   exit 0 by default even with disputes; exit 1 if --fail-on-disputes and any cue is disputed
//   (or --fail-on-incomplete and inputs/observations are missing); exit 2 for unreadable evidence.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankChampionship } from './championship-rank.mjs';
import { recomputeCueTimes } from './championship.mjs';

export const AUDIT_SCHEMA_VERSION = 1;
export const AUDIT_KIND = 'championship-recompute-audit-v1';
const ROUND_IDS = ['perfect_set', 'live_challenge', 'recovery_challenge'];

export function sha256Hex(input) {
    return createHash('sha256').update(input).digest('hex');
}

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => [k, sortKeys(value[k])]));
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value));
}

export function sha256Json(value) {
    return sha256Hex(canonicalJson(value));
}

export function sha256File(path) {
    return sha256Hex(readFileSync(path));
}

function resolveInput(baseDir, raw) {
    return isAbsolute(raw) ? raw : resolve(baseDir, raw);
}

function relativeLike(baseDir, absolute) {
    // Stable, machine-independent label for the report/referenced input list.
    const base = resolve(baseDir);
    const abs = resolve(absolute);
    if (abs.startsWith(base)) return abs.slice(base.length).replace(/^[\\/]/, '').replace(/\\/g, '/');
    return basename(abs);
}

/** Gather every referenced input listed in evidence: explicit inputs + per-round evidence files. */
export function collectReferencedInputs(evidence) {
    const refs = [];
    const seen = new Set();
    const add = (path, expectedSha256 = null, kind = 'input') => {
        if (typeof path !== 'string' || path.length === 0) return;
        const key = `${path}|${expectedSha256 ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        refs.push({ path, expectedSha256: expectedSha256 ? String(expectedSha256).toLowerCase() : null, kind });
    };
    const explicit = [
        ...(Array.isArray(evidence?.inputs) ? evidence.inputs : []),
        ...(Array.isArray(evidence?.referencedInputs) ? evidence.referencedInputs : []),
    ];
    for (const item of explicit) {
        if (typeof item === 'string') add(item);
        else if (item && typeof item === 'object') add(item.path ?? item.file, item.sha256 ?? item.expectedSha256 ?? null, item.kind ?? 'input');
    }
    for (const roundId of ROUND_IDS) {
        const top = evidence?.rounds?.[roundId];
        if (top && typeof top === 'object') {
            for (const key of ['taskFile', 'taskPath', 'crateFile', 'frozenRoundFile']) if (top[key]) add(top[key], null, `${roundId}.${key}`);
        }
    }
    for (const entrant of Array.isArray(evidence?.entrants) ? evidence.entrants : []) {
        for (const roundId of ROUND_IDS) {
            const entry = entrant?.rounds?.[roundId];
            if (!entry || typeof entry !== 'object') continue;
            if (typeof entry.originalWav === 'string') add(entry.originalWav, entry.originalWavSha256 ?? null, 'originalWav');
            if (typeof entry.technicalProbe === 'string') add(entry.technicalProbe, null, 'technicalProbe');
            for (const ballot of Array.isArray(entry.ballots) ? entry.ballots : []) {
                if (typeof ballot === 'string') add(ballot, null, 'ballot');
            }
        }
    }
    return refs;
}

/** Re-hash all referenced inputs. Missing files stay explicit; expected digests are verified. */
export function rehashInputs(evidence, baseDir) {
    const refs = collectReferencedInputs(evidence);
    const rows = refs.map((ref) => {
        const absolute = resolveInput(baseDir, ref.path);
        const exists = existsSync(absolute) && statSync(absolute).isFile();
        let sha256 = null;
        let error = null;
        if (exists) {
            try {
                sha256 = sha256File(absolute);
            } catch (e) {
                error = e?.message ?? 'unreadable';
            }
        }
        return {
            kind: ref.kind,
            path: ref.path,
            resolved: relativeLike(baseDir, absolute),
            exists,
            sha256,
            expectedSha256: ref.expectedSha256,
            digestMatches: ref.expectedSha256 ? sha256 === ref.expectedSha256 : null,
            error,
        };
    });
    rows.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
    return rows;
}

export function collectCueGroups(evidence) {
    const groups = [];
    const fallbackBpm = typeof evidence?.bpm === 'number' ? evidence.bpm : 120;
    const fallbackMeter = evidence?.meter ?? '4/4';
    for (const group of Array.isArray(evidence?.cueObservations) ? evidence.cueObservations : []) {
        if (!group || !Array.isArray(group.cues)) continue;
        groups.push({
            source: 'cueObservations',
            round: group.round ?? null,
            entrantKey: group.entrantKey ?? null,
            bpm: typeof group.bpm === 'number' ? group.bpm : fallbackBpm,
            meter: group.meter ?? fallbackMeter,
            toleranceMs: typeof group.toleranceMs === 'number' ? group.toleranceMs : 50,
            cues: group.cues,
        });
    }
    for (const entrant of Array.isArray(evidence?.entrants) ? evidence.entrants : []) {
        for (const roundId of ROUND_IDS) {
            const entry = entrant?.rounds?.[roundId];
            const cues = entry?.cueTimings;
            if (!entry || !Array.isArray(cues)) continue;
            const baseline = evidence?.rounds?.[roundId] ?? {};
            groups.push({
                source: 'entrant.round.cueTimings',
                round: roundId,
                entrantKey: entrant?.entrantKey ?? null,
                bpm: typeof entry.bpm === 'number' ? entry.bpm : typeof baseline.bpm === 'number' ? baseline.bpm : fallbackBpm,
                meter: entry.meter ?? baseline.meter ?? fallbackMeter,
                toleranceMs: typeof entry.toleranceMs === 'number' ? entry.toleranceMs : 50,
                cues,
            });
        }
    }
    return groups;
}

/** Recompute every cue group and flatten disputes / missing observations. */
export function recomputeAllCues(evidence) {
    const groups = collectCueGroups(evidence).map((group) => {
        const result = recomputeCueTimes({ bpm: group.bpm, meter: group.meter, cues: group.cues, toleranceMs: group.toleranceMs });
        return {
            source: group.source,
            round: group.round,
            entrantKey: group.entrantKey,
            bpm: result.bpm,
            meter: result.meter,
            toleranceMs: result.toleranceMs,
            rows: result.rows,
            disputed: result.disputed,
            counts: {
                total: result.rows.length,
                consistent: result.rows.filter((row) => row.status === 'consistent').length,
                disputed: result.disputed.length,
                missingObservation: result.rows.filter((row) => row.status === 'missing_observation').length,
            },
        };
    });
    const disputedCues = [];
    const missingCueObservations = [];
    for (const group of groups) {
        for (const row of group.rows) {
            if (row.status === 'disputed') {
                disputedCues.push({ round: group.round, entrantKey: group.entrantKey, source: group.source, bpm: group.bpm, meter: group.meter, ...row });
            } else if (row.status === 'missing_observation') {
                missingCueObservations.push({ round: group.round, entrantKey: group.entrantKey, source: group.source, cueId: row.cueId, plannedBar: row.plannedBar, expectedMs: row.expectedMs });
            }
        }
    }
    const counts = {
        groups: groups.length,
        total: groups.reduce((sum, g) => sum + g.counts.total, 0),
        consistent: groups.reduce((sum, g) => sum + g.counts.consistent, 0),
        disputed: disputedCues.length,
        missingObservation: missingCueObservations.length,
    };
    return { groups, disputedCues, missingCueObservations, counts };
}

/**
 * Produce the deterministic audit report for one saved evidence file.
 * @param {string} evidencePath
 * @param {{ baseDir?: string, automatedOnly?: boolean }} [options]
 */
export function auditEvidence(evidencePath, options = {}) {
    const absolutePath = resolve(evidencePath);
    const evidence = JSON.parse(readFileSync(absolutePath, 'utf8'));
    const baseDir = options.baseDir ? resolve(options.baseDir) : evidence.baseDir ? resolve(dirname(absolutePath), evidence.baseDir) : dirname(absolutePath);
    const automatedOnly = options.automatedOnly === true || evidence.automatedOnly === true;

    const inputs = rehashInputs(evidence, baseDir);
    const inputDigest = sha256Json({
        evidence,
        inputs: inputs.map((row) => ({ path: row.path, kind: row.kind, exists: row.exists, sha256: row.sha256 })),
    });

    const ranking = rankChampionship(evidence, { baseDir, automatedOnly });
    const cues = recomputeAllCues(evidence);

    const missingInputs = inputs.filter((row) => !row.exists);
    const digestMismatches = inputs.filter((row) => row.digestMatches === false);
    const findings = {
        rankingStatus: ranking.status,
        disputedCueCount: cues.counts.disputed,
        disputedCues: cues.disputedCues,
        missingCueObservationCount: cues.counts.missingObservation,
        missingCueObservations: cues.missingCueObservations,
        missingInputs: missingInputs.map((row) => ({ kind: row.kind, path: row.path })),
        digestMismatches: digestMismatches.map((row) => ({ kind: row.kind, path: row.path, expectedSha256: row.expectedSha256, actualSha256: row.sha256 })),
        heldEntrants: ranking.heldEntrants,
        nonComparableProblems: ranking.comparison?.problems ?? [],
    };

    let status = 'clean';
    if (ranking.status === 'non_comparable') status = 'non_comparable';
    else if (cues.counts.disputed > 0) status = 'disputed';
    else if (missingInputs.length > 0 || digestMismatches.length > 0 || cues.counts.missingObservation > 0 || ranking.heldEntrants.length > 0 || ranking.status !== 'ranked') {
        status = 'incomplete';
    }

    const report = {
        schemaVersion: AUDIT_SCHEMA_VERSION,
        audit: AUDIT_KIND,
        evidenceFile: basename(absolutePath),
        inputDigest,
        auditDigest: null,
        status,
        inputs,
        cues,
        ranking,
        findings,
        notes: [
            'inputDigest = SHA-256 of canonical {evidence, referenced input paths + SHA-256}.',
            'auditDigest = SHA-256 of canonical report without auditDigest and without wall-clock timestamps.',
            'Recompute uses the frozen meter rule (tempo counts quarter notes) and flags any recorded cue time > toleranceMs from its planned bar boundary as disputed.',
            'Missing cue observations are reported as missing_observation, never as 0.',
            'No timestamps or absolute machine paths are written, so the same evidence audits identically on any machine.',
        ],
    };
    const digestPayload = { ...report, auditDigest: undefined };
    report.auditDigest = sha256Json(digestPayload);
    return report;
}

export function renderAuditSummary(report) {
    return {
        audit: report.audit,
        evidenceFile: report.evidenceFile,
        status: report.status,
        inputDigest: report.inputDigest,
        auditDigest: report.auditDigest,
        rankingStatus: report.ranking.status,
        completeEntrants: report.ranking.completeEntrants,
        heldEntrants: report.ranking.heldEntrants.map((e) => e.entrantKey),
        cues: report.cues.counts,
        missingInputs: report.findings.missingInputs,
        digestMismatches: report.findings.digestMismatches,
        winner: report.ranking.winner?.map((e) => e.entrantKey) ?? [],
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2);
    let evidencePath = null;
    let outPath = null;
    let failOnDisputes = false;
    let failOnIncomplete = false;
    let automatedOnly = false;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--evidence') evidencePath = argv[++i];
        else if (argv[i] === '--out') outPath = argv[++i];
        else if (argv[i] === '--fail-on-disputes') failOnDisputes = true;
        else if (argv[i] === '--fail-on-incomplete') failOnIncomplete = true;
        else if (argv[i] === '--automated-only') automatedOnly = true;
    }
    if (!evidencePath) {
        console.error('Usage: recompute-audit.mjs --evidence <evidence.json> --out <report.json> [--fail-on-disputes] [--fail-on-incomplete] [--automated-only]');
        process.exit(64);
    }
    let report;
    try {
        report = auditEvidence(evidencePath, { automatedOnly });
    } catch (error) {
        console.error(`[recompute-audit] ${error?.message ?? error}`);
        process.exit(2);
    }
    if (outPath) writeFileSync(resolve(outPath), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify(renderAuditSummary(report), null, 2)}\n`);
    if (failOnIncomplete && report.status === 'incomplete') process.exit(1);
    if (failOnDisputes && report.cues.counts.disputed > 0) process.exit(1);
    process.exit(0);
}
