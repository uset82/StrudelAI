// The Voice Lab in a hidden, muted browser: import, edit, reload, record, and every effect measured in the exported WAV.
//   node tools/test-voice-lab-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] ?? 'http://127.0.0.1:3163'), out = resolve('scratch/voice-lab-qa'), RATE = 48000;
await mkdir(out, { recursive: true });

function wav(samples) {
    const file = Buffer.alloc(44 + samples.length * 2);
    file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8); file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22); file.writeUInt32LE(RATE, 24); file.writeUInt32LE(RATE * 2, 28);
    file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(samples.length * 2, 40);
    samples.forEach((v, i) => file.writeInt16LE(Math.round(32767 * Math.max(-1, Math.min(1, v))), 44 + i * 2));
    return file;
}
/** The left channel of a 16-, 24- or 32-bit WAV. */
function samplesOf(file) {
    let at = 12, format = {}, data;
    while (at + 8 <= file.length) {
        const id = file.toString('latin1', at, at + 4), size = file.readUInt32LE(at + 4);
        if (id === 'fmt ') format = { kind: file.readUInt16LE(at + 8), channels: file.readUInt16LE(at + 10), rate: file.readUInt32LE(at + 12), bits: file.readUInt16LE(at + 22) };
        if (id === 'data') data = file.subarray(at + 8, at + 8 + size);
        at += 8 + size + size % 2;
    }
    const bytes = format.bits / 8, step = bytes * format.channels, read = i => format.kind === 3 ? data.readFloatLE(i) : data.readIntLE(i, bytes) / 2 ** (format.bits - 1);
    return { rate: format.rate, pcm: Float64Array.from({ length: Math.floor(data.length / step) }, (_, i) => read(i * step)) };
}
const level = (pcm, from = 0, to = pcm.length) => { let sum = 0; for (let i = from; i < to; i++) sum += pcm[i] ** 2; return 10 * Math.log10(sum / (to - from) + 1e-12); };
/** Level of one tone, in dB, with a Hann window. */
function tone(pcm, hz, rate, from, length) {
    let re = 0, im = 0;
    for (let i = 0; i < length; i++) { const w = (1 - Math.cos(2 * Math.PI * i / length)) * pcm[from + i], a = 2 * Math.PI * hz * i / rate; re += w * Math.cos(a); im += w * Math.sin(a); }
    return 20 * Math.log10(2 * Math.hypot(re, im) / length + 1e-9);
}
function pitchOf(pcm, rate, from, length = 12000) {
    let best = 0, found = 0;
    for (let hz = 200; hz < 1100; hz *= 2 ** (1 / 48)) { const db = tone(pcm, hz, rate, from, length) + 120; if (db > best) { best = db; found = hz; } }
    for (let step = 2 ** (1 / 96); step > 1.0002; step = Math.sqrt(step)) for (const hz of [found * step, found / step]) { const db = tone(pcm, hz, rate, from, length) + 120; if (db > best) { best = db; found = hz; } }
    return found;
}
const cents = (a, b) => 1200 * Math.log2(a / b);

// A held "voice": 452 Hz (47 cents above A4) with a peak in its overtones, one loud and one quiet half, a hiss, and noise underneath.
let seed = 7; const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
const HZ = 452, voice = Array.from({ length: RATE * 3 }, (_, i) => {
    const t = i / RATE, on = t < 2.4 ? Math.min(1, t / 0.02, (2.4 - t) / 0.02) : 0, loud = t < 1.2 ? 1 : 0.2;
    let sum = 0; for (let k = 1; k <= 8; k++) sum += [0, 1, 0.35, 0.12, 0.06, 0.03, 0.02, 0.01, 0.01][k] * Math.sin(2 * Math.PI * HZ * k * t);
    return 0.5 * on * loud * sum;
});
const hiss = voice.map((v, i) => v * 0.4 + (i / RATE > 0.4 && i / RATE < 1.2 ? 0.3 * Math.sin(2 * Math.PI * 9000 * i / RATE) : 0));
const noisy = voice.map(v => v + 0.03 * noise());
for (const [name, samples] of Object.entries({ voice, hiss, noisy })) await writeFile(resolve(out, `${name}.wav`), wav(samples));

const executablePath = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync) : undefined);
assert.ok(executablePath, 'Set AETHER_QA_BROWSER to a local Chromium browser.');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${resolve(out, 'voice.wav')}`] });
const problems = [], results = {};
try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })).newPage();
    page.on('pageerror', error => problems.push(error.message));
    // Takes stay in the browser: nothing larger than a short question may leave the page.
    page.on('request', sent => { const size = sent.postDataBuffer()?.length ?? 0; if (size > 1000 && !sent.url().startsWith('blob:')) problems.push(`${sent.method()} ${new URL(sent.url()).pathname} sent ${size} bytes`); });
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => { if (payload.length > 10000) problems.push(`A socket sent ${payload.length} bytes`); }));
    await page.addInitScript(() => {
        window.qaContexts = 0; window.qaTracks = [];
        const Native = window.AudioContext; window.AudioContext = class extends Native { constructor(...a) { super(...a); window.qaContexts++; } };
        const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (...a) => { const stream = await ask(...a); window.qaTracks.push(...stream.getTracks()); return stream; };
    });
    const lab = page.getByLabel('Voice Lab Edison sample editor'), button = name => page.getByRole('button', { name, exact: true });
    const open = async () => { await page.goto(`${origin}/#studio=voice`, { waitUntil: 'domcontentloaded' }); await page.reload({ waitUntil: 'domcontentloaded' }); await lab.waitFor({ timeout: 60000 }); };
    const lengths = () => lab.locator('[aria-label="Recorded clips"] span').allTextContents();
    const saved = async want => { await page.waitForFunction(w => [...document.querySelectorAll('[aria-label="Recorded clips"] span')].map(n => n.textContent.trim()).join() === w, want, { timeout: 15000 }).catch(async () => assert.equal((await lengths()).join(), want)); };
    const bring = async name => { await lab.locator('input[type=file]').setInputFiles(resolve(out, `${name}.wav`)); await button('Export WAV').waitFor(); };
    // The key and the scale of the pitch correction are the two menus in the rack. The top bar has a Key as well.
    const control = label => ['Key', 'Scale'].includes(label) ? page.locator('details', { hasText: 'Advanced processing' }).last().locator('select').nth(label === 'Key' ? 0 : 1) : page.getByLabel(label, { exact: true });
    const set = (label, value) => control(label).evaluate((el, v) => {
        Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }, value);
    const exported = async () => { const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), button('Export WAV').click()]); return samplesOf(await readFile(await file.path())); };
    /** Export with these settings, then put them back. */
    const withEffects = async settings => {
        const before = {};
        for (const [label, value] of Object.entries(settings)) { before[label] = await control(label).inputValue(); await set(label, value); }
        const result = await exported();
        for (const [label, value] of Object.entries(before)) await set(label, value);
        return result;
    };

    await open();
    assert.equal(await page.evaluate(() => window.qaContexts + window.qaTracks.length), 0, 'Opening the page starts no sound and no microphone.');
    await bring('voice'); await saved('3.0s');

    // Edits, undo and redo, and what is left after a reload.
    await button('Fade in').click(); await button('Normalize').click();
    await page.getByLabel('Select time range').click();
    const wave = await page.getByLabel('Waveform playhead').boundingBox();
    assert.ok(wave && wave.width > 200, 'The waveform is on the page.');
    await page.mouse.move(wave.x + wave.width * 0.25, wave.y + wave.height / 2); await page.mouse.down();
    await page.mouse.move(wave.x + wave.width * 0.5, wave.y + wave.height / 2, { steps: 6 }); await page.mouse.up();
    await button('Trim').click(); await saved('0.8s'); await button('Undo edit').click(); await saved('3.0s');
    await page.getByLabel('Seek tool').click(); await page.mouse.click(wave.x + wave.width * 0.5, wave.y + wave.height / 2);
    await button('Split').click(); await saved('1.5s,1.5s'); await button('Undo edit').click(); await saved('3.0s');
    await button('Undo edit').click(); await button('Redo edit').click();
    await open(); await saved('3.0s'); await button('Undo edit').click(); await button('Undo edit').click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Undo edit' && !b.disabled));
    results.keptAfterReload = true;

    // Every effect, measured in the exported file.
    await page.getByText('Advanced processing').click();
    const at = 0.5 * RATE, n = 0.4 * RATE, plain = await exported(), base = pitchOf(plain.pcm, plain.rate, at);
    assert.ok(Math.abs(cents(base, HZ)) < 5, `Clean pitch ${base}`); assert.ok(Math.abs(level(plain.pcm, at, at + n) - level(Float64Array.from(voice), at, at + n)) < 0.5, 'Without effects the export is as loud as the take.');
    const check = async (name, settings, measure) => {
        const file = await withEffects(settings);
        try { results[name] = measure(file.pcm, file); } catch (error) { results[name] = `FAILED: ${error.message}`; problems.push(`${name}: ${error.message}`); }
    };
    const near = (value, wanted, off, what) => { assert.ok(Math.abs(value - wanted) <= off, `${what}: ${value.toFixed(2)}, expected ${wanted} ± ${off}`); return +value.toFixed(2); };
    const above = (value, least, what) => { assert.ok(value >= least, `${what}: ${value.toFixed(2)}, expected at least ${least}`); return +value.toFixed(2); };
    await check('octave up, cents', { 'Pitch Shift': 12 }, pcm => near(cents(pitchOf(pcm, RATE, at), HZ), 1200, 12, 'Pitch Shift +12'));
    await check('double speed', { 'Playback Speed': 2 }, pcm => [near(pcm.length / plain.pcm.length, 0.5, 0.02, 'Length'), near(cents(pitchOf(pcm, RATE, 0.15 * RATE), HZ), 0, 12, 'Pitch at double speed')]);
    await check('pulled to A4, cents', { 'Pitch correction': 1 }, pcm => near(cents(pitchOf(pcm, RATE, at), 440), 0, 12, 'Pitch correction'));
    await check('pulled to B flat in F minor, cents', { 'Pitch correction': 1, Key: 5, Scale: 2 }, pcm => near(cents(pitchOf(pcm, RATE, at), 466.16), 0, 15, 'Correction in F minor'));
    await check('harmony a fifth up, dB', { 'Harmony level': 1, 'Harmony interval': 7 }, pcm => above(tone(pcm, HZ * 2 ** (7 / 12), RATE, at, n) - tone(plain.pcm, HZ * 2 ** (7 / 12), RATE, at, n), 20, 'Harmony'));
    await check('formant up: overtone 3 against 1, dB', { 'Formant shift': 1 }, pcm => { const tilt = p => tone(p, HZ * 3, RATE, at, n) - tone(p, HZ, RATE, at, n); near(cents(pitchOf(pcm, RATE, at), HZ), 0, 12, 'Pitch with formant shift'); return above(Math.abs(tilt(pcm) - tilt(plain.pcm)), 1.5, 'Formant shift'); });
    await check('EQ +12 dB at 904 Hz, dB', { 'EQ frequency': 900, 'EQ gain': 12, 'EQ bandwidth Q': 4, 'Limiter ceiling': 0, 'Vocal Gain': 0.3 }, pcm => near(tone(pcm, HZ * 2, RATE, at, n) - tone(pcm, HZ, RATE, at, n) - (tone(plain.pcm, HZ * 2, RATE, at, n) - tone(plain.pcm, HZ, RATE, at, n)), 12, 1.5, 'EQ gain'));
    const range = p => level(p, at, at + n) - level(p, 1.6 * RATE, 2 * RATE);
    await check('compression takes away, dB', { Compression: 1 }, pcm => above(range(plain.pcm) - range(pcm), 4, 'Compression'));
    await check('limiter peak, dBFS', { 'Limiter ceiling': -12 }, pcm => near(20 * Math.log10(pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0)), -12, 0.3, 'Limiter ceiling'));
    await check('effects mix 0 leaves the voice alone, dB', { 'Effects mix': 0, 'Saturation / Drive': 1, 'Space (Reverb)': 0.9 }, pcm => near(level(pcm, at, at + n) - level(plain.pcm, at, at + n), 0, 0.5, 'Effects mix at 0'));
    await check('low cut, dB', { 'EQ Low Cut (HPF)': 1000 }, pcm => above(tone(plain.pcm, HZ, RATE, at, n) - tone(pcm, HZ, RATE, at, n), 10, 'Low cut'));
    await check('high cut, dB', { 'EQ High Cut (LPF)': 2000 }, pcm => above(tone(plain.pcm, HZ * 8, RATE, at, n) - tone(pcm, HZ * 8, RATE, at, n), 8, 'High cut'));
    await check('reverb tail, dB', { 'Space (Reverb)': 0.9 }, pcm => above(level(pcm, 2.5 * RATE, 2.8 * RATE) - level(plain.pcm, 2.5 * RATE, 2.8 * RATE), 30, 'Reverb tail'));
    await bring('hiss'); const hissing = await exported();
    await check('de-esser at 9 kHz, dB', { 'De-essing': 1 }, pcm => above(tone(hissing.pcm, 9000, RATE, at, n) - tone(pcm, 9000, RATE, at, n), 4, 'De-essing'));
    await bring('noisy'); const noised = await exported();
    await check('noise reduction in the pause, dB', { 'Noise reduction': 1 }, pcm => above(level(noised.pcm, 2.6 * RATE, 2.9 * RATE) - level(pcm, 2.6 * RATE, 2.9 * RATE), 10, 'Noise reduction'));

    // The preview plays and stops, and a recording keeps the dry microphone and lets it go.
    await button('Play Processed').click(); await button('Stop Processed').click(); await button('Play Processed').waitFor();
    await button('Record Voice').click(); await page.getByRole('button', { name: /^Stop \([1-9]/ }).click({ timeout: 15000 });
    await page.waitForFunction(() => /^recorded_voice/.test(document.querySelector('[aria-label="Recorded clips"] button')?.textContent.trim() ?? ''), null, { timeout: 15000 });
    await button('Export WAV').waitFor(); const heard = await exported();
    results['recorded pitch, cents'] = near(cents(pitchOf(heard.pcm, heard.rate, Math.round(0.4 * heard.rate)), HZ), 0, 12, 'Recorded pitch');
    assert.deepEqual(await page.evaluate(() => window.qaTracks.map(t => t.readyState)), ['ended'], 'The microphone is off after a recording.');

    // How it looks at the usual window sizes.
    for (const [width, height] of [[1672, 941], [1920, 1080], [1440, 900], [1280, 720], [390, 844]]) {
        await page.setViewportSize({ width, height }); await page.waitForTimeout(250);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 1, `${width} px: ${wide} px too wide`);
        await page.screenshot({ path: resolve(out, `voice-${width}.png`) });
    }
    assert.deepEqual(problems, [], 'Every effect does what it says, and the page has no errors.');
} finally { await browser.close(); await writeFile(resolve(out, 'results.json'), JSON.stringify({ results, problems }, null, 2)); console.log(JSON.stringify(results, null, 1)); }
console.log('The Voice Lab works: import, edits, reload, effects, recording and five window sizes.');
