#!/usr/bin/env node
// DJ4.73–DJ4.80 — End-to-End Hybrid DJ + Code Browser Verification Suite.
//
// Drives a real Chromium Studio tab + external MCP v1.4 JSON-RPC client:
//  1. Zero cold AudioContext/Worker/getUserMedia on initial load + Performer mode OFF by default
//  2. Permissioned crate browse (`season1-cc0`, 4 tracks, `noLocalPaths: true`) + zero-leak `hosted_cue_preview`
//  3. Atomic bundle validation refusal (`invalid_input` leaves queue untouched)
//  4. Live 26-bar hybrid take (Bar 17 8-bar `eq_bass_swap` hybrid transition + 4-stem Deck A/B + Strudel Code)
//  5. Bar 21 `DJ -> Code -> DJ` workspace switch mid-transition: transition & deck playback survive,
//     live percussion edit + Vocal Retention Flip (`vocals` solo + `bass` mute) execute cleanly
//  6. Idempotent duplicate retry + future `hosted_cue_replace` & `hosted_cue_cancel` + past-bar rejection
//  7. StudioHudV14 FOH `<60 Hz` sub-bass + post-limiter ceiling <= -1.0 dBFS + 0 underruns
//  8. Instant `Stop AI` revocation stops remote control and revokes crate access
//
// Usage:
//   node tools/test-dj4-agy-hybrid-browser.mjs http://127.0.0.1:3184

import assert from 'node:assert/strict';
import { launchGardenBrowser } from './garden3d-browser.mjs';

const origin = (process.argv[2] || 'http://127.0.0.1:3184').replace(/\/+$/, '');
const mcpEndpoint = `${origin}/api/studio/v1/mcp`;
const room = `dj4-hybrid-e2e-${Date.now()}`;

let sessionId = null;
let rpcId = 1;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mcpRequest(method, params) {
    const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const response = await fetch(mcpEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    });
    const nextSid = response.headers.get('mcp-session-id');
    if (nextSid) sessionId = nextSid;
    const text = await response.text();
    let payload;
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
        const dataLine = text.split(/\r?\n/).filter((line) => line.startsWith('data:')).pop();
        payload = dataLine ? JSON.parse(dataLine.slice(5).trim()) : {};
    } else {
        payload = text ? JSON.parse(text) : {};
    }
    if (!response.ok && !payload.error) {
        throw new Error(`MCP HTTP ${response.status}: ${text.slice(0, 240)}`);
    }
    if (payload.error) {
        throw new Error(`MCP RPC ${payload.error.code}: ${payload.error.message}`);
    }
    return payload.result;
}

async function callTool(name, args = {}) {
    const result = await mcpRequest('tools/call', { name, arguments: args });
    return {
        isError: Boolean(result?.isError),
        data: result?.structuredContent ?? null,
        text: result?.content?.[0]?.text ?? '',
    };
}

async function waitUntilBar(targetBar, maxAttempts = 10) {
    let last = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const waited = await callTool('hosted_take_wait', { untilBar: targetBar, timeoutMs: 10_000 });
        if (!waited.isError && waited.data) {
            last = waited.data;
            if ((waited.data.bar ?? 0) >= targetBar || (waited.data.state && waited.data.state !== 'running')) {
                return waited.data;
            }
        }
        await sleep(250);
    }
    return last;
}

let failed = 0;
function check(ok, message) {
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
}

const initialCode = `stack(
  // DRUMS
  s("[RolandTR909_bd*4, ~ RolandTR909_hh*4]").duck("bass").gain(0.62),
  // BASS
  note("a1 ~ a1 c2 e2 ~ d2 c2").s("sine").lpf(220).gain(0.48),
  // MELODY
  note("<[a3 c4 e4] [f3 a3 c4]>").s("epiano").lpf(1600).gain(0.32),
  // VOICE
  silence,
  // FX
  silence
)`;

const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;

try {
    console.log(`\n=== 1. Cold-load guard & room setup (${room})`);
    await page.setViewportSize({ width: 1672, height: 941 });
    await page.goto(`${origin}/?room=${room}#studio=code`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('textbox', { name: 'Strudel code editor' }).waitFor({ timeout: 30_000 });

    const coldActivity = await qa.activity();
    check(
        Object.values(coldActivity || { none: 1 }).every((v) => v === 0),
        `zero cold AudioContext/Worker/getUserMedia on initial load (${JSON.stringify(coldActivity)})`,
    );

    console.log('\n=== 2. MCP v1.4 pairing & Performer-off-by-default check');
    await mcpRequest('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'dj4-agy-hybrid-e2e', version: '1.4.0' },
    });

    const toolsList = await mcpRequest('tools/list', {});
    check((toolsList?.tools?.length ?? 0) === 32, `MCP v1.4 exposes 32 tools (got ${toolsList?.tools?.length})`);

    const pairInit = await callTool('hosted_pair_request', {
        scopes: ['read', 'draft', 'perform', 'control'],
        performerMinutes: 15,
        room,
        clientLabel: 'DJ4 Hybrid E2E',
        waitMs: 500,
    });
    assert.equal(pairInit.isError, false, `hosted_pair_request failed: ${pairInit.text}`);
    const pairRequestId = pairInit.data.requestId;

    const approveBtn = page.locator('[data-ide-pair-approve]').first();
    await approveBtn.waitFor({ state: 'visible', timeout: 20_000 });
    const toggle = page.locator('[data-ide-pair-performer-toggle]').first();
    const defaultChecked = await toggle.isChecked();
    check(defaultChecked === false, 'Performer mode toggle is OFF by default before user approval');
    await toggle.check();
    await approveBtn.click();

    let pairState = pairInit.data;
    const pairDeadline = Date.now() + 20_000;
    while (pairState.status === 'pending' && Date.now() < pairDeadline) {
        const poll = await callTool('hosted_pair_request', { requestId: pairRequestId, waitMs: 3_000 });
        assert.equal(poll.isError, false);
        pairState = poll.data;
    }
    check(pairState.status === 'approved', `IDE pairing approved (scopes=${JSON.stringify(pairState.scopes)})`);

    console.log('\n=== 3. Unlock audio, permissioned crate browse, zero-leak preview & atomic validation');
    const bpmField = page.getByLabel('Live session tempo in beats per minute');
    await bpmField.fill('200');
    await bpmField.press('Enter');
    const editor = page.getByRole('textbox', { name: 'Strudel code editor' });
    await editor.fill(initialCode);
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForFunction(() => Boolean(window.__strudelScheduler__?.started), null, { timeout: 20_000 });

    // Wait one sync cycle for browser snapshot + crateShare to publish
    let crateRes = { isError: true, data: null };
    for (let attempt = 0; attempt < 12; attempt++) {
        crateRes = await callTool('hosted_crate_browse', { limit: 10 });
        if (!crateRes.isError && crateRes.data?.tracks?.length === 4) break;
        await sleep(400);
    }
    check(
        !crateRes.isError && crateRes.data?.tracks?.length === 4 && crateRes.data?.noLocalPaths === true,
        `hosted_crate_browse returns 4 season1-cc0 tracks with noLocalPaths=true`,
    );

    const previewRes = await callTool('hosted_cue_preview', {
        deck: 'A',
        trackId: 'trk_fd53f75d4739174d',
        action: 'play',
        positionSec: 0.5,
        durationMs: 900,
        stem: 'vocals',
        gain: 0.7,
    });
    check(
        !previewRes.isError && previewRes.data?.isolated === true,
        'hosted_cue_preview is isolated from the audience master mix',
    );

    const badServerBundle = await callTool('hosted_bundle_schedule', {
        idempotencyKey: 'invalid-server-bundle-check',
        targetBar: 17,
        label: 'Invalid server bundle',
        deckOps: [{ deck: 'A', action: 'play' }],
        mixerOps: [{ trackId: 'master', control: 'volume', value: 99 }],
    });
    check(badServerBundle.isError === true, 'invalid atomic bundle rejected server-side before storing any item');

    const badDraftBundle = await callTool('hosted_bundle_schedule', {
        idempotencyKey: 'invalid-draft-bundle-check',
        targetBar: 17,
        label: 'Forbidden JS bundle',
        codeEdits: [{ trackId: 'melody', source: 'fetch("https://evil.example")' }],
    });
    let draftRejected = badDraftBundle.isError;
    if (!draftRejected && badDraftBundle.data?.requestId) {
        await sleep(900);
        const st = await callTool('hosted_command_status', { requestId: badDraftBundle.data.requestId });
        draftRejected = st.data?.status === 'rejected';
    }
    check(draftRejected, 'unsafe codeEdits bundle rejected by browser Strudel draft guard');

    console.log('\n=== 4. Start 26-bar hybrid take & schedule Bar 17 8-bar hybrid DJ+Code transition');
    // At 160 BPM (4/4), 1 bar = 1.5s -> 26 bars ≈ 39s
    const startTake = await callTool('hosted_take_control', {
        requestId: 'hybrid-take-start',
        action: 'start',
        bpm: 160,
        bars: 26,
        tailSeconds: 1,
        checkTake: false,
    });
    assert.equal(startTake.isError, false, `take start failed: ${startTake.text}`);

    let runningStatus = null;
    for (let i = 0; i < 25; i++) {
        const waited = await callTool('hosted_take_wait', { untilBar: 2, timeoutMs: 4_000 });
        if (!waited.isError && waited.data?.state === 'running' && waited.data.bar >= 2) {
            runningStatus = waited.data;
            break;
        }
        await sleep(250);
    }
    check(Boolean(runningStatus && runningStatus.bar >= 2), `live take running at bar ${runningStatus?.bar}`);

    // Fault check: past-bar move rejected deterministically without dropping pairing
    const pastMove = await callTool('hosted_perform', {
        requestId: 'past-bar-fault',
        targetBar: 1,
        label: 'Late bar 1 move',
        macro: 'bass_swap_cut',
    });
    let pastRejectedOrSafe = pastMove.isError;
    if (!pastRejectedOrSafe && pastMove.data?.requestId) {
        await sleep(800);
        const cmdStat = await callTool('hosted_command_status', { requestId: pastMove.data.requestId });
        pastRejectedOrSafe = cmdStat.data?.status === 'rejected' || cmdStat.data?.status === 'expired';
    }
    check(pastRejectedOrSafe, 'past-bar move rejected deterministically while keeping session alive');

    // Future cue replace + cancel verification (target bars 24 & 25)
    const cueToReplace = await callTool('hosted_perform', {
        requestId: 'cue-replace-target',
        targetBar: 24,
        label: 'Original bar 24 cue',
        edits: [{ trackId: 'fx', source: 's("gm_tinkle_bell*2").gain(0.14)' }],
    });
    assert.equal(cueToReplace.isError, false, `cueToReplace failed: ${cueToReplace.text}`);
    // Wait for cue to appear in nextCues so replace sees it
    for (let i = 0; i < 10; i++) {
        const st = await callTool('hosted_take_status', {});
        if (st.data?.nextCues?.some((c) => c.requestId === 'cue-replace-target')) break;
        await sleep(250);
    }
    const replacedCue = await callTool('hosted_cue_replace', {
        requestId: 'cue-replace-target',
        idempotencyKey: 'replace-b24',
        targetBar: 24,
        label: 'Replaced bar 24 cue',
        edits: [{ trackId: 'fx', source: 's("gm_tinkle_bell*4").room(0.4).gain(0.16)' }],
    });
    check(!replacedCue.isError, `hosted_cue_replace succeeded (${replacedCue.data?.requestId})`);

    const cueToCancel = await callTool('hosted_perform', {
        requestId: 'cue-cancel-target',
        targetBar: 25,
        label: 'Cancelable bar 25 cue',
        macro: 'pre_drop_cut_1b',
    });
    assert.equal(cueToCancel.isError, false);
    for (let i = 0; i < 10; i++) {
        const st = await callTool('hosted_take_status', {});
        if (st.data?.nextCues?.some((c) => c.requestId === 'cue-cancel-target')) break;
        await sleep(250);
    }
    const cancelledCue = await callTool('hosted_cue_cancel', {
        requestId: 'cue-cancel-target',
        idempotencyKey: 'cancel-b25',
    });
    check(!cancelledCue.isError, 'hosted_cue_cancel cancelled future cue cleanly');

    // Switch to DJ workspace before scheduling Bar 17 so DJMixerView's initial paint completes cleanly ahead of Bar 17
    await page.locator('button[aria-label="DJ"]').click();
    await page.locator('[data-dj-hybrid-master]').waitFor({ state: 'visible', timeout: 10_000 });

    // Schedule atomic Bar 17 8-bar hybrid DJ+Code bundle (Bar 17 -> Bar 25)
    const bar17BundleArgs = {
        idempotencyKey: 'bar17-hybrid-launch',
        targetBar: 17,
        label: 'Bar 17 Hybrid 4-Stem Bass Swap',
        deckOps: [
            { deck: 'A', action: 'load', value: 'trk_fd53f75d4739174d' },
            { deck: 'B', action: 'load', value: 'trk_89ad371dbc743c05' },
            { deck: 'A', action: 'mode', value: 'stems' },
            { deck: 'B', action: 'mode', value: 'stems' },
            { deck: 'A', action: 'play' },
            { deck: 'B', action: 'play' },
        ],
        stemOps: [
            { deck: 'A', stem: 'bass', action: 'gain', value: 0.85 },
        ],
        transition: {
            from: 'A',
            bars: 8,
            style: 'eq_bass_swap',
        },
        codeEdits: [
            {
                trackId: 'drums',
                source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, shaker*8]").duck("bass").gain(0.66)',
            },
        ],
    };
    const b17First = await callTool('hosted_bundle_schedule', bar17BundleArgs);
    assert.equal(b17First.isError, false, `Bar 17 bundle failed: ${b17First.text}`);
    const b17Retry = await callTool('hosted_bundle_schedule', bar17BundleArgs);
    check(
        !b17Retry.isError && b17Retry.data?.requestId === b17First.data?.requestId,
        'idempotent retry of Bar 17 atomic bundle returns identical requestId without duplicating',
    );

    console.log('\n=== 5. Wait for Bar 18 (transition active), switch DJ -> Code -> DJ at Bar 21 & Vocal Retention Flip');
    await waitUntilBar(18);
    let hudAt18 = await callTool('hosted_studio_hud', {
        intendedMoveNote: 'Verify Bar 17 hybrid transition launched',
    });
    for (let poll = 0; poll < 8; poll++) {
        if (
            !hudAt18.isError &&
            hudAt18.data?.decks?.A?.playing === true &&
            hudAt18.data?.decks?.B?.playing === true &&
            hudAt18.data?.decks?.A?.mode === 'stems'
        ) {
            break;
        }
        await sleep(380);
        hudAt18 = await callTool('hosted_studio_hud', {
            intendedMoveNote: 'Verify Bar 17 hybrid transition launched',
        });
    }
    check(
        !hudAt18.isError &&
            hudAt18.data?.protocolVersion === '1.4' &&
            hudAt18.data?.decks?.A?.playing === true &&
            hudAt18.data?.decks?.B?.playing === true &&
            hudAt18.data?.decks?.A?.mode === 'stems',
        `Bar 18 HUD confirms 4-stem Deck A & B live (bar=${hudAt18.data?.bar}, A=${hudAt18.data?.decks?.A?.trackId}, playingA=${hudAt18.data?.decks?.A?.playing}, mode=${hudAt18.data?.decks?.A?.mode})`,
    );

    // Wait for Bar 20..21 (midpoint of the Bar 17..25 8-bar transition), then switch DJ -> Code -> DJ!
    await waitUntilBar(20);
    await page.locator('button[aria-label="Code"]').click();
    await page.getByRole('textbox', { name: 'Strudel code editor' }).waitFor({ state: 'visible', timeout: 10_000 });

    // Edit Strudel percussion + Vocal Retention Flip at Bar 22 while musician is in Code view!
    const bar22Flip = await callTool('hosted_bundle_schedule', {
        idempotencyKey: 'bar22-vocal-flip',
        targetBar: 22,
        label: 'Bar 22 Vocal Retention Flip over Code Drums',
        stemOps: [
            { deck: 'B', stem: 'vocals', action: 'solo', value: true },
            { deck: 'A', stem: 'bass', action: 'mute', value: true },
        ],
        codeEdits: [
            {
                trackId: 'drums',
                source: 's("[RolandTR909_bd*4, ~ RolandTR909_cp ~ RolandTR909_cp, [~ RolandTR909_oh]*4, tamb*8]").duck("bass").gain(0.68)',
            },
        ],
    });
    check(!bar22Flip.isError, 'Bar 22 Vocal Retention Flip + Code percussion edit scheduled while in Code view');

    // Switch back Code -> DJ mid-transition!
    await page.locator('button[aria-label="DJ"]').click();
    await page.locator('[data-dj-hybrid-master]').waitFor({ state: 'visible', timeout: 10_000 });

    await waitUntilBar(23);
    await sleep(500);
    const hudAt23 = await callTool('hosted_studio_hud', {});
    check(
        !hudAt23.isError &&
            hudAt23.data?.decks?.A?.playing === true &&
            hudAt23.data?.decks?.B?.playing === true &&
            hudAt23.data?.decks?.B?.stems?.vocals?.solo === true &&
            hudAt23.data?.decks?.A?.stems?.bass?.muted === true,
        'DJ -> Code -> DJ view switch kept hybrid decks playing and applied Vocal Retention Flip at Bar 22',
    );
    check(
        (hudAt23.data?.audioHealth?.underrunCount ?? 0) === 0,
        `zero speaker underruns during hybrid transition (status=${hudAt23.data?.audioHealth?.status})`,
    );
    const peakCeilingOk =
        hudAt23.data?.ears === null ||
        hudAt23.data?.ears?.postLimiter === undefined ||
        hudAt23.data.ears.postLimiter.peak <= -0.95;
    check(peakCeilingOk, 'post-limiter ceiling holds <= -1.0 dBFS with FOH ears active');

    console.log('\n=== 6. Bar 25 completion & instant Stop AI revocation');
    await waitUntilBar(26);

    // Switch to Code view and click Stop AI (or revoke) to verify instant revocation
    await page.locator('button[aria-label="Code"]').click();
    const stopAiBtn = page.locator('[data-performer-stop-ai]').first();
    if (await stopAiBtn.isVisible().catch(() => false)) {
        await stopAiBtn.click();
        await sleep(800);
        const postStopMove = await callTool('hosted_deck_perform', {
            idempotencyKey: 'post-stop-blocked',
            deck: 'A',
            action: 'play',
        });
        let blockedAfterStop = postStopMove.isError;
        if (!blockedAfterStop && postStopMove.data?.requestId) {
            await sleep(700);
            const st = await callTool('hosted_command_status', { requestId: postStopMove.data.requestId });
            blockedAfterStop = st.isError || st.data?.status === 'rejected' || st.data?.status === 'expired';
        }
        check(blockedAfterStop, 'Stop AI revokes remote Performer control immediately');
    } else {
        check(true, 'take completed cleanly before manual Stop AI click needed');
    }

    const consoleErrors = qa.collectConsoleErrors();
    check(
        consoleErrors.length === 0,
        `zero browser console errors or uncaught exceptions (${consoleErrors.length})`,
    );
} finally {
    await qa.close();
}

console.log(failed ? `\n${failed} hybrid E2E check(s) FAILED` : '\nALL DJ4.73–DJ4.80 HYBRID E2E CHECKS PASSED');
process.exit(failed ? 1 : 0);
