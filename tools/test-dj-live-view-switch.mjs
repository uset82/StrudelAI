import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

// Two different Strudel orbits. The mixer schedules an eight-bar bass swap on its audio clock.
const origin = loopbackOrigin(process.argv[2] ?? 'http://127.0.0.1:3227');
const qa = await launchGardenBrowser({origin, disableWebGL: true});
const { page } = qa;
const button = name => page.getByRole('button', { name, exact: true });
const workspaces = page.getByRole('navigation', { name: 'Studio workspaces' });
try {
    await page.setViewportSize({ width: 1672, height: 941 });
    await page.goto(origin + '/?room=dj-clock-views#studio=dj', { waitUntil: 'domcontentloaded' });
    await button('Enable DJ audio').click();
    await page.getByText('DJ audio unlocked locally.', { exact: false }).waitFor();
    await button('Deck B tempo follow').click();
    const cross = page.getByRole('slider', { name: 'crossfader', exact: true });
    await cross.press('Home');
    for (const deck of ['A', 'B']) {
        await page.getByRole('region', { name: 'Deck ' + deck, exact: true }).getByRole('button', {name: 'Play', exact: true}).click();
    }
    await page.waitForFunction(() => document.querySelector('[aria-label="DJ live transport"]')?.textContent.includes('Bar '));
    await page.getByLabel('Transition mix style').selectOption('bass_swap');
    await page.getByLabel('Transition length in bars').selectOption('8');
    await button('Preview transition').click();
    if (!await button('Confirm next bar').isEnabled()) throw Error(await page.getByLabel('DJ phrase transition').innerText());
    await button('Confirm next bar').click();
    await page.waitForFunction(() => window.__gardenQaPcm.recordingReady());
    // Hardware range is -1..1. Leave at ~0.44 in the public 0..1 coordinate system.
    await page.waitForFunction(() => {
        const position = Number(document.querySelector('[aria-label="crossfader"]').getAttribute('aria-valuenow'));
        return position >= -0.128 && position <= -0.075;
    }, undefined, { polling: 20 });
    const leftAt = (Number(await cross.getAttribute('aria-valuenow')) + 1) / 2;
    await page.evaluate(() => window.__gardenQaPcm.start());
    await workspaces.getByRole('button', { name: 'Code', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="crossfader"]')?.getAttribute('aria-valuenow') === '1');
    const sound = await page.evaluate(() => {
        const devices = window.__gardenQaPcm.stop();
        return devices.map(device => {
            let frames = 0, sum = 0, count = 0, trebleEnergy = 0, last = 0, previous = 0;
            const windows = [], treble = [];
            const binFrames = Math.round(device.sampleRate * 0.005);
            for (const [left, right] of device.chunks) {
                for (let i = 0; i < left.length; i++) {
                    frames++;
                    sum += (left[i] ** 2 + right[i] ** 2) / 2;
                    const sample = (left[i] + right[i]) / 2;
                    trebleEnergy += (sample - 2 * last + previous) ** 2;
                    previous = last;
                    last = sample;
                    if (frames % binFrames === 0) {
                        treble.push(Math.sqrt(trebleEnergy / binFrames));
                        trebleEnergy = 0;
                    }
                    if (++count >= device.sampleRate / 2) {
                        windows.push(Math.sqrt(sum / count));
                        sum = 0; count = 0;
                    }
                }
            }
            // The leader's hats play eighths and the follower plays sixteenths.
            // Sixteenth-note phase locks to both patterns after the low-band handoff.
            const sixteenthHz = 128 / 60 * 4;
            const mean = treble.reduce((total, value) => total + value, 0) / Math.max(treble.length, 1);
            let real = 0, imag = 0;
            for (const [i, value] of treble.entries()) {
                const angle = 2 * Math.PI * sixteenthHz * i * binFrames / device.sampleRate;
                real += (value - mean) * Math.cos(angle);
                imag += (value - mean) * Math.sin(angle);
            }
            const hatPulse = Math.hypot(real, imag) / (treble.length * mean || 1);
            return { seconds: frames / device.sampleRate, minHalfSecondRms: windows.length ? Math.min(...windows) : 0, hatPulse };
        });
    });
    assert.ok(sound.some(value => value.seconds > 5 && value.minHalfSecondRms > 0.0001 && value.hatPulse > 0.10), JSON.stringify(sound));
    await workspaces.getByRole('button', { name: 'DJ', exact: true }).click();
    await page.getByText('Transition complete. Deck B is on the master.', {exact: true}).waitFor();
    assert.equal(await cross.getAttribute('aria-valuenow'), '1');
    console.log(JSON.stringify({ leftAt, returnedAt: 1, sound, transport: await page.getByLabel('DJ live transport').innerText() }));
} finally { await qa.close(); }
