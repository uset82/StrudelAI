// With nothing downloaded yet and a slow connection, a recorded take still plays the first hit of every sound.
//   node tools/test-live-take-first-notes.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const PACK = 'https://samples.test/';
const packs = {
    'vcsl.json': { _base: PACK, qa_marimba: { c3: ['marimba-low.wav'], c5: ['marimba-high.wav'] }, qa_gong: ['gong.wav'], qa_broken: ['broken.wav'] },
    'tidal-drum-machines.json': { _base: PACK, QaDrum_bd: ['kick.wav'] },
};
// Each file has its own length, so the page can tell which one it started.
const lengths = { 'marimba-low.wav': 110, 'marimba-high.wav': 120, 'gong.wav': 130, 'kick.wav': 140 };
function wav(ms) {
    const frames = 48 * ms, data = Buffer.alloc(44 + frames * 2);
    data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(48000, 24); data.writeUInt32LE(96000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
    data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(6000 * Math.sin(i * 0.1)), 44 + i * 2);
    return data;
}
const headers = { 'access-control-allow-origin': '*' };
await page.route(/(vcsl|tidal-drum-machines)\.json/, route =>
    route.fulfill({ json: packs[new URL(route.request().url()).pathname.split('/').pop()], headers }));
await page.route(PACK + '**', async route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await new Promise(resolve => setTimeout(resolve, 900));
    if (!lengths[file]) return route.abort();
    return route.fulfill({ body: wav(lengths[file]), contentType: 'audio/wav', headers });
});
try {
    await page.addInitScript(() => {
        window.qaHits = [];
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (when, ...rest) {
            if (this.buffer) window.qaHits.push({ at: when, ms: Math.round(this.buffer.duration * 1000) });
            return start.call(this, when, ...rest);
        };
    });
    await page.goto(origin + '/?room=first-notes-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    const opening = 'stack(\n // drums\n s("QaDrum_bd*4").gain(.3),\n // melody\n note("<c3 c5>").s("qa_marimba").gain(.3)\n)';
    const cue = 'stack(\n // drums\n s("qa_gong").gain(.3),\n // fx\n s("qa_broken").gain(.3)\n)';
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('120');
    await bpm.press('Enter');
    await page.getByLabel('Live take controls').click();
    await page.getByLabel('Length (bars)').fill('3');
    await page.getByLabel('Echo tail (s)').fill('0');
    await page.getByLabel('Section map').fill('1 Go');
    await editor.fill(cue);
    await page.locator('[data-live-cue-bar]').fill('3');
    await page.locator('[data-live-label]').fill('Gong');
    await page.locator('[data-live-add-score-cue]').click();
    await editor.fill(opening);

    const notices = [];
    await page.exposeFunction('qaNotice', text => { if (text && notices.at(-1) !== text) notices.push(text); });
    await page.evaluate(() => new MutationObserver(() => window.qaNotice(document.querySelector('[data-live-notice]')?.textContent ?? ''))
        .observe(document.querySelector('[data-live-take]'), { subtree: true, childList: true, characterData: true }));
    await page.getByRole('button', { name: 'Start recorded take' }).click();
    const summary = page.locator('[data-live-take] summary');
    await summary.getByText(/Bar 3 \/ 3/).waitFor({ timeout: 30_000 });
    await summary.getByText('Ended', { exact: true }).waitFor({ timeout: 20_000 });

    const hits = await page.evaluate(() => window.qaHits);
    const first = file => hits.filter(hit => hit.ms === lengths[file]).map(hit => hit.at).sort((a, b) => a - b)[0];
    const barOne = first('kick.wav');
    const bars = Object.fromEntries(Object.keys(lengths).map(file => [file, +((first(file) - barOne) / 2 + 1).toFixed(2)]));
    assert.deepEqual(bars, { 'marimba-low.wav': 1, 'marimba-high.wav': 2, 'gong.wav': 3, 'kick.wav': 1 }, 'First hits, by bar');
    assert.equal(hits.filter(hit => hit.ms === lengths['kick.wav']).length, 8, 'Two bars of four kicks, none skipped');
    assert.ok(notices.some(text => /^Loading \d of 5 sounds$/.test(text)), 'Progress: ' + JSON.stringify(notices));
    assert.ok(notices.includes('No recording to play for qa_broken. The take goes on without it.'), 'Names the sound that failed: ' + JSON.stringify(notices));
    console.log('Every first hit landed:', JSON.stringify(bars), '·', notices.join(' · '));
} finally { await qa.close(); }
