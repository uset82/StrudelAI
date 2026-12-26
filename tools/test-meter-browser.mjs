// Bars that don't have four beats: a waltz, a 7/8 groove and a shuffle are measured in the sound, a waltz is recorded as
// a take, and its bars, beats and length are right.
//   node tools/test-meter-browser.mjs http://127.0.0.1:3163 [folder for photos]
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { recordStems, recordWhile } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), photos = process.argv[3];
const click = notes => `note("${notes}").s("square").attack(0).decay(.012).sustain(0).release(.01).gain(.6)`;
const score = (drums, header = '') => `${header}stack(\n  // DRUMS\n  ${drums}\n)`;
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [], editor = page.locator('#strudel-code-editor'), meter = page.getByLabel('Meter', { exact: true }), tempo = page.getByLabel('Live session tempo in beats per minute');
/** Runs the code at a tempo, from silence or over what plays. */
async function run(code, bpm) {
    await editor.fill(code);
    await tempo.fill(String(bpm));
    await tempo.press('Enter');
    const before = await page.evaluate(() => (window.qaPattern = window.__strudelScheduler__?.pattern) && 1);
    await page.locator('[data-code-run-mix]').click();
    await page.waitForFunction(before => { const { pattern, started } = window.__strudelScheduler__ ?? {}; return started && pattern && (!before || pattern !== window.qaPattern); }, before, { timeout: 60_000 });
}
/** Where the clicks of a bar begin, in seconds. */
function clicks(samples, rate) {
    const top = samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0), found = [];
    for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > top * .3) { found.push(i / rate); i += Math.round(rate * .05); }
    return found;
}
/** Two bars must last as long as they should, with their clicks at these places, given in quarter notes. */
async function measure(name, bpm, quarters, places) {
    const music = await recordStems(page, ['drums'], 2), quarter = 60 / bpm;
    let worst = Math.abs(music.seconds - quarters * quarter) * 1000;
    for (const n of [0, 1]) {
        const found = clicks(music.bar('drums', n), music.rate).filter(at => at < music.seconds - .02);
        assert.equal(found.length, places.length, `${name}, bar ${n}: clicks at ${found.map(at => (at / quarter).toFixed(2))} quarters`);
        found.forEach((at, i) => { worst = Math.max(worst, Math.abs(at - places[i] * quarter) * 1000); });
    }
    assert.ok(worst < 4, `${name}: ${worst.toFixed(1)} ms off`);
    notes.push(`${name} at ${bpm} BPM: a bar lasts ${music.seconds.toFixed(3)} s, every hit within ${worst.toFixed(1)} ms`);
}
try {
    await page.goto(origin + '/?room=meter-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await editor.waitFor();
    await run(score(click('c5*8') + '.swingBy(1/3, 4)'), 120);
    await measure('Shuffle', 120, 4, [0, 2 / 3, 1, 5 / 3, 2, 8 / 3, 3, 11 / 3]);
    // The menu writes the line.
    await editor.fill(score(click('c6 c5 c5')));
    assert.equal(await meter.inputValue(), '4/4');
    await meter.selectOption('3/4');
    const waltz = await editor.inputValue();
    assert.equal(waltz, score(click('c6 c5 c5'), '// METER 3/4\n'));
    if (photos) await page.screenshot({ path: `${photos}/meter-1440.png` });
    await run(waltz, 180);
    await measure('Waltz', 180, 3, [0, 1, 2]);
    const seven = score(click('c6 c5 c5 c6 c5 c6 c5'), '// METER 7/8\n');
    await run(seven, 150);
    await measure('7/8', 150, 3.5, [0, .5, 1, 1.5, 2, 2.5, 3]);
    await page.locator('[data-code-stop]').click();
    await run(seven, 100);
    await measure('7/8 from silence', 100, 3.5, [0, .5, 1, 1.5, 2, 2.5, 3]);
    // Four bars of waltz as a take. The drums are cut on the last beat of bar 3.
    await page.locator('[data-code-stop]').click();
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill('4');
    await page.locator('[data-live-tail]').fill('0');
    await page.evaluate(() => {
        const name = Object.keys(localStorage).find(name => /setlist/i.test(name));
        localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name)), bars: 4, tailSeconds: 0,
            cues: [{ id: 'cut', bar: 3, beat: 3, forBeats: 1, label: 'Cut', kind: 'gate', track: 'drums', control: 'mute', enabled: true }] }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await editor.waitFor();
    await run(waltz, 180);
    if (!await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();
    assert.match(await page.locator('[data-live-take-tempo]').innerText(), /180 BPM in 3\/4/);
    assert.equal(await page.locator('[data-live-cue-beat]').first().getAttribute('max'), '3.75');
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    await editor.fill(seven);
    await page.locator('[data-code-run-mix]').click();
    await page.getByText('This take counts in 3/4. Change the meter after the take.').first().waitFor({ timeout: 5000 });
    await page.locator('[data-live-take="ended"]').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const take = await page.evaluate(async () => {
        const done = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const db = await done(indexedDB.open('strudelai-recorded-takes', 1)), files = [...db.objectStoreNames].find(name => db.transaction(name).objectStore(name).keyPath === null);
        const all = await done(db.transaction(files).objectStore(files).getAll()), { audio, log } = all.at(-1);
        const sound = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await audio.arrayBuffer());
        // The file begins a moment before bar 1 and says where bar 1 is.
        return { rate: sound.sampleRate, barOne: log.start.downbeatOffsetSeconds, seconds: sound.duration - log.start.downbeatOffsetSeconds, samples: [...sound.getChannelData(0)].map(v => Math.round(v * 1e4) / 1e4) };
    });
    const beats = clicks(take.samples, take.rate).map(at => (at - take.barOne) * 3).filter(beat => beat > -.2);
    notes.push(`recorded waltz: ${take.seconds.toFixed(3)} s for 4 bars, clicks on beats ${beats.map(beat => (beat + 1).toFixed(2)).join(' ')}`);
    assert.ok(Math.abs(take.seconds - 4) < .12, 'Four bars of three beats at 180 BPM are 4 seconds');
    assert.ok(beats.every(beat => Math.abs(beat - Math.round(beat)) < .05), 'On the beat');
    assert.deepEqual(beats.map(beat => Math.abs(Math.round(beat))), [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11], 'Every beat but the last one of bar 3');

    if (await isHosted(origin)) {
        const { tool, outcome } = await pairPerformer(page, origin, 'Meter');
        await run(waltz, 180);
        // The studio reports its state every second or so.
        const told = async meter => {
            for (let i = 0; i < 8 && (await tool('hosted_take_status')).meter !== meter; i++) await page.waitForTimeout(700);
            assert.equal((await tool('hosted_take_status')).meter, meter);
        };
        await told('3/4');
        /** The AI's score follows on its bar line: the old clicks, then the new ones, with none missing, none late and none left over. */
        const perform = async (label, command, before, after) => {
            const { rate, stems } = await recordWhile(page, ['drums'], async () => {
                const receipt = await outcome((await tool('hosted_perform', { label, ...command })).requestId);
                assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
                await page.waitForTimeout(2500 + 8000 * after);
            });
            const at = clicks(stems.drums, rate), gaps = at.slice(1).map((time, i) => time - at[i]), change = gaps.findIndex(gap => Math.abs(gap - after) < .004);
            const off = Math.max(...gaps.map((gap, i) => Math.abs(gap - (i < change ? before : after)))) * 1000;
            assert.ok(change > 0 && gaps.length - change > 5 && off < 4, `${label}: seconds between the clicks ${gaps.map(gap => gap.toFixed(3)).join(' ')}`);
            notes.push(`${label}: ${change} beats in the old tempo, ${gaps.length - change} in the new one, every one within ${off.toFixed(1)} ms`);
        };
        await perform('An AI goes to 5/4 at 120 BPM', { source: score(click('c6 c5 c5 c6 c5'), '// METER 5/4\n'), bpm: 120 }, 1 / 3, .5);
        await told('5/4');
        await measure('Its 5/4', 120, 5, [0, 1, 2, 3, 4]);
        // It can go on: outside a take, too, one new score per bar is allowed.
        await perform('The AI slows down to 100 BPM in 4/4', { source: score(click('c6 c5 c5 c5')), bpm: 100 }, .5, .6);
        await told(undefined);
    }
    // The rest of the studio stays in 4/4.
    await page.locator('[data-code-stop]').click();
    await run(score(click('c6*4')), 120);
    await measure('4/4 again', 120, 4, [0, 1, 2, 3]);
    await editor.fill(score(click('c6'), '// METER 3/9\n'));
    await page.locator('[data-code-run-mix]').click();
    await page.getByText('Write the meter as // METER 3/4').first().waitFor({ timeout: 5000 });
    // On a phone the menu is big enough for a thumb.
    await editor.fill(waltz);
    await page.setViewportSize({ width: 390, height: 844 });
    if (await page.locator('[data-live-start]').isVisible()) await page.locator('[data-live-summary]').click();
    await meter.scrollIntoViewIfNeeded();
    const { width, height } = await meter.boundingBox();
    assert.ok(width >= 44 && height >= 44, `The meter menu is ${width} × ${height} px`);
    if (photos) await page.screenshot({ path: `${photos}/meter-390.png` });
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404|METER|This take counts/.test(line)), []);
    console.log(`Meter: pass\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
