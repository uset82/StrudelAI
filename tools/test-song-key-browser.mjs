// KEY in the top bar shows the key of the notes being played, follows a key change, and can be fixed by hand.
// The footer always shows the same one.
//   node tools/test-song-key-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const score = (bass, chords) => `stack(
  // DRUMS
  s("bd*4").gain(.3),
  // BASS
  note("<${bass}>*2").s("sine").gain(.3),
  // MELODY
  note("<${chords}>").s("triangle").gain(.2)
)`;
const inF = score('f2 db2 ab2 eb2', '[f3,ab3,c4] [f3,ab3,db4] [eb3,ab3,c4] [eb3,g3,bb3]');
const inG = score('g2 eb2 bb2 f2', '[g3,bb3,d4] [g3,bb3,eb4] [f3,bb3,d4] [f3,a3,c4]');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + '/?room=song-key-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor'), shown = page.locator('[data-studio-key]');
    const key = async name => {
        await page.locator(`[data-studio-key="${name}"]`).waitFor({ timeout: 30_000 });
        assert.equal(await page.locator('.wb-status-right').textContent(), name, 'The footer shows another key than the top bar');
    };
    await editor.fill(inF);
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('200');
    await bpm.press('Enter');
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await key('F minor');
    assert.equal(await shown.locator('strong').textContent(), 'F minor');

    await editor.fill(inG);
    await page.getByRole('button', { name: /^(Update|Run) mix$/ }).click();
    await key('G minor');

    const menu = page.getByRole('combobox', { name: 'Key', exact: true });
    await menu.selectOption('A minor');
    await key('A minor');
    await page.waitForTimeout(3000);
    assert.equal(await shown.getAttribute('data-studio-key'), 'A minor', 'A chosen key must stay, whatever plays');
    await menu.selectOption({ label: 'Follow the music' });
    await key('G minor');
    const box = await menu.boundingBox();
    assert.ok(box.height >= 44, `The menu is ${box.height} px tall`);

    await page.getByRole('button', { name: 'Arrange', exact: true }).click();
    await page.locator('.wb-status', { hasText: 'Arrangement' }).waitFor();
    await key('G minor');
    console.log('KEY showed F minor, then G minor, stayed on a chosen A minor, and followed the music again. The footer agreed each time.');
} finally { await qa.close(); }
