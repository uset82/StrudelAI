// Run against a fresh local Studio: node tools/test-studio-arrangement-browser.mjs http://127.0.0.1:3000
// Requires Node 22+ and Chromium/Edge; set AETHER_QA_BROWSER to override the browser executable.
// Optional: AETHER_QA_PAIRING=1 with tools/studio-pairing.ts running at port 43761 for this exact origin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Arrangement browser QA is loopback HTTP only.');
const pairingEnabled = process.env.AETHER_QA_PAIRING === '1';
const broker = 'http://127.0.0.1:43761';
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium browser executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-arrangement-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0',
    '--window-size=1400,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', (error) => { startupError = error; });

async function waitFor(label, check, timeout = 18000) {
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
    const port = await waitFor('browser DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let sequence = 0;
    let modelRequests = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++sequence;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 12000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            const model = url.pathname === '/api/agent' || url.pathname === '/api/complete';
            if (model) modelRequests++;
            const permitted = !model && (url.origin === base.origin || (pairingEnabled && url.origin === broker));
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
    const visibleByText = (selector, label) =>
        `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const button = (label) => `Array.from(document.querySelectorAll('button')).find(el => el.getClientRects().length &&
        (el.getAttribute('aria-label') === ${JSON.stringify(label)} || el.textContent.trim() === ${JSON.stringify(label)}))`;
    const scopeCheckbox = (label) => `(${visibleByText('label', label)})?.querySelector('input[type="checkbox"]')`;
    const importPlan = visibleByText('summary', 'Import an IDE arrangement plan');
    const planInput = `Array.from(document.querySelectorAll('textarea')).find(el => el.getClientRects().length &&
        (el.getAttribute('aria-label') === 'Arrangement plan JSON' || Array.from(el.labels ?? []).some(label => label.textContent.trim() === 'Arrangement plan JSON')))`;
    async function click(locator, description) {
        const point = await waitFor(description, () => read(`(() => {
            const node = ${locator};
            if (!node || !node.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const rect = node.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`));
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    async function inputPlan(plan) {
        await click(planInput, 'arrangement plan editor');
        // Ctrl+A is interpreted by Chromium's editing commands on every platform.
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, commands: ['selectAll'] });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
        const json = JSON.stringify(plan);
        await send('Input.insertText', { text: json });
        assert.equal(await read(`(${planInput})?.value`), json, 'Native typing should replace the proposed JSON.');
    }
    const revision = () => read(String.raw`Number(document.body.innerText.match(/Arrangement revision\s+(\d+)/)?.[1] ?? NaN)`);
    const marker = (name) => read(`Array.from(document.querySelectorAll('[title]')).find(el => el.getClientRects().length &&
        el.getAttribute('title').startsWith(${JSON.stringify(`${name} (bar `)}))?.getAttribute('title') ?? null`);
    const markers = () => read(String.raw`Array.from(document.querySelectorAll('[title]')).filter(el => el.getClientRects().length &&
        / \(bar \d+\)$/.test(el.getAttribute('title'))).map(el => el.getAttribute('title'))`);
    const stoppedTransport = () => read(String.raw`(() => {
        const clock = document.querySelector('[data-studio-position]')?.textContent.trim();
        const playheads = [...document.querySelectorAll('.playhead')].filter(el => el.getClientRects().length).map(el => el.style.left);
        return { clock: clock ?? null, positions: [...new Set(playheads)] };
    })()`);
    const planFor = (baseRevision, markerId, name, bar) =>
        ({ version: 1, baseRevision, command: { type: 'add_marker', markerId, name, bar } });

    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const measurements = { nonSilentReads: 0, headerSamples: 0 };
        window.qaScope = measurements;
        const NativeAudio = window.AudioContext;
        window.AudioContext = new Proxy(NativeAudio, { construct(target, args, newTarget) {
            if (window.qaAudioUnavailable) throw new DOMException('Simulated unavailable output', 'NotAllowedError');
            return Reflect.construct(target, args, newTarget);
        }});
        if (window.webkitAudioContext === NativeAudio) window.webkitAudioContext = window.AudioContext;
        for (const [method, center, threshold] of [['getFloatTimeDomainData',0,0.002],['getByteTimeDomainData',128,1]]) {
            const original = AnalyserNode.prototype[method];
            AnalyserNode.prototype[method] = function(destination) {
                const result = original.call(this, destination);
                if (this.context.state === 'running' && destination.some(sample => Math.abs(sample-center) > threshold)) measurements.nonSilentReads++;
                return result;
            };
        }
        // Count the actual excursions of paths drawn on the transport scope; background fills and text do not count.
        const lines = new WeakMap();
        const pen = CanvasRenderingContext2D.prototype;
        const begin = pen.beginPath, move = pen.moveTo, line = pen.lineTo, stroke = pen.stroke;
        pen.beginPath = function(...args) {
            if (this.canvas.closest?.('header')) lines.set(this, { count:0, lo:Infinity, hi:-Infinity, left:Infinity, right:-Infinity });
            return begin.apply(this,args);
        };
        const record = (ctx,x,y) => {
            const path = lines.get(ctx);
            if (!path) return;
            path.count++;
            path.lo=Math.min(path.lo,y); path.hi=Math.max(path.hi,y);
            path.left=Math.min(path.left,x); path.right=Math.max(path.right,x);
        };
        pen.moveTo = function(x,y) { record(this,x,y); return move.call(this,x,y); };
        pen.lineTo = function(x,y) { record(this,x,y); return line.call(this,x,y); };
        pen.stroke = function(...args) {
            const path = lines.get(this);
            if (path?.count >= 2 && path.right - path.left >= this.canvas.clientWidth/2) {
                measurements.headerSamples++;
                measurements.latestHeight = path.hi-path.lo;
                measurements.centerError = Math.abs((path.hi+path.lo)/2-this.canvas.clientHeight/2);
                if (path.hi-path.lo > 1) measurements.drawnSignal = measurements.nonSilentReads;
            }
            return stroke.apply(this,args);
        };
    })()` });
    // These tests never need models, external assets or credentials.
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    const page = new URL('/', base);
    page.searchParams.set('room', `arrangement-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: page.href });
    assert.equal(navigation.errorText, undefined);
    await click(button('Arrange'), 'Arrange tab');
    await waitFor('fresh root in Song mode', () => read(`document.querySelector('header[data-transport-mode]')?.dataset.transportMode === 'SONG'`));
    await waitFor('scope draws a flat idle centerline', () => read('window.qaScope.headerSamples > 0 && window.qaScope.latestHeight <= 1 && window.qaScope.centerError <= 1'));
    assert.equal(await read('window.qaScope.nonSilentReads'), 0, 'A cold Playlist has no measured audio signal.');
    assert.equal(await read('window.qaScope.drawnSignal ?? 0'), 0, 'Idle scope must not show a moving signal.');
    await click(visibleByText('summary', 'Arrangement drafts'), 'open arrangement draft tools');
    await waitFor('arrangement draft panel', () => read('document.body.innerText.includes("Arrangement drafts")'), 30000);
    assert.equal(await revision(), 0, 'A fresh arrange workspace starts at revision 0.');
    const originalTransport = await stoppedTransport();
    assert.equal(originalTransport.clock, '01 : 01');
    assert.deepEqual(originalTransport.positions, ['0px']);
    const originalMarkers = await markers();
    assert.ok(originalMarkers.length > 0, 'The timeline must expose actual marker elements.');
    await click(importPlan, 'IDE arrangement plan disclosure');
    await inputPlan(planFor(0, 'ide-intro', 'IDE Intro', 4));
    await click(button('Preview arrangement edit'), 'preview arrangement edit');
    await waitFor('draft has an apply button', () => read(`Boolean(${button('Apply to arrangement')})`));
    assert.equal(await marker('IDE Intro'), null);
    assert.deepEqual(await markers(), originalMarkers, 'Preview must leave the timeline unchanged.');
    assert.equal(await revision(), 0);
    await delay(350);
    assert.deepEqual(await stoppedTransport(), originalTransport, 'Preview must not start or move arrangement playback.');

    await click(button('Apply to arrangement'), 'apply arrangement edit');
    await waitFor('applied marker at visible bar 5', async () => await marker('IDE Intro') === 'IDE Intro (bar 5)');
    assert.equal(await revision(), 1);
    await click(button('Undo arrangement edit'), 'undo arrangement edit');
    await waitFor('applied marker undone', async () => await marker('IDE Intro') === null);
    assert.deepEqual(await markers(), originalMarkers);
    assert.deepEqual(await stoppedTransport(), originalTransport);

    const beforeManual = await revision();
    if (!await read(`(${importPlan})?.parentElement.open`)) await click(importPlan, 'reopen IDE plan disclosure');
    await inputPlan(planFor(beforeManual, 'ide-stale', 'IDE Stale', 3));
    await click(button('Add marker at playhead'), 'manually add timeline marker');
    await waitFor('manual timeline edit increments revision', async () => await revision() > beforeManual);
    const afterManual = await revision();
    const manualMarkers = await markers();
    assert.equal(manualMarkers.length, originalMarkers.length + 1);
    await click(button('Preview arrangement edit'), 'preview stale revision');
    await waitFor('stale plan rejection', () => read(`Array.from(document.querySelectorAll('[role="status"],[role="alert"]')).some(
        el => el.getClientRects().length && /stale|changed|newer|out.of.date|older|does not match|revision conflict/i.test(el.textContent))`));
    assert.equal(await marker('IDE Stale'), null);
    assert.equal(await revision(), afterManual);
    assert.deepEqual(await markers(), manualMarkers);

    await inputPlan(planFor(afterManual, 'ide-discard', 'IDE Discard', 2));
    await click(button('Preview arrangement edit'), 'preview discard fixture');
    await click(button('Discard arrangement draft'), 'discard reviewed edit');
    assert.equal(await marker('IDE Discard'), null);
    assert.equal(await revision(), afterManual);
    assert.deepEqual(await markers(), manualMarkers);
    assert.deepEqual(await stoppedTransport(), originalTransport);

    const chatSource = '/arrange {"type":"add_marker","markerId":"chat-qa","name":"Chat QA","bar":5}';
    const beforeChatRequests = modelRequests;
    await click(`Array.from(document.querySelectorAll('input[aria-label="Chat command input"]')).find(el => el.getClientRects().length)`, 'visible chat input in Arrange');
    await send('Input.insertText', { text: chatSource });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('chat stages a reviewable arrangement edit', () => read(`document.querySelector('[aria-labelledby="arrangement-drafts-title"]')?.innerText.includes('Add marker “Chat QA” at bar 6.')`));
    assert.equal(modelRequests, beforeChatRequests, 'The /arrange JSON command must not call the model endpoint.');
    assert.equal(await marker('Chat QA'), null);
    assert.equal(await revision(), afterManual);
    assert.deepEqual(await stoppedTransport(), originalTransport);
    await click(button('Discard arrangement draft'), 'discard chat draft');

    const visibleLanes = () => read(`Array.from(document.querySelectorAll('[data-lane-row]')).filter(el => el.getClientRects().length)
        .map(el => ({ name: el.querySelector('.playlist-track-name strong').textContent.trim(),
            clips: Array.from(el.querySelectorAll('[data-clip-id] .playlist-clip-caption span.truncate'), node => node.textContent.trim()) }))`);
    async function stage(command) {
        if (!await read(`(${importPlan})?.parentElement.open`)) await click(importPlan, 'open structure plan editor');
        const baseRevision = await revision();
        const before = await visibleLanes();
        await inputPlan({ version: 1, baseRevision, command });
        await click(button('Preview arrangement edit'), `preview ${command.type}`);
        await waitFor(`review ${command.type}`, () => read(`Boolean(${button('Apply to arrangement')})`));
        assert.deepEqual(await visibleLanes(), before, 'Preview must not change timeline lanes, order or clips.');
        assert.equal(await revision(), baseRevision);
        assert.deepEqual(await stoppedTransport(), originalTransport);
    }
    async function finish(label, delta = 1) {
        const before = await revision();
        await click(button(label), label);
        await waitFor(label + ' reflected in timeline', async () =>
            await revision() === before + delta && !await read(`Boolean(${button('Apply to arrangement')})`));
        assert.deepEqual(await stoppedTransport(), originalTransport);
    }
    const sourceComparison = () => read(`['Current clip source', 'Proposed clip source'].map(label =>
        Array.from(document.querySelectorAll('code[aria-label]')).find(el => el.getClientRects().length && el.getAttribute('aria-label') === label)?.textContent)`);
    const applyLabel = 'Apply to arrangement', undoLabel = 'Undo arrangement edit', discardLabel = 'Discard arrangement draft';
    const originalLanes = await visibleLanes();
    const drumsIndex = originalLanes.findIndex(({ name }) => name === 'Drums');
    assert.ok(drumsIndex > 0 && originalLanes[0].name === 'Vocals', 'Use the visible demo arrangement.');
    const laneId = 'qa-structure-lane', clipId = 'qa-structure-clip', laneName = 'QA Synth', clipName = 'QA Phrase';

    await stage({ type: 'add_lane', laneId, laneType: 'synth', name: laneName, beforeLaneId: 'lane-drums' });
    await finish(applyLabel);
    const addedLanes = originalLanes.toSpliced(drumsIndex, 0, { name: laneName, clips: [] });
    assert.deepEqual(await visibleLanes(), addedLanes);
    await stage({ type: 'reorder_lane', laneId, beforeLaneId: 'lane-vocals' });
    await finish(applyLabel);
    assert.deepEqual(await visibleLanes(), [{ name: laneName, clips: [] }, ...originalLanes]);
    await finish(undoLabel);
    assert.deepEqual(await visibleLanes(), addedLanes);

    await stage({ type: 'add_clip', laneId, clipId, name: clipName, startBar: 0, lengthBars: 2 });
    await finish(applyLabel);
    const lanesWithClip = addedLanes.toSpliced(drumsIndex, 1, { name: laneName, clips: [clipName] });
    assert.deepEqual(await visibleLanes(), lanesWithClip);
    const halfTime = { type: 'transform_clip_source', clipId, operation: 'half_time' };
    const doubleTime = { ...halfTime, operation: 'double_time' };
    await stage(halfTime);
    const [originalSource, slowerSource] = await sourceComparison();
    assert.ok(originalSource && slowerSource !== originalSource && slowerSource?.endsWith('.slow(2)'), 'Review must show the original and transformed local source.');
    await finish(discardLabel, 0);
    await stage(halfTime);
    assert.deepEqual(await sourceComparison(), [originalSource, slowerSource], 'A discarded preview must not have changed the clip source.');
    await finish(applyLabel);
    await stage(doubleTime);
    const [afterApply, fasterSource] = await sourceComparison();
    assert.equal(afterApply, slowerSource, 'A new proposal must see the applied source.');
    assert.ok(fasterSource?.endsWith('.fast(2)') && fasterSource !== afterApply);
    await finish(discardLabel, 0);
    await finish(undoLabel);
    await stage(halfTime);
    assert.deepEqual(await sourceComparison(), [originalSource, slowerSource], 'Undo must restore the exact local source.');

    const beforeStale = await revision();
    await click(button('Add marker at playhead'), 'manually invalidate the staged transform');
    await waitFor('manual edit disables the stale transform', async () =>
        await revision() === beforeStale + 1 && await read(`Boolean((${button(applyLabel)})?.disabled)`));
    await finish(discardLabel, 0);
    await stage(halfTime);
    assert.deepEqual(await sourceComparison(), [originalSource, slowerSource], 'A stale transform must not have changed the clip.');
    await finish(discardLabel, 0);
    assert.deepEqual(await visibleLanes(), lanesWithClip);
    assert.equal(modelRequests, beforeChatRequests);
    console.log('Arrangement structure QA passed: add, reorder, source comparison, Apply, Undo, stale isolation and stopped transport.');

    if (pairingEnabled) {
        const priorRevision = await revision();
        await click(button('Code'), 'Code tab for pairing');
        await click(visibleByText('summary', 'Connect an IDE locally'), 'local IDE disclosure');
        await click(scopeCheckbox('Share arrangement lanes, clips and markers (no clip code)'), 'consent to share timeline metadata');
        await click(scopeCheckbox('Allow the IDE to propose drafts for my review'), 'consent to review IDE proposals');
        await click(button('Create pairing code'), 'request local pairing code');
        const code = await waitFor('one-time code arrives from local pairing broker', () => read(`document.querySelector('[aria-label="IDE pairing code"]')?.textContent`));
        const redeem = await fetch(`${broker}/v1/pair/redeem`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        });
        assert.equal(redeem.status, 200, 'the exact local test origin should be authorized');
        const { result: { sessionId, token } } = await redeem.json();
        const call = (suffix, body) => fetch(`${broker}/v1/sessions/${encodeURIComponent(sessionId)}/${suffix}`, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        try {
            const project = await call('project');
            assert.equal(project.status, 200);
            const { result: { arrangement } } = await project.json();
            assert.equal(arrangement.revision, priorRevision);
            const sharedClips = arrangement.lanes.flatMap(({ clips }) => clips);
            assert.ok(sharedClips.length > 0);
            assert.deepEqual(Object.keys(sharedClips[0]).sort(), ['id', 'lengthBars', 'muted', 'name', 'startBar'], 'The IDE gets metadata, not clip source.');
            await click(button('Arrange'), 'Arrange tab while IDE stays connected');
            const requestId = 'arrangement-browser-qa';
            const proposal = await call('arrange-drafts', { requestId, plan: planFor(priorRevision, 'paired-qa', 'Paired QA', 7) });
            assert.equal(proposal.status, 200);
            assert.equal((await proposal.json()).result.status, 'pending');
            await waitFor('paired draft acknowledgement', async () => {
                const reply = await call(`requests/${requestId}`);
                return reply.ok && (await reply.json()).result.status === 'staged';
            });
            await waitFor('paired draft visible in Arrange', () => read(`document.querySelector('[aria-labelledby="arrangement-drafts-title"]')?.innerText.includes('Add marker “Paired QA” at bar 8.')`));
            assert.equal(await marker('Paired QA'), null);
            assert.equal(await revision(), priorRevision);
            assert.deepEqual(await stoppedTransport(), originalTransport);
            await click(button('Apply to arrangement'), 'apply explicitly approved paired edit');
            await waitFor('approved marker visible in timeline', async () => await marker('Paired QA') === 'Paired QA (bar 8)');
            await waitFor('applied revision visible to paired IDE', async () => {
                const updated = await call('project');
                if (!updated.ok) return false;
                const { result } = await updated.json();
                return result.arrangement.revision === priorRevision + 1 && result.arrangement.markers.some(({ id }) => id === 'paired-qa');
            });
            assert.deepEqual(await stoppedTransport(), originalTransport);
            const remoteId = 'paired-clip-tempo';
            const remotePlan = { version: 1, baseRevision: priorRevision + 1, command: halfTime };
            const remoteDraft = await call('arrange-drafts', { requestId: remoteId, plan: remotePlan });
            assert.equal(remoteDraft.status, 200);
            await waitFor('redacted transform staged via broker', async () => {
                const reply = await call(`requests/${remoteId}`);
                return reply.ok && (await reply.json()).result.status === 'staged';
            });
            assert.deepEqual(await sourceComparison(), [originalSource, slowerSource]);
            const sharedTimeline = async () => {
                const reply = await call('project');
                assert.equal(reply.status, 200);
                return (await reply.json()).result.arrangement;
            };
            const staged = await sharedTimeline();
            assert.equal(staged.revision, remotePlan.baseRevision);
            const publicClip = staged.lanes.flatMap(lane => lane.clips).find(clip => clip.id === clipId);
            assert.deepEqual(Object.keys(publicClip).sort(), ['id', 'lengthBars', 'muted', 'name', 'startBar']);
            await finish(applyLabel);
            await waitFor('applied transform reveals a new revision only', async () => {
                const now = await sharedTimeline();
                return now.revision === staged.revision + 1 && JSON.stringify(now.lanes) === JSON.stringify(staged.lanes);
            });
            await finish(undoLabel);
        } finally {
            await click(button('Code'), 'return to Code for revocation');
            const pairingDisclosure = visibleByText('summary', 'Connect an IDE locally');
            if (!await read(`(${pairingDisclosure})?.parentElement.open`)) await click(pairingDisclosure, 'reopen IDE disclosure');
            await click(button('Disconnect IDE'), 'revoke local pairing');
            await waitFor('terminal token revoked', async () => (await call('project')).status === 401);
        }
        console.log('Loopback pairing passed: consent, redacted timeline, acknowledgement, local-only Apply, revision sync and revocation.');
    }
    console.log('Arrangement browser QA passed: preview isolation, apply, undo, stale revision rejection, discard and local chat.');
    // A real starter performance shares the transport and analyser with the full shell.
    // Return to a fresh room so the earlier edit fixtures do not change the sound being measured.
    const performance = new URL('/', base);
    performance.searchParams.set('room', 'dual-transport-' + process.pid);
    await send('Page.navigate', { url: performance.href });
    const mode = () => read('document.querySelector("header[data-transport-mode]")?.dataset.transportMode');
    const activeSong = () => read('document.querySelector("[data-studio-position]")?.textContent.trim()');
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
        await send('Input.dispatchKeyEvent', { type:'rawKeyDown', key, code, windowsVirtualKeyCode, modifiers });
        await send('Input.dispatchKeyEvent', { type:'keyUp', key, code, windowsVirtualKeyCode, modifiers });
    };
    await waitFor('Song transport ready', async () => await mode() === 'SONG');
    const clipScore = await read(`(() => {
        const score = id => document.querySelector('[data-clip-id="' + id + '"] .playlist-clip-events');
        const drum = score('clip-drums-1'), bass = score('clip-bass-1');
        return {
            drums: [drum.dataset.events, Number(drum.dataset.eventCount)],
            bass: [bass.dataset.events, Number(bass.dataset.eventCount)],
            drumHits: (drum.querySelector('path:not(.playlist-clip-row-guide)').getAttribute('d').match(/v/g) ?? []).length,
            bassNotes: (bass.querySelector('path').getAttribute('d').match(/h/g) ?? []).length,
            geometry: [bass.clientWidth, bass.viewBox.baseVal.width]
        };
    })()`);
    // The starter schedules four kicks, two snares and eight hats per bar, and three bass notes per bar.
    assert.deepEqual(clipScore.drums, ['steps', 16 * 14]);
    assert.equal(clipScore.drumHits, 16 * 14);
    assert.deepEqual(clipScore.bass, ['notes', 8 * 3]);
    assert.equal(clipScore.bassNotes, 8 * 3);
    assert.ok(Math.abs(clipScore.geometry[0] - clipScore.geometry[1]) <= 1, 'One SVG unit equals one timeline pixel');
    const tempoField = 'document.querySelector("header input[type=number]")';
    const tempo = () => read(tempoField + '.valueAsNumber');
    const previousSongTempo = await tempo();
    const setTempo = async value => {
        await click(tempoField, 'select transport tempo');
        await send('Input.dispatchKeyEvent', { type:'rawKeyDown', key:'a', code:'KeyA', modifiers:2, commands:['selectAll'] });
        await send('Input.insertText', { text:String(value) });
    };
    await click(button('PAT'), 'select pattern tempo');
    const patternTempo = 107;
    await setTempo(patternTempo);
    await click(button('SONG'), 'select arrangement tempo');
    assert.equal(await tempo(), previousSongTempo);
    const newTempo = previousSongTempo === 101 ? 102 : 101;
    await setTempo(newTempo);
    await click(button('PAT'), 'return to independently stored pattern tempo');
    assert.equal(await tempo(), patternTempo);
    await click(button('SONG'), 'return to edited arrangement tempo');
    assert.equal(await tempo(), newTempo);
    const originalMarkerNames = await markers();
    for (const modifier of [2,4]) {
        await click(button('Add marker at playhead'), 'manual marker for keyboard undo');
        await waitFor('manual marker visible', async () => (await markers()).length === originalMarkerNames.length+1);
        await read('document.activeElement.blur()');
        await press('z','KeyZ',90,modifier);
        await waitFor('keyboard undo restores previous markers', async () => (await markers()).length === originalMarkerNames.length);
        assert.deepEqual(await markers(), originalMarkerNames);
    }
    const originalLaneIds = await read(`Array.from(document.querySelectorAll('[data-lane-row]'), el => el.dataset.laneRow)`);
    await click(button('Add track'), 'open Playlist track menu');
    await click(visibleByText('[aria-label="Track type"] button','Synth'),'add a manual Playlist track before changing the live session');
    const manualLane = await waitFor('manual lane present', () => read(`Array.from(document.querySelectorAll('[data-lane-row]'), el=>el.dataset.laneRow).find(id=>!${JSON.stringify(originalLaneIds)}.includes(id))`));
    await read('window.qaAudioUnavailable = true');
    await click(button('Play'), 'try a temporarily unavailable audio output');
    const inlineRetry = visibleByText('header [role="alert"] button', 'Retry audio');
    await waitFor('retry next to Play is visible', () => read(`Boolean(${inlineRetry})`), 25000);
    assert.equal(await activeSong(), '01 : 01');
    assert.equal(await read('window.qaScope.nonSilentReads'), 0);
    await read('window.qaAudioUnavailable = false');
    await click(inlineRetry, 'retry the restored output');
    await waitFor('retry starts the real Playlist', async () => await activeSong() !== '01 : 01' && await read('window.qaScope.drawnSignal > 0'), 30000);
    await click(button('Stop'), 'reset after recovered audio');
    await waitFor('reset after retry', async () => await activeSong() === '01 : 01');
    await read('document.activeElement.blur()');
    await press(' ','Space',32);
    await waitFor('starter playhead advances', async () => /^\d+\s*:\s*\d+$/.test(await activeSong()) && await activeSong() !== '01 : 01', 40000);
    await waitFor('header oscilloscope draws measured PCM', () => read('window.qaScope.nonSilentReads > 0 && window.qaScope.drawnSignal > 0'), 30000);
    await press(' ','Space',32);
    await waitFor('second Space resets the Song playhead', async () => await activeSong() === '01 : 01' && await read('window.qaScope.latestHeight <= 1'));
    await delay(220);
    assert.equal(await activeSong(), '01 : 01');
    await press(' ','Space',32);
    await waitFor('song starts again', async () => await activeSong() !== '01 : 01');
    await press('l','KeyL',76);
    await waitFor('PAT selected by L', async () => await mode() === 'PAT');
    assert.equal(await read('document.querySelector("[data-studio-main-transport]")?.dataset.studioTransportArmed'), 'false');
    await waitFor('scope clears after switching away from the running song', () => read('window.qaScope.latestHeight <= 1'), 12000);
    await press('F6','F6',117);
    await waitFor('Code opens in selected PAT mode', () => read('location.hash === "#studio=code"'));
    assert.equal(await mode(), 'PAT');
    await click(button('Channel rack'), 'open the rack from the code editor');
    const rack = 'section[aria-label="Track drafts in Code"]';
    await click(`document.querySelector('${rack} [aria-label="Select Bass source"]')`, 'select bass');
    await click(button('Edit Bass source'), 'edit PAT fixture');
    const editor = 'document.getElementById("studio-draft-code")';
    await click(editor, 'focus bass source');
    await read(editor + '.select()');
    await send('Input.insertText', { text:'note("c2*4").s("triangle").gain(0.5)' });
    await click(button('Apply draft'), 'apply a bass phrase');
    const measuredBefore = await read('window.qaScope.nonSilentReads');
    await click(button('Play'), 'start PAT explicitly');
    await waitFor('native PAT audio reaches the scope', () => read(`Boolean(document.querySelector('[data-studio-main-transport="playing"]')) && window.qaScope.drawnSignal > ${measuredBefore}`), 30000);
    if (process.argv.includes('--capture')) {
        await send('Emulation.setDeviceMetricsOverride', { width:1440, height:900, deviceScaleFactor:1, mobile:false });
        await read(`document.head.appendChild(document.createElement('style')).textContent = 'nextjs-portal{display:none!important}'`);
        await waitFor('active PAT mixer visible for screenshot', () => read(`document.querySelector('[aria-label="Live mixer"]')?.getBoundingClientRect().height > 0`));
        await read('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))');
        const { data } = await send('Page.captureScreenshot', { format:'png', captureBeyondViewport:false });
        await writeFile(new URL('../docs/design/studio-ui/verification/active-mixer.png', import.meta.url), Buffer.from(data, 'base64'));
    }
    await click(button('Stop'), 'stop PAT');
    await waitFor('PAT disengaged and scope idle', () => read(`!document.querySelector('[data-studio-main-transport="playing"]') && window.qaScope.latestHeight <= 1`));
    await click(button('Arrange'), 'return to manually edited Playlist');
    assert.ok(await read(`Boolean(document.querySelector('[data-lane-row="${manualLane}"]'))`),
        'Committing a channel draft and performing it must preserve the manual Playlist edit.');
    await click(button('Sync session to Playlist'), 'explicitly replace the Playlist from the live session');
    await waitFor('Playlist rebuilt only on explicit sync', () => read(`!document.querySelector('[data-lane-row="${manualLane}"]')
        && Boolean(document.querySelector('[data-lane-row="lane-bass"] [data-clip-id]'))`));
    performance.searchParams.set('room', 'cold-pattern-' + process.pid);
    performance.hash = '#studio=code';
    await send('Page.navigate', { url: performance.href });
    await waitFor('cold Code link selects PAT', async () => await mode() === 'PAT');
    assert.equal(await read('window.qaScope.nonSilentReads'), 0);
    await read('window.qaAudioUnavailable = true');
    await click(button('Play'), 'try PAT with an unavailable audio output');
    await waitFor('PAT shows inline retry', () => read(`Boolean(${inlineRetry})`), 25000);
    await read('window.qaAudioUnavailable = false');
    await click(inlineRetry, 'retry PAT from the same gesture');
    await waitFor('retry starts PAT playback', () => read(`Boolean(document.querySelector('[data-studio-main-transport="playing"]'))`), 30000);
    await click(button('Stop'), 'stop recovered PAT playback');
    console.log('Dual transport passed: cold SONG/PAT entries, explicit native play and stop, source switching, advancing Playlist and measured oscilloscope.');
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-arrangement-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
