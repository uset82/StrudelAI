// Run against the existing DJ development server. Browser PCM only, no physical outputs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3163');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Use the local studio.');
const executablePath = process.env.AETHER_QA_BROWSER ?? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium',
].find(existsSync);
const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-first-run', '--no-proxy-server', '--autoplay-policy=user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1672, height: 941 }, acceptDownloads: true });
page.setDefaultTimeout(30000);

await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    const speakers = { kind: 'audiooutput', deviceId: 'default', groupId: 'test-speakers' };
    const headphones = { kind: 'audiooutput', deviceId: 'test-headphones', groupId: 'test-headphones' };
    Object.defineProperties(devices, {
        selectAudioOutput: { value: async () => headphones },
        enumerateDevices: { value: async () => [speakers, headphones] },
    });
    const play = HTMLMediaElement.prototype.play;
    Object.defineProperties(HTMLMediaElement.prototype, {
        sinkId: { get() { return this.testSinkId ?? ''; }, configurable: true },
        setSinkId: { value: async function (id) { this.testSinkId = id; } },
        play: { value: function (...args) {
            if (this.testSinkId === headphones.deviceId) {
                this.muted = true;
                window.testCueStream = this.srcObject;
            }
            return play.apply(this, args);
        } },
    });

    const observers = new WeakMap();
    const connect = AudioNode.prototype.connect;
    function monitor(context, input) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        const silent = context.createGain();
        silent.gain.value = 0;
        connect.call(analyser, silent);
        connect.call(silent, context.destination);
        if (input) connect.call(input, analyser);
        return analyser;
    }
    AudioNode.prototype.connect = function (destination, ...route) {
        const result = connect.call(this, destination, ...route);
        const context = this.context;
        if (context instanceof AudioContext && destination === context.destination) {
            let observer = observers.get(context);
            if (!observer) {
                const splitter = context.createChannelSplitter(2);
                const channels = [monitor(context), monitor(context)];
                for (const [index, analyser] of channels.entries()) {
                    connect.call(splitter, analyser, index);
                }
                observer = { splitter, channels };
                observers.set(context, observer);
            }
            connect.call(this, observer.splitter, route[0] ?? 0, 0);
        }
        return result;
    };

    window.testMeasureDjOutputs = async (duration) => {
        const context = window.getStudioAudioOutput().context;
        const { channels } = observers.get(context);
        const source = window.testCueStream?.active ? context.createMediaStreamSource(window.testCueStream) : null;
        const isolated = source ? monitor(context, source) : null;
        const analysers = [...channels, isolated];
        const buffer = new Float32Array(1024);
        const peak = [0, 0, 0];
        const deadline = performance.now() + duration;
        do {
            for (const [channel, analyser] of analysers.entries()) {
                if (!analyser) continue;
                analyser.getFloatTimeDomainData(buffer);
                for (const value of buffer) peak[channel] = Math.max(peak[channel], Math.abs(value));
            }
            await new Promise(resolve => setTimeout(resolve, 8));
        } while (performance.now() < deadline);
        source?.disconnect();
        isolated?.disconnect();
        return peak;
    };
});

const panel = page.getByRole('region', { name: 'DJ headphone cue' });
const recorder = page.getByRole('region', { name: 'DJ mix recorder' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const headphonesPreview = button(panel, 'Audition in headphones');
const publicPreview = button(panel, 'Audition on main output');
const measure = (duration = 300) => page.evaluate(ms => window.testMeasureDjOutputs(ms), duration);
const loud = value => assert.ok(value > 0.006, `Expected audible output, got ${value}`);
const silent = value => assert.ok(value < 0.00015, `Expected silence, got ${value}`);
async function confirm() {
    const verification = panel.getByRole('checkbox', { name: 'I hear the test only in my headphones.' });
    assert.ok(await verification.isDisabled(), 'The check must follow the tone');
    await button(panel, 'Test cue').click();
    await verification.check();
}

try {
    await page.goto(new URL('/#studio=dj', base).href);
    await button(page, 'Load demo decks').click();
    await page.getByText(/Extended on Deck A, Drama on Deck B/).waitFor();
    await panel.waitFor();

    await button(panel, 'Listen B').click();
    await publicPreview.waitFor();
    await button(panel, 'Split B').click();
    await panel.getByRole('checkbox').waitFor();
    await headphonesPreview.waitFor();
    assert.ok(await headphonesPreview.isDisabled(), 'Private audition requires output verification');
    await confirm();

    // With both decks stopped, the right-hand cable alone hears the preview.
    await button(recorder, 'Start recording').click();
    await button(recorder, 'Stop recording').waitFor();
    await headphonesPreview.click();
    const split = await measure(700);
    silent(split[0]);
    loud(split[1]);
    assert.equal(await page.getByLabel('DJ master peak').textContent(), 'Silent');
    await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
    await panel.getByText(/output changed or audio was interrupted/i).waitFor();
    assert.equal(await publicPreview.count(), 0, 'Stopping private cue discards the audition');
    await page.waitForTimeout(120);
    const lost = await measure();
    silent(lost[0]);
    silent(lost[1]);
    await button(recorder, 'Stop recording').click();
    const saving = page.waitForEvent('download');
    await button(recorder, 'Download WAV').click();
    const file = await saving;
    const wave = await readFile(await file.path());
    assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
    assert.ok(wave.length > 44 + 4000);
    assert.equal(wave.readUInt16LE(22), 2);
    let recordedPeak = 0;
    for (let i = 44; i < wave.length; i += 2) recordedPeak = Math.max(recordedPeak, Math.abs(wave.readInt16LE(i)));
    assert.ok(recordedPeak <= 3, 'Private audition must stay out of the recorded master');

    // With A public and B playing pre-fader, L and R remain distinct.
    const deckA = page.locator('.dj-deck[data-deck="A"]');
    const deckB = page.locator('.dj-deck[data-deck="B"]');
    const crossfader = page.getByLabel('crossfader', { exact: true }).first();
    await crossfader.focus();
    await crossfader.press('Home');
    await button(deckA, 'Play').click();
    const stereo = await measure(650);
    loud(stereo[0]);
    loud(stereo[1]);
    await button(panel, 'Split B').click();
    await panel.getByRole('checkbox').waitFor();
    await button(deckB, 'Play').click();
    const awaitingConfirmation = await measure(500);
    loud(awaitingConfirmation[0]);
    silent(awaitingConfirmation[1]);
    await confirm();
    const playing = await measure(700);
    loud(playing[0]);
    loud(playing[1]);
    await button(panel, 'Turn cue off').click();
    const restored = await measure(500);
    loud(restored[0]);
    loud(restored[1]);
    await button(deckB, 'Pause').click();
    await button(deckA, 'Pause').click();

    await button(panel, 'Choose headphones').click();
    await panel.getByRole('checkbox').waitFor();
    await confirm();
    await button(panel, 'Listen B').click();
    // Wait out the calibration tone so only the decoded preview can satisfy the PCM check.
    await page.waitForTimeout(260);
    await headphonesPreview.click();
    const separate = await measure(700);
    silent(separate[0]);
    silent(separate[1]);
    loud(separate[2]);
    await button(panel, 'Turn cue off').click();

    await button(panel, 'Split B').click();
    await panel.getByRole('checkbox').waitFor();
    await confirm();
    const composer = page.getByLabel('Chat command input');
    await composer.fill('preview deck B for 2 bars');
    await composer.press('Enter');
    const chatMonitor = page.getByRole('region', { name: 'Listen First', exact: true });
    await chatMonitor.getByRole('button', { name: /play preview/i }).click();
    await chatMonitor.getByText('Preview playing in headphones.').waitFor();
    const chatSplit = await measure(650);
    silent(chatSplit[0]);
    loud(chatSplit[1]);
    await button(chatMonitor, 'Discard').click();
    await page.waitForTimeout(120);
    const discarded = await measure(300);
    silent(discarded[0]);
    silent(discarded[1]);
    console.log(JSON.stringify({ split, disconnected: lost, recordedPeak, stereo, awaitingConfirmation, bothPlaying: playing, restored, separate, chatSplit, discarded }));
} finally {
    await browser.close();
}
