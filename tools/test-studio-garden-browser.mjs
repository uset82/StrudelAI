// Node 22+, local Chromium/Edge: node tools/test-studio-garden-browser.mjs http://127.0.0.1:3000
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Garden browser QA is loopback HTTP only.');
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');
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
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 12_000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            if (url.pathname === '/api/agent' || url.pathname === '/api/complete') modelRequests++;
            // This test is offline except for the local Studio. Never make a paid model request.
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
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`));
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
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
        // Changing a native select/range property with its built-in setter avoids a platform-menu dependency.
        await read(`(() => {
            const element = ${locator};
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, ${JSON.stringify(value)});
            element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        })()`);
        assert.equal(await read(`(${locator})?.value`), value);
    }

    const stopped = () => read(`Array.from(document.querySelectorAll('button[aria-label="Play"],button[aria-label="Start playback"]')).some(el => el.getClientRects().length)
        && !Array.from(document.querySelectorAll('button[aria-label="Pause"],button[aria-label="Stop playback"]')).some(el => el.getClientRects().length)`);
    async function exportProject() {
        await click(button('Code'), 'Code tab');
        const index = await read('window.__gardenQaSnapshots.length');
        await click(button('Export snapshot'), 'Export Studio project');
        const snapshot = await waitFor('exported project JSON', () => read(`window.__gardenQaSnapshots[${index}]`));
        assert.equal(typeof snapshot.revision, 'number');
        assert.deepEqual(Object.keys(snapshot.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
        return snapshot;
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            window.__gardenQaSnapshots = [];
            const create = URL.createObjectURL;
            URL.createObjectURL = function(blob) {
                if (blob instanceof Blob && blob.type === 'application/json') {
                    const index = window.__gardenQaSnapshots.length;
                    window.__gardenQaSnapshots.push(null);
                    blob.text().then(text => { window.__gardenQaSnapshots[index] = JSON.parse(text); }).catch(() => {});
                }
                return create.call(URL, blob);
            };
            const click = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function() {
                // Read the actual serialized JSON through the object URL, but keep QA out of the Downloads directory.
                if (this.download !== 'studio-project.json') return click.call(this);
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

    await click(button('Garden'), 'Garden tab');
    await waitFor('Garden patch drafts heading', () => read(`Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,legend')).some(el =>
        el.getClientRects().length && el.textContent.trim() === 'Garden patch drafts')`), 30_000);
    await click(button('Grow'), 'Legacy seed grower');
    await click(button('Drums'), 'Select a different Garden role');
    await click(button('New Seed'), 'Grow a seed without starting playback');
    await delay(250);
    assert.equal(await stopped(), true, 'Selecting or growing a Garden seed must not start playback.');
    await click(button('Patches'), 'Reproducible patches');
    await choose('Patch track', 'drums');
    await choose('Patch track', 'bass');
    await fill(resolveControl('Patch seed'), 'Patch seed', 'subsoil');
    await choose('Mutation depth', 'gentle');
    await choose('Patch branch', '0');
    await click(button('Prepare Garden patch'), 'Prepare Garden patch');
    const prepared = await waitFor('Garden bass draft', () => read(draftText));
    assert.notEqual(prepared, initial.tracks.bass);
    assert.equal(await stopped(), true);

    await click(button('Audition next bar', gardenDraft), 'Audition with transport stopped');
    await waitFor('audition explains its playback prerequisite', () => read(`Array.from(${gardenDraft}?.querySelectorAll('[role="status"]') ?? []).some(
        el => /audition needs|start playback|playing Code mixer/i.test(el.textContent))`));
    assert.equal(await stopped(), true, 'Audition cannot start an idle transport.');

    const staged = await exportProject();
    assert.deepEqual(staged.tracks, initial.tracks, 'Preparing and blocked audition must leave all five tracks unchanged.');
    assert.equal(staged.revision, initial.revision);
    assert.equal(staged.draft.trackId, 'bass');
    assert.equal(staged.draft.source, prepared);

    await click(button('Garden'), 'Return to Garden');
    await click(button('Apply draft', gardenDraft), 'Apply Garden draft');
    assert.equal(await stopped(), true);
    const applied = await exportProject();
    assert.equal(applied.revision, initial.revision + 1);
    assert.equal(applied.draft, null);
    assert.notEqual(applied.tracks.bass, initial.tracks.bass);
    assert.ok(applied.tracks.bass.startsWith('expr:'));
    assert.deepEqual({ ...applied.tracks, bass: initial.tracks.bass }, initial.tracks);

    await click(button('Garden'), 'Garden for Undo');
    await click(button('Undo', gardenDraft), 'Undo applied Garden patch');
    const reverted = await exportProject();
    assert.deepEqual(reverted.tracks, initial.tracks);
    assert.equal(reverted.revision, applied.revision + 1);
    assert.equal(await stopped(), true);

    // The typed chat command should reproduce the form draft after the same track was restored.
    const chat = '/garden {"trackId":"bass","seed":"subsoil","depth":"gentle","branch":0}';
    const beforeChat = modelRequests;
    await click(chatInput, 'Chat command input while in Code');
    await send('Input.insertText', { text: chat });
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('chat draft in Code without a view switch', () => read(`Array.from(document.querySelectorAll('textarea[aria-label="bass Strudel draft"]')).some(
        el => el.getClientRects().length && el.value === ${JSON.stringify(prepared)})`));
    assert.equal(modelRequests, beforeChat, 'Garden commands must not hit a model endpoint.');
    const fromChat = await exportProject();
    assert.equal(fromChat.draft.source, prepared);
    assert.equal(fromChat.revision, reverted.revision);
    assert.deepEqual(fromChat.tracks, initial.tracks);
    assert.equal(await stopped(), true);
    console.log('Garden browser QA passed: seeded patch parity in Garden/chat, stopped-audition safety, bass-only Apply, Undo, and no model request.');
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
