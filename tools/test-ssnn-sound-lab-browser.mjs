// Run against Studio: node tools/test-ssnn-sound-lab-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, open as openFile, readFile, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices, webkit } from 'playwright-core';

const url = new URL(process.argv[2] ?? 'http://127.0.0.1:3163');
assert.ok(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname), 'Use a secure Studio origin.');
url.hash = 'studio=ssnn';
const testWebKit = process.argv.includes('--webkit');
const browser = testWebKit ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
        ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
        : undefined),
});

function noteFile() {
    const rate = 32000;
    const frames = rate / 2;
    const file = Buffer.alloc(44 + frames * 2);
    file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8);
    file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
    file.writeUInt32LE(rate, 24); file.writeUInt32LE(rate * 2, 28); file.writeUInt16LE(2, 32);
    file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) {
        const time = i / rate;
        const wave = Math.sin(time * 440 * Math.PI) + 0.29 * Math.sin(time * 880 * Math.PI);
        file.writeInt16LE(Math.round(16000 * wave * Math.min(time / 0.008, 1) * Math.exp(-time / 0.18)), 44 + i * 2);
    }
    return file;
}

const fixtureDirectory = await mkdtemp(join(tmpdir(), 'ssnn-reference-'));
const longRecording = join(fixtureDirectory, 'late-note.wav');
async function makeLongRecording() {
    const dataBytes = 34 * 1024 * 1024;
    const note = noteFile();
    const header = note.subarray(0, 44);
    header.writeUInt32LE(dataBytes + 36, 4);
    header.writeUInt32LE(dataBytes, 40);
    const file = await openFile(longRecording, 'w');
    try {
        await file.truncate(44 + dataBytes);
        await file.write(header, 0, header.length, 0);
        const frames = note.subarray(44);
        await file.write(frames, 0, frames.length, 44 + 91 * 32000 * 2);
    } finally {
        await file.close();
    }
}

try {
    await makeLongRecording();
    for (const device of testWebKit ? ['iPhone 15'] : ['Desktop Chrome', 'Pixel 7']) {
        const page = await browser.newPage({ ...devices[device], reducedMotion: 'reduce' });
        const touch = device === 'Pixel 7' ? await page.context().newCDPSession(page) : undefined;
        if (touch) await touch.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await page.addInitScript(() => {
            const originalPost = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function (message, ...args) {
                if (window.qaHoldSoundSearch && message?.samples instanceof Float32Array) return;
                return originalPost.call(this, message, ...args);
            };
        });
        const uploads = [];
        const errors = [];
        let watchingReference = false;
        page.on('pageerror', error => errors.push(error));
        page.on('request', request => {
            if (watchingReference && request.postDataBuffer()?.length) uploads.push(request.url());
        });
        await page.goto(url.href);
        const open = page.getByRole('button', { name: 'Match sound' });
        await open.click({ timeout: 45000 });
        const lab = page.getByRole('dialog', { name: 'Match sound' });
        assert.ok(await lab.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1), 'The lab must fit the viewport.');
        const hasWebAudio = await page.evaluate(() => typeof AudioContext === 'function' && typeof OfflineAudioContext === 'function');
        const input = lab.getByLabel('Reference audio file');
        const startField = lab.getByRole('spinbutton', { name: 'Reference start' });
        const endField = lab.getByRole('spinbutton', { name: 'Reference end' });
        const playSelection = lab.getByRole('button', { name: 'Play selection' });
        const autoTrim = lab.getByRole('button', { name: 'Auto trim' });
        const find = lab.getByRole('button', { name: 'Find matches' });
        const ready = lab.getByText(/^\d+ matches ready\.$/);
        const fixture = { name: 'local-220.wav', mimeType: 'audio/wav', buffer: noteFile() };
        async function measureSearch() {
            const start = performance.now();
            await find.click();
            await lab.getByText('Best match', { exact: true }).waitFor({ timeout: 30000 });
            const first = Math.round(performance.now() - start);
            await ready.waitFor({ timeout: 30000 });
            return { first, finish: Math.round(performance.now() - start) };
        }
        watchingReference = true;
        await input.setInputFiles(longRecording);
        await lab.getByText('late-note.wav', { exact: true }).waitFor({ timeout: 45000 });
        const initialStart = Number(await startField.inputValue());
        const initialEnd = Number(await endField.inputValue());
        assert.ok(initialStart >= 90.85 && initialStart < 91.08, `Auto trim missed the note starting at 91 s: ${initialStart}`);
        assert.ok(initialEnd >= 91.3 && initialEnd < 92, `Auto trim missed the note release: ${initialEnd}`);
        await endField.fill('92.550');
        await endField.press('Enter');
        assert.equal(await endField.inputValue(), '92.550');
        await autoTrim.click();
        assert.ok(Math.abs(Number(await endField.inputValue()) - initialEnd) < 0.03, 'Auto trim removes trailing silence after a manual edit.');
        const endHandle = lab.getByRole('slider', { name: 'Trim end handle' });
        assert.ok(await endHandle.evaluate(handle => {
            const track = handle.parentElement;
            const canvas = track.querySelector('canvas');
            return Math.abs(canvas.clientHeight - track.clientHeight) <= 1;
        }), 'The detail waveform must stay inside its track.');
        await endHandle.press('ArrowRight');
        assert.ok(Number(await endField.inputValue()) > initialEnd, 'The waveform handle moves the end.');
        await autoTrim.click();
        const move = lab.getByRole('slider', { name: 'Move trim selection' });
        await move.scrollIntoViewIfNeeded();
        const box = await move.boundingBox();
        assert.ok(box);
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        if (touch) {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
            await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 12, y }] });
            await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else if (!testWebKit) {
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x - 12, y, { steps: 3 });
            await page.mouse.up();
        }
        if (!testWebKit) {
            const movedStart = Number(await startField.inputValue());
            const movedEnd = Number(await endField.inputValue());
            assert.ok(movedStart < initialStart - 0.02 && movedEnd < initialEnd - 0.02, 'Dragging moves both selection boundaries.');
            assert.ok(Math.abs(movedEnd - movedStart - (initialEnd - initialStart)) < 0.002, 'Dragging keeps the clip length.');
            await autoTrim.click();
        }
        assert.ok(await lab.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1), 'The waveform must fit the viewport.');
        await lab.getByText('late-note.wav', { exact: true }).scrollIntoViewIfNeeded();
        if (process.env.AETHER_QA_ARTIFACTS) await page.screenshot({ path: `${process.env.AETHER_QA_ARTIFACTS}/${device.replaceAll(' ', '-')}-trim.png` });
        if (testWebKit && !hasWebAudio) {
            console.log(`${device}: loaded and trimmed a 34 MiB WAV. Playback skipped because this WebKit build omits Web Audio.`);
            await page.close();
            continue;
        }
        await playSelection.click();
        const lateMatch = await measureSearch();
        assert.match(await lab.getByText(/pitch confidence/).innerText(), /2(?:19|20)\.\d Hz/);
        console.log(`${device}: a 34 MiB WAV was trimmed to the late note and matched in ${lateMatch.finish} ms without an upload.`);

        await input.setInputFiles({ name: 'bad.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(50) });
        await lab.getByRole('alert').filter({ hasText: 'could not be opened' }).waitFor();
        if (device === 'Desktop Chrome') {
            await input.setInputFiles('public/dj-demo/drama.mp3');
            await lab.getByText('drama.mp3', { exact: true }).waitFor();
            await lab.getByRole('region', { name: 'Reference sound' }).evaluate((region, { name, mimeType, bytes }) => {
                const transfer = new DataTransfer();
                transfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
                region.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
            }, { name: fixture.name, mimeType: fixture.mimeType, bytes: [...fixture.buffer] });
        } else {
            await input.setInputFiles(fixture);
        }
        await lab.getByText('local-220.wav').waitFor();
        await page.evaluate(() => { window.qaHoldSoundSearch = true; });
        await find.click();
        await lab.getByRole('button', { name: 'Cancel search' }).click();
        await lab.getByText('Search cancelled.').waitFor();
        await page.evaluate(() => { window.qaHoldSoundSearch = false; });
        const pitched = await measureSearch();
        assert.match(await lab.getByText(/pitch confidence/).innerText(), /220\.\d Hz/);
        await playSelection.click();
        await lab.getByRole('button', { name: 'Play match 1' }).click();
        await lab.getByRole('button', { name: 'Use match 1' }).click();
        await lab.getByRole('spinbutton', { name: 'FM depth value' }).fill('0.12');
        await lab.getByRole('spinbutton', { name: 'FM depth value' }).press('Enter');
        await lab.getByRole('button', { name: 'Audition octave up' }).click();
        await lab.getByRole('button', { name: 'Branch 2', exact: true }).click();
        await lab.getByRole('slider', { name: 'Branch growth' }).focus();
        await lab.getByRole('slider', { name: 'Branch growth' }).press('End');
        await lab.getByRole('button', { name: 'Hear variation' }).click();
        await lab.getByRole('button', { name: 'Plant as seed' }).click();
        await lab.getByLabel('Target mixer column').selectOption('1');
        assert.ok(await lab.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1), 'The lab must fit the viewport.');
        if (process.env.AETHER_QA_ARTIFACTS) await page.screenshot({ path: `${process.env.AETHER_QA_ARTIFACTS}/${device.replaceAll(' ', '-')}-matches.png` });
        await lab.getByRole('button', { name: 'Apply patch' }).click();
        assert.equal(await page.getByLabel('Column 2 engine', { exact: true }).inputValue(), 'gene');
        watchingReference = false;

        const exported = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export', exact: true }).click();
        const download = await exported;
        const document = JSON.parse(await readFile(await download.path(), 'utf8'));
        assert.equal((document.ssnn ?? document.patch ?? document.state ?? document.preset).columns[1].genePatch.kind, 'pitched');
        await page.reload();
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import', exact: true }).click();
        await (await chooser).setFiles(await download.path());
        await page.waitForFunction(() => document.querySelector('[aria-label="Column 2 engine"]')?.value === 'gene');

        await page.getByRole('button', { name: 'Run SSNN', exact: true }).click();
        await page.getByRole('button', { name: 'Stop SSNN', exact: true }).waitFor();
        await open.click();
        watchingReference = true;
        await input.setInputFiles(fixture);
        await lab.getByText('local-220.wav').waitFor();
        await page.evaluate(() => { window.qaHoldSoundSearch = true; });
        await find.click();
        await lab.getByRole('button', { name: 'Cancel search' }).waitFor();
        await input.setInputFiles('public/studio-sounds/rock-v1/snare-soft-1.wav');
        await lab.getByText('snare-soft-1.wav').waitFor();
        await page.evaluate(() => { window.qaHoldSoundSearch = false; });
        await lab.getByRole('button', { name: 'Drum hit', exact: true }).click();
        await ready.waitFor({ state: 'hidden' });
        const drum = await measureSearch();
        await lab.getByRole('button', { name: 'Play match 1' }).click();
        assert.equal(await lab.getByText(/pitch confidence/).count(), 0);
        await lab.getByRole('button', { name: 'Close sound match' }).click();
        await page.getByRole('button', { name: 'Stop SSNN', exact: true }).click();
        assert.deepEqual(uploads, []);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(`${device}: local pitch and drum matching, cancellation, A/B, edits, branches and preset round-trip passed.`);
        console.log(`  Click to first / final match: synth ${pitched.first}/${pitched.finish} ms, drum ${drum.first}/${drum.finish} ms.`);
    }
} finally {
    await browser.close();
    if (existsSync(longRecording)) await unlink(longRecording);
    await rmdir(fixtureDirectory);
}
