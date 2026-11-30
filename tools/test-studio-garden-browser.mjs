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
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
            if (node.matches('button,summary')) {
                node.focus({ preventScroll: true });
                if (document.activeElement === node) return { keyboard: true };
            }
            return null;
        })()`));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13, text:'\r' });
            await send('Input.dispatchKeyEvent', { type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13 });
            return;
        }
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
    async function assertUnchanged(expected, action) {
        assert.equal(await stopped(), true, `${action}: transport must remain stopped.`);
        assert.equal(await read('window.__gardenQaAudioContexts'), 0, `${action}: no Web Audio context should have been created.`);
        const actual = await exportProject();
        for (const key of ['tracks', 'revision', 'draft', 'multiDraft']) {
            assert.deepEqual(actual[key], expected[key], `${action}: ${key} changed.`);
        }
    }
    async function reloadStudio() {
        const before = await read('performance.timeOrigin');
        await send('Page.reload', { ignoreCache: true });
        await waitFor('a fresh Studio document', () => read(`performance.timeOrigin !== ${before} && document.readyState === 'complete'`), 30_000);
        await click(button('Garden'), 'Garden after reload');
        await click(button('Patches'), 'Patch recipes after reload');
        await waitFor('ready patch form', () => read(`(${button('Save patch favorite')})?.disabled === false`));
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            window.__gardenQaSnapshots = [];
            window.__gardenQaAudioContexts = 0;
            for (const name of ['AudioContext', 'webkitAudioContext']) {
                if (typeof window[name] === 'function') window[name] = new Proxy(window[name], {
                    construct(target, args, ctor) {
                        window.__gardenQaAudioContexts++;
                        return Reflect.construct(target, args, ctor);
                    }
                });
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
    await waitFor('Garden branch editor on entry', () => read('document.querySelector(".garden-map")?.getClientRects().length'));
    const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor:1, mobile:width < 768 });
    const expectGardenLayout = async (stacked, description) => {
        await waitFor(description, () => read(`(() => {
            const seed = document.querySelector('.garden-seed').getBoundingClientRect();
            const library = document.querySelector('.garden-library').getBoundingClientRect();
            const map = document.querySelector('.garden-map').getBoundingClientRect();
            return document.querySelectorAll('.garden-map [data-branch]').length === 12
                && Math.abs(map.width-map.height) < 1 && map.width > 230 && map.right <= innerWidth
                && map.bottom <= seed.bottom + 1
                && (${stacked} ? library.top >= seed.bottom && library.top >= map.bottom : seed.width > library.width && library.left >= seed.right);
        })()`));
    };
    for (const [width,height] of [[1440,900],[1280,720],[390,844]]) {
        await viewport(width,height);
        await waitFor('Garden viewport at ' + width, () => read(`innerWidth === ${width}`));
        if (width === 1280) {
            await expectGardenLayout(true, 'Garden adapts to the open chat on a laptop');
            await click(firstVisible('button[aria-label="Close assistant"]'), 'give Garden the full editor width');
        }
        await expectGardenLayout(width === 390, 'Canvas and library geometry at ' + width);
    }
    await viewport(1440,900);
    await click(button('Drums', 'document.querySelector(".garden-instrument")'), 'Select a different Garden role');
    await click(button('New Seed'), 'Grow a seed without starting playback');
    await click(firstVisible('[data-branch="3"]'), 'Select the fourth radial branch');
    await waitFor('branch selection', () => read('document.querySelector(\'[data-branch="3"]\').getAttribute("aria-pressed") === "true"'));
    const chart = await read('document.querySelector(".garden-spokes").getBoundingClientRect().toJSON()');
    for (const [type, radius] of [['mousePressed', .20], ['mouseMoved', .30], ['mouseReleased', .30]]) {
        await send('Input.dispatchMouseEvent', { type, x:chart.left + chart.width*(.5+radius), y:chart.top+chart.height/2,
            button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1 });
    }
    const growth = Number(await read('document.querySelector(\'input[aria-label="Branch growth"]\').value'));
    assert.ok(growth > .79 && growth < .86, 'Dragged radius determines branch growth');
    await click(firstVisible('.garden-star'), 'Save a variant from Grow');
    await click(firstVisible('.garden-library-tabs button:last-child'), 'View favorite variants');
    assert.equal(await read('document.querySelectorAll(".garden-patch-row").length'), 1);
    await click(firstVisible('.garden-star'), 'Remove favorite variant');
    await waitFor('empty library', () => read('Boolean(document.querySelector(".garden-empty"))'));
    await click(firstVisible('.garden-map-seed'), 'Edit parent DNA');
    for (const tab of ['DNA', 'Genopatch', 'Perform', 'Grow']) {
        await click(button(tab), 'Open Garden ' + tab);
        assert.equal(await read(`(${button(tab)}).getAttribute('aria-pressed')`), 'true');
    }
    await delay(250);
    assert.equal(await stopped(), true, 'Selecting or growing a Garden seed must not start playback.');
    await click(button('Patches'), 'Reproducible patches');
    const favorite = { version: 1, trackId: 'bass', seed: 'fern-qa', depth: 'wild', branch: 5 };
    await choose('Patch track', 'drums');
    await choose('Patch track', favorite.trackId);
    await fill(resolveControl('Patch seed'), 'Patch seed', favorite.seed);
    await choose('Mutation depth', favorite.depth);
    await choose('Patch branch', String(favorite.branch));
    await click(button('Save patch favorite'), 'Save Garden recipe');
    await assertUnchanged(initial, 'Save Garden favorite');
    await reloadStudio();
    const savedRecipes = resolveControl('Saved patch favorites');
    await waitFor('saved favorite survives reload', () => read(`Array.from((${savedRecipes})?.options ?? []).some(o => o.text.includes('fern-qa'))`));
    await choose('Patch track', 'melody');
    await fill(resolveControl('Patch seed'), 'A different unsaved seed', 'other-seed');
    await choose('Mutation depth', 'chaos');
    await choose('Patch branch', '8');
    const formValues = () => read(`[${['Patch track', 'Patch seed', 'Mutation depth', 'Patch branch'].map(label => `(${resolveControl(label)}).value`).join(',')}]`);
    await click(button('Show favorite JSON'), 'Open the selected recipe as data');
    const jsonControl = resolveControl('Favorite plan JSON');
    const favoriteJson = await waitFor('read-only favorite JSON', () => read(`(${jsonControl})?.readOnly && (${jsonControl}).value`));
    assert.deepEqual(JSON.parse(favoriteJson), favorite, 'Only the validated recipe should be shared, not a project or executable source.');
    // Exercise the copy button without touching the musician's OS clipboard.
    await read(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__gardenQaCopied = text; } } }); true`);
    await click(button('Copy JSON'), 'Copy the displayed recipe');
    assert.equal(await read('window.__gardenQaCopied'), favoriteJson);
    await read(`navigator.clipboard.writeText = async () => { throw new DOMException('Not allowed', 'NotAllowedError'); }; true`);
    await click(button('Copy JSON'), 'Copy with clipboard permission denied');
    await waitFor('manual copy fallback', () => read(`Array.from(document.querySelectorAll('[role="status"]')).some(el => el.textContent.includes('copy it manually'))`));
    assert.equal(await read(`(${jsonControl}).value`), favoriteJson);
    assert.deepEqual(await formValues(), ['melody', 'other-seed', 'chaos', '8'], 'Showing JSON must not recall the favorite.');
    await click(button('Recall favorite'), 'Recall just the recipe settings');
    assert.deepEqual(await formValues(), ['bass', 'fern-qa', 'wild', '5']);
    await assertUnchanged(initial, 'Share and recall Garden favorite');
    await click(button('Garden'), 'Return to the saved recipes');
    await click(button('Remove favorite'), 'Remove the saved Garden favorite');
    await assertUnchanged(initial, 'Remove Garden favorite');
    await reloadStudio();
    assert.equal(await read(`Array.from((${savedRecipes})?.options ?? []).some(o => o.text.includes('fern-qa'))`), false, 'A removed recipe must not return on reload.');
    await choose('Patch track', favorite.trackId);
    await fill(resolveControl('Patch seed'), 'Patch seed', favorite.seed);
    await choose('Mutation depth', favorite.depth);
    await choose('Patch branch', String(favorite.branch));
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

    // A favorite for a DIFFERENT track cannot replace someone’s already staged work.
    await click(button('Garden'), 'Garden with a pending bass draft');
    await choose('Patch track', 'drums');
    await click(button('Save patch favorite'), 'Save a drums recipe beside a staged bass');
    await waitFor('drums favorite selected', () => read(`(${savedRecipes})?.selectedOptions[0]?.text.includes('drums')`));
    await choose('Patch track', 'melody');
    await click(button('Recall favorite'), 'Recall drums over the form only');
    assert.equal(await read(`(${resolveControl('Patch track')}).value`), 'drums');
    await assertUnchanged(staged, 'Recalling drums while a bass draft is pending');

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

    // Reusing the exported JSON is explicit, and must reproduce the same track after Undo.
    await click(button('Garden'), 'Garden for favorite import');
    await click(`Array.from(document.querySelectorAll('summary')).find(el => el.getClientRects().length && el.textContent.trim() === 'Import an IDE Garden plan')`, 'Open Garden plan importer');
    await fill(resolveControl('Garden plan JSON'), 'Import exactly the displayed favorite JSON', favoriteJson);
    await click(button('Prepare imported patch'), 'Prepare imported favorite');
    assert.equal(await waitFor('imported favorite draft', () => read(draftText)), prepared);
    assert.equal(await stopped(), true);
    const imported = await exportProject();
    assert.equal(imported.draft.trackId, favorite.trackId);
    assert.equal(imported.draft.source, prepared);
    assert.equal(imported.revision, reverted.revision);
    assert.deepEqual(imported.tracks, initial.tracks);
    await click(button('Garden'), 'Garden for discard');
    await click(button('Discard', gardenDraft), 'Discard imported draft');
    await assertUnchanged(reverted, 'Discard imported favorite');

    // The typed chat command should reproduce the form draft after the same track was restored.
    const chat = `/garden ${JSON.stringify(JSON.parse(favoriteJson))}`;
    const beforeChat = modelRequests;
    await click(chatInput, 'Chat command input while in Code');
    await send('Input.insertText', { text: chat });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('chat draft in Code without a view switch', () => read(`Array.from(document.querySelectorAll('textarea[aria-label="bass Strudel draft"]')).some(
        el => el.getClientRects().length && el.value === ${JSON.stringify(prepared)})`));
    assert.equal(modelRequests, beforeChat, 'Garden commands must not hit a model endpoint.');
    const fromChat = await exportProject();
    assert.equal(fromChat.draft.source, prepared);
    assert.equal(fromChat.revision, reverted.revision);
    assert.deepEqual(fromChat.tracks, initial.tracks);
    assert.equal(await stopped(), true);
    assert.equal(modelRequests, 0, 'Favorites, import and chat must stay local.');
    console.log('Garden browser QA passed: favorite save/reload/recall/share/remove, matching drafts from form/JSON/chat, stopped transport, bass-only Apply, Undo, and no model request.');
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
