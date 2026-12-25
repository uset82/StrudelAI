// Bar 1 of a recorded take is cycle 0 of its score, whatever cycle the clock has reached.
//   node tools/test-live-take-bar-one.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const TAKES = 10;
const score = notes => `stack(\n // melody\n note("${notes}").s("sine").gain(.3)\n)`;
try {
    await page.addInitScript(() => {
        window.qaNotes = [];
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (when, ...rest) {
            if (this.type === 'sine') window.qaNotes.push({ at: when, hz: Math.round(this.frequency.value) });
            return start.call(this, when, ...rest);
        };
    });
    await page.goto(origin + '/?room=bar-one-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    await editor.fill(score('<c4 e4 g4 b4>'));
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('240');
    await bpm.press('Enter');
    await page.getByLabel('Live take controls').click();
    await page.getByLabel('Echo tail (s)').fill('0');
    await page.getByLabel('Section map').fill('1 Go');
    const summary = page.locator('[data-live-take] summary');

    async function take(bars) {
        await page.getByLabel('Length (bars)').fill(String(bars));
        await page.evaluate(() => { window.qaNotes.length = 0; });
        await page.getByRole('button', { name: 'Start recorded take' }).click();
        await summary.getByText(new RegExp(`Bar ${bars} / ${bars}`)).waitFor({ timeout: 20_000 });
        await summary.getByText('Ended', { exact: true }).waitFor({ timeout: 20_000 });
        const notes = await page.evaluate(() => window.qaNotes.toSorted((a, b) => a.at - b.at).map(note => note.hz));
        return notes.slice(0, bars);
    }

    const [c4, e4] = [262, 330], [g5, b5] = [784, 988];
    const cycles = new Set();
    for (let i = 0; i < TAKES; i++) {
        assert.deepEqual(await take(2), [c4, e4], `Take ${i + 1} must start on the first step of <c4 e4 g4 b4>`);
        cycles.add(await page.evaluate(() => window.getLiveTakeOrigin() % 4));
        await page.waitForTimeout(150 + 200 * (i % 5));
    }
    assert.ok(cycles.size > 1, 'The takes must begin on different clock cycles to prove anything');

    // A later cue joins the same count: bar 3 is the third step.
    await page.getByLabel('Length (bars)').fill('4');
    await editor.fill(score('<c5 e5 g5 b5>'));
    await page.locator('[data-live-cue-bar]').fill('3');
    await page.locator('[data-live-label]').fill('Octave up');
    await page.locator('[data-live-add-score-cue]').click();
    await page.locator('[data-live-setlist-cue]').getByText('Octave up').waitFor();
    await editor.fill(score('<c4 e4 g4 b4>'));
    assert.deepEqual(await take(4), [c4, e4, g5, b5], 'A cue on bar 3 must play the third and fourth steps');
    console.log(`${TAKES} takes started on bar 1 of the score, from clock cycles ${[...cycles].sort().join(', ')} mod 4; the cue on bar 3 kept count.`);
} finally { await qa.close(); }
