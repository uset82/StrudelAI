// Every stem sounds when it joins a take, and plays on after every stutter. One that falls silent stays silent for a whole set.
//   node tools/test-every-stem-sounds-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { loudness, recordStems } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const SCORE = {
    drums: 's("RolandTR909_bd*4").gain(.8)', bass: 'note("c2*4").s("sawtooth").lpf(900).gain(.4)', melody: 'note("[c5 e5 g5 b5]").s("triangle").gain(.5)',
    voice: 'note("c4*2").s("sawtooth").vowel("a").gain(.5)', fx: 'note("c6*4").s("square").decay(.1).sustain(0).gain(.4)',
};
const STEMS = Object.keys(SCORE), BARS = 34, FULL = 2 * STEMS.length;
const score = stems => `stack(\n${stems.map(stem => `  // ${stem.toUpperCase()}\n  ${SCORE[stem]}`).join(',\n')}\n)`;
const qa = await launchGardenBrowser({ origin, disableWebGL: true }), { page } = qa;
try {
    await page.goto(`${origin}/?room=stems-${Date.now()}#studio=code`, { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor'), tempo = page.getByLabel('Live session tempo in beats per minute');
    await editor.fill(score(STEMS.slice(0, 1)));
    await tempo.fill('200');
    await tempo.press('Enter');
    await page.locator('[data-live-summary]').click();
    await page.locator('[data-live-length]').fill(String(BARS));
    await page.locator('[data-live-tail]').fill('0');
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();
    // The take begins with the drums. A stem joins in bar 3, 5, 7 and 9.
    for (let count = 2; count <= STEMS.length; count++) {
        await editor.fill(score(STEMS.slice(0, count)));
        await page.locator('[data-live-cue-bar]').fill(String(2 * count - 1));
        await page.locator('[data-live-label]').fill(STEMS[count - 1] + ' joins');
        await page.locator('[data-live-add-score-cue]').click();
        await page.locator('[data-live-setlist-cue]').getByText(STEMS[count - 1] + ' joins').waitFor();
    }
    await editor.fill(score(STEMS.slice(0, 1)));
    // Then a stutter of one beat in every second bar, on two stems.
    const stutters = [];
    for (let bar = FULL + 2; bar < BARS - 1; bar += 2) for (const track of ['bass', 'voice']) {
        await page.locator('[data-live-cue-bar]').fill(String(bar));
        await page.locator('[data-live-cue-beat]').fill('4');
        await page.locator('[data-live-track]').selectOption(track);
        await page.locator('[data-live-move-kind]').selectOption('stutter');
        await page.locator('[data-live-slice]').selectOption('0.25');
        await page.locator('[data-live-hold]').selectOption('1');
        await page.locator('[data-live-add-mix-cue]').click();
        stutters.push([track, bar]);
    }
    await page.locator('[data-live-start]').click();
    await page.waitForFunction(bar => window.__strudelScheduler__?.started && window.getLiveTakeOrigin?.() !== undefined && window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > bar, FULL - 1, { timeout: 90_000, polling: 20 });
    const start = await page.evaluate(() => window.getLiveTakeOrigin()), sound = await recordStems(page, STEMS, BARS - FULL - 2);
    const level = (stem, bar) => loudness(sound.bar(stem, bar - 1 - (sound.first - start)));
    const levels = STEMS.map(stem => level(stem, FULL + 1));
    console.log('Levels with every stem in:', STEMS.map((stem, i) => `${stem} ${levels[i].toFixed(1)} dB`).join(', '));
    const silent = STEMS.filter((_, i) => levels[i] < -60);
    const after = stutters.filter(([, bar]) => bar + 1 < sound.first - start + 1 + BARS - FULL - 2).map(([stem, bar]) => [stem, bar, level(stem, bar + 1) - level(stem, FULL + 1)]);
    const stuck = after.filter(([, , change]) => Math.abs(change) > 1).map(([stem, bar, change]) => `${stem} after bar ${bar}: ${change.toFixed(1)} dB`);
    console.log(`Silent: ${silent.join(', ') || 'none'}. After ${after.length} stutters, not back as before: ${stuck.join(', ') || 'none'} (most: ${Math.max(...after.map(([, , change]) => Math.abs(change))).toFixed(2)} dB)`);
    assert.deepEqual([silent, stuck], [[], []]);
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    console.log('PASS every stem sounds');
} finally { await qa.close(); }
