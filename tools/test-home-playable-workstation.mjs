// Run against the existing local dev server. Set STRUDEL_QA_EVIDENCE_DIR to save screenshots.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] || 'http://127.0.0.1:3163');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname));
const executablePath = process.env.AETHER_QA_BROWSER || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true, args: [
    '--no-first-run', '--no-proxy-server', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--autoplay-policy=user-gesture-required',
] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(30000);
const oled = page.getByTestId('turntable-oled');
const editor = oled.locator('.cm-content');
const errorLog = [];
page.on('pageerror', error => errorLog.push(error.message));
const captureDir = process.env.STRUDEL_QA_EVIDENCE_DIR;
if (captureDir) await mkdir(captureDir, { recursive: true });

async function tapPad(role) {
    const canvas = page.getByTestId('workstation-3d-stage').locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    await page.waitForFunction(role => window.__strudelWorkstation3D?.padCentersPx?.[role], role);
    const center = await page.evaluate(role => window.__strudelWorkstation3D.padCentersPx[role], role);
    const box = await canvas.boundingBox();
    await page.mouse.click(box.x + center[0], box.y + center[1]);
}
async function levels() {
    return page.evaluate(async () => {
        const taps = [11, 12, 14].map(orbit => {
            const source = window.getStudioOrbitOutput(orbit);
            if (!source) return null;
            const tap = source.context.createAnalyser();
            tap.fftSize = 8192;
            source.connect(tap);
            return { tap, source, data: new Float32Array(tap.fftSize) };
        });
        const peaks = [0, 0, 0];
        const until = performance.now() + 2600;
        do {
            for (const [index, entry] of taps.entries()) {
                if (!entry) continue;
                entry.tap.getFloatTimeDomainData(entry.data);
                for (const sample of entry.data) peaks[index] = Math.max(peaks[index], Math.abs(sample));
            }
            await new Promise(resolve => setTimeout(resolve, 35));
        } while (performance.now() < until);
        for (const entry of taps) if (entry) { entry.source.disconnect(entry.tap); entry.tap.disconnect(); }
        return { drums: peaks[0], bass: peaks[1], voice: peaks[2] };
    });
}
async function checkSound(label, audible, silent) {
    let result;
    for (let attempt = 0; attempt < 4; attempt++) {
        result = await levels();
        if (audible.every(role => result[role] > 0.001) && silent.every(role => result[role] < 0.0001)) {
            console.log(label, result);
            return result;
        }
    }
    assert.fail(label + ' ' + JSON.stringify(result));
}
try {
    await page.addInitScript(() => {
        window.testMicCalls = 0;
        window.testMicAudioBytes = 0;
        const startRecorder = MediaRecorder.prototype.start;
        MediaRecorder.prototype.start = function (...args) {
            if (this.stream.getAudioTracks().includes(window.testMicTrack)) {
                this.addEventListener('dataavailable', event => { window.testMicAudioBytes += event.data.size; });
            }
            return startRecorder.apply(this, args);
        };
        navigator.mediaDevices.getUserMedia = async () => {
            if (++window.testMicCalls === 1) throw new DOMException('Permission denied', 'NotAllowedError');
            const ctx = new AudioContext();
            await ctx.resume();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            gain.gain.value = 0.25;
            osc.frequency.value = 330;
            const destination = ctx.createMediaStreamDestination();
            osc.connect(gain).connect(destination);
            osc.start();
            window.testMicTrack = destination.stream.getAudioTracks()[0];
            return destination.stream;
        };
    });
    await page.goto(base.href, { waitUntil: 'domcontentloaded' });
    await editor.waitFor();
    assert.equal(await page.evaluate(() => window.testMicCalls), 0);

    await tapPad('drums');
    await page.waitForFunction(() => document.querySelector('[data-testid="home-deck-transport"]')?.dataset.state === 'playing');
    await checkSound('Drums alone', ['drums'], ['bass', 'voice']);
    await tapPad('bass');
    await checkSound('Bass joins drums', ['drums', 'bass'], ['voice']);
    assert.match(await editor.innerText(), /bass/i);
    await tapPad('drums');
    await checkSound('Drums off', ['bass'], ['drums']);

    await oled.getByRole('button', { name: 'Mixer', exact: true }).click();
    await oled.getByRole('button', { name: 'Mute drums', exact: true }).click();
    await checkSound('Mixer restores drums', ['drums', 'bass'], []);
    await oled.getByRole('button', { name: 'Solo bass', exact: true }).click();
    await checkSound('Bass solo', ['bass'], ['drums']);
    const fader = oled.getByRole('slider', { name: /bass/i });
    await fader.focus();
    await fader.press('Home');
    await checkSound('Bass fader to zero', [], ['drums', 'bass']);
    await fader.press('End');
    await oled.getByRole('button', { name: 'Solo bass', exact: true }).click();
    await checkSound('Restore mix', ['bass', 'drums'], []);

    for (const [width, height] of [[1672,941], [1920,1080], [1440,900], [1280,720], [390,844]]) {
        await page.setViewportSize({ width, height });
        await oled.getByRole('slider', { name: /bass/i }).waitFor();
        await oled.scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Horizontal overflow at ' + width);
        if (width === 390) {
            assert.ok((await oled.boundingBox()).height < 480, 'Mobile mixer fits on its panel');
            const mobilePad = page.getByRole('button', { name: 'Mute DRUMS', exact: true });
            assert.ok((await mobilePad.boundingBox()).height >= 44, 'Mobile pads have a touch-sized target');
        }
        if (captureDir) await page.screenshot({ path: join(captureDir, 'home-mixer-' + width + '.png') });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await oled.getByRole('button', { name: /back to code/i }).click();
    const previousCode = await editor.innerText();
    const previousBass = previousCode.match(/\/\/ bass\n[^\n]*/)?.[0];
    assert.ok(previousBass);
    const prompt = page.getByRole('textbox', { name: 'Music request' });
    await prompt.fill('make the drums faster');
    await prompt.press('Enter');
    const preview = page.getByRole('region', { name: 'Sound preview' });
    await preview.getByText('Preview code').click();
    assert.match(await preview.locator('pre').innerText(), /^\/\/ Drums\n.*\.fast\(2\)$/s);
    const conversation = page.getByRole('log', { name: 'Conversation' });
    assert.match(await conversation.innerText(), /Preview the Drums change below/);
    assert.doesNotMatch(await conversation.innerText(), /low-pass|Playlist|step count/i);
    assert.equal(await editor.innerText(), previousCode);
    await preview.getByRole('button', { name: 'Apply to mix' }).click();
    await editor.getByText(/\.fast\(2\)/).waitFor();
    assert.match(await editor.innerText(), /\.fast\(2\)/);
    assert.ok((await editor.innerText()).includes(previousBass));
    assert.match(await oled.innerText(), /90 BPM/);
    await checkSound('Faster drums, same bass', ['drums', 'bass'], []);
    await tapPad('voice');
    await oled.getByRole('alert').filter({ hasText: /microphone/i }).waitFor();
    await oled.getByRole('button', { name: 'Retry microphone' }).click();
    await oled.getByRole('button', { name: 'Stop voice recording' }).waitFor();
    await page.waitForTimeout(1200);
    await page.waitForFunction(() => window.testMicAudioBytes > 0);
    await tapPad('voice');
    const file = oled.getByRole('link', { name: 'Download WAV' });
    await file.waitFor();
    assert.equal(await page.evaluate(() => window.testMicTrack.readyState), 'ended');
    assert.match(await editor.innerText(), /voice_home/);
    await checkSound('Recorded voice', ['voice'], []);
    const dryUrl = await file.getAttribute('href');
    await oled.getByRole('button', { name: 'Voice effects' }).click();
    const fx = page.getByRole('dialog', { name: 'Voice effects' });
    await fx.getByLabel('Delay').press('End');
    await fx.getByRole('button', { name: 'Apply effects' }).click();
    await page.waitForFunction(previous => {
        const next = document.querySelector('a[download="voice-take.wav"]')?.href;
        return next && next !== previous;
    }, dryUrl);
    const bytes = await file.evaluate(async link => {
        const data = new Uint8Array(await (await fetch(link.href)).arrayBuffer());
        return { type: new TextDecoder().decode(data.subarray(0, 4)), size: data.length };
    });
    assert.equal(bytes.type, 'RIFF');
    assert.ok(bytes.size > 10000);
    await checkSound('Processed voice', ['voice'], []);
    await tapPad('voice');
    await checkSound('Vocal loop muted', ['bass'], ['voice']);
    assert.equal(await page.evaluate(() => window.testMicCalls), 2);
    console.log('Voice permission, release, effect and WAV verified', bytes);

    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('\n// live edit');
    const draft = await editor.innerText();
    await oled.getByRole('button', { name: 'Mixer', exact: true }).click();
    await oled.getByRole('button', { name: /back to code/i }).click();
    assert.equal(await editor.innerText(), draft);
    await editor.press('Control+z');
    assert.ok(!(await editor.innerText()).includes('// live edit'));
    if (captureDir) await oled.screenshot({ path: join(captureDir, 'home-code.png') });
    const putCode = async source => {
        await editor.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.insertText(source);
    };
    await putCode('s("bd").gian(0.3)');
    await oled.getByRole('button', { name: /quick fix/i }).click();
    assert.match(await editor.innerText(), /\.gain\(0\.3\)/);
    await editor.press('Control+End');
    await page.keyboard.insertText('.lp');
    await editor.press('Control+Space');
    await oled.getByRole('option', { name: /lpf/i }).first().waitFor();
    await editor.press('Escape');

    await page.route('**/api/agent', route => route.fulfill({ json: { type: 'code', code: 's("hh*4").gain(0.2)' } }));
    await oled.getByRole('button', { name: 'Code assist' }).click();
    assert.equal(await oled.evaluate(element => element.matches(':popover-open')), true);
    await oled.getByLabel('Describe the Strudel code to generate').fill('Write a quiet hi-hat pattern');
    await oled.getByRole('button', { name: 'Generate', exact: true }).click();
    await oled.getByRole('button', { name: 'Apply to editor' }).click();
    assert.match(await editor.innerText(), /hh\*4/);
    await oled.getByRole('button', { name: 'Collapse' }).click();
    await editor.press('Control+z');
    assert.match(await editor.innerText(), /\.lp/);

    await editor.press('Control+z');
    await oled.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('button', { name: 'Add hi-hats', exact: true }).click();
    const chatApply = page.getByRole('button', { name: 'Apply to mix', exact: true });
    await chatApply.waitFor();
    await editor.press('Control+End');
    await page.keyboard.insertText('\n// newer edit');
    await page.getByRole('button', { name: 'Refresh preview', exact: true }).waitFor();
    assert.equal(await chatApply.count(), 0);
    assert.match(await editor.innerText(), /newer edit/);
    await page.unroute('**/api/agent');
    await page.route('**/api/complete', route => route.fulfill({ status: 503 }));
    await oled.getByRole('button', { name: 'Code assist' }).click();
    await oled.getByRole('button', { name: 'Complete at cursor' }).click();
    await oled.getByRole('status').filter({ hasText: 'Local completions are ready' }).waitFor();
    assert.match(await editor.innerText(), /newer edit/);
    await oled.getByRole('button', { name: 'Collapse' }).click();

    const noWebgl = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await noWebgl.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (name, ...options) {
            return /^webgl/.test(name) ? null : getContext.call(this, name, ...options);
        };
    });
    await noWebgl.goto(base.href, { waitUntil: 'domcontentloaded' });
    await noWebgl.getByTestId('workstation-3d-fallback').getByRole('button', { name: 'Launch DRUMS' }).press('Enter');
    await noWebgl.waitForFunction(() => document.querySelector('[data-testid="home-deck-transport"]')?.dataset.state === 'playing');
    await noWebgl.close();
    assert.deepEqual(errorLog, []);
    console.log('Home pads, voice, mixer, responsive screens, code assistance and chat review passed.');
} catch (error) {
    console.error('Home state:', (await oled.innerText({ timeout: 2000 }).catch(() => '')).slice(0, 800), errorLog);
    if (captureDir) await page.screenshot({ path: join(captureDir, 'failure.png') }).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
