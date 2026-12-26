// The musician's own sounds in Code: a loop dropped on the editor plays in time at three tempos, is still there after a
// reload, and can be removed. A file that isn't a sound is refused.
//   node tools/test-own-sounds-browser.mjs http://127.0.0.1:3163 [folder for photos]
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { recordStems, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), photos = process.argv[3];
/** Two bars at 120 BPM with a click of 8 ms on every beat, as a WAV file. */
function clickLoop() {
    const rate = 44_100, wav = Buffer.alloc(44 + rate * 4 * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    for (let beat = 0; beat < 8; beat++) for (let i = 0; i < .008 * rate; i++) wav.writeInt16LE(Math.round(26_000 * Math.sin(2 * Math.PI * 1500 * i / rate)), 44 + 2 * (beat * rate / 2 + i));
    return wav.toString('base64');
}
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
const drop = (name, type, data) => page.evaluate(([name, type, data]) => {
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type }));
    document.querySelector('#strudel-code-editor').dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
}, [name, type, data]);
const own = page.locator('[data-own-sound="my_click_loop"]'), note = page.locator('[data-own-note]');
/** Where the clicks of a bar fall, in beats from its first one. */
function clicks(bar) {
    const top = bar.reduce((most, v) => Math.max(most, Math.abs(v)), 0), found = [];
    for (let i = 0; i < bar.length; i++) if (Math.abs(bar[i]) > top * .3) { found.push(4 * i / bar.length); i += Math.round(bar.length / 16); }
    return { top, found };
}
async function inTime(bpm) {
    // A loop that already sounds takes on a new tempo when it starts again, so every tempo begins from silence.
    const stop = page.locator('[data-code-stop]');
    if (await stop.isEnabled()) await stop.click();
    await runScore(page, { drums: 's("my_click_loop").loopAt(2)' }, bpm);
    const music = await recordStems(page, ['drums'], 2);
    let worst = 0;
    for (const n of [0, 1]) {
        const { top, found } = clicks(music.bar('drums', n));
        assert.ok(top > .1, `${bpm} BPM: the loop is heard`);
        // A click a hair before the bar line belongs to the next bar.
        const beats = found.filter(beat => beat < 3.9);
        assert.equal(beats.length, 4, `${bpm} BPM, bar ${n}: clicks at ${found.map(v => v.toFixed(2))}`);
        beats.forEach((beat, i) => { worst = Math.max(worst, Math.abs(beat - i) * 60_000 / bpm); });
    }
    assert.ok(worst < 6, `${bpm} BPM: ${worst.toFixed(1)} ms off`);
    notes.push(`${bpm} BPM: every click within ${worst.toFixed(1)} ms of its beat`);
}
try {
    await page.addInitScript(() => {
        window.qaContexts = 0;
        window.AudioContext = class extends window.AudioContext { constructor(...options) { super(...options); window.qaContexts++; } };
    });
    await page.goto(origin + '/?room=own-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await page.locator('#strudel-code-editor').waitFor();
    await drop('Click Loop.wav', 'audio/wav', clickLoop());
    await own.waitFor({ timeout: 15_000 });
    notes.push(await note.innerText());
    assert.match(await note.innerText(), /^my_click_loop is ready\. Loop of 2 bars, 4\.0 s\.$/);
    await drop('notes.txt', 'text/plain', Buffer.from('no sound').toString('base64'));
    await page.locator('[data-own-note][role="alert"]').waitFor();
    assert.match(await note.innerText(), /notes\.txt is not a sound/);
    if (photos) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: `${photos}/own-1440.png` });
    }
    const search = page.getByRole('searchbox', { name: 'Search by name, type or mood' });
    await search.fill('violin');
    assert.equal(await own.count(), 0, 'A search leaves out own sounds with another name');
    await search.fill('click');
    assert.equal(await own.count(), 1);
    await page.getByRole('button', { name: 'Close sounds' }).click();
    assert.equal(await page.evaluate(() => window.qaContexts), 0, 'Adding a sound starts no audio');
    for (const bpm of [120, 92, 140]) await inTime(bpm);
    // Cut into eighths and played backwards, it is still the same sound.
    await runScore(page, { drums: 's("my_click_loop").loopAt(2).chop(8).rev()' });
    assert.ok(clicks((await recordStems(page, ['drums'], 1)).bar('drums', 0)).top > .1, 'chopped');

    if (await isHosted(origin)) {
        const { tool, outcome } = await pairPerformer(page, origin, 'Own sounds');
        const { ownSounds } = await tool('hosted_take_status');
        assert.deepEqual(ownSounds, [{ name: 'my_click_loop', seconds: 4, bars: 2 }]);
        const play = async (label, source) => outcome((await tool('hosted_perform', { label, edits: [{ trackId: 'melody', source }] })).requestId);
        const wrong = await play('A sound nobody added', 's("my_choir").loopAt(2)'), right = await play('The loop, higher', 's("my_click_loop").loopAt(1).gain(.3)');
        assert.deepEqual([wrong.status, right.status], ['expired', 'completed'], JSON.stringify([wrong, right]));
        assert.match(wrong.reason, /^Held back: .*my_choir/);
        notes.push(`an AI sees ${ownSounds[0].name} and plays it; "${wrong.reason}"`);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#strudel-code-editor').waitFor();
    assert.equal(await page.evaluate(() => window.qaContexts), 0, 'Bringing sounds back starts no audio');
    await inTime(110);
    assert.equal(await page.locator('[data-missing-sound]').count(), 0);
    notes.push('still there after a reload');
    if (photos) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('[data-code-sounds]').click();
        await own.waitFor();
        await page.screenshot({ path: `${photos}/own-390.png` });
        await page.getByRole('button', { name: 'Close sounds' }).click();
        await page.setViewportSize({ width: 1440, height: 900 });
    }
    await page.locator('[data-code-stop]').click();
    await page.locator('[data-code-sounds]').click();
    await own.locator('select').selectOption('4');
    await own.getByRole('button', { name: /remove/i }).click();
    await own.waitFor({ state: 'detached' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-missing-sound="my_click_loop"]').waitFor({ timeout: 10_000 });
    notes.push('removed, and Code says that it is missing');
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404|my_click_loop not found/.test(line)), []);
    console.log(`Own sounds: pass\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
