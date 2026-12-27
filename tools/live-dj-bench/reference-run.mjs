#!/usr/bin/env node
// CH0.02 — Fixed reference performance harness.
// One documented command repeats a fixed, original reference performance with the same
// device, sample rate, browser, assets and recording settings, and checks that two
// consecutive runs on the same build produce comparable evidence files.
//
// Offline (default, no --target): deterministic reference grid + pinned environment from
// frozen assets; all live audio metrics are explicit missing_observation (null, never 0).
// Live (--mode=live --target <url>): invokes tools/live-dj-bench/run.mjs with pinned flags
// and normalizes its scorecard.json / run.json into the same evidence schema.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const DEFAULT_PROFILE = join(__dirname, 'reference-profile.json');
const RUNNER = join(__dirname, 'run.mjs');
const DEFAULT_OUT_DIR = join(REPO_ROOT, 'docs', 'evidence', 'championship', 'reference-runs');
const BROWSER_CANDIDATES = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
];

export function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Json(value) {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function sha256File(path) {
    return createHash('sha256').update(readFileSync(path), 'utf8').digest('hex');
}

export function gitRevision(cwd = REPO_ROOT) {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return 'unknown';
    }
}

export function resolveBrowserPin(overrides = {}) {
    const explicit = overrides.browserExecutable || process.env.AETHER_QA_BROWSER || null;
    let executable = explicit && existsSync(explicit) ? explicit : null;
    if (!executable) {
        for (const candidate of BROWSER_CANDIDATES) {
            if (existsSync(candidate)) { executable = candidate; break; }
        }
    }
    let version = 'unknown';
    let name = overrides.browserName || 'unknown';
    if (executable) {
        try {
            const raw = execFileSync(executable, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
            version = raw.replace(/^.*?(\d+\.\d+\.\d+(?:\.\d+)?).*$/, '$1');
            if (!name || name === 'unknown') name = /chrome/i.test(raw) ? 'chrome' : /edge/i.test(raw) ? 'msedge' : 'chromium';
        } catch {
            version = 'unknown';
        }
    }
    return { executable: executable ?? 'not-found', name, version };
}

export function barDurationMs(bpm, meter = '4/4') {
    const [beats] = String(meter).split('/').map(Number);
    return (60_000 / bpm) * beats;
}

export function cueGridOf(task) {
    const bpm = task.bpm;
    const meter = task.meter || '4/4';
    const barMs = barDurationMs(bpm, meter);
    const cues = task.setlist?.cues ?? [];
    return cues.map((cue) => ({
        id: cue.id,
        bar: cue.bar,
        kind: cue.kind,
        expectedAtMs: Math.round((cue.bar - 1) * barMs * 1000) / 1000,
    }));
}

export function buildReferenceProfile(options = {}) {
    const base = JSON.parse(readFileSync(options.profileFile ?? DEFAULT_PROFILE, 'utf8'));
    const overrides = {};
    if (options.taskId && options.taskId !== base.taskId) overrides.taskId = options.taskId;
    if (options.audioDevice && options.audioDevice !== base.device.audioDevice) overrides.audioDevice = options.audioDevice;
    if (options.sampleRate && options.sampleRate !== base.sampleRateHz) overrides.sampleRateHz = options.sampleRate;
    if (options.headed) overrides.headed = true;
    if (options.human) overrides.human = true;
    if (options.saveWav) overrides.saveWav = true;
    if (options.recordVideo) overrides.recordVideo = true;
    if (options.browserExecutable) overrides.browserExecutable = options.browserExecutable;

    const profile = structuredClone(base);
    if (overrides.taskId) profile.taskId = overrides.taskId;
    if (overrides.audioDevice) profile.device.audioDevice = overrides.audioDevice;
    if (overrides.sampleRateHz) {
        profile.sampleRateHz = overrides.sampleRateHz;
        profile.recording.sampleRateHz = overrides.sampleRateHz;
    }
    if (overrides.headed) {
        profile.browser.headless = false;
        profile.browser.mutedAudioOutput = false;
    }
    if (overrides.human) {
        profile.browser.headless = false;
        profile.browser.mutedAudioOutput = false;
    }
    if (overrides.recordVideo) profile.recording.video = '1280x720-h264-aac-enabled';
    if (overrides.saveWav) profile.recording.format = 'wav-pcm-s16le-stereo-saved';

    const browser = resolveBrowserPin(options);
    profile.browser.name = overrides.browserExecutable ? browser.name : profile.browser.name;
    profile.browser.version = browser.version;
    profile.browser.executable = browser.executable;

    const taskFile = resolve(REPO_ROOT, options.taskFile ?? `bench/live-dj/tasks/${profile.taskId}.json`);
    const crateFile = resolve(REPO_ROOT, profile.crateFile);
    const task = JSON.parse(readFileSync(taskFile, 'utf8'));
    const crate = existsSync(crateFile) ? JSON.parse(readFileSync(crateFile, 'utf8')) : null;

    const pinned = {
        profileId: profile.profileId,
        profileVersion: profile.profileVersion,
        taskId: profile.taskId,
        bpm: profile.bpm,
        meter: profile.meter,
        agent: profile.agent,
        device: profile.device,
        sampleRateHz: profile.sampleRateHz,
        browser: {
            name: profile.browser.name,
            version: profile.browser.version,
            viewport: profile.browser.viewport,
            headless: profile.browser.headless,
            mutedAudioOutput: profile.browser.mutedAudioOutput,
        },
        recording: profile.recording,
        tolerances: profile.tolerances,
        timelineEvents: profile.timelineEvents,
        assets: {
            taskFile: taskFile.replace(/\\/g, '/'),
            taskSha256: sha256File(taskFile),
            crateFile: crateFile.replace(/\\/g, '/'),
            crateFileSha256: existsSync(crateFile) ? sha256File(crateFile) : null,
            crateManifestSha256: crate?.manifestSha256 ?? null,
            crateId: crate?.crateId ?? null,
            analysisVersion: crate?.analysisVersion ?? null,
        },
        buildRevision: options.buildRevision ?? gitRevision(),
    };
    return { profile, task, pinned, overrides, pinnedHash: sha256Json(pinned), taskFile };
}

function missingTimeline(events) {
    return Object.fromEntries(events.map((event) => [event, {
        status: 'missing_observation',
        atMs: null,
        note: 'Not measured in this run; null is never reported as 0.',
    }]));
}

function comparableEvidence(evidence) {
    // Excludes wall-clock timestamps, temporary paths and run ordinals.
    return {
        mode: evidence.mode,
        pinned: evidence.pinned,
        profileHash: evidence.profileHash,
        cueGrid: evidence.cueGrid,
        timeline: evidence.timeline,
        metrics: evidence.metrics,
        status: evidence.status,
    };
}

export function evidenceDigest(evidence) {
    return sha256Json(comparableEvidence(evidence));
}

export function buildOfflineEvidence(context, { runIndex = 1, nowIso = new Date().toISOString() } = {}) {
    const { task, pinned, pinnedHash } = context;
    const cueGrid = cueGridOf(task);
    const barMs = barDurationMs(task.bpm, task.meter || '4/4');
    const evidence = {
        schemaVersion: 1,
        task: 'CH0.02',
        profileId: pinned.profileId,
        profileHash: pinnedHash,
        runIndex,
        mode: 'offline-deterministic',
        status: 'completed',
        liveAudioMeasured: false,
        recordedAt: nowIso,
        pinned,
        overrides: context.overrides,
        barDurationMs: Math.round(barMs * 1000) / 1000,
        durationMs: Math.round((task.bars ?? 64) * barMs * 1000) / 1000,
        cueGrid,
        timeline: missingTimeline(pinned.timelineEvents),
        metrics: {
            plannedCues: cueGrid.length,
            appliedOnBar: null,
            passed: null,
            peakDbfs: null,
            integratedLufs: null,
            dropouts: null,
            maxLateMs: null,
            meanLateMs: null,
            interventions: null,
        },
        rawEvidenceFiles: [],
        note: 'Deterministic reference grid from frozen task + pinned environment. No browser or audio device was exercised; all live audio/timing values are missing_observation.',
    };
    evidence.evidenceDigest = evidenceDigest(evidence);
    return evidence;
}

function finiteOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function normalizeLiveEvidence(context, runDir, { runIndex = 1, nowIso = new Date().toISOString(), exitCode = null } = {}) {
    const { task, pinned, pinnedHash } = context;
    const scorecardPath = join(runDir, 'scorecard.json');
    const runPath = join(runDir, 'run.json');
    const scorecard = existsSync(scorecardPath) ? JSON.parse(readFileSync(scorecardPath, 'utf8')) : null;
    const run = existsSync(runPath) ? JSON.parse(readFileSync(runPath, 'utf8')) : null;
    const m = scorecard?.metrics ?? {};
    const timeline = missingTimeline(pinned.timelineEvents);
    const stamp = (event, value) => {
        if (typeof value === 'number' && Number.isFinite(value)) {
            timeline[event] = { status: 'measured', atMs: value, note: 'From run evidence.' };
        }
    };
    stamp('pairing', run?.pairLatencyMs ?? m.pairLatencyMs);
    stamp('restored_control', run?.recoveryMs ?? null);
    const evidence = {
        schemaVersion: 1,
        task: 'CH0.02',
        profileId: pinned.profileId,
        profileHash: pinnedHash,
        runIndex,
        mode: 'live',
        status: scorecard ? (exitCode === 0 ? 'completed' : 'run_failed') : 'missing_scorecard',
        liveAudioMeasured: true,
        recordedAt: nowIso,
        pinned,
        overrides: context.overrides,
        barDurationMs: Math.round(barDurationMs(task.bpm, task.meter || '4/4') * 1000) / 1000,
        durationMs: Math.round((task.bars ?? 64) * barDurationMs(task.bpm, task.meter || '4/4') * 1000) / 1000,
        cueGrid: cueGridOf(task),
        timeline,
        metrics: {
            plannedCues: finiteOrNull(m.plannedCues),
            appliedOnBar: finiteOrNull(m.appliedOnBar),
            passed: typeof scorecard?.passed === 'boolean' ? scorecard.passed : null,
            peakDbfs: finiteOrNull(m.peakDbfs ?? m.maxPeakDbfs),
            integratedLufs: finiteOrNull(m.integratedLufs),
            dropouts: finiteOrNull(m.dropouts),
            maxLateMs: finiteOrNull(m.maxLateMs),
            meanLateMs: finiteOrNull(m.meanLateMs),
            interventions: finiteOrNull(m.interventions),
        },
        rawEvidenceFiles: ['scorecard.json', 'run.json'].filter((f) => existsSync(join(runDir, f))),
    };
    evidence.evidenceDigest = evidenceDigest(evidence);
    return evidence;
}

export function compareReferenceEvidence(a, b) {
    const pinnedFieldDiffs = [];
    const keys = new Set([...Object.keys(a.pinned ?? {}), ...Object.keys(b.pinned ?? {})]);
    for (const key of keys) {
        if (canonicalJson(a.pinned?.[key]) !== canonicalJson(b.pinned?.[key])) {
            pinnedFieldDiffs.push({ field: `pinned.${key}`, runA: a.pinned?.[key] ?? null, runB: b.pinned?.[key] ?? null });
        }
    }
    if (a.profileHash !== b.profileHash) {
        pinnedFieldDiffs.push({ field: 'profileHash', runA: a.profileHash, runB: b.profileHash });
    }
    if (a.mode !== b.mode) {
        pinnedFieldDiffs.push({ field: 'mode', runA: a.mode, runB: b.mode });
    }

    const tol = a.pinned?.tolerances ?? {};
    const metricDiffs = [];
    const missingObservations = [];
    const compareNumber = (field, key, tolerance) => {
        const x = a.metrics?.[key] ?? null;
        const y = b.metrics?.[key] ?? null;
        if (x === null || y === null) {
            if (x !== y) missingObservations.push({ field, runA: x, runB: y });
            return;
        }
        const delta = Math.abs(x - y);
        if (delta > (tolerance ?? 0)) metricDiffs.push({ field, runA: x, runB: y, delta, tolerance: tolerance ?? 0 });
    };
    compareNumber('metrics.appliedOnBar', 'appliedOnBar', tol.appliedOnBarDelta ?? 0);
    compareNumber('metrics.plannedCues', 'plannedCues', 0);
    compareNumber('metrics.peakDbfs', 'peakDbfs', tol.peakDbfs ?? 0.5);
    compareNumber('metrics.integratedLufs', 'integratedLufs', tol.integratedLufs ?? 1.0);
    compareNumber('metrics.maxLateMs', 'maxLateMs', tol.cueTimeMs ?? 50);
    compareNumber('metrics.meanLateMs', 'meanLateMs', tol.cueTimeMs ?? 50);
    compareNumber('metrics.dropouts', 'dropouts', 0);
    compareNumber('metrics.interventions', 'interventions', 0);
    if (a.metrics?.passed !== b.metrics?.passed) {
        if (a.metrics?.passed === null || b.metrics?.passed === null) missingObservations.push({ field: 'metrics.passed', runA: a.metrics?.passed, runB: b.metrics?.passed });
        else metricDiffs.push({ field: 'metrics.passed', runA: a.metrics.passed, runB: b.metrics.passed, delta: null, tolerance: null });
    }
    const gridA = a.cueGrid ?? [];
    const gridB = b.cueGrid ?? [];
    if (canonicalJson(gridA) !== canonicalJson(gridB)) metricDiffs.push({ field: 'cueGrid', runA: gridA, runB: gridB, delta: null, tolerance: tol.cueTimeMs ?? 50 });

    for (const event of a.pinned?.timelineEvents ?? []) {
        const x = a.timeline?.[event]?.atMs ?? null;
        const y = b.timeline?.[event]?.atMs ?? null;
        if (x === null || y === null) {
            if (x !== y) missingObservations.push({ field: `timeline.${event}`, runA: x, runB: y });
        } else if (Math.abs(x - y) > (tol.cueTimeMs ?? 50)) {
            metricDiffs.push({ field: `timeline.${event}`, runA: x, runB: y, delta: Math.abs(x - y), tolerance: tol.cueTimeMs ?? 50 });
        }
    }

    const verdict = pinnedFieldDiffs.length > 0
        ? 'not_comparable'
        : (metricDiffs.length > 0 || missingObservations.length > 0 || a.status !== b.status)
            ? 'drift'
            : 'comparable';
    return {
        verdict,
        identicalEvidenceDigest: a.evidenceDigest === b.evidenceDigest,
        pinnedFieldDiffs,
        metricDiffs,
        missingObservations,
        statusA: a.status,
        statusB: b.status,
        tolerance: tol,
        checkedFields: [
            'pinned.*', 'profileHash', 'mode', 'status',
            'metrics.appliedOnBar', 'metrics.plannedCues', 'metrics.peakDbfs',
            'metrics.integratedLufs', 'metrics.maxLateMs', 'metrics.passed', 'cueGrid',
            'timeline.*',
        ],
    };
}

export function renderComparisonMarkdown(comparison, a, b, command) {
    const rows = [
        ['Profile', a.profileId, b.profileId],
        ['Build revision', a.pinned.buildRevision, b.pinned.buildRevision],
        ['Mode', a.mode, b.mode],
        ['Audio device', a.pinned.device.audioDevice, b.pinned.device.audioDevice],
        ['Sample rate', `${a.pinned.sampleRateHz} Hz`, `${b.pinned.sampleRateHz} Hz`],
        ['Browser', `${a.pinned.browser.name} ${a.pinned.browser.version} (${a.pinned.browser.viewport})`, `${b.pinned.browser.name} ${b.pinned.browser.version} (${b.pinned.browser.viewport})`],
        ['Assets', `task ${a.pinned.assets.taskSha256.slice(0, 12)} / crate ${a.pinned.assets.crateManifestSha256?.slice(0, 12) ?? 'none'}`, `task ${b.pinned.assets.taskSha256.slice(0, 12)} / crate ${b.pinned.assets.crateManifestSha256?.slice(0, 12) ?? 'none'}`],
        ['Recording', JSON.stringify(a.pinned.recording), JSON.stringify(b.pinned.recording)],
        ['Evidence digest', a.evidenceDigest, b.evidenceDigest],
    ];
    return [
        '# CH0.02 — Fixed Reference Performance: Two Consecutive Runs',
        '',
        `**Command:** \`${command}\``,
        '',
        `**Verdict:** **${comparison.verdict}** · identical evidence digest: ${comparison.identicalEvidenceDigest}`,
        '',
        '| Pinned field | Run 1 | Run 2 |',
        '|---|---|---|',
        ...rows.map(([k, x, y]) => `| ${k} | \`${x}\` | \`${y}\` |`),
        '',
        `**Pinned-field diffs:** ${comparison.pinnedFieldDiffs.length} · **metric diffs:** ${comparison.metricDiffs.length} · **missing observations:** ${comparison.missingObservations.length}`,
        '',
        ...(comparison.missingObservations.length > 0
            ? ['Missing observations stay `null`, never `0`:', ...comparison.missingObservations.map((d) => `- \`${d.field}\`: run 1 = ${d.runA}, run 2 = ${d.runB}`), '']
            : []),
        ...(comparison.metricDiffs.length > 0
            ? ['Metric diffs:', ...comparison.metricDiffs.map((d) => `- \`${d.field}\`: ${d.runA} vs ${d.runB} (delta ${d.delta}, tolerance ${d.tolerance})`), '']
            : []),
        'Each run writes `run-N/reference-evidence.json`; live mode also keeps the runner\'s `scorecard.json` and `run.json` in the same folder.',
        '',
    ].join('\n');
}

function parseArgs(argv) {
    const out = {
        mode: 'offline',
        target: null,
        repeat: 2,
        outDir: DEFAULT_OUT_DIR,
        profileFile: DEFAULT_PROFILE,
        taskId: null,
        audioDevice: process.env.AETHER_REFERENCE_AUDIO_DEVICE || null,
        sampleRate: process.env.AETHER_REFERENCE_SAMPLE_RATE ? Number(process.env.AETHER_REFERENCE_SAMPLE_RATE) : null,
        browserExecutable: null,
        headed: false,
        human: false,
        saveWav: false,
        recordVideo: false,
    };
    const flat = argv.flatMap((a) => (a.startsWith('--') && a.includes('=') ? a.split(/=(.*)/s).slice(0, 2) : [a]));
    for (let i = 0; i < flat.length; i++) {
        const a = flat[i];
        if (a === '--mode') out.mode = flat[++i];
        else if (a === '--target') out.target = flat[++i];
        else if (a === '--repeat') out.repeat = Number(flat[++i]);
        else if (a === '--out-dir') out.outDir = flat[++i];
        else if (a === '--profile') out.profileFile = flat[++i];
        else if (a === '--task') out.taskId = flat[++i];
        else if (a === '--audio-device') out.audioDevice = flat[++i];
        else if (a === '--sample-rate') out.sampleRate = Number(flat[++i]);
        else if (a === '--browser') out.browserExecutable = flat[++i];
        else if (a === '--headed') out.headed = true;
        else if (a === '--human') out.human = true;
        else if (a === '--save-wav') out.saveWav = true;
        else if (a === '--record-video') out.recordVideo = true;
        else if (a === '--help' || a === '-h') out.help = true;
        else throw new Error(`Unknown option: ${a}`);
    }
    return out;
}

function liveRunArgs(context, opts, outDir) {
    const p = context.profile;
    const args = [
        RUNNER,
        '--target', opts.target,
        '--task', p.taskId,
        '--agent', p.agent,
        '--bpm', String(p.bpm),
        '--audio-device', p.device.audioDevice,
        '--sample-rate', String(p.sampleRateHz),
        '--recording-settings', canonicalJson(p.recording),
        '--out-dir', outDir,
    ];
    if (opts.headed || p.browser.headless === false) args.push('--headed');
    if (opts.human) args.push('--human');
    if (opts.saveWav) args.push('--save-wav');
    if (opts.recordVideo) args.push('--record-video');
    if (opts.browserExecutable) process.env.AETHER_QA_BROWSER = opts.browserExecutable;
    return args;
}

function main(argv) {
    const opts = parseArgs(argv);
    if (opts.help) {
        console.log('Usage: node tools/live-dj-bench/reference-run.mjs --mode=offline|live [--target <url>] [--repeat=2] [--out-dir <dir>] [--audio-device <name>] [--sample-rate <hz>] [--browser <exe>] [--headed] [--human] [--save-wav] [--record-video]');
        return 0;
    }
    if (opts.mode === 'live' && !opts.target) throw new Error('--mode=live requires --target <studio-url>');
    if (!Number.isInteger(opts.repeat) || opts.repeat < 2) throw new Error('--repeat must be an integer >= 2');

    const context = buildReferenceProfile(opts);
    const outDir = resolve(opts.outDir);
    mkdirSync(outDir, { recursive: true });
    const command = `node tools/live-dj-bench/reference-run.mjs --mode=${opts.mode}${opts.target ? ` --target ${opts.target}` : ''} --repeat=${opts.repeat}`;

    const evidences = [];
    for (let i = 1; i <= opts.repeat; i++) {
        const runDir = join(outDir, `run-${i}`);
        mkdirSync(runDir, { recursive: true });
        let evidence;
        if (opts.mode === 'offline') {
            evidence = buildOfflineEvidence(context, { runIndex: i });
        } else {
            const result = spawnSync(process.execPath, liveRunArgs(context, opts, runDir), {
                cwd: REPO_ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            evidence = normalizeLiveEvidence(context, runDir, { runIndex: i, exitCode: result.status });
            if (result.stdout) writeFileSync(join(runDir, 'runner-stdout.txt'), result.stdout, 'utf8');
            if (result.stderr) writeFileSync(join(runDir, 'runner-stderr.txt'), result.stderr, 'utf8');
        }
        writeFileSync(join(runDir, 'reference-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
        evidences.push(evidence);
    }

    const comparison = compareReferenceEvidence(evidences[0], evidences[1]);
    writeFileSync(join(outDir, 'comparison.json'), `${JSON.stringify({ command, comparison, run1: evidences[0].evidenceDigest, run2: evidences[1].evidenceDigest }, null, 2)}\n`, 'utf8');
    writeFileSync(join(outDir, 'comparison.md'), renderComparisonMarkdown(comparison, evidences[0], evidences[1], command), 'utf8');
    writeFileSync(join(outDir, 'command.txt'), `${command}\n`, 'utf8');
    console.log(`[reference-run] ${opts.mode} ${opts.repeat} runs · ${context.pinned.profileId} · build ${context.pinned.buildRevision.slice(0, 10)}`);
    console.log(`[reference-run] verdict=${comparison.verdict} identicalDigest=${comparison.identicalEvidenceDigest} pinnedDiffs=${comparison.pinnedFieldDiffs.length} metricDiffs=${comparison.metricDiffs.length} missing=${comparison.missingObservations.length}`);
    console.log(`[reference-run] evidence: ${join(outDir, 'comparison.md')}`);
    return comparison.verdict === 'comparable' ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        console.error(`[reference-run] ${error?.message ?? error}`);
        process.exitCode = 2;
    }
}
