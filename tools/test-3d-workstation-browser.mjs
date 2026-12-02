// End-to-end Chromium 3D Turntable-Synthesizer, WebGL, CodeMirror OLED & Web Audio QA
// Usage: node tools/test-3d-workstation-browser.mjs http://127.0.0.1:3115
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(
    base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname),
    'Run 3D workstation browser QA against a local loopback server only.',
);

const outDir = resolve(process.env.STRUDEL_QA_EVIDENCE_DIR ?? 'docs/design/studio-ui/verification/turntable-3d/antigravity');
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

const profile = await mkdtemp(join(tmpdir(), 'strudel-3d-qa-'));
const browser = spawn(
    chrome,
    [
        '--headless=new',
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
        await delay(120);
    }
    throw new Error(`Timed out waiting for: ${label}`, { cause: lastErr });
}

let socket;
const report = {
    url: base.href,
    testedAt: new Date().toISOString(),
    checks: {},
    audioMetrics: null,
    screenshots: [],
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

    const shoot = async (name) => {
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const fullPath = join(outDir, name);
        await writeFile(fullPath, Buffer.from(data, 'base64'));
        report.screenshots.push(name);
        return fullPath;
    };

    const setViewport = (width, height, mobile = width < 768) =>
        send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });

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

    const checkOledFit = async () => {
        const fit = await waitFor('LCD plane matches the four projected glass corners', () => read(`(() => {
            const rig = window.__strudelWorkstation3D;
            const glass = document.querySelector('[data-testid="workstation-oled-glass"]');
            const canvas = document.querySelector('[data-testid="workstation-3d-stage"] canvas');
            if (!glass || !canvas || rig?.oledCornersPx?.length !== 4) return null;
            const rect = canvas.getBoundingClientRect();
            const chrome = canvas.closest('main').querySelector('header').parentElement;
            const contentCenter = chrome.getBoundingClientRect().left + chrome.clientWidth / 2;
            const corners = [[0,0], [100,0], [0,100], [100,100]];
            const distances = corners.map(([left,top], index) => {
                const probe = document.createElement('span');
                Object.assign(probe.style, {position:'absolute', left:left+'%', top:top+'%', width:'0px', height:'0px', pointerEvents:'none'});
                glass.appendChild(probe);
                const dom = probe.getBoundingClientRect();
                probe.remove();
                const projected = rig.oledCornersPx[index];
                return Math.hypot(dom.left - rect.left - projected[0], dom.top - rect.top - projected[1]);
            });
            return { count: document.querySelectorAll('[data-testid="turntable-oled"]').length,
                maxError: Math.max(...distances), centerError: Math.abs(rect.left + rect.width / 2 - contentCenter),
                overflow: chrome.scrollWidth - chrome.clientWidth };
        })()`));
        assert.equal(fit.count, 1);
        assert.ok(fit.maxError <= 2, `LCD glass corners differ by ${fit.maxError}px`);
        assert.ok(fit.centerError <= 1, `Turntable canvas is ${fit.centerError}px off center`);
        assert.ok(fit.overflow <= 1, `Home deck overflows horizontally by ${fit.overflow}px`);
        return fit;
    };

    await send('Page.enable');
    await send('Runtime.enable');

    // Inject cold-load activity spy before hydration
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            const spy = { contexts: 0, workers: 0, mic: 0, audioContexts: [], audioOutputs: [] };
            window.__qa3DSpy = spy;
            const NativeAudio = window.AudioContext;
            window.AudioContext = new Proxy(NativeAudio, {
                construct(target, args, newTarget) {
                    spy.contexts++;
                    const inst = Reflect.construct(target, args, newTarget);
                    spy.audioContexts.push(inst);
                    return inst;
                },
            });
            const connect = AudioNode.prototype.connect;
            AudioNode.prototype.connect = function (destination, ...indices) {
                if (this.context instanceof NativeAudio && destination === this.context.destination && !spy.audioOutputs.includes(this)) {
                    spy.audioOutputs.push(this);
                }
                return connect.call(this, destination, ...indices);
            };
            const NativeWorker = window.Worker;
            window.Worker = new Proxy(NativeWorker, {
                construct(target, args, newTarget) {
                    spy.workers++;
                    return Reflect.construct(target, args, newTarget);
                },
            });
            if (navigator.mediaDevices) {
                Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
                    configurable: true,
                    value: () => { spy.mic++; return Promise.reject(new DOMException('blocked', 'NotAllowedError')); },
                });
            }
        })();`,
    });

    await setViewport(1440, 900);
    await send('Page.navigate', { url: new URL('/', base).href });
    await waitFor(
        'Home 3D workstation mounted',
        () =>
            read(
                `document.readyState === 'complete' && Boolean(document.querySelector('[data-testid="workstation-3d-stage"]')) && Boolean(document.querySelector('[data-testid="turntable-oled"]')) && Boolean(window.__strudelWorkstation3D?.ready)`,
            ),
        45_000,
    );
    await delay(500);

    // 1. Verify 21-node GLB loaded into WebGL + Static Camera + Heroic Scale + 0 cold AudioContexts / Workers / Mic
    const coldState = await read(`(() => {
        const canvas = document.querySelector('[data-testid="workstation-3d-stage"] canvas');
        const cRect = canvas ? canvas.getBoundingClientRect() : { width: 0, height: 0, left: 0, top: 0 };
        const oled = document.querySelector('[data-testid="turntable-oled"]');
        const oRect = oled ? oled.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        return {
            contexts: window.__qa3DSpy.contexts,
            workers: window.__qa3DSpy.workers,
            mic: window.__qa3DSpy.mic,
            nodeCount: window.__strudelWorkstation3D?.nodeCount ?? 0,
            staticCamera: window.__strudelWorkstation3D?.staticCamera ?? false,
            canvasCount: document.querySelectorAll('[data-testid="workstation-3d-stage"] canvas').length,
            canvasWidth: Math.round(cRect.width),
            canvasHeight: Math.round(cRect.height),
            canvasPoint: { x: Math.round(cRect.left + 40), y: Math.round(cRect.top + 40) },
            oledBefore: { left: Number(oRect.left.toFixed(1)), top: Number(oRect.top.toFixed(1)), width: Math.round(oRect.width) },
            scrollOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
    })()`);
    assert.equal(coldState.contexts, 0, `Expected 0 cold AudioContexts on Home load, got ${coldState.contexts}`);
    assert.equal(coldState.workers, 0, `Expected 0 cold Workers on Home load, got ${coldState.workers}`);
    assert.equal(coldState.mic, 0, `Expected 0 cold mic calls on Home load, got ${coldState.mic}`);
    assert.equal(coldState.nodeCount, 21, `Expected all 21 GLB nodes bound in R3F, got ${coldState.nodeCount}`);
    assert.equal(coldState.staticCamera, true, 'Expected 3D turntable camera to be locked static (no OrbitControls)');
    assert.ok(coldState.canvasCount >= 1, 'Expected active WebGL <canvas> in 3D workstation stage');
    assert.ok(coldState.canvasWidth >= 850, `Expected heroic full-bleed 3D stage width >= 850px on 1440x900, got ${coldState.canvasWidth}px`);
    assert.ok(coldState.scrollOverflow <= 0, `Desktop 1440x900 horizontal overflow: ${coldState.scrollOverflow}px`);

    // Prove dragging across the 3D canvas background does NOT orbit or shift the turntable!
    await send('Input.dispatchMouseEvent', { x: coldState.canvasPoint.x, y: coldState.canvasPoint.y, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { x: coldState.canvasPoint.x + 180, y: coldState.canvasPoint.y + 95, type: 'mouseMoved', button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { x: coldState.canvasPoint.x + 180, y: coldState.canvasPoint.y + 95, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    await delay(150);
    const oledAfterDrag = await read(`(() => {
        const r = document.querySelector('[data-testid="turntable-oled"]').getBoundingClientRect();
        return { left: Number(r.left.toFixed(1)), top: Number(r.top.toFixed(1)) };
    })()`);
    assert.ok(
        Math.abs(oledAfterDrag.left - coldState.oledBefore.left) <= 0.5 &&
        Math.abs(oledAfterDrag.top - coldState.oledBefore.top) <= 0.5,
        `Turntable must stay 100% static when dragging canvas: before=${JSON.stringify(coldState.oledBefore)}, after=${JSON.stringify(oledAfterDrag)}`,
    );
    report.checks.coldLoadAndGlb21 = { ...coldState, oledAfterDrag };
    report.checks.oledFit1440 = await checkOledFit();
    await shoot('01-home-3d-workstation-idle-1440x900.png');

    // 1b. Full HD 1920x1080 widescreen monitor check + screenshot
    await setViewport(1920, 1080, false);
    await delay(350);
    const fhdWidth = await read(`Math.round(document.querySelector('[data-testid="workstation-3d-stage"] canvas')?.getBoundingClientRect().width ?? 0)`);
    assert.ok(fhdWidth >= 1450, `Expected heroic 1920x1080 stage width >= 1450px, got ${fhdWidth}px`);
    report.checks.fhd1920x1080CanvasWidth = fhdWidth;
    report.checks.oledFit1920 = await checkOledFit();
    await shoot('00-home-3d-workstation-1920x1080.png');
    await setViewport(1440, 900, false);
    await delay(250);

    // 2. Verify zero forbidden cold-blue colors on Home
    const blueViolations = await read(`(() => {
        const forbidden = new Set(${JSON.stringify(FORBIDDEN_RGB)});
        const hits = [];
        for (const el of document.querySelectorAll('[data-testid="studio-presentation"], [data-testid="studio-presentation"] *')) {
            const st = getComputedStyle(el);
            for (const prop of ['color', 'backgroundColor', 'borderTopColor']) {
                if (forbidden.has(st[prop])) hits.push(el.tagName + ':' + prop + '=' + st[prop]);
            }
        }
        return hits.slice(0, 10);
    })()`);
    assert.deepEqual(blueViolations, [], `Forbidden cold-blue colors found on Home: ${blueViolations.join(', ')}`);
    report.checks.zeroColdBlueHome = true;

    // 3. Hold a generated take until the platter is turning with the tonearm parked.
    const rockPrompt = 'Create a 132 BPM rock track with distorted guitars, realistic acoustic drums and a powerful bassline';
    const reply = {
        type: 'update_tracks', bpm: 132, thought: '132 BPM rock transport fixture.',
        tracks: {
            drums: 's("bd ~ sd ~").gain(0.25)', bass: 'note("a2*4").s("sine").gain(0.22)',
            melody: '', voice: '', fx: '',
        },
    };
    await read(`(() => {
        const fetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            if (url.pathname !== '/api/agent') return fetch(input, init);
            return new Promise(resolve => { window.qaReleaseHomeTake = () => resolve(Response.json(${JSON.stringify(reply)})); });
        };
    })()`);
    const deckTransport = 'document.querySelector(\'[data-testid="home-deck-transport"]\')';
    const deckButton = label => `[...(${deckTransport}?.querySelectorAll('button') ?? [])].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
    const submitHeldTake = async prompt => {
        await read('window.qaReleaseHomeTake = null');
        await click(`document.querySelector('#home-music-request')`, 'home music request textarea');
        await send('Input.insertText', { text: prompt });
        await click(`document.querySelector('button[aria-label="Send"]')`, 'Generate Music button');
        await waitFor('Home holds the response while cueing', () => read(`typeof window.qaReleaseHomeTake === 'function' && ${deckTransport}?.dataset.state === 'cueing'`));
    };
    const beforeGenerate = await read(`({ platter: window.__strudelWorkstation3D.platterAngleRad, tonearm: window.__strudelWorkstation3D.tonearmAngleRad })`);
    await submitHeldTake(rockPrompt);
    await waitFor(
        'Platter starts spinning before the music response resolves',
        () => read(`Math.abs(window.__strudelWorkstation3D.platterAngleRad - ${beforeGenerate.platter}) > 0.15`),
    );
    assert.ok(Math.abs(await read('window.__strudelWorkstation3D.tonearmAngleRad') - beforeGenerate.tonearm) < 0.05,
        'The cue must leave the tonearm parked');
    assert.equal(await read(`Boolean(document.querySelector('[aria-label="Music result"]'))`), false);
    assert.equal(await read(`(${deckButton('Stop')})?.disabled`), false,
        'Stop must be reachable during the first generation');
    report.checks.platterCueBeforeResult = true;
    await read('window.qaReleaseHomeTake()');

    // 4. The response starts playback without a second user gesture.
    await waitFor(
        '132 BPM take playing with the tonearm on the groove',
        () =>
            read(`(() => {
                const s = window.__strudelWorkstation3D;
                const oled = document.querySelector('[data-testid="turntable-oled"]');
                return ${deckTransport}?.dataset.state === 'playing' && oled?.innerText.includes('132 BPM') && s.tonearmAngleRad < -0.25;
            })()`),
        35_000,
    );
    await delay(800);
    const duringPlay3D = await read(`({
        platter: window.__strudelWorkstation3D.platterAngleRad,
        tonearm: window.__strudelWorkstation3D.tonearmAngleRad,
        liveBadge: document.querySelector('[data-testid="turntable-oled"]')?.innerText.includes('LIVE') ?? false,
        runningContexts: window.__qa3DSpy.audioContexts.filter(c => c.state === 'running').length,
    })`);
    assert.equal(duringPlay3D.liveBadge, true, 'OLED status chip must switch to LIVE during playback');
    assert.ok(duringPlay3D.runningContexts >= 1, 'Expected at least 1 running Web Audio context during playback');
    report.checks.livePlaybackAnd3DKinematics = duringPlay3D;
    await shoot('02-home-3d-workstation-playing-1440x900.png');

    // 5. Capture real continuous 2.2s PCM audio from the live AudioContext to verify audible signal & < -1.0 dBFS headroom
    const pcmResult = await read(`(async () => {
        const ctx = window.__qa3DSpy.audioContexts.find(c => c.state === 'running');
        if (!ctx) return { ok: false, reason: 'No running AudioContext' };
        const master = window.__qa3DSpy.audioOutputs.findLast(node => node.context === ctx);
        if (!master) return { ok: false, reason: 'No node connected to the audio output' };
        const proc = ctx.createScriptProcessor(2048, 2, 2);
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0;
        const leftChunks = [];
        let captured = 0;
        const targetSamples = Math.round(ctx.sampleRate * 2.2);
        proc.onaudioprocess = (ev) => {
            if (captured >= targetSamples) return;
            const input = ev.inputBuffer.getChannelData(0);
            const copy = new Float32Array(input.length);
            copy.set(input);
            leftChunks.push(copy);
            captured += input.length;
        };
        master.connect(proc);
        proc.connect(silentSink);
        silentSink.connect(ctx.destination);
        const deadline = performance.now() + 5000;
        while (captured < targetSamples && performance.now() < deadline) {
            await new Promise(r => setTimeout(r, 80));
        }
        try { master.disconnect(proc); } catch {}
        try { proc.disconnect(); } catch {}
        try { silentSink.disconnect(); } catch {}
        const merged = new Float32Array(captured);
        let offset = 0;
        for (const chunk of leftChunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
        }
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < merged.length; i++) {
            const v = merged[i];
            sumSq += v * v;
            const a = Math.abs(v);
            if (a > peak) peak = a;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, merged.length));
        const b64 = (() => {
            const pcm16 = new Int16Array(merged.length);
            for (let i = 0; i < merged.length; i++) {
                pcm16[i] = Math.round(Math.max(-1, Math.min(1, merged[i])) * 32767);
            }
            const bytes = new Uint8Array(pcm16.buffer);
            let bin = '';
            const step = 0x8000;
            for (let i = 0; i < bytes.length; i += step) {
                bin += String.fromCharCode(...bytes.subarray(i, i + step));
            }
            return btoa(bin);
        })();
        return {
            ok: merged.length > 8000,
            sampleRate: ctx.sampleRate,
            sampleCount: merged.length,
            durationSec: Number((merged.length / ctx.sampleRate).toFixed(2)),
            rmsDbfs: rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(2)) : -120,
            peakDbfs: peak > 1e-6 ? Number((20 * Math.log10(peak)).toFixed(2)) : -120,
            pcm16Base64: b64,
        };
    })()`);
    report.audioMetrics = {
        ok: pcmResult.ok,
        sampleRate: pcmResult.sampleRate,
        sampleCount: pcmResult.sampleCount,
        durationSec: pcmResult.durationSec,
        rmsDbfs: pcmResult.rmsDbfs,
        peakDbfs: pcmResult.peakDbfs,
    };
    assert.equal(pcmResult.ok, true, 'Expected continuous live Web Audio capture');
    assert.ok(pcmResult.rmsDbfs > -42, `Expected audible 132 BPM rock RMS > -42 dBFS, got ${pcmResult.rmsDbfs}`);
    assert.ok(pcmResult.peakDbfs < -1.0, `Expected clean headroom peak < -1.0 dBFS, got ${pcmResult.peakDbfs}`);
    if (pcmResult.pcm16Base64) {
        const pcmBytes = Buffer.from(pcmResult.pcm16Base64, 'base64');
        const wavHeader = Buffer.alloc(44);
        wavHeader.write('RIFF', 0);
        wavHeader.writeUInt32LE(36 + pcmBytes.length, 4);
        wavHeader.write('WAVE', 8);
        wavHeader.write('fmt ', 12);
        wavHeader.writeUInt32LE(16, 16);
        wavHeader.writeUInt16LE(1, 20);
        wavHeader.writeUInt16LE(1, 22);
        wavHeader.writeUInt32LE(pcmResult.sampleRate || 48000, 24);
        wavHeader.writeUInt32LE((pcmResult.sampleRate || 48000) * 2, 28);
        wavHeader.writeUInt16LE(2, 32);
        wavHeader.writeUInt16LE(16, 34);
        wavHeader.write('data', 36);
        wavHeader.writeUInt32LE(pcmBytes.length, 40);
        await writeFile(join(outDir, 'rock-132bpm-workstation-master.wav'), Buffer.concat([wavHeader, pcmBytes]));
    }

    // Keyboard equivalents for the two audible stems in the generated fixture.
    // Physical pads, empty roles and the microphone are exercised in test-home-playable-workstation.
    for (const stem of ['drums', 'bass']) {
        await read(`(() => { const el = document.querySelector('[data-pad-stem="${stem}"]'); el.focus(); el.click(); return true; })()`);
        await delay(90);
        const mutedCheck = await read(`({
            pressed: document.querySelector('[data-pad-stem="${stem}"]')?.getAttribute('aria-pressed'),
            travelY: window.__strudelWorkstation3D?.padTravelY?.['${stem}'] ?? 0,
        })`);
        assert.equal(mutedCheck.pressed, 'false', `Pad ${stem} must reflect muted state`);
        await read(`(() => { const el = document.querySelector('[data-pad-stem="${stem}"]'); el.click(); el.blur(); return true; })()`);
        await delay(90);
        const pressedActive = await read(`document.querySelector('[data-pad-stem="${stem}"]')?.getAttribute('aria-pressed')`);
        assert.equal(pressedActive, 'true', `Pad ${stem} must restore active state`);
    }

    const knobCheck = await read(`(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        const before = { ...window.__strudelWorkstation3D.knobAnglesRad };
        for (const key of ['level', 'filter', 'resonance', 'delay', 'reverb', 'room']) {
            const input = document.querySelector('[data-knob="' + key + '"]');
            if (!input) throw new Error('Missing knob control ' + key);
            setter.call(input, '0.25');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const pitch = document.querySelector('[data-control="pitch-fader"]');
        setter.call(pitch, '0.06');
        pitch.dispatchEvent(new Event('input', { bubbles: true }));
        pitch.dispatchEvent(new Event('change', { bubbles: true }));
        return { before };
    })()`);
    await delay(200);
    const afterKnobs = await read(`({
        knobs: window.__strudelWorkstation3D.knobAnglesRad,
        pitchOffsetZ: window.__strudelWorkstation3D.pitchOffsetZ,
    })`);
    assert.notEqual(
        knobCheck.before.filter.toFixed(3),
        afterKnobs.knobs.filter.toFixed(3),
        'Dragging FILTER knob must rotate 3D Knob_Filter mesh',
    );
    assert.ok(afterKnobs.pitchOffsetZ < -0.015, `Moving PITCH to +6% must slide 3D Pitch_Fader, got ${afterKnobs.pitchOffsetZ}`);
    report.checks.hardwareControls3DSync = { pitchOffsetZ: afterKnobs.pitchOffsetZ, filterAngleRad: afterKnobs.knobs.filter };

    const openDeck = async () => {
        if (!await read(`Boolean(document.querySelector('[aria-label="Deck controls"]:popover-open'))`)) {
            await click(deckButton('Deck'), 'Deck menu');
        }
    };
    for (const view of ['mix', 'arrange', 'garden', 'code']) {
        await openDeck();
        const label = view.toUpperCase() + ' view';
        await click(`document.querySelector('[aria-label="Deck controls"] button[aria-label="${label}"]')`, label);
        await waitFor(`LCD switches to ${view}`, () => read(`Boolean(document.querySelector('[data-testid="turntable-oled"] [data-pane="${view}"]'))`));
        if (view === 'mix') await shoot('03-oled-mix-view-1440x900.png');
    }
    report.checks.deckViewsVerified = ['CODE', 'MIX', 'ARRANGE', 'GARDEN'];

    await openDeck();
    await click(deckButton('Record'), 'Deck Record');
    await delay(900);
    await click(deckButton('Stop recording'), 'Deck Stop recording');
    await waitFor('recording is available to download', () => read(`Boolean(document.querySelector('[aria-label="Download the recorded take"]')?.href.startsWith('blob:'))`));
    report.checks.recordingExercised = true;

    await click(deckButton('Stop'), 'Deck Stop');
    await waitFor(
        'Tonearm returns smoothly to rest on Stop',
        () => read(`window.__strudelWorkstation3D.tonearmAngleRad > -0.10`),
        12_000,
    );
    report.checks.stopAndTonearmPark = await read(`window.__strudelWorkstation3D.tonearmAngleRad`);

    const canceledPrompt = 'Prepare another take for cancellation';
    await submitHeldTake(canceledPrompt);
    await click(deckButton('Stop'), 'Stop the pending take');
    await read('window.qaReleaseHomeTake()');
    await waitFor('the canceled result arrived', () => read(`document.querySelector('[aria-label="New take ready"]')?.innerText.includes(${JSON.stringify(canceledPrompt)})`));
    assert.equal(await read(`${deckTransport}.dataset.state`), 'idle', 'A late result must stay paused after Stop');
    report.checks.stopCancelsPendingTake = true;

    // 7. Mobile 390x844 responsive check + screenshot
    await setViewport(390, 844, true);
    await delay(400);
    const mobileOverflow = await read(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(mobileOverflow <= 0, `Mobile 390x844 horizontal overflow: ${mobileOverflow}px`);
    report.checks.mobileResponsive = { width: 390, height: 844, overflowPx: mobileOverflow };
    await shoot('04-home-3d-workstation-mobile-390x844.png');

    // 8. Synplant Garden + Grow-palette Strudel Chat Dock visual check
    await setViewport(1440, 900, false);
    await delay(250);
    report.checks.oledFitAfterMobile = await checkOledFit();
    await send('Page.navigate', { url: new URL('/#studio=garden', base).href });
    await waitFor(
        'Garden view loaded',
        () => read(`Boolean(document.querySelector('[data-studio-chat-dock]')) || Boolean(document.querySelector('button[aria-label="Toggle assistant"]'))`),
        25_000,
    );
    const chatOpen = await read(`Boolean(document.querySelector('[data-studio-chat-dock]'))`);
    if (!chatOpen) {
        await click(`document.querySelector('button[aria-label="Toggle assistant"]')`, 'Open Strudel Chat Dock');
        await delay(300);
    }
    await shoot('05-garden-grow-chat-1440x900.png');

    await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    console.log('3D Workstation Chromium QA PASSED:', JSON.stringify(report.checks, null, 2));
} finally {
    try {
        socket?.close();
    } catch {}
    browser.kill();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
}
