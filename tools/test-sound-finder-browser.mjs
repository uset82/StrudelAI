// The sound finder: search, listen first (on headphones while music plays), and put the sound into the code.
//   node tools/test-sound-finder-browser.mjs http://127.0.0.1:3163 [folder for screenshots]
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), shots = process.argv[3];
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
try {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    // Two outputs: the speakers and a pair of headphones the musician can choose.
    await page.addInitScript(() => {
        const speakers = { kind: 'audiooutput', deviceId: 'default', groupId: 'speakers', label: 'Speakers' }, headphones = { kind: 'audiooutput', deviceId: 'phones', groupId: 'phones', label: 'Headphones' };
        navigator.mediaDevices.selectAudioOutput = async () => headphones;
        navigator.mediaDevices.enumerateDevices = async () => [speakers, headphones];
        const sinks = new WeakMap();
        Object.defineProperty(HTMLMediaElement.prototype, 'sinkId', { configurable: true, get() { return sinks.get(this) ?? ''; } });
        HTMLMediaElement.prototype.setSinkId = async function (id) { sinks.set(this, id); };
        window.qaContexts = 0;
        window.AudioContext = class extends window.AudioContext { constructor(...options) { super(...options); window.qaContexts++; } };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + '/?room=sound-finder-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor'), code = 'stack(\n  // MELODY\n  note("c4 e4 g4").s("piano").gain(.3)\n)';
    await editor.fill(code);
    const caret = at => editor.evaluate((field, at) => { field.focus(); field.setSelectionRange(at, at); }, at);
    await caret(code.indexOf('piano') + 2);
    await page.locator('[data-code-sounds]').click();
    const finder = page.locator('[data-sound-finder]'), search = finder.getByRole('searchbox'), row = name => finder.locator(`[data-sound="${name}"]`);
    await search.waitFor();
    assert.equal(await search.evaluate(field => field === document.activeElement), true, 'You can type at once');

    // By name, mood and type, with range and state.
    await search.fill('sad strings');
    await row('violin').getByText('g3 to g7').waitFor();
    assert.equal(await row('violin').locator('[data-sound-state]').textContent(), 'Loads when used');
    await search.fill('');
    await finder.getByLabel('Type of sound').selectOption('breaks');
    assert.deepEqual(await finder.locator('[data-sound]').evaluateAll(rows => rows.map(row => row.dataset.sound)), ['break_jungle', 'break_funk', 'break_hiphop', 'break_big']);
    await finder.getByLabel('Type of sound').selectOption('');
    await search.fill('warm');
    if (shots) await page.screenshot({ path: join(shots, 'sound-finder-1440.png') });
    assert.equal(await page.evaluate(() => window.qaContexts), 0, 'Searching makes no sound and opens no audio');

    // Listen, on the speakers.
    const peak = () => page.evaluate(async () => {
        const output = window.getStudioAudioOutput(), tap = new AnalyserNode(output.context, { fftSize: 2048 }), samples = new Float32Array(2048);
        output.connect(tap);
        let top = 0;
        for (let i = 0; i < 24; i++) { await new Promise(resolve => setTimeout(resolve, 25)); tap.getFloatTimeDomainData(samples); for (const v of samples) top = Math.max(top, Math.abs(v)); }
        output.disconnect(tap);
        return top;
    });
    const listen = async name => {
        await search.fill(name);
        await row(name).getByLabel(`Preview ${name}`).click();
        await row(name).locator('.optical-key--alive').waitFor({ timeout: 40_000 });
        const heard = await peak();
        await row(name).getByText(/^Ready, −?-?\d+ dB$/).waitFor({ timeout: 15_000 });
        return heard;
    };
    assert.ok(await listen('violin') > 0.01, 'The preview is on the speakers');
    const level = Number(/-?\d+/.exec(await row('violin').locator('[data-sound-state]').textContent())[0]);
    assert.ok(level < -8 && level > -45, `Violin at ${level} dB`);

    // Use it in place of the piano. With the cursor elsewhere, a line to paste.
    await row('violin').getByLabel('Replace piano with violin').click();
    assert.equal(await editor.inputValue(), code.replace('piano', 'violin'));
    await editor.press('Control+Home');
    await row('violin').getByLabel('Copy a line with violin').click();
    await page.getByText('Copied!').first().waitFor({ timeout: 20_000 });
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^note\("[a-g0-9# ]+"\)\.s\("violin"\)$/);

    // While music plays, only headphones will do, and nothing of it reaches the speakers.
    await page.locator('[data-code-run-mix]').click();
    await finder.getByText('Music is playing. Choose headphones to listen first.').waitFor({ timeout: 40_000 });
    assert.equal(await row('violin').getByLabel('Preview violin').isDisabled(), true);
    await finder.getByRole('button', { name: 'Headphones' }).click();
    await finder.getByText('Previews play on your headphones.').waitFor();
    assert.equal(await row('violin').getByLabel('Preview violin').isDisabled(), false);
    await page.locator('[data-code-stop]').click();
    await page.waitForTimeout(1500);
    assert.ok(await listen('wt_growl') < 1e-4, 'The speakers stay silent');

    await page.setViewportSize({ width: 390, height: 844 });
    if (shots) await page.screenshot({ path: join(shots, 'sound-finder-390.png') });
    const small = await finder.locator('button, input:not([hidden]), select').evaluateAll(all => all.map(each => each.getBoundingClientRect()).filter(({ width, height }) => width < 44 || height < 44).length);
    assert.equal(small, 0, 'Every control is at least 44 pixels');
    const box = await finder.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, 'It fits a phone');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-code-sounds]').evaluate(key => key === document.activeElement), true, 'Escape goes back to the key');
    console.log('Sound finder: search by name, mood and type; previews on speakers or headphones; one press puts the sound into the code.');
} finally { await qa.close(); }
