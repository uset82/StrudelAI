#!/usr/bin/env node
// DJ4.59 — Blind listening pack builder.
//
// Turns completed championship runs into an anonymized judge pack whose audio is loudness-matched
// to a single target (-14.0 LUFS by default, tolerance 0.2 LU), so a louder master cannot win a
// listening vote by level alone. Originals are never modified: normalized copies are written to
// the judge pack and the mapping from opaque blind ids to models/IDEs/runs is written to a
// SEPARATE server-held directory outside the pack.
//
// Output layout:
//   <out>/judge-pack/
//     audio/<blind-id>.wav                  normalized, metadata-stripped copy at target LUFS
//     ballots/ballot-<blind-id>.json        blank ballot template for every judge (ties allowed)
//     JUDGE-INSTRUCTIONS.md                 blind judging rules (no model/IDE/prompt spoilers)
//     pack-manifest.json                    measured LUFS, gain, duration, sha256 (NO model/IDE)
//   <out>/server-held/blind-map.json        blind id -> model / ide / run dir / originals (secret)
//
// CLI:
//   node tools/live-dj-bench/blind-pack.mjs --runs <dir-or-wav> [<dir-or-wav> ...] --out <dir>
//        [--target-lufs -14] [--tolerance 0.2] [--seed <seed>] [--judges 3] [--round <round>]
//        [--ffmpeg <path>] [--ffprobe <path>]
//
// Run directories must contain `master.wav`; optional `manifest.json` / `run.json` /
// `scorecard.json` supply model, ide, round, taskId and crateSha256. Explicit `.wav` paths use the
// file itself and any run metadata next to it. A pack must contain exactly one round/task/crate.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BLIND_PACK_SCHEMA_VERSION = 1;
export const DEFAULT_TARGET_LUFS = -14.0;
export const DEFAULT_TOLERANCE_LUFS = 0.2;

export function sha256File(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function sha256Text(text) {
    return createHash('sha256').update(text).digest('hex');
}

function round(value, digits = 3) {
    const factor = 10 ** digits;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function seedToInt(seed) {
    const hex = sha256Text(String(seed ?? '')).slice(0, 8);
    return parseInt(hex, 16) >>> 0;
}

/** Deterministic shuffle (for a given seed) so a pack can be reproduced from the same seed. */
export function shuffleDeterministic(items, seed = 'championship') {
    const list = items.slice();
    const rand = mulberry32(seedToInt(seed));
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

/** Opaque, non-sequential blind id. It reveals nothing about model, IDE or run directory. */
export function deriveBlindId(seed, index, audioSha256) {
    return `blind-${sha256Text(`${String(seed)}:${index}:${audioSha256}`).slice(0, 12)}`;
}

// ── Audio measurement / normalization ────────────────────────────────────────────────────────

export function measureLufs(audioPath, { ffmpeg = 'ffmpeg' } = {}) {
    const result = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', audioPath, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'], {
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error) throw new Error(`ffmpeg ebur128 failed to start: ${result.error.message}`);
    if (result.status !== 0 && !/Integrated loudness:/.test(output)) {
        throw new Error(`ffmpeg ebur128 failed (exit ${result.status}): ${output.slice(-500)}`);
    }
    const integrated = /Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+)\s*LUFS/.exec(output);
    const peak = /True peak:\s*\n\s*Peak:\s*(-?[\d.]+)\s*dBFS/.exec(output);
    if (!integrated) throw new Error('ffmpeg ebur128 output had no Integrated loudness summary.');
    return {
        lufs: round(Number(integrated[1]), 2),
        truePeakDbfs: peak ? round(Number(peak[1]), 2) : null,
    };
}

export function probeDurationSec(audioPath, { ffprobe = 'ffprobe' } = {}) {
    try {
        const out = execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', audioPath], { encoding: 'utf8', timeout: 20_000 }).trim();
        const seconds = Number(out);
        return Number.isFinite(seconds) ? round(seconds, 3) : null;
    } catch {
        return null;
    }
}

/**
 * Render an untouched-source normalized copy at `targetLufs` (default -14.0 LUFS), re-measuring
 * and correcting gain until within `toleranceLufs` (default 0.2 LU). Throws if it cannot converge.
 * The source file is only read. Metadata is stripped so tags cannot leak a model or IDE name.
 */
export function normalizeToLufs(inputPath, outputPath, options = {}) {
    const targetLufs = Number(options.targetLufs ?? DEFAULT_TARGET_LUFS);
    const toleranceLufs = Number(options.toleranceLufs ?? DEFAULT_TOLERANCE_LUFS);
    const ffmpeg = options.ffmpeg ?? 'ffmpeg';
    const source = measureLufs(inputPath, { ffmpeg });
    if (!Number.isFinite(source.lufs) || source.lufs <= -69.9) {
        throw new Error(`Source ${inputPath} is silent or unmeasurable (${source.lufs} LUFS); cannot loudness-match.`);
    }
    mkdirSync(dirname(resolve(outputPath)), { recursive: true });
    let gainDb = round(targetLufs - source.lufs, 2);
    let measured = null;
    let attempts = 0;
    for (let i = 0; i < 5; i++) {
        attempts = i + 1;
        const render = spawnSync(
            ffmpeg,
            ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath, '-map_metadata', '-1', '-af', `volume=${gainDb.toFixed(2)}dB`, '-c:a', 'pcm_s16le', outputPath],
            { encoding: 'utf8', timeout: 180_000 },
        );
        if (render.error) throw new Error(`ffmpeg normalization failed to start: ${render.error.message}`);
        if (render.status !== 0) throw new Error(`ffmpeg normalization failed (exit ${render.status}): ${(render.stderr ?? '').slice(-500)}`);
        measured = measureLufs(outputPath, { ffmpeg });
        if (Math.abs(measured.lufs - targetLufs) <= toleranceLufs) {
            return {
                ok: true,
                sourceLufs: source.lufs,
                targetLufs,
                toleranceLufs,
                gainDb: round(gainDb, 2),
                measuredLufs: measured.lufs,
                truePeakDbfs: measured.truePeakDbfs,
                attempts,
                outputSha256: sha256File(outputPath),
                durationSec: probeDurationSec(outputPath, { ffprobe: options.ffprobe ?? 'ffprobe' }),
            };
        }
        gainDb = round(gainDb + (targetLufs - measured.lufs), 2);
    }
    const error = new Error(`Could not land ${outputPath} within ${toleranceLufs} LU of ${targetLufs}: measured ${measured?.lufs} LUFS after ${attempts} attempts (source ${source.lufs}, gain ${gainDb} dB).`);
    error.code = 'normalization_not_converged';
    error.details = { sourceLufs: source.lufs, measuredLufs: measured?.lufs, gainDb, attempts };
    throw error;
}

// ── Run discovery ────────────────────────────────────────────────────────────────────────────

function readJsonIfExists(path) {
    if (!existsSync(path)) return null;
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return null;
    }
}

function metadataForRunDir(runDir) {
    const run = readJsonIfExists(join(runDir, 'run.json'));
    const manifest = readJsonIfExists(join(runDir, 'manifest.json'));
    const scorecard = readJsonIfExists(join(runDir, 'scorecard.json'));
    const pick = (...values) => values.find((value) => value !== undefined && value !== null && value !== '');
    return {
        model: pick(run?.model, manifest?.model, scorecard?.model, run?.agentReport?.model),
        ide: pick(run?.ide, manifest?.ide, scorecard?.ide, run?.agentReport?.ide),
        round: pick(run?.round, manifest?.round, scorecard?.round, run?.task?.round),
        taskId: pick(run?.taskId, manifest?.taskId, scorecard?.taskId, run?.task?.id),
        crateSha256: pick(manifest?.crateSha256, scorecard?.crateSha256, run?.task?.crate?.manifestSha256, run?.crateSha256),
        entrantKey: pick(run?.entrantKey, manifest?.entrantKey, run?.agent),
    };
}

/**
 * Collect run directories / wav files. A directory contributes `master.wav` (or one level of
 * subdirectories each containing `master.wav`). Returns entries with audio path, metadata and
 * original sha256. Does not modify anything.
 */
export function collectRuns(inputs, { round = null } = {}) {
    const entries = [];
    const visit = (target) => {
        const abs = resolve(target);
        if (!existsSync(abs)) throw new Error(`Run path does not exist: ${target}`);
        const st = statSync(abs);
        if (st.isFile()) {
            if (extname(abs).toLowerCase() === '.wav') {
                const runDir = dirname(abs);
                entries.push({ runDir, audioPath: abs, ...metadataForRunDir(runDir) });
                return;
            }
            throw new Error(`Unsupported run input file (expected .wav or a run directory): ${target}`);
        }
        const direct = join(abs, 'master.wav');
        if (existsSync(direct)) {
            entries.push({ runDir: abs, audioPath: direct, ...metadataForRunDir(abs) });
            return;
        }
        let found = 0;
        for (const child of readdirSync(abs).sort()) {
            const sub = join(abs, child);
            if (statSync(sub).isDirectory() && existsSync(join(sub, 'master.wav'))) {
                entries.push({ runDir: sub, audioPath: join(sub, 'master.wav'), ...metadataForRunDir(sub) });
                found++;
            }
        }
        if (found === 0) throw new Error(`No master.wav found in run directory: ${target}`);
    };
    for (const input of inputs) visit(input);
    const filtered = round ? entries.filter((entry) => entry.round === round) : entries;
    if (filtered.length === 0) throw new Error(`No runs matched${round ? ` round "${round}"` : ''}.`);
    return filtered;
}

function enforceSingleComparableSet(entries) {
    const rounds = [...new Set(entries.map((entry) => entry.round ?? 'unknown'))];
    if (rounds.length > 1) throw new Error(`Blind pack must contain one round; found: ${rounds.join(', ')}. Filter with --round.`);
    const tasks = [...new Set(entries.map((entry) => entry.taskId ?? 'unknown'))];
    if (tasks.length > 1) throw new Error(`Blind pack must contain one task; found: ${tasks.join(', ')}.`);
    const crates = [...new Set(entries.map((entry) => entry.crateSha256).filter(Boolean))];
    if (crates.length > 1) throw new Error(`Blind pack mixes crate versions (${crates.join(', ')}); evidence would be non-comparable.`);
    return { round: rounds[0], taskId: tasks[0], crateSha256: crates[0] ?? null };
}

export function renderJudgeInstructions({ round, judges, targetLufs, toleranceLufs, ballotCount }) {
    return [
        '# Blind Listening Judge Instructions',
        '',
        `You are judging **${ballotCount} anonymized entrant${ballotCount === 1 ? '' : 's'}** for round \`${round}\` of the AI DJ World Championship.`,
        '',
        '## What you receive',
        '- `audio/<blind-id>.wav`: one normalized live set per entrant. Every file is loudness-matched to',
        `  **${Number(targetLufs).toFixed(1)} LUFS** (±${toleranceLufs} LU), so a louder master is not a better mix.`,
        '- `ballots/ballot-<blind-id>.json`: one ballot template per entrant with every judge\'s scoring fields.',
        '- `pack-manifest.json`: measured loudness, gain, duration and hashes only.',
        '',
        '## What you do NOT receive',
        '- No model names, IDE names, prompts, tool calls, run directories or technical scores are in this pack.',
        '- Do not try to identify the entrant. Do not read any server-held mapping.',
        '',
        '## How to score',
        'For each blind entry, each judge fills in their own judge object in `ballots/ballot-<blind-id>.json`:',
        '| Field | Range | Meaning |',
        '|---|---|---|',
        '| `groove` | 0–20 | rhythmic drive, pocket, danceability |',
        '| `musicalDevelopment` | 0–20 | arc, variation, arrangement progress |',
        '| `originality` | 0–20 | distinctive musical choices |',
        '| `transitions` | 0–20 | mix craft, smoothness and timing of changes |',
        '| `challengeResponse` | 0–20 | audible answer to the round\'s challenge (use 10 if the round has none) |',
        '',
        '- `listeningScore` = sum of the five dimensions (0–100). You may also set `listeningScore` directly.',
        '- **Ties are allowed.** Two entrants may receive identical scores; do not invent a tie-breaker.',
        '- Score independently before discussing with other judges. Do not re-listen to a competitor\'s technical score.',
        '- Use the same playback device and level for every entry.',
        '',
        `Judges: ${judges.map((id) => `\`${id}\``).join(', ')}.`,
        '',
        'Return the filled ballot files to the championship operator. The operator ranks with the frozen',
        'adaptive weights R1 70/30, R2 50/50, R3 40/60 and averages listening across the three rounds.',
        '',
    ].join('\n');
}

/**
 * Build the anonymized pack.
 * @param {object} options
 * @param {string[]} options.runs run directories or wav paths
 * @param {string} options.out output directory (pack + sibling server-held map)
 * @param {number} [options.targetLufs]
 * @param {number} [options.toleranceLufs]
 * @param {string} [options.seed]
 * @param {number} [options.judges]
 * @param {string} [options.round]
 * @param {string} [options.ffmpeg]
 * @param {string} [options.ffprobe]
 * @param {boolean} [options.clean] remove an existing judge-pack/server-held output first
 */
export function buildBlindPack(options) {
    const outDir = resolve(options.out);
    const judgePackDir = join(outDir, 'judge-pack');
    const serverHeldDir = join(outDir, 'server-held');
    const targetLufs = Number(options.targetLufs ?? DEFAULT_TARGET_LUFS);
    const toleranceLufs = Number(options.toleranceLufs ?? DEFAULT_TOLERANCE_LUFS);
    const seed = options.seed ?? `championship-${Date.now()}`;
    const judgeCount = Math.max(1, Math.trunc(Number(options.judges ?? 3)));
    const judges = Array.from({ length: judgeCount }, (_, i) => `judge-${i + 1}`);
    const ffmpeg = options.ffmpeg ?? 'ffmpeg';
    const ffprobe = options.ffprobe ?? 'ffprobe';

    const collected = collectRuns(options.runs, { round: options.round ?? null });
    const identity = enforceSingleComparableSet(collected);

    if (existsSync(judgePackDir) || existsSync(serverHeldDir)) {
        if (options.clean !== false) {
            rmSync(judgePackDir, { recursive: true, force: true });
            rmSync(serverHeldDir, { recursive: true, force: true });
        } else {
            throw new Error(`Output already exists at ${outDir}; pass clean:false only with a fresh directory.`);
        }
    }
    mkdirSync(join(judgePackDir, 'audio'), { recursive: true });
    mkdirSync(join(judgePackDir, 'ballots'), { recursive: true });
    mkdirSync(serverHeldDir, { recursive: true });

    // Shuffle with the seed, then assign opaque ids from the audio digest + index.
    const shuffled = shuffleDeterministic(collected, seed);
    const mapEntries = {};
    const packEntries = [];
    for (let index = 0; index < shuffled.length; index++) {
        const run = shuffled[index];
        const audioSha = sha256File(run.audioPath);
        const blindId = deriveBlindId(seed, index, audioSha);
        const relAudio = `audio/${blindId}.wav`;
        const absAudio = join(judgePackDir, relAudio);
        const normalized = normalizeToLufs(run.audioPath, absAudio, { targetLufs, toleranceLufs, ffmpeg, ffprobe });
        const relBallot = `ballots/ballot-${blindId}.json`;
        const ballotTemplate = {
            schemaVersion: 1,
            ballotId: `ballot-${blindId}`,
            blindEntryId: blindId,
            round: identity.round,
            allowTie: true,
            instructions: 'Each judge scores the five dimensions 0..20. listeningScore = their sum (0..100). Ties are allowed; do not invent a tie-breaker. Score independently.',
            judges: judges.map((judgeId) => ({
                judgeId,
                groove: null,
                musicalDevelopment: null,
                originality: null,
                transitions: null,
                challengeResponse: null,
                listeningScore: null,
                notes: '',
            })),
        };
        writeFileSync(join(judgePackDir, relBallot), `${JSON.stringify(ballotTemplate, null, 2)}\n`, 'utf8');
        packEntries.push({
            blindEntryId: blindId,
            audioFile: relAudio,
            ballotFile: relBallot,
            round: identity.round,
            taskId: identity.taskId,
            durationSec: normalized.durationSec,
            sourceLufs: normalized.sourceLufs,
            gainDb: normalized.gainDb,
            measuredLufs: normalized.measuredLufs,
            truePeakDbfs: normalized.truePeakDbfs,
            toleranceLufs,
            normalizationAttempts: normalized.attempts,
            sha256: normalized.outputSha256,
            originalWavSha256: audioSha,
        });
        mapEntries[blindId] = {
            model: run.model ?? 'unknown',
            ide: run.ide ?? 'unknown',
            round: run.round ?? identity.round,
            taskId: run.taskId ?? identity.taskId,
            entrantKey: run.entrantKey ?? null,
            runDir: run.runDir,
            originalWav: run.audioPath,
            originalWavSha256: audioSha,
            gainDb: normalized.gainDb,
            sourceLufs: normalized.sourceLufs,
            measuredLufs: normalized.measuredLufs,
        };
    }

    const manifest = {
        schemaVersion: BLIND_PACK_SCHEMA_VERSION,
        packId: `pack-${sha256Text(`${seed}:${identity.round}:${packEntries.map((e) => e.sha256).join(',')}`).slice(0, 12)}`,
        round: identity.round,
        taskId: identity.taskId,
        crateSha256: identity.crateSha256,
        targetLufs,
        toleranceLufs,
        judges,
        entryCount: packEntries.length,
        shuffleSeedSha256: sha256Text(seed),
        generatedAt: new Date().toISOString(),
        entries: packEntries,
        anonymized: true,
        notes: [
            'Audio was loudness-matched and metadata-stripped. Originals are untouched.',
            'Model / IDE / run mapping is in ../server-held/blind-map.json and is NOT part of the judge pack.',
            'Ties are allowed; judges should not infer entrant identity.',
        ],
    };
    writeFileSync(join(judgePackDir, 'pack-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    writeFileSync(join(judgePackDir, 'JUDGE-INSTRUCTIONS.md'), renderJudgeInstructions({ round: identity.round, judges, targetLufs, toleranceLufs, ballotCount: packEntries.length }), 'utf8');
    writeFileSync(join(serverHeldDir, 'blind-map.json'), `${JSON.stringify({ schemaVersion: 1, packId: manifest.packId, round: identity.round, map: mapEntries }, null, 2)}\n`, 'utf8');
    writeFileSync(
        join(serverHeldDir, 'README.md'),
        '# Server-held blind mapping — NOT for judges\n\n`blind-map.json` maps each opaque blind id to its model, IDE and run directory. Never copy this directory into a judge pack or entrant workspace.\n',
        'utf8',
    );

    return { outDir, judgePackDir, serverHeldDir, manifest, map: mapEntries, judges };
}

/** Assert that no pack file contains any of the forbidden identity strings (model/IDE labels). */
export function assertPackAnonymized(judgePackDir, forbiddenStrings) {
    const needles = (forbiddenStrings ?? []).map(String).filter((value) => value.length >= 3);
    const walk = (dir) => {
        for (const child of readdirSync(dir)) {
            const abs = join(dir, child);
            if (statSync(abs).isDirectory()) {
                walk(abs);
                continue;
            }
            if (extname(abs).toLowerCase() === '.wav') continue; // binary audio; sha256 verified instead
            const text = readFileSync(abs, 'utf8');
            for (const needle of needles) {
                if (text.includes(needle)) throw new Error(`Judge pack leak: "${needle}" found in ${abs}`);
            }
        }
    };
    walk(resolve(judgePackDir));
    return true;
}

function main() {
    const argv = process.argv.slice(2);
    const runs = [];
    let out = null;
    let targetLufs = DEFAULT_TARGET_LUFS;
    let toleranceLufs = DEFAULT_TOLERANCE_LUFS;
    let seed = null;
    let judges = 3;
    let round = null;
    let ffmpeg = 'ffmpeg';
    let ffprobe = 'ffprobe';
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--runs') {
            while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) runs.push(argv[++i]);
        } else if (arg === '--out') out = argv[++i];
        else if (arg === '--target-lufs') targetLufs = Number(argv[++i]);
        else if (arg === '--tolerance') toleranceLufs = Number(argv[++i]);
        else if (arg === '--seed') seed = argv[++i];
        else if (arg === '--judges') judges = Number(argv[++i]);
        else if (arg === '--round') round = argv[++i];
        else if (arg === '--ffmpeg') ffmpeg = argv[++i];
        else if (arg === '--ffprobe') ffprobe = argv[++i];
    }
    if (runs.length === 0 || !out) {
        console.error('Usage: blind-pack.mjs --runs <dir-or-wav> [<dir-or-wav> ...] --out <dir> [--target-lufs -14] [--tolerance 0.2] [--seed <seed>] [--judges 3] [--round <round>]');
        process.exit(64);
    }
    const result = buildBlindPack({ runs, out, targetLufs, toleranceLufs, seed: seed ?? undefined, judges, round, ffmpeg, ffprobe });
    const summary = {
        ok: true,
        judgePackDir: result.judgePackDir,
        serverHeldDir: result.serverHeldDir,
        packId: result.manifest.packId,
        round: result.manifest.round,
        entries: result.manifest.entries.map((e) => ({ blindEntryId: e.blindEntryId, measuredLufs: e.measuredLufs, gainDb: e.gainDb, durationSec: e.durationSec })),
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch (error) {
        console.error(`[blind-pack] ${error?.message ?? error}`);
        process.exit(1);
    }
}
