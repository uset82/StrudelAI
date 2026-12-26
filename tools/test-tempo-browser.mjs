// Tempo changes inside a take: a glide from 128 to 174 BPM over 8 bars and a jump armed while the take runs. Every beat,
// mixer move, score change, echo and stutter has to be heard where the plan puts it. The official AI tool does the same on a
// server with AETHER_HOSTED_PAIRING=1 (a local dev server).
//   node tools/test-tempo-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { recordUntil, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const hosted = await isHosted(origin);
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
const score = stems => `stack(\n${Object.entries(stems).map(([stem, line]) => `  // ${stem.toUpperCase()}\n  ${line}`).join(',\n')}\n)`;

/** Seconds from the start of the take to a bar (1 is the first), added up in small steps from the tempo at each place. */
function secondsTo(bar, bpmAt) {
    const steps = Math.round((bar - 1) * 2000);
    let seconds = 0;
    for (let i = 0; i < steps; i++) seconds += 240 / bpmAt(1 + (i + .5) / 2000) / 2000;
    return seconds;
}
/** The moments at which a click begins, in seconds of the audio clock. */
function clicksOf(samples, { rate, from }) {
    const peak = samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0), found = [];
    for (let i = 0, quiet = Infinity; i < samples.length; i++) {
        if (Math.abs(samples[i]) < .2 * peak) { quiet++; continue; }
        if (quiet > .03 * rate) found.push(from + i / rate);
        quiet = 0;
    }
    return found;
}
/** How loud one pitch is in the 6 ms around a moment. */
function strength(hz, samples, { rate, from }, at, width = .006) {
    const size = Math.round(width * rate), first = Math.round((at - from) * rate - size / 2);
    let re = 0, im = 0;
    for (let i = 0; i < size; i++) {
        const v = (samples[first + i] ?? 0) * (.5 - .5 * Math.cos(2 * Math.PI * i / size)), angle = 2 * Math.PI * hz * i / rate;
        re += v * Math.cos(angle); im += v * Math.sin(angle);
    }
    return 4 * Math.hypot(re, im) / size;
}
/** Milliseconds between a planned moment and the one at which a tone crosses half its level. */
function switchAt(hz, samples, recording, at) {
    const level = ms => strength(hz, samples, recording, at + ms / 1000), before = level(-25), after = level(25), half = (before + after) / 2;
    assert.ok(Math.max(before, after) > 10 * Math.min(before, after), `Nothing changes ${at.toFixed(2)} s into the recording: ${before} and ${after}`);
    for (let ms = -25; ms < 25; ms += .5) if (before > after ? level(ms) < half : level(ms) > half) return ms;
}
const untilBar = at => page.waitForFunction(at => window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > at - 1, at, { timeout: 60_000, polling: 20 });
const ledgerOf = () => page.evaluate(() => Object.keys(localStorage).map(name => JSON.parse(/^\{.*"ledger"/s.test(localStorage.getItem(name)) ? localStorage.getItem(name) : 'null')).find(Boolean)?.ledger);
const worst = values => values.reduce((most, v) => Math.abs(v) > Math.abs(most) ? v : most, 0);
async function startTake(cues, bars) {
    // The setlist goes into the saved setlist of this room.
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill(String(bars));
    await page.locator('[data-live-tail]').fill('0');
    await page.evaluate(([bars, cues]) => {
        const name = Object.keys(localStorage).find(name => /setlist/i.test(name));
        localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name)), bars, tailSeconds: 0, cues }));
    }, [bars, cues]);
    await page.reload({ waitUntil: 'domcontentloaded' });
}
const begin = async () => {
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    return page.evaluate(() => window.getLiveTakeOrigin());
};
/** Plays the tones without the clicks, and leaves the whole score in the editor for the take: the first click is bar 1. */
async function rehearse(stems, bpm) {
    await runScore(page, { ...stems, drums: 's("~")' }, bpm);
    await page.locator('#strudel-code-editor').fill(score(stems));
}
/** Every click against the plan. */
function checkClicks(recording, bpmAt, first, last, perBar) {
    const heard = clicksOf(recording.stems.drums, recording), expected = [];
    for (let bar = first; bar <= last; bar++) for (let i = 0, n = perBar(bar); i < n; i++) expected.push(secondsTo(bar + i / n, bpmAt));
    const start = heard[0];
    const off = expected.map(at => (heard.reduce((best, now) => Math.abs(now - start - at) < Math.abs(best - start - at) ? now : best) - start - at) * 1000);
    return { start, off };
}

try {
    const click = n => `note("c6*${n}").s("square").attack(0).decay(.012).sustain(0).release(.01).gain(.6)`;
    const tone = note => `note("${note}").s("sine").attack(.005).gain(.5)`;
    const stems = { drums: click(4), bass: tone('e5'), melody: tone('a5'), fx: 'note("g6 ~ ~ ~").s("sine").attack(0).decay(.03).sustain(0).release(.01).gain(.8)' };
    const cue = (id, bar, more) => ({ id, bar, label: id, ...more });
    const cues = [
        cue('Melody down', 6, { kind: 'ramp', track: 'melody', from: 1, to: .25, bars: 4 }),
        cue('Bass cut in the glide', 9, { beat: 3, forBeats: 1, kind: 'gate', track: 'bass', control: 'mute', enabled: true }),
        cue('Eight clicks', 13, { kind: 'score', source: score({ ...stems, drums: click(8) }) }),
        cue('Stutter', 14, { beat: 3, forBeats: 1, kind: 'ramp', track: 'drums', control: 'stutter', from: .25, to: .25, bars: 0 }),
        cue('Echo', 15, { forBeats: 1, kind: 'ramp', track: 'fx', control: 'echo', from: 1, to: 1, bars: 0 }),
        cue('Bass cut at the end', 20, { beat: 2, forBeats: 1, kind: 'gate', track: 'bass', control: 'mute', enabled: true }),
    ];
    await page.goto(origin + '/?room=tempo-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await runScore(page, stems, 128);
    await startTake(cues, 20);
    await rehearse(stems, 128);

    // The glide is added through the panel.
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-cue-bar]').fill('5');
    await page.locator('[data-live-move-kind]').selectOption('tempo');
    assert.equal(await page.locator('[data-live-track]').count(), 0, 'A tempo change has no channel');
    assert.equal(await page.locator('[data-live-bpm]').inputValue(), '128');
    await page.locator('[data-live-bpm]').fill('174');
    await page.locator('[data-live-ramp-bars]').fill('8');
    await page.locator('[data-live-add-mix-cue]').click();
    assert.match((await page.locator('[data-live-setlist-cue]').first().innerText()).replace(/\s+/g, ' '), /Bar 5 Tempo to 174 BPM over 8 bars to 174 BPM \(8b\)/);

    const take = await begin();
    const recorded = recordUntil(page, ['drums', 'bass', 'melody', 'mix'], take + 19.9);
    // While the take runs: down to 100 BPM on bar 19. The bass cut on bar 20 is armed already and has to follow.
    await untilBar(14);
    assert.equal(await page.locator('[data-live-take-tempo]').getAttribute('data-live-take-tempo'), '174');
    assert.equal(await page.getByLabel('Live session tempo in beats per minute').inputValue(), '174');
    await page.locator('[data-live-grid]').selectOption('at_bar');
    await page.locator('[data-live-cue-bar]').fill('19');
    await page.locator('[data-live-move-kind]').selectOption('tempo');
    await page.locator('[data-live-bpm]').fill('100');
    await page.locator('[data-live-ramp-bars]').fill('0');
    await page.locator('[data-live-arm-mix]').click();
    const recording = await recorded, bpmAt = bar => bar < 5 ? 128 : bar < 13 ? 128 + 46 * (bar - 5) / 8 : bar < 19 ? 174 : 100;

    const { start, off } = checkClicks(recording, bpmAt, 1, 19, bar => bar < 13 ? 4 : 8);
    notes.push(`${off.length} clicks from bar 1 to 19: the worst is ${worst(off).toFixed(2)} ms off`);
    assert.ok(Math.abs(worst(off)) < 1.5, `A click is ${worst(off).toFixed(1)} ms off (number ${off.indexOf(worst(off))})`);
    const at = bar => start + secondsTo(bar, bpmAt), [bass, melody] = [659.26, 880];
    const cuts = [[9.5, 'off'], [9.75, 'on'], [20.25, 'off'], [20.5, 'on']].map(([bar, to]) => [bar, to, switchAt(bass, recording.stems.bass, recording, at(bar))]);
    notes.push('bass cuts: ' + cuts.map(([bar, to, ms]) => `${to} at bar ${bar}: ${ms} ms`).join(', '));
    assert.ok(cuts.every(([, , ms]) => Math.abs(ms) <= 6), 'A cut lands on its beat');
    // The fader reaches each quarter of its way in time: it starts on bar 6 and ends on bar 10.
    const level = when => strength(melody, recording.stems.melody, recording, when, .03), full = level(at(5.5));
    const fader = [0, .25, .5, .75, 1].map(share => level(at(6) + share * (at(10) - at(6)) + (share === 0 ? -.03 : share === 1 ? .03 : 0)) / full);
    notes.push('fader from bar 6 to 10: ' + fader.map(v => v.toFixed(3)).join(', '));
    assert.ok(fader.every((v, i) => Math.abs(v - (1 - .75 * i / 4)) < .02), 'The fader starts and ends on its bars');
    // Stutter: a quarter of a beat, so four clicks between beat 3 and beat 4 where the score has two.
    const clicks = clicksOf(recording.stems.drums, recording).filter(now => now > at(14.5) - .01 && now < at(14.75) - .01).map(now => (now - at(14.5)) * 1000);
    notes.push('stutter: ' + clicks.map(ms => ms.toFixed(1)).join(', ') + ' ms');
    assert.ok(clicks.length === 4 && clicks.every((ms, i) => Math.abs(ms - i * 60_000 / 174 / 4) < 2), 'The stutter repeats in the new tempo');
    // The echo comes back every three quarters of a beat.
    const echo = Array.from({ length: 501 }, (_, i) => i + 200).reduce((best, ms) => strength(1567.98, recording.stems.mix, recording, at(15) + ms / 1000) > best[1] && ms < 330 ? [ms, strength(1567.98, recording.stems.mix, recording, at(15) + ms / 1000)] : best, [0, 0])[0];
    const direct = Array.from({ length: 41 }, (_, i) => i - 5).reduce((best, ms) => strength(1567.98, recording.stems.mix, recording, at(15) + ms / 1000) > best[1] ? [ms, strength(1567.98, recording.stems.mix, recording, at(15) + ms / 1000)] : best, [0, 0])[0];
    notes.push(`echo: ${echo - direct} ms after the note (¾ beat is ${(45_000 / 174).toFixed(1)} ms)`);
    assert.ok(Math.abs(echo - direct - 45_000 / 174) <= 3, 'The echo follows the tempo');

    await page.locator('[data-live-take="ended"]').waitFor({ timeout: 10_000 });
    const ledger = await ledgerOf(), planned = { 'Tempo to 174 BPM over 8 bars': 5, 'Bass cut in the glide': 9.5, 'Eight clicks': 13, 'Tempo to 100 BPM': 19 };
    for (const [label, bar] of Object.entries(planned)) {
        const entry = ledger.find(item => item.label === label) ?? ledger.find(item => item.bar === Math.floor(bar) && item.plannedBar === item.bar);
        assert.ok(entry && !entry.lateMs && Math.abs(entry.seconds - secondsTo(bar, bpmAt)) < .002, `${label}: ${JSON.stringify(entry && { ...entry, changes: undefined })}, planned ${secondsTo(bar, bpmAt)}`);
    }
    notes.push(`log: ${ledger.length} entries, all on their bar`);
    assert.equal(await page.getByLabel('Live session tempo in beats per minute').inputValue(), '128', 'After the take the tempo is the one it began with');

    if (hosted) {
        await startTake([], 12);
        await rehearse(stems, 150);
        const { tool, outcome } = await pairPerformer(page, origin, 'Tempo test'), take = await begin();
        const recorded = recordUntil(page, ['drums'], take + 11.9);
        const sent = [
            await tool('hosted_perform', { targetBar: 5, bpm: 90 }),
            await tool('hosted_perform', { label: 'Faster', targetBar: 7, bpm: 180, bpmBars: 2 }),
        ];
        const receipts = [await outcome(sent[0].requestId)], slow = await tool('hosted_take_status');
        receipts.push(await outcome(sent[1].requestId));
        assert.deepEqual(receipts.map(({ status, actualBar }) => [status, actualBar]), [['applied', 5], ['applied', 7]]);
        const recording = await recorded, bpmAt = bar => bar < 5 ? 150 : bar < 7 ? 90 : bar < 9 ? 90 + 90 * (bar - 7) / 2 : 180;
        const { off } = checkClicks(recording, bpmAt, 1, 11, () => 4);
        notes.push(`official tool: ${off.length} clicks, the worst ${worst(off).toFixed(2)} ms off; status in bar ${slow.bar}: ${slow.bpm} BPM`);
        assert.ok(Math.abs(worst(off)) < 1.5, `A click is ${worst(off).toFixed(1)} ms off (number ${off.indexOf(worst(off))})`);
        assert.ok(slow.bar >= 5 && slow.bar < 7 ? slow.bpm === 90 : slow.bpm > 90, 'The status tells the tempo of the moment');

        // A whole set for the next take: approving it sets the opening tempo and adds its tempo cue.
        await page.locator('[data-live-take="ended"]').waitFor({ timeout: 30_000 });
        while ((await tool('hosted_take_status')).state === 'running') await page.waitForTimeout(200);
        const { requestId } = await tool('hosted_setlist_propose', { plan: { version: 1, name: 'Up', bpm: 100, endBar: 12, cues: [
            { id: 'up', bar: 5, kind: 'tempo', label: 'Up to 140', bpm: 140, durationBars: 4 },
        ] } });
        await page.locator(`[data-setlist-review="${requestId}"] [data-setlist-approve]`).click({ timeout: 20_000 });
        await page.locator('[data-live-setlist-cue]').first().waitFor();
        const cues = await page.locator('[data-live-setlist-cue]').allInnerTexts(), opening = await page.getByLabel('Live session tempo in beats per minute').inputValue();
        notes.push(`an approved AI set: ${opening} BPM, then ${cues.map(text => text.replace(/\s+/g, ' ')).join(' | ')}`);
        assert.equal(opening, '100');
        assert.ok(cues.length === 1 && /Bar 5\b.*to 140 BPM \(4b\)/s.test(cues[0]), cues.join());
    }
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    console.log(`Tempo changes in a take: pass${hosted ? '' : ' (the official tool is off on this server)'}\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
