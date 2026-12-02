// Node 22+, local Chromium/Edge:
//   node tools/test-studio-garden-browser.mjs http://127.0.0.1:3000
//   node tools/test-studio-garden-browser.mjs http://127.0.0.1:3000 --save-evidence docs/fixtures/studio-garden-listening
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { require as tsRequire } from 'tsx/cjs/api';
import Meyda from 'meyda';

const { getGardenPlantSkeleton, hitGardenPlantBranch, visibleTwigPoints, projectGardenPoint } =
    tsRequire('../src/lib/synplant/plantGeometry.ts', import.meta.url);
const { GARDEN_TRAVEL_RATIO, GARDEN_VIEW, branchAngle } = tsRequire('../src/components/homeGardenContracts.ts', import.meta.url);

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Garden browser QA is loopback HTTP only.');
const evidenceFlagIdx = process.argv.indexOf('--save-evidence');
const evidenceDir = evidenceFlagIdx !== -1 ? resolve(process.argv[evidenceFlagIdx + 1] ?? 'docs/fixtures/studio-garden-listening') : null;
if (evidenceDir) await mkdir(evidenceDir, { recursive: true });

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const ffmpegPath = [
    'ffmpeg',
    'C:/Users/carlos/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.0.1-full_build/bin/ffmpeg.exe',
].find(p => p === 'ffmpeg' ? spawnSync(p, ['-version'], { stdio: 'ignore' }).status === 0 : existsSync(p));

function encodeWavMono(samples, sampleRate = 48000) {
    const buffer = Buffer.alloc(44 + samples.length * 2);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + samples.length * 2, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(samples.length * 2, 40);
    for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
    }
    return buffer;
}

function analyzePcmSlice(samples, sampleRate = 48000) {
    if (!samples || samples.length === 0) {
        return { count: 0, peak: 0, rms: 0, peakDbfs: -Infinity, rmsDbfs: -Infinity, centroidHz: 0, attackMs: 0 };
    }
    let peak = 0;
    let peakIdx = 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        const a = Math.abs(v);
        if (a > peak) { peak = a; peakIdx = i; }
        sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / samples.length);
    const peakDbfs = peak > 1e-9 ? 20 * Math.log10(peak) : -Infinity;
    const rmsDbfs = rms > 1e-9 ? 20 * Math.log10(rms) : -Infinity;

    // Average across the measured segment so the phase of a single note or noise
    // burst at a frame boundary does not determine the result.
    const N = 1024;
    Meyda.bufferSize = N;
    Meyda.windowingFunction = 'hanning';
    let magSum = 0;
    let weightedSum = 0;
    for (let start = 0; start + N <= samples.length; start += N / 2) {
        const magnitudes = Meyda.extract('amplitudeSpectrum', samples.subarray(start, start + N));
        for (let k = 1; k < magnitudes.length; k++) {
            magSum += magnitudes[k];
            weightedSum += k * sampleRate / N * magnitudes[k];
        }
    }
    const centroidHz = magSum > 1e-9 ? weightedSum / magSum : 0;

    // Attack time 10% -> 90% of peak
    let t10 = 0;
    let t90 = peakIdx;
    for (let i = 0; i <= peakIdx; i++) {
        if (Math.abs(samples[i]) >= peak * 0.1) { t10 = i; break; }
    }
    for (let i = t10; i <= peakIdx; i++) {
        if (Math.abs(samples[i]) >= peak * 0.9) { t90 = i; break; }
    }
    const attackMs = ((t90 - t10) / sampleRate) * 1000;

    return {
        count: samples.length,
        peak: Number(peak.toFixed(5)),
        rms: Number(rms.toFixed(5)),
        peakDbfs: Number.isFinite(peakDbfs) ? Number(peakDbfs.toFixed(2)) : -120,
        rmsDbfs: Number.isFinite(rmsDbfs) ? Number(rmsDbfs.toFixed(2)) : -120,
        centroidHz: Number(centroidHz.toFixed(1)),
        attackMs: Number(attackMs.toFixed(2)),
    };
}

const profile = await mkdtemp(join(tmpdir(), 'aether-garden-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--no-proxy-server', '--remote-debugging-port=0', '--window-size=1440,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', error => { startupError = error; });

async function waitFor(label, check, timeout = 18_000) {
    const deadline = Date.now() + timeout;
    let cause;
    while (Date.now() < deadline) {
        if (startupError) throw startupError;
        try {
            const value = await check();
            if (value) return value;
        } catch (error) { cause = error; }
        await delay(100);
    }
    throw new Error(`Timed out: ${label}`, { cause });
}

let socket;
try {
    const port = await waitFor('Chromium DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
    const pageTarget = pages.find(page => page.type === 'page' && page.url === 'about:blank') ?? pages.find(page => page.type === 'page');
    assert.ok(pageTarget, 'Chromium must expose a page for this test.');
    socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let sequence = 0;
    let modelRequests = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++sequence;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 15_000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            if (url.pathname === '/api/agent' || url.pathname === '/api/complete') modelRequests++;
            const local = url.origin === base.origin && !url.pathname.startsWith('/api/');
            void send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', local
                ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
        const task = pending.get(message.id);
        if (!task) return;
        pending.delete(message.id);
        clearTimeout(task.timeout);
        if (message.error) task.fail(new Error(message.error.message));
        else task.done(message.result);
    });

    async function read(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    }
    const firstVisible = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.getClientRects().length)`;
    const button = (label, section) => `Array.from(${section ? `${section}?.querySelectorAll('button') ?? []` : "document.querySelectorAll('button')"}).find(
        el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const buttonByAria = (label, section) => `Array.from(${section ? `${section}?.querySelectorAll('button') ?? []` : "document.querySelectorAll('button')"}).find(
        el => el.getClientRects().length && el.getAttribute('aria-label')?.trim() === ${JSON.stringify(label)})`;
    const gardenDraft = `(${firstVisible('section[aria-label="Track drafts in Garden"]')})`;
    const draftText = `${gardenDraft}?.querySelector('textarea[aria-label="bass Strudel draft"]')?.value`;
    const chatInput = firstVisible('input[aria-label="Chat command input"]');
    const resolveControl = label => `Array.from(document.querySelectorAll('input,select,textarea')).find(el => el.getClientRects().length &&
        (el.getAttribute('aria-label')?.trim() === ${JSON.stringify(label)} ||
        Array.from(el.labels ?? []).some(own => own.textContent.trim().startsWith(${JSON.stringify(label)}))))`;

    async function click(locator, label) {
        const point = await waitFor(label, () => read(`(() => {
            const node = ${locator};
            if (!node?.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const r = node.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
            if (node.matches('button,summary')) {
                node.focus({ preventScroll: true });
                if (document.activeElement === node) return { keyboard: true };
            }
            return null;
        })()`));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
        }
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    }

    async function fill(locator, label, text) {
        await click(locator, label);
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyA', key: 'a', modifiers: 2, commands: ['selectAll'] });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyA', key: 'a', modifiers: 2 });
        await send('Input.insertText', { text });
        assert.equal(await read(`(${locator})?.value`), text);
    }

    async function choose(label, value) {
        const locator = resolveControl(label);
        await waitFor(label, () => read(`Boolean(${locator})`));
        const type = await read(`(${locator}).tagName + ':' + ((${locator}).type || '')`);
        if (type.startsWith('INPUT:') && type !== 'INPUT:range') return fill(locator, label, value);
        await read(`(() => {
            const element = ${locator};
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, ${JSON.stringify(value)});
            element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        })()`);
        assert.equal(await read(`(${locator})?.value`), value);
    }

    const stopped = () => read(`Boolean(document.querySelector('[data-studio-main-transport][data-studio-transport-armed="false"]')) &&
        !document.querySelector('[data-studio-main-transport="playing"]') && !window.__strudelScheduler__?.started`);

    async function exportProject() {
        await click(button('Code'), 'Code tab');
        await click(button('Channel rack'), 'open track documents');
        const index = await read('window.__gardenQaSnapshots.length');
        await click(button('Export snapshot'), 'Export Studio project');
        const snapshot = await waitFor('exported project JSON', () => read(`window.__gardenQaSnapshots[${index}]`));
        assert.equal(typeof snapshot.revision, 'number');
        assert.deepEqual(Object.keys(snapshot.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
        return snapshot;
    }

    async function assertUnchanged(expected, action, checkZeroAudioContexts = true) {
        assert.equal(await stopped(), true, `${action}: transport must remain stopped.`);
        if (checkZeroAudioContexts) {
            assert.equal(await read('window.__gardenQaAudioContexts'), 0, `${action}: no Web Audio context should have been created.`);
        }
        const actual = await exportProject();
        for (const key of ['tracks', 'revision', 'draft', 'multiDraft']) {
            assert.deepEqual(actual[key], expected[key], `${action}: ${key} changed.`);
        }
    }

    async function reloadStudio(openTab = 'Patches') {
        const before = await read('performance.timeOrigin');
        await send('Page.reload', { ignoreCache: true });
        await waitFor('a fresh Studio document', () => read(`performance.timeOrigin !== ${before} && document.readyState === 'complete'`), 30_000);
        await click(button('Garden'), 'Garden after reload');
        if (openTab) {
            await click(button(openTab), `${openTab} after reload`);
        }
        if (openTab === 'Patches') {
            await waitFor('ready patch form', () => read(`(${button('Save patch favorite')})?.disabled === false`));
        }
    }

    async function clearAudioCapture() {
        await read('window.__gardenQaAudio.reset(); true');
    }

    async function readAudioChunk(sinceIndex = 0) {
        const meta = await read(`window.__gardenQaAudio.meta(${sinceIndex})`);
        const floats = new Float32Array(meta.count);
        let offset = 0;
        while (offset < meta.count) {
            const slice = await read(`window.__gardenQaAudio.slice(${sinceIndex + offset}, ${Math.min(meta.count - offset, 24000)})`);
            for (let i = 0; i < slice.length; i++) floats[offset + i] = slice[i];
            offset += slice.length;
        }
        return { samples: floats, sampleRate: meta.sampleRate, nextIndex: meta.total };
    }

    await send('Page.enable');
    await send('DOM.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            window.__gardenQaSnapshots = [];
            window.__gardenQaAudioContexts = 0;
            window.__gardenQaFailNextUnlock = false;
            const chunks = [];
            let totalSamples = 0;
            let sampleRate = 48000;
            window.__gardenQaAudio = {
                reset() { chunks.length = 0; totalSamples = 0; },
                total() { return totalSamples; },
                meta(from = 0) { return { total: totalSamples, count: Math.max(0, totalSamples - from), sampleRate }; },
                slice(from, len) {
                    const out = [];
                    let cursor = 0;
                    const end = from + len;
                    for (const c of chunks) {
                        const cEnd = cursor + c.length;
                        if (cEnd > from && cursor < end) {
                            const s = Math.max(0, from - cursor);
                            const e = Math.min(c.length, end - cursor);
                            for (let i = s; i < e; i++) out.push(c[i]);
                        }
                        cursor = cEnd;
                        if (cursor >= end) break;
                    }
                    return out;
                }
            };

            const NativeAC = window.AudioContext || window.webkitAudioContext;
            if (typeof NativeAC === 'function') {
                const origConnect = AudioNode.prototype.connect;
                AudioNode.prototype.connect = function(dest, ...rest) {
                    if (dest && dest === this.context?.destination && !this.__gardenQaTapped) {
                        const tap = this.context.__gardenQaTap;
                        if (tap && this !== tap) {
                            return origConnect.call(this, tap, ...rest);
                        }
                    }
                    return origConnect.call(this, dest, ...rest);
                };
                const Proxied = new Proxy(NativeAC, {
                    construct(target, args, ctor) {
                        if (window.__gardenQaFailNextUnlock) {
                            window.__gardenQaFailNextUnlock = false;
                            throw new DOMException('Simulated audio device lock', 'NotAllowedError');
                        }
                        window.__gardenQaAudioContexts++;
                        const ctx = Reflect.construct(target, args, ctor);
                        sampleRate = ctx.sampleRate || 48000;
                        const tap = ctx.createGain();
                        const proc = ctx.createScriptProcessor(1024, 1, 1);
                        proc.onaudioprocess = (ev) => {
                            const data = ev.inputBuffer.getChannelData(0);
                            const copy = new Float32Array(data.length);
                            copy.set(data);
                            chunks.push(copy);
                            totalSamples += copy.length;
                        };
                        tap.__gardenQaTapped = true;
                        proc.__gardenQaTapped = true;
                        origConnect.call(tap, ctx.destination);
                        origConnect.call(tap, proc);
                        origConnect.call(proc, ctx.destination);
                        ctx.__gardenQaTap = tap;
                        return ctx;
                    }
                });
                window.AudioContext = Proxied;
                if (window.webkitAudioContext) window.webkitAudioContext = Proxied;
            }
            const create = URL.createObjectURL;
            URL.createObjectURL = function(blob) {
                if (blob instanceof Blob && blob.type === 'application/json') {
                    const index = window.__gardenQaSnapshots.length;
                    window.__gardenQaSnapshots.push(null);
                    blob.text().then(text => { window.__gardenQaSnapshots[index] = JSON.parse(text); }).catch(() => {});
                }
                return create.call(URL, blob);
            };
            const anchorClick = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function() {
                if (this.download !== 'studio-project.json') return anchorClick.call(this);
            };
        })()`,
    });

    const url = new URL('/', base);
    url.searchParams.set('room', `garden-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: url.href });
    assert.equal(navigation.errorText, undefined);
    const initial = await exportProject();
    assert.equal(initial.draft, null);
    assert.equal(await stopped(), true);
    assert.equal(await read('window.__gardenQaAudioContexts'), 0, 'Cold entry must create zero AudioContexts.');

    // ─── PHASE 1: Cold layout + Patches / Favorites / Drafts / Apply / Undo / Chat (0 AudioContexts) ───
    await click(button('Garden'), 'Garden tab');
    await waitFor('Garden radial control on entry', () => read('Boolean(document.querySelector("#garden-radial-control")?.getClientRects().length)'));
    const viewport = (width, height, mobile = width < 768) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });

    const expectGardenLayout = async (stacked, description) => {
        await waitFor(description, () => read(`(() => {
            const seed = document.querySelector('.garden-seed').getBoundingClientRect();
            const library = document.querySelector('.garden-library').getBoundingClientRect();
            const svg = document.querySelector('#garden-radial-control').getBoundingClientRect();
            const branches = Array.from(document.querySelectorAll('#garden-radial-control [role="button"][data-branch]'));
            const seedBtn = document.querySelector('[data-grow-controls] button[aria-label="Edit parent seed DNA"]');
            const hitBoxOk = el => {
                const r = el.getBoundingClientRect();
                return r.width >= 44 && r.height >= 44 && Boolean(el.getAttribute('aria-label'));
            };
            const seedRect = seedBtn?.getBoundingClientRect();
            const seedOk = Boolean(seedRect && seedRect.width >= 40 && seedRect.height >= 40);
            const slots = [...document.querySelectorAll('#garden-comparison-bar [data-slot]')];
            const slotRow = slots[0]?.parentElement.getBoundingClientRect();
            const targetsOk = seedOk && branches.every(hitBoxOk) && slots.length === 4
                && slotRow.top >= svg.bottom - 1 && slots.every(slot => slot.getBoundingClientRect().width >= 44
                    && (innerWidth >= 768 || slot.getBoundingClientRect().height >= 44));
            const libraryOk = innerWidth <= 1340
                ? library.width === 0 && hitBoxOk(document.querySelector('[aria-label="Open patch library"]'))
                : (${stacked} ? library.top >= seed.bottom - 1 : seed.width > library.width && library.left >= seed.right - 1);
            return branches.length === 12
                && targetsOk
                && Math.abs(svg.width - svg.height) < 1.5 && svg.width >= 200 && svg.right <= innerWidth + 1
                && libraryOk;
        })()`));
    };

    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
        await viewport(width, height);
        await waitFor('Garden viewport at ' + width, () => read(`innerWidth === ${width}`));
        if (width === 1280) {
            await expectGardenLayout(true, 'Garden adapts to open chat on laptop');
            const closeAssistant = firstVisible('button[aria-label="Close assistant"]');
            if (await read(`Boolean(${closeAssistant})`)) {
                await click(closeAssistant, 'give Garden the full editor width');
            }
        }
        await expectGardenLayout(width === 390, 'Radial control and library geometry at ' + width);
        if (width === 390) {
            await click(buttonByAria('Open patch library'), 'open mobile patch drawer');
            await waitFor('close button receives focus', () => read('document.activeElement?.getAttribute("aria-label") === "Close patch library"'));
            await send('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
            await waitFor('focus returns to mobile library trigger', () => read('document.activeElement?.getAttribute("aria-label") === "Open patch library"'));
            await expectGardenLayout(true, 'library drawer returns to closed');
        }
    }
    await viewport(1440, 900);
    assert.equal(await read('window.__gardenQaAudioContexts'), 0, 'Cold Garden inspection and layout must create zero AudioContexts.');

    // Exercise Patches workflow while still at 0 AudioContexts
    await click(button('Patches'), 'Reproducible patches');
    const favorite = { version: 1, trackId: 'bass', seed: 'fern-qa', depth: 'wild', branch: 5 };
    await choose('Patch track', 'drums');
    await choose('Patch track', favorite.trackId);
    await fill(resolveControl('Patch seed'), 'Patch seed', favorite.seed);
    await choose('Mutation depth', favorite.depth);
    await choose('Patch branch', String(favorite.branch));
    await click(button('Save patch favorite'), 'Save Garden recipe');
    await assertUnchanged(initial, 'Save Garden favorite', true);
    await reloadStudio('Patches');
    const savedRecipes = resolveControl('Saved patch favorites');
    await waitFor('saved favorite survives reload', () => read(`Array.from((${savedRecipes})?.options ?? []).some(o => o.text.includes('fern-qa'))`));
    await choose('Patch track', 'melody');
    await fill(resolveControl('Patch seed'), 'A different unsaved seed', 'other-seed');
    await choose('Mutation depth', 'chaos');
    await choose('Patch branch', '8');
    const formValues = () => read(`[${['Patch track', 'Patch seed', 'Mutation depth', 'Patch branch'].map(label => `(${resolveControl(label)}).value`).join(',')}]`);
    await click(button('Show favorite JSON'), 'Open selected recipe as data');
    const jsonControl = resolveControl('Favorite plan JSON');
    const favoriteJson = await waitFor('read-only favorite JSON', () => read(`(${jsonControl})?.readOnly && (${jsonControl}).value`));
    assert.deepEqual(JSON.parse(favoriteJson), favorite);
    await read(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__gardenQaCopied = text; } } }); true`);
    await click(button('Copy JSON'), 'Copy displayed recipe');
    assert.equal(await read('window.__gardenQaCopied'), favoriteJson);
    await read(`navigator.clipboard.writeText = async () => { throw new DOMException('Not allowed', 'NotAllowedError'); }; true`);
    await click(button('Copy JSON'), 'Copy with clipboard permission denied');
    await waitFor('manual copy fallback', () => read(`Array.from(document.querySelectorAll('[role="status"]')).some(el => el.textContent.includes('copy it manually'))`));
    assert.equal(await read(`(${jsonControl}).value`), favoriteJson);
    assert.deepEqual(await formValues(), ['melody', 'other-seed', 'chaos', '8']);
    await click(button('Recall favorite'), 'Recall recipe settings');
    assert.deepEqual(await formValues(), ['bass', 'fern-qa', 'wild', '5']);
    await assertUnchanged(initial, 'Share and recall Garden favorite', true);
    await click(button('Garden'), 'Return to saved recipes');
    await click(button('Remove favorite'), 'Remove saved Garden favorite');
    await assertUnchanged(initial, 'Remove Garden favorite', true);
    await reloadStudio('Patches');
    assert.equal(await read(`Array.from((${savedRecipes})?.options ?? []).some(o => o.text.includes('fern-qa'))`), false);
    await choose('Patch track', favorite.trackId);
    await fill(resolveControl('Patch seed'), 'Patch seed', favorite.seed);
    await choose('Mutation depth', favorite.depth);
    await choose('Patch branch', String(favorite.branch));
    await click(button('Prepare Garden patch'), 'Prepare Garden patch');
    const prepared = await waitFor('Garden bass draft', () => read(draftText));
    assert.notEqual(prepared, initial.tracks.bass);
    assert.equal(await stopped(), true);
    await click(button('Audition next bar', gardenDraft), 'Audition with transport stopped');
    await waitFor('audition explains playback prerequisite', () => read(`Array.from(${gardenDraft}?.querySelectorAll('[role="status"]') ?? []).some(
        el => /audition needs|start playback|playing Code mixer/i.test(el.textContent))`));
    const staged = await exportProject();
    assert.deepEqual(staged.tracks, initial.tracks);
    assert.equal(staged.draft.trackId, 'bass');
    assert.equal(staged.draft.source, prepared);

    await click(button('Garden'), 'Return to Garden');
    await click(button('Apply draft', gardenDraft), 'Apply Garden draft');
    const applied = await exportProject();
    assert.equal(applied.revision, initial.revision + 1);
    assert.notEqual(applied.tracks.bass, initial.tracks.bass);
    assert.deepEqual({ ...applied.tracks, bass: initial.tracks.bass }, initial.tracks);
    await click(button('Garden'), 'Garden for Undo');
    await click(button('Undo', gardenDraft), 'Undo applied Garden patch');
    const reverted = await exportProject();
    assert.deepEqual(reverted.tracks, initial.tracks);
    assert.equal(await read('window.__gardenQaAudioContexts'), 0, 'Patches workflow never unlocked AudioContext.');

    // Chat /garden command stays local
    const chat = `/garden ${JSON.stringify(JSON.parse(favoriteJson))}`;
    const beforeChat = modelRequests;
    await click(chatInput, 'Chat command input');
    await send('Input.insertText', { text: chat });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('chat draft in Code', () => read(`Array.from(document.querySelectorAll('textarea[aria-label="bass Strudel draft"]')).some(
        el => el.getClientRects().length && el.value === ${JSON.stringify(prepared)})`));
    assert.equal(modelRequests, beforeChat);
    await click(button('Garden'), 'Garden to discard chat draft');
    await click(button('Discard', gardenDraft), 'Discard chat draft');
    const cleanBeforeGrow = await exportProject();

    // ─── PHASE 2 (AG-2): Audible Growth While Dragging (Mouse + Emulated Touch + Fine + Keyboard + Cancel + Exit) ───
    await click(button('Garden'), 'Open Garden for AG-2');
    await click(button('Grow'), 'Open Grow tab');
    async function openSeedTools() {
        if (!await read('Boolean(document.querySelector(".garden-extra[open]"))')) {
            await click('document.querySelector(".garden-extra > summary")', 'Open seed and branch tools');
        }
    }
    await openSeedTools();
    const namedSeedForm = 'document.querySelector(\'input[aria-label="Garden seed name"]\').form';
    await click(button('Bass', 'document.querySelector(".garden-instrument")'), 'Select Bass track');
    await fill(resolveControl('Garden seed name'), 'Set fixed seed subsoil', 'subsoil');
    await click(button('Plant seed', namedSeedForm), 'Plant deterministic seed subsoil');
    await delay(150);

    const measurements = {
        seed: { trackId: 'bass', name: 'subsoil', depth: 'wild' },
        branch: { index: 3, note: 'D#2' },
        desktopMouse: null,
        mobileTouchEmulated: null,
        fineControl: null,
        keyboard: null,
        cancelAndExit: {},
        genopatch: null,
        audioRetry: null,
    };

    async function branchDragPoints(branch = 3) {
        const { box, seed, radii } = await read(`(() => {
            const bulb = document.querySelector('#garden-radial-control');
            const svg = bulb.querySelector('[data-grow-surface]').ownerSVGElement;
            svg.scrollIntoView({block:'center', inline:'center'});
            return {box:svg.getBoundingClientRect().toJSON(), seed:bulb.dataset.plantSeed, radii:JSON.parse(bulb.dataset.radii)};
        })()`);
        const skeleton = getGardenPlantSkeleton(seed);
        const pixelScale = box.width / GARDEN_VIEW;
        const viewPoints = skeleton[branch].flatMap(twig => visibleTwigPoints(twig, radii[branch]).map(projectGardenPoint));
        viewPoints.sort((a, b) => Math.hypot(b.x, b.y) - Math.hypot(a.x, a.y));
        const point = viewPoints.find(p => hitGardenPlantBranch(skeleton, radii, p.x, p.y, 5 / pixelScale) === branch);
        assert.ok(point, `Missing playable branch ${branch} in plant ${seed} at ${radii[branch]} growth`);
        const angle = branchAngle(branch);
        return radius => {
            const travel = (radius - radii[branch]) * GARDEN_TRAVEL_RATIO * box.width;
            return {
                x: box.left + box.width / 2 + point.x * pixelScale + Math.cos(angle) * travel,
                y: box.top + box.height / 2 + point.y * pixelScale + Math.sin(angle) * travel,
            };
        };
    }

    async function runHeldDragAudition(mode) {
        const isTouch = mode === 'touch';
        await send('Emulation.setTouchEmulationEnabled', { enabled: false });
        if (isTouch) {
            await viewport(390, 844, true);
            await waitFor('390px phone viewport', () => read('innerWidth === 390'));
        } else {
            await viewport(1440, 900, false);
            await waitFor('1440px desktop viewport', () => read('innerWidth === 1440'));
        }
        await delay(200);

        // Ensure fixed seed subsoil at growth 0 before drag
        await fill(resolveControl('Garden seed name'), 'Set fixed seed', 'subsoil');
        await click(button('Plant seed', namedSeedForm), 'Plant seed before drag');
        await delay(120);

        const ptAt = await branchDragPoints();

        const frameDir = evidenceDir ? join(profile, `ag2-frames-${mode}`) : null;
        if (frameDir) await mkdir(frameDir, { recursive: true });
        let frameIdx = 0;
        const captureFrame = async () => {
            if (!frameDir) return;
            const { data } = await send('Page.captureScreenshot', { format: 'png' });
            await writeFile(join(frameDir, `frame_${String(frameIdx++).padStart(4, '0')}.png`), Buffer.from(data, 'base64'));
        };

        if (isTouch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await clearAudioCapture();
        const dispatchStart = async (pt) => isTouch
            ? send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] })
            : send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
        const dispatchMove = async (pt) => isTouch
            ? send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] })
            : send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
        const dispatchEnd = async (pt) => isTouch
            ? send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            : send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });

        const pathSteps = [
            ['r0.00_start', 'start', 0.0, 360],
            ['r0.25', 'move', 0.25, 360],
            ['r0.50_first', 'move', 0.5, 360],
            ['r1.00_hold', 'move', 1.0, 420],
            ['r1.00_pause', 'hold', 1.0, 320],
            ['r0.50_return', 'move', 0.5, 360],
            ['r0.00_return', 'move', 0.0, 360],
            ['released_silence', 'end', 0.0, 420],
        ];

        const segments = [];
        const startedAt = Date.now();
        await captureFrame();

        for (const [label, action, r, holdMs] of pathSteps) {
            const pt = ptAt(r);
            if (action === 'start') await dispatchStart(pt);
            else if (action === 'move') await dispatchMove(pt);
            else if (action === 'end') await dispatchEnd(pt);

            // Let smoothing ramp / release settle ~120ms before taking steady-state measurement
            await delay(action === 'end' ? 160 : 120);
            const segStart = await read('window.__gardenQaAudio.total()');
            await captureFrame();
            await delay(Math.max(140, holdMs - 140));
            const segChunk = await readAudioChunk(segStart);
            await captureFrame();
            const ui = await read(`({
                listening: document.querySelector('#garden-radial-control')?.hasAttribute('data-listening') ?? false,
                slider: Number(document.querySelector('input[aria-label="Branch growth"]')?.value),
                caption: document.querySelector('.garden-selected small')?.textContent?.trim(),
                title: document.querySelector('.garden-selected h4')?.textContent?.trim(),
                notes: document.querySelector('.garden-selected code')?.textContent?.trim(),
            })`);
            segments.push({ label, targetRadius: r, action, ui, audio: analyzePcmSlice(segChunk.samples, segChunk.sampleRate) });
        }

        if (isTouch) await send('Emulation.setTouchEmulationEnabled', { enabled: false });
        const full = await readAudioChunk(0);
        const elapsedSec = Math.max(2, (Date.now() - startedAt) / 1000);

        // Assertions for AG-2 (Checks 10-11)
        const heldSegments = segments.filter(s => s.action !== 'end');
        for (const seg of heldSegments) {
            assert.equal(seg.ui.listening, true, `${mode} ${seg.label}: listening indicator must be active while held`);
            assert.ok(seg.audio.peak > 0.015 && seg.audio.rmsDbfs > -42, `${mode} ${seg.label}: expected audible signal while held, got ${JSON.stringify(seg.audio)}`);
        }
        const at0 = segments.find(s => s.label === 'r0.00_start');
        const at05First = segments.find(s => s.label === 'r0.50_first');
        const at1 = segments.find(s => s.label === 'r1.00_hold');
        const at1Pause = segments.find(s => s.label === 'r1.00_pause');
        const at05Return = segments.find(s => s.label === 'r0.50_return');
        const at0Return = segments.find(s => s.label === 'r0.00_return');
        const afterRelease = segments.find(s => s.label === 'released_silence');

        assert.ok(at0.ui.caption.includes('D#2') && at1.ui.slider >= 0.98,
            `${mode}: drag should grow D# from seed to full length: ${JSON.stringify(segments.map(s => [s.ui.slider, s.ui.caption, s.audio.centroidHz]))}`);
        assert.ok(at1Pause.audio.peak > 0.015, `${mode}: note must stay audible during mid-drag pause`);
        assert.ok(Math.abs(at1.audio.centroidHz - at0.audio.centroidHz) >= 90,
            `${mode}: expected audible spectral timbre change between r=0 (${at0.audio.centroidHz} Hz) and r=1 (${at1.audio.centroidHz} Hz)`);
        assert.equal(at05Return.ui.caption, at05First.ui.caption, `${mode}: returning to r=0.50 must restore identical parameters`);
        assert.equal(at05Return.ui.notes, at05First.ui.notes, `${mode}: returning to r=0.50 must restore identical notes`);
        assert.equal(at0Return.ui.caption, at0.ui.caption, `${mode}: returning to r=0.00 must restore the exact parent seed`);
        assert.equal(at0Return.ui.notes, at0.ui.notes, `${mode}: returning to r=0.00 must restore seed notes`);
        assert.equal(afterRelease.ui.listening, false, `${mode}: listening indicator must turn off after release`);
        assert.ok(afterRelease.audio.peak < 0.002, `${mode}: expected silence after release, got peak=${afterRelease.audio.peak}`);
        assert.equal(await stopped(), true, `${mode}: main Studio transport must stay stopped during Garden audition`);

        let wavFile = null;
        let mp4File = null;
        if (evidenceDir) {
            const stem = isTouch ? 'ag2-grow-drag-touch-emulated' : 'ag2-grow-drag-mouse';
            wavFile = join(evidenceDir, `${stem}.wav`);
            await writeFile(wavFile, encodeWavMono(full.samples, full.sampleRate));
            if (ffmpegPath && frameDir && frameIdx > 0) {
                mp4File = join(evidenceDir, `${stem}.mp4`);
                const fps = Math.max(2, frameIdx / elapsedSec);
                spawnSync(ffmpegPath, [
                    '-y', '-framerate', fps.toFixed(3),
                    '-i', join(frameDir, 'frame_%04d.png'),
                    '-i', wavFile,
                    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
                    '-c:a', 'aac', '-b:a', '128k', '-shortest',
                    mp4File,
                ], { stdio: 'ignore' });
            }
        }

        return {
            mode,
            inputMethod: isTouch ? 'Emulated touch (Chromium CDP 390x844 Input.dispatchTouchEvent)' : 'Desktop mouse (Chromium CDP 1440x900 Input.dispatchMouseEvent)',
            totalSamples: full.samples.length,
            sampleRate: full.sampleRate,
            wavFile,
            mp4File,
            segments,
        };
    }

    measurements.desktopMouse = await runHeldDragAudition('mouse');
    await assertUnchanged(cleanBeforeGrow, 'After desktop mouse held drag audition', false);
    await click(button('Garden'), 'Return to Garden for touch & fine tests');
    await click(button('Grow'), 'Grow tab for touch test');

    measurements.mobileTouchEmulated = await runHeldDragAudition('touch');
    await viewport(1440, 900, false);
    await waitFor('Restore desktop 1440 viewport', () => read('innerWidth === 1440'));

    // Fine control test: same pixel drag span (0.20 -> 0.60) normal vs Fine mode
    await choose('Branch growth', '0.2');
    const normalPoints = await branchDragPoints();
    const pNormStart = normalPoints(0.20);
    const pNormEnd = normalPoints(0.60);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pNormStart, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pNormEnd, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pNormEnd, button: 'left', buttons: 0, clickCount: 1 });
    const normalEnd = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    const normalDelta = Number((normalEnd - 0.20).toFixed(3));

    // Reset branch to 0.20 then enable Fine toggle and drag exact same span 0.20 -> 0.60
    await choose('Branch growth', '0.2');
    await delay(80);
    const resetVal = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    assert.ok(Math.abs(resetVal - 0.20) <= 0.03, `Expected branch reset near 0.20 before fine test, got ${resetVal}`);

    const fineControl = button('Fine', 'document.querySelector("[data-grow-controls]")');
    await click(fineControl, 'Enable Fine mode');
    await waitFor('Fine button pressed', () => read(`(${fineControl})?.getAttribute('aria-pressed') === 'true'`));
    const finePoints = await branchDragPoints();
    const pFineStart = finePoints(0.20);
    const pFineEnd = finePoints(0.60);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pFineStart, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pFineEnd, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pFineEnd, button: 'left', buttons: 0, clickCount: 1 });
    const fineEnd = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    const fineDelta = Number((fineEnd - resetVal).toFixed(3));
    assert.ok(normalDelta >= 0.35 && fineDelta > 0.04 && fineDelta < normalDelta * 0.45,
        `Fine mode must change growth less than normal over equal drag: normalDelta=${normalDelta}, fineDelta=${fineDelta} (resetVal=${resetVal}, fineEnd=${fineEnd})`);
    await click(fineControl, 'Disable Fine mode');
    measurements.fineControl = { normalDelta, fineDelta };

    // Keyboard equivalent test (+, Shift++, Home, End, ArrowRight)
    await read('document.querySelector(\'#garden-radial-control [role="button"][aria-pressed="true"]\').focus(); true');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await delay(80);
    const kbHome = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '+', code: 'Equal', windowsVirtualKeyCode: 187 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '+', code: 'Equal', windowsVirtualKeyCode: 187 });
    await delay(80);
    const kbNormalStep = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '+', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '+', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 0 });
    await delay(360);
    const kbFineStep = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    assert.equal(kbHome, 0);
    assert.ok(Math.abs(kbNormalStep - 0.05) < 0.005, `Expected keyboard + step 0.05, got ${kbNormalStep}`);
    assert.ok(Math.abs((kbFineStep - kbNormalStep) - 0.01) < 0.005, `Expected keyboard Shift++ fine step 0.01, got ${kbFineStep - kbNormalStep}`);
    measurements.keyboard = { kbHome, kbNormalStep, kbFineStep };

    // Pointer cancel / lost pointer capture silences audition immediately
    const pCancel = (await branchDragPoints())(kbFineStep);
    await read(`document.querySelector('[data-grow-surface]').addEventListener('pointerdown', e => window.__gardenQaOwner = e.pointerId, {once:true}); true`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pCancel, button: 'left', buttons: 1, clickCount: 1 });
    await waitFor('listening active before cancel', () => read('document.querySelector("#garden-radial-control")?.hasAttribute("data-listening")'));
    await read(`(() => {
        const surface = document.querySelector('[data-grow-surface]');
        surface.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: window.__gardenQaOwner, pointerType: 'mouse', isPrimary: true }));
    })()`);
    await delay(140);
    const cancelSilenceStart = await read('window.__gardenQaAudio.total()');
    await delay(200);
    const cancelChunk = await readAudioChunk(cancelSilenceStart);
    const cancelStats = analyzePcmSlice(cancelChunk.samples, cancelChunk.sampleRate);
    assert.equal(await read('document.querySelector("#garden-radial-control")?.hasAttribute("data-listening")'), false, 'Pointer cancel must turn off listening indicator');
    assert.ok(cancelStats.peak < 0.002, `Pointer cancel must silence audio, got peak=${cancelStats.peak}`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pCancel, button: 'left', buttons: 0, clickCount: 1 });
    measurements.cancelAndExit.pointerCancel = cancelStats;

    // Workspace exit silences held audition immediately
    const pExit = (await branchDragPoints())(kbFineStep);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pExit, button: 'left', buttons: 1, clickCount: 1 });
    await waitFor('listening active before workspace exit', () => read('document.querySelector("#garden-radial-control")?.hasAttribute("data-listening")'));
    await click(button('Code'), 'Leave Garden workspace while holding audition');
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pExit, button: 'left', buttons: 0, clickCount: 1 });
    await delay(140);
    const exitSilenceStart = await read('window.__gardenQaAudio.total()');
    await delay(200);
    const exitChunk = await readAudioChunk(exitSilenceStart);
    const exitStats = analyzePcmSlice(exitChunk.samples, exitChunk.sampleRate);
    assert.equal(await read('document.querySelector(".garden-instrument")?.dataset.gardenListening'), 'false', 'Leaving Garden must clear listening state');
    assert.ok(exitStats.peak < 0.002, `Leaving Garden must silence audio, got peak=${exitStats.peak}`);
    measurements.cancelAndExit.workspaceExit = exitStats;

    // ─── PHASE 3 (AG-3): Favorites reload, Replant, DNA, Perform, Genopatch Plucked Bass, Invalid File & Audio Retry ───
    await click(button('Garden'), 'Return to Garden for AG-3');
    await click(button('Grow'), 'Grow tab');
    // Save branch favorite, reload, verify favorite persists and reopens
    await click(buttonByAria('Save branch favorite'), 'Save current branch as favorite');
    await click(firstVisible('.garden-library-tabs button:last-child'), 'Open Favorites tab');
    assert.ok(await read('document.querySelectorAll(".garden-patch-row").length >= 1'), 'Saved branch favorite must appear in Favorites');
    await reloadStudio('Grow');
    await click(firstVisible('.garden-library-tabs button:last-child'), 'Reopen Favorites after reload');
    await waitFor('persisted Garden favorite after reload', () => read('document.querySelectorAll(".garden-patch-row").length >= 1'));
    await click(button('Plant', 'document.querySelector(".garden-library-footer")'), 'Reopen favorite as seed');
    await openSeedTools();
    await click(button('Replant', 'document.querySelector(".garden-selected")'), 'Replant selected branch');

    // Visit DNA and audition DNA without applying
    await click(button('DNA'), 'Open DNA tab');
    const dnaAudStart = await read('window.__gardenQaAudio.total()');
    await click(button('Audition DNA'), 'Audition DNA');
    await delay(260);
    const dnaAudStats = analyzePcmSlice((await readAudioChunk(dnaAudStart)).samples, 48000);
    assert.ok(dnaAudStats.peak > 0.015, `DNA audition must produce audible signal, got ${JSON.stringify(dnaAudStats)}`);
    await delay(400);

    // Visit Perform tab
    await click(button('Perform'), 'Open Perform tab');
    assert.ok(await read(`Boolean(${button('Sweep Out')})`), 'Perform transition controls visible');

    // Genopatch: Invalid file -> actionable error, then plucked bass fixture -> audition original + 4 candidates + Plant in Grow != Apply
    await click(button('Bass', 'document.querySelector(".garden-instrument")'), 'Select Bass track for Genopatch');
    await click(button('Genopatch'), 'Open Genopatch tab');
    const badFile = join(profile, 'corrupt-sample.wav');
    await writeFile(badFile, 'NOT_A_VALID_WAV_HEADER_DATA');
    const { root } = await send('DOM.getDocument');
    const { nodeId: inputNodeId } = await send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: 'input[aria-label="Import reference audio sample"]',
    });
    assert.ok(inputNodeId > 0, 'Genopatch file input must exist');
    await send('DOM.setFileInputFiles', { nodeId: inputNodeId, files: [badFile] });
    await waitFor('actionable invalid-file alert', () => read(`Array.from(document.querySelectorAll('[role="alert"]')).some(el => /Could not decode|valid/i.test(el.textContent))`));
    assert.equal(await read('document.querySelectorAll("[data-genopatch-strand]").length'), 0, 'Invalid file must not produce fake candidates');

    // Load real plucked bass WAV fixture
    const fixtureWav = resolve('docs/fixtures/studio-garden-listening/plucked-bass-fixture.wav');
    assert.ok(existsSync(fixtureWav), `Missing plucked bass fixture at ${fixtureWav}`);
    const { root: root2 } = await send('DOM.getDocument');
    const { nodeId: inputNodeId2 } = await send('DOM.querySelector', {
        nodeId: root2.nodeId,
        selector: 'input[aria-label="Import reference audio sample"]',
    });
    await send('DOM.setFileInputFiles', { nodeId: inputNodeId2, files: [fixtureWav] });
    await waitFor('4 Genopatch candidate strands', () => read('document.querySelectorAll("[data-genopatch-strand]").length === 4'));

    const genopatchTestNote = await read(`(${resolveControl('Genopatch test note')})?.value`);
    const genopatchReport = { fixtureWav, testNote: genopatchTestNote, original: null, strands: [] };

    // Audition original sample
    await clearAudioCapture();
    await click(buttonByAria('Audition original sample'), 'Audition original plucked bass');
    await delay(760);
    const origPcm = await readAudioChunk(0);
    const origStats = analyzePcmSlice(origPcm.samples, origPcm.sampleRate);
    assert.ok(origStats.peak > 0.02 && origStats.rmsDbfs > -35, `Original sample audition must be audible: ${JSON.stringify(origStats)}`);
    if (evidenceDir) await writeFile(join(evidenceDir, 'ag3-genopatch-original.wav'), encodeWavMono(origPcm.samples, origPcm.sampleRate));
    genopatchReport.original = origStats;

    // Audition all 4 candidate strands at the same test note and compare level + timbre
    for (const [slug, label] of [['a', 'Strand A'], ['b', 'Strand B'], ['c', 'Strand C'], ['d', 'Strand D']]) {
        await delay(120);
        await clearAudioCapture();
        await click(buttonByAria(`Audition ${label}`), `Audition ${label}`);
        await delay(700);
        const pcm = await readAudioChunk(0);
        const stats = analyzePcmSlice(pcm.samples, pcm.sampleRate);
        assert.ok(stats.peak > 0.02 && stats.rmsDbfs > -36, `${label} audition must be audible: ${JSON.stringify(stats)}`);
        if (evidenceDir) await writeFile(join(evidenceDir, `ag3-genopatch-strand-${slug}.wav`), encodeWavMono(pcm.samples, pcm.sampleRate));
        genopatchReport.strands.push({ label, stats });
    }
    const strandRmsValues = genopatchReport.strands.map(s => s.stats.rmsDbfs);
    const rmsSpreadDb = Math.max(...strandRmsValues) - Math.min(...strandRmsValues);
    assert.ok(rmsSpreadDb <= 8, `Genopatch candidates should audition at comparable loudness (spread=${rmsSpreadDb.toFixed(2)} dB)`);
    const strandCentroids = genopatchReport.strands.map(s => s.stats.centroidHz);
    const centroidSpreadHz = Math.max(...strandCentroids) - Math.min(...strandCentroids);
    assert.ok(centroidSpreadHz >= 120, `Genopatch candidates should have audible timbre differences (centroid spread=${centroidSpreadHz.toFixed(1)} Hz)`);
    measurements.genopatch = { ...genopatchReport, rmsSpreadDb: Number(rmsSpreadDb.toFixed(2)), centroidSpreadHz: Number(centroidSpreadHz.toFixed(1)) };

    // Plant Strand C in Grow — MUST switch to Grow WITHOUT altering any session track!
    const beforePlant = await exportProject();
    await click(button('Garden'), 'Return to Garden Genopatch');
    await click(button('Genopatch'), 'Genopatch tab');
    await click(buttonByAria('Plant Strand C in Grow'), 'Plant Strand C in Grow');
    await waitFor('Plant in Grow switches to Grow tab', () => read('Boolean(document.querySelector("#garden-radial-control")?.getClientRects().length)'));
    const afterPlant = await exportProject();
    assert.deepEqual(afterPlant.tracks, beforePlant.tracks, 'Planting a Genopatch candidate in Grow must NOT modify any session track');

    // Separate Apply to bass track ONLY
    await click(button('Garden'), 'Return to Garden Grow to Apply');
    await openSeedTools();
    await click(button('Apply branch'), 'Apply planted seed branch to Bass');
    const afterApplyBass = await exportProject();
    assert.notEqual(afterApplyBass.tracks.bass, beforePlant.tracks.bass, 'Apply branch must update Bass track');
    assert.deepEqual({ ...afterApplyBass.tracks, bass: beforePlant.tracks.bass }, beforePlant.tracks, 'Apply branch must leave the other 4 tracks untouched');
    assert.equal(await stopped(), true, 'Applying a Garden patch must keep transport stopped');

    // Audio unlock failure & Retry audio check
    await click(button('Garden'), 'Return to Garden for audio retry check');
    await reloadStudio('Grow');
    await openSeedTools();
    await read('window.__gardenQaFailNextUnlock = true; true');
    await click(buttonByAria('Audition selected branch'), 'Trigger audition under simulated audio block');
    await waitFor('Retry audio banner appears on unlock failure', () => read(`Boolean(${button('Retry audio')}) && Array.from(document.querySelectorAll('[role="alert"]')).some(el => /initialize|unlock|Retry audio/i.test(el.textContent))`));
    await clearAudioCapture();
    await click(button('Retry audio'), 'Click Retry audio to recover');
    await waitFor('Retry audio banner clears after unlock', () => read(`!${button('Retry audio')}`));
    await click(buttonByAria('Audition selected branch'), 'Audition after Retry audio recovery');
    await delay(460);
    const retryStats = analyzePcmSlice((await readAudioChunk(0)).samples, 48000);
    assert.ok(retryStats.peak > 0.015, `Audition after Retry audio must succeed: ${JSON.stringify(retryStats)}`);
    measurements.audioRetry = { recovered: true, stats: retryStats };

    assert.equal(modelRequests, 0, 'Garden workflows must stay local with zero model requests.');
    if (evidenceDir) {
        await writeFile(join(evidenceDir, 'ag2-ag3-measurements.json'), JSON.stringify(measurements, null, 2));
    }
    console.log('Garden browser QA passed: cold 0-AudioContext, Patches/Favorites/Undo/chat, live audible Grow drag (mouse + emulated touch) with timbre shift and post-release silence, Fine 4:1, keyboard, cancel/exit silence, Genopatch plucked bass comparison + Plant vs Apply separation, invalid file alert, and audio Retry recovery.');
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise(done => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-garden-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
