import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
    barDurationMs,
    buildOfflineEvidence,
    buildReferenceProfile,
    compareReferenceEvidence,
    cueGridOf,
    normalizeLiveEvidence,
} from './reference-run.mjs';

const context = buildReferenceProfile({ buildRevision: 'test-build-sha' });

test('CH0.02: cue grid derives exact bar times from the frozen task BPM and meter', () => {
    assert.equal(barDurationMs(128, '4/4'), 1875);
    const grid = cueGridOf(context.task);
    assert.equal(grid.length, 10);
    assert.equal(grid.find((c) => c.bar === 5).expectedAtMs, 7500);
    assert.equal(grid.find((c) => c.bar === 33).expectedAtMs, 60000);
    assert.equal(grid.find((c) => c.bar === 57).expectedAtMs, 105000);
});

test('CH0.02: two consecutive offline runs produce identical digests and comparable evidence', () => {
    const a = buildOfflineEvidence(context, { runIndex: 1, nowIso: '2026-12-27T19:00:00.000Z' });
    const b = buildOfflineEvidence(context, { runIndex: 2, nowIso: '2026-12-27T19:00:31.000Z' });
    assert.equal(a.evidenceDigest, b.evidenceDigest);
    assert.equal(a.mode, 'offline-deterministic');
    assert.equal(a.liveAudioMeasured, false);
    assert.equal(compareReferenceEvidence(a, b).verdict, 'comparable');
    for (const event of a.pinned.timelineEvents) {
        assert.equal(a.timeline[event].atMs, null);
        assert.equal(a.timeline[event].status, 'missing_observation');
    }
    for (const key of ['appliedOnBar', 'peakDbfs', 'integratedLufs', 'dropouts', 'passed']) {
        assert.equal(a.metrics[key], null, `${key} must be null, never 0`);
    }
});

test('CH0.02: pin drift in device, sample rate, browser, assets, recording or build is not_comparable', () => {
    const a = buildOfflineEvidence(context, { runIndex: 1 });
    for (const [label, override] of [
        ['device', { audioDevice: 'usb-interface' }],
        ['sampleRate', { sampleRate: 44100 }],
        ['headed', { headed: true }],
        ['recording', { recordVideo: true }],
        ['build', { buildRevision: 'other-build-sha' }],
        ['task', { taskId: 'drop-swap-32' }],
    ]) {
        const drifted = buildReferenceProfile({ buildRevision: 'test-build-sha', ...override });
        const b = buildOfflineEvidence(drifted, { runIndex: 2 });
        const comparison = compareReferenceEvidence(a, b);
        assert.equal(comparison.verdict, 'not_comparable', `${label} drift must block comparability`);
        assert.ok(comparison.pinnedFieldDiffs.length >= 1, `${label} must report a pinned diff`);
    }
});

test('CH0.02: metric tolerance separates comparable variation from drift', () => {
    const a = buildOfflineEvidence(context, { runIndex: 1 });
    const within = structuredClone(a);
    within.metrics.peakDbfs = -1.11;
    within.metrics.integratedLufs = -13.1;
    within.evidenceDigest = 'within';
    const b = structuredClone(a);
    b.metrics.peakDbfs = -1.45; // 0.34 dB <= 0.5 dB tolerance
    b.metrics.integratedLufs = -13.7; // 0.6 LU <= 1.0 LU tolerance
    b.evidenceDigest = 'within';
    assert.equal(compareReferenceEvidence(within, b).verdict, 'comparable');

    const beyond = structuredClone(b);
    beyond.metrics.peakDbfs = -2.5; // 1.39 dB > 0.5 dB
    beyond.evidenceDigest = 'beyond';
    const comparison = compareReferenceEvidence(within, beyond);
    assert.equal(comparison.verdict, 'drift');
    assert.equal(comparison.metricDiffs[0].field, 'metrics.peakDbfs');
});

test('CH0.02: a missing observation is never treated as zero or equal to a measured value', () => {
    const a = buildOfflineEvidence(context, { runIndex: 1 });
    const b = structuredClone(a);
    b.metrics.dropouts = 0;
    b.evidenceDigest = 'b';
    const comparison = compareReferenceEvidence(a, b);
    assert.equal(comparison.verdict, 'drift');
    assert.ok(comparison.missingObservations.some((d) => d.field === 'metrics.dropouts' && d.runA === null && d.runB === 0));
});

test('CH0.02: live evidence normalization keeps missing observations as null and maps scorecard metrics', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ch02-ref-'));
    try {
        writeFileSync(join(dir, 'scorecard.json'), JSON.stringify({
            passed: true,
            totalScore: 100,
            metrics: { plannedCues: 10, appliedOnBar: 10, peakDbfs: -1.11, integratedLufs: -13.1, maxLateMs: 0, interventions: 0 },
        }), 'utf8');
        writeFileSync(join(dir, 'run.json'), JSON.stringify({ pairLatencyMs: 240, dropouts: null }), 'utf8');
        const live = normalizeLiveEvidence(context, dir, { runIndex: 1, exitCode: 0 });
        assert.equal(live.mode, 'live');
        assert.equal(live.status, 'completed');
        assert.equal(live.metrics.appliedOnBar, 10);
        assert.equal(live.metrics.peakDbfs, -1.11);
        assert.equal(live.metrics.dropouts, null);
        assert.equal(live.timeline.pairing.atMs, 240);
        assert.equal(live.timeline.pairing.status, 'measured');
        assert.equal(live.timeline.first_audible_bar.atMs, null);
        assert.deepEqual(live.rawEvidenceFiles, ['scorecard.json', 'run.json']);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('CH0.02: runner CLI produces two comparable evidence files in consecutive runs', async () => {
    const { execFileSync } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'ch02-cli-'));
    try {
        const cmd = [process.execPath, 'tools/live-dj-bench/reference-run.mjs', '--mode=offline', '--repeat=2', `--out-dir=${dir}`];
        const first = execFileSync(cmd[0], cmd.slice(1), { cwd: process.cwd(), encoding: 'utf8' });
        const second = execFileSync(cmd[0], cmd.slice(1), { cwd: process.cwd(), encoding: 'utf8' });
        assert.match(first, /verdict=comparable identicalDigest=true/);
        assert.match(second, /verdict=comparable identicalDigest=true/);
        const a = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'run-1', 'reference-evidence.json'), 'utf8'));
        const b = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'run-2', 'reference-evidence.json'), 'utf8'));
        assert.equal(a.evidenceDigest, b.evidenceDigest);
        assert.equal(compareReferenceEvidence(a, b).verdict, 'comparable');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
