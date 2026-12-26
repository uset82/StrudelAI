// The way back: in the middle of a broken mix one key brings the saved loop back on the next bar, score and mixer, and the
// set goes on at its next score as if nothing had happened. The official AI tool does the same on a server with
// AETHER_HOSTED_PAIRING=1 (a local dev server).
//   node tools/test-way-back-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { brightness, loudness, recordStems, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const hosted = (await (await fetch(origin + '/api/studio/capabilities')).json()).hostedPairing === 'enabled';
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
const score = stems => `stack(\n${Object.entries(stems).map(([stem, line]) => `  // ${stem.toUpperCase()}\n  ${line}`).join(',\n')}\n)`;
const safe = { drums: 's("bd*4").gain(.7)', bass: 'note("c2*4").s("sawtooth").lpf(900).clip(.9).gain(.4)', melody: 'note("c5 e5 g5 b5").s("triangle").clip(.9).gain(.4)' };
const broken = { drums: 's("bd*16").gain(1)', melody: 'note("[c5 cs5 d5 ds5]*4").s("sawtooth").clip(1).gain(.9)' };
const next = { ...safe, melody: 'note("a5*4").s("triangle").clip(.9).gain(.4)', voice: 'note("c4").s("sawtooth").lpf(1500).clip(1).gain(.4)' };

let session, calls = 0;
async function rpc(method, params) {
    const reply = await fetch(origin + '/api/studio/v1/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...session && { 'mcp-session-id': session } },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++calls, method, params }),
    });
    session = reply.headers.get('mcp-session-id') ?? session;
    const text = await reply.text(), { error, result } = JSON.parse(text.split(/\r?\n/).filter(line => line.startsWith('data:')).at(-1)?.slice(5) ?? text);
    if (error) throw Error(`${method}: ${error.message}`);
    return result;
}
async function tool(name, args = {}) {
    const { isError, structuredContent } = await rpc('tools/call', { name, arguments: args });
    assert.ok(!isError, `${name}: ${JSON.stringify(structuredContent)}`);
    return structuredContent;
}
const untilBar = at => page.waitForFunction(at => window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > at - 1, at, { timeout: 60_000, polling: 20 });
/** Whole bars of the take from `first` on. Bar numbers in the result are those of the take. */
async function record(first, bars, stems = ['drums', 'bass', 'melody', 'mix']) {
    await untilBar(first - .45);
    const start = await page.evaluate(() => window.getLiveTakeOrigin()), music = await recordStems(page, stems, bars);
    assert.equal(music.first - start, first - 1, 'The recording starts on the planned bar');
    return Object.assign((stem, n) => music.bar(stem, n - first), { rate: music.rate });
}
const describe = (music, n) => ['drums', 'bass', 'melody', 'mix'].map(stem => {
    const sound = music(stem, n), level = loudness(sound);
    return { stem, level, bright: level < -80 ? 0 : brightness(sound, music.rate) };
});
const text = sounds => sounds.map(({ stem, level, bright }) => `${stem} ${level.toFixed(1)} dB ${Math.round(bright)} Hz`).join(', ');
function assertSame(actual, expected, message) {
    actual.forEach(({ stem, level, bright }, i) => {
        assert.ok(Math.abs(level - expected[i].level) < .5 && Math.abs(bright - expected[i].bright) <= .05 * expected[i].bright + 5, `${message}: ${text([{ stem, level, bright }])}, expected ${text([expected[i]])}`);
    });
}
const cue = (id, bar, more) => ({ id, bar, label: id, ...more });
const move = (id, bar, track, control, from, to, bars = 0, more = {}) => cue(id, bar, { kind: 'ramp', track, control, from, to, bars, ...more });

try {
    // The set: a mess from bar 5 on, and a new score on bar 13 with a voice that wasn't there before.
    const cues = [
        cue('Broken', 5, { kind: 'score', source: score(broken) }),
        move('No bass left', 5, 'bass', 'low', 0, 0), move('Closing filter', 5, 'master', 'filter', 0, -.9, 6), move('Too loud', 5, 'drums', 'high', 2, 2),
        cue('Drums out', 9, { kind: 'gate', track: 'drums', control: 'mute', enabled: true }),
        move('Echo', 9, 'melody', 'echo', .5, .5),
        move('Voice rises', 10, 'voice', 'volume', .2, 1, 6),
        cue('Drums in', 11, { kind: 'gate', track: 'drums', control: 'mute', enabled: false }), move('Highs back', 11, 'drums', 'high', 1, 1),
        move('Bass back', 11, 'bass', 'low', 1, 1), move('Filter open', 11, 'master', 'filter', 0, 0),
        cue('Next', 13, { kind: 'score', source: score(next) }),
        move('Bass softer', 13, 'bass', 'volume', .5, .5),
    ];
    await page.goto(origin + '/?room=way-back-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await runScore(page, safe, 120);
    // Outside a take the key works as well.
    const at = async () => page.evaluate(() => Math.ceil(window.__strudelScheduler__.now()));
    const editor = page.locator('#strudel-code-editor');
    await editor.focus();
    await page.keyboard.press('Shift+F7');
    const oneBar = async () => { const music = await recordStems(page, ['drums', 'bass', 'melody', 'mix'], 1); return describe(Object.assign((stem, n) => music.bar(stem, n), { rate: music.rate }), 0); };
    const before = await oneBar();
    await runScore(page, broken);
    const lab = page.locator('[data-live-sound-lab]');
    await lab.locator('[data-lab-view="tone"]').click();
    await lab.locator('[data-lab-tone-channel]').selectOption('master');
    await lab.getByRole('button', { name: 'Cut the low of Master' }).click();
    await page.waitForFunction(from => window.__strudelScheduler__.now() > from + .3, await at(), { polling: 20 });
    await editor.focus();
    await page.keyboard.press('F7');
    const after = await oneBar();
    assertSame(after, before, 'Outside a take the loop comes back');
    assert.equal(await lab.locator('[data-shaped]').count(), 0, 'and the mixer with it');
    assert.match(await editor.inputValue(), /c5 e5 g5 b5/, 'and the editor shows it');
    notes.push('outside a take: ' + text(after));

    // In a take, with the setlist typed into the saved setlist of this room.
    const key = await page.evaluate(() => Object.keys(localStorage).find(name => /setlist/i.test(name)));
    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('24');
    await page.locator('[data-live-tail]').fill('0');
    const setlistKey = key ?? await page.evaluate(() => Object.keys(localStorage).find(name => /setlist/i.test(name)));
    assert.ok(setlistKey, 'The setlist is stored in the browser');
    await page.evaluate(([name, cues]) => localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name)), bars: 24, tailSeconds: 0, cues })), [setlistKey, cues]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await runScore(page, safe, 120);
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    assert.equal(await page.locator('[data-live-setlist-cue]').count(), cues.length);
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    const failed = await page.locator('[data-live-setlist-cue]').evaluateAll(rows => rows.map(row => row.innerText.replace(/\s+/g, ' ')).filter(row => /expired|not armed/i.test(row)));
    assert.deepEqual(failed, [], 'Every cue is armed, also the ramp of a voice that enters on bar 13');
    assert.match(await page.locator('[data-live-safe-loop]').innerText(), /start of the take/, 'A take always has a way back');
    if (hosted) {
        await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'way-back-test', version: '1' } });
        const { requestId } = await tool('hosted_pair_request', { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 5, clientLabel: 'Way back' });
        await page.locator(`[data-ide-pair-performer-toggle="${requestId}"]`).check({ timeout: 20_000 });
        await page.locator(`[data-ide-pair-approve="${requestId}"]`).click();
        assert.equal((await tool('hosted_pair_request', { requestId, waitMs: 8000 })).status, 'approved');
    }
    const music = await record(4, 4);
    // Bar 7 is still part of the mess. Now the key, while the editor has the focus.
    await untilBar(8.2);
    await editor.focus();
    await page.keyboard.press('F7');
    const back = await record(9, 4), onwards = await record(14, 4, ['bass', 'voice']);
    const good = describe(music, 4), mess = describe(music, 7), loop = [9, 10, 12].map(n => describe(back, n));
    notes.push('bar 4, before: ' + text(good), 'bar 7, broken: ' + text(mess), 'bar 9, after F7: ' + text(loop[0]));
    assert.ok(mess.find(({ stem }) => stem === 'bass').level < -80 && mess.find(({ stem }) => stem === 'melody').bright > 1.5 * good.find(({ stem }) => stem === 'melody').bright, 'It really was a mess');
    assertSame(good, before, 'A stem that leaves keeps its sound until its last note');
    loop.forEach((sounds, i) => assertSame(sounds, good, `The loop is back in bar ${[9, 10, 12][i]}`));

    // The set goes on at bar 13 with the mixer as it was planned.
    const [bass, voice] = ['bass', 'voice'].map(stem => [14, 15, 16, 17].map(n => loudness(onwards(stem, n))));
    notes.push(`bar 14 on, bass: ${bass.map(v => v.toFixed(1)).join(', ')} dB (planned ${(good[1].level - 6).toFixed(1)}); voice rising: ${voice.map(v => v.toFixed(1)).join(', ')} dB`);
    assert.ok(bass.every(v => Math.abs(v - good[1].level + 6.02) < .5), 'The new score comes with the fader move planned for its bar');
    // The voice's fader was planned to rise from .2 on bar 10 to 1 on bar 16. On bar 13 it joins in halfway up.
    const planned = n => { const levels = Array.from({ length: 50 }, (_, i) => Math.min(1, .2 + .8 * (n - 10 + (i + .5) / 50) / 6)); return 10 * Math.log10(levels.reduce((sum, v) => sum + v * v, 0) / 50); };
    assert.ok([14, 15].every((n, i) => Math.abs(voice[i] - voice[3] - planned(n)) < .6) && Math.abs(voice[2] - voice[3]) < .3, 'A ramp under way continues where it would have been');
    const ledger = await page.evaluate(() => Object.keys(localStorage).map(name => localStorage.getItem(name)).find(value => value?.includes('"ledger"') && value.includes('Back to the loop')));
    assert.ok(ledger, 'The take log tells it');

    if (hosted) {
        // The AI saves a moment, breaks the mix and goes back in one call.
        const { status } = await tool('hosted_command_status', { requestId: (await tool('hosted_take_control', { action: 'save_loop' })).requestId });
        assert.ok(['pending', 'scheduled', 'completed', 'applied'].includes(status), status);
        await page.locator('[data-live-safe-loop*="saved by the AI"]').waitFor({ timeout: 10_000 });
        await tool('hosted_perform', { label: 'Oops', timing: { takeId: (await tool('hosted_take_status')).takeId, afterBar: 17, quantize: 'next_bar' }, operations: [{ type: 'set_strip', trackId: 'master', control: 'filter', value: -1 }] }).catch(error => notes.push(String(error)));
        const { requestId } = await tool('hosted_take_control', { action: 'go_back' });
        let receipt;
        for (let i = 0; i < 24; i++) {
            receipt = await tool('hosted_command_status', { requestId });
            if (receipt.status === 'applied' || receipt.status === 'expired') break;
            await page.waitForTimeout(500);
        }
        assert.equal(receipt.status, 'applied', JSON.stringify(receipt));
        await page.waitForTimeout(2500);
        const { safeLoop, mix, ledgerTail } = await tool('hosted_take_status');
        notes.push(`official tool: back on bar ${receipt.actualBar}, loop from ${safeLoop.from}, strips away from rest: ${JSON.stringify(mix.tone ?? {})}`);
        assert.match(safeLoop.from, /bar \d+, saved by the AI/);
        assert.equal(mix.tone?.master, undefined, 'The filter is open again');
        assert.ok(ledgerTail.some(({ label }) => /Back to the loop/.test(label)));
    }
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    console.log(`Way back: pass${hosted ? '' : ' (the official tool is off on this server)'}\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
