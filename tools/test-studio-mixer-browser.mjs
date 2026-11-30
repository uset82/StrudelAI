// node tools/test-studio-mixer-browser.mjs http://127.0.0.1:3000
// Optional AETHER_QA_PAIRING=1 with the bridge on 43761 for this exact origin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Mixer QA is loopback only.');
const pairing = process.env.AETHER_QA_PAIRING === '1';
const broker = 'http://127.0.0.1:43761';
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium browser executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-mixer-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0',
    '--window-size=1460,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', (error) => { startupError = error; });
async function waitFor(label, check, timeout = 18000) {
    const limit = Date.now() + timeout;
    let cause;
    while (Date.now() < limit) {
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
    const port = await waitFor('browser DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let seq = 0;
    let modelCalls = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++seq;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 12000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            const model = ['/api/agent', '/api/complete'].includes(url.pathname);
            if (model) modelCalls++;
            const permitted = !model && (url.origin === base.origin || (pairing && url.origin === broker));
            void send(permitted ? 'Fetch.continueRequest' : 'Fetch.failRequest', permitted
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
    const visible = (selector, condition = 'true') => `Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .find(el => el.getClientRects().length && (${condition}))`;
    const text = (selector, label) => visible(selector, `el.textContent.trim() === ${JSON.stringify(label)}`);
    const button = (label) => text('button', label);
    const panel = visible('section', `(el.getAttribute('aria-label') === 'Mixer drafts' ||
        Array.from(el.querySelectorAll('h2,h3')).some(heading => heading.closest('section') === el && heading.textContent.trim() === 'Mixer drafts'))`);
    const control = (label) => visible('[aria-label],input,output', `el.closest('section') === (${panel}) &&
        (el.getAttribute('aria-label')?.toLowerCase() === ${JSON.stringify(label.toLowerCase())} ||
          Array.from(el.labels ?? []).some(l => l.textContent.trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())}))`);
    const action = (label) => `Array.from((${panel})?.querySelectorAll('button') ?? [])
        .find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const apply = action('Apply mixer draft');
    const undo = action('Undo mixer edit');
    const presented = (locator) => read(`Boolean(${locator})`);
    const revision = () => read(`Number((${panel})?.innerText.match(/Mixer revision\\s+(\\d+)/i)?.[1] ?? NaN)`);
    const snapshot = async () => {
        await read('window.qaMixerSnapshot = undefined');
        const exportButton = visible('section[aria-label="Track drafts in Code"] button', "el.textContent.trim() === 'Export snapshot'");
        await click(exportButton, 'export exact track documents from Code');
        const result = await waitFor('read portable Code snapshot bytes', () => read('window.qaMixerSnapshot ?? null'));
        assert.deepEqual(Object.keys(result.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
        return { version: result.version, revision: result.revision, tracks: result.tracks };
    };
    const nativeState = (label) => read(`(() => {
        const node = ${control(label)};
        if (!node) return null;
        if (node instanceof HTMLInputElement && node.type === 'checkbox') return node.checked;
        if (node.getAttribute('aria-checked') !== null) return node.getAttribute('aria-checked') === 'true';
        if (node.getAttribute('aria-pressed') !== null) return node.getAttribute('aria-pressed') === 'true';
        return node.value ?? node.getAttribute('aria-valuenow') ?? node.textContent.trim();
    })()`);
    const value = (raw) => Number(String(raw).replace(/[^0-9.-]/g, ''));
    const muted = (raw) => typeof raw === 'boolean' ? raw : /^(muted|true|yes|on)$/i.test(String(raw));
    async function settings() {
        const rawGain = await nativeState('bass gain');
        const rawTempo = await nativeState('Mixer tempo');
        const rawMute = await nativeState('voice mute');
        const scale = await nativeState('Mixer scale');
        assert.ok(rawGain !== null && rawTempo !== null && rawMute !== null && typeof scale === 'string', 'Labeled tempo, scale, bass gain and voice mute must be rendered.');
        const gain = value(rawGain);
        return { bpm: value(rawTempo), scale, gain: gain > 1.5 ? gain / 100 : gain, muted: muted(rawMute) };
    }
    async function pressEnter() {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
    async function click(locator, description) {
        const point = await waitFor(description, () => read(`(() => {
            const node = ${locator};
            if (!node || node.disabled || !node.getClientRects().length) return null;
            node.scrollIntoView({block:'center',inline:'center'});
            const rect = node.getBoundingClientRect();
            for (const fraction of [0.5,0.3,0.7]) {
                const x = rect.left+rect.width*fraction, y = rect.top+rect.height/2;
                const hit = document.elementFromPoint(x,y);
                if (hit === node || node.contains(hit)) return {x,y};
            }
            if (node.matches('button,summary')) {
                node.focus({preventScroll:true});
                if (document.activeElement === node) return {keyboard:true};
            }
            return null;
        })()`));
        if (point.keyboard) return pressEnter();
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    async function quiet(baseline, what) {
        await delay(300);
        assert.deepEqual(await read('window.qaMixerAudio()'), baseline, `${what} must not start or unlock audio.`);
        assert.equal(modelCalls, 0, 'Typed mixer actions never call a model provider.');
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const state = { media: 0, buffers: 0, resume: 0, mic: 0 };
        const resume = AudioContext.prototype.resume;
        AudioContext.prototype.resume = function(...args) { state.resume++; return resume.apply(this,args); };
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function(...args) {
            if (this.context instanceof AudioContext && this.context.state === 'running') state.buffers++;
            return start.apply(this,args);
        };
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function(...args) { state.media++; return play.apply(this,args); };
        if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => {
            state.mic++;
            return Promise.reject(new DOMException('Mic denied in local QA', 'NotAllowedError'));
        }, configurable: true });
        window.qaMixerAudio = () => ({ ...state });
        const blobs = new Map();
        const create = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        URL.createObjectURL = function(blob) {
            const url = create.call(this, blob);
            if (blob?.type === 'application/json') blobs.set(url, blob);
            return url;
        };
        URL.revokeObjectURL = function(url) { blobs.delete(url); return revoke.call(this, url); };
        const anchor = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function(...args) {
            const blob = blobs.get(this.href);
            if (this.download !== 'studio-project.json' || !blob) return anchor.apply(this, args);
            window.qaMixerSnapshot = blob.text().then(JSON.parse);
        };
    })()` });
    const page = new URL('/', base);
    page.searchParams.set('room', `mixer-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: page.href });
    assert.equal(navigation.errorText, undefined);
    const workspace = (label) => text('nav[aria-label="Studio workspaces"] button', label);
    await click(workspace('Hub'), 'open the Hub');
    await waitFor('Mixer drafts on Hub', () => presented(panel), 30000);
    await click(workspace('Code'), 'open Code for native mixer and track readouts');
    await click(text('.wb-segments button', 'Channel rack'), 'open the channel rack for snapshot export');
    await click(text('summary', 'Mixer drafts'), 'open Code mixer draft tools');
    await waitFor('Mixer drafts on Code', () => presented(panel), 30000);
    const settingsDisclosure = `Array.from((${panel})?.querySelectorAll('summary') ?? []).find(el => el.textContent.trim() === 'Current mixer settings')`;
    if (await presented(settingsDisclosure) && !await read(`(${settingsDisclosure})?.parentElement.open`)) {
        await click(settingsDisclosure, 'open current mixer settings');
    }
    await delay(500);
    // A connected room can supply an initial settings revision during hydration.
    const initialRevision = await revision();
    assert.ok(Number.isInteger(initialRevision) && initialRevision >= 0);
    const before = await settings();
    assert.notDeepEqual(before, { bpm: 96, gain: 0.4, muted: true }, 'Fixture starts untouched.');
    const original = await snapshot();
    const audioBaseline = await read('window.qaMixerAudio()');
    const operations = [
        { type: 'set_tempo', bpm: 96 },
        { type: 'set_scale', scale: 'D dorian' },
        { type: 'set_gain', trackId: 'bass', gain: 0.4 },
        { type: 'set_mute', trackId: 'voice', muted: true },
    ];
    await click(visible('input[aria-label="Chat command input"]'), 'focus chat for the local mixer proposal');
    await send('Input.insertText', { text: `/mix ${JSON.stringify({ operations })}` });
    await pressEnter();
    await waitFor('a staged mixer edit is available to review', () => presented(apply));
    assert.equal(await revision(), initialRevision);
    assert.deepEqual(await settings(), before, 'Staging must not change live controls.');
    assert.deepEqual(await snapshot(), original);
    await quiet(audioBaseline, 'Staging a reviewed mixer edit');
    await click(apply, 'approve the mixer changes locally');
    await waitFor('all mixer settings applied to the same revision', async () => {
        const current = await settings();
        return await revision() === initialRevision + 1 && current.bpm === 96 && current.scale === 'D dorian' && current.gain === 0.4 && current.muted;
    });
    assert.deepEqual(await snapshot(), original, 'Mixer settings may not rewrite any track code.');
    await quiet(audioBaseline, 'Applying tempo, scale, gain, and mute while stopped');
    await click(undo, 'undo the mixer edit');
    await waitFor('mixer revision advanced after undo', async () => await revision() === initialRevision + 2);
    assert.deepEqual(await settings(), before);
    assert.deepEqual(await snapshot(), original);
    await quiet(audioBaseline, 'Undoing a mixer edit');

    if (pairing) {
        const disclosure = text('summary', 'Connect an IDE locally');
        await click(disclosure, 'open local IDE settings');
        for (const label of ['Share mixer settings (no playback access)', 'Allow the IDE to propose drafts for my review']) {
            const item = text('label', label);
            await click(`(${item})?.querySelector('input[type="checkbox"]')`, label);
        }
        await click(button('Create pairing code'), 'request local pairing');
        const code = await waitFor('one-time loopback pairing challenge', () => read(`document.querySelector('[aria-label="IDE pairing code"]')?.textContent`));
        const redeem = await fetch(`${broker}/v1/pair/redeem`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        });
        assert.equal(redeem.status, 200);
        const { result: { sessionId, token } } = await redeem.json();
        const call = (suffix, body) => fetch(`${broker}/v1/sessions/${encodeURIComponent(sessionId)}/${suffix}`, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        try {
            const response = await call('project');
            assert.equal(response.status, 200);
            const { result } = await response.json();
            assert.equal(result.mixer.revision, initialRevision + 2);
            assert.equal(result.mixer.scale, before.scale);
            assert.deepEqual(result.tracks, original.tracks, 'Code is shared via its existing separate lane only.');
            assert.doesNotMatch(JSON.stringify(result.mixer), /"(pattern|source|isPlaying|transport|audio|clip|device)"/i);
            const requestId = 'mixer-browser-qa';
            const proposed = await call('mixer-drafts', { requestId, plan: { version: 1, baseRevision: initialRevision + 2, operations } });
            assert.equal(proposed.status, 200);
            assert.equal((await proposed.json()).result.status, 'pending');
            await waitFor('paired request acknowledgement', async () => {
                const response = await call(`requests/${requestId}`);
                return response.ok && (await response.json()).result.status === 'staged';
            });
            await waitFor('paired mixer review is available', () => presented(apply));
            assert.equal(await revision(), initialRevision + 2);
            assert.deepEqual(await settings(), before);
            const staged = await call('project');
            assert.ok(staged.ok);
            assert.equal((await staged.json()).result.mixer.scale, before.scale);
            await quiet(audioBaseline, 'Receiving an IDE proposal');
            await click(apply, 'approve the paired mixer edit in the browser');
            await waitFor('IDE sees the new mixer revision after local approval', async () => {
                const updated = await call('project');
                if (!updated.ok) return false;
                const { result: current } = await updated.json();
                return current.mixer.revision === initialRevision + 3 && current.mixer.bpm === 96 && current.mixer.scale === 'D dorian';
            });
            assert.equal((await settings()).scale, 'D dorian');
            assert.deepEqual(await snapshot(), original);
            await quiet(audioBaseline, 'Applying a paired IDE proposal');
            await click(undo, 'undo the paired scale change in the browser');
            await waitFor('both clients see scale restored after Undo', async () => {
                const restored = await call('project');
                return restored.ok && (await restored.json()).result.mixer.scale === before.scale &&
                    await revision() === initialRevision + 4 && (await settings()).scale === before.scale;
            });
            assert.deepEqual(await snapshot(), original);
            await quiet(audioBaseline, 'Undoing the paired scale change');
        } finally {
            await click(button('Disconnect IDE'), 'revoke local access');
            await waitFor('IDE token rejected after local revocation', async () => (await call('project')).status === 401);
        }
        console.log('Mixer pairing passed: stage acknowledgement, local Apply/Undo, matching scale on both clients, no audio start, and revocation.');
    }
    console.log('Mixer browser QA passed: Hub and Code panel, local chat staging, atomic Apply/Undo, preserved five track sources, and no audio/provider start.');
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-mixer-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
