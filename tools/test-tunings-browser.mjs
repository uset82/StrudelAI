// Scales with a tuning of their own sound as they are defined, on a synth and on recorded instruments.
//   node tools/test-tunings-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { recordStems, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const RAST = [0, 200, 350, 500, 700, 900, 1050, 1200], SLENDRO = [0, 240, 480, 720, 960, 1200];
const qa = await launchGardenBrowser({ origin, disableWebGL: true }), { page } = qa;

/** The loudest pitch within 80 cents of the expected one, as cents away from it. */
function centsFrom(samples, rate, hertz) {
    const window = samples.map((v, i) => v * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / samples.length)));
    let best = 0, most = 0;
    for (let cents = -80; cents <= 80; cents++) {
        // Goertzel: the strength of one frequency.
        const turn = 2 * Math.cos(2 * Math.PI * hertz * 2 ** (cents / 1200) / rate);
        let a = 0, b = 0;
        for (const v of window) [a, b] = [v + turn * a - b, a];
        const power = a * a + b * b - turn * a * b;
        if (power > most) [best, most] = [cents, power];
    }
    return best;
}

/** Plays the notes one by one on three instruments, and says how far each is from where it should be. */
async function measure(line, cents) {
    // One note in each bar of one second.
    await runScore(page, Object.fromEntries([['melody', 'triangle'], ['voice', 'piano'], ['bass', 'flute']].map(([stem, name]) => [stem, `${line}.s("${name}").clip(.95)`])), 240);
    const sound = await recordStems(page, ['melody', 'voice', 'bass'], cents.length);
    return Object.fromEntries([['triangle', 'melody'], ['piano', 'voice'], ['flute', 'bass']].map(([name, stem]) => {
        const off = [];
        for (let n = 0; n < cents.length; n++) {
            const step = (sound.first + n) % cents.length;
            // Past the attack, and before the next note.
            off[step] = centsFrom(sound.bar(stem, n, .85).slice(Math.round(.12 * sound.rate)), sound.rate, 523.2511 * 2 ** (cents[step] / 1200));
        }
        return [name, off];
    }));
}

try {
    await page.goto(`${origin}/?room=tunings-${Date.now()}#studio=code`, { waitUntil: 'domcontentloaded' });
    await page.locator('#strudel-code-editor').waitFor();
    for (const [scale, cents, keys] of [['C5:rast', RAST, [0, 200, 300, 500, 700, 900, 1100, 1200]], ['C5:slendro', SLENDRO, [0, 200, 500, 700, 1000, 1200]]]) {
        const tuned = await measure(`n("<${cents.map((_, i) => i).join(' ')}>").scale("${scale}")`, cents);
        // Every recording is a few cents off by itself. The nearest key that plays from the same one shows by how much.
        const plain = await measure(`note("<${keys.map(key => 72 + key / 100).join(' ')}>")`, keys);
        for (const name in tuned) {
            const off = tuned[name].map((value, i) => value - (name === 'triangle' ? 0 : plain[name][i]));
            console.log(`${scale} on ${name}: ${tuned[name].join(' ')} cents from the definition${name === 'triangle' ? '' : `, its ordinary keys ${plain[name].join(' ')}`}`);
            assert.ok(off.every(value => Math.abs(value) <= (name === 'triangle' ? 1 : 5)), `${scale} on ${name} is out of tune: ${off.join(' ')}`);
        }
    }
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404/.test(line)), []);
    console.log('PASS tunings');
} finally { await qa.close(); }
