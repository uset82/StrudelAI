// Run against a fresh local Studio: node tools/test-studio-arrangement-browser.mjs http://127.0.0.1:3000
// Requires Node 22+ and Chromium/Edge; set AETHER_QA_BROWSER to override the browser executable.
// Optional: AETHER_QA_PAIRING=1 with tools/studio-pairing.ts running at port 43761 for this exact origin.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
    const button = (label) => visibleByText('button', label);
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
        const clock = Array.from(document.querySelectorAll('button[title="Play"]')).filter(el => el.getClientRects().length)
            .map(el => el.parentElement?.nextElementSibling?.textContent?.trim()).find(text => /^\d{2}:\d{2}\.\d{3}$/.test(text ?? ''));
        const playheads = [...document.querySelectorAll('.playhead')].filter(el => el.getClientRects().length).map(el => el.style.left);
        return { clock: clock ?? null, positions: [...new Set(playheads)] };
    })()`);
    const planFor = (baseRevision, markerId, name, bar) =>
        ({ version: 1, baseRevision, command: { type: 'add_marker', markerId, name, bar } });

    await send('Page.enable');
    // These tests never need models, external assets or credentials.
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    const page = new URL('/', base);
    page.searchParams.set('room', `arrangement-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: page.href });
    assert.equal(navigation.errorText, undefined);
    await click(button('Arrange'), 'Arrange tab');
    await waitFor('arrangement draft panel', () => read('document.body.innerText.includes("Arrangement drafts")'), 30000);
    assert.equal(await revision(), 0, 'A fresh arrange workspace starts at revision 0.');
    const originalTransport = await stoppedTransport();
    assert.equal(originalTransport.clock, '00:00.000');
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
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('chat stages a reviewable arrangement edit', () => read(`document.querySelector('[aria-labelledby="arrangement-drafts-title"]')?.innerText.includes('Add marker “Chat QA” at bar 6.')`));
    assert.equal(modelRequests, beforeChatRequests, 'The /arrange JSON command must not call the model endpoint.');
    assert.equal(await marker('Chat QA'), null);
    assert.equal(await revision(), afterManual);
    assert.deepEqual(await stoppedTransport(), originalTransport);
    await click(button('Discard arrangement draft'), 'discard chat draft');

    const visibleLanes = () => read(`Array.from(document.querySelectorAll('.lane-track-area')).filter(el => el.getClientRects().length)
        .map(el => ({ name: el.previousElementSibling.querySelector('.truncate').textContent.trim(),
            clips: Array.from(el.querySelectorAll('span.truncate'), node => node.textContent.trim()) }))`);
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
