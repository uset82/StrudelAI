// The channel strips on real music: a bass swap by EQ, a filter build and a one-beat echo throw run from a setlist, every
// stem that isn't touched stays as it was, and the controls on screen do the same by hand. Moves of the official AI tool
// are tested on a server with AETHER_HOSTED_PAIRING=1 (a local dev server).
//   node tools/test-channel-strips-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { loudness, recordStems, runScore, spectrum } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const hosted = (await (await fetch(origin + '/api/studio/capabilities')).json()).hostedPairing === 'enabled';
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const notes = [];
const db = power => 10 * Math.log10(power + 1e-12);
/** Loudness between two frequencies, in dB. */
const band = (samples, rate, low, high) => {
    const { hz, power } = spectrum(samples, rate);
    let sum = 0;
    for (let k = Math.ceil(low / hz); k <= high / hz; k++) sum += power[k];
    return db(sum / samples.length ** 2);
};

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
const addCue = async ({ bar, beat = 1, track, control, from, to, bars, slice, hold = 0 }) => {
    await page.locator('[data-live-cue-bar]').fill(String(bar));
    await page.locator('[data-live-cue-beat]').fill(String(beat));
    await page.locator('[data-live-track]').selectOption(track);
    await page.locator('[data-live-move-kind]').selectOption(control);
    for (const [field, value] of Object.entries({ from, to, 'ramp-bars': bars })) if (value !== undefined) await page.locator(`[data-live-${field}]`).fill(String(value));
    if (slice !== undefined) await page.locator('[data-live-slice]').selectOption(String(slice));
    await page.locator('[data-live-hold]').selectOption(String(hold));
    await page.locator('[data-live-add-mix-cue]').click();
};
/** What reaches the speakers, before the limiter, beside the stems. */
const record = async (stems, first, bars) => {
    await page.waitForFunction(at => window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > at, first - 1.45, { timeout: 60_000, polling: 20 });
    const start = await page.evaluate(() => window.getLiveTakeOrigin());
    const recording = await recordStems(page, stems, bars);
    assert.equal(recording.first - start, first - 1, 'The recording starts on the planned bar');
    return recording;
};

try {
    await page.goto(origin + '/?room=channel-strips-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await runScore(page, {
        // Hits on every beat, a bass that is all low and some mid, and a lead that stops after beat 3.
        drums: 's("bd*4").gain(.8)',
        bass: 'note("c2*4").s("sawtooth").lpf(1200).clip(.95).gain(.4)',
        melody: 'note("[c5 e5 g5 ~]").s("triangle").clip(.9).gain(.5)',
        voice: 'note("c4").s("sawtooth").clip(1).gain(.25)',
    }, 120);
    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('24');
    await page.locator('[data-live-tail]').fill('0');
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();

    // The bass gives up its low end on bar 5 and gets it back on bar 7.
    await addCue({ bar: 5, track: 'bass', control: 'low', from: 1, to: 0, bars: 0 });
    await addCue({ bar: 7, track: 'bass', control: 'low', from: 0, to: 1, bars: 0 });
    // The lead is darkened at once and opens over four bars.
    await addCue({ bar: 5, track: 'voice', control: 'filter', from: -.9, to: 0, bars: 4 });
    // The last beat of bar 6 goes into the echo.
    await addCue({ bar: 6, beat: 3, track: 'melody', control: 'echo', from: 0, to: 1, bars: 0, hold: 1 });
    // The drums stutter through the last beat of bar 8.
    await addCue({ bar: 8, beat: 4, track: 'drums', control: 'stutter', slice: .25, hold: 1 });
    // The whole mix loses its low end for the last two beats of bar 9.
    await addCue({ bar: 9, beat: 3, track: 'master', control: 'low', from: 1, to: 0, bars: 0, hold: 2 });
    notes.push('setlist: ' + (await page.locator('[data-live-setlist-cue]').evaluateAll(rows => rows.map(row => row.innerText.split('\n')[0].trim()))).join(' | '));

    // A second recorder on the sum of everything, before the limiter, listens to the echo and the master.
    await recordStems(page, ['drums'], 1);
    await page.evaluate(() => {
        const output = window.getStudioAudioOutput(), node = new AudioWorkletNode(output.context, 'qa-recorder'), blocks = window.qaMaster = [];
        node.port.onmessage = ({ data }) => blocks.push(data);
        output.connect(node);
    });
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    if (hosted) {
        await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'channel-strips-test', version: '1' } });
        const { requestId } = await tool('hosted_pair_request', { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 5, clientLabel: 'Strip test' });
        await page.locator(`[data-ide-pair-performer-toggle="${requestId}"]`).check({ timeout: 20_000 });
        await page.locator(`[data-ide-pair-approve="${requestId}"]`).click();
        assert.equal((await tool('hosted_pair_request', { requestId, waitMs: 8000 })).status, 'approved');
    }
    const takeStart = await page.evaluate(() => window.getLiveTakeOrigin());
    const music = await record(['drums', 'bass', 'melody', 'voice'], 4, 7);
    const bar = (stem, n, from = 0, share = 1) => music.bar(stem, n - 4, 1).subarray(Math.round(from * music.seconds * music.rate), Math.round((from + share) * music.seconds * music.rate));

    // The sum, cut into bars of the take on the same clock.
    const sumBar = async (first, bars) => {
        const packed = await page.evaluate(async ([cycle, bars]) => {
            const scheduler = window.__strudelScheduler__, { context } = window.getStudioAudioOutput(), marks = [];
            for (let i = 0; i < 12; i++) { marks.push([context.currentTime, scheduler.now()]); await new Promise(resolve => setTimeout(resolve, 25)); }
            const [time, at] = [0, 1].map(k => marks.reduce((sum, mark) => sum + mark[k], 0) / marks.length), seconds = 1 / scheduler.cps;
            const start = time + (cycle - at) * seconds + .0495, rate = context.sampleRate, samples = new Float32Array(Math.round(bars * seconds * rate));
            for (const [t, block] of window.qaMaster) {
                const from = Math.round((t - start) * rate);
                if (from > -128 && from < samples.length) block.forEach((v, i) => { if (samples[from + i] !== undefined) samples[from + i] = v; });
            }
            const bytes = new Uint8Array(samples.buffer);
            let text = '';
            for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
            return btoa(text);
        }, [takeStart + first - 1, bars]);
        const raw = Buffer.from(packed, 'base64');
        return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    };
    const { rate, seconds } = music;

    // 1. Bass swap: the low end is gone in bars 5 and 6 and back in bar 7. The mids stay.
    const lows = [4, 5, 6, 7].map(n => band(bar('bass', n), rate, 30, 90)), mids = [4, 5, 6, 7].map(n => band(bar('bass', n), rate, 500, 1200));
    notes.push(`bass 30-90 Hz, bars 4 to 7: ${lows.map(v => v.toFixed(1)).join(', ')} dB; 500-1200 Hz: ${mids.map(v => v.toFixed(1)).join(', ')} dB`);
    assert.ok(lows[1] < lows[0] - 30 && lows[2] < lows[0] - 30 && Math.abs(lows[3] - lows[0]) < .5, 'the low end leaves on bar 5 and returns on bar 7');
    assert.ok(mids.every(v => Math.abs(v - mids[0]) < 1), 'the mids of the bass stay');
    // 2. Filter build: the highs come back bar by bar.
    const highs = [4, 5, 6, 7, 8, 9].map(n => band(bar('voice', n), rate, 2000, 8000));
    notes.push(`filter build 2-8 kHz, bars 4 to 9: ${highs.map(v => v.toFixed(1)).join(', ')} dB`);
    assert.ok(highs[1] < highs[0] - 25 && highs[2] > highs[1] + 3 && highs[3] > highs[2] + 3 && Math.abs(highs[5] - highs[0]) < 1, 'the filter opens over four bars');
    // 3. Echo throw: the melody rests on beat 4. In bar 6 that rest is full of echo, in bar 5 it is empty.
    const beat4 = async n => band((await sumBar(n, 1)).subarray(Math.round(.76 * seconds * rate), Math.round(.99 * seconds * rate)), rate, 760, 810);
    const dry = await beat4(5), wet = await beat4(6);
    notes.push(`g5 in the rest after it: ${dry.toFixed(1)} dB without, ${wet.toFixed(1)} dB with the echo throw`);
    assert.ok(wet > dry + 15, 'the thrown beat rings on in the rest');
    // 4. Stutter: four copies of the first quarter of the beat, on the grid.
    const roll = bar('drums', 8, .75, .25), quarter = Math.round(roll.length / 4), hit = k => loudness(roll.subarray(k * quarter, k * quarter + Math.round(.02 * rate)));
    const plain = loudness(bar('drums', 7, .75 + 1 / 16, .02 / seconds));
    notes.push(`drum hits in the stuttered beat: ${[0, 1, 2, 3].map(k => hit(k).toFixed(1)).join(', ')} dB (the same place without it: ${plain.toFixed(1)} dB)`);
    assert.ok([1, 2, 3].every(k => Math.abs(hit(k) - hit(0)) < 1.5) && hit(1) > plain + 6, 'the first slice repeats three times');
    assert.ok(Math.abs(loudness(bar('drums', 9)) - loudness(bar('drums', 7))) < .3, 'the drums play on as before');
    // 5. Master: the whole mix loses its low end for two beats.
    const nine = await sumBar(9, 1), half = nine.length >> 1;
    const full = band(nine.subarray(0, half), rate, 30, 90), cut = band(nine.subarray(half), rate, 30, 90);
    notes.push(`the mix at 30-90 Hz in bar 9: ${full.toFixed(1)} dB, then ${cut.toFixed(1)} dB for two beats`);
    assert.ok(cut < full - 25, 'the master cuts the low end of everything');

    if (hosted) {
        // The same moves through the official tool, and what the studio reports back.
        const { takeId } = await tool('hosted_take_status');
        const sent = [
            await tool('hosted_perform', { label: 'Bass out', targetBar: 14, operations: [{ type: 'set_strip', trackId: 'bass', control: 'low', value: 0 }] }),
            await tool('hosted_perform', { label: 'Build', targetBar: 14, operations: [{ type: 'set_strip', trackId: 'master', control: 'filter', from: -.8, value: 0, durationBars: 2 }] }),
        ];
        const byAi = await record(['bass'], 13, 3), low = [0, 1, 2].map(n => band(byAi.bar('bass', n), rate, 30, 90));
        notes.push(`official tool, bass 30-90 Hz in bars 13 to 15: ${low.map(v => v.toFixed(1)).join(', ')} dB`);
        assert.ok(low[1] < low[0] - 30 && low[2] < low[0] - 30, 'hosted_perform cuts the low end on bar 14');
        for (const { requestId } of sent) assert.equal((await tool('hosted_command_status', { requestId })).status, 'applied');
        await page.waitForTimeout(2500);
        const { mix } = await tool('hosted_take_status');
        notes.push('reported to the assistant: ' + JSON.stringify(mix.tone));
        assert.deepEqual(mix.tone, { bass: { low: 0 } }, 'the studio lists what is away from rest');
        const refused = await rpc('tools/call', { name: 'hosted_perform', arguments: { label: 'No', timing: { takeId, afterBar: 16, quantize: 'next_bar' }, operations: [{ type: 'set_strip', trackId: 'bass', control: 'stutter', value: .3 }] } });
        assert.ok(refused.isError, 'a slice that does not exist is refused');
    }
    await page.locator('[data-live-stop]').click();
    const confirm = page.locator('[data-live-confirm-stop]');
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await page.locator('[data-live-take="ended"]').waitFor({ timeout: 20_000 });

    // By hand, on screen: after the take every control is back where it was.
    const lab = page.locator('[data-live-sound-lab]');
    assert.equal(await lab.locator('[data-shaped]').count(), 0, 'the mixer is reset after the take');
    await page.locator('[data-code-run-mix]').click();
    await lab.locator('[data-lab-view="tone"]').click();
    await lab.locator('[data-lab-tone-channel]').selectOption('bass');
    const before = band((await recordStems(page, ['bass'], 1)).bar('bass', 0), rate, 30, 90);
    await lab.getByRole('button', { name: 'Cut the low of Bass' }).click();
    const byHand = band((await recordStems(page, ['bass'], 1)).bar('bass', 0), rate, 30, 90);
    notes.push(`by hand, bass 30-90 Hz: ${before.toFixed(1)} dB, then ${byHand.toFixed(1)} dB`);
    assert.ok(byHand < before - 30, 'the Cut key takes the low end out');
    await lab.getByRole('button', { name: 'Cut the low of Bass' }).click();
    await lab.locator('[data-lab-tone-channel]').selectOption('drums');
    await lab.getByRole('button', { name: 'Repeat ½ beat of Drums' }).click();
    const twice = await recordStems(page, ['drums'], 1), eighth = twice.bar('drums', 0).length / 8;
    const hits = Array.from({ length: 8 }, (_, k) => loudness(twice.bar('drums', 0).subarray(Math.round(k * eighth), Math.round(k * eighth + .02 * rate))));
    notes.push(`stutter by hand, every half beat: ${hits.map(v => v.toFixed(0)).join(', ')} dB`);
    assert.ok(Math.max(...hits) - Math.min(...hits) < 3, 'a stutter by hand starts on the grid and keeps going');
    await lab.getByRole('button', { name: 'Repeat ½ beat of Drums' }).click();
    assert.deepEqual(qa.collectConsoleErrors().filter(text => !/favicon|404/.test(text)), []);
    console.log(`Channel strips: pass${hosted ? '' : ' (the official tool is off on this server)'}\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
