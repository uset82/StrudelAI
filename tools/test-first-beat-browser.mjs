// Music that starts from silence begins with its first note: on a cold start, after Stop, and when an arrangement resumes.
// Edits while it plays keep time.
//   node tools/test-first-beat-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
try {
    await page.addInitScript(() => {
        window.qaNotes = [];
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (when, ...rest) {
            window.qaNotes.push({ at: when, hz: Math.round(this.frequency.value) });
            return start.call(this, when, ...rest);
        };
    });
    await page.goto(origin + '/?room=first-beat-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor'), run = page.locator('[data-code-run-mix]');
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('120');
    await bpm.press('Enter');
    // Eight different notes over two bars, half a second apart.
    const phrase = ['c4 d4 e4 f4', 'g4 a4 b4 c5'], hz = [262, 294, 330, 349, 392, 440, 494, 523];
    const score = `stack(\n // melody\n slowcat(${phrase.map(bar => `note("${bar}")`).join(', ')}).s("triangle").gain(.2)\n)`;
    const notes = async count => {
        await page.waitForFunction(count => window.qaNotes.length >= count, count, { timeout: 20_000 });
        return page.evaluate(count => window.qaNotes.slice(0, count), count);
    };
    const inTime = played => played.slice(1).forEach((note, i) => assert.ok(Math.abs(note.at - played[i].at - 0.5) < 0.01, 'Half a second apart: ' + JSON.stringify(played)));

    await editor.fill(score);
    for (const start of ['the first Run', 'Run after Stop']) {
        await page.evaluate(() => { window.qaNotes = []; });
        await run.click();
        const played = await notes(8);
        assert.deepEqual(played.map(note => note.hz), hz, 'The whole phrase plays from its first note on ' + start);
        inTime(played);
        if (start === 'the first Run') {
            await page.locator('[data-code-stop]').click();
            // Stop part-way through a beat, and wait an uneven time.
            await page.waitForTimeout(1370);
        }
    }

    // A new version of the score, run while it plays, carries on in the same place.
    const before = await page.evaluate(() => window.qaNotes.length);
    await editor.fill(score.replace('gain(.2)', 'gain(.15)'));
    await run.click();
    const all = await notes(before + 8);
    assert.deepEqual(all.map(note => note.hz), all.map((_, i) => hz[i % 8]), 'An edit does not restart the phrase');
    inTime(all);

    // The arrangement: from the top, then from where it was paused.
    await page.goto(origin + '/?room=first-beat-song-' + Date.now() + '#studio=arrange', { waitUntil: 'domcontentloaded' });
    const play = page.locator('.wb-play[data-hint="Play / Pause arrangement"]');
    await play.waitFor();
    for (const place of ['the top', 'a pause']) {
        await page.evaluate(() => { window.qaNotes = []; });
        await play.click();
        await notes(4);
        const late = await page.evaluate(() => {
            const clock = window.__strudelScheduler__;
            return window.qaNotes[0].at - clock.seconds_at_cps_change - clock.latency;
        });
        assert.ok(Math.abs(late) < 0.005, `From ${place}, the arrangement's first note is ${late.toFixed(3)} s late`);
        if (place === 'the top') {
            await page.waitForTimeout(1370);
            await play.click();
            await page.waitForTimeout(500);
        }
    }
    console.log('Every start from silence begins on the first beat, and edits keep time.');
} finally { await qa.close(); }
