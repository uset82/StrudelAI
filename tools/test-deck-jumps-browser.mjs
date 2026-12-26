// Hot cues and beat jumps on a DJ deck keep the count: a click track is cut in every order at odd moments, and in the
// recorded output there is still one click on every beat.
//   node tools/test-deck-jumps-browser.mjs http://127.0.0.1:3163 [folder for photos]
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163'), photos = process.argv[3];
/** 96 beats at 120 BPM. Beats 1 to 32 click at 800 Hz, the next 32 at 1600 Hz and the last 32 at 3200 Hz. */
function clickTrack() {
    const rate = 32_000, wav = Buffer.alloc(44 + rate * 48 * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    for (let beat = 0; beat < 96; beat++) for (let i = 0; i < .01 * rate; i++) wav.writeInt16LE(Math.round(20_000 * Math.sin(2 * Math.PI * 800 * 2 ** Math.floor(beat / 32) * i / rate)), 44 + 2 * (beat * rate / 2 + i));
    return wav;
}
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
try {
    await page.addInitScript(() => {
        const connect = AudioNode.prototype.connect, listening = new Map();
        window.qaClicks = [];
        const url = URL.createObjectURL(new Blob([`registerProcessor('clicks', class extends AudioWorkletProcessor {
            quiet = 1e9; since = -1; turns = 0; last = 0;
            process([[left]]) {
                if (!left) { this.quiet += 128; return true; }
                left.forEach((v, i) => {
                    if (this.since < 0 && Math.abs(v) > .02 && this.quiet > sampleRate * .02) { this.since = 0; this.turns = 0; this.at = (currentFrame + i) / sampleRate; }
                    if (this.since >= 0) {
                        if (v * this.last < 0) this.turns++;
                        if (++this.since > sampleRate * .006) { this.port.postMessage({ at: this.at, hz: Math.round(this.turns / .012) }); this.since = -1; }
                    }
                    if (Math.abs(v) > .02) this.quiet = 0; else this.quiet++;
                    this.last = v;
                });
                return true;
            } })`], { type: 'text/javascript' }));
        AudioNode.prototype.connect = function (to, ...rest) {
            const result = connect.call(this, to, ...rest), { context } = this;
            if (context instanceof AudioContext && to === context.destination) {
                if (!listening.has(context)) {
                    const bus = context.createGain();
                    listening.set(context, bus);
                    window.qaContext = context;
                    void context.audioWorklet.addModule(url).then(() => {
                        const node = new AudioWorkletNode(context, 'clicks');
                        connect.call(bus, node);
                        node.port.onmessage = ({ data }) => window.qaClicks.push(data);
                    });
                }
                connect.call(this, listening.get(context));
            }
            return result;
        };
    });
    await page.goto(origin + '/?room=jumps-' + Date.now() + '#studio=dj', { waitUntil: 'domcontentloaded' });
    // The clicks are this test's own.
    await page.getByRole('checkbox', { name: /permission to mix/i }).check();
    await page.getByLabel('Choose local DJ audio').setInputFiles({ name: 'clicks.wav', mimeType: 'audio/wav', buffer: clickTrack() });
    await page.getByText('Choose Load A or Load B.').first().waitFor({ timeout: 30_000 });
    await page.locator('.dj-console-pro > input[accept="application/json,.json"]').first().setInputFiles({ name: 'grid.json', mimeType: 'application/json', buffer: Buffer.from('{"bpm":120,"downbeatSec":0}') });
    await page.getByText('Grid updated for clicks').first().waitFor();
    await page.getByRole('button', { name: 'Load deck A' }).click();
    const deck = page.getByRole('region', { name: 'Deck A', exact: true }), pad = n => deck.getByRole('button', { name: new RegExp(`^Deck A pad ${n} `) });
    await deck.getByRole('button', { name: 'Hot Cue' }).click();
    const snap = deck.getByRole('button', { name: 'A snap' }), length = deck.getByLabel('Deck A jump length');
    assert.equal(await snap.getAttribute('aria-pressed'), 'true');

    // Three cues, 32 beats apart, on a deck that stands still.
    await length.selectOption('32');
    for (const n of [1, 2, 3]) {
        await pad(n).click();
        await deck.getByRole('button', { name: `Deck A pad ${n} · Recall hot cue` }).waitFor();
        if (n < 3) await deck.getByRole('button', { name: 'Deck A jump ahead 32 beats' }).click();
        await page.waitForTimeout(150);
    }
    if (photos) await deck.screenshot({ path: `${photos}/jumps-1440.png` });
    await length.selectOption('4');
    const play = async presses => {
        await page.evaluate(() => { window.qaClicks.length = 0; });
        for (const [wait, press] of presses) { await page.waitForTimeout(wait); await press(); }
        await page.waitForTimeout(1300);
        return page.evaluate(() => window.qaClicks);
    };
    const cue = n => () => pad(n).click(), jump = way => () => deck.getByRole('button', { name: `Deck A jump ${way} 4 beats` }).click();
    await pad(1).click();
    await page.waitForTimeout(1500);
    const clicks = await play([[900, cue(2)], [730, cue(3)], [1110, cue(1)], [340, jump('ahead')], [870, cue(3)], [610, jump('back')], [1290, cue(2)], [480, cue(2)], [950, cue(1)]]);
    const gaps = clicks.slice(1).map(({ at }, i) => at - clicks[i].at), worst = 1000 * Math.max(...gaps.map(gap => Math.abs(gap - .5)));
    notes.push(`${clicks.length} beats with 9 jumps, pitches ${clicks.map(({ hz }) => ({ 8: 'a', 16: 'b', 32: 'c' })[Math.round(hz / 100 / 8) * 8] ?? '?').join('')}: every beat within ${worst.toFixed(1)} ms`);
    assert.ok(clicks.length > 14, 'The deck plays');
    assert.ok(worst < 4, `Gaps between beats: ${gaps.map(gap => gap.toFixed(3))}`);
    for (const hz of [800, 1600, 3200]) assert.ok(clicks.some(click => Math.abs(click.hz / hz - 1) < .3), `Something of the ${hz} Hz part is heard`);

    // Without Snap a cue starts exactly where it was set, on the beat or not.
    await snap.click();
    const free = await play([[700, cue(2)], [780, cue(3)], [820, cue(1)]]);
    const off = Math.max(...free.slice(1).map(({ at }, i) => Math.abs(at - free[i].at - .5)));
    notes.push(`with Snap off the same presses leave the beat by up to ${Math.round(1000 * off)} ms`);
    assert.ok(off > .02, 'Snap is what keeps the count');
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    if (photos) {
        await page.setViewportSize({ width: 390, height: 844 });
        await deck.getByLabel('Deck A jump length').scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${photos}/jumps-390.png` });
    }
    console.log(`Deck jumps: pass\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    throw error;
} finally {
    await qa.close();
}
