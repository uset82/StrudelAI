// Arrange in a hidden, muted browser: cold load, menus, mixer keys, the sound of the mixer, clip edits and five window sizes.
// Usage: node tools/test-living-arrangement-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const baseUrl = (process.argv[2] ?? 'http://127.0.0.1:3163').replace(/\/+$/, '');
const parsed = new URL(baseUrl);
assert.ok(
    parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname),
    'Run browser QA against a local loopback server only.',
);

const outDir = resolve(process.env.ARRANGE_QA_OUT_DIR ?? 'scratch/arrange-qa');
await mkdir(outDir, { recursive: true });

const executablePath =
    process.env.AETHER_QA_BROWSER ??
    (process.platform === 'win32'
        ? [
              'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
              'C:/Program Files/Google/Chrome/Application/chrome.exe',
          ].find(existsSync)
        : undefined);
assert.ok(executablePath, 'No local Chromium/Edge executable found. Set AETHER_QA_BROWSER.');

const VIEWPORTS = [
    { name: '1672x941', width: 1672, height: 941 },
    { name: '1920x1080', width: 1920, height: 1080 },
    { name: '1440x900', width: 1440, height: 900 },
    { name: '1280x720', width: 1280, height: 720 },
    { name: '390x844', width: 390, height: 844 },
];

const report = {
    url: `${baseUrl}/#studio=arrange`,
    testedAt: new Date().toISOString(),
    coldLoad: null,
    assets: [],
    mixer: null,
    playback: null,
    editing: null,
    viewports: {},
    consoleErrors: [],
    pageErrors: [],
};

const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--autoplay-policy=no-user-gesture-required',
        '--mute-audio',
        '--use-gl=swiftshader',
        '--enable-unsafe-swiftshader',
    ],
});

try {
    const context = await browser.newContext({ viewport: { width: 1672, height: 941 }, deviceScaleFactor: 1 });
    await context.addInitScript(() => {
        // Spy on cold AudioContext / Worker creation and tap master AudioContext destination PCM
        window.__qaAudioContexts = [];
        window.__qaWorkerCount = 0;
        window.__qaPcmPeak = 0;
        window.__qaPcmRms = 0;

        const NativeWorker = window.Worker;
        if (NativeWorker) {
            window.Worker = function (...args) {
                window.__qaWorkerCount += 1;
                return new NativeWorker(...args);
            };
            window.Worker.prototype = NativeWorker.prototype;
        }

        const OrigAudioContext = window.AudioContext || window.webkitAudioContext;
        if (OrigAudioContext) {
            const Patched = function (...args) {
                const ctx = new OrigAudioContext(...args);
                window.__qaAudioContexts.push(ctx);
                const origConnect = AudioNode.prototype.connect;
                if (!ctx.__qaTapped) {
                    ctx.__qaTapped = true;
                    const tapAnalyser = ctx.createAnalyser();
                    tapAnalyser.fftSize = 1024;
                    const buf = new Float32Array(tapAnalyser.fftSize);
                    ctx.__qaTapAnalyser = tapAnalyser;
                    ctx.__qaReadPcm = () => {
                        tapAnalyser.getFloatTimeDomainData(buf);
                        let sum = 0;
                        let peak = 0;
                        for (let i = 0; i < buf.length; i++) {
                            const v = Math.abs(buf[i]);
                            if (v > peak) peak = v;
                            sum += v * v;
                        }
                        const rms = Math.sqrt(sum / buf.length);
                        if (peak > window.__qaPcmPeak) window.__qaPcmPeak = peak;
                        if (rms > window.__qaPcmRms) window.__qaPcmRms = rms;
                        return { peak, rms };
                    };
                    const dest = ctx.destination;
                    AudioNode.prototype.connect = function (target, ...rest) {
                        if (target === dest && this !== tapAnalyser) {
                            try { origConnect.call(this, tapAnalyser); } catch { /* ignore */ }
                        }
                        return origConnect.call(this, target, ...rest);
                    };
                    // The studio puts its limiter in later. Follow it, or the sound before the limiter is counted too.
                    const origDisconnect = AudioNode.prototype.disconnect;
                    AudioNode.prototype.disconnect = function (...args) {
                        if (args[0] === dest) try { origDisconnect.call(this, tapAnalyser); } catch { /* it was not connected */ }
                        return origDisconnect.apply(this, args);
                    };
                    // The analyser is a passive tap. Connecting it to the speakers would double the mix.
                    const split = ctx.createChannelSplitter(2);
                    origConnect.call(tapAnalyser, split);
                    const channels = [0, 1].map(index => {
                        const analyser = ctx.createAnalyser();
                        analyser.fftSize = 2048;
                        origConnect.call(split, analyser, index);
                        const whole = ctx.createAnalyser();
                        whole.fftSize = 32768;
                        origConnect.call(split, whole, index);
                        return { analyser, samples: new Float32Array(analyser.fftSize), whole, long: new Float32Array(whole.fftSize) };
                    });
                    // The power of the next seconds, quarter by quarter without a gap.
                    ctx.__qaPower = async seconds => {
                        const block = ctx.sampleRate / 4, begin = ctx.currentTime;
                        let sum = 0;
                        for (let quarter = 1; quarter <= seconds * 4; quarter++) {
                            while (ctx.currentTime < begin + quarter / 4) await new Promise(next => setTimeout(next, 5));
                            const late = Math.round((ctx.currentTime - begin - quarter / 4) * ctx.sampleRate);
                            for (const { whole, long } of channels) {
                                whole.getFloatTimeDomainData(long);
                                const end = long.length - late;
                                if (end < block) throw new Error('The computer was too busy to measure the sound.');
                                for (let i = end - block; i < end; i++) sum += long[i] ** 2;
                            }
                        }
                        return sum / (seconds * ctx.sampleRate);
                    };
                    ctx.__qaStereoRms = () => channels.map(({ analyser, samples }) => {
                        analyser.getFloatTimeDomainData(samples);
                        return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
                    });
                }
                return ctx;
            };
            Patched.prototype = OrigAudioContext.prototype;
            window.AudioContext = Patched;
            if (window.webkitAudioContext) window.webkitAudioContext = Patched;
        }
    });

    const page = await context.newPage();
    const failedRequests = [];
    page.on('response', (res) => {
        if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });
    page.on('console', (msg) => {
        if (msg.type() === 'error') report.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
        report.pageErrors.push(String(err));
    });

    console.log(`[QA] Loading ${baseUrl}/#studio=arrange ...`);
    await page.goto(`${baseUrl}/#studio=arrange`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForSelector('.studio-playlist', { timeout: 30_000 });
    await page.waitForSelector('[data-testid="arrangement-console-mixer"]', { timeout: 20_000 });
    await page.waitForTimeout(1200);

    // 1. Cold-load invariants (zero AudioContext, zero Worker before clicking Play)
    report.coldLoad = await page.evaluate(() => ({
        audioContexts: window.__qaAudioContexts.length,
        workers: window.__qaWorkerCount,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
    }));
    console.log('[QA] Cold load:', report.coldLoad);
    assert.equal(report.coldLoad.audioContexts, 0, 'Expected 0 cold AudioContexts before interaction');
    assert.equal(report.coldLoad.workers, 0, 'Expected 0 cold Workers before interaction');
    assert.ok(report.coldLoad.overflowX <= 1, `Horizontal overflow at 1672x941: ${report.coldLoad.overflowX}px`);

    // 2. Verify all Blender WebP assets loaded cleanly
    report.assets = await page.evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll('img')).map((img) => ({
            src: img.getAttribute('src'),
            complete: img.complete,
            w: img.naturalWidth,
            h: img.naturalHeight,
        }));
        const urls = [
            '/models/arrange/knob-brass.webp',
            '/models/arrange/fader-cap-brass.webp',
            '/garden/foliage-left.webp',
            '/garden/arrange-vine-top.webp',
        ];
        const fetched = [];
        for (const u of urls) {
            const res = await fetch(u);
            fetched.push({ url: u, status: res.status, bytes: Number(res.headers.get('content-length') || 0) });
        }
        return { brokenImgs: imgs.filter((i) => !i.complete || i.w === 0), totalImgs: imgs.length, fetched };
    });
    console.log('[QA] Assets:', JSON.stringify(report.assets));
    assert.equal(report.assets.brokenImgs.length, 0, `Broken <img> assets: ${JSON.stringify(report.assets.brokenImgs)}`);
    for (const f of report.assets.fetched) {
        assert.equal(f.status, 200, `Asset ${f.url} failed with HTTP ${f.status}`);
    }

    // 3. Verify Hardware Console Mixer readouts & controls
    report.mixer = await page.evaluate(() => {
        const strips = Array.from(document.querySelectorAll('[data-mixer-strip]')).map((el) => ({
            id: el.getAttribute('data-mixer-strip'),
            readout: el.querySelector('output')?.textContent?.trim() ?? '',
            knobs: el.querySelectorAll('[role="slider"]').length,
        }));
        const masterReadout = document.querySelector('[data-mixer-master] output')?.textContent?.trim() ?? '';
        const spectrumBars = document.querySelectorAll('[data-master-spectrum] span span').length;
        const stereoBars = document.querySelectorAll('[data-master-output-meters] [data-zone]').length;
        return { strips, masterReadout, spectrumBars, stereoBars };
    });
    console.log('[QA] Mixer:', JSON.stringify(report.mixer));
    assert.ok(report.mixer.strips.length >= 5, 'Expected at least 5 channel strips');
    assert.equal(report.mixer.masterReadout, '0.0 dB', `Expected Master readout 0.0 dB, got ${report.mixer.masterReadout}`);
    assert.equal(report.mixer.spectrumBars, 16, 'Expected 16 spectrum bands');
    assert.equal(report.mixer.stereoBars, 20, 'Expected 10 L + 10 R stereo LED segments');

    // Capture clean idle desktop shot at 1672x941
    await page.screenshot({ path: resolve(outDir, 'arrange_1672x941_idle.png') });

    const clipsBeforeInsert = await page.locator('.playlist-clip').count();
    await page.getByRole('button', { name: 'Add clip', exact: true }).click();
    assert.equal(await page.locator('.playlist-clip').count(), clipsBeforeInsert + 1);
    await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
    const loopPreset = page.getByRole('button', { name: 'Loop range presets' });
    await loopPreset.click();
    await page.getByRole('menuitem', { name: 'Loop 1–4' }).click();
    assert.match(await page.locator('.playlist-loop-btn').innerText(), /1–4/);
    await loopPreset.click();
    await page.getByRole('menuitem', { name: 'Loop 1–8' }).click();
    const exportButton = page.getByRole('button', { name: 'Export or import project' });
    await exportButton.click();
    const file = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export Project (.json)' }).click();
    assert.match((await file).suggestedFilename(), /\.json$/);
    const addTrack = page.getByRole('button', { name: 'Add track', exact: true });
    await addTrack.click();
    const trackChoices = page.getByRole('menu', { name: 'Track type' });
    const laneCount = await page.locator('[data-lane-row]').count();
    await trackChoices.getByRole('menuitem').first().press('Enter');
    assert.equal(await page.locator('[data-lane-row]').count(), laneCount + 1);
    await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
    assert.equal(await page.locator('[data-lane-row]').count(), laneCount);

    const drums = page.locator('[data-mixer-strip="lane-drums"]');
    const fader = drums.getByRole('slider', { name: 'Drums volume' });
    await fader.press('End');
    assert.equal(await fader.getAttribute('aria-valuetext'), '+3.5 dB');
    await fader.press('Home');
    assert.match(await fader.getAttribute('aria-valuetext'), /∞/);
    await fader.press('Enter');
    assert.equal(await fader.getAttribute('aria-valuetext'), '0.0 dB');
    const mute = drums.getByRole('button', { name: 'Mute Drums' });
    await mute.press('Space');
    assert.equal(await mute.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.wb-play').getAttribute('aria-label'), 'Play');
    await mute.press('Space');

    // 4. Play the song and read the real output, the channel meters and the spectrum.
    const playBtn = page.locator('.wb-transport-controls button.wb-play');
    await playBtn.click();
    await page.waitForTimeout(2600);

    const pcmSamples = [];
    for (let i = 0; i < 12; i++) {
        const snap = await page.evaluate(() => {
            let maxPeak = window.__qaPcmPeak || 0;
            let maxRms = window.__qaPcmRms || 0;
            for (const ctx of window.__qaAudioContexts || []) {
                if (ctx.__qaReadPcm) {
                    const r = ctx.__qaReadPcm();
                    if (r.peak > maxPeak) maxPeak = r.peak;
                    if (r.rms > maxRms) maxRms = r.rms;
                }
            }
            const litChannelSegs = Array.from(document.querySelectorAll('[data-meter-lane] span')).filter(
                (el) => Number.parseFloat(el.style.opacity || '0') > 0.5,
            ).length;
            const activeSpecBars = Array.from(document.querySelectorAll('[data-master-spectrum] span span')).filter(
                (el) => {
                    const m = /scaleY\(([^)]+)\)/.exec(el.style.transform || '');
                    return m ? Number.parseFloat(m[1]) > 0.08 : false;
                },
            ).length;
            const pos = document.querySelector('[data-studio-position]')?.textContent?.trim() ?? '';
            return { maxPeak, maxRms, litChannelSegs, activeSpecBars, pos, ctxStates: (window.__qaAudioContexts || []).map(c => c.state) };
        });
        pcmSamples.push(snap);
        await page.waitForTimeout(180);
    }
    const peakSample = pcmSamples.reduce((best, cur) => (cur.maxPeak > best.maxPeak ? cur : best), pcmSamples[0]);
    const maxLitLeds = Math.max(...pcmSamples.map((s) => s.litChannelSegs));
    const maxSpecBars = Math.max(...pcmSamples.map((s) => s.activeSpecBars));
    report.playback = {
        peakPcm: Number(peakSample.maxPeak.toFixed(4)),
        rmsPcm: Number(peakSample.maxRms.toFixed(4)),
        maxLitChannelLeds: maxLitLeds,
        maxActiveSpectrumBars: maxSpecBars,
        position: peakSample.pos,
        ctxStates: peakSample.ctxStates,
    };
    console.log('[QA] Live Playback:', report.playback);
    assert.ok(report.playback.peakPcm > 0.005, `Expected real audible PCM > 0.005, got ${report.playback.peakPcm}`);
    assert.ok(report.playback.maxLitChannelLeds > 0, 'Expected real live per-channel LED meters to light up during playback');
    assert.ok(report.playback.maxActiveSpectrumBars > 0, 'Expected real live 16-band FFT spectrum bars during playback');

    await page.screenshot({ path: resolve(outDir, 'arrange_1672x941_hero_live.png') });

    // Measure speaker-bound PCM after the smoothing ramps settle. The default drum clip plays
    // throughout the loop, so hard-panning it makes the mono fold-down unambiguous.
    async function readStereo() {
        await page.waitForTimeout(350);
        return page.evaluate(async () => {
            const maxima = [0, 0];
            for (let i = 0; i < 12; i++) {
                for (const ctx of window.__qaAudioContexts) {
                    if (ctx.state !== 'running') continue;
                    const sample = ctx.__qaStereoRms();
                    maxima.forEach((value, index) => { maxima[index] = Math.max(value, sample[index]); });
                }
                await new Promise(resolve => setTimeout(resolve, 55));
            }
            return maxima;
        });
    }
    const master = page.locator('[data-mixer-master]');
    const balance = master.getByRole('slider', { name: 'Master stereo balance' });
    await balance.press('End');
    const right = await readStereo();
    assert.ok(right[1] > 0.003 && right[0] < right[1] * 0.02, `Master hard right: ${right}`);
    await balance.press('Enter');
    const masterMute = master.getByRole('button', { name: 'Mute master output' });
    await masterMute.click();
    const silent = await readStereo();
    assert.ok(Math.max(...silent) < 0.0002, `Muted master is audible: ${silent}`);
    await masterMute.click();
    const solo = drums.getByRole('button', { name: 'Solo Drums' });
    const pan = drums.getByRole('slider', { name: 'Drums pan' });
    await solo.click();
    await pan.press('Home');
    const left = await readStereo();
    assert.ok(left[0] > 0.003 && left[1] < left[0] * 0.02, `Isolated drums hard left: ${left}`);
    const mono = master.getByRole('button', { name: 'Master mono check' });
    await mono.click();
    const folded = await readStereo();
    assert.ok(folded[0] > 0.003 && Math.abs(folded[0] - folded[1]) < folded[0] * 0.02, `Mono fold-down: ${folded}`);
    await mono.click();
    await pan.press('Enter');

    // Only the drums play. The top of the fader is 3.5 dB above 0 dB, so the level rises by a half.
    // Measure two whole bars (4 s at 120 BPM): single moments of a drum loop differ too much.
    const level = async () => {
        await page.waitForTimeout(350);
        return page.evaluate(async () => Math.sqrt(await window.__qaAudioContexts.find(context => context.state === 'running').__qaPower(4)));
    };
    const volume = drums.getByRole('slider', { name: 'Drums volume' });
    await volume.press('Enter');
    const unity = await level();
    await volume.press('End');
    const loud = await level();
    assert.ok(Math.abs(20 * Math.log10(loud / unity) - 3.52) < 0.5, `Fader from 0 to +3.5 dB changed the sound by ${20 * Math.log10(loud / unity)} dB`);
    await solo.click();

    // Everything up: the studio limiter still holds the speakers at -1 dBFS.
    for (const fader of await page.locator('[data-mixer-strip] [role="slider"][aria-label$=" volume"], [data-mixer-master] [role="slider"][aria-label*="volume" i]').all()) await fader.press('End');
    await page.evaluate(() => { for (const ctx of window.__qaAudioContexts) ctx.__qaReadPcm?.(); window.__qaPcmPeak = 0; });
    let hottest = 0;
    for (let i = 0; i < 25; i++) {
        hottest = Math.max(hottest, await page.evaluate(() => Math.max(0, ...window.__qaAudioContexts.map(ctx => ctx.state === 'running' ? ctx.__qaReadPcm?.().peak ?? 0 : 0))));
        await page.waitForTimeout(60);
    }
    assert.ok(hottest > 0.2 && hottest <= 0.8925, `Peak with every fader up: ${hottest}`);
    report.playback.stereo = { right, silent, left, folded, faderDb: 20 * Math.log10(loud / unity), hottest };
    console.log('[QA] Mixer sound:', JSON.stringify(report.playback.stereo));

    // Stop playback before interactive editing & multi-viewport sweep
    await page.locator('.wb-transport-controls button[aria-label="Stop"]').click();
    await page.waitForTimeout(300);

    // 6. Test Split tool on Beat clip & Mixer Mute/Gain interaction
    const beforeClips = await page.locator('.playlist-clip').count();
    await page.locator('button[aria-label="Split tool"]').click();
    const drumsClip = page.locator('[data-lane-row="lane-drums"] .playlist-clip').first();
    const box = await drumsClip.boundingBox();
    if (box) {
        await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
        await page.waitForTimeout(250);
    }
    const afterSplitClips = await page.locator('.playlist-clip').count();
    await page.locator('button[aria-label="Select tool"]').click();

    // Test Mute button on Drums strip
    const muteDrums = page.locator('[data-mixer-strip="lane-drums"] button[aria-label="Mute Drums"]');
    await muteDrums.click();
    const drumsMutedReadout = await page.locator('[data-mixer-strip="lane-drums"] output').textContent();
    await muteDrums.click(); // restore

    // Undo takes the split back.
    await page.locator('.wb-transport-controls button[aria-label="Undo"]').click();
    await page.waitForTimeout(200);

    report.editing = { beforeClips, afterSplitClips, drumsMutedReadout: drumsMutedReadout?.trim() };
    console.log('[QA] Editing:', report.editing);
    assert.ok(afterSplitClips > beforeClips, `Split tool should increase clip count (${beforeClips} -> ${afterSplitClips})`);
    assert.equal(drumsMutedReadout?.trim(), 'MUTE', 'Muting Drums strip should show MUTE readout');

    // 7. Capture remaining 4 target viewports & check zero horizontal overflow
    for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(350);
        const metrics = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
        }));
        report.viewports[vp.name] = metrics;
        const shotName = `arrange_${vp.name}.png`;
        await page.screenshot({ path: resolve(outDir, shotName) });
        console.log(`[QA] Viewport ${vp.name}:`, metrics);
        assert.ok(metrics.overflowX <= 1, `Horizontal overflow at ${vp.name}: ${metrics.overflowX}px`);
    }

    if (failedRequests.length > 0) console.log('[QA] Failed HTTP responses:', failedRequests);
    // Filter out benign optional local socket.io/musicgen requests when running Next dev standalone
    const fatalFailed = failedRequests.filter((u) => !/\/socket\.io\/|favicon|localhost:5001/i.test(u));
    const fatalConsole = report.consoleErrors.filter(
        (text) => !/socket\.io|favicon|ERR_CONNECTION_REFUSED.*5001/i.test(text)
            && !(fatalFailed.length === 0 && /status of 400 \(Bad Request\)/i.test(text)),
    );
    report.failedRequests = failedRequests;
    assert.equal(report.pageErrors.length, 0, `Uncaught page errors: ${report.pageErrors.join(' | ')}`);
    assert.equal(fatalFailed.length, 0, `Unexpected HTTP errors: ${fatalFailed.join(' | ')}`);
    assert.equal(fatalConsole.length, 0, `Console errors: ${fatalConsole.join(' | ')}`);

    await writeFile(resolve(outDir, 'qa-report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log('[QA] ALL CHECKS PASSED! Report saved to', resolve(outDir, 'qa-report.json'));
} finally {
    await browser.close();
}
