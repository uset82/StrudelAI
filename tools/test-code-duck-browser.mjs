// Ducking and the fader are two separate volumes: a ducked stem at half volume is 6 dB quieter and pumps just as deep.
//   node tools/test-code-duck-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser } from './garden3d-browser.mjs';

// The drums only trigger the ducking. They are muted, so the recording holds the bass alone.
const score = target => `stack(
  // DRUMS
  s("bd*2").gain(.3).duck(${target}).duckdepth(.6).duckattack(.2),
  // BASS
  note("a2").s("sine").gain(.5).attack(.001).release(.001).clip(1)
)`;
const qa = await launchGardenBrowser({ origin: process.argv[2] ?? 'http://127.0.0.1:3163', disableWebGL: true });
const { page } = qa;
try {
    await page.addInitScript(source => {
        const room = new URLSearchParams(location.search).get('room');
        if (room) localStorage.setItem('strudelai:source:v1:' + room + ':drafts', JSON.stringify({
            active: 'workspace', items: [{ id: 'workspace', label: 'Workspace draft', source, revision: 1 }],
        }));
    }, score('97'));
    await qa.open('code', { width: 1672, height: 941 });
    const lab = page.getByRole('group', { name: 'Studio channel mixer' });
    const fader = lab.getByRole('slider', { name: 'Bass level', exact: true });
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForFunction(() => window.__gardenQaPcm?.recordingReady?.());
    await lab.getByRole('button', { name: 'Mute Drums', exact: true }).click();

    /** Wait until the bass stem actually sounds before capturing a window, so a slow dev compile never starts in silence. */
    async function waitForBass(label, timeoutMs = 15_000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            await page.evaluate(() => window.__gardenQaPcm.start());
            await page.waitForTimeout(200);
            const [pcm] = await page.evaluate(() => window.__gardenQaPcm.stop());
            const samples = pcm?.chunks?.flatMap(([left]) => left) ?? [];
            if (samples.length) {
                let sum = 0;
                for (let i = 0; i < samples.length; i++) sum += samples[i] ** 2;
                const rmsDbfs = 10 * Math.log10(sum / samples.length + 1e-12);
                if (rmsDbfs > -50) return;
            }
        }
        throw new Error(`Timed out after ${timeoutMs} ms waiting for the bass to sound (${label}).`);
    }

    /** The loudest and the quietest 20 ms of two seconds, in dBFS. The recording must cover several kicks. */
    async function listen(settleMs = 800) {
        await page.waitForTimeout(settleMs);
        await page.evaluate(() => window.__gardenQaPcm.start());
        await page.waitForTimeout(2000);
        const [pcm] = await page.evaluate(() => window.__gardenQaPcm.stop());
        const samples = pcm.chunks.flatMap(([left]) => left);
        const size = Math.round(pcm.sampleRate * .02), levels = [];
        for (let i = 0; i + size <= samples.length; i += size) {
            let sum = 0;
            for (let j = i; j < i + size; j++) sum += samples[j] ** 2;
            levels.push(10 * Math.log10(sum / size + 1e-12));
        }
        const sorted = levels.toSorted((a, b) => a - b);
        // Leave out the odd window in which one note hands over to the next.
        return { loud: sorted[Math.floor(sorted.length * .95)], quiet: sorted[Math.floor(sorted.length * .05)] };
    }
    const show = level => `${level.loud.toFixed(1)} dBFS at its loudest, ${(level.loud - level.quiet).toFixed(1)} dB of pumping`;

    await waitForBass('initial mix');
    const full = await listen(400);
    assert.ok(full.loud - full.quiet > 6, `The bass must pump: ${show(full)}`);
    await fader.fill('0.5');
    const half = await listen();
    console.log(`Fader at 100%: ${show(full)}\nFader at 50%:  ${show(half)}`);
    assert.ok(Math.abs(full.loud - half.loud - 6) < 1, 'Half the fader must be 6 dB quieter');
    assert.ok(Math.abs((full.loud - full.quiet) - (half.loud - half.quiet)) < 1.5, 'The ducking must stay just as deep');

    // A stem can be named instead of numbered.
    await fader.fill('1');
    await page.locator('#strudel-code-editor').fill(score('"bass"'));
    await page.getByRole('button', { name: /^(Update|Run) mix$/ }).click();
    await waitForBass('named duck target');
    const named = await listen(400);
    assert.ok(named.loud - named.quiet > 6, `.duck("bass") must duck the bass: ${show(named)}`);
    console.log(`By name:       ${show(named)}`);
} finally { await qa.close(); }
