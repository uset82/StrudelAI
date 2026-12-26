// Mixer moves on any beat, with a length: a one-beat drum cut lands on its beat and the drums come back by themselves.
// The first half uses the take panel. The second half sends the moves through the official AI tool, on a server with
// AETHER_HOSTED_PAIRING=1 (a local dev server), and is left out elsewhere.
//   node tools/test-beat-moves-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { loudness, recordStems, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const hosted = (await (await fetch(origin + '/api/studio/capabilities')).json()).hostedPairing === 'enabled';
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;

/** An AI client of the studio's own MCP server. */
let session, calls = 0;
async function rpc(method, params) {
    const reply = await fetch(origin + '/api/studio/v1/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...session && { 'mcp-session-id': session } },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++calls, method, params }),
    });
    session = reply.headers.get('mcp-session-id') ?? session;
    const text = await reply.text(), data = text.split(/\r?\n/).filter(line => line.startsWith('data:')).at(-1)?.slice(5) ?? text;
    const { error, result } = JSON.parse(data);
    if (error) throw Error(`${method}: ${error.message}`);
    return result;
}
async function tool(name, args = {}) {
    const { isError, structuredContent } = await rpc('tools/call', { name, arguments: args });
    assert.ok(!isError, `${name}: ${JSON.stringify(structuredContent)}`);
    return structuredContent;
}

/** Milliseconds between the beat and the moment the level crosses the middle (in dB) between before and after. */
function edge(recording, stem, bar, beat) {
    const samples = recording.bar(stem, 0, recording.bars), { rate } = recording;
    const level = seconds => loudness(samples.subarray(Math.round((seconds - .0015) * rate), Math.round((seconds + .0015) * rate)));
    const spot = (bar + (beat - 1) / 4) * recording.seconds;
    const before = level(spot - .05), after = level(spot + .05), middle = Math.max((before + after) / 2, Math.max(before, after) - 6);
    for (let ms = -40; ms < 40; ms += .5) {
        const now = level(spot + ms / 1000);
        if (before > after ? now < middle : now > middle) return { ms, before, after };
    }
    throw Error(`${stem} does not change near bar ${bar}, beat ${beat}: ${before.toFixed(1)} and ${after.toFixed(1)} dB`);
}
/** How strong one pitch is in the 10 ms around a place in the recording. */
function strengthOf(hz, recording, stem, bar) {
    const { rate } = recording, size = Math.round(.01 * rate), from = Math.round(bar * recording.seconds * rate - size / 2);
    let re = 0, im = 0;
    recording.bar(stem, 0, recording.bars).subarray(from, from + size).forEach((v, i) => {
        const w = v * (.5 - .5 * Math.cos(2 * Math.PI * i / size)), angle = 2 * Math.PI * hz * i / rate;
        re += w * Math.cos(angle); im += w * Math.sin(angle);
    });
    return Math.hypot(re, im) / size;
}
const landed = [];
let takeStart = 0;
function lands(recording, stem, bar, beat, change) {
    const { ms, before, after } = edge(recording, stem, bar, beat);
    landed.push(`${stem} on bar ${recording.first - takeStart + bar + 1}, beat ${beat}: ${ms} ms, ${(after - before).toFixed(1)} dB`);
    assert.ok(Math.abs(ms) <= 10, `${stem} changes ${ms} ms away from beat ${beat}`);
    assert.ok(change === 'off' ? after - before < -40 : change === 'on' ? after - before > 40 : Math.abs(after - before - change) < 1,
        `${stem} at beat ${beat} moves by ${(after - before).toFixed(1)} dB`);
}
const addCue = async ({ bar, beat, track, kind, hold }) => {
    await page.locator('[data-live-cue-bar]').fill(String(bar));
    await page.locator('[data-live-cue-beat]').fill(String(beat));
    await page.locator('[data-live-track]').selectOption(track);
    await page.locator('[data-live-move-kind]').selectOption(kind);
    await page.locator('[data-live-hold]').selectOption(String(hold));
};
/** Bars counted from the first bar of the take. */
const record = async (stems, first, bars) => {
    await page.waitForFunction(at => window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > at, first - 1.45, { timeout: 40_000, polling: 20 });
    takeStart = await page.evaluate(() => window.getLiveTakeOrigin());
    const recording = { ...await recordStems(page, stems, bars), bars };
    assert.equal(recording.first - takeStart, first - 1, 'The recording starts on the planned bar');
    return recording;
};

try {
    await page.goto(origin + '/?room=beat-moves-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    // Long steady tones: every change in level comes from the mixer.
    const tone = note => `note("${note}").s("sine").slow(4).attack(.005).gain(.5)`;
    await runScore(page, { drums: tone('a5'), bass: tone('e5'), melody: tone('c5') }, 120);
    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('16');
    await page.locator('[data-live-tail]').fill('0');
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();

    // The take panel: a cut on beat 4 for one beat, and a fader that drops at once on beat 2.5 and comes back two beats later.
    await addCue({ bar: 3, beat: 4, track: 'drums', kind: 'mute', hold: 1 });
    await page.locator('[data-live-add-mix-cue]').click();
    await addCue({ bar: 3, beat: 2.5, track: 'bass', kind: 'ramp', hold: 2 });
    for (const [field, value] of Object.entries({ from: 1, to: .25, 'ramp-bars': 0 })) await page.locator(`[data-live-${field}]`).fill(String(value));
    await page.locator('[data-live-add-mix-cue]').click();
    assert.deepEqual(await page.locator('[data-live-setlist-cue]').evaluateAll(rows => rows.map(row => row.innerText.replace(/\s+/g, ' ').replace(/ ✕$/, ''))), [
        'Bar 3, beat 2.5 bass to 0.25 for 2 beats bass to 0.25 for 2 beats',
        'Bar 3, beat 4 drums mute on for 1 beat drums mute on for 1 beat',
    ]);

    if (hosted) {
        await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'beat-moves-test', version: '1' } });
        const { requestId } = await tool('hosted_pair_request', { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 5, clientLabel: 'Beat test' });
        await page.locator(`[data-ide-pair-performer-toggle="${requestId}"]`).check({ timeout: 20_000 });
        await page.locator(`[data-ide-pair-approve="${requestId}"]`).click();
        assert.equal((await tool('hosted_pair_request', { requestId, waitMs: 8000 })).status, 'approved');
        await page.locator('[data-performer-banner]').waitFor({ timeout: 10_000 });
    }
    await recordStems(page, ['drums'], 1);
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    const moves = !hosted ? [] : [
        // "Mute drums on bar 7, beat 4, for one beat."
        { label: 'Drum cut', targetBar: 7, beat: 4, forBeats: 1, operations: [{ type: 'set_mute', trackId: 'drums', muted: true }] },
        { label: 'Bass dip', targetBar: 7, beat: 2.5, forBeats: 2, operations: [{ type: 'set_gain', trackId: 'bass', gain: .5 }] },
        { label: 'New melody', targetBar: 8, beat: 3, edits: [{ trackId: 'melody', source: 'note("c6*4").s("sine").clip(.5).gain(.5)' }] },
    ];
    const sent = [];
    for (const move of moves) sent.push(await tool('hosted_perform', move));

    const byHand = await record(['drums', 'bass'], 3, 2);
    lands(byHand, 'bass', 0, 2.5, -12.04);
    lands(byHand, 'bass', 0, 4.5, 12.04);
    lands(byHand, 'drums', 0, 4, 'off');
    lands(byHand, 'drums', 1, 1, 'on');
    assert.equal(await page.locator('button[aria-pressed="true"][aria-label*="mute" i]').count(), 0, 'No mute is left on');

    if (hosted) {
        const byAi = await record(['drums', 'bass', 'melody'], 7, 2);
        lands(byAi, 'bass', 0, 2.5, -6.02);
        lands(byAi, 'bass', 0, 4.5, 6.02);
        lands(byAi, 'drums', 0, 4, 'off');
        lands(byAi, 'drums', 1, 1, 'on');
        // The old note rings on, the new pattern starts on beat 3.
        const early = strengthOf(1046.5, byAi, 'melody', 1.5 - .02 / byAi.seconds), full = strengthOf(1046.5, byAi, 'melody', 1.5 + .03 / byAi.seconds);
        assert.ok(early < full / 20, `The new melody is already heard: ${early} of ${full}`);
        const start = Array.from({ length: 41 }, (_, i) => i - 20).find(ms => strengthOf(1046.5, byAi, 'melody', 1.5 + ms / 1000 / byAi.seconds) > full / 2);
        assert.ok(Math.abs(start) <= 10, `The new melody starts ${start} ms away from beat 3`);
        landed.push(`new melody on bar 8, beat 3: ${start} ms`);
        const { ledgerTail } = await tool('hosted_take_status');
        for (const [i, { label, targetBar, beat }] of moves.entries()) {
            const status = await tool('hosted_command_status', { requestId: sent[i].requestId });
            assert.deepEqual([status.status, status.actualBar], ['applied', targetBar], label);
            const entry = ledgerTail.find(item => item.label === label);
            assert.deepEqual([entry.bar, entry.beat, entry.seconds], [targetBar, beat, (targetBar - 1) * 2 + (beat - 1) / 2], label);
        }
        // As soon as possible, on a beat.
        const { takeId, bar } = await tool('hosted_take_status');
        const soon = await tool('hosted_perform', { label: 'Now', timing: { takeId, afterBar: bar, quantize: 'next_beat', forBeats: .5 }, operations: [{ type: 'set_solo', trackId: 'bass', solo: true }] });
        await tool('hosted_take_wait', { untilCueId: soon.requestId, timeoutMs: 8000 });
        const entry = (await tool('hosted_take_status')).ledgerTail.find(item => item.label === 'Now');
        assert.ok(entry && Number.isInteger(entry.beat ?? 1) && Number.isInteger(entry.seconds * 2), `On the next beat: ${JSON.stringify(entry)}`);
        landed.push(`next beat: bar ${entry.bar}, beat ${entry.beat ?? 1} (asked in bar ${bar})`);
    }
    assert.deepEqual(qa.collectConsoleErrors().filter(text => !/favicon|404/.test(text)), []);
    await page.locator('[data-live-stop]').click();
    console.log(`Moves on any beat: pass${hosted ? '' : ' (the official tool is off on this server)'}\n  ${landed.join('\n  ')}`);
} finally {
    await qa.close();
}
