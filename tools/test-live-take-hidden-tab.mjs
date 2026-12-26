#!/usr/bin/env node
// Phase 1 / F-027 Browser Proof: runs a real 32-bar live take in a genuinely hidden browser tab
// (detaching Playwright after Start so Edge enters true visibilityState === "hidden" with real
// Chromium background timer throttling), asserting every score cue lands on its exact planned bar
// and late-query warnings <= 2.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

// Ensure loopback CDP requests bypass any corporate/system HTTP proxy.
delete process.env.http_proxy;
delete process.env.https_proxy;
delete process.env.HTTP_PROXY;
delete process.env.HTTPS_PROXY;

const baseUrl = (process.argv[2] || 'http://127.0.0.1:3172').replace(/\/+$/, '');
const bpm = Number(process.argv[3] || 240); // 240 BPM => 1 s/bar => 32-bar take finishes in ~34 s

const INITIAL_SCORE = `stack(
  // DRUMS
  s("RolandTR909_bd*4, ~ RolandTR909_hh*4").gain(0.72),
  // BASS
  note("e2 ~ e2 g2").s("triangle").lpf(460).gain(0.5),
  // MELODY
  note("e4 ~ b4 ~").s("sine").gain(0.32)
)`;

const GROOVE_SCORE = `stack(
  // DRUMS
  s("RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, RolandTR909_hh*8").gain(0.75),
  // BASS
  note("e2 e2 g2 a2").s("sawtooth").lpf(680).gain(0.55),
  // MELODY
  note("e4 g4 b4 d5").s("triangle").gain(0.36)
)`;

const BUILD_SCORE = `stack(
  // DRUMS
  s("RolandTR909_bd*4, RolandTR909_sd*8, RolandTR909_hh*8").gain(0.72),
  // BASS
  note("e2 e2 g2 b2").s("sawtooth").lpf(880).gain(0.58),
  // MELODY
  note("b4 d5 e5 g5").s("sawtooth").lpf(2000).gain(0.38)
)`;

const DROP_SCORE = `stack(
  // DRUMS
  s("RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [RolandTR909_hh RolandTR909_oh]*4").gain(0.78),
  // BASS
  note("e2 e2 e2 g2 a2 g2 e2 d2").s("sawtooth").lpf(920).gain(0.6),
  // MELODY
  note("e5 b4 g4 e4").s("triangle").gain(0.4)
)`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowserExecutable() {
    if (process.env.AETHER_QA_BROWSER && existsSync(process.env.AETHER_QA_BROWSER)) {
        return process.env.AETHER_QA_BROWSER;
    }
    const candidates = [
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
    ];
    for (const p of candidates) {
        if (existsSync(p)) return p;
    }
    throw new Error('Could not find Chrome/Edge executable. Set AETHER_QA_BROWSER.');
}

async function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 9240));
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
        await sleep(200);
    }
    throw new Error(`Browser CDP on port ${port} did not become ready.`);
}

async function createRawCdpEval(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const evalJs = (expression) => new Promise((resolve, reject) => {
        const id = nextId++;
        const onMsg = (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id !== id) return;
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result?.result?.value);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    return { evalJs, close: () => ws.close() };
}

const port = await getFreePort();
const profileDir = mkdtempSync(join(tmpdir(), 'strudel-hidden-tab-'));
const room = `hidden-tab-${Date.now().toString(36)}`;
const targetUrl = `${baseUrl}/?room=${room}#studio=code`;
const proc = spawn(findBrowserExecutable(), [
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    '--autoplay-policy=no-user-gesture-required',
    // No sound card, so the test is silent. (--mute-audio would make the browser treat the hidden tab
    // as not playing and run it at the lowest priority, which a listener's tab never gets.)
    '--disable-audio-output',
    `--user-data-dir=${profileDir}`,
    targetUrl,
], { stdio: 'ignore' });

let rawCdp = null;
try {
    await waitForCdpReady(port);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = browser.contexts()[0].pages().find((p) => p.url().includes(room)) ?? browser.contexts()[0].pages()[0];
    await page.locator('#strudel-code-editor').waitFor({ state: 'visible', timeout: 30_000 });

    const bpmInput = page.getByLabel('Live session tempo in beats per minute');
    await bpmInput.fill(String(bpm));
    await bpmInput.press('Enter');

    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('32');
    await page.locator('[data-live-tail]').fill('0.5');
    await page.locator('[data-live-sections]').fill('1 Intro\n9 Groove\n17 Build\n25 Drop');
    const checkTake = page.locator('[data-live-check-take]');
    if (!(await checkTake.isChecked())) await checkTake.check();
    const autoDl = page.locator('[data-live-auto-download]');
    if (await autoDl.isChecked()) await autoDl.uncheck();

    const queueCue = async (bar, label, source) => {
        await page.locator('#strudel-code-editor').fill(source);
        await page.locator('[data-live-cue-bar]').fill(String(bar));
        await page.locator('[data-live-label]').fill(label);
        await page.locator('[data-live-add-score-cue]').click();
    };
    await queueCue(9, 'Groove', GROOVE_SCORE);
    await queueCue(17, 'Build', BUILD_SCORE);
    await queueCue(25, 'Drop', DROP_SCORE);
    await page.locator('#strudel-code-editor').fill(INITIAL_SCORE);

    // Unlock Web Audio + Worker clock cleanly via Run mix, then start 32-bar take.
    await page.locator('[data-code-run-mix]').click();
    await sleep(1000);
    const lateAfterRunMix = await page.evaluate(() => ({
        slices: Number(globalThis.__aetherLateQueryTotal || 0),
        warnings: Number(globalThis.__aetherLateQueryWarnings || 0),
    }));
    await page.locator('[data-live-start]').click();
    await page.waitForFunction(() => document.querySelector('[data-live-take]')?.getAttribute('data-live-take') === 'running', { timeout: 15_000 });
    const lateAtTakeStart = await page.evaluate(() => ({
        slices: Number(globalThis.__aetherLateQueryTotal || 0),
        warnings: Number(globalThis.__aetherLateQueryWarnings || 0),
    }));

    const workerClockAttr = await page.locator('[data-live-timing-health]').getAttribute('data-worker-clock');
    assert.equal(workerClockAttr, 'true', 'Expected dedicated Worker clock to be active during live take');

    // Detach Playwright so it stops overriding page visibility, then open a foreground cover tab!
    await browser.close();
    await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    await sleep(500);

    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const studioTarget = targets.find((t) => t.type === 'page' && t.url.includes(room));
    assert.ok(studioTarget?.webSocketDebuggerUrl, 'Could not locate Studio page target after detach');
    rawCdp = await createRawCdpEval(studioTarget.webSocketDebuggerUrl);

    let hiddenObserved = false;
    let lateAtHide = null;
    let maxBarWhileHidden = 0;
    const deadline = Date.now() + Math.ceil((32 * 240 / bpm) * 1000) + 25_000;
    while (Date.now() < deadline) {
        const probe = await rawCdp.evalJs(`(() => {
            const state = document.querySelector('[data-live-take]')?.getAttribute('data-live-take') || 'idle';
            const barText = document.querySelector('[data-live-bar]')?.textContent || '';
            const m = barText.match(/Bar\\s+(\\d+)/i);
            return {
                state,
                bar: m ? Number(m[1]) : 0,
                visibility: document.visibilityState,
                slices: Number(globalThis.__aetherLateQueryTotal || 0),
                warnings: Number(globalThis.__aetherLateQueryWarnings || 0),
            };
        })()`);
        if (probe?.visibility === 'hidden' && probe?.state === 'running') {
            if (!hiddenObserved) lateAtHide = { slices: probe.slices, warnings: probe.warnings };
            hiddenObserved = true;
            maxBarWhileHidden = Math.max(maxBarWhileHidden, probe.bar);
        }
        if (probe?.state === 'ended') break;
        await sleep(500);
    }

    const final = await rawCdp.evalJs(`(() => {
        let snap = null;
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.endsWith('confirmed-take')) {
                const parsed = JSON.parse(localStorage.getItem(k) || 'null');
                if (parsed?.takeId) snap = parsed;
            }
        }
        return {
            snap,
            lateQueriesTotal: Number(globalThis.__aetherLateQueryTotal || 0),
            lateQueryWarningsTotal: Number(globalThis.__aetherLateQueryWarnings || 0),
        };
    })()`);

    assert.equal(hiddenObserved, true, 'Studio page must genuinely report visibilityState === "hidden" while take is running');
    assert.ok(maxBarWhileHidden >= 25, `Expected take to advance while hidden (maxBarWhileHidden=${maxBarWhileHidden})`);
    assert.equal(final.snap?.state, 'ended', 'Take must finish cleanly');

    const cues = final.snap?.cues ?? [];
    assert.equal(cues.length, 3, `Expected 3 score cues in ledger, got ${cues.length}`);
    for (const cue of cues) {
        assert.equal(cue.status, 'applied', `Cue "${cue.label}" (bar ${cue.plannedBar}) must be applied, got ${cue.status}: ${cue.reason ?? ''}`);
        assert.equal(cue.actualBar, cue.plannedBar, `Cue "${cue.label}" slipped: planned ${cue.plannedBar}, actual ${cue.actualBar}`);
    }
    const lateWarningsDuringTake = Math.max(0, final.lateQueryWarningsTotal - lateAtTakeStart.warnings);
    const lateWarningsDuringHidden = lateAtHide === null ? lateWarningsDuringTake : Math.max(0, final.lateQueryWarningsTotal - lateAtHide.warnings);
    const lateSlicesDuringHidden = lateAtHide === null ? Math.max(0, final.lateQueriesTotal - lateAtTakeStart.slices) : Math.max(0, final.lateQueriesTotal - lateAtHide.slices);
    const summaryPayload = {
        ok: true,
        bpm,
        hiddenObserved,
        maxBarWhileHidden,
        cues: cues.map((c) => ({ label: c.label, plannedBar: c.plannedBar, actualBar: c.actualBar, lateMs: c.lateMs ?? 0, status: c.status })),
        lateAfterRunMix,
        lateAtTakeStart,
        lateAtHide,
        lateQueriesTotal: final.lateQueriesTotal,
        lateQueryWarningsTotal: final.lateQueryWarningsTotal,
        lateWarningsDuringTake,
        lateWarningsDuringHidden,
        lateSlicesDuringHidden,
    };
    console.log(JSON.stringify(summaryPayload, null, 2));
    assert.ok(lateWarningsDuringHidden <= 2, `Expected late-query warnings <= 2 while hidden, got ${lateWarningsDuringHidden} (slicesDuringHidden=${lateSlicesDuringHidden})`);
    assert.ok(lateSlicesDuringHidden <= 12, `Expected raw late-query slices <= 12 while hidden, got ${lateSlicesDuringHidden}`);
} finally {
    rawCdp?.close();
    proc.kill();
    await sleep(300);
    try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore Windows profile lock */ }
}
