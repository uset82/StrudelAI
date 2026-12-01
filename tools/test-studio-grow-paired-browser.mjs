// Start a production Studio on loopback, then run:
// node --import tsx tools/test-studio-grow-paired-browser.mjs http://127.0.0.1:3137
// The test owns its disposable browser, room and loopback relay on port 43761.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import pairingHttp from '../src/lib/studio/pairing-http.ts';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3137').origin;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const relayOrigin = 'http://127.0.0.1:43761';
const executable = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(executable);
const room = 'grow-qa-' + randomUUID();
const relay = pairingHttp.createStudioPairingHttpServer(origin);
const syncFailures = new Set();
relay.on('request', (req, res) => {
    if (!req.url?.endsWith('/sync')) return;
    res.once('finish', () => {
        if (res.statusCode >= 400 && !syncFailures.has(res.statusCode)) {
            syncFailures.add(res.statusCode);
            console.error('Browser pairing snapshot sync returned HTTP ' + res.statusCode);
        }
    });
});
const ide = new Client({ name: 'grow-paired-browser-qa', version: '1' });
let browser, profile, socket;

async function until(label, check, timeout = 20000) {
    const deadline = Date.now() + timeout;
    let cause;
    while (Date.now() < deadline) {
        try {
            const value = await check();
            if (value) return value;
        } catch (error) { cause = error; }
        await delay(120);
    }
    throw new Error('Timed out waiting for ' + label, { cause });
}

try {
    await new Promise((ok, fail) => { relay.once('error', fail); relay.listen(43761, '127.0.0.1', ok); });
    profile = await mkdtemp(join(tmpdir(), 'studio-grow-paired-'));
    browser = spawn(executable, ['--headless=new', '--disable-extensions', '--no-first-run', '--no-default-browser-check',
        '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0', '--window-size=1440,900',
        '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
    const port = await until('Chromium', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    let sequence = 0;
    const pending = new Map();
    socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        const handler = pending.get(message.id);
        if (!handler) return;
        pending.delete(message.id);
        if (message.error) handler.reject(new Error(message.error.message));
        else handler.resolve(message.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (fn, ...args) => {
        const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
        const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
        return response.result.value;
    };
    const click = async (selector, label) => {
        const point = await until(label || selector, () => evaluate((selector, label) => {
            const el = [...document.querySelectorAll(selector)].find(el => el.getClientRects().length &&
                !el.disabled && (!label || el.textContent.trim() === label || el.getAttribute('aria-label') === label));
            if (!el) return;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            for (const x of [r.x + r.width / 2, r.x + r.width / 4]) {
                const y = r.y + r.height / 2;
                if (el.contains(document.elementFromPoint(x, y))) return { x, y };
            }
            el.focus();
            if (document.activeElement === el) return { keyboard: true };
        }, selector, label));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        } else {
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
        }
    };
    const nav = name => click('nav[aria-label="Studio workspaces"] button', name);
    const timeline = () => evaluate(() => [...document.querySelectorAll('[data-clip-id]')].map(el => [
        el.dataset.clipId, el.getAttribute('aria-label'), el.closest('[data-lane-row]')?.dataset.laneRow,
    ]));
    const browserGuards = () => evaluate(() => window.qaGrowGuards);
    const call = async (name, args = {}, expectedError) => {
        const response = await ide.callTool({ name, arguments: args }, undefined, { signal: AbortSignal.timeout(10000) });
        if (expectedError) {
            assert.equal(response.structuredContent?.error?.code, expectedError);
            return;
        }
        assert.ok(!response.isError, name + ' failed: ' + (response.structuredContent?.error?.code ?? 'unknown'));
        return response.structuredContent.result;
    };
    const ack = id => until('paired acknowledgement ' + id, async () => {
        const result = await call('paired_draft_status', { requestId: id });
        return result.status !== 'pending' && result;
    });
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + (() => {
        const counts = window.qaGrowGuards = { contexts: 0, microphone: 0 };
        window.AudioContext = new Proxy(window.AudioContext, {
            construct(Ctor, args) { counts.contexts++; return Reflect.construct(Ctor, args); },
        });
        if (navigator.mediaDevices) {
            const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = (...args) => { counts.microphone++; return original(...args); };
        }
    }).toString() + ')()' });
    await send('Page.navigate', { url: origin + '/?room=' + room + '#studio=arrange' });
    await until('starter clips', async () => (await timeline()).length > 0, 60000);
    const initial = await timeline();
    await click('.playlist-clip-options');
    await click('[role="dialog"] button', 'Duplicate');
    const manual = await until('manually duplicated clip', async () => { const value = await timeline(); return value.length === initial.length + 1 && value; });
    console.log('Playlist fixture contains a manually duplicated clip.');
    await nav('Garden');
    await click('.garden-instrument button', 'Bass');
    await nav('Code');
    await click('button', 'Channel rack');
    await click('[data-studio-pairing-panel] summary');
    for (const label of ['Share current Grow plant and variations', 'Allow the IDE to propose drafts for my review']) {
        await click('[data-studio-pairing-panel] label', label);
    }
    await click('button', 'Create pairing code');
    const pairingCode = await until('pairing credentials', () => evaluate(() => document.querySelector('[aria-label="IDE pairing code"]')?.textContent?.trim()));
    const redeemed = await fetch(relayOrigin + '/v1/pair/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pairingCode }) });
    assert.equal(redeemed.status, 200);
    console.log('Disposable local room and IDE paired.');
    const { result: { sessionId, token } } = await redeemed.json();
    await ide.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', resolve('tools/studio-mcp.ts'), '--live-session', sessionId, '--write'],
        env: { STUDIO_PAIRING_TOKEN: token }, stderr: 'ignore' }));
    const project = async () => {
        const res = await fetch(relayOrigin + '/v1/sessions/' + sessionId + '/project', { headers: { Authorization: 'Bearer ' + token } });
        assert.equal(res.status, 200);
        return (await res.json()).result;
    };
    const trackSource = "note('c2 ~ [eb2 g2] <c3 db3>').s('square').gain(0.48).pan(0.4)";
    const before = await project();
    const staged = await call('code_patch', { requestId: 'bass-fixture', trackId: 'bass', source: trackSource, baseRevision: before.revision });
    assert.equal(staged.status, 'pending');
    assert.equal((await ack('bass-fixture')).status, 'staged');
    await click('section[aria-label="Track drafts in Code"] button', 'Apply draft');
    const baseline = await until('reviewed bass installed', async () => { const p = await project(); return p.revision > before.revision && p; });
    console.log('Hand-written bass reviewed and applied in Code.');
    await nav('Garden');
    const inspected = await until('paired bass plant', async () => {
        const g = (await call('garden_inspect')).garden;
        return g.projectRevision === baseline.revision && g.target.trackId === 'bass' && g;
    });
    assert.equal(inspected.growth.length, 12);
    const request = { requestId: 'grow-one-family', trackId: 'bass', prompt: 'Give this bass more bite',
        projectRevision: inspected.projectRevision, plantRevision: inspected.plantRevision };
    assert.equal((await call('garden_request_variations', request)).status, 'pending');
    const receipt = await ack(request.requestId);
    assert.equal(receipt.status, 'staged', receipt.reason);
    assert.equal(receipt.garden.status, 'ready');
    console.log('Browser acknowledged the three requested variations.');
    assert.equal(new Set(Object.values(receipt.garden.candidateIds)).size, 3);
    const duplicate = await call('garden_request_variations', request);
    assert.deepEqual(duplicate.garden, receipt.garden);
    const wrongRoom = await fetch(relayOrigin + '/v1/sessions/' + sessionId + '/garden-variations', {
        method:'POST', headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
        body:JSON.stringify({version:1,roomId:room+'-other',requestId:'wrong-room',target:{trackId:'bass'},
            projectRevision:inspected.projectRevision,plantRevision:inspected.plantRevision,intent:request.prompt}),
    });
    assert.equal(wrongRoom.status,409);
    assert.equal((await wrongRoom.json()).error.code,'wrong_room');
    const family = await until('browser publishes A/B/C', async () => {
        const g = (await call('garden_inspect')).garden;
        return g.candidates && g;
    });
    for (const slot of ['A', 'B', 'C']) assert.equal(family.candidates[slot].id, receipt.garden.candidateIds[slot]);
    assert.equal(family.selectedSlot, 'Original');
    assert.deepEqual((await project()).tracks, baseline.tracks);
    assert.deepEqual(await browserGuards(), { contexts: 0, microphone: 0 });
    await click('button[data-slot="B"]');
    await until('B selected by musician', () => evaluate(() => document.querySelector('.garden-seed')?.dataset.selectedSlot === 'B'));
    const plant = () => evaluate(() => {
        const surface = document.querySelector('#garden-radial-control');
        return [surface.dataset.plantSeed, surface.dataset.radii];
    });
    const expectedB = await plant();
    const patchControls = { tuningCents: 145, atonality: .32, effect: .35, releaseSeconds: .60, volumeDb: -6 };
    for (const [key, value] of Object.entries(patchControls)) {
        await evaluate((key, value) => {
            const slider = document.querySelector('[data-tone-control="' + key + '"] input');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, String(value));
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }, key, value);
    }
    await evaluate(() => document.querySelector('input[aria-label="Mod wheel · Filter +"]').focus());
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
        type, key: 'End', code: 'End', windowsVirtualKeyCode: 35,
    });
    for (const slot of ['A', 'Original', 'C', 'B']) {
        await click('button[data-slot="' + slot + '"]');
        await until(slot + ' selected', () => evaluate(s => document.querySelector('.garden-seed').dataset.selectedSlot === s, slot));
        assert.equal(await evaluate(() => document.querySelector('input[aria-label="Mod wheel · Filter +"]').value), '100');
        assert.equal(await evaluate(() => Number(document.querySelector('[data-tone-control="tuningCents"] input').value)),
            slot === 'B' ? patchControls.tuningCents : 0, 'patch controls belong to one slot');
    }
    assert.deepEqual(await plant(), expectedB, 'Returning to B restores its geometry and all branch lengths');
    assert.deepEqual(await browserGuards(), { contexts: 0, microphone: 0 });
    assert.deepEqual((await project()).tracks, baseline.tracks);
    await click('button[aria-label="Play the phrase"]');
    await until('B sounding', () => evaluate(() => Boolean(document.querySelector('.garden-seed[data-sounding-slot="B"][data-phrase-playing="true"]'))));
    const phase = () => evaluate(() => {
        const { phrasePlaying, phraseFingerprint, phraseBeat } = document.querySelector('.garden-seed').dataset;
        return { phrasePlaying, phraseFingerprint, phraseBeat: Number(phraseBeat) };
    });
    const beforeSweep = await phase();
    await evaluate(() => document.querySelector('input[aria-label="Mod wheel · Filter +"]').focus());
    for (const key of ['Home', 'End']) {
        const windowsVirtualKeyCode = key === 'Home' ? 36 : 35;
        for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
    }
    const afterSweep = await until('phrase advances during a filter sweep', async () => {
        const sample = await phase();
        return sample.phraseBeat !== beforeSweep.phraseBeat && sample;
    });
    assert.equal(afterSweep.phrasePlaying, 'true');
    assert.equal(afterSweep.phraseFingerprint, beforeSweep.phraseFingerprint);
    await click('button[aria-label="Stop the phrase"]');
    await click('button[aria-label="Apply this sound to the track"]');
    const applied = await until('B sound applied', async () => { const p = await project(); return p.revision > baseline.revision && p; });
    assert.ok(applied.tracks.bass.includes('.lpf(' + family.candidates.B.timbre.cutoffHz + ')'),
        'Apply preserves the designed cutoff with the performance wheel fully open');
    for (const field of ['freq:', 'postgain:', 'room: 0.35', 'pan:', 'release: 0.6']) {
        assert.ok(applied.tracks.bass.includes(field), 'The applied sound carries ' + field);
    }
    assert.ok(applied.tracks.bass.includes(baseline.tracks.bass), 'Hand-written bass source remains intact');
    assert.notEqual(applied.tracks.bass, baseline.tracks.bass);
    assert.deepEqual({ ...applied.tracks, bass: baseline.tracks.bass }, baseline.tracks);
    await nav('Code');
    await click('button', 'Channel rack');
    await click('section[aria-label="Track drafts in Code"] button', 'Undo');
    const undone = await until('undo committed', async () => { const p = await project(); return p.revision > applied.revision && p; });
    assert.deepEqual(undone.tracks, baseline.tracks);
    await call('garden_request_variations', {...request,requestId:'stale-grow'}, 'revision_conflict');
    await nav('Arrange');
    assert.deepEqual(await timeline(), manual);
    assert.equal((await browserGuards()).microphone,0);
    await click('.playlist-tools button[aria-label="Sync session to Playlist"],.playlist-toolbar button[aria-label="Sync session to Playlist"]');
    await until('explicit Playlist sync updates the clips', async () => JSON.stringify(await timeline()) !== JSON.stringify(manual));
    console.log('PASS: production Chromium + stdio MCP returned the same three IDs, rejected wrong-room and stale requests, auditioned B without a microphone, applied only bass timbre, and kept the manual Playlist clip through Apply and Undo. Explicit sync updated the Playlist.');
} finally {
    await ide.close().catch(() => {});
    if (browser && browser.exitCode === null) {
        const exited = once(browser, 'exit').catch(() => {});
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: 1000000, method: 'Browser.close' }));
        else browser.kill();
        await Promise.race([exited, delay(3000)]);
        if (browser.exitCode === null && !browser.killed) browser.kill();
    }
    if (socket) socket.close();
    relay.closeAllConnections();
    if (relay.listening) await new Promise(done => relay.close(done));
    if (profile && dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith('studio-grow-paired-')) {
        await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(error => {
            if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
        });
    }
}
