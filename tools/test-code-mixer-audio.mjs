import assert from 'node:assert/strict';
import { launchGardenBrowser, pcmStats } from './garden3d-browser.mjs';

const source = `stack(
  // 1. Bass
  note("a3*8").s("sine").gain(0.3).release(0.02),
  // 2. Melody
  note("a5*8").s("sine").gain(0.3).release(0.02)
)`;
const qa = await launchGardenBrowser({ origin: process.argv[2] ?? 'http://127.0.0.1:3163', disableWebGL: true });
const { page } = qa;
try {
    await page.addInitScript(source => {
        const room = new URLSearchParams(location.search).get('room');
        if (room) localStorage.setItem('strudelai:source:v1:' + room + ':drafts', JSON.stringify({
            active: 'workspace', items: [{ id: 'workspace', label: 'Workspace draft', source, revision: 1 }],
        }));
    }, source);
    await qa.open('code', { width: 1672, height: 941 });
    const lab = page.getByRole('group', { name: 'Studio channel mixer' });
    const mute = name => lab.getByRole('button', { name: 'Mute ' + name, exact: true }).click();
    const solo = name => lab.getByRole('button', { name: 'Solo ' + name, exact: true }).click();
    const level = (label, key) => lab.getByRole('slider', { name: label, exact: true }).press(key);
    assert.ok(await lab.getByRole('slider', { name: 'Drums level' }).isDisabled());
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForFunction(() => window.__gardenQaPcm?.recordingReady?.());
    await page.waitForTimeout(700);
    async function take(settle = 400) {
        await page.waitForTimeout(settle);
        await page.evaluate(() => window.__gardenQaPcm.start());
        await page.waitForTimeout(520);
        const [pcm] = await page.evaluate(() => window.__gardenQaPcm.stop());
        const stats = pcmStats(pcm);
        const magnitudes = [220, 880, 440, 523.25].map(hz => {
            let total = 0;
            for (const [samples] of pcm.chunks) {
                let x = 0, y = 0;
                for (let i = 0; i < samples.length; i++) {
                    const phase = 2 * Math.PI * hz * i / pcm.sampleRate;
                    x += samples[i] * Math.cos(phase);
                    y += samples[i] * Math.sin(phase);
                }
                total += Math.hypot(x, y) / samples.length;
            }
            return total / pcm.chunks.length;
        });
        return { rms: stats.rms, bass: magnitudes[0], melody: magnitudes[1], a4: magnitudes[2], c5: magnitudes[3] };
    }
    const both = await take();
    assert.ok(both.bass > .001 && both.melody > .001, JSON.stringify(both));
    await level('Bass level', 'Home');
    const bassDown = await take();
    assert.ok(bassDown.bass < both.bass * .18 && bassDown.melody > both.melody * .6, JSON.stringify({
        both, bassDown, uiGain: await lab.getByRole('slider', { name: 'Bass level' }).inputValue(),
        audio: await page.evaluate(() => ({
            orbitGain: window.getStudioOrbitOutput?.(97)?.gain.value, patched: typeof window.ensureCodeStemOutput,
            orbitIds: window.__strudelScheduler__?.pattern?.queryArc(0, .99)?.map(h => h.value.orbit).slice(0, 5),
        })), errors: qa.collectConsoleErrors(),
    }));
    await level('Bass level', 'End');
    await mute('Melody');
    const melodyMuted = await take();
    assert.ok(melodyMuted.melody < both.melody * .18 && melodyMuted.bass > both.bass * .6, JSON.stringify(melodyMuted));
    await mute('Melody');
    await solo('Melody');
    const soloMelody = await take();
    assert.ok(soloMelody.bass < both.bass * .18 && soloMelody.melody > both.melody * .6, JSON.stringify(soloMelody));
    await solo('Melody');
    await level('Master level', 'Home');
    const silence = await take();
    assert.ok(silence.rms < .0001, JSON.stringify(silence));
    await level('Master level', 'End');
    const restored = await take();
    assert.ok(restored.bass > both.bass * .6 && restored.melody > both.melody * .6);
    await level('Reverb return', 'End');
    await page.waitForFunction(() => {
        const meter = document.querySelector('[data-lab-channel="reverb"] [aria-hidden="true"] span[style]');
        return Number(meter?.style.transform.match(/scaleY\(([^)]+)\)/)?.[1] ?? 0) > .01;
    }, undefined, { timeout: 5000 });
    await mute('Reverb');
    await page.waitForFunction(() => {
        const meter = document.querySelector('[data-lab-channel="reverb"] [aria-hidden="true"] span[style]');
        return meter && Number(meter.style.transform.match(/scaleY\(([^)]+)\)/)?.[1]) < .001;
    }, undefined, { timeout: 5000 });
    // The stem fader is upstream of the convolution send. Muting the soloed stem
    // leaves only an existing wet tail at the speakers when the return is enabled.
    await solo('Bass');
    await mute('Bass');
    const dryTail = await take(140);
    await mute('Bass');
    await mute('Reverb');
    await page.waitForTimeout(800);
    await mute('Bass');
    const wetTail = await take(140);
    assert.ok(wetTail.rms > .0002 && wetTail.rms > dryTail.rms * 12, JSON.stringify({ dryTail, wetTail }));
    await mute('Reverb');
    await mute('Bass');
    await solo('Bass');
    console.log('PASS isolated reverb tail at the speakers', JSON.stringify({ dry: dryTail.rms, wet: wetTail.rms }));
    console.log('PASS visible Code mixer, measured at the speakers', JSON.stringify({ both, bassDown, melodyMuted, soloMelody, silence, restored }));

    const editor = page.getByRole('textbox', { name: 'Strudel code editor' });
    const chat = page.locator('input[aria-label="Chat command input"]:visible').first();
    let bpm = 80;
    await page.route('**/api/agent', route => route.fulfill({ json: {
        type: 'update_tracks', disposition: 'draft', author: 'builtin', thought: 'Changed the melody.',
        bpm, tracks: { drums: null, bass: `note("${bpm === 80 ? 'a4' : 'c5'}*8").s("sine").gain(0.3)`, melody: null, voice: null, fx: null },
    } }));
    async function requestAfterCycleStarts(prompt) {
        await chat.fill(prompt);
        await page.waitForFunction(() => {
            const phase = window.__strudelScheduler__.lastEnd % 1;
            return phase > .02 && phase < .1;
        });
        await chat.press('Enter');
        await page.waitForFunction(bpm => document.querySelector('#strudel-code-editor')?.value.includes(bpm + ' BPM'), bpm);
        // Wait for the asynchronous sample preparation and layer compilation.
        await page.waitForTimeout(120);
    }
    await requestAfterCycleStarts('Change the melody into a pulsing sine.');
    const firstCycle = await page.evaluate(() => {
        const clock = window.__strudelScheduler__;
        const boundary = Math.ceil(clock.lastEnd);
        const notesAt = cycle => [...new Set(clock.pattern.queryArc(cycle, cycle + .15).map(h => h.value.note))];
        return { bpm: clock.cps * 240, before: notesAt(boundary - .25), after: notesAt(boundary) };
    });
    assert.notEqual(firstCycle.bpm, bpm, JSON.stringify(firstCycle));
    assert.ok(firstCycle.before.includes('a3') && firstCycle.after.includes('a4'), JSON.stringify(firstCycle));
    await page.waitForFunction(bpm => Math.abs(window.__strudelScheduler__.cps * 240 - bpm) < .01, bpm, { timeout: 6000 });
    bpm = 64;
    await requestAfterCycleStarts('Change that melody again at a slower tempo.');
    await editor.fill((await editor.inputValue()) + '\n// local change before the next cycle');
    await page.waitForTimeout(3500);
    const preserved = await page.evaluate(() => window.__strudelScheduler__.cps * 240);
    assert.equal(preserved, 80, 'A newer local edit canceled the pending BPM');
    const preservedAudio = await take();
    assert.ok(preservedAudio.a4 > .008 && preservedAudio.c5 < preservedAudio.a4 * .18, JSON.stringify(preservedAudio));
    console.log('PASS next-cycle source and tempo, with cancellation after a manual edit', JSON.stringify({ firstCycle, preserved, preservedAudio }));

    const freeForm = 'note("a3*8").s("sine").gain(.3).orbit(6)';
    await editor.fill(freeForm);
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Bass level"]')?.disabled);
    assert.equal(await editor.inputValue(), freeForm);
    const custom = await take();
    assert.ok(custom.bass > .008, JSON.stringify(custom));
    await mute('Master');
    const mutedCustom = await take();
    assert.ok(mutedCustom.rms < .0001, JSON.stringify(mutedCustom));
    console.log('PASS explicit orbit preserved; free-form master mute reached digital silence');
    for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport);
        const trigger = page.getByRole('button', { name: 'Mixer', exact: true }).first();
        if (await trigger.isVisible()) await trigger.click();
        else {
            await page.getByRole('button', { name: 'Studio settings', exact: true }).click();
            await page.getByRole('button', { name: 'Show Mixer', exact: true }).click();
        }
        const drawer = page.getByRole('dialog', { name: 'Mixer', exact: true });
        await drawer.getByRole('slider', { name: 'Master level' }).waitFor();
        assert.ok(await drawer.getByRole('slider', { name: 'Bass level' }).isDisabled());
        await drawer.getByRole('button', { name: 'Close mixer' }).click();
    }
    console.log('PASS Code mixer drawer opens in phone portrait and landscape');
} finally {
    await qa.close();
}
