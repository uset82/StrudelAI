// The score stays readable while the take panel is open: at least 12 lines, before and during a take.
//   node tools/test-code-view-height.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const score = 'stack(\n  // MELODY\n' + Array.from({ length: 40 }, (_, i) => `  // line ${i + 1}`).join('\n') + '\n  note("c4 e4 g4").s("sine").gain(.2)\n)';
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
/** Lines that fit between the edges of everything the editor scrolls in. */
const linesInView = () => page.evaluate(() => {
    const editor = document.querySelector('#strudel-code-editor');
    let { top, bottom } = editor.getBoundingClientRect();
    for (let box = editor.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).overflowY === 'visible') continue;
        const edges = box.getBoundingClientRect();
        top = Math.max(top, edges.top);
        bottom = Math.min(bottom, edges.bottom);
    }
    return (bottom - top) / parseFloat(getComputedStyle(editor).lineHeight);
});
try {
    for (const [width, height, least] of [[1440, 900, 12], [1600, 1000, 12], [1920, 1080, 12], [1280, 720, 6]]) {
        await page.setViewportSize({ width, height });
        await page.goto(`${origin}/?room=view-height-${width}-${Date.now()}#studio=code`, { waitUntil: 'domcontentloaded' });
        await page.locator('#strudel-code-editor').fill(score);
        const closed = await linesInView();
        await page.getByLabel('Live take controls').click();
        const start = page.getByRole('button', { name: 'Start recorded take' });
        await start.waitFor();
        const open = await linesInView();
        assert.ok(open >= least, `${width} × ${height}: ${open.toFixed(1)} lines with the take panel open, ${closed.toFixed(1)} without`);

        // Everything in the panel can be reached, and nothing pushes the page sideways.
        const panel = page.locator('[data-live-take]'), edge = await panel.boundingBox();
        for (const control of [start, panel.locator('input, select, button, textarea').last()]) {
            await control.scrollIntoViewIfNeeded();
            const box = await control.boundingBox();
            assert.ok(box.y >= edge.y && box.y + box.height <= edge.y + edge.height + 1, `${width} × ${height}: a control of the panel can't be scrolled into view`);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} × ${height}: the page scrolls sideways`);
        let during = '';
        if (width === 1440) {
            await page.getByLabel('Length (bars)').fill('2');
            await page.getByLabel('Section map').fill('1 Go');
            await start.click();
            await panel.locator('summary').getByText(/Bar \d \/ 2/).waitFor({ timeout: 30_000 });
            const playing = await linesInView();
            assert.ok(playing >= least, `${playing.toFixed(1)} lines during a take`);
            during = `, ${Math.floor(playing)} during a take`;
        }
        console.log(`${width} × ${height}: ${Math.floor(open)} lines with the panel open${during}, ${Math.floor(closed)} with it closed`);
    }
} finally { await qa.close(); }
