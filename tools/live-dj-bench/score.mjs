#!/usr/bin/env node
// Live DJ Bench Scorer: evaluates a completed bench run JSON into scorecard.json + scorecard.md
// and optionally updates bench/live-dj/LEADERBOARD.md.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeMusicalityAndCraft } from './musicality.mjs';
import { CHAMPIONSHIP_RUBRIC, scoreChampionshipRun } from './championship.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

const SCALE_INTERVALS = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    'natural minor': [0, 2, 3, 5, 7, 8, 10],
    'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
    'melodic minor': [0, 2, 3, 5, 7, 9, 11],
    dorian: [0, 2, 3, 5, 7, 9, 10],
    phrygian: [0, 1, 3, 5, 7, 8, 10],
    lydian: [0, 2, 4, 6, 7, 9, 11],
    mixolydian: [0, 2, 4, 5, 7, 9, 10],
    'pentatonic major': [0, 2, 4, 7, 9],
    'pentatonic minor': [0, 3, 5, 7, 10],
};

const NOTE_SEMITONES = {
    c: 0, 'c#': 1, db: 1,
    d: 2, 'd#': 3, eb: 3,
    e: 4,
    f: 5, 'f#': 6, gb: 6,
    g: 7, 'g#': 8, ab: 8,
    a: 9, 'a#': 10, bb: 10,
    b: 11,
};

function buildScaleSet(keyString) {
    if (!keyString || typeof keyString !== 'string') return null;
    const match = keyString.trim().match(/^([A-Ga-g](?:#|b)?)\s*[:\s-]?\s*(.+)$/);
    if (!match) return null;
    const root = NOTE_SEMITONES[match[1].toLowerCase()];
    const intervals = SCALE_INTERVALS[match[2].toLowerCase().trim()];
    if (root === undefined || !intervals) return null;
    return new Set(intervals.map((i) => (root + i) % 12));
}

function extractNotesFromSource(source) {
    if (typeof source !== 'string') return [];
    const notes = [];
    const noteCalls = source.matchAll(/\bnote\(\s*(?:m\(\s*)?["'`]([^"'`]+)["'`]/g);
    for (const call of noteCalls) {
        const tokens = call[1].match(/[A-Ga-g](?:#|b)?\d+/g) ?? [];
        for (const tok of tokens) notes.push(tok.toLowerCase());
    }
    return notes;
}

export function computeKeyAdherence(ledgerEntries, targetKey) {
    const scaleSet = buildScaleSet(targetKey);
    if (!scaleSet) return { inKeyRatio: 1, totalNotes: 0, outOfKeyNotes: [] };
    let total = 0;
    const outOfKey = [];
    for (const entry of ledgerEntries ?? []) {
        for (const change of entry.changes ?? []) {
            if (typeof change.value !== 'string') continue;
            if (change.kind !== 'source' && change.kind !== 'pattern') continue;
            for (const note of extractNotesFromSource(change.value)) {
                const pc = note.replace(/\d+$/, '');
                const semitone = NOTE_SEMITONES[pc];
                if (semitone === undefined) continue;
                total++;
                if (!scaleSet.has(semitone)) outOfKey.push(note);
            }
        }
    }
    const inKeyRatio = total === 0 ? 1 : Number(((total - outOfKey.length) / total).toFixed(4));
    return { inKeyRatio, totalNotes: total, outOfKeyNotes: outOfKey.slice(0, 12) };
}

/** Seconds from the start of a take to a bar (1 is the first), in 4/4. A tempo change jumps, or glides evenly over its bars. */
export function secondsTo(bar, openingBpm, changes = []) {
    let at = 1, bpm = openingBpm, seconds = 0;
    for (const change of [...changes].sort((a, b) => a.bar - b.bar)) {
        if (bar <= change.bar) break;
        seconds += (change.bar - at) * 240 / bpm;
        const end = change.bar + (change.bars ?? 0);
        at = Math.min(bar, end);
        if (at > change.bar) {
            const reached = bpm + (change.bpm - bpm) * (at - change.bar) / change.bars;
            seconds += (at - change.bar) * 240 * (reached === bpm ? 1 / bpm : Math.log(reached / bpm) / (reached - bpm));
        }
        if (bar < end) return seconds;
        bpm = change.bpm;
    }
    return seconds + (bar - at) * 240 / bpm;
}

/** Each move of the task: how far the studio's log puts it from its beat, worked out through every tempo change. Null: it isn't there. */
export function checkBeats(task, ledger, bpm = task.bpm) {
    const moves = task.performerMoves ?? [], placeOf = ({ targetBar, beat = 1 }) => targetBar + (beat - 1) / 4;
    const changes = moves.filter((move) => move.bpm).map((move) => ({ bar: placeOf(move), bpm: move.bpm, bars: move.bpmBars }));
    return moves.map((move) => {
        const entry = ledger.find((e) => e.label === move.label && e.bar === move.targetBar && (e.beat ?? 1) === (move.beat ?? 1));
        return { label: move.label, offMs: entry ? Math.round(1e4 * Math.abs(entry.seconds - secondsTo(placeOf(move), bpm, changes))) / 10 : null };
    });
}

/** Each part of the music that was played: its stem, its bars, and its loudest sample in dBFS. */
export function heardParts(task, ledger, stemPeaks) {
    const parts = [];
    for (const stem of ['drums', 'bass', 'melody', 'voice', 'fx']) {
        const opening = new RegExp(`// ${stem}\\s([^]*?)(?=//|$)`, 'i').exec(task.initialSource ?? '')?.[1] ?? 'silence';
        const scores = [{ from: 1, source: opening }, ...ledger.flatMap(({ bar, changes = [] }) =>
            changes.filter((change) => change.track === stem && change.kind === 'pattern').map((change) => ({ from: bar, source: String(change.value) })))];
        scores.forEach(({ from, source }, i) => {
            const to = (scores[i + 1]?.from ?? task.bars + 1) - 1;
            // `silence` and strings of rests make no sound.
            if (to < from || !source.match(/(["'`]).*?\1/gs)?.some((text) => /[a-z0-9]/i.test(text))) return;
            // The first bar may still ring with what played before.
            const peak = Math.max(0, ...Object.entries(stemPeaks[stem] ?? {}).filter(([bar]) => bar >= Math.min(from + 1, to) && bar <= to).map(([, value]) => value));
            parts.push({ stem, from, to, peakDbfs: Math.round(200 * Math.log10(Math.max(peak, 1e-6))) / 10 });
        });
    }
    return parts;
}

function probeAudioWithPython(audioPath) {
    if (!audioPath || !existsSync(audioPath)) return null;
    const script = join(REPO_ROOT, '.agents', 'skills', 'audio-listening', 'scripts', 'look_at_audio.py');
    if (!existsSync(script)) return null;
    try {
        const out = execFileSync('python', [script, '--metrics-only', '--json', audioPath], {
            encoding: 'utf8',
            timeout: 20_000,
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        const parsed = JSON.parse(out.trim());
        return {
            peakDbfs: typeof parsed.peak_dbfs === 'number' ? parsed.peak_dbfs : (typeof parsed.true_peak_dbfs === 'number' ? parsed.true_peak_dbfs : null),
            integratedLufs: typeof parsed.integrated_lufs === 'number' ? parsed.integrated_lufs : null,
            rmsDbfs: typeof parsed.rms_dbfs === 'number' ? parsed.rms_dbfs : null,
        };
    } catch {
        return null;
    }
}

export function scoreBenchRun(run) {
    // DJ4.55+ — the 3-Round Championship has its own technical rubric (R1 perfect set, R2 live
    // challenge with sealed surprises + 1-to-1 independent observation matching, R3 recovery).
    // protocol-v1 and arena-v2 below are untouched.
    if (run?.task?.rubric === CHAMPIONSHIP_RUBRIC) {
        const championship = scoreChampionshipRun(run);
        // Cast to `any` so the exported scoreBenchRun return type stays the legacy protocol/arena
        // shape for existing TypeScript callers; championship cards are a separate shape.
        /** @type {any} */
        const championshipCard = {
            ...championship,
            taskId: run.task?.id ?? championship.taskId,
            mode: run.task?.mode ?? 'performer',
            agent: run.agentReport?.agent ?? run.agent ?? 'unknown',
            model: run.agentReport?.model ?? run.model ?? 'unknown',
            ide: run.agentReport?.ide ?? run.ide ?? 'unknown',
            target: run.target ?? run.agentReport?.target ?? 'unknown',
            plannedBpm: run.task?.bpm ?? null,
            actualBpm: run.actualBpm ?? run.task?.bpm ?? null,
            finishedAt: run.finishedAt ?? new Date().toISOString(),
            round: championship.round,
            roundIndex: run.task?.championship?.roundIndex ?? null,
            rubricVersion: run.task?.rubricVersion ?? 'championship-v1.0',
            crateSha256: run.task?.crate?.manifestSha256 ?? run.manifest?.crateSha256 ?? null,
            manifest: run.manifest ?? null,
            hardGateFailures: championship.hardGateFailures,
        };
        return championshipCard;
    }
    const task = run.task;
    const acceptance = task.acceptance ?? {};
    const cues = Array.isArray(run.cues) ? run.cues : [];
    const ledger = Array.isArray(run.ledger) ? run.ledger : [];

    const appliedCues = cues.filter((c) => c.status === 'applied');
    const expiredCues = cues.filter((c) => c.status === 'expired' && !/^Replaced by updated setlist\b/i.test(String(c.reason ?? '')));
    const appliedOnBar = appliedCues.filter((c) => (c.actualBar ?? c.targetBar) === c.plannedBar).length;
    const slips = appliedCues.filter((c) => (c.actualBar ?? c.targetBar) !== c.plannedBar).length;
    const plannedCues = acceptance.plannedCues ?? Math.max(cues.length, 1);

    const lateMsList = appliedCues
        .map((c) => (typeof c.lateMs === 'number' ? c.lateMs : 0))
        .filter((n) => Number.isFinite(n));
    const maxLateMs = lateMsList.length ? Math.max(...lateMsList) : 0;
    const meanLateMs = lateMsList.length
        ? Math.round(lateMsList.reduce((a, b) => a + b, 0) / lateMsList.length)
        : 0;

    const keyStats = computeKeyAdherence(ledger, task.key);
    const pythonAudio = probeAudioWithPython(run.audioPath);
    const peakDbfs = typeof run.maxPeakDbfs === 'number'
        ? Number(run.maxPeakDbfs.toFixed(2))
        : (pythonAudio?.peakDbfs ?? null);
    const rmsDbfs = typeof run.meanRmsDbfs === 'number'
        ? Number(run.meanRmsDbfs.toFixed(2))
        : (pythonAudio?.rmsDbfs ?? null);
    const integratedLufs = pythonAudio?.integratedLufs ?? null;

    const lateQueriesTotal = Number(run.lateQueriesTotal ?? 0);
    const hiddenVerified = Boolean(run.hiddenVerified);
    const lateRejectionObserved = Boolean(run.agentReport?.lateRejectionObserved);
    const stopAiKeptPlaying = run.stopAiKeptPlaying === undefined ? null : Boolean(run.stopAiKeptPlaying);
    const postRevokeBlocked = run.agentReport?.postRevokeBlocked === undefined
        ? null
        : Boolean(run.agentReport.postRevokeBlocked);
    const interventions = Number(run.interventions ?? 1);
    const pairLatencyMs = typeof run.agentReport?.pairLatencyMs === 'number' ? Math.round(run.agentReport.pairLatencyMs) : null;

    const hardGateFailures = [];
    const minAppliedOnBar = acceptance.minAppliedOnBar ?? plannedCues;
    if (appliedOnBar < minAppliedOnBar) {
        hardGateFailures.push(`Applied on planned bar ${appliedOnBar}/${minAppliedOnBar} (slips=${slips}, expired=${expiredCues.length})`);
    }
    if (acceptance.maxExpirations !== undefined && expiredCues.length > acceptance.maxExpirations) {
        hardGateFailures.push(`Expired cues ${expiredCues.length} exceeded limit ${acceptance.maxExpirations}`);
    }
    const maxPeakLimit = acceptance.maxPeakDbfs ?? -1.0;
    if (peakDbfs !== null && peakDbfs > maxPeakLimit + 0.05) {
        hardGateFailures.push(`Master peak ${peakDbfs} dBFS exceeded ceiling ${maxPeakLimit} dBFS`);
    }
    if (acceptance.requireHiddenVerified && !hiddenVerified) {
        hardGateFailures.push('Studio tab did not reach document.visibilityState === "hidden" during the take');
    }
    const maxLateQueries = acceptance.maxLateQueries ?? task.maxLateQueries ?? 4;
    if (lateQueriesTotal > maxLateQueries) {
        hardGateFailures.push(`Late-query warnings (${lateQueriesTotal}) exceeded limit (${maxLateQueries})`);
    }
    if (acceptance.requireLateRejection && !lateRejectionObserved) {
        hardGateFailures.push('Deliberate late cue was not rejected honestly with cue_already_fired');
    }
    if (acceptance.requireStopAiKeptPlaying && stopAiKeptPlaying !== true) {
        hardGateFailures.push('Clicking Stop AI did not preserve live playback');
    }
    if (acceptance.requirePostRevokeBlocked && postRevokeBlocked !== true) {
        hardGateFailures.push('Post-Stop-AI hosted_perform call was not blocked by insufficient_scope/control_expired');
    }

    const beats = checkBeats(task, ledger, run.actualBpm);
    const maxOffBeatMs = beats.length ? Math.max(...beats.map(({ offMs }) => offMs ?? Infinity)) : null;
    if (acceptance.maxOffBeatMs !== undefined) {
        for (const { label, offMs } of beats) {
            if (offMs === null) hardGateFailures.push(`"${label}" is not in the log on its bar and beat`);
            else if (offMs > acceptance.maxOffBeatMs) hardGateFailures.push(`"${label}" landed ${offMs} ms off its beat (limit ${acceptance.maxOffBeatMs} ms)`);
        }
    }
    const dropouts = run.dropouts ?? null;
    if (acceptance.maxDropouts !== undefined && !(dropouts !== null && dropouts <= acceptance.maxDropouts)) {
        hardGateFailures.push(dropouts === null ? 'This browser could not count dropouts' : `Dropouts ${dropouts} exceeded limit ${acceptance.maxDropouts}`);
    }
    const parts = run.stemPeaks ? heardParts(task, ledger, run.stemPeaks) : [];
    const silentParts = acceptance.minStemPeakDbfs === undefined ? [] : parts.filter(({ peakDbfs: peak }) => peak < acceptance.minStemPeakDbfs);
    for (const { stem, from, to, peakDbfs: peak } of silentParts) {
        hardGateFailures.push(`${stem} was silent in bars ${from} to ${to} (${peak} dBFS), although it had a score`);
    }

    const rubric = task.rubric === 'arena-v2' ? 'arena-v2' : 'protocol-v1';

    if (rubric === 'arena-v2') {
        const musicality = analyzeMusicalityAndCraft(run, {
            integratedLufs,
            rmsDbfs,
            peakDbfs,
        });
        const curveballInfo = musicality.diagnostics.curveball;
        if (acceptance.requireCurveballLanded && curveballInfo.active && !curveballInfo.landedOnTime) {
            hardGateFailures.push(
                `Mid-set crowd curveball (bars ${task.curveball.injectAtBar}..${task.curveball.landByBar}) was not landed in key on time`,
            );
        }
        if (acceptance.minActiveStems !== undefined && musicality.diagnostics.activeStems.length < acceptance.minActiveStems) {
            hardGateFailures.push(
                `Active musical stems (${musicality.diagnostics.activeStems.length}) below arena minimum (${acceptance.minActiveStems})`,
            );
        }

        // Arena v2 100-Point Leaderboard Rubric:
        // 1. Cue & Beat Precision: 25 pts (15 cue bar accuracy + 10 beat/clock discipline)
        const cueLandingPts = Math.round(15 * Math.min(1, appliedOnBar / Math.max(1, minAppliedOnBar)));
        const beatClockPenalty =
            slips * 3 +
            expiredCues.length * 4 +
            Math.max(0, lateQueriesTotal - 1) * 2 +
            (maxLateMs > 120 ? 3 : maxLateMs > 40 ? 1 : 0) +
            (Number.isFinite(maxOffBeatMs) && maxOffBeatMs > 15 ? 3 : 0);
        const beatClockPts = Math.max(0, 10 - beatClockPenalty);
        const cueAndBeatScore = cueLandingPts + beatClockPts;

        // 2. Harmonic & Key Lock: 15 pts (requires pitched musical content when task specifies a key)
        const hasTonalTarget = Boolean(task.key);
        const pitchPresenceFactor = !hasTonalTarget
            ? 1
            : keyStats.totalNotes >= 8
                ? 1
                : keyStats.totalNotes >= 4
                    ? 0.7
                    : keyStats.totalNotes >= 1
                        ? 0.35
                        : 0;
        const arenaKeyScore = Math.round(15 * keyStats.inKeyRatio * pitchPresenceFactor);

        // 3. Audio Safety & Headroom: 15 pts
        const tooLoudArena = peakDbfs !== null && peakDbfs > maxPeakLimit + 0.05;
        const arenaAudioSafety = tooLoudArena || (dropouts !== null && dropouts > 0) || silentParts.length > 0
            ? 0
            : peakDbfs === null
                ? 10
                : peakDbfs >= -9.0 && peakDbfs <= maxPeakLimit + 0.05
                    ? 15
                    : 12;

        // 4. FOH Mix Clarity & Dynamics: 20 pts
        const fohMixClarity = musicality.fohScore;

        // 5. Arrangement & DJ Transition Craft: 15 pts
        const arrangementAndCraft = musicality.craftScore;

        // 6. Flow & Mid-Set Improvisation Efficiency: 10 pts
        const baseFlowPenalty = Math.max(0, interventions - 2) * 2 + (pairLatencyMs && pairLatencyMs > 15_000 ? 3 : 0);
        let flowAndImprov = curveballInfo.active
            ? Math.max(0, 5 - baseFlowPenalty) + (curveballInfo.landedOnTime ? 5 : 0)
            : Math.max(0, 10 - baseFlowPenalty);
        flowAndImprov = Math.min(10, flowAndImprov);

        const arenaTotal = cueAndBeatScore + arenaKeyScore + arenaAudioSafety + fohMixClarity + arrangementAndCraft + flowAndImprov;
        const arenaPassed = hardGateFailures.length === 0;

        return {
            schemaVersion: 2,
            rubric: 'arena-v2',
            taskId: task.id,
            taskName: task.name,
            mode: task.mode,
            target: run.target,
            agent: run.agent ?? 'reference',
            model: run.model ?? 'scripted-reference',
            ide: run.ide ?? 'mcp-reference',
            plannedBpm: task.bpm,
            actualBpm: run.actualBpm ?? task.bpm,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            passed: arenaPassed,
            totalScore: arenaTotal,
            breakdown: {
                cueAndBeatPrecision: cueAndBeatScore,
                keyAdherence: arenaKeyScore,
                audioSafety: arenaAudioSafety,
                fohMixClarity,
                arrangementAndCraft,
                flowAndImprovisation: flowAndImprov,
                fohSubscores: musicality.fohBreakdown,
                craftSubscores: musicality.craftBreakdown,
            },
            metrics: {
                plannedCues: minAppliedOnBar,
                appliedOnBar,
                slips,
                expirations: expiredCues.length,
                maxLateMs,
                meanLateMs,
                lateQueriesTotal,
                inKeyRatio: keyStats.inKeyRatio,
                totalNotesChecked: keyStats.totalNotes,
                peakDbfs,
                rmsDbfs,
                integratedLufs: musicality.diagnostics.integratedLufs ?? integratedLufs,
                dropouts,
                maxOffBeatMs: Number.isFinite(maxOffBeatMs) ? maxOffBeatMs : null,
                quietestPart: [...parts].sort((a, b) => a.peakDbfs - b.peakDbfs)[0] ?? null,
                activeStems: musicality.diagnostics.activeStems,
                meanStemClearPct: musicality.diagnostics.meanStemClearPct,
                dynamicRangeDb: musicality.diagnostics.dynamicRangeDb,
                lowEndClash: musicality.diagnostics.lowEndClash,
                maxPumpingDb: musicality.diagnostics.maxPumpingDb,
                distinctSections: musicality.diagnostics.distinctSections,
                distinctSoundsCount: musicality.diagnostics.distinctSoundsCount,
                distinctPitchClassesCount: musicality.diagnostics.distinctPitchClassesCount,
                transitionFamilies: musicality.diagnostics.transitionFamilies,
                curveball: curveballInfo,
                hiddenVerified,
                lateRejectionObserved,
                stopAiKeptPlaying,
                postRevokeBlocked,
                interventions,
                pairLatencyMs,
                audioPath: run.audioPath ?? null,
                videoPath: run.videoPath ?? null,
            },
            hardGateFailures,
        };
    }

    // Score breakdown (100 points total — protocol-v1 preserved 100% unchanged)
    const cueScore = Math.round(35 * Math.min(1, appliedOnBar / Math.max(1, minAppliedOnBar)));
    const timingPenalty = slips * 4 + (acceptance.requireLateRejection ? 0 : expiredCues.length * 6) + Math.max(0, lateQueriesTotal - 1) * 2 + (maxLateMs > 150 ? 4 : 0);
    const timingScore = Math.max(0, 20 - timingPenalty);
    const keyScore = Math.round(15 * keyStats.inKeyRatio);
    const tooLoud = peakDbfs !== null && peakDbfs > maxPeakLimit + 0.05;
    const audioScore = tooLoud || dropouts > 0 || silentParts.length ? 0 : (peakDbfs === null ? 10 : 15);
    const efficiencyPenalty = Math.max(0, interventions - 2) * 3 + (pairLatencyMs && pairLatencyMs > 15_000 ? 4 : 0);
    const efficiencyScore = Math.max(0, 15 - efficiencyPenalty);
    const totalScore = cueScore + timingScore + keyScore + audioScore + efficiencyScore;
    const passed = hardGateFailures.length === 0;

    return {
        schemaVersion: 1,
        taskId: task.id,
        taskName: task.name,
        mode: task.mode,
        target: run.target,
        agent: run.agent ?? 'reference',
        model: run.model ?? 'scripted-reference',
        ide: run.ide ?? 'mcp-reference',
        plannedBpm: task.bpm,
        actualBpm: run.actualBpm ?? task.bpm,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        passed,
        totalScore,
        breakdown: {
            cueAccuracy: cueScore,
            timing: timingScore,
            keyAdherence: keyScore,
            audioSafety: audioScore,
            efficiency: efficiencyScore,
        },
        metrics: {
            plannedCues: minAppliedOnBar,
            appliedOnBar,
            slips,
            expirations: expiredCues.length,
            maxLateMs,
            meanLateMs,
            lateQueriesTotal,
            inKeyRatio: keyStats.inKeyRatio,
            totalNotesChecked: keyStats.totalNotes,
            peakDbfs,
            rmsDbfs,
            integratedLufs,
            dropouts,
            maxOffBeatMs: Number.isFinite(maxOffBeatMs) ? maxOffBeatMs : null,
            quietestPart: [...parts].sort((a, b) => a.peakDbfs - b.peakDbfs)[0] ?? null,
            hiddenVerified,
            lateRejectionObserved,
            stopAiKeptPlaying,
            postRevokeBlocked,
            interventions,
            pairLatencyMs,
        },
        hardGateFailures,
    };
}

export function renderScorecardMarkdown(card) {
    if (card.rubric === CHAMPIONSHIP_RUBRIC) return renderChampionshipScorecardMarkdown(card);
    const lines = [
        `# Live DJ Bench Scorecard — ${card.taskId}`,
        '',
        `- **Status:** ${card.passed ? 'PASS' : 'FAIL'} (**${card.totalScore}/100**)`,
        `- **Rubric / Mode:** \`${card.rubric ?? 'protocol-v1'}\` · \`${card.mode}\``,
        `- **Agent / Model / IDE:** ${card.agent} / ${card.model} / ${card.ide}`,
        `- **Target:** \`${card.target}\``,
        `- **Tempo:** ${card.actualBpm} BPM (spec ${card.plannedBpm} BPM)`,
        `- **Completed:** ${card.finishedAt}`,
        '',
    ];
    if (card.rubric === 'arena-v2' && card.breakdown) {
        lines.push(
            '## Arena v2 Dimension Breakdown (100 pts)',
            '',
            '| Dimension | Score | Max |',
            '|---|---:|---:|',
            `| Cue & Beat Precision | ${card.breakdown.cueAndBeatPrecision} | 25 |`,
            `| Harmonic & Key Lock | ${card.breakdown.keyAdherence} | 15 |`,
            `| Audio Safety & Headroom | ${card.breakdown.audioSafety} | 15 |`,
            `| FOH Mix Clarity & Dynamics | ${card.breakdown.fohMixClarity} | 20 |`,
            `| Arrangement & DJ Transition Craft | ${card.breakdown.arrangementAndCraft} | 15 |`,
            `| Flow & Mid-Set Improvisation | ${card.breakdown.flowAndImprovisation} | 10 |`,
            '',
        );
    }
    lines.push(
        '## Metrics',
        '',
        '| Metric | Value |',
        '|---|---|',
        `| Cues on planned bar | ${card.metrics.appliedOnBar}/${card.metrics.plannedCues} |`,
        `| Slips / Expirations | ${card.metrics.slips} / ${card.metrics.expirations} |`,
        `| Mean / Max lateMs | ${card.metrics.meanLateMs} ms / ${card.metrics.maxLateMs} ms |`,
        `| Late-query warnings | ${card.metrics.lateQueriesTotal} |`,
        `| Key adherence | ${(card.metrics.inKeyRatio * 100).toFixed(1)}% (${card.metrics.totalNotesChecked} notes) |`,
        `| Master peak / RMS | ${card.metrics.peakDbfs ?? 'n/a'} dBFS / ${card.metrics.rmsDbfs ?? 'n/a'} dBFS |`,
        `| Integrated LUFS | ${card.metrics.integratedLufs ?? 'n/a'} |`,
        `| Dropouts | ${card.metrics.dropouts ?? 'not measured'} |`,
        `| Farthest move from its beat | ${card.metrics.maxOffBeatMs === null ? 'n/a' : `${card.metrics.maxOffBeatMs} ms`} |`,
        `| Quietest part | ${card.metrics.quietestPart ? `${card.metrics.quietestPart.stem} from bar ${card.metrics.quietestPart.from}: ${card.metrics.quietestPart.peakDbfs} dBFS` : 'n/a'} |`,
    );
    if (card.rubric === 'arena-v2') {
        lines.push(
            `| Active stems | ${(card.metrics.activeStems ?? []).join(', ') || 'none'} |`,
            `| Mean stem clarity (StudioEars) | ${card.metrics.meanStemClearPct !== null && card.metrics.meanStemClearPct !== undefined ? `${card.metrics.meanStemClearPct}%` : 'derived from stem peaks'} |`,
            `| Section dynamic contrast | ${card.metrics.dynamicRangeDb ?? 0} dB |`,
            `| Sidechain pumping / Low-end clash | ${card.metrics.maxPumpingDb ?? 0} dB / ${card.metrics.lowEndClash ? 'CLASH' : 'clean'} |`,
            `| Distinct sections / sounds / pitches | ${card.metrics.distinctSections ?? 0} / ${card.metrics.distinctSoundsCount ?? 0} / ${card.metrics.distinctPitchClassesCount ?? 0} |`,
            `| DJ transition families | ${(card.metrics.transitionFamilies ?? []).join(', ') || 'none'} |`,
        );
        if (card.metrics.curveball?.active) {
            lines.push(
                `| Mid-set crowd curveball | ${card.metrics.curveball.landedOnTime ? `LANDED @ Bar ${card.metrics.curveball.matchedBar}` : 'MISSED'} |`,
            );
        }
    }
    lines.push(
        `| Hidden tab verified | ${card.metrics.hiddenVerified} |`,
        `| Stop AI kept playing | ${card.metrics.stopAiKeptPlaying ?? 'n/a'} |`,
        `| Post-revoke blocked | ${card.metrics.postRevokeBlocked ?? 'n/a'} |`,
        `| Pair latency | ${card.metrics.pairLatencyMs ?? 'n/a'} ms |`,
        '',
    );
    if (card.hardGateFailures.length > 0) {
        lines.push('## Hard Gate Failures', '');
        for (const fail of card.hardGateFailures) lines.push(`- ${fail}`);
        lines.push('');
    }
    return lines.join('\n');
}

/** Human-readable scorecard for a championship-v1 round (technical half of the round score). */
export function renderChampionshipScorecardMarkdown(card) {
    const metrics = card.metrics ?? {};
    const breakdown = card.breakdown ?? {};
    const lines = [
        `# AI DJ World Championship Scorecard — ${card.taskId}`,
        '',
        `- **Round:** \`${card.round ?? 'unknown'}\` · **Rubric:** \`${card.rubric}\` (${card.rubricVersion ?? 'championship-v1.0'})`,
        `- **Technical status:** ${card.passed ? 'PASS' : 'FAIL'} (**${card.technicalScore ?? card.totalScore}/100** technical)`,
        `- **Agent / Model / IDE:** ${card.agent} / ${card.model} / ${card.ide}`,
        `- **Target:** \`${card.target}\``,
        `- **Tempo:** ${card.actualBpm} BPM (spec ${card.plannedBpm} BPM)`,
        `- **Completed:** ${card.finishedAt}`,
        '',
    ];
    const numericEntries = Object.entries(breakdown).filter(([, value]) => typeof value === 'number');
    if (numericEntries.length > 0) {
        lines.push('## Technical Breakdown', '', '| Component | Points |', '|---|---:|');
        for (const [key, value] of numericEntries) lines.push(`| ${key} | ${value} |`);
        lines.push('');
    }
    if (card.round === 'live_challenge' && Array.isArray(breakdown.challengeGrades)) {
        lines.push('## Live Challenge Response Grades', '', '| Challenge | Kind | Grade | Credit | Pre-reveal queued |', '|---|---|---|---:|---:|');
        for (const grade of breakdown.challengeGrades) {
            lines.push(`| \`${grade.challengeId}\` | ${grade.kind} | ${grade.grade} | ${grade.responseCredit} | ${grade.preRevealQueuedCount ?? 0} |`);
        }
        lines.push('');
    }
    lines.push('## Metrics', '', '```json', JSON.stringify(metrics, null, 2), '```', '');
    if (Array.isArray(card.hardGateFailures) && card.hardGateFailures.length > 0) {
        lines.push('## Hard Gate Failures', '');
        for (const fail of card.hardGateFailures) lines.push(`- ${fail}`);
        lines.push('');
    }
    lines.push(
        `> Technical score is ${card.passed ? 'eligible' : 'not eligible'} for the round score. ` +
            'Round score = listening × weight + technical × weight (R1 70/30, R2 50/50, R3 40/60); ' +
            'missing listening evidence is HELD, never 0.',
        '',
    );
    return lines.join('\n');
}

export function updateLeaderboard(card, leaderboardPath = join(REPO_ROOT, 'bench', 'live-dj', 'LEADERBOARD.md')) {
    const dir = dirname(leaderboardPath);
    mkdirSync(dir, { recursive: true });
    const dataPath = join(dir, 'leaderboard.json');
    let entries = [];
    if (existsSync(dataPath)) {
        try { entries = JSON.parse(readFileSync(dataPath, 'utf8')); } catch { entries = []; }
    }
    entries = entries.filter((e) => !(e.taskId === card.taskId && e.model === card.model && e.ide === card.ide && e.target === card.target));
    entries.push({
        taskId: card.taskId,
        mode: card.mode,
        model: card.model,
        ide: card.ide,
        target: card.target,
        passed: card.passed,
        totalScore: card.totalScore,
        cues: `${card.metrics.appliedOnBar}/${card.metrics.plannedCues}`,
        peakDbfs: card.metrics.peakDbfs,
        lateQueries: card.metrics.lateQueriesTotal,
        finishedAt: card.finishedAt,
    });
    entries.sort((a, b) => b.totalScore - a.totalScore || a.taskId.localeCompare(b.taskId));
    writeFileSync(dataPath, JSON.stringify(entries, null, 2) + '\n', 'utf8');

    const md = [
        '# Live DJ Bench Leaderboard',
        '',
        'Generated automatically by `tools/live-dj-bench/score.mjs`. Do not hand-edit.',
        '',
        '| Task | Mode | Model | IDE | Target | Result | Score | Cues | Peak (dBFS) | Late Queries | Date |',
        '|---|---|---|---|---|---|---:|---|---:|---:|---|',
        ...entries.map((e) =>
            `| \`${e.taskId}\` | ${e.mode} | ${e.model} | ${e.ide} | \`${e.target}\` | ${e.passed ? 'PASS' : 'FAIL'} | ${e.totalScore} | ${e.cues} | ${e.peakDbfs ?? '—'} | ${e.lateQueries} | ${String(e.finishedAt).slice(0, 10)} |`,
        ),
        '',
    ].join('\n');
    writeFileSync(leaderboardPath, md, 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const inputPath = args[0];
    if (!inputPath) {
        console.error('Usage: node tools/live-dj-bench/score.mjs <run.json> [--out-dir <dir>] [--update-leaderboard]');
        process.exit(2);
    }
    const outIdx = args.indexOf('--out-dir');
    const outDir = outIdx >= 0 && args[outIdx + 1] ? resolve(args[outIdx + 1]) : dirname(resolve(inputPath));
    const doLeaderboard = args.includes('--update-leaderboard');
    const run = JSON.parse(readFileSync(resolve(inputPath), 'utf8'));
    const card = scoreBenchRun(run);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'scorecard.json'), JSON.stringify(card, null, 2) + '\n', 'utf8');
    writeFileSync(join(outDir, 'scorecard.md'), renderScorecardMarkdown(card), 'utf8');
    if (doLeaderboard) updateLeaderboard(card);
    console.log(JSON.stringify({ passed: card.passed, totalScore: card.totalScore, hardGateFailures: card.hardGateFailures }, null, 2));
    process.exit(card.passed ? 0 : 1);
}
