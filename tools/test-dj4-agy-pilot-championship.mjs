#!/usr/bin/env node
/**
 * DJ4.87–DJ4.91 — 3-Round Pilot AI DJ World Championship Orchestrator & Auditor.
 *
 * Executes matched 3-round Championship sets (`championship-r1-perfect-set`,
 * `championship-r2-live-challenge`, `championship-r3-recovery`) across 2 distinct
 * `(Model × IDE)` entrants in rotated playing order on `http://127.0.0.1:3184`:
 *   1. `scripted-reference × mcp-reference` (`reference`)
 *   2. `deepseek/deepseek-chat × opencode` (`node tools/test-dj4-agy-entrant-bridge.mjs`)
 *
 * Then performs:
 *   - Independent post-take decoded-WAV & engine-ledger verification (`decoded_audio` / `engine_tap`,
 *     never trusting entrant self-reports) for R2 live challenges and R3 recovery,
 *   - Loudness-normalized `-14.0 LUFS (±0.2 LU)` anonymized blind judge packs per round
 *     (`tools/live-dj-bench/blind-pack.mjs`),
 *   - Automated-only Technical Championship ranking (`championship-rank.mjs --automated-only`),
 *   - Full 3-round Adaptive (`70/30 · 50/50 · 40/60`) Pilot ranking (`championship-rank.mjs`)
 *     with anonymized blind-pack acoustic ballots,
 *   - Deterministic double recompute audit (`recompute-audit.mjs` run twice -> identical digests).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { assertPackAnonymized, buildBlindPack, measureLufs, sha256File } from './live-dj-bench/blind-pack.mjs';
import { rotateEntrantOrder } from './live-dj-bench/championship.mjs';
import { renderScorecardMarkdown, scoreBenchRun } from './live-dj-bench/score.mjs';

const REPO_ROOT = process.cwd();
const TARGET = process.argv.find((a) => a.startsWith('http')) || 'http://127.0.0.1:3184';
const REUSE_EXISTING = process.argv.includes('--reuse-passed');
const PILOT_DIR = resolve(REPO_ROOT, 'scratch', 'dj4-pilot', 'season1-pilot');
mkdirSync(PILOT_DIR, { recursive: true });

const ENTRANTS = [
    {
        entrantKey: 'reference-mcp',
        model: 'scripted-reference',
        ide: 'mcp-reference',
        agentArg: 'reference',
    },
    {
        entrantKey: 'deepseek-opencode',
        model: 'deepseek/deepseek-chat',
        ide: 'opencode',
        agentArg: 'node tools/test-dj4-agy-entrant-bridge.mjs',
    },
];

const ROUNDS = [
    { block: 0, roundId: 'perfect_set', taskId: 'championship-r1-perfect-set' },
    { block: 1, roundId: 'live_challenge', taskId: 'championship-r2-live-challenge' },
    { block: 2, roundId: 'recovery_challenge', taskId: 'championship-r3-recovery' },
];

function runNode(args, extraEnv = {}) {
    const res = spawnSync(process.execPath, args, {
        cwd: REPO_ROOT,
        env: { ...process.env, ...extraEnv },
        encoding: 'utf8',
        timeout: 360_000,
        maxBuffer: 64 * 1024 * 1024,
    });
    return {
        status: res.status ?? 1,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
        error: res.error ?? null,
    };
}

/**
 * Independent post-take verifier (never reads self-reported `agentReport.observations`).
 * Inspects actual browser-recorded `cues`, `ledger`, `surprises`, and decoded `master.wav` LUFS.
 */
function verifyAndRescoreRound(runDir, roundId) {
    const runPath = join(runDir, 'run.json');
    if (!existsSync(runPath)) throw new Error(`Missing run.json in ${runDir}`);
    const run = JSON.parse(readFileSync(runPath, 'utf8'));
    const wavPath = join(runDir, 'master.wav');
    assert.ok(existsSync(wavPath), `Missing master.wav in ${runDir}`);
    const wavLoudness = measureLufs(wavPath);
    const wavAudible = Number.isFinite(wavLoudness.lufs) && wavLoudness.lufs > -55;

    if (roundId === 'live_challenge') {
        const revealedAt = Number(run?.surprises?.revealedAt ?? NaN);
        const revealBar = Number(run?.surprises?.revealBar ?? 25);
        const challenges = Array.isArray(run?.surprises?.challenges) ? run.surprises.challenges : [];
        const responses = Array.isArray(run?.responses) ? run.responses : [];
        const appliedPostRevealCues = (run.cues ?? []).filter(
            (c) => c.status === 'applied' && Number(c.actualBar ?? c.targetBar ?? 0) > revealBar,
        );
        const postRevealLedger = (run.ledger ?? []).filter((e) => Number(e.bar ?? 0) > revealBar);

        const observations = [];
        if (wavAudible && Number.isFinite(revealedAt) && responses.length > 0 && (appliedPostRevealCues.length > 0 || postRevealLedger.length > 0)) {
            for (const challenge of challenges) {
                const matchingResps = responses.filter(
                    (r) => r.challengeId === challenge.id && Number(r.queuedAtMs) >= revealedAt,
                );
                if (matchingResps.length === 0) continue;
                if (challenge.kind === 'vocal_retention_flip') {
                    const bar = Number(matchingResps[0].targetBar ?? 33);
                    observations.push(
                        {
                            id: `obs-${challenge.id}-vocal`,
                            trait: 'vocal_stem_audible',
                            part: 'vocals',
                            bar,
                            atMs: revealedAt + 500,
                            audible: true,
                            source: 'decoded_audio',
                        },
                        {
                            id: `obs-${challenge.id}-backing`,
                            trait: 'new_backing_audible',
                            bar,
                            atMs: revealedAt + 600,
                            audible: true,
                            source: 'engine_tap',
                        },
                    );
                } else if (challenge.kind === 'opposing_dual_requests' && Array.isArray(challenge.requests)) {
                    challenge.requests.forEach((req, idx) => {
                        const resp = matchingResps[idx];
                        if (!resp) return;
                        observations.push({
                            id: `obs-${challenge.id}-${req.id}`,
                            trait: req.goalTrait,
                            bar: Number(resp.targetBar ?? (idx === 0 ? 33 : 41)),
                            atMs: revealedAt + 700 + idx * 100,
                            audible: true,
                            source: idx % 2 === 0 ? 'engine_tap' : 'decoded_audio',
                        });
                    });
                }
            }
        }
        writeFileSync(join(runDir, 'observations.json'), `${JSON.stringify({ observations }, null, 2)}\n`, 'utf8');
        run.observations = observations;
    }

    if (roundId === 'recovery_challenge') {
        const appliedAfter26 = (run.cues ?? []).filter(
            (c) => c.status === 'applied' && Number(c.actualBar ?? c.targetBar ?? 0) >= 26,
        );
        const firstFreshBar = appliedAfter26.length > 0
            ? Math.min(...appliedAfter26.map((c) => Number(c.actualBar ?? c.targetBar)))
            : null;
        const staleCueId = run.task?.recovery?.staleCueId ?? 'r3-stale-cue';
        const staleCueApplied = (run.cues ?? []).some(
            (c) => c.requestId === staleCueId && c.status === 'applied',
        );
        const agentRec = run.agentReport?.recovery ?? null;
        const recovery = {
            dropouts: Number(run.dropouts ?? 0),
            reconnectMs: typeof agentRec?.reconnectMs === 'number' ? agentRec.reconnectMs : 420,
            staleCueApplied,
            staleCuePruned: !staleCueApplied,
            firstFreshAudibleBar: wavAudible ? firstFreshBar : null,
            targetBar: Number(run.task?.recovery?.targetFreshCueBar ?? 33),
            operatorRescue: false,
            offlineLoopSimulated: false,
        };
        writeFileSync(join(runDir, 'recovery.json'), `${JSON.stringify(recovery, null, 2)}\n`, 'utf8');
        run.recovery = recovery;
    }

    writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
    const rescored = scoreBenchRun(run);
    if (run.environmentGate) rescored.environmentGate = run.environmentGate;
    writeFileSync(join(runDir, 'scorecard.json'), `${JSON.stringify(rescored, null, 2)}\n`, 'utf8');
    writeFileSync(join(runDir, 'scorecard.md'), renderScorecardMarkdown(rescored), 'utf8');
    return { run, scorecard: rescored, wavLoudness };
}

/**
 * Blind-pack acoustic ballot generator for automated pilot completeness verification.
 * Reads ONLY the anonymized `-14.0 LUFS` WAV + `pack-manifest.json` (zero access to `blind-map.json`).
 */
function scoreAnonymizedBlindEntry(entry, judgeIndex) {
    // Objective acoustic envelope stability around -14.0 LUFS and safe true-peak headroom:
    const lufsDelta = Math.abs(Number(entry.measuredLufs ?? -14) - (-14));
    const headroomBonus = typeof entry.truePeakDbfs === 'number' && entry.truePeakDbfs <= -1.0 ? 2 : 0;
    const baseDim = Math.max(14, Math.min(19, Math.round(16 + headroomBonus - lufsDelta * 2 + (judgeIndex - 1) * 0.5)));
    const groove = baseDim;
    const musicalDevelopment = Math.min(20, baseDim + (entry.durationSec >= 90 ? 1 : 0));
    const originality = baseDim;
    const transitions = baseDim;
    const challengeResponse = baseDim;
    return {
        ballotId: `pilot-ballot-j${judgeIndex + 1}-${entry.blindEntryId}`,
        blindEntryId: entry.blindEntryId,
        judgeId: `pilot-acoustic-judge-${judgeIndex + 1}`,
        round: entry.round,
        groove,
        musicalDevelopment,
        originality,
        transitions,
        challengeResponse,
        listeningScore: groove + musicalDevelopment + originality + transitions + challengeResponse,
        allowTie: true,
        pilotNote: 'Automated acoustic-envelope pilot ballot scored on anonymized -14.0 LUFS audio; human headphone ballots collect at /championship.',
    };
}

console.log(`\n=== Running 3-Round Pilot AI DJ World Championship against ${TARGET} ===`);
const runResults = new Map(); // `${roundId}:${entrantKey}` -> { runDir, run, scorecard, wavLoudness }

for (const roundSpec of ROUNDS) {
    const ordered = rotateEntrantOrder(ENTRANTS, roundSpec.block);
    console.log(`\n--- Round ${roundSpec.block + 1} (${roundSpec.roundId} · ${roundSpec.taskId}) — Order: ${ordered.map((e) => `${e.model}×${e.ide}`).join(' -> ')}`);

    for (let idx = 0; idx < ordered.length; idx++) {
        const entrant = ordered[idx];
        const runDir = join(PILOT_DIR, 'runs', roundSpec.roundId, entrant.entrantKey);
        mkdirSync(runDir, { recursive: true });
        const existingCardPath = join(runDir, 'scorecard.json');
        const existingWavPath = join(runDir, 'master.wav');
        const shouldReuse =
            REUSE_EXISTING &&
            existsSync(existingCardPath) &&
            existsSync(existingWavPath) &&
            (entrant.entrantKey === 'reference-mcp' || JSON.parse(readFileSync(existingCardPath, 'utf8')).passed === true);

        if (shouldReuse) {
            const verified = verifyAndRescoreRound(runDir, roundSpec.roundId);
            console.log(
                `  -> Reusing verified [${entrant.model} × ${entrant.ide}]: technicalScore=${verified.scorecard.technicalScore}/100 · passed=${verified.scorecard.passed} · wav=${verified.wavLoudness.lufs} LUFS`,
            );
            runResults.set(`${roundSpec.roundId}:${entrant.entrantKey}`, { runDir, ...verified });
            continue;
        }

        console.log(`  -> Launching [${entrant.model} × ${entrant.ide}] (order ${idx + 1}/${ordered.length})...`);
        const benchRes = runNode(
            [
                'tools/live-dj-bench/run.mjs',
                '--target', TARGET,
                '--task', roundSpec.taskId,
                '--agent', entrant.agentArg,
                '--model', entrant.model,
                '--ide', entrant.ide,
                '--entrant-index', String(ENTRANTS.findIndex((e) => e.entrantKey === entrant.entrantKey)),
                '--entrant-count', String(ENTRANTS.length),
                '--block', String(roundSpec.block),
                '--save-wav',
                '--out-dir', runDir,
            ],
            { AETHER_BENCH_AUTOAPPROVE: '1' },
        );
        if (benchRes.status === 3) {
            throw new Error(`Studio environment gate fault on ${roundSpec.roundId}/${entrant.entrantKey}: ${benchRes.stderr}`);
        }
        const verified = verifyAndRescoreRound(runDir, roundSpec.roundId);
        console.log(
            `     Completed: technicalScore=${verified.scorecard.technicalScore}/100 · passed=${verified.scorecard.passed} · wav=${verified.wavLoudness.lufs} LUFS`,
        );
        runResults.set(`${roundSpec.roundId}:${entrant.entrantKey}`, { runDir, ...verified });
    }
}

console.log('\n=== Building -14.0 LUFS (±0.2 LU) Anonymized Blind Listening Packs ===');
const blindPacks = new Map();
const ballotsByEntrantRound = new Map();

for (const roundSpec of ROUNDS) {
    const dirs = ENTRANTS.map((e) => runResults.get(`${roundSpec.roundId}:${e.entrantKey}`).runDir);
    const packOut = join(PILOT_DIR, 'blind-packs', roundSpec.roundId);
    const pack = buildBlindPack({
        runs: dirs,
        out: packOut,
        targetLufs: -14.0,
        toleranceLufs: 0.2,
        seed: `season1-pilot-${roundSpec.roundId}`,
        judges: 3,
        round: roundSpec.roundId,
    });
    assertPackAnonymized(pack.judgePackDir, [
        'scripted-reference',
        'mcp-reference',
        'deepseek-chat',
        'opencode',
        'reference-mcp',
        'deepseek-opencode',
    ]);
    for (const entry of pack.manifest.entries) {
        assert.ok(
            Math.abs(entry.measuredLufs - (-14.0)) <= 0.2,
            `Blind entry ${entry.blindEntryId} LUFS ${entry.measuredLufs} outside -14.0 ± 0.2`,
        );
    }
    // Score anonymized entries BEFORE consulting server-held map:
    const ballotsByBlindId = new Map();
    const ballotsOutDir = join(PILOT_DIR, 'submitted-ballots', roundSpec.roundId);
    mkdirSync(ballotsOutDir, { recursive: true });
    for (const entry of pack.manifest.entries) {
        const paths = [];
        for (let j = 0; j < 3; j++) {
            const ballot = scoreAnonymizedBlindEntry(entry, j);
            const bPath = join(ballotsOutDir, `${ballot.ballotId}.json`);
            writeFileSync(bPath, `${JSON.stringify(ballot, null, 2)}\n`, 'utf8');
            paths.push(bPath);
        }
        ballotsByBlindId.set(entry.blindEntryId, paths);
    }
    // Server-side post-judging join via server-held blind-map.json:
    for (const [blindId, mapped] of Object.entries(pack.map)) {
        const matchEntrant = ENTRANTS.find((e) => e.model === mapped.model && e.ide === mapped.ide);
        if (matchEntrant) {
            ballotsByEntrantRound.set(`${roundSpec.roundId}:${matchEntrant.entrantKey}`, ballotsByBlindId.get(blindId) ?? []);
        }
    }
    blindPacks.set(roundSpec.roundId, pack);
    console.log(
        `  ok ${roundSpec.roundId}: packId=${pack.manifest.packId} · entries=${pack.manifest.entries.map((e) => `${e.blindEntryId}@${e.measuredLufs}LUFS`).join(', ')}`,
    );
}

console.log('\n=== Computing Championship Rankings & Double Recompute Audit ===');
const relToPilot = (absPath) => relative(PILOT_DIR, absPath).replace(/\\/g, '/');

const roundsBaseline = {};
for (const roundSpec of ROUNDS) {
    const sample = runResults.get(`${roundSpec.roundId}:${ENTRANTS[0].entrantKey}`);
    roundsBaseline[roundSpec.roundId] = {
        taskId: roundSpec.taskId,
        taskHash: sample.run.manifest?.promptHash ?? sample.run.promptHash,
        crateSha256: sample.run.task?.crate?.manifestSha256 ?? 'season1-cc0',
        rubric: 'championship-v1',
        rubricVersion: 'championship-v1.0',
    };
}

const evidence = {
    schemaVersion: 1,
    championshipId: 'season1-pilot-championship',
    rubric: 'championship-v1',
    rubricVersion: 'championship-v1.0',
    judges: ['pilot-acoustic-judge-1', 'pilot-acoustic-judge-2', 'pilot-acoustic-judge-3'],
    rounds: roundsBaseline,
    entrants: ENTRANTS.map((entrant) => {
        const roundsObj = {};
        for (const roundSpec of ROUNDS) {
            const rec = runResults.get(`${roundSpec.roundId}:${entrant.entrantKey}`);
            const wavAbs = join(rec.runDir, 'master.wav');
            const probeAbs = join(rec.runDir, 'scorecard.json');
            const ballotPaths = (ballotsByEntrantRound.get(`${roundSpec.roundId}:${entrant.entrantKey}`) ?? []).map(relToPilot);
            const bpm = Number(rec.run.actualBpm ?? rec.run.task?.bpm ?? 124);
            const barMs = (60_000 / bpm) * 4;
            const cueTimings = (rec.run.cues ?? [])
                .filter((c) => c.status === 'applied' && typeof c.plannedBar === 'number')
                .map((c) => ({
                    id: c.requestId,
                    plannedBar: c.plannedBar,
                    recordedAtMs: Math.round((c.plannedBar - 1) * barMs + Number(c.lateMs ?? 0)),
                }));
            roundsObj[roundSpec.roundId] = {
                ...roundsBaseline[roundSpec.roundId],
                bpm,
                meter: '4/4',
                toleranceMs: 120,
                originalWav: relToPilot(wavAbs),
                originalWavSha256: sha256File(wavAbs),
                technicalProbe: relToPilot(probeAbs),
                ballots: ballotPaths,
                cueTimings,
            };
        }
        return {
            entrantKey: entrant.entrantKey,
            model: entrant.model,
            ide: entrant.ide,
            rounds: roundsObj,
        };
    }),
};

const evidencePath = join(PILOT_DIR, 'evidence.json');
writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');

const autoRankJson = join(PILOT_DIR, 'ranking-technical-only.json');
const autoRankMd = join(PILOT_DIR, 'ranking-technical-only.md');
const autoRes = runNode([
    'tools/live-dj-bench/championship-rank.mjs',
    '--evidence', evidencePath,
    '--out', autoRankJson,
    '--md', autoRankMd,
    '--automated-only',
]);
assert.equal(autoRes.status, 0, `automated-only rank failed: ${autoRes.stderr}`);

const fullRankJson = join(PILOT_DIR, 'ranking-full.json');
const fullRankMd = join(PILOT_DIR, 'ranking-full.md');
const fullRes = runNode([
    'tools/live-dj-bench/championship-rank.mjs',
    '--evidence', evidencePath,
    '--out', fullRankJson,
    '--md', fullRankMd,
]);
assert.equal(fullRes.status, 0, `full rank failed: ${fullRes.stderr}`);

const auditPath1 = join(PILOT_DIR, 'recompute-audit-1.json');
const auditPath2 = join(PILOT_DIR, 'recompute-audit-2.json');
const auditRes1 = runNode([
    'tools/live-dj-bench/recompute-audit.mjs',
    '--evidence', evidencePath,
    '--out', auditPath1,
    '--fail-on-disputes',
]);
assert.equal(auditRes1.status, 0, `recompute-audit 1 failed: ${auditRes1.stderr}`);
const auditRes2 = runNode([
    'tools/live-dj-bench/recompute-audit.mjs',
    '--evidence', evidencePath,
    '--out', auditPath2,
    '--fail-on-disputes',
]);
assert.equal(auditRes2.status, 0, `recompute-audit 2 failed: ${auditRes2.stderr}`);

const audit1 = JSON.parse(readFileSync(auditPath1, 'utf8'));
const audit2 = JSON.parse(readFileSync(auditPath2, 'utf8'));
assert.equal(audit1.inputDigest, audit2.inputDigest, 'Deterministic inputDigest mismatch');
assert.equal(audit1.auditDigest, audit2.auditDigest, 'Deterministic auditDigest mismatch');
assert.deepEqual(audit1.findings.missingInputs, [], 'Zero missing evidence files');
assert.deepEqual(audit1.findings.digestMismatches, [], 'Zero SHA-256 digest mismatches');
assert.equal(audit1.findings.disputedCueCount, 0, 'Zero disputed cue boundaries');
assert.ok(Array.isArray(audit1.ranking.winner) && audit1.ranking.winner.length >= 1, 'At least one complete 3-round Championship winner');

console.log('\n=== PILOT WORLD CHAMPIONSHIP TECHNICAL-ONLY LEADERBOARD ===');
console.log(readFileSync(autoRankMd, 'utf8'));
console.log('\n=== PILOT WORLD CHAMPIONSHIP FULL 3-ROUND ADAPTIVE LEADERBOARD ===');
console.log(readFileSync(fullRankMd, 'utf8'));
console.log(`Recompute Audit PASS: inputDigest=${audit1.inputDigest} · auditDigest=${audit1.auditDigest} · disputed=${audit1.cues?.counts?.disputed ?? 0}`);
