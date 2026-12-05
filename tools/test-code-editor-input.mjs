// Run against a local studio with: node tools/test-code-editor-input.mjs [origin]
import assert from 'node:assert/strict';
import { launchGardenBrowser, pcmStats } from './garden3d-browser.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:3163';
for (const viewport of [{ width: 1672, height: 941 }, { width: 390, height: 844 }]) {
    const qa = await launchGardenBrowser({ origin, disableWebGL: true });
    const { context, page } = qa;
    try {
        const requests = [];
        page.on('request', request => { if (request.url().includes('/api/complete')) requests.push(request.url()); });
        await qa.open('code', viewport);
        const editor = page.locator('#strudel-code-editor');
        const canvas = page.locator('[data-code-canvas]');
        await canvas.waitFor({ timeout: 90000 });
        await canvas.click({ position: { x: 96, y: 30 } });
        assert.ok(await editor.evaluate(field => document.activeElement === field), 'Clicking the visible source focuses the editor.');
        await page.keyboard.type('typed');
        assert.ok((await editor.inputValue()).includes('typed'));
        await context.setOffline(true);
        await editor.fill('s("bd").\n// leave this ending alone\n');
        await editor.press('Control+Home');
        await editor.press('End');
        await editor.pressSequentially('ga');
        const options = page.getByRole('listbox', { name: 'Strudel suggestions' });
        await options.getByRole('option', { name: 'gain Strudel modifier' }).waitFor();
        await editor.press('Tab');
        assert.equal(await editor.inputValue(), 's("bd").gain(0.7)\n// leave this ending alone\n');
        assert.equal(await editor.evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), '0.7');
        await editor.press('Control+z');
        assert.equal(await editor.inputValue(), 's("bd").ga\n// leave this ending alone\n', 'Accepting a suggestion is one native undo step.');
        await editor.press('Control+Space');
        await editor.press('Tab');
        await editor.pressSequentially('0.4');
        await editor.press('Control+Home');
        await editor.press('Control+Shift+End');
        await page.keyboard.insertText('s("b sd")\n');
        await editor.press('Control+Home');
        await editor.press('ArrowRight');
        await editor.press('ArrowRight');
        await editor.press('ArrowRight');
        await editor.press('ArrowRight');
        await editor.press('Control+Space');
        await options.getByRole('option', { name: 'bd Kick' }).click();
        assert.equal(await editor.inputValue(), 's("bd sd")\n');
        await editor.press('Control+Space');
        await options.waitFor();
        await editor.press('Escape');
        assert.equal(await options.count(), 0);
        await editor.press('Tab');
        assert.equal(await editor.evaluate(e => e === document.activeElement), false);
        assert.deepEqual(requests, [], 'Ordinary completions work without AI requests.');
        await context.setOffline(false);
        let releaseResponse;
        const hold = new Promise(resolve => { releaseResponse = resolve; });
        await page.route('**/api/complete', async route => {
            await hold;
            await route.fulfill({ json: { completion: '.slow(2)' } });
        });
        await editor.focus();
        await editor.press('Control+End');
        const requested = page.waitForRequest('**/api/complete');
        await editor.press('Control+Alt+Space');
        await requested;
        await editor.press('Control+Home');
        const received = page.waitForResponse('**/api/complete');
        releaseResponse();
        await received;
        await page.waitForFunction(() => !document.body.innerText.includes('Suggesting'));
        assert.equal(await options.count(), 0, 'A delayed AI result is discarded when the caret moves.');
        assert.equal(await editor.inputValue(), 's("bd sd")\n');
        // Supply a known clipboard value without touching the musician's system clipboard.
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
            configurable: true, value: { readText: async () => 'hh' },
        }));
        await editor.evaluate(field => { field.focus(); field.setSelectionRange(3, 5); });
        await page.getByRole('button', { name: 'Paste code', exact: true }).click();
        assert.equal(await editor.inputValue(), 's("hh sd")\n', 'Toolbar paste replaces only the selection.');
        await page.getByRole('button', { name: 'Undo last edit', exact: true }).click();
        assert.equal(await editor.inputValue(), 's("bd sd")\n');
        await editor.press('Control+y');
        assert.equal(await editor.inputValue(), 's("hh sd")\n', 'Native redo restores pasted text.');

        // Start a fresh online document after the offline test so reconnecting the dev
        // server cannot reload an already-playing audio context.
        await qa.open('code', viewport);
        await editor.waitFor();
        const playable = 'note("a3*4").s("sine").gain(0.35)';
        await editor.fill(playable);
        const runShortcut = viewport.width === 390 ? 'Meta+Enter' : 'Control+Enter';
        await editor.press(runShortcut);
        await page.waitForFunction(() => window.__gardenQaPcm.recordingReady(), undefined, { timeout: 30000 });
        async function measurePlayback() {
            await page.evaluate(() => window.__gardenQaPcm.start());
            await page.waitForTimeout(1300);
            const captures = await page.evaluate(() => window.__gardenQaPcm.stop());
            return Math.max(0, ...captures.map(pcm => pcmStats(pcm).rms));
        }
        let started = 0;
        for (let attempt = 0; attempt < 5 && started <= 0.001; attempt++) started = await measurePlayback();
        assert.ok(started > 0.001, runShortcut + ' must start real audio before editing.');
        await page.getByRole('checkbox', { name: 'Live typing' }).check();
        const incomplete = playable + '.lpf(';
        await editor.fill(incomplete);
        await page.waitForTimeout(1000);
        assert.equal(await editor.inputValue(), incomplete, 'An unfinished edit remains in the draft.');
        const rms = await measurePlayback();
        assert.ok(rms > 0.001, 'The last playable mix keeps sounding during an unfinished edit, RMS ' + rms);
        console.log('PASS ' + runShortcut + ' played real PCM at RMS ' + rms.toFixed(4));
        await page.locator('.wb-code').getByRole('button', { name: 'Stop audio', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Live typing' }).uncheck();

        await editor.fill('  s("hh").gain(0.2)\n\n');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await editor.waitFor();
        assert.equal(await editor.inputValue(), '  s("hh").gain(0.2)\n\n', 'A saved draft retains whitespace.');
        await editor.fill('');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await editor.waitFor();
        assert.equal(await editor.inputValue(), '', 'An intentionally empty draft stays empty.');
        console.log('PASS Code input, offline completions, keyboard and draft persistence at ' + viewport.width);
    } finally { await qa.close(); }
}
