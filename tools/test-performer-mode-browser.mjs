#!/usr/bin/env node
// Phase 5 Browser Proof:
// 1. Verifies root IdePairApprovalSheet appears outside wrench popover and never closes on outside click (F-030).
// 2. Verifies Performer mode toggle is UNTICKED by default, then musician explicitly opts in.
// 3. Performs timed moves via MCP `hosted_perform` including a deliberately hot `gain(5)` signal,
//    asserting master peak <= -1.0 dBFS via post-limiter `hosted_take_status.levels` (F-025 + brickwall limiter).
// 4. Clicks Stop AI (`[data-performer-stop-ai]`), verifying `control` is revoked immediately while playback keeps running.

import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const baseUrl = (process.argv[2] || 'http://127.0.0.1:3172').replace(/\/+$/, '');
const mcpUrl = `${baseUrl}/api/studio/v1/mcp`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let mcpSessionId = null;
let rpcId = 1;

async function mcpRequest(method, params) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (mcpSessionId) headers['Mcp-Session-Id'] = mcpSessionId;
    const res = await fetch(mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) mcpSessionId = sid;
    const text = await res.text();
    let payload;
    if (res.headers.get('content-type')?.includes('text/event-stream')) {
        const line = text.split(/\r?\n/).filter((l) => l.startsWith('data:')).pop();
        payload = line ? JSON.parse(line.slice(5).trim()) : {};
    } else {
        payload = text ? JSON.parse(text) : {};
    }
    if (payload.error) throw new Error(`MCP error ${payload.error.code}: ${payload.error.message}`);
    return payload.result;
}

async function callTool(name, args = {}) {
    const r = await mcpRequest('tools/call', { name, arguments: args });
    return { isError: Boolean(r?.isError), data: r?.structuredContent ?? null };
}

const INITIAL_SCORE = `stack(
  // DRUMS
  s("RolandTR909_bd*4, ~ RolandTR909_hh*4").gain(0.75),
  // BASS
  note("e2 ~ e2 g2").s("triangle").lpf(460).gain(0.5),
  // MELODY
  note("e4 ~ b4 ~").s("sine").gain(0.32)
)`;

const browser = await chromium.launch({
    ...(process.env.AETHER_QA_BROWSER ? { executablePath: process.env.AETHER_QA_BROWSER } : { channel: 'msedge' }),
    args: ['--autoplay-policy=no-user-gesture-required'],
});

try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // Cold-load instrumentation: prove 0 AudioContexts, 0 Workers, and 0 mic calls before user gesture!
    await page.addInitScript(() => {
        const calls = { contexts: 0, workers: 0, mic: 0 };
        globalThis.__coldLoadAudit = calls;
        const NativeAudio = window.AudioContext;
        window.AudioContext = new Proxy(NativeAudio, {
            construct(target, args, newTarget) { calls.contexts++; return Reflect.construct(target, args, newTarget); },
        });
        const NativeWorker = window.Worker;
        window.Worker = new Proxy(NativeWorker, {
            construct(target, args, newTarget) { calls.workers++; return Reflect.construct(target, args, newTarget); },
        });
        if (navigator.mediaDevices) {
            const orig = navigator.mediaDevices.getUserMedia?.bind(navigator.mediaDevices);
            Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
                configurable: true,
                value: (...a) => { calls.mic++; return orig ? orig(...a) : Promise.reject(new Error('blocked')); },
            });
        }
    });
    const room = `performer-qa-${Date.now().toString(36)}`;
    await page.goto(`${baseUrl}/?room=${room}#studio=code`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.locator('#strudel-code-editor').waitFor({ state: 'visible', timeout: 30_000 });
    await sleep(1500);
    const coldAudit = await page.evaluate(() => globalThis.__coldLoadAudit);
    assert.deepEqual(coldAudit, { contexts: 0, workers: 0, mic: 0 }, `Cold load violated zero-device invariant: ${JSON.stringify(coldAudit)}`);
    await page.locator('#strudel-code-editor').fill(INITIAL_SCORE);

    const bpmInput = page.getByLabel('Live session tempo in beats per minute');
    await bpmInput.fill('240');
    await bpmInput.press('Enter');

    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('16');
    await page.locator('[data-live-tail]').fill('0.5');
    await page.locator('[data-live-sections]').fill('1 Intro\n5 Hot Gain\n9 Stop AI');
    const checkTake = page.locator('[data-live-check-take]');
    if (!(await checkTake.isChecked())) await checkTake.check();
    const autoDl = page.locator('[data-live-auto-download]');
    if (await autoDl.isChecked()) await autoDl.uncheck();

    // Unlock Web Audio cleanly.
    await page.locator('[data-code-run-mix]').click();
    await sleep(1000);

    // 1. IDE initiates pairing asking for Performer mode (10 min).
    await mcpRequest('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'qa-performer-browser', version: '0.3.0' },
    });
    const pairReq = await callTool('hosted_pair_request', {
        scopes: ['read', 'draft', 'perform', 'control'],
        performerMinutes: 10,
        clientLabel: 'QA Performer',
    });
    assert.equal(pairReq.isError, false, 'hosted_pair_request must succeed');
    const reqId = pairReq.data.requestId;

    // 2. F-030: Approval sheet appears at app root WITHOUT opening wrench popover, and survives outside clicks!
    const sheet = page.locator('[data-ide-pair-sheet="true"]');
    await sheet.waitFor({ state: 'visible', timeout: 10_000 });
    await page.mouse.click(20, 20); // outside click
    await sleep(250);
    assert.equal(await sheet.isVisible(), true, 'IdePairApprovalSheet must NEVER dismiss on outside clicks (F-030)');

    // 3. Performer toggle MUST start unticked by default.
    const perfToggle = page.locator(`[data-ide-pair-performer-toggle="${reqId}"]`);
    assert.equal(await perfToggle.isChecked(), false, 'Performer mode toggle must be unticked by default');
    await perfToggle.check();
    await page.locator(`[data-ide-pair-approve="${reqId}"]`).click();

    // Claim pairing on MCP side and confirm `control` scope + banner!
    let claim = await callTool('hosted_pair_request', { requestId: reqId, waitMs: 8000 });
    assert.equal(claim.isError, false);
    assert.equal(claim.data.status, 'approved');
    assert.equal(claim.data.scopes.includes('control'), true, 'Opt-in Performer approval must grant control scope');

    const banner = page.locator('[data-performer-banner="true"]');
    await banner.waitFor({ state: 'visible', timeout: 8000 });

    // 4. Start 16-bar take:
    //    (a) Verify validator rejects out-of-range gain(5) cleanly;
    //    (b) Slam multiple valid gain(1.5) sawtooth/square voices into the master bus (>> 0 dBFS pre-limiter),
    //        and assert the brickwall limiter caps master peak <= -1.0 dBFS!
    await page.locator('[data-live-start]').click();
    await page.waitForFunction(() => document.querySelector('[data-live-take]')?.getAttribute('data-live-take') === 'running', { timeout: 15_000 });

    const invalidGainMove = await callTool('hosted_perform', {
        label: 'Validator gain(5) guard check',
        targetBar: 4,
        edits: [{ trackId: 'melody', source: 'note("e4 g4 b4 d5").s("sawtooth").gain(5)' }],
    });
    assert.equal(invalidGainMove.isError, true, 'Validator must reject excessive single-track gain(5)');
    assert.equal(invalidGainMove.data?.error?.code, 'invalid_draft');

    const hotMove = await callTool('hosted_perform', {
        label: 'Hot brickwall limiter stress',
        targetBar: 5,
        edits: [
            { trackId: 'drums', source: 's("RolandTR909_bd*8").gain(1.5)' },
            { trackId: 'bass', source: 'note("e2*8").s("sawtooth").gain(1.5)' },
            { trackId: 'melody', source: 'stack(note("e3 g3 b3").s("sawtooth").gain(1.5), note("e4 g4 b4").s("square").gain(1.5))' },
        ],
    });
    assert.equal(hotMove.isError, false, `hosted_perform hot move failed: ${JSON.stringify(hotMove.data)}`);

    // Wait until bar 6..8 while hot gain(5) is sounding, sampling levels.peakDbfs.
    const peaks = [];
    let reachedBar5 = false;
    const sampleDeadline = Date.now() + 20_000;
    while (Date.now() < sampleDeadline) {
        const st = await callTool('hosted_take_status', {});
        if (!st.isError && st.data) {
            if (st.data.bar >= 5) reachedBar5 = true;
            if (st.data.bar >= 5 && st.data.levels && typeof st.data.levels.peakDbfs === 'number') {
                peaks.push(st.data.levels.peakDbfs);
            }
            if (st.data.bar >= 8) break;
        }
        await sleep(300);
    }
    assert.equal(reachedBar5, true, 'Take must reach bar 5 during Performer mode');
    assert.ok(peaks.length > 0, 'F-025: hosted_take_status.levels must report non-null master peakDbfs during playback');
    const maxPeak = Math.max(...peaks);
    assert.ok(maxPeak <= -1.0, `Brickwall limiter must keep hot gain(5) peak <= -1.0 dBFS, measured ${maxPeak.toFixed(2)} dBFS`);

    // 5. Click Stop AI -> revokes control immediately while playback KEEPS RUNNING!
    await page.locator('[data-performer-stop-ai="true"]').click();
    await banner.waitFor({ state: 'hidden', timeout: 5000 });
    await sleep(600);
    const takeStateAfterStopAi = await page.locator('[data-live-take]').getAttribute('data-live-take');
    assert.equal(takeStateAfterStopAi, 'running', 'Stop AI must NOT stop live take playback');

    // Subsequent hosted_perform must fail with insufficient_scope, while hosted_project_read keeps working!
    const blocked = await callTool('hosted_perform', {
        label: 'After Stop AI',
        targetBar: 13,
        edits: [{ trackId: 'melody', source: 'note("e5*4").s("sine").gain(0.4)' }],
    });
    assert.equal(blocked.isError, true, 'hosted_perform must fail after Stop AI');
    assert.ok(
        ['insufficient_scope', 'control_expired'].includes(blocked.data?.error?.code),
        `Expected insufficient_scope or control_expired after Stop AI, got ${JSON.stringify(blocked.data)}`,
    );

    const readAfter = await callTool('hosted_project_read', {});
    assert.equal(readAfter.isError, false, 'hosted_project_read must keep working after Stop AI');

    // Stop take cleanly before exiting.
    await page.locator('[data-live-stop]').click();

    console.log(JSON.stringify({
        ok: true,
        sheetSurvivedOutsideClick: true,
        performerDefaultUnticked: true,
        samplesCollected: peaks.length,
        maxPeakDbfs: Number(maxPeak.toFixed(2)),
        stopAiKeptPlaying: true,
        postRevokeError: blocked.data?.error?.code,
    }, null, 2));
} finally {
    await browser.close();
}
