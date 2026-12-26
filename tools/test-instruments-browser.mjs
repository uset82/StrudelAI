// A recorded instrument plays the right recording at the right pitch, and a synth covers for it while it downloads.
//   node tools/test-instruments-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const RATE = 48000;
// Each recording has its own length, so the page can tell which one it started.
const VIOLIN = { file: '0400', low: 700, high: 900 }, CELLO = { file: '0420', low: 500, high: 550 }, FLUTE = { file: '0730', low: 600, high: 650 };
function recording(ms) {
    const frames = RATE / 1000 * ms, data = Buffer.alloc(44 + frames * 2);
    data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(RATE, 24); data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
    data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(6000 * Math.sin(i * 0.05)), 44 + i * 2);
    return data.toString('base64');
}
const zone = (pitch, low, high, ms, loop) => `{ midi:0 ,originalPitch:${pitch * 100} ,keyRangeLow:${low} ,keyRangeHigh:${high} ,loopStart:${loop ? RATE * 0.2 : 0} ,loopEnd:${loop ? RATE * 0.6 : 0} ,coarseTune:0 ,fineTune:0 ,sampleRate:${RATE} ,file:'${recording(ms)}' }`;
const font = ({ low, high }) => `window.fontRan = true; var _tone={ zones:[ ${zone(60, 0, 65, low, true)} ,${zone(72, 66, 127, high, false)} ] };`;
let answer = Promise.resolve(true), asked = 0;
await page.route(/webaudiofontdata\/sound\//, async route => {
    asked++;
    if (!await answer) return route.abort();
    const instrument = [VIOLIN, CELLO, FLUTE].find(({ file }) => route.request().url().includes('/' + file));
    return route.fulfill({ body: font(instrument), contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } });
});
// A pack kalimba: the file called C3 really plays C4, eight cents high. The other one starts with a tenth of a second of silence.
const PACK = { _base: 'https://pack.test/', kalimba5: { C3: 'low.wav', F4: 'high.wav' }, kalimba2: { C3: 'none.wav', 'C#4': 'late.wav' } };
const MBIRA = { low: 400, high: 450, late: 480 };
await page.route(/tidal-drum-machines\.json/, route => route.abort());
await page.route(/vcsl\.json/, route => route.fulfill({ json: PACK, headers: { 'access-control-allow-origin': '*' } }));
await page.route(/pack\.test\//, route => route.fulfill({
    body: Buffer.from(recording(MBIRA[/(\w+)\.wav/.exec(route.request().url())[1]]), 'base64'), contentType: 'audio/wav', headers: { 'access-control-allow-origin': '*' },
}));
try {
    await page.addInitScript(() => {
        window.qaPlayed = [];
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...when) {
            if (this.buffer) window.qaPlayed.push({ ms: Math.round(this.buffer.duration * 1000), rate: +this.playbackRate.value.toFixed(4), loop: this.loop, from: when[1] ?? 0 });
            return start.apply(this, when);
        };
        const sound = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (...when) {
            window.qaPlayed.push({ synth: Math.round(this.frequency.value) });
            return sound.apply(this, when);
        };
    });
    await page.goto(origin + '/?room=instruments-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    const run = async line => {
        await editor.fill('stack(\n // melody\n ' + line + '\n)');
        await page.evaluate(() => { window.qaPlayed = []; });
        await page.locator('[data-code-run-mix]').click();
    };
    const recorded = (ms, rate) => page.waitForFunction(([ms, rate]) => window.qaPlayed.find(note => note.ms === ms && Math.abs(note.rate - rate) < 0.001), [ms, rate], { timeout: 15_000 }).then(found => found.jsonValue());
    const played = () => page.evaluate(() => window.qaPlayed);

    // C4 uses the low recording at its own speed. G5 uses the high one, recorded on C5, a fifth faster.
    await run('note("c4 g5").s("violin").gain(.2)');
    const low = await recorded(VIOLIN.low, 1), high = await recorded(VIOLIN.high, 2 ** (7 / 12));
    assert.equal(low.loop, true, 'A held note loops');
    assert.equal(high.loop, false);
    assert.deepEqual((await played()).filter(note => note.synth), [], 'The recording was ready for the first note');
    assert.equal(await page.evaluate(() => window.fontRan), undefined, 'The file was read, not run');

    // A slow download: the synth plays at once, then the recording takes over by itself.
    let arrive;
    answer = new Promise(resolve => { arrive = resolve; });
    await run('note("c4*2").s("cello").gain(.2)');
    await page.waitForFunction(() => window.qaPlayed.some(note => note.synth === 262), null, { timeout: 15_000 });
    assert.ok(!(await played()).some(note => note.ms === CELLO.low), 'Nothing recorded before the download ends');
    arrive(true);
    await recorded(CELLO.low, 1);

    // A failed download leaves the synth playing and is tried again for a later note.
    answer = Promise.resolve(false);
    await run('note("c4*2").s("flute").gain(.2)');
    await page.waitForFunction(() => window.qaPlayed.some(note => note.synth === 262), null, { timeout: 15_000 });
    const before = asked;
    answer = Promise.resolve(true);
    await recorded(FLUTE.low, 1);
    assert.ok(asked > before, 'The failed download was tried again');

    // Pack instruments play the written note, whatever their files are called, and skip the silence before the sound.
    await run('note("c4 e5").s("kalimba5").gain(.2)');
    await recorded(MBIRA.low, 2 ** (-0.08 / 12));
    await recorded(MBIRA.high, 2 ** ((76 - 77.05) / 12));
    await run('note("c#5").s("kalimba2").gain(.2)');
    const late = await recorded(MBIRA.late, 2 ** (-0.1 / 12));
    assert.ok(late.from > 0, 'It starts where the sound starts');
    console.log('Instruments: right recording, right speed; a synth covers for a slow or failed download; pack instruments are in tune.');
} finally { await qa.close(); }
