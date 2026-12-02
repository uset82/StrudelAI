import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertCold, defaultOrigin, evidenceRoot, launchGardenBrowser, pcmStats, saveWav } from './garden3d-browser.mjs';

const origin = process.argv[2] ?? defaultOrigin;
const output = join(evidenceRoot, 'browser');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
try {
    await qa.open('garden', { width: 1440, height: 900 });
    assertCold(await qa.activity());
    const scene = qa.page.locator('[data-garden-plant-scene]');
    try { await scene.waitFor({ state: 'visible', timeout: 8_000 }); }
    catch (error) {
        await qa.screenshot(join(output, 'webgl-disabled-diagnostic.png'));
        const diagnostic = await qa.page.evaluate(() => ({
            title: document.title,
            text: document.body.innerText.slice(0, 1200),
            sceneCount: document.querySelectorAll('[data-garden-plant-scene]').length,
            radialCount: document.querySelectorAll('#garden-radial-control').length,
        }));
        throw new Error(JSON.stringify({ message: error.message, diagnostic, console: qa.collectConsoleErrors() }));
    }
    const renderer = await scene.getAttribute('data-renderer');
    assert.ok(renderer === 'canvas2d' || renderer === 'fallback', `Expected fallback, got ${renderer}`);
    await qa.page.evaluate(() => window.__gardenQaPcm.start());
    await qa.page.locator('#garden-radial-control [role="button"][data-branch="0"]').focus();
    await qa.page.keyboard.press('Enter');
    await qa.page.waitForTimeout(450);
    const [pcm] = await qa.page.evaluate(() => window.__gardenQaPcm.stop());
    assert.ok(pcm && pcmStats(pcm).rms > .001, 'Fallback has no audible signal');
    assert.deepEqual(qa.collectConsoleErrors(), [], 'Fallback should not try to construct an unavailable WebGL renderer');
    await saveWav(join(output, 'fallback-c.wav'), pcm);
    await qa.screenshot(join(output, 'webgl-disabled-garden.png'));
    console.log(JSON.stringify({ renderer, ...pcmStats(pcm), errors: qa.collectConsoleErrors() }, null, 2));
} finally {
    await qa.close();
}
