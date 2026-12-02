// node tools/test-studio-grow-instrument-browser.mjs http://127.0.0.1:3163 [--save-evidence directory]
// Uses the installed Chromium and native Web Audio. The paired IDE flow has its own browser suite.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:3163');
assert.ok((origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) ||
    origin.href === 'https://strudelzeroai.canner.app/');
const output = process.argv[3] === '--save-evidence' ? resolve(process.argv[4]) : null;
if (output) await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'grow-instrument-'));
const chromium = process.env.AETHER_QA_BROWSER || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync) || 'chromium';
const browser = spawn(chromium, ['--headless=new', '--no-first-run', '--disable-extensions',
    '--disable-background-networking', '--no-proxy-server', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
let startupError, socket, sequence = 0;
browser.on('error', err => { startupError = err; });
const pending = new Map();
const report = {};
const screenFrames = [];
let recordingStarted;

async function savePerformanceVideo(audioFile, lastTime) {
    const frames = screenFrames.filter(frame => frame.time > recordingStarted && frame.time <= lastTime);
    const first = screenFrames.filter(frame => frame.time <= recordingStarted).at(-1) ?? frames[0];
    assert.ok(first && frames.length >= 4, 'Expected live frames of the growing plant');
    frames.unshift({ ...first, time: recordingStarted });
    const timeline = [];
    for (const [i, frame] of frames.entries()) {
        const name = 'grow-frame-' + i + '.jpg';
        await writeFile(join(profile, name), Buffer.from(frame.data, 'base64'));
        timeline.push("file '" + name + "'", 'duration ' + Math.max(.001, (frames[i + 1]?.time ?? lastTime) - frame.time));
    }
    timeline.push("file 'grow-frame-" + (frames.length - 1) + ".jpg'");
    const input = join(profile, 'frames.ffconcat');
    await writeFile(input, timeline.join('\n') + '\n');
    const encoded = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat',
        '-i', input, '-i', audioFile, '-c:v', 'libx264', '-preset', 'fast', '-r', '30', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-movflags', '+faststart', '-shortest', join(output, 'grow-performance.mp4')], { encoding: 'utf8' });
    assert.equal(encoded.status, 0, encoded.stderr || encoded.error?.message);
}

async function until(label, check, timeout = 18000) {
    const end = Date.now() + timeout;
    let lastError;
    while (Date.now() < end) {
        if (startupError) throw startupError;
        try { const value = await check(); if (value) return value; } catch (err) { lastError = err; }
        await delay(70);
    }
    throw new Error('Timed out waiting for ' + label, { cause: lastError });
}
function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
    });
}
async function read(fn, ...args) {
    const response = await cdp('Runtime.evaluate', {
        expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', returnByValue: true, awaitPromise: true,
    });
    if (response.exceptionDetails) throw new Error(response.result.description || response.exceptionDetails.text);
    return response.result.value;
}
async function screenshot(name) {
    if (!output) return;
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
}
function mouse(type, pos, buttons = 0) {
    const event = { type, ...pos, buttons };
    if (buttons) event.button = 'left';
    if (type !== 'mouseMoved') Object.assign(event, { button: 'left', clickCount: 1 });
    return cdp('Input.dispatchMouseEvent', event);
}
async function key(name, code) {
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
}

// Observe existing destination connections. No AudioContext is constructed by this probe.
function observeAudio() {
    const qa = window.growQA = { contexts: 0, mic: 0, starts: 0, analysers: [], filters: [], recording: null };
    const connect = AudioNode.prototype.connect;
    const createFilter = BaseAudioContext.prototype.createBiquadFilter;
    BaseAudioContext.prototype.createBiquadFilter = function () {
        const filter = createFilter.call(this); qa.filters.push(filter); return filter;
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) { qa.starts++; return start.apply(this, args); };
    const Native = window.AudioContext;
    window.AudioContext = new Proxy(Native, { construct(target, args) {
        qa.contexts++; return Reflect.construct(target, args);
    } });
    if (navigator.mediaDevices?.getUserMedia) {
        const mic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (...args) => { qa.mic++; return mic(...args); };
    }
    AudioNode.prototype.connect = function (dest, ...args) {
        const result = connect.call(this, dest, ...args);
        if (dest !== this.context.destination) return result;
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0;
        connect.call(this, analyser);
        qa.analysers.push(analyser);
        return result;
    };
    qa.signal = () => {
        let loudest = { rms: 0, centroidHz: 0, highBandPower: 0 };
        for (const analyser of qa.analysers) {
            const wave = new Float32Array(analyser.fftSize), bins = new Float32Array(analyser.frequencyBinCount);
            analyser.getFloatTimeDomainData(wave); analyser.getFloatFrequencyData(bins);
            const rms = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
            let sum = 0, moment = 0, highBandPower = 0;
            for (let i = 1; i < bins.length; i++) {
                const power = 10 ** (bins[i] / 10); sum += power; moment += power * i;
                const hz = i * analyser.context.sampleRate / analyser.fftSize;
                if (hz >= 5000 && hz <= 10000) highBandPower += power;
            }
            if (rms > loudest.rms) loudest = { rms, centroidHz: moment / sum * analyser.context.sampleRate / analyser.fftSize, highBandPower };
        }
        return { ...loudest, contexts: qa.contexts, microphone: qa.mic, starts: qa.starts,
            cutoffs: qa.filters.filter(f => f.type === 'lowpass').map(f => Math.round(Math.min(f.context.sampleRate / 2,
                f.frequency.value * 2 ** (f.detune.value / 1200)))),
            listening: document.querySelector('.garden-instrument')?.dataset.gardenListening === 'true' };
    };
    qa.startRecording = () => {
        const level = a => {
            const samples = new Float32Array(a.fftSize);
            a.getFloatTimeDomainData(samples);
            return samples.reduce((sum, value) => sum + value * value, 0);
        };
        const analyser = qa.analysers.filter(a => a.context.state === 'running').sort((a, b) => level(b) - level(a))[0];
        if (!analyser) throw new Error('No live analyser to record');
        const target = analyser.context.createMediaStreamDestination();
        connect.call(analyser, target);
        const recorder = new MediaRecorder(target.stream, { mimeType: 'audio/webm;codecs=opus' });
        const chunks = [];
        recorder.ondataavailable = e => chunks.push(e.data);
        recorder.start();
        qa.stopRecording = () => new Promise(resolve => {
            recorder.onstop = async () => {
                analyser.disconnect(target);
                target.stream.getTracks().forEach(track => track.stop());
                const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
                let binary = '';
                for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
                resolve(btoa(binary));
            };
            recorder.stop();
        });
        return Date.now() / 1000;
    };
}
const signal = () => read(() => window.growQA.signal());
const growth = () => read(() => parseFloat(document.querySelector('#garden-radial-control').dataset.growth));
async function centre() {
    return read(() => {
        const el = document.querySelector('#garden-radial-control');
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, size: r.width };
    });
}
async function setGrowth(value) {
    await read(v => {
        const el = document.querySelector('input[aria-label="Branch growth"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v / 100));
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await until('growth ' + value, async () => (await growth()) === value);
    await delay(75);
}

// Verify an actual 44 px hit disk inside every sector in screen coordinates.
// Bounding boxes alone also include pixels that belong to adjacent notes.
function hitTargets() {
    const el = document.querySelector('#garden-radial-control'), r = el.getBoundingClientRect();
    const x0 = r.x + r.width / 2, y0 = r.y + r.height / 2;
    return [...el.querySelectorAll('[data-branch][role=button]')].map(sector => {
        const n = Number(sector.dataset.branch), a = n * Math.PI / 6 - Math.PI / 2;
        for (let ratio = .35; ratio <= .49; ratio += .004) {
            const x = x0 + Math.cos(a) * r.width * ratio, y = y0 + Math.sin(a) * r.height * ratio;
            const contains = (dx, dy) => sector.contains(document.elementFromPoint(x + dx, y + dy));
            if (contains(0, 0) && Array.from({ length: 32 }, (_, i) => i * Math.PI / 16)
                .every(t => contains(22 * Math.cos(t), 22 * Math.sin(t)))) return { note: n, x, y, diameter: 44 };
        }
        return { note: n, diameter: 0 };
    });
}

async function findBranch(c, branch = 0, near = false) {
    // Use native moves to locate either solid wood (touch/drag) or its nearby hover field.
    const axis = branch * Math.PI / 6 - Math.PI / 2;
    for (const distance of (near ? [.26, .23, .20, .18, .15, .12] : [.17, .14, .12, .1, .08, .20, .23, .26])) {
        for (const offset of [0, -.05, .05, -.1, .1, -.18, .18, -.26, .26]) {
            const p = { x: c.x + c.size * distance * Math.cos(axis + offset), y: c.y + c.size * distance * Math.sin(axis + offset) };
            await mouse('mouseMoved', p);
            if (await read((n, near) => {
                const el = document.querySelector('#garden-radial-control');
                const arc = el?.querySelector('[data-proximity-arc]');
                if (!el || !arc || el.dataset.hoverBranch !== String(n)) return false;
                const distance = arc.getAttribute('d') ? arc.getTotalLength() * el.getBoundingClientRect().width / 200 : 0;
                return near ? distance >= 8 && distance <= 24 : distance <= 3;
            }, branch, near)) return p;
        }
    }
    throw new Error('Cannot find a hoverable twig for branch ' + branch);
}
async function openGrow(width, height) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: width < 768, maxTouchPoints: 5 });
    const room = 'instrument-' + width + '-' + Date.now();
    await cdp('Page.navigate', { url: origin.origin + '/?room=' + room + '#studio=garden' });
    await until('new ' + width + ' px Garden', () => read(id => location.search.includes(id)
        && window.innerWidth === Number(id.split('-')[1]) && document.querySelector('#garden-radial-control [data-grow-surface]') !== null, room), 90000);
    if (output) await read(() => document.querySelector('nextjs-portal')?.style.setProperty('display', 'none'));
    // These are silent setup actions; live gestures below use trusted pointer input.
    await read(() => {
        const panel = document.querySelector('.garden-instrument');
        const select = panel.querySelector('.garden-mobile-track select, select.garden-mobile-track');
        const button = [...panel.querySelectorAll('button')].find(el => el.textContent.trim() === 'Bass');
        if (button) button.click();
        else if (select) { select.value = 'bass'; select.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    await until('bass plant', () => read(() => document.querySelector('.garden-name')?.textContent.includes('Bass')));
    await read(() => { document.querySelector('.garden-extra').open = true; });
    for (const [label, value, button] of [['Garden seed name', 'subsoil', 'Plant seed'],
        ['Grow variation prompt', 'Give this bass more bite', 'Grow 3']]) {
        await read((label, value) => {
            const el = document.querySelector('input[aria-label="' + label + '"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }, label, value);
        await read((label, input) => {
            const form = document.querySelector('input[aria-label="' + input + '"]').closest('form');
            [...form.querySelectorAll('button')].find(el => el.textContent.trim() === label).click();
        }, button, label);
    }
    const slots = await read(() => [...document.querySelectorAll('[data-slot]')].map(el => el.dataset.slot));
    assert.deepEqual(slots, ['Original', 'A', 'B', 'C']);
    await until('three available variations', () => read(() => ['A', 'B', 'C'].every(id => {
        const el = document.querySelector('[data-slot="' + id + '"]'); return el && !el.disabled;
    })));
    await read(() => document.querySelector('[data-slot="B"]').click());
    await until('variation B selected', () => read(() => document.querySelector('.garden-seed').dataset.selectedSlot === 'B'));
    return centre();
}

try {
    const port = await until('browser launch', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    socket.onmessage = ({ data }) => {
        const m = JSON.parse(data), task = pending.get(m.id);
        if (m.method === 'Page.screencastFrame') {
            screenFrames.push({ time: m.params.metadata.timestamp, data: m.params.data });
            void cdp('Page.screencastFrameAck', { sessionId: m.params.sessionId });
            return;
        }
        if (!task) return;
        pending.delete(m.id);
        if (m.error) task.reject(new Error(m.error.message)); else task.resolve(m.result);
    };
    await cdp('Page.enable');
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: '(' + observeAudio.toString() + ')()' });
    for (const [width, height] of [[1440, 900], [390, 844]]) {
        let c = await openGrow(width, height);
        const cold = await signal();
        assert.equal(cold.contexts, 0); assert.equal(cold.microphone, 0);
        const specimen = await read(() => {
            const el = document.querySelector('#garden-radial-control');
            return { seed: el.dataset.plantSeed, branch: Number(el.dataset.selectedBranch),
                renderer: el.querySelector('[data-garden-plant-scene]').dataset.renderer, box: el.getBoundingClientRect().toJSON() };
        });
        assert.ok(['webgl', 'canvas2d'].includes(specimen.renderer));
        let otherRadii;
        for (const percent of [0, 25, 50, 100]) {
            await setGrowth(percent);
            const radii = await read(index => JSON.parse(document.querySelector('#garden-radial-control').dataset.radii).filter((_, i) => i !== index), specimen.branch);
            if (otherRadii) assert.deepEqual(radii, otherRadii, 'Changing one branch must preserve the other eleven');
            otherRadii = radii;
            await screenshot('grow-' + width + '-' + String(percent).padStart(3, '0'));
        }
        await setGrowth(25);
        c = await centre();
        const targets = await read(hitTargets);
        assert.equal(targets.length, 12);
        assert.ok(targets.every(t => t.diameter === 44), '44 px diameter for every playable note: ' + JSON.stringify(targets));
        const p = await findBranch(c, specimen.branch);
        const hover = await signal();
        assert.equal(hover.contexts, 0); assert.equal(hover.starts, 0);
        const drag = async (type, at) => {
            if (width > 768) return mouse(type === 'down' ? 'mousePressed' : type === 'up' ? 'mouseReleased' : 'mouseMoved', at, type === 'up' ? 0 : 1);
            return cdp('Input.dispatchTouchEvent', { type: type === 'down' ? 'touchStart' : type === 'up' ? 'touchEnd' : 'touchMove',
                touchPoints: type === 'up' ? [] : [{ ...at, id: 1, radiusX: 2, radiusY: 2 }] });
        };
        if (width < 768) {
            // Complete a deliberate ring tap first on browsers that unlock on touchend.
            const target = targets[specimen.branch];
            await drag('down', { x: target.x, y: target.y }); await drag('up', p);
            await until('initial tap released', async () => !(await signal()).listening);
        }
        const filming = output && width > 768;
        if (filming) await cdp('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
        await drag('down', p);
        await until('audible held bass', async () => { const s = await signal(); return s.listening && s.rms > .001; });
        if (filming) {
            recordingStarted = await read(() => window.growQA.startRecording());
            await delay(300);
        }
        const baseGrowth = await growth();
        const angle = specimen.branch * Math.PI / 6 - Math.PI / 2;
        assert.equal(baseGrowth, 25, 'Pressing a branch should keep its stored growth');
        const tremor = width > 768 ? 3 : 6;
        await drag('move', { x: p.x + Math.cos(angle) * tremor, y: p.y + Math.sin(angle) * tremor });
        assert.equal(await growth(), baseGrowth, 'Sub-threshold movement should keep the current length');
        const outer = { x: p.x + Math.cos(angle) * c.size * .21, y: p.y + Math.sin(angle) * c.size * .21 };
        const glide = async (from, to) => {
            const count = filming ? 18 : 1;
            for (let i = 1; i <= count; i++) {
                await drag('move', { x: from.x + (to.x - from.x) * i / count, y: from.y + (to.y - from.y) * i / count });
                if (filming) await delay(38);
            }
        };
        await glide(p, outer);
        await until('outward growth', async () => {
            const value = await growth();
            if (value <= baseGrowth + 15) {
                const state = await read(() => ({ selected: document.querySelector('#garden-radial-control').dataset.selectedBranch,
                    dragging: document.querySelector('#garden-radial-control').dataset.dragging, status: document.querySelector('.garden-workflow-row [role=status]')?.textContent }));
                throw new Error(JSON.stringify({ value, baseGrowth, p, outer, ...state }));
            }
            return true;
        }, 4000);
        const extended = await growth();
        await delay(160);
        const outward = await signal();
        assert.ok(outward.listening && outward.rms > .001);
        await glide(outer, p);
        await until('return growth', async () => Math.abs((await growth()) - baseGrowth) <= 3);
        if (width > 768) {
            const focus = await read(() => {
                const wheel = document.querySelector('[aria-label="Mod wheel · Filter +"]'); wheel.focus({ preventScroll: true });
                return document.activeElement === wheel;
            });
            assert.ok(focus, 'mod wheel focus');
            const wheel = [];
            for (const [name, code] of [['Home', 36], ['End', 35], ['Home', 36]]) {
                if (filming && wheel.length > 0) {
                    const upward = name === 'End';
                    for (let i = 0; i < 9; i++) { await key(upward ? 'PageUp' : 'PageDown', upward ? 33 : 34); await delay(45); }
                }
                await key(name, code);
                await delay(350);
                // The detuned oscillators beat against one another. Compare the upper harmonics over
                // several analysis windows to distinguish a cutoff sweep from a change of phase.
                const samples = [];
                for (let i = 0; i < 10; i++) { samples.push(await signal()); await delay(60); }
                wheel.push({ ...samples.at(-1), highBandPower: samples.reduce((sum, s) => sum + s.highBandPower, 0) / samples.length });
            }
            assert.ok(wheel.every(s => s.listening && s.rms > .001), 'held note persisted across wheel gestures');
            assert.equal(wheel[0].starts, wheel[2].starts, 'wheel must not retrigger oscillators');
            assert.ok(wheel[1].cutoffs.some((v, i) => v > (wheel[0].cutoffs[i] || Infinity) * 1.2),
                'Native low-pass filter opened: ' + JSON.stringify(wheel));
            assert.ok(wheel[1].highBandPower > Math.max(wheel[0].highBandPower, wheel[2].highBandPower) * 2,
                'Opening the filter should raise 5–10 kHz harmonic power by at least 3 dB: ' + JSON.stringify(wheel));
            report.modWheel = wheel;
        }
        await drag('up', p);
        await until('release silence', async () => { const s = await signal(); return !s.listening && s.rms < .00001; });
        const beforeHover = await signal();
        if (width > 768) {
            const untouched = await read(() => document.querySelector('#garden-radial-control').dataset.radii);
            await mouse('mouseMoved', { x: c.x + c.size * .42, y: c.y });
            const near = await findBranch(c, specimen.branch, true);
            await until('enabled proximity sounds without pressing', async () => { const s = await signal(); return s.listening && s.rms > .001; });
            const proximity = await signal();
            assert.ok(proximity.starts > beforeHover.starts);
            report.proximity = { offStem: near, hold: proximity, registeredBranch: specimen.branch, initialStarts: beforeHover.starts };
            await screenshot('grow-proximity');
            await delay(180);
            assert.equal((await signal()).starts, proximity.starts, 'a stationary pointer sustains the same note');
            assert.equal(await read(() => document.querySelector('#garden-radial-control').dataset.radii), untouched);
            await drag('down', near);
            assert.equal((await signal()).starts, proximity.starts, 'pressing the sounding branch promotes the same held note');
            await drag('up', near);
            await mouse('mouseMoved', { x: c.x + c.size * .42, y: c.y });
        }
        await until('proximity exit settles', async () => !(await signal()).listening && (await signal()).rms < .00001);
        const released = await signal();
        assert.equal(released.microphone, 0);
        if (output && width > 768) {
            const lastTime = await read(() => Date.now() / 1000);
            const audio = await read(() => window.growQA.stopRecording());
            await cdp('Page.stopScreencast');
            const audioFile = join(output, 'bass-drag-and-filter.webm');
            await writeFile(audioFile, Buffer.from(audio, 'base64'));
            await savePerformanceVideo(audioFile, lastTime);
        }
        // Operate the physical arc at the edge of the bulb with the same pointer type as the branch.
        const initial = await read(() => {
            const knob = document.querySelector('[data-filter-wheel-handle] circle:last-child').getBoundingClientRect();
            return { x: knob.x + knob.width / 2, y: knob.y + knob.height / 2 };
        });
        const dist = Math.hypot(initial.x - c.x, initial.y - c.y);
        const knobAt = progress => ({
            x: initial.x + (initial.x - c.x) * progress * c.size / dist,
            y: initial.y + (initial.y - c.y) * progress * c.size / dist,
        });
        await drag('down', initial);
        await until('an idle wheel gesture auditions a held sound', async () => {
            const reading = await signal();
            return reading.listening && reading.rms > .001;
        });
        const wheelClosed = await signal();
        await drag('move', knobAt(.14));
        await delay(280);
        const wheelOpen = await signal();
        assert.equal(wheelOpen.starts, wheelClosed.starts, 'the physical filter gesture sustains the same note');
        assert.ok(wheelOpen.cutoffs.some((cutoff, i) => cutoff > (wheelClosed.cutoffs[i] || Infinity) * 1.2),
            'physical wheel move must open a filter on the sounding voice');
        await drag('move', initial);
        await delay(250);
        const wheelReturned = await signal();
        assert.equal(wheelReturned.starts, wheelClosed.starts);
        await drag('up', initial);
        assert.equal(await read(() => document.querySelector('input[aria-label="Mod wheel · Filter +"]').value), '0');
        assert.equal(await growth(), baseGrowth);
        assert.ok(wheelClosed.starts > released.starts);
        await until('released wheel audition settles', async () => !(await signal()).listening && (await signal()).rms < .00001);
        report[`physicalWheel${width}`] = { closed: wheelClosed, open: wheelOpen, returned: wheelReturned };
        if (width > 768) {
            await drag('down', p);
            await until('second held note', async () => (await signal()).listening);
            await key('Escape', 27);
            await until('Escape releases the note', async () => { const s = await signal(); return !s.listening && s.rms < .00001; });
            await drag('up', p);
        }
        report[width] = { viewport: [width, height], specimen, cold, hover, before: baseGrowth, extended, returned: await growth(), outward, released, targets };
        console.log('PASS ' + width + '×' + height + ': cold hover, four growth stages, 12 note targets, audible out/back drag, silent release');
    }
    if (output) await writeFile(join(output, 'instrument-results.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
    if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' }));
        socket.close();
    }
    if (browser.exitCode === null) {
        await Promise.race([once(browser, 'exit').catch(() => {}), delay(1500)]);
        if (browser.exitCode === null) browser.kill();
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(e => {
        if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e;
    });
}
