// An unknown sound is underlined with the right name beside it, and a take says so before it starts.
//   node tools/test-missing-sound-browser.mjs http://127.0.0.1:3163 [screenshot.png]
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const qa = await launchGardenBrowser({ origin: loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), disableWebGL: true });
const { page } = qa;
try {
    await qa.open('code', { width: 1440, height: 900 });
    const editor = page.locator('#strudel-code-editor'), notice = page.locator('[data-missing-sound]'), underlined = page.locator('.strudel-missing-sound');
    const score = 'stack(\n // drums\n s("bd*2 <sd sd:2>, hh*8").gain(.5),\n // melody\n note("c4 e4 g4 e4").s("pianoo").gain(.4)\n)';
    await editor.fill(score);
    await notice.getByText('No sound called pianoo. Did you mean piano?', { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await underlined.allTextContents(), ['pianoo'], 'Only the unknown name is underlined');
    assert.match(await underlined.evaluate(node => getComputedStyle(node).textDecorationStyle), /wavy/);
    if (process.argv[3]) await page.screenshot({ path: process.argv[3] });

    // The button reaches past the thin line to a full-size target.
    const fix = notice.getByRole('button', { name: 'Use piano', exact: true });
    const reach = await fix.evaluate(button => {
        const box = button.getBoundingClientRect(), x = box.x + box.width / 2, hits = y => document.elementFromPoint(x, y) === button;
        let height = 0;
        for (let y = box.y - 30; y < box.bottom + 30; y++) if (hits(y)) height++;
        return height;
    });
    assert.ok(reach >= 44, `The button can be pressed over ${reach} px`);
    await fix.click();
    assert.equal(await editor.inputValue(), score.replace('pianoo', 'piano'));
    await notice.waitFor({ state: 'detached' });
    assert.equal(await underlined.count(), 0);

    // With wrapped lines too, and half-typed names are left alone.
    await page.locator('[data-wrap-toggle]').click();
    await editor.fill(score.replace('pianoo', 'violinn'));
    assert.equal(await underlined.count(), 0, 'Nothing is marked while typing');
    await notice.getByText('No sound called violinn. Did you mean violin?', { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(await underlined.allTextContents(), ['violinn']);

    // The take warns, and still starts.
    await page.getByLabel('Live take controls').click();
    await page.getByLabel('Length (bars)').fill('8');
    await page.getByRole('button', { name: 'Start recorded take' }).click();
    await page.locator('[data-live-take]').getByText('No sound called violinn. Did you mean violin? The take goes on without it.').first().waitFor({ timeout: 30_000 });
    await page.locator('[data-live-take]').getByText('Bar 1 / 8', { exact: true }).waitFor({ timeout: 15_000 });
    console.log('Unknown sounds: underlined, named, fixed with one press, and announced before a take.');
} finally { await qa.close(); }
