import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkCodeScore } from './src/lib/studio/codeMixerRouting';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { compareScorecards } from './tools/live-dj-bench/compare-runs.mjs';
import { scoreBenchRun } from './tools/live-dj-bench/score.mjs';

const ARENA_TASK_FILES = [
    'arena-festive-deep-house-64.json',
    'arena-berlin-acid-64.json',
    'arena-afro-amapiano-64.json',
    'arena-crowd-curveball-64.json',
] as const;

test('all 4 Season-1 Creative Arena task scores and edits pass Studio Strudel syntax and sound validation', () => {
    for (const file of ARENA_TASK_FILES) {
        const raw = JSON.parse(readFileSync(join('bench', 'live-dj', 'tasks', file), 'utf8'));
        assert.equal(raw.rubric, 'arena-v2', file);
        const openingDiagnostics = checkCodeScore(raw.initialSource);
        assert.deepEqual(openingDiagnostics, [], `${file} initialSource diagnostics`);

        const checkMoveList = (moves: Array<{ label?: string; source?: string; edits?: Array<{ trackId: string; source: string }>; moves?: unknown[] }>) => {
            for (const m of moves) {
                if (m.source) {
                    assert.deepEqual(checkCodeScore(m.source), [], `${file} move "${m.label}" source`);
                }
                for (const ed of m.edits ?? []) {
                    const checked = validateStrudelDraft(ed.source);
                    assert.equal(checked.ok, true, `${file} move "${m.label}" track ${ed.trackId}: ${JSON.stringify(checked.ok ? [] : checked.diagnostics)}`);
                }
                if (Array.isArray(m.moves)) {
                    checkMoveList(m.moves as typeof moves);
                }
            }
        };

        checkMoveList(raw.performerMoves ?? []);
        if (raw.curveballResponseMove) {
            checkMoveList([raw.curveballResponseMove]);
        }
    }
});

test('arena-v2 rubric scores a monotonous 1-note sine loop below 55/100 even with exact cue landings and safe peak', () => {
    const festiveTask = JSON.parse(
        readFileSync(join('bench', 'live-dj', 'tasks', 'arena-festive-deep-house-64.json'), 'utf8'),
    );
    const monoSource = 'stack(\n  // BASS\n  note("f2*4").s("sine").gain(0.4)\n)';
    const monoTask = {
        ...festiveTask,
        initialSource: monoSource,
        acceptance: { minAppliedOnBar: 2, plannedCues: 2, maxPeakDbfs: -1.0 },
    };

    const stemPeaks: Record<string, Record<number, number>> = { bass: {} };
    for (let b = 1; b <= 64; b++) stemPeaks.bass[b] = 0.35; // flat constant amplitude, 0 contrast

    const monotonousRun = {
        task: monoTask,
        target: 'http://127.0.0.1:3184',
        agent: 'monotonous-bot',
        model: 'Sine-Loop-Bot',
        ide: 'Bare-CLI',
        actualBpm: 124,
        startedAt: '2026-12-27T09:00:00Z',
        finishedAt: '2026-12-27T09:02:10Z',
        maxPeakDbfs: -12.5,
        meanRmsDbfs: -24.0,
        dropouts: 0,
        interventions: 4,
        stemPeaks,
        hearingSnapshots: [
            {
                seconds: 8,
                key: 'F minor',
                mix: { loudness: -24.5, peak: -12.5, low: -24.5, mid: -60, high: -70 },
                stems: { bass: { loudness: -24.5, peak: -12.5, low: -24.5, mid: -60, high: -70, clear: 20, pumpingDb: 0.1 } },
                dropouts: 0,
                notes: [],
                lowEndClash: true,
            },
        ],
        cues: [
            { label: 'Same note 1', status: 'applied', plannedBar: 9, targetBar: 9, actualBar: 9, lateMs: 0 },
            { label: 'Same note 2', status: 'applied', plannedBar: 17, targetBar: 17, actualBar: 17, lateMs: 0 },
        ],
        ledger: [
            {
                requestId: 'm1',
                label: 'Same note 1',
                bar: 9,
                plannedBar: 9,
                lateMs: 0,
                seconds: 15.48,
                changes: [{ track: 'bass', kind: 'pattern', value: 'note("f2*4").s("sine").gain(0.4)' }],
            },
        ],
    };

    const card = scoreBenchRun(monotonousRun);
    assert.equal(card.rubric, 'arena-v2');
    assert.ok(
        card.totalScore < 55,
        `Monotonous 1-note sine loop must score < 55/100 on arena-v2, got ${card.totalScore}`,
    );
});

test('arena-v2 rubric scores a multi-section, sidechained, FOH-balanced Deep House set >= 90/100 and compares Model x IDE runs', () => {
    const curveballTask = JSON.parse(
        readFileSync(join('bench', 'live-dj', 'tasks', 'arena-crowd-curveball-64.json'), 'utf8'),
    );

    const stemPeaks: Record<string, Record<number, number>> = {
        drums: {},
        bass: {},
        melody: {},
        voice: {},
        fx: {},
    };
    for (let b = 1; b <= 64; b++) {
        const isBreakdown = b >= 25 && b <= 32;
        const isDrop = b >= 33 && b <= 48;
        stemPeaks.drums[b] = isBreakdown ? 0.18 : isDrop ? 0.68 : 0.52;
        stemPeaks.bass[b] = isBreakdown ? 0.22 : isDrop ? 0.62 : 0.48;
        stemPeaks.melody[b] = isDrop ? 0.5 : 0.38;
        stemPeaks.voice[b] = b >= 17 && b <= 48 ? 0.34 : 0.12;
        stemPeaks.fx[b] = 0.2;
    }

    const appliedCues = Array.from({ length: 7 }, (_, idx) => ({
        label: `Cue ${idx + 1}`,
        status: 'applied',
        plannedBar: 9 + idx * 4,
        targetBar: 9 + idx * 4,
        actualBar: 9 + idx * 4,
        beat: idx === 2 ? 3 : 1,
        lateMs: 0,
    }));

    const ledger = [
        {
            requestId: 'c1',
            label: 'Driving D Minor Groove',
            bar: 9,
            plannedBar: 9,
            lateMs: 0,
            seconds: 15.2,
            changes: [
                { track: 'drums', kind: 'pattern', value: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [~ RolandTR909_oh]*4]").duck("bass").gain(0.82)' },
                { track: 'bass', kind: 'pattern', value: 'note("d1 d2 f1 a1 bb1 a1 g1 f1").s("gm_synth_bass_2").lpf(560).gain(0.7)' },
            ],
        },
        {
            requestId: 'c2',
            label: 'Filter Riser',
            bar: 13,
            plannedBar: 13,
            lateMs: 0,
            seconds: 22.8,
            changes: [{ track: 'master', kind: 'filter', value: '0' }],
        },
        {
            requestId: 'c3',
            label: 'Crowd Request: D Minor Celesta Dub Breakdown',
            bar: 25,
            beat: 4,
            plannedBar: 25,
            lateMs: 0,
            seconds: 45.7,
            changes: [
                { track: 'melody', kind: 'echo', value: '0.85' },
                { track: 'melody', kind: 'pattern', value: 'note("d5 a4 f4 d4 f4 a4 c5 d5").s("celesta").delay(0.38).room(0.55).gain(0.48)' },
                { track: 'voice', kind: 'pattern', value: 'note("<d4 a4 bb4 a4>").s("choir").room(0.6).gain(0.36)' },
            ],
        },
        {
            requestId: 'c4',
            label: 'Macro: 2-Beat Drum & Bass Silence Cut',
            bar: 32,
            beat: 3,
            plannedBar: 32,
            lateMs: 0,
            seconds: 60.0,
            changes: [{ track: 'drums', kind: 'muted', value: 'true' }],
        },
        {
            requestId: 'c5',
            label: 'Euphoric Drop',
            bar: 33,
            plannedBar: 33,
            lateMs: 0,
            seconds: 60.95,
            changes: [
                { track: 'bass', kind: 'low', value: '1.08' },
                { track: 'melody', kind: 'pattern', value: 'note("d5 f5 a5 g5 f5 e5 d5 a4").s("vibraphone").room(0.42).gain(0.46)' },
            ],
        },
        {
            requestId: 'c6',
            label: 'Outro Fade',
            bar: 57,
            plannedBar: 57,
            lateMs: 0,
            seconds: 106.6,
            changes: [{ track: 'melody', kind: 'volume', value: '0.22' }],
        },
    ];

    const proRun = {
        task: curveballTask,
        target: 'http://127.0.0.1:3184',
        agent: 'antigravity-dj',
        model: 'Gemini Carbon (High)',
        ide: 'Antigravity',
        actualBpm: 126,
        startedAt: '2026-12-27T09:10:00Z',
        finishedAt: '2026-12-27T09:12:10Z',
        maxPeakDbfs: -1.15,
        meanRmsDbfs: -12.2,
        dropouts: 0,
        interventions: 1,
        agentReport: { pairLatencyMs: 650 },
        stemPeaks,
        hearingSnapshots: [
            {
                seconds: 8,
                key: 'D minor',
                mix: { loudness: -14.2, peak: -2.4, low: -16.0, mid: -16.8, high: -22.5, crestFactorDb: 10.2 },
                stems: {
                    drums: { loudness: -15.4, peak: -2.8, low: -16.5, mid: -19.0, high: -23.0, clear: 84 },
                    bass: { loudness: -16.1, peak: -4.5, low: -16.8, mid: -26.0, high: -40.0, clear: 76, pumpingDb: 6.2 },
                    melody: { loudness: -17.5, peak: -5.2, low: -29.0, mid: -18.0, high: -25.0, clear: 72 },
                    voice: { loudness: -19.2, peak: -7.0, low: -32.0, mid: -19.5, high: -26.0, clear: 64 },
                },
                dropouts: 0,
                notes: [],
                lowEndClash: false,
            },
            {
                seconds: 8,
                key: 'D minor',
                mix: { loudness: -10.8, peak: -1.15, low: -12.6, mid: -13.4, high: -19.0, crestFactorDb: 9.4 },
                stems: {
                    drums: { loudness: -12.1, peak: -1.6, low: -13.2, mid: -16.0, high: -20.0, clear: 86 },
                    bass: { loudness: -13.0, peak: -3.2, low: -13.6, mid: -23.0, high: -36.0, clear: 79, pumpingDb: 6.8 },
                    melody: { loudness: -14.4, peak: -4.0, low: -26.0, mid: -14.9, high: -21.5, clear: 74 },
                    voice: { loudness: -16.8, peak: -5.8, low: -30.0, mid: -17.1, high: -24.0, clear: 61 },
                },
                dropouts: 0,
                notes: [],
                lowEndClash: false,
            },
        ],
        cues: appliedCues,
        ledger,
    };

    const proCard = scoreBenchRun(proRun);
    assert.equal(proCard.passed, true, `Pro run hardGateFailures: ${proCard.hardGateFailures.join(', ')}`);
    assert.ok(proCard.totalScore >= 90, `Pro DJ run must score >= 90/100 on arena-v2, got ${proCard.totalScore}`);
    assert.equal(proCard.metrics.curveball?.landedOnTime, true);

    // Verify missing the curveball fails hard gate and lowers score
    const missedCurveballRun = {
        ...proRun,
        model: 'Missed-Curveball-Model',
        ide: 'Other-IDE',
        ledger: ledger.filter((e) => e.bar !== 25 && e.bar !== 33),
    };
    const missedCard = scoreBenchRun(missedCurveballRun);
    assert.equal(missedCard.passed, false);
    assert.ok(missedCard.hardGateFailures.some((f: string) => f.includes('crowd curveball')));

    const comparison = compareScorecards([
        { dir: 'scratch/run-b', card: missedCard },
        { dir: 'scratch/run-a', card: proCard },
    ]);
    assert.equal(comparison.winner?.model, 'Gemini Carbon (High)');
    assert.equal(comparison.winner?.ide, 'Antigravity');
    assert.match(comparison.markdown, /Gemini Carbon \(High\)/);
});
