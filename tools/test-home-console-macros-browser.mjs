// Hidden, muted Chromium end-to-end verification for Task C (Home console):
// - Cold-load silence (0 AudioContexts, 0 microphone prompts) & zero cold blue
// - Play / Stop on Home + Home and Code showing the same tempo and Strudel code
// - Real recorded PCM audio proof for every hardware control (level, filter, resonance,
//   delay, reverb, room, pitch) and every OLED performance macro (dub_throw, filter_rise,
//   build_16, vinyl_brake, nudge_down, nudge_up), plus return-to-baseline verification
// - Master limiter ceiling <= -1.0 dBFS on an overdriven mix with all macros at maximum
// - Four viewport layout checks & screenshots: 1920x1080, 1440x900, 1280x720, 390x844
//
// Usage: node tools/test-home-console-macros-browser.mjs http://127.0.0.1:3182
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3182');
assert.ok(
    base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname),
    'Run Home console browser QA against a local loopback server only.',
);

const outDir = resolve(process.env.STRUDEL_QA_EVIDENCE_DIR ?? 'scratch/taskC-qa');
await mkdir(outDir, { recursive: true });

const FORBIDDEN_RGB = [
    '#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
    '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0',
].map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
});

const chrome =
    process.env.AETHER_QA_BROWSER ??
    (process.platform === 'win32'
        ? [
              'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
              'C:/Program Files/Google/Chrome/Application/chrome.exe',
          ].find(existsSync)
        : 'chromium');
assert.ok(chrome, 'No local Chromium/Edge executable found. Set AETHER_QA_BROWSER.');

const profile = await mkdtemp(join(tmpdir(), 'strudel-home-macros-qa-'));
const browser = spawn(
    chrome,
    [
        '--headless=new',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--no-proxy-server',
        '--remote-debugging-port=0',
        '--window-size=1440,900',
        '--use-gl=swiftshader',
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=user-gesture-required',
        `--user-data-dir=${profile}`,
        'about:blank',
    ],
    { windowsHide: true, stdio: 'ignore' },
);

let startupError;
browser.on('error', (err) => {
    startupError = err;
});

async function waitFor(label, check, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    let lastErr;
    while (Date.now() < deadline) {
        if (startupError) throw startupError;
        try {
            const val = await check();
            if (val) return val;
        } catch (err) {
            lastErr = err;
        }
        await delay(100);
    }
    throw new Error(`Timed out waiting for: ${label}`, { cause: lastErr });
}

let socket;
const report = {
    url: base.href,
    testedAt: new Date().toISOString(),
    coldLoad: null,
    homeCodeSync: null,
    hardwareControls: {},
    performanceMacros: {},
    limiterStress: null,
    viewports: {},
};

try {
    const port = await waitFor('DevToolsActivePort', async () =>
        (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(),
    );
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const target = pages.find((p) => p.type === 'page' && p.url === 'about:blank') ?? pages.find((p) => p.type === 'page');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    const send = (method, params = {}) =>
        new Promise((done, fail) => {
            const id = ++seq;
            const timer = setTimeout(() => {
                pending.delete(id);
                fail(new Error(`CDP ${method} timed out`));
            }, 30_000);
            pending.set(id, { done, fail, timer });
            socket.send(JSON.stringify({ id, method, params }));
        });

    socket.addEventListener('message', ({ data }) => {
        const msg = JSON.parse(data);
        const task = pending.get(msg.id);
        if (!task) return;
        pending.delete(msg.id);
        clearTimeout(task.timer);
        if (msg.error) task.fail(new Error(msg.error.message));
        else task.done(msg.result);
    });

    const read = async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true,
        });
        if (exceptionDetails) {
            throw new Error(result?.description ?? exceptionDetails.text ?? 'Runtime.evaluate error');
        }
        return result.value;
    };

    const setViewport = (width, height, mobile = width < 768) =>
        send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });

    const shoot = async (name) => {
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const fullPath = join(outDir, name);
        await writeFile(fullPath, Buffer.from(data, 'base64'));
        return fullPath;
    };

    const click = async (expr, label) => {
        const pt = await waitFor(label, () =>
            read(`(() => {
                const el = ${expr};
                if (!el || !el.getClientRects().length) return null;
                el.scrollIntoView({ block: 'center', inline: 'center' });
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            })()`),
        );
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    };

    await send('Page.enable');
    await send('Runtime.enable');

    // Instrument AudioContext, destination connections, and microphone requests BEFORE page scripts execute.
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            const spy = {
                audioContexts: [],
                audioOutputs: [],
                micCalls: 0,
            };
            window.__qaHomeSpy = spy;
            const OrigAC = window.AudioContext || window.webkitAudioContext;
            if (OrigAC) {
                const Wrapped = function(...args) {
                    const ctx = new OrigAC(...args);
                    spy.audioContexts.push(ctx);
                    return ctx;
                };
                Wrapped.prototype = OrigAC.prototype;
                Object.setPrototypeOf(Wrapped, OrigAC);
                window.AudioContext = Wrapped;
                if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
            }
            const origConnect = AudioNode.prototype.connect;
            AudioNode.prototype.connect = function(dest, ...rest) {
                if (dest && dest === this.context?.destination) {
                    spy.audioOutputs.push(this);
                }
                return origConnect.call(this, dest, ...rest);
            };
            if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
                const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = (...args) => {
                    spy.micCalls += 1;
                    return origGum(...args);
                };
            }
        })();`,
    });

    await send('Page.navigate', { url: new URL('/', base).href });
    await waitFor(
        'Home console ready',
        () => read(`document.readyState === 'complete' && Boolean(document.querySelector('[data-testid="turntable-oled"]')) && Boolean(document.querySelector('[data-testid="home-deck-transport"]'))`),
        60_000,
    );
    await waitFor('3D turntable rig ready', () => read(`Boolean(window.__strudelWorkstation3D?.ready)`), 30_000);
    await delay(500);

    // 1. Cold-load invariants: 0 AudioContexts, 0 microphone prompts, 0 cold blue.
    const coldLoad = await read(`(() => {
        const forbidden = new Set(${JSON.stringify(FORBIDDEN_RGB)});
        const coldHits = [];
        const root = document.querySelector('[data-testid="studio-presentation"]');
        for (const el of root?.querySelectorAll('*') ?? []) {
            const st = getComputedStyle(el);
            for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
                if (forbidden.has(st[prop])) coldHits.push(el.tagName + ':' + prop + '=' + st[prop]);
            }
        }
        return {
            audioContexts: window.__qaHomeSpy.audioContexts.length,
            micCalls: window.__qaHomeSpy.micCalls,
            coldHits: [...new Set(coldHits)].slice(0, 10),
        };
    })()`);
    assert.equal(coldLoad.audioContexts, 0, `Expected 0 AudioContexts on cold Home load, got ${coldLoad.audioContexts}`);
    assert.equal(coldLoad.micCalls, 0, `Expected 0 microphone requests on cold Home load, got ${coldLoad.micCalls}`);
    assert.deepEqual(coldLoad.coldHits, [], `Forbidden cold-blue colors found on Home: ${coldLoad.coldHits.join(', ')}`);
    report.coldLoad = coldLoad;

    // Helpers for real post-limiter PCM capture and spectral analysis inside the page.
    await read(`(() => {
        window.__qaCaptureAudio = async (durationSec = 1.25) => {
            const ctx = window.__qaHomeSpy.audioContexts.find(c => c.state === 'running');
            if (!ctx) return { ok: false, reason: 'No running AudioContext' };
            // The workstation master bus connects its brickwall WaveShaperNode to destination last.
            const outputs = window.__qaHomeSpy.audioOutputs.filter(n => n.context === ctx);
            const master = outputs.findLast(n => n.constructor?.name === 'WaveShaperNode') ?? outputs.at(-1);
            if (!master) return { ok: false, reason: 'No master output node' };

            const proc = ctx.createScriptProcessor(2048, 2, 2);
            const silentSink = ctx.createGain();
            silentSink.gain.value = 0;
            const chunks = [];
            let captured = 0;
            const targetSamples = Math.round(ctx.sampleRate * durationSec);
            const startCycle = typeof window.__strudelScheduler__?.now === 'function' ? window.__strudelScheduler__.now() : null;
            const startClock = ctx.currentTime;

            proc.onaudioprocess = (ev) => {
                if (captured >= targetSamples) return;
                const l = ev.inputBuffer.getChannelData(0);
                const r = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : l;
                const mono = new Float32Array(l.length);
                let peakChunk = 0;
                for (let i = 0; i < l.length; i++) {
                    const a = Math.max(Math.abs(l[i]), Math.abs(r[i]));
                    if (a > peakChunk) peakChunk = a;
                    mono[i] = 0.5 * (l[i] + r[i]);
                }
                chunks.push({ mono, peakChunk });
                captured += l.length;
            };
            master.connect(proc);
            proc.connect(silentSink);
            silentSink.connect(ctx.destination);

            const deadline = performance.now() + Math.max(4000, durationSec * 2500);
            while (captured < targetSamples && performance.now() < deadline) {
                await new Promise(r => setTimeout(r, 40));
            }
            const endCycle = typeof window.__strudelScheduler__?.now === 'function' ? window.__strudelScheduler__.now() : null;
            const endClock = ctx.currentTime;
            try { master.disconnect(proc); } catch {}
            try { proc.disconnect(); } catch {}
            try { silentSink.disconnect(); } catch {}

            const pcm = new Float32Array(captured);
            let offset = 0;
            let peak = 0;
            for (const c of chunks) {
                pcm.set(c.mono, offset);
                offset += c.mono.length;
                if (c.peakChunk > peak) peak = c.peakChunk;
            }
            let sumSq = 0;
            let zeroCrossings = 0;
            for (let i = 0; i < pcm.length; i++) {
                const v = pcm[i];
                sumSq += v * v;
                if (i > 0 && ((pcm[i - 1] >= 0 && v < 0) || (pcm[i - 1] < 0 && v >= 0))) zeroCrossings += 1;
            }
            const rms = Math.sqrt(sumSq / Math.max(1, pcm.length));

            // Frame-based RMS distribution (quietFloorDbfs tracks delay/reverb tails filling gaps)
            const frameSize = Math.max(256, Math.round(ctx.sampleRate * 0.04));
            const frameRmsList = [];
            for (let s = 0; s + frameSize <= pcm.length; s += frameSize) {
                let fsq = 0;
                for (let j = 0; j < frameSize; j++) {
                    const x = pcm[s + j];
                    fsq += x * x;
                }
                frameRmsList.push(Math.sqrt(fsq / frameSize));
            }
            frameRmsList.sort((a, b) => a - b);
            const p20 = frameRmsList[Math.floor(frameRmsList.length * 0.2)] ?? 0;
            const p50 = frameRmsList[Math.floor(frameRmsList.length * 0.5)] ?? 0;

            // Welch-averaged Hann-windowed band energy across the entire capture (eliminates beat-phase slice variance)
            const sr = ctx.sampleRate;
            const probeFreqs = [
                80, 120, 180, 260,
                400, 650, 950, 1300, 1600, 1900, 2300,
                3200, 4800, 7200, 10500,
            ];
            const winLen = 2048;
            const hop = 1024;
            const hann = new Float32Array(winLen);
            for (let i = 0; i < winLen; i++) {
                hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winLen - 1)));
            }
            const powerByFreq = new Map(probeFreqs.map(hz => [hz, 0]));
            let winCount = 0;
            for (let start = 0; start + winLen <= pcm.length; start += hop) {
                winCount += 1;
                for (const hz of probeFreqs) {
                    const omega = (2 * Math.PI * hz) / sr;
                    const coeff = 2 * Math.cos(omega);
                    let s0 = 0, s1 = 0, s2 = 0;
                    for (let i = 0; i < winLen; i++) {
                        s0 = pcm[start + i] * hann[i] + coeff * s1 - s2;
                        s2 = s1;
                        s1 = s0;
                    }
                    const power = Math.max(0, (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (winLen * winLen));
                    powerByFreq.set(hz, powerByFreq.get(hz) + power);
                }
            }
            const freqMag = (hz) => Math.sqrt((powerByFreq.get(hz) ?? 0) / Math.max(1, winCount));
            const bandEnergy = (freqs) => {
                let sumPow = 0;
                for (const hz of freqs) {
                    sumPow += (powerByFreq.get(hz) ?? 0) / Math.max(1, winCount);
                }
                return Math.sqrt(sumPow / Math.max(1, freqs.length));
            };
            const lowE = bandEnergy([80, 120, 180, 260]);
            const midE = bandEnergy([400, 650, 950, 1300]);
            const resE = bandEnergy([1350, 1550, 1750, 1950, 2150].map(f => probeFreqs.reduce((a, b) => Math.abs(b - f) < Math.abs(a - f) ? b : a)));
            const highE = bandEnergy([3200, 4800, 7200, 10500]);
            let weightedHz = 0;
            let weightSum = 1e-12;
            for (const hz of probeFreqs) {
                const mag = freqMag(hz);
                weightedHz += hz * mag;
                weightSum += mag;
            }
            const toDb = (lin) => (lin > 1e-6 ? Number((20 * Math.log10(lin)).toFixed(2)) : -120);
            const elapsedClock = Math.max(0.001, endClock - startClock);
            const cps = startCycle !== null && endCycle !== null ? Number(((endCycle - startCycle) / elapsedClock).toFixed(4)) : null;

            return {
                ok: pcm.length > 4000,
                sampleRate: sr,
                samples: pcm.length,
                rmsDbfs: toDb(rms),
                peakDbfs: toDb(peak),
                quietFloorDbfs: toDb(p20),
                medianFrameDbfs: toDb(p50),
                lowBandDbfs: toDb(lowE),
                midBandDbfs: toDb(midE),
                resBandDbfs: toDb(resE),
                highBandDbfs: toDb(highE),
                centroidHz: Math.round(weightedHz / weightSum),
                zcrHz: Math.round((zeroCrossings / (pcm.length / sr)) * 0.5),
                cps,
            };
        };

        window.__qaSetRange = (selector, value) => {
            const el = document.querySelector(selector);
            if (!el) throw new Error('Missing range control: ' + selector);
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, String(value));
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return Number(el.value);
        };
    })()`);

    const deckTransport = `document.querySelector('[data-testid="home-deck-transport"]')`;
    const deckButton = (label) =>
        `[...(${deckTransport}?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;

    // 2. Intercept /api/agent with a deterministic 126 BPM take to verify Home Play/Stop + Home<->Code sync.
    const syncTake = {
        type: 'update_tracks',
        author: 'studio',
        bpm: 126,
        thought: 'Deterministic 126 BPM Home/Code sync take.',
        tracks: {
            drums: 's("bd ~ sd ~, hh*8").gain(0.72)',
            bass: 'note("c2 ~ eb2 g1").s("sawtooth").lpf(1800).gain(0.66)',
            melody: 'note("c4 eb4 g4 bb4").s("sawtooth").lpf(3800).gain(0.48)',
            voice: '',
            fx: '',
        },
    };
    await read(`(() => {
        const origFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            if (url.pathname !== '/api/agent') return origFetch(input, init);
            return Promise.resolve(Response.json(${JSON.stringify(syncTake)}));
        };
    })()`);

    await click(`document.querySelector('#home-music-request')`, 'Home request textarea');
    await send('Input.insertText', { text: 'bpm: 126 crisp synthwave sync check' });
    await click(`document.querySelector('button[aria-label="Send"]')`, 'Home Send button');

    await waitFor(
        'Home playing 126 BPM take',
        () => read(`${deckTransport}?.dataset.state === 'playing' && document.querySelector('[data-testid="turntable-oled"]')?.innerText.includes('126 BPM')`),
        35_000,
    );
    await delay(450);

    // Check phase readout and master dBFS readout are live
    const liveReadouts = await read(`({
        phase: document.querySelector('[data-testid="oled-bar-beat"]')?.textContent?.trim(),
        masterDbfs: document.querySelector('[data-testid="oled-master-dbfs"]')?.textContent?.trim(),
        oledText: document.querySelector('[data-testid="turntable-oled"] .cm-content')?.innerText ?? '',
    })`);
    const baselinePlayAudio = await read(`window.__qaCaptureAudio(1.91)`);
    assert.equal(baselinePlayAudio.ok, true, 'Home playback must produce live PCM audio');
    assert.ok(baselinePlayAudio.rmsDbfs > -38, `Expected audible Home playback > -38 dBFS, got ${baselinePlayAudio.rmsDbfs}`);
    assert.ok(baselinePlayAudio.peakDbfs <= -1.0, `Expected Home peak <= -1.0 dBFS, got ${baselinePlayAudio.peakDbfs}`);

    // Verify Stop silences playback and Play restarts it cleanly.
    await click(deckButton('Stop'), 'Home Stop button');
    await waitFor('Home stopped', () => read(`${deckTransport}?.dataset.state === 'idle'`), 10_000);
    await delay(950);
    const stoppedAudio = await read(`window.__qaCaptureAudio(0.6)`);
    assert.ok(stoppedAudio.rmsDbfs < -50, `Expected silence after Stop (< -50 dBFS), got ${stoppedAudio.rmsDbfs}`);

    await click(deckButton('Play'), 'Home Play button');
    await waitFor('Home resumed playing', () => read(`${deckTransport}?.dataset.state === 'playing'`), 15_000);
    await delay(650);
    const resumedAudio = await read(`window.__qaCaptureAudio(1.91)`);
    assert.ok(resumedAudio.rmsDbfs > -38, `Expected audible playback after Play (> -38 dBFS), got ${resumedAudio.rmsDbfs}`);

    // Verify Home and Code show the same tempo (126 BPM) and Strudel code.
    const homeSourceSnippet = await read(`document.querySelector('[aria-label="Music result"] details pre')?.textContent?.trim() ?? ''`);
    assert.ok(homeSourceSnippet.includes('bd ~ sd ~') && homeSourceSnippet.includes('c2 ~ eb2 g1'), 'Home result source must include generated patterns');
    await click(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Open in Studio')`, 'Open in Studio button');
    await waitFor(
        'Studio Code view mounted',
        () => read(`document.querySelector('[data-workspace]')?.getAttribute('data-workspace') === 'simple'`),
        15_000,
    );
    await delay(400);
    const codeViewState = await read(`(() => {
        const bpmInput = document.querySelector('input[aria-label*="BPM" i], input[aria-label*="Tempo" i], [data-studio-bpm] input, input[type="number"]');
        const bpmText = bpmInput ? bpmInput.value : (document.body.innerText.match(/\\b(126)\\s*BPM\\b/i)?.[1] ?? '');
        const editorText = document.querySelector('textarea[aria-label*="Strudel" i]')?.value
            ?? document.querySelector('.cm-content')?.innerText
            ?? document.querySelector('textarea')?.value
            ?? '';
        return { bpmText: String(bpmText).trim(), editorText };
    })()`);
    assert.equal(codeViewState.bpmText, '126', `Expected Code tempo to match Home (126 BPM), got ${JSON.stringify(codeViewState.bpmText)}`);
    assert.ok(
        codeViewState.editorText.includes('bd ~ sd ~') && codeViewState.editorText.includes('c2 ~ eb2 g1'),
        `Expected Code editor to show the same Strudel code as Home, got: ${codeViewState.editorText.slice(0, 180)}`,
    );
    report.homeCodeSync = {
        homeBpm: 126,
        codeBpm: codeViewState.bpmText,
        matchedCode: true,
        liveReadouts: { phase: liveReadouts.phase, masterDbfs: liveReadouts.masterDbfs },
        playRmsDbfs: baselinePlayAudio.rmsDbfs,
        stopRmsDbfs: stoppedAudio.rmsDbfs,
        resumedRmsDbfs: resumedAudio.rmsDbfs,
    };

    // Return to Home and start playback for full macro & hardware audio sweep.
    await click(`document.querySelector('button[aria-label="Home"]')`, 'Return to Home button');
    await waitFor('Returned to Home', () => read(`Boolean(document.querySelector('[data-testid="turntable-oled"]')) && Boolean(window.__strudelWorkstation3D?.ready)`), 20_000);
    await delay(300);
    await click(deckButton('Play'), 'Play on Home after returning from Code');
    await waitFor('Home playing again', () => read(`${deckTransport}?.dataset.state === 'playing'`), 20_000);
    await delay(500);

    // Helper to reset all hardware controls via the real Reset button.
    const resetHardware = async () => {
        const afterReset = await read(`(() => {
            document.querySelector('button[aria-label="Reset hardware controls"]')?.click();
            return {
                filter: document.querySelector('[data-knob="filter"]')?.value,
                level: document.querySelector('[data-knob="level"]')?.value,
            };
        })()`);
        await delay(320);
        const settledFilter = await read(`document.querySelector('[data-knob="filter"]')?.value`);
        assert.equal(settledFilter, '0.88', `Reset button must restore filter knob to 0.88 (got ${settledFilter}, immediate ${afterReset.filter})`);
    };

    // Helper to replace OLED code cleanly and Run so we can test sparse-gap FX (delay/reverb/room) & overdrive.
    const runOledSource = async (codeText) => {
        await read(`(() => {
            const btn = Array.from(document.querySelectorAll('[data-testid="turntable-oled"] button')).find(b => b.textContent.trim() === 'Back to code');
            if (btn) btn.click();
            return true;
        })()`);
        await delay(120);
        await click(`document.querySelector('[data-testid="turntable-oled"] .cm-content')`, 'OLED CodeMirror editor');
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace' });
        await send('Input.insertText', { text: codeText });
        await delay(120);
        await click(`Array.from(document.querySelectorAll('[data-testid="turntable-oled"] button')).find(b => b.textContent.trim() === 'Run')`, 'OLED Run button');
        await delay(120);
        await waitFor(
            'Quantized OLED Run applied on bar boundary',
            () => read(`!document.querySelector('[data-testid="turntable-oled"] header [role="status"]')`),
            8_000,
        );
        await delay(500);
    };

    // 3A. Sweep LEVEL, FILTER, RESONANCE, and PITCH on the full broadband groove (1.9s = 1 full bar at 126 BPM).
    await resetHardware();
    const baseGroove = await read(`window.__qaCaptureAudio(1.9)`);

    // LEVEL: 0.0 -> 1.0 -> 0.78
    await read(`window.__qaSetRange('[data-knob="level"]', 0)`);
    await delay(260);
    const levelLow = await read(`window.__qaCaptureAudio(0.9)`);
    await read(`window.__qaSetRange('[data-knob="level"]', 1)`);
    await delay(260);
    const levelHigh = await read(`window.__qaCaptureAudio(1.9)`);
    await resetHardware();
    const levelBack = await read(`window.__qaCaptureAudio(1.9)`);
    assert.ok(levelLow.rmsDbfs < -50, `LEVEL=0 should silence output (< -50 dBFS), got ${levelLow.rmsDbfs}`);
    assert.ok(levelHigh.rmsDbfs - levelLow.rmsDbfs > 30, `LEVEL 0->1 delta too small: ${levelLow.rmsDbfs} -> ${levelHigh.rmsDbfs}`);
    assert.ok(Math.abs(levelBack.rmsDbfs - baseGroove.rmsDbfs) < 3.5, `LEVEL did not return to baseline: ${levelBack.rmsDbfs} vs ${baseGroove.rmsDbfs}`);
    report.hardwareControls.level = { low: levelLow.rmsDbfs, high: levelHigh.rmsDbfs, back: levelBack.rmsDbfs, baseline: baseGroove.rmsDbfs };

    // FILTER: 0.0 (80 Hz) -> 1.0 (18 kHz) -> 0.88
    await read(`window.__qaSetRange('[data-knob="filter"]', 0)`);
    await delay(260);
    const filterLow = await read(`window.__qaCaptureAudio(1.9)`);
    await read(`window.__qaSetRange('[data-knob="filter"]', 1)`);
    await delay(260);
    const filterHigh = await read(`window.__qaCaptureAudio(1.9)`);
    await resetHardware();
    const filterBack = await read(`window.__qaCaptureAudio(1.9)`);
    assert.ok(filterHigh.highBandDbfs - filterLow.highBandDbfs > 14, `FILTER 0->1 high-band delta too small: ${filterLow.highBandDbfs} -> ${filterHigh.highBandDbfs}`);
    assert.ok(filterHigh.centroidHz > filterLow.centroidHz * 1.8, `FILTER 0->1 centroid should rise strongly: ${filterLow.centroidHz} -> ${filterHigh.centroidHz}`);
    assert.ok(Math.abs(filterBack.highBandDbfs - baseGroove.highBandDbfs) < 3.5, `FILTER did not return to baseline: ${filterBack.highBandDbfs} vs ${baseGroove.highBandDbfs}`);
    report.hardwareControls.filter = {
        lowHighBandDbfs: filterLow.highBandDbfs,
        highHighBandDbfs: filterHigh.highBandDbfs,
        lowCentroidHz: filterLow.centroidHz,
        highCentroidHz: filterHigh.centroidHz,
        backHighBandDbfs: filterBack.highBandDbfs,
    };

    // RESONANCE: 0.0 -> 1.0 -> 0.0 (with filter at 0.55 ~1.6 kHz and dry bus so Q peak is isolated without reverb-tail carryover)
    await read(`window.__qaSetRange('[data-knob="delay"]', 0); window.__qaSetRange('[data-knob="reverb"]', 0); window.__qaSetRange('[data-knob="filter"]', 0.55); window.__qaSetRange('[data-knob="resonance"]', 0); true`);
    await delay(1200);
    const resLow = await read(`window.__qaCaptureAudio(1.9)`);
    await read(`window.__qaSetRange('[data-knob="resonance"]', 1)`);
    await delay(300);
    const resHigh = await read(`window.__qaCaptureAudio(1.9)`);
    await read(`window.__qaSetRange('[data-knob="resonance"]', 0)`);
    await delay(300);
    const resBack = await read(`window.__qaCaptureAudio(1.9)`);
    await resetHardware();
    assert.ok(resHigh.resBandDbfs - resLow.resBandDbfs > 4.0, `RESONANCE 0->1 peak band (1.35-2.15 kHz) should boost > 4 dB: ${resLow.resBandDbfs} -> ${resHigh.resBandDbfs}`);
    assert.ok(Math.abs(resBack.resBandDbfs - resLow.resBandDbfs) < 3.5, `RESONANCE did not return to baseline: ${resBack.resBandDbfs} vs ${resLow.resBandDbfs}`);
    report.hardwareControls.resonance = {
        lowResBandDbfs: resLow.resBandDbfs,
        highResBandDbfs: resHigh.resBandDbfs,
        backResBandDbfs: resBack.resBandDbfs,
    };
    console.log('✓ hardware level/filter/resonance passed:', JSON.stringify({
        level: report.hardwareControls.level,
        filter: report.hardwareControls.filter,
        resonance: report.hardwareControls.resonance,
    }));

    // PITCH fader: -0.08 -> +0.08 -> 0.0
    await read(`window.__qaSetRange('[data-control="pitch-fader"]', -0.08)`);
    await delay(320);
    const pitchLow = await read(`window.__qaCaptureAudio(1.2)`);
    await read(`window.__qaSetRange('[data-control="pitch-fader"]', 0.08)`);
    await delay(320);
    const pitchHigh = await read(`window.__qaCaptureAudio(1.2)`);
    await resetHardware();
    await delay(250);
    const pitchBack = await read(`window.__qaCaptureAudio(1.2)`);
    assert.ok(pitchLow.cps && pitchHigh.cps && pitchBack.cps, 'Scheduler CPS must be observable during playback');
    assert.ok(pitchHigh.cps / pitchLow.cps > 1.12, `PITCH -8%->+8% should increase playback rate > 12%, got ${pitchLow.cps} -> ${pitchHigh.cps}`);
    assert.ok(Math.abs(pitchBack.cps - baseGroove.cps) / baseGroove.cps < 0.04, `PITCH did not return to baseline rate: ${pitchBack.cps} vs ${baseGroove.cps}`);
    report.hardwareControls.pitch = {
        lowCps: pitchLow.cps,
        highCps: pitchHigh.cps,
        backCps: pitchBack.cps,
        baselineCps: baseGroove.cps,
    };
    console.log('✓ hardware pitch passed:', JSON.stringify(report.hardwareControls.pitch));

    // 3B. Sweep DELAY, REVERB, and ROOM on a sparse percussive groove so wet tails fill the silent spaces cleanly.
    // Capture 2.15s (> 1 full bar at 126 BPM = 1.905s) so every window reliably includes at least one beat-1 snare hit.
    await runOledSource(`s("sd ~ ~ ~").gain(0.85)`);
    await read(`window.__qaSetRange('[data-knob="delay"]', 0); window.__qaSetRange('[data-knob="reverb"]', 0); window.__qaSetRange('[data-knob="room"]', 0.6); true`);
    await delay(1400); // let previous tails decay completely
    const drySparse = await read(`window.__qaCaptureAudio(2.15)`);

    // DELAY: 0.0 -> 1.0 -> 0.0
    await read(`window.__qaSetRange('[data-knob="delay"]', 1)`);
    await delay(2000); // > 1 full bar (1.905s) so at least one snare enters the delay tank before capture
    const delayHigh = await read(`window.__qaCaptureAudio(2.15)`);
    await read(`window.__qaSetRange('[data-knob="delay"]', 0)`);
    await delay(1600);
    const delayBack = await read(`window.__qaCaptureAudio(2.15)`);
    assert.ok(
        delayHigh.medianFrameDbfs - drySparse.medianFrameDbfs > 4.0 || delayHigh.rmsDbfs - drySparse.rmsDbfs > 1.5,
        `DELAY 0->1 should add measurable echo tail: dry(rms=${drySparse.rmsDbfs}, med=${drySparse.medianFrameDbfs}) -> wet(rms=${delayHigh.rmsDbfs}, med=${delayHigh.medianFrameDbfs})`,
    );
    assert.ok(
        delayHigh.medianFrameDbfs - delayBack.medianFrameDbfs > 3.0 || Math.abs(delayBack.rmsDbfs - drySparse.rmsDbfs) < 2.5,
        `DELAY did not decay back on reset: back(rms=${delayBack.rmsDbfs}, med=${delayBack.medianFrameDbfs}) vs dry(rms=${drySparse.rmsDbfs}, med=${drySparse.medianFrameDbfs})`,
    );
    report.hardwareControls.delay = {
        lowRmsDbfs: drySparse.rmsDbfs,
        lowMedDbfs: drySparse.medianFrameDbfs,
        highRmsDbfs: delayHigh.rmsDbfs,
        highMedDbfs: delayHigh.medianFrameDbfs,
        backRmsDbfs: delayBack.rmsDbfs,
        backMedDbfs: delayBack.medianFrameDbfs,
    };

    // REVERB: 0.0 -> 1.0 -> 0.0
    await read(`window.__qaSetRange('[data-knob="reverb"]', 1)`);
    await delay(2000); // > 1 full bar (1.905s) so at least one snare excites the convolver before capture
    const reverbHigh = await read(`window.__qaCaptureAudio(2.15)`);
    await read(`window.__qaSetRange('[data-knob="reverb"]', 0)`);
    await delay(1900);
    const reverbBack = await read(`window.__qaCaptureAudio(2.15)`);
    assert.ok(
        reverbHigh.quietFloorDbfs - drySparse.quietFloorDbfs > 6.0 || reverbHigh.medianFrameDbfs - drySparse.medianFrameDbfs > 6.0,
        `REVERB 0->1 should raise wet tail floor > 6 dB: dry(p20=${drySparse.quietFloorDbfs}, med=${drySparse.medianFrameDbfs}) -> wet(p20=${reverbHigh.quietFloorDbfs}, med=${reverbHigh.medianFrameDbfs})`,
    );
    assert.ok(
        reverbHigh.quietFloorDbfs - reverbBack.quietFloorDbfs > 5.0 || reverbHigh.medianFrameDbfs - reverbBack.medianFrameDbfs > 5.0,
        `REVERB did not return after reset: back(p20=${reverbBack.quietFloorDbfs}, med=${reverbBack.medianFrameDbfs})`,
    );
    report.hardwareControls.reverb = {
        lowFloorDbfs: drySparse.quietFloorDbfs,
        lowMedDbfs: drySparse.medianFrameDbfs,
        highFloorDbfs: reverbHigh.quietFloorDbfs,
        highMedDbfs: reverbHigh.medianFrameDbfs,
        backFloorDbfs: reverbBack.quietFloorDbfs,
        backMedDbfs: reverbBack.medianFrameDbfs,
    };

    // ROOM: 0.0 -> 1.0 -> 0.0 (with reverb=0.75, delay=0.50 so room scales reverb size/tone and delay feedback)
    await read(`window.__qaSetRange('[data-knob="reverb"]', 0.75); window.__qaSetRange('[data-knob="delay"]', 0.50); window.__qaSetRange('[data-knob="room"]', 0); true`);
    await delay(2000);
    const roomLow = await read(`window.__qaCaptureAudio(2.15)`);
    await read(`window.__qaSetRange('[data-knob="room"]', 1)`);
    await delay(2000);
    const roomHigh = await read(`window.__qaCaptureAudio(2.15)`);
    await read(`window.__qaSetRange('[data-knob="room"]', 0)`);
    await delay(2200);
    const roomBack = await read(`window.__qaCaptureAudio(2.15)`);
    assert.ok(
        roomHigh.quietFloorDbfs - roomLow.quietFloorDbfs > 3.0 || roomHigh.highBandDbfs - roomLow.highBandDbfs > 2.5,
        `ROOM 0->1 should expand wet tail/brightness: low(p20=${roomLow.quietFloorDbfs}, high=${roomLow.highBandDbfs}) -> high(p20=${roomHigh.quietFloorDbfs}, high=${roomHigh.highBandDbfs})`,
    );
    assert.ok(
        roomHigh.quietFloorDbfs - roomBack.quietFloorDbfs > 2.5 || roomHigh.highBandDbfs - roomBack.highBandDbfs > 2.0,
        `ROOM did not return to baseline: back(p20=${roomBack.quietFloorDbfs}, high=${roomBack.highBandDbfs})`,
    );
    report.hardwareControls.room = {
        lowFloorDbfs: roomLow.quietFloorDbfs,
        lowHighBandDbfs: roomLow.highBandDbfs,
        highFloorDbfs: roomHigh.quietFloorDbfs,
        highHighBandDbfs: roomHigh.highBandDbfs,
        backFloorDbfs: roomBack.quietFloorDbfs,
        backHighBandDbfs: roomBack.highBandDbfs,
    };
    console.log('✓ hardware delay/reverb/room passed:', JSON.stringify({
        delay: report.hardwareControls.delay,
        reverb: report.hardwareControls.reverb,
        room: report.hardwareControls.room,
    }));

    // 4. Test EVERY momentary performance macro in the under-deck FX THROW row
    // (press-and-hold -> measure -> release -> check aria-pressed at 50 ms & 300 ms -> verify return,
    // plus slide-off release, mid-effect knob turn preservation, climbing Filter Rise, and Garden key transpose + unmovable notice).
    await runOledSource(`stack(s("bd ~ sd ~, hh ~ hh ~").gain(0.72), note("c2 ~ eb2 ~").s("sawtooth").decay(0.18).sustain(0).lpf(2000).gain(0.68), note("c4 ~ g4 ~").s("sawtooth").decay(0.18).sustain(0).lpf(4200).gain(0.56))`);
    await resetHardware();
    // Set dryish baseline so FX throws create clear contrast
    await read(`window.__qaSetRange('[data-knob="delay"]', 0.05); window.__qaSetRange('[data-knob="reverb"]', 0.05); window.__qaSetRange('[data-knob="room"]', 0.25); true`);
    await delay(1400);

    await waitFor('Under-deck performance macros visible', () => read(`document.querySelectorAll('[data-macro]').length === 6`), 10_000);
    await delay(150);

    // 4A. Interaction regression checks (Points 1, 2, 3, 8):
    // - Slide off button and release outside: must end immediately and stay off.
    {
        const dubBox = await read(`(() => {
            const el = document.querySelector('[data-macro="dub_throw"]');
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
        })()`);
        await send('Input.dispatchMouseEvent', { x: dubBox.x, y: dubBox.y, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await delay(40);
        assert.equal(await read(`document.querySelector('[data-macro="dub_throw"]')?.getAttribute('aria-pressed')`), 'true');
        await send('Input.dispatchMouseEvent', { x: dubBox.x, y: dubBox.y + 120, type: 'mouseMoved', button: 'left', buttons: 1 });
        await send('Input.dispatchMouseEvent', { x: dubBox.x, y: dubBox.y + 120, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
        await delay(50);
        assert.equal(await read(`document.querySelector('[data-macro="dub_throw"]')?.getAttribute('aria-pressed')`), 'false', 'Slide-off release must end effect at 50 ms');
        await delay(250);
        assert.equal(await read(`document.querySelector('[data-macro="dub_throw"]')?.getAttribute('aria-pressed')`), 'false', 'Slide-off release must remain off at 300 ms');
        assert.equal(await read(`Number(document.querySelector('[data-knob="delay"]')?.value).toFixed(2)`), '0.05', 'Slide-off release must restore delay knob');
    }

    // - Turning a knob while an effect runs must preserve the user's knob value after the effect ends.
    {
        const dubPt = await read(`(() => {
            const r = document.querySelector('[data-macro="dub_throw"]').getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { ...dubPt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await delay(80);
        assert.equal(await read(`document.querySelector('[data-macro="dub_throw"]')?.getAttribute('aria-pressed')`), 'true', 'Dub Throw should be active while held');
        // User turns both an untouched knob (filter -> 0.35) and a macro-touched knob (reverb -> 0.41) mid-effect
        await read(`window.__qaSetRange('[data-knob="filter"]', 0.35); window.__qaSetRange('[data-knob="reverb"]', 0.41); true`);
        await delay(260); // total hold >= 220 ms so release ends immediately
        await send('Input.dispatchMouseEvent', { ...dubPt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
        await delay(60);
        const afterTurn = await read(`({
            pressed: document.querySelector('[data-macro="dub_throw"]')?.getAttribute('aria-pressed'),
            delay: Number(document.querySelector('[data-knob="delay"]')?.value).toFixed(2),
            filter: Number(document.querySelector('[data-knob="filter"]')?.value).toFixed(2),
            reverb: Number(document.querySelector('[data-knob="reverb"]')?.value).toFixed(2),
        })`);
        assert.equal(afterTurn.pressed, 'false', 'Hold must end on release without re-triggering');
        assert.equal(afterTurn.delay, '0.05', 'Untouched macro knob (delay) must restore to 0.05');
        assert.equal(afterTurn.filter, '0.35', `User-adjusted filter knob must stay at 0.35, got ${afterTurn.filter}`);
        assert.equal(afterTurn.reverb, '0.41', `User-adjusted reverb knob must stay at 0.41, got ${afterTurn.reverb}`);
        // Restore dryish baseline before full acoustic macro sweep
        await resetHardware();
        await read(`window.__qaSetRange('[data-knob="delay"]', 0.05); window.__qaSetRange('[data-knob="reverb"]', 0.05); window.__qaSetRange('[data-knob="room"]', 0.25); true`);
        await delay(1200);
    }

    const holdMacro = async (macroId, holdCaptureSec = 1.91) => {
        const before = await read(`window.__qaCaptureAudio(1.91)`);
        const pt = await read(`(() => {
            const el = document.querySelector('[data-macro="${macroId}"]');
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await delay(80);
        const earlyFilter = await read(`Number(document.querySelector('[data-knob="filter"]')?.value ?? 0)`);
        await delay(270); // >= 220ms hold threshold so pointerup restores immediately
        const pressedState = await read(`document.querySelector('[data-macro="${macroId}"]')?.getAttribute('aria-pressed')`);
        assert.equal(pressedState, 'true', `Macro ${macroId} must show aria-pressed="true" while held`);
        const during = await read(`window.__qaCaptureAudio(${holdCaptureSec})`);
        const lateFilter = await read(`Number(document.querySelector('[data-knob="filter"]')?.value ?? 0)`);
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
        await delay(50);
        const at50ms = await read(`document.querySelector('[data-macro="${macroId}"]')?.getAttribute('aria-pressed')`);
        assert.equal(at50ms, 'false', `Macro ${macroId} must be aria-pressed="false" 50 ms after letting go (no click re-trigger)`);
        await delay(250);
        const at300ms = await read(`document.querySelector('[data-macro="${macroId}"]')?.getAttribute('aria-pressed')`);
        assert.equal(at300ms, 'false', `Macro ${macroId} must remain aria-pressed="false" 300 ms after letting go`);
        await delay(1900); // allow 1.85s room convolver + tempo-synced 0.357s dotted-eighth echoes to decay
        const after = await read(`window.__qaCaptureAudio(1.91)`);
        return { before, during, after, earlyFilter, lateFilter };
    };

    // dub_throw
    const dub = await holdMacro('dub_throw');
    assert.ok(
        dub.during.quietFloorDbfs - dub.before.quietFloorDbfs > 2.5 || dub.during.rmsDbfs - dub.before.rmsDbfs > 1.2,
        `dub_throw must audibly lift wet echo/reverb energy: before(rms=${dub.before.rmsDbfs}, p20=${dub.before.quietFloorDbfs}) -> during(rms=${dub.during.rmsDbfs}, p20=${dub.during.quietFloorDbfs})`,
    );
    assert.ok(
        Math.abs(dub.after.rmsDbfs - dub.before.rmsDbfs) < 3.5,
        `dub_throw must restore audio after release: after=${dub.after.rmsDbfs} vs before=${dub.before.rmsDbfs}`,
    );
    report.performanceMacros.dub_throw = { before: dub.before.rmsDbfs, during: dub.during.rmsDbfs, after: dub.after.rmsDbfs, p20Delta: Number((dub.during.quietFloorDbfs - dub.before.quietFloorDbfs).toFixed(2)) };

    // filter_rise (must audibly start dark and climb brighter while held, then restore on release)
    {
        const before = await read(`window.__qaCaptureAudio(1.9)`);
        const pt = await read(`(() => {
            const el = document.querySelector('[data-macro="filter_rise"]');
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await delay(100); // > 5 * tau (18 ms) so lowpass settles at 0.14 before start capture
        const earlyFilter = await read(`Number(document.querySelector('[data-knob="filter"]')?.value ?? 0)`);
        assert.equal(await read(`document.querySelector('[data-macro="filter_rise"]')?.getAttribute('aria-pressed')`), 'true');
        // Each 0.97 s window exceeds 1 half-bar at 126 BPM (0.9524 s), guaranteeing >= 1 beat attack at any bar phase.
        const duringStart = await read(`window.__qaCaptureAudio(0.97)`);
        await delay(780);
        const duringEnd = await read(`window.__qaCaptureAudio(0.97)`);
        const lateFilter = await read(`Number(document.querySelector('[data-knob="filter"]')?.value ?? 0)`);
        await send('Input.dispatchMouseEvent', { ...pt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
        await delay(50);
        assert.equal(await read(`document.querySelector('[data-macro="filter_rise"]')?.getAttribute('aria-pressed')`), 'false', 'filter_rise must be off 50 ms after release');
        await delay(250);
        assert.equal(await read(`document.querySelector('[data-macro="filter_rise"]')?.getAttribute('aria-pressed')`), 'false', 'filter_rise must stay off 300 ms after release');
        await delay(1900);
        const after = await read(`window.__qaCaptureAudio(1.91)`);

        assert.ok(lateFilter > earlyFilter + 0.4, `filter_rise knob must climb while held: early=${earlyFilter} -> late=${lateFilter}`);
        assert.ok(
            before.highBandDbfs - duringStart.highBandDbfs > 6.0,
            `filter_rise start should drop highs > 6 dB before rising: before=${before.highBandDbfs} -> start=${duringStart.highBandDbfs}`,
        );
        assert.ok(
            duringEnd.highBandDbfs - duringStart.highBandDbfs > 6.0,
            `filter_rise must audibly brighten as it climbs: start=${duringStart.highBandDbfs} -> end=${duringEnd.highBandDbfs}`,
        );
        assert.ok(
            Math.abs(after.highBandDbfs - before.highBandDbfs) < 3.5,
            `filter_rise must restore spectrum after release: after=${after.highBandDbfs} vs before=${before.highBandDbfs}`,
        );
        report.performanceMacros.filter_rise = {
            earlyFilter,
            lateFilter,
            beforeHighDbfs: before.highBandDbfs,
            startHighDbfs: duringStart.highBandDbfs,
            endHighDbfs: duringEnd.highBandDbfs,
            afterHighDbfs: after.highBandDbfs,
        };
    }

    // build_16
    const build16 = await holdMacro('build_16');
    assert.ok(
        build16.during.rmsDbfs - build16.before.rmsDbfs > 1.5 || build16.during.quietFloorDbfs - build16.before.quietFloorDbfs > 2.5 || build16.during.resBandDbfs - build16.before.resBandDbfs > 2.5,
        `build_16 must audibly add 1/16 stutter/tension energy: before(rms=${build16.before.rmsDbfs}, p20=${build16.before.quietFloorDbfs}) -> during(rms=${build16.during.rmsDbfs}, p20=${build16.during.quietFloorDbfs})`,
    );
    assert.ok(
        Math.abs(build16.after.rmsDbfs - build16.before.rmsDbfs) < 3.5,
        `build_16 must restore audio after release: after=${build16.after.rmsDbfs} vs before=${build16.before.rmsDbfs}`,
    );
    report.performanceMacros.build_16 = { beforeRms: build16.before.rmsDbfs, duringRms: build16.during.rmsDbfs, afterRms: build16.after.rmsDbfs };

    // vinyl_brake
    const brake = await holdMacro('vinyl_brake');
    assert.ok(
        brake.before.highBandDbfs - brake.during.highBandDbfs > 10.0,
        `vinyl_brake must heavily lowpass highs (> 10 dB drop): before=${brake.before.highBandDbfs} -> during=${brake.during.highBandDbfs}`,
    );
    assert.ok(
        brake.during.cps < brake.before.cps * 0.95,
        `vinyl_brake must slow tempo (~-8%): before=${brake.before.cps} -> during=${brake.during.cps}`,
    );
    assert.ok(
        Math.abs(brake.after.highBandDbfs - brake.before.highBandDbfs) < 4.5 && Math.abs(brake.after.cps - brake.before.cps) / brake.before.cps < 0.04,
        `vinyl_brake must restore filter & tempo after release: hi ${brake.after.highBandDbfs}/${brake.before.highBandDbfs}, cps ${brake.after.cps}/${brake.before.cps}`,
    );
    report.performanceMacros.vinyl_brake = { beforeHighDbfs: brake.before.highBandDbfs, duringHighDbfs: brake.during.highBandDbfs, afterHighDbfs: brake.after.highBandDbfs, beforeCps: brake.before.cps, duringCps: brake.during.cps, afterCps: brake.after.cps };

    // nudge_down
    const nudgeDown = await holdMacro('nudge_down');
    assert.ok(
        nudgeDown.during.cps < nudgeDown.before.cps * 0.975,
        `nudge_down must measurably slow playback rate (~-4%): before=${nudgeDown.before.cps} -> during=${nudgeDown.during.cps}`,
    );
    assert.ok(
        Math.abs(nudgeDown.after.cps - nudgeDown.before.cps) / nudgeDown.before.cps < 0.025,
        `nudge_down must restore playback rate on release: after=${nudgeDown.after.cps} vs before=${nudgeDown.before.cps}`,
    );
    report.performanceMacros.nudge_down = { beforeCps: nudgeDown.before.cps, duringCps: nudgeDown.during.cps, afterCps: nudgeDown.after.cps };

    // nudge_up
    const nudgeUp = await holdMacro('nudge_up');
    assert.ok(
        nudgeUp.during.cps > nudgeUp.before.cps * 1.025,
        `nudge_up must measurably speed playback rate (~+4%): before=${nudgeUp.before.cps} -> during=${nudgeUp.during.cps}`,
    );
    assert.ok(
        Math.abs(nudgeUp.after.cps - nudgeUp.before.cps) / nudgeUp.before.cps < 0.025,
        `nudge_up must restore playback rate on release: after=${nudgeUp.after.cps} vs before=${nudgeUp.before.cps}`,
    );
    report.performanceMacros.nudge_up = { beforeCps: nudgeUp.before.cps, duringCps: nudgeUp.during.cps, afterCps: nudgeUp.after.cps };

    // 5. Master limiter stress test: loud overdriven mix + all 6 knobs at 1.0 + dub_throw engaged -> peak MUST stay <= -1.0 dBFS.
    await runOledSource(`stack(s("bd*4, sd*2, hh*8").gain(3.0), note("c2*4").s("sawtooth").gain(3.0), note("c4 eb4 g4 bb4").s("sawtooth").gain(3.0))`);
    for (const key of ['level', 'filter', 'resonance', 'delay', 'reverb', 'room']) {
        await read(`window.__qaSetRange('[data-knob="${key}"]', 1)`);
    }
    await waitFor('Under-deck macros ready for limiter stress', () => read(`Boolean(document.querySelector('[data-macro="dub_throw"]'))`), 10_000);
    const dubPt = await read(`(() => { const el = document.querySelector('[data-macro="dub_throw"]'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { ...dubPt, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
    await delay(350);
    const stressAudio = await read(`window.__qaCaptureAudio(2.0)`);
    await send('Input.dispatchMouseEvent', { ...dubPt, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    assert.equal(stressAudio.ok, true, 'Limiter stress capture must succeed');
    assert.ok(stressAudio.rmsDbfs > -12, `Expected loud overdriven RMS > -12 dBFS, got ${stressAudio.rmsDbfs}`);
    assert.ok(stressAudio.peakDbfs <= -1.0, `Limiter breached -1.0 dBFS ceiling under overdrive + max macros: peak=${stressAudio.peakDbfs} dBFS`);
    report.limiterStress = {
        rmsDbfs: stressAudio.rmsDbfs,
        peakDbfs: stressAudio.peakDbfs,
        samples: stressAudio.samples,
    };
    console.log('✓ performance macros passed:', JSON.stringify(report.performanceMacros));
    console.log('✓ limiter stress passed:', JSON.stringify(report.limiterStress));

    // 5B. Verify OLED Garden key petal transposition on screen + clear display notice when score has unmovable pitch.
    await resetHardware();
    await click(deckButton('Stop'), 'Stop playback before Garden key check');
    await waitFor('Stopped before Garden key check', () => read(`${deckTransport}?.dataset.state === 'idle'`), 10_000);
    await runOledSource(`stack(\n  // drums\n  s("bd*4"),\n  // bass\n  note("c2 eb2 g2").s("sawtooth"),\n  // melody\n  n("0 2 4").scale("C4:minor").s("triangle")\n)`);
    await click(deckButton('Stop'), 'Stop after loading Garden test score');
    await waitFor('Stopped after Garden score load', () => read(`${deckTransport}?.dataset.state === 'idle'`), 10_000);
    if (!await read(`Boolean(document.querySelector('[aria-label="Deck controls"]:popover-open'))`)) {
        await click(deckButton('Deck'), 'Open Deck menu for Garden view');
    }
    await click(`document.querySelector('[aria-label="Deck controls"] button[aria-label="GARDEN view"]')`, 'Select GARDEN view');
    await waitFor('OLED Garden rosette mounted', () => read(`Boolean(document.querySelector('[data-key-petal="F#"]'))`), 10_000);
    await read(`document.querySelector('[data-key-petal="F#"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
    await delay(150);
    const movedGarden = await read(`({
        oledHeader: document.querySelector('[data-testid="turntable-oled"] header')?.innerText ?? '',
        fSharpPressed: document.querySelector('[data-key-petal="F#"]')?.getAttribute('aria-pressed'),
        cPressed: document.querySelector('[data-key-petal="C"]')?.getAttribute('aria-pressed'),
    })`);
    assert.ok(movedGarden.oledHeader.includes('F# MINOR'), `Expected OLED header to show F# MINOR, got ${movedGarden.oledHeader}`);
    assert.equal(movedGarden.fSharpPressed, 'true', 'F# petal must be active');
    assert.equal(movedGarden.cPressed, 'false', 'C petal must not remain active');

    // Load unmovable raw freq() score and verify petal click leaves key & code alone and shows notice on the OLED display.
    await runOledSource(`stack(\n  // bass\n  freq("110 165 220").s("sawtooth")\n)`);
    await click(deckButton('Stop'), 'Stop after loading unmovable freq() score');
    await waitFor('Stopped after freq() score load', () => read(`${deckTransport}?.dataset.state === 'idle'`), 10_000);
    if (!await read(`Boolean(document.querySelector('[aria-label="Deck controls"]:popover-open'))`)) {
        await click(deckButton('Deck'), 'Open Deck menu for Garden unmovable check');
    }
    await click(`document.querySelector('[aria-label="Deck controls"] button[aria-label="GARDEN view"]')`, 'Select GARDEN view again');
    await waitFor('OLED Garden rosette ready for unmovable check', () => read(`Boolean(document.querySelector('[data-key-petal="Bb"]'))`), 10_000);
    await read(`document.querySelector('[data-key-petal="Bb"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
    await delay(150);
    const unmovableCheck = await read(`({
        oledHeader: document.querySelector('[data-testid="turntable-oled"] header')?.innerText ?? '',
        notice: document.querySelector('[data-testid="oled-garden-notice"]')?.textContent ?? '',
    })`);
    assert.ok(unmovableCheck.oledHeader.includes('F# MINOR'), `Unmovable score must keep F# MINOR key on display, got ${unmovableCheck.oledHeader}`);
    assert.match(unmovableCheck.notice, /Kept F# minor:.*freq\(\)/i, `Expected clear OLED notice explaining unmovable freq(), got ${unmovableCheck.notice}`);

    // Return OLED to clean CODE view before taking the 4 viewport screenshots.
    await click(`Array.from(document.querySelectorAll('[data-testid="turntable-oled"] button')).find(b => b.textContent.trim() === 'Back to code')`, 'Back to code before screenshots');
    await delay(150);

    // 6. Four target viewports (1920x1080, 1440x900, 1280x720, 390x844):
    // nothing covered/cut off, 0 overflow, 0 cold blue, every macro & Reset >= 24px high (>= 44px on mobile),
    // and Reset grouped directly next to the deck inside the macro bar rather than stranded at the far right edge.
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [390, 844]]) {
        await setViewport(width, height, width < 768);
        await waitFor(`viewport ${width}x${height}`, () => read(`window.innerWidth === ${width}`));
        await delay(350);
        const check = await read(`(() => {
            const forbidden = new Set(${JSON.stringify(FORBIDDEN_RGB)});
            const coldHits = [];
            const root = document.querySelector('[data-testid="studio-presentation"]');
            for (const el of root?.querySelectorAll('*') ?? []) {
                const st = getComputedStyle(el);
                for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
                    if (forbidden.has(st[prop])) coldHits.push(el.tagName + ':' + prop + '=' + st[prop]);
                }
            }
            const rectOf = (sel) => {
                const el = document.querySelector(sel);
                if (!el || !el.getClientRects().length) return null;
                const r = el.getBoundingClientRect();
                return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
            };
            const macros = [...document.querySelectorAll('[data-macro]')].map(el => {
                const r = el.getBoundingClientRect();
                return { id: el.getAttribute('data-macro'), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
            });
            return {
                overflowPx: document.documentElement.scrollWidth - window.innerWidth,
                coldHits: [...new Set(coldHits)].slice(0, 10),
                oled: rectOf('[data-testid="turntable-oled"]'),
                macroBar: rectOf('[aria-label="DJ performance FX throws and pitch nudge"]'),
                reset: rectOf('button[aria-label="Reset hardware controls"]'),
                send: rectOf('button[aria-label="Send"]'),
                macros,
            };
        })()`);
        assert.ok(check.overflowPx <= 1, `${width}x${height}: horizontal overflow ${check.overflowPx}px`);
        assert.deepEqual(check.coldHits, [], `${width}x${height}: cold blue found: ${check.coldHits.join(', ')}`);
        assert.ok(check.oled && check.oled.width > 200 && check.oled.height > 70, `${width}x${height}: OLED missing or collapsed (${JSON.stringify(check.oled)})`);
        assert.ok(check.macroBar && check.reset, `${width}x${height}: under-deck macro bar or Reset missing`);
        assert.ok(check.send && check.send.width >= 44 && check.send.height >= 44, `${width}x${height}: Send button < 44px`);
        assert.equal(check.macros.length, 6, `${width}x${height}: expected 6 macro buttons`);
        const minHeight = width < 768 ? 44 : 24;
        for (const m of check.macros) {
            assert.ok(m.height >= minHeight && m.width >= 44, `${width}x${height}: macro ${m.id} too small (${m.width}x${m.height}, expected >= 44x${minHeight})`);
            assert.ok(m.left >= check.macroBar.left - 1 && m.right <= check.macroBar.right + 1, `${width}x${height}: macro ${m.id} clipped horizontally`);
        }
        assert.ok(check.reset.height >= minHeight && check.reset.width >= 44, `${width}x${height}: Reset button too small (${check.reset.width}x${check.reset.height})`);
        assert.ok(
            check.reset.left >= check.macroBar.left - 1 && check.reset.right <= check.macroBar.right + 2,
            `${width}x${height}: Reset button must sit inside the under-deck macro bar (${JSON.stringify(check.reset)} vs ${JSON.stringify(check.macroBar)})`,
        );
        if (width >= 1280) {
            const barCenter = (check.macroBar.left + check.macroBar.right) / 2;
            assert.ok(Math.abs(barCenter - width / 2) <= 24, `${width}x${height}: macro bar off-center (${barCenter} vs ${width / 2})`);
            assert.ok(width - check.reset.right >= 160, `${width}x${height}: Reset button should sit beside deck, not stranded at right viewport edge (right=${check.reset.right})`);
        }
        const file = await shoot(`home-console-${width}x${height}.png`);
        report.viewports[`${width}x${height}`] = { ...check, file };
    }

    await writeFile(join(outDir, 'home-console-macros-report.json'), JSON.stringify(report, null, 2));
    console.log('HOME CONSOLE MACROS QA PASSED:', JSON.stringify({
        coldLoad: report.coldLoad,
        homeCodeSync: report.homeCodeSync,
        hardwareControls: report.hardwareControls,
        performanceMacros: report.performanceMacros,
        limiterStress: report.limiterStress,
    }, null, 2));
} finally {
    try {
        await send('Browser.close').catch(() => {});
    } catch {}
    try {
        socket?.close();
    } catch {}
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
}
