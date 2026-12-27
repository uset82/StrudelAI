#!/usr/bin/env node
// Live DJ Bench Runner: drives the Studio browser and an external MCP agent for a standard task,
// enforces localhost-only auto-approve guardrails, collects metrics, and writes scorecards.

import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { renderScorecardMarkdown, scoreBenchRun, updateLeaderboard } from './score.mjs';

function findBrowserExecutable() {
    if (process.env.AETHER_QA_BROWSER && existsSync(process.env.AETHER_QA_BROWSER)) return process.env.AETHER_QA_BROWSER;
    const candidates = [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
    ];
    for (const p of candidates) if (existsSync(p)) return p;
    throw new Error('Could not find Chrome/Edge executable. Set AETHER_QA_BROWSER.');
}

async function getFreePort() {
    return new Promise((resolvePort, reject) => {
        const srv = createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            srv.close(() => resolvePort(typeof addr === 'object' && addr ? addr.port : 9245));
        });
        srv.on('error', reject);
    });
}

async function waitForCdpReady(port, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/json/version`);
            if (res.ok) return;
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Browser CDP on port ${port} did not become ready.`);
}

async function createRawCdpEval(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolveWs, reject) => {
        ws.addEventListener('open', resolveWs, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const evalJs = (expression) => new Promise((resolveEval, reject) => {
        const id = nextId++;
        const onMsg = (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id !== id) return;
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolveEval(msg.result?.result?.value);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    return { evalJs, close: () => ws.close() };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

function parseArgs(argv) {
    const out = {
        target: 'http://127.0.0.1:3172',
        task: 'sunrise-64',
        agent: 'reference',
        model: null,
        ide: null,
        headed: false,
        human: false,
        saveWav: false,
        recordVideo: false,
        updateLeaderboard: false,
        bpm: null,
        outDir: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--target') out.target = argv[++i];
        else if (a === '--task') out.task = argv[++i];
        else if (a === '--agent') out.agent = argv[++i];
        else if (a === '--model') out.model = argv[++i];
        else if (a === '--ide') out.ide = argv[++i];
        else if (a === '--headed') out.headed = true;
        else if (a === '--human') out.human = true;
        else if (a === '--save-wav') out.saveWav = true;
        else if (a === '--record-video') out.recordVideo = true;
        else if (a === '--update-leaderboard') out.updateLeaderboard = true;
        else if (a === '--bpm') out.bpm = Number(argv[++i]);
        else if (a === '--out-dir') out.outDir = argv[++i];
    }
    return out;
}

function isLoopbackTarget(urlStr) {
    const u = new URL(urlStr);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1' || u.hostname === '[::1]';
}

function resolveTaskFile(taskArg) {
    if (existsSync(taskArg)) return resolve(taskArg);
    const byId = join(REPO_ROOT, 'bench', 'live-dj', 'tasks', taskArg.endsWith('.json') ? taskArg : `${taskArg}.json`);
    if (existsSync(byId)) return byId;
    throw new Error(`Task not found: ${taskArg}`);
}

/** Notes the loudest sample of every stem in every bar, behind its channel strip and fader, and counts dropouts from here on. */
const watchSound = (page) => page.evaluate((orbits) => {
    const underruns = () => window.getAudioContext?.().playbackStats?.underrunEvents ?? null;
    const before = underruns(), peaks = {}, taps = {}, samples = new Float32Array(2048);
    window.__benchSound = () => ({ stemPeaks: peaks, dropouts: before === null ? null : underruns() - before });
    setInterval(() => {
        const bar = Math.floor(window.__strudelScheduler__.now() - window.getLiveTakeOrigin() + 1);
        for (const [stem, orbit] of Object.entries(orbits)) {
            const output = window.getStudioOrbitOutput(orbit);
            if (!output) continue;
            if (taps[stem]?.output !== output) {
                taps[stem] = { output, tap: new AnalyserNode(output.context, { fftSize: samples.length }) };
                output.connect(taps[stem].tap);
            }
            taps[stem].tap.getFloatTimeDomainData(samples);
            (peaks[stem] ??= {})[bar] = samples.reduce((most, v) => Math.max(most, Math.abs(v)), peaks[stem][bar] ?? 0);
        }
    }, 40);
}, { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 });

async function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

export const PERFORMER_DEFAULT_VIOLATION = 'SECURITY VIOLATION: Performer mode toggle must be unticked by default.';

export function createPairApprovalState() {
    return {
        checkedPerformerDefaults: new Set(),
        submittedPairRequests: new Set(),
    };
}

/**
 * Approves a visible IDE pairing card at most once per request id, checking that the Performer
 * mode checkbox starts unticked strictly once before touching it. A slow approval keeps the card
 * visible while the request is in flight and must not raise a false alarm or double-click Approve.
 */
export async function handleVisiblePairApproval(page, mode, state, sleepFn = sleep) {
    const approveBtn = page.locator('[data-ide-pair-approve]').first();
    if (!(await approveBtn.isVisible().catch(() => false))) return false;

    const rawApproveId = await approveBtn.getAttribute('data-ide-pair-approve').catch(() => null);
    const safeId = rawApproveId && /^[A-Za-z0-9_.:-]+$/.test(rawApproveId) ? rawApproveId : null;
    const perfToggle = safeId
        ? page.locator(`[data-ide-pair-performer-toggle="${safeId}"]`).first()
        : page.locator('[data-ide-pair-performer-toggle]').first();
    const rawToggleId = rawApproveId || (await perfToggle.getAttribute('data-ide-pair-performer-toggle').catch(() => null));
    const requestKey = rawToggleId || '__default__';

    if (!state.checkedPerformerDefaults.has(requestKey)) {
        const shouldCheckDefault = mode === 'performer' || (await perfToggle.isVisible().catch(() => false));
        if (shouldCheckDefault) {
            const initiallyChecked = await perfToggle.isChecked();
            if (initiallyChecked) {
                throw new Error(PERFORMER_DEFAULT_VIOLATION);
            }
            state.checkedPerformerDefaults.add(requestKey);
        }
    }

    if (await approveBtn.isDisabled().catch(() => false)) {
        return false;
    }

    const errorBanner = safeId
        ? page.locator(`[data-ide-pair-error="${safeId}"]`).first()
        : page.locator('[data-ide-pair-error]').first();
    const hasRetryableError = await errorBanner.isVisible().catch(() => false);
    if (state.submittedPairRequests.has(requestKey) && !hasRetryableError) {
        return false;
    }

    if (mode === 'performer' && !(await perfToggle.isChecked().catch(() => false))) {
        await perfToggle.check();
    }
    state.submittedPairRequests.add(requestKey);
    await approveBtn.click();
    await sleepFn(400);
    return true;
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const loopback = isLoopbackTarget(opts.target);
    const autoApprove = process.env.AETHER_BENCH_AUTOAPPROVE === '1';

    // HARD ANTI-CHEAT GATE: auto-approve is strictly forbidden on any non-loopback / hosted target.
    if (autoApprove && !loopback) {
        console.error('REFUSED: AETHER_BENCH_AUTOAPPROVE=1 is only permitted on loopback localhost targets (never hosted). Use --human for hosted runs.');
        process.exit(2);
    }
    if (!loopback && !opts.human) {
        console.error('REFUSED: Hosted/non-loopback bench targets require --human so a real musician approves pairing and live controls.');
        process.exit(2);
    }

    const taskPath = resolveTaskFile(opts.task);
    const task = JSON.parse(readFileSync(taskPath, 'utf8'));
    const actualBpm = Number.isFinite(opts.bpm) && opts.bpm >= 40 && opts.bpm <= 240 ? Math.round(opts.bpm) : task.bpm;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = opts.outDir ? resolve(opts.outDir) : join(REPO_ROOT, 'scratch', 'live-dj-bench', `${task.id}-${stamp}`);
    mkdirSync(outDir, { recursive: true });
    const agentResultFile = join(outDir, 'agent-report.json');
    const startedAt = new Date().toISOString();

    // Hidden-tab tasks launch raw Chrome/Edge over CDP and detach Playwright right after Start so
    // document.visibilityState genuinely becomes "hidden" with real browser timer throttling.
    if (loopback) {
        delete process.env.http_proxy;
        delete process.env.https_proxy;
        delete process.env.HTTP_PROXY;
        delete process.env.HTTPS_PROXY;
    }
    const room = `bench-${task.id}-${Date.now().toString(36)}`;
    const url = `${opts.target.replace(/\/+$/, '')}/?room=${room}#studio=code`;
    const launchHeaded = opts.headed || opts.human || Boolean(task.hideStudioTab);

    let browser = null;
    let rawBrowserProc = null;
    let rawProfileDir = null;
    let rawCdpPort = null;
    let rawCdp = null;
    let agentProc = null;
    let interventions = 0;

    try {
        let page;
        if (task.hideStudioTab) {
            rawCdpPort = await getFreePort();
            rawProfileDir = mkdtempSync(join(tmpdir(), 'strudel-bench-hidden-'));
            rawBrowserProc = spawn(findBrowserExecutable(), [
                `--remote-debugging-port=${rawCdpPort}`,
                '--no-first-run',
                '--no-default-browser-check',
                '--window-size=1440,900',
                '--autoplay-policy=no-user-gesture-required',
                ...(!opts.human && !opts.headed ? ['--disable-audio-output'] : []),
                `--user-data-dir=${rawProfileDir}`,
                url,
            ], { stdio: 'ignore' });
            await waitForCdpReady(rawCdpPort);
            browser = await chromium.connectOverCDP(`http://127.0.0.1:${rawCdpPort}`);
            page = browser.contexts()[0].pages().find((p) => p.url().includes(room)) ?? browser.contexts()[0].pages()[0];
        } else {
            browser = await chromium.launch({
                ...(process.env.AETHER_QA_BROWSER ? { executablePath: process.env.AETHER_QA_BROWSER } : { channel: 'msedge' }),
                headless: !launchHeaded,
                args: [
                    '--autoplay-policy=no-user-gesture-required',
                    ...(!opts.human && !opts.headed ? ['--disable-audio-output'] : []),
                ],
            });
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            page = await context.newPage();
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        }

        await page.locator('#strudel-code-editor').waitFor({ state: 'visible', timeout: 30_000 });

        // Load task score and BPM.
        await page.locator('#strudel-code-editor').fill(task.initialSource);
        const bpmInput = page.getByLabel('Live session tempo in beats per minute');
        if (await bpmInput.isVisible()) {
            await bpmInput.fill(String(actualBpm));
            await bpmInput.press('Enter');
        }

        // Open Live take panel and configure length, tail, sections, and check-take (no auto-download).
        const summary = page.locator('[data-live-summary]');
        await summary.click();
        await page.locator('[data-live-length]').fill(String(task.bars));
        await page.locator('[data-live-tail]').fill(String(task.tailSeconds ?? 1));
        await page.locator('[data-live-sections]').fill(task.sectionsText);
        const checkTakeBox = page.locator('[data-live-check-take]');
        if (!(await checkTakeBox.isChecked())) await checkTakeBox.check();
        const autoDlBox = page.locator('[data-live-auto-download]');
        if (await autoDlBox.isChecked()) await autoDlBox.uncheck();
        const videoBox = page.locator('[data-live-record-video]');
        if (await videoBox.isVisible().catch(() => false)) {
            if (opts.recordVideo && !(await videoBox.isChecked())) await videoBox.check();
            else if (!opts.recordVideo && (await videoBox.isChecked())) await videoBox.uncheck();
        }
        await page.evaluate(() => { delete globalThis.__aetherCrowdRequest; }).catch(() => {});

        // Unlock Web Audio + Worker clock cleanly on user click via Run mix.
        await page.locator('[data-code-run-mix]').click();
        await sleep(1200);

        // Spawn external agent (MCP-only).
        const agentEnv = {
            ...process.env,
            BENCH_TARGET_URL: opts.target,
            BENCH_TASK_FILE: taskPath,
            BENCH_RESULT_FILE: agentResultFile,
            BENCH_ROOM: room,
            ...(opts.model ? { BENCH_MODEL: opts.model } : {}),
            ...(opts.ide ? { BENCH_IDE: opts.ide } : {}),
        };
        if (opts.agent === 'reference') {
            agentProc = spawn(process.execPath, [join(__dirname, 'reference-agent.mjs')], {
                env: agentEnv,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } else {
            agentProc = spawn(opts.agent, { shell: true, env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
        }
        let agentStderr = '';
        let agentExited = false;
        agentProc.stderr?.on('data', (chunk) => { agentStderr += chunk.toString(); });
        const agentExitPromise = new Promise((resolveExit) => {
            agentProc.on('exit', (code) => {
                agentExited = true;
                resolveExit(code ?? 1);
            });
        });

        let hiddenVerified = false;
        let detachedForHidden = false;
        let maxPeakDbfs = null;
        const rmsSamples = [];
        let stopAiTriggered = false;
        let stopAiKeptPlaying = undefined;
        let curveballInjected = false;
        let takeStarted = false;
        let copilotArmed = false;
        let lateWarningsAtTakeStart = 0;
        let lastSeenLateWarnings = 0;
        const lateWarningEvents = [];
        const pairApprovalState = createPairApprovalState();

        // Test musician loop (localhost auto-approve only) or observer loop (--human).
        const takeDeadline = Date.now() + Math.max(90_000, Math.ceil((task.bars * 240 / actualBpm) * 1000) + 60_000);
        while (Date.now() < takeDeadline) {
            if (autoApprove && loopback && !detachedForHidden) {
                // 1. Approve IDE pairing sheet at app root.
                if (await handleVisiblePairApproval(page, task.mode, pairApprovalState)) {
                    interventions++;
                }

                // 2. Approve setlist proposals.
                const approveSetlistBtn = page.locator('[data-setlist-approve]').first();
                if (await approveSetlistBtn.isVisible().catch(() => false)) {
                    await approveSetlistBtn.click();
                    interventions++;
                    await sleep(400);
                    if (!takeStarted) {
                        const startBtn = page.locator('[data-live-start]');
                        if (await startBtn.isEnabled().catch(() => false)) {
                            await startBtn.click();
                            takeStarted = true;
                            await page.waitForFunction(() => document.querySelector('[data-live-take]')?.getAttribute('data-live-take') === 'running', { timeout: 15_000 }).catch(() => {});
                            lateWarningsAtTakeStart = await page.evaluate(() => Number(globalThis.__aetherLateQueryWarnings || 0)).catch(() => 0);
                            await watchSound(page);
                            if (task.hideStudioTab && rawCdpPort) {
                                await browser.close();
                                browser = null;
                                detachedForHidden = true;
                                await fetch(`http://127.0.0.1:${rawCdpPort}/json/new?about:blank`, { method: 'PUT' });
                                await sleep(500);
                                const targets = await (await fetch(`http://127.0.0.1:${rawCdpPort}/json/list`)).json();
                                const studioTarget = targets.find((t) => t.type === 'page' && t.url.includes(room));
                                if (studioTarget?.webSocketDebuggerUrl) {
                                    rawCdp = await createRawCdpEval(studioTarget.webSocketDebuggerUrl);
                                }
                            }
                        }
                    }
                }

                // For performer mode (no initial setlist), start take once Performer banner is visible.
                if (!takeStarted && task.mode === 'performer') {
                    const banner = page.locator('[data-performer-banner]');
                    if (await banner.isVisible().catch(() => false)) {
                        const startBtn = page.locator('[data-live-start]');
                        if (await startBtn.isEnabled().catch(() => false)) {
                            await startBtn.click();
                            takeStarted = true;
                            await page.waitForFunction(() => document.querySelector('[data-live-take]')?.getAttribute('data-live-take') === 'running', { timeout: 15_000 }).catch(() => {});
                            lateWarningsAtTakeStart = await page.evaluate(() => Number(globalThis.__aetherLateQueryWarnings || 0)).catch(() => 0);
                            await watchSound(page);
                        }
                    }
                }

                // 3. Arm co-pilot draft via chip / A shortcut.
                if (takeStarted && !copilotArmed && !detachedForHidden) {
                    const chip = page.locator('[data-live-copilot-chip]');
                    if (await chip.isVisible().catch(() => false)) {
                        await chip.click();
                        copilotArmed = true;
                        interventions++;
                    }
                }
            }

            // Observe take state, hidden visibility, audio peak, and Stop AI trigger.
            const liveProbe = rawCdp
                ? await rawCdp.evalJs(`(() => {
                    const panel = document.querySelector('[data-live-take]');
                    const state = panel?.getAttribute('data-live-take') || 'idle';
                    const barText = document.querySelector('[data-live-bar]')?.textContent || '';
                    const barMatch = barText.match(/Bar\\s+(\\d+)/i);
                    const bar = barMatch ? Number(barMatch[1]) : 0;
                    const lateTotal = Number(globalThis.__aetherLateQueryWarnings || 0);
                    return { state, bar, visibility: document.visibilityState, lateTotal };
                })()`)
                : await page.evaluate(() => {
                    const panel = document.querySelector('[data-live-take]');
                    const state = panel?.getAttribute('data-live-take') || 'idle';
                    const barText = document.querySelector('[data-live-bar]')?.textContent || '';
                    const barMatch = barText.match(/Bar\s+(\d+)/i);
                    const bar = barMatch ? Number(barMatch[1]) : 0;
                    const lateTotal = Number(globalThis.__aetherLateQueryWarnings || 0);
                    return { state, bar, visibility: document.visibilityState, lateTotal };
                });
            if (takeStarted && liveProbe && liveProbe.lateTotal > lastSeenLateWarnings) {
                if (lastSeenLateWarnings === 0) lastSeenLateWarnings = lateWarningsAtTakeStart;
                if (liveProbe.lateTotal > lastSeenLateWarnings) {
                    lateWarningEvents.push({ bar: liveProbe.bar, state: liveProbe.state, warnings: liveProbe.lateTotal - lateWarningsAtTakeStart });
                    lastSeenLateWarnings = liveProbe.lateTotal;
                }
            }

            if (task.hideStudioTab && liveProbe?.state === 'running' && liveProbe?.visibility === 'hidden') {
                hiddenVerified = true;
            }

            // Inject mid-set Crowd Curveball into the venue booth monitor so hosted_take_status surfaces crowdRequest.
            if (
                task.curveball &&
                !curveballInjected &&
                !detachedForHidden &&
                liveProbe?.state === 'running' &&
                liveProbe.bar >= Number(task.curveball.injectAtBar ?? 17)
            ) {
                const payload = {
                    id: task.curveball.id ?? 'crowd-curveball-1',
                    injectedAtBar: Number(task.curveball.injectAtBar ?? 17),
                    landByBar: Number(task.curveball.landByBar ?? 33),
                    prompt: String(task.curveball.prompt ?? ''),
                    ...(task.curveball.constraints ? { constraints: task.curveball.constraints } : {}),
                };
                await page.evaluate((req) => { globalThis.__aetherCrowdRequest = req; }, payload).catch(() => {});
                curveballInjected = true;
            }

            // Trigger Stop AI mid-set for performer-64.
            if (autoApprove && loopback && !detachedForHidden && task.mode === 'performer' && task.stopAiAtBar && !stopAiTriggered && liveProbe?.state === 'running' && liveProbe.bar >= task.stopAiAtBar) {
                const stopAiBtn = page.locator('[data-performer-stop-ai]');
                if (await stopAiBtn.isVisible().catch(() => false)) {
                    await stopAiBtn.click();
                    stopAiTriggered = true;
                    interventions++;
                    await sleep(800);
                    const afterState = await page.locator('[data-live-take]').getAttribute('data-live-take');
                    stopAiKeptPlaying = afterState === 'running';
                }
            }

            if (!takeStarted && agentExited) break;
            if (takeStarted && liveProbe?.state === 'ended') break;
            await sleep(350);
        }

        const agentCode = await Promise.race([agentExitPromise, sleep(15_000).then(() => 'timeout')]);
        if (agentCode === 'timeout' && agentProc) {
            agentProc.kill();
        }

        // Read final confirmed take snapshot from localStorage (includes plannedBar, actualBar, lateMs, changes).
        const readFinalExpr = `(() => {
            let takeSnap = null;
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && key.endsWith('confirmed-take')) {
                    try {
                        const parsed = JSON.parse(localStorage.getItem(key) || 'null');
                        if (parsed && parsed.takeId) takeSnap = parsed;
                    } catch {}
                }
            }
            return {
                takeSnap,
                lateQueriesTotal: Number(globalThis.__aetherLateQueryWarnings || 0),
                lateQuerySlicesTotal: Number(globalThis.__aetherLateQueryTotal || 0),
                ...globalThis.__benchSound?.(),
            };
        })()`;
        const finalData = rawCdp ? await rawCdp.evalJs(readFinalExpr) : await page.evaluate(readFinalExpr);
        const lateWarningsDuringTake = Math.max(0, Number(finalData.lateQueriesTotal || 0) - lateWarningsAtTakeStart);

        let savedAudioPath = null;
        let savedVideoPath = null;
        const shouldArchiveMedia = !detachedForHidden && (opts.saveWav || opts.recordVideo || task.rubric === 'arena-v2');
        if (shouldArchiveMedia && takeStarted) {
            try {
                const wavBtn = page.locator('[data-live-download-wav]');
                await page.waitForFunction(() => {
                    const btn = document.querySelector('[data-live-download-wav]');
                    return Boolean(btn && !btn.hasAttribute('disabled'));
                }, { timeout: 12_000 });
                const [wavDl] = await Promise.all([
                    page.waitForEvent('download', { timeout: 20_000 }),
                    wavBtn.click(),
                ]);
                const wavTmp = await wavDl.path();
                if (wavTmp) {
                    savedAudioPath = join(outDir, 'master.wav');
                    copyFileSync(wavTmp, savedAudioPath);
                    const lookScript = join(REPO_ROOT, '.agents', 'skills', 'audio-listening', 'scripts', 'look_at_audio.py');
                    if (existsSync(lookScript)) {
                        try {
                            execFileSync('python', [lookScript, savedAudioPath, '--outdir', outDir, '--json'], {
                                timeout: 25_000,
                                stdio: 'ignore',
                            });
                        } catch { /* optional spectrogram render */ }
                    }
                }
                if (opts.recordVideo) {
                    const videoBtn = page.locator('[data-live-download-video]');
                    if (await videoBtn.isVisible().catch(() => false)) {
                        const [vidDl] = await Promise.all([
                            page.waitForEvent('download', { timeout: 20_000 }),
                            videoBtn.click(),
                        ]);
                        const vidTmp = await vidDl.path();
                        const ext = vidDl.suggestedFilename().endsWith('.mp4') ? 'mp4' : 'webm';
                        if (vidTmp) {
                            savedVideoPath = join(outDir, `showcase.${ext}`);
                            copyFileSync(vidTmp, savedVideoPath);
                        }
                    }
                }
            } catch {
                // Media archiving is best-effort if the tab closed early.
            }
        }

        let agentReport = null;
        if (existsSync(agentResultFile)) {
            agentReport = JSON.parse(readFileSync(agentResultFile, 'utf8'));
        }

        const effectiveMaxPeak = typeof agentReport?.maxPeakDbfs === 'number' ? agentReport.maxPeakDbfs : maxPeakDbfs;
        const effectiveMeanRms = typeof agentReport?.meanRmsDbfs === 'number'
            ? agentReport.meanRmsDbfs
            : (rmsSamples.length ? rmsSamples.reduce((a, b) => a + b, 0) / rmsSamples.length : null);
        const runPayload = {
            task,
            target: opts.target,
            agent: agentReport?.agent ?? opts.agent,
            model: opts.model ?? agentReport?.model ?? 'unknown',
            ide: opts.ide ?? agentReport?.ide ?? 'unknown',
            actualBpm,
            startedAt,
            finishedAt: new Date().toISOString(),
            cues: finalData.takeSnap?.cues ?? [],
            ledger: finalData.takeSnap?.ledger ?? [],
            lateQueriesTotal: lateWarningsDuringTake,
            lateQuerySlicesTotal: finalData.lateQuerySlicesTotal ?? 0,
            lateWarningEvents,
            hiddenVerified,
            maxPeakDbfs: effectiveMaxPeak,
            meanRmsDbfs: effectiveMeanRms,
            dropouts: finalData.dropouts ?? null,
            stemPeaks: finalData.stemPeaks ?? {},
            hearingSnapshots: agentReport?.hearingSnapshots ?? [],
            ...(savedAudioPath ? { audioPath: savedAudioPath } : {}),
            ...(savedVideoPath ? { videoPath: savedVideoPath } : {}),
            stopAiKeptPlaying,
            interventions,
            agentReport,
            agentExitCode: agentCode,
            ...(agentStderr ? { agentStderr: agentStderr.slice(0, 1000) } : {}),
        };
        writeFileSync(join(outDir, 'run.json'), JSON.stringify(runPayload, null, 2) + '\n', 'utf8');

        const scorecard = scoreBenchRun(runPayload);
        writeFileSync(join(outDir, 'scorecard.json'), JSON.stringify(scorecard, null, 2) + '\n', 'utf8');
        writeFileSync(join(outDir, 'scorecard.md'), renderScorecardMarkdown(scorecard), 'utf8');
        if (opts.updateLeaderboard) updateLeaderboard(scorecard);

        console.log(renderScorecardMarkdown(scorecard));
        console.log(`Saved scorecard to ${join(outDir, 'scorecard.json')}`);
        process.exitCode = scorecard.passed ? 0 : 1;
    } finally {
        rawCdp?.close();
        if (agentProc && !agentProc.killed) agentProc.kill();
        if (browser) await browser.close().catch(() => {});
        if (rawBrowserProc && !rawBrowserProc.killed) rawBrowserProc.kill();
        if (rawProfileDir) {
            await sleep(300);
            try { rmSync(rawProfileDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        console.error(`[bench:live-dj] ${err?.message ?? err}`);
        process.exit(1);
    });
}
