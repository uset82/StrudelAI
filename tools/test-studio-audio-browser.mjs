// Local end-to-end Web Audio QA. Start the app, then run this script using
// Node 22+ and a local Chromium browser (set AETHER_QA_BROWSER to override).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const app = new URL(process.argv[2] ?? 'http://localhost:3000');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(app.hostname), 'Run audio QA against a local app.');
const joinedTransport = process.env.AETHER_QA_JOINED_TRANSPORT;
const joinedDj = process.argv[3] === '--joined-dj';
const multiPatch = process.argv[3] === '--multi-patch';
const viewLinks = process.argv[3] === '--view-links';
const channelMixer = process.argv[3] === '--channel-mixer';
const localTransportQa = process.env.AETHER_QA_PERFORM === 'local';
const performQa = process.env.AETHER_QA_PERFORM === '1' || localTransportQa;
assert.ok(!joinedTransport || joinedTransport === 'http' || joinedTransport === 'mcp', 'Joined QA transport must be http or mcp.');
assert.ok([performQa, joinedTransport, joinedDj, multiPatch, viewLinks, channelMixer].filter(Boolean).length <= 1, 'Run each isolated scenario in a fresh browser.');
// No override means the browser and the IDE must use Studio's own Next.js route.
const joinedRelay = process.env.AETHER_QA_JOINED_RELAY_ORIGIN || app.origin;
if (joinedTransport) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(joinedRelay ?? '');
    assert.ok(app.protocol === 'http:' && match && match[0] === joinedRelay && Number(match[1]) <= 65535, 'Joined QA requires exact loopback HTTP origins.');
} else if (!joinedDj && !multiPatch && !viewLinks) app.searchParams.set('audioQA', '1');
if (viewLinks) app.hash = '#studio=ssnn';
if (performQa) assert.match(app.origin, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/, 'Perform QA requires an exact same-origin loopback server.');
app.searchParams.set('room', `audio-qa-${process.pid}`);

const browserExecutable = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(browserExecutable, 'Set AETHER_QA_BROWSER to a Chromium executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-browser-'));
const networkIsolated = Boolean(joinedTransport || performQa || joinedDj || multiPatch || viewLinks || channelMixer);
const output = networkIsolated ? profile : process.argv[3] ? resolve(process.argv[3]) : await mkdtemp(join(tmpdir(), 'aether-audio-'));
const bars = process.env.AETHER_QA_FAST === '1' ? 2 : 8;
await mkdir(output, { recursive: true });
const browser = spawn(browserExecutable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1365,1000', 'about:blank',
], { windowsHide: true, stdio: 'ignore' });

const baselineRock = {
    drums: "stack(s('RolandTR909_bd ~ RolandTR909_bd ~ ~ RolandTR909_bd ~ ~').gain(0.84), s('~ RolandTR909_sd ~ RolandTR909_sd').gain(0.66).hpf(470), s('RolandTR909_hh*8').gain(0.15).hpf(6700), s('~ ~ RolandTR909_oh ~').gain(0.09))",
    bass: "note(m('e1 ~ e1 g1 ~ a1 g1 ~')).s('sawtooth').att(0.008).decay(0.16).lpf(500).gain(0.6)",
    melody: "stack(note(m('e2 g2 ~ a2 ~ g2 e2 ~')).s('sawtooth').att(0.006).decay(0.13).hpf(150).lpf(2350).distort(0.13).gain(0.33), note(m('b2 d3 ~ e3 ~ d3 b2 ~')).s('square').att(0.006).decay(0.13).hpf(180).lpf(2300).distort(0.09).gain(0.23))",
};
const baselineElectronic = {
    drums: "stack(s('RolandTR909_bd ~ ~ RolandTR909_bd ~ RolandTR909_bd ~ ~').gain(1.05).lpf(260), s('~ ~ RolandTR909_sd ~ ~ ~ RolandTR909_sd ~').gain(0.72).hpf(520), s('RolandTR909_hh*8').gain(0.22).hpf(6500), s('~ ~ ~ RolandTR909_oh ~ ~ ~ ~').gain(0.14).hpf(5200))",
};

async function writeListeningPair(oldLabel, newLabel, previous, current) {
    const target = Math.min(-24, ...[previous, current].map(({ peakDbfs, rmsDbfs }) => rmsDbfs - peakDbfs - 1));
    for (const [label, { rmsDbfs }] of [[oldLabel, previous], [newLabel, current]]) {
        const wav = await readFile(join(output, `${label}-master.wav`));
        const gain = 10 ** ((target - rmsDbfs) / 20);
        for (let offset = 44; offset < wav.length; offset += 2) {
            wav.writeInt16LE(Math.round(wav.readInt16LE(offset) * gain), offset);
        }
        await writeFile(join(output, `listening-${label}.wav`), wav);
    }
    return target;
}

async function waitFor(check, label, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(180);
    }
    throw new Error(`Timed out waiting for ${label}.`);
}

let socket;
let requestBrowserClose;
try {
    const port = await waitFor(
        () => readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((value) => value.split('\n')[0]).catch(() => null),
        'Chromium DevTools',
    );
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((result) => result.json());
    socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((success, fail) => {
        socket.addEventListener('open', success, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let commandId = 0;
    let viewModelRequests = 0;
    const pending = new Map();
    const ownerRequests = new Set();
    const inFlightOwnerSync = new Set();
    let performOffline = false;
    let performSyncBlocked = false;
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (performQa && (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed')) {
            inFlightOwnerSync.delete(message.params.requestId);
        }
        if (networkIsolated && message.method === 'Fetch.requestPaused') {
            const { requestId, request, networkId } = message.params;
            const url = new URL(request.url);
            const modelRoute = /^\/api\/(?:agent|complete)(?:\/|$)/.test(url.pathname);
            if (viewLinks && modelRoute) viewModelRequests++;
            const hostedRoute = /^\/api\/studio\/v1\//.test(url.pathname);
            const ownerSync = /^\/api\/studio\/v1\/owner\/[^/]+\/sync$/.test(url.pathname);
            const blocked = performQa && (performOffline || (performSyncBlocked && ownerSync));
            const allowed = !blocked && !modelRoute && (url.origin === app.origin || (joinedTransport && url.origin === joinedRelay && hostedRoute));
            if (allowed && performQa && ownerSync && networkId) inFlightOwnerSync.add(networkId);
            if (allowed && url.origin === joinedRelay && request.method === 'POST') {
                if (url.pathname === '/api/studio/v1/pair/start') ownerRequests.add('start');
                if (/^\/api\/studio\/v1\/owner\/[^/]+\/sync$/.test(url.pathname)) ownerRequests.add('sync');
                if (/^\/api\/studio\/v1\/owner\/[^/]+\/revoke$/.test(url.pathname)) ownerRequests.add('revoke');
            }
            void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
        }
        if (!message.id) return;
        const task = pending.get(message.id);
        pending.delete(message.id);
        if (task) {
            clearTimeout(task.timeout);
            task.resolve(message);
        }
    });
    socket.addEventListener('close', () => {
        for (const { timeout, reject } of pending.values()) {
            clearTimeout(timeout);
            reject(new Error('Chromium disconnected before the audio QA command completed.'));
        }
        pending.clear();
    });
    async function send(method, params = {}, timeoutMs = 45_000) {
        const id = ++commandId;
        const message = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`Chromium did not respond to ${method} within ${Math.round(timeoutMs / 1000)} seconds.`));
            }, timeoutMs);
            pending.set(id, { timeout, resolve, reject });
            try { socket.send(JSON.stringify({ id, method, params })); }
            catch (error) { clearTimeout(timeout); pending.delete(id); reject(error); }
        });
        if (message.error) throw new Error(message.error.message);
        return message.result;
    }
    async function evaluate(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    }
    async function click(locator, signal) {
        const checkHit = networkIsolated;
        const point = await waitFor(() => {
            signal?.throwIfAborted();
            return evaluate(`(() => {
            const button = (${locator});
            if (!button || !button.getClientRects().length || (${checkHit} && button.disabled)) return null;
            button.scrollIntoView({ block: 'center' });
            const bounds = button.getBoundingClientRect();
            if (${checkHit}) {
                for (const fraction of [0.5, 0.3, 0.7]) {
                    const x = bounds.left + bounds.width * fraction, y = bounds.top + bounds.height / 2;
                    const hit = document.elementFromPoint(x, y);
                    if (hit === button || button.contains(hit)) return { x, y };
                }
                if (button.matches('button,summary')) {
                    button.focus({ preventScroll: true });
                    if (document.activeElement === button) return { keyboard: true };
                }
                return null;
            }
            return { x: bounds.left + bounds.width/2, y: bounds.top + bounds.height/2 };
            })()`);
        }, 'button');
        signal?.throwIfAborted();
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
        }
        await send('Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mousePressed' });
        await send('Input.dispatchMouseEvent', { ...point, button: 'left', clickCount: 1, type: 'mouseReleased' });
    }
    requestBrowserClose = () => send('Browser.close', {}, 2_000);
    await send('Page.enable');
    if (performQa) await send('Network.enable');
    if (networkIsolated) await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    else await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
            window.qaTurns = [];
            const fetchOriginal = window.fetch.bind(window);
            window.fetch = async (input, init) => {
                const url = typeof input === 'string' ? input : input.url;
                if (window.qaFailSample && /\\/studio-sounds\\/rock-v1\\/.*\\.wav/.test(url || '')) {
                    window.qaFailSample = false;
                    return new Response('Test transient failure', { status: 503 });
                }
                if (!(url || '').endsWith('/api/agent')) return fetchOriginal(input, init);
                const body = JSON.parse(init.body);
                if (body.generationMode === 'variation') {
                    await new Promise(resolve => setTimeout(resolve, 250));
                    const reply = body.prompt === 'rock'
                        ? { type: 'update_tracks', bpm: body.preview.bpm, tracks: { ...body.preview.tracks, melody: body.preview.tracks.melody + '.postgain(0.1)' } }
                        : { type: 'chat', message: 'Test provider unavailable' };
                    return new Response(JSON.stringify(reply), { headers: { 'Content-Type': 'application/json' } });
                }
                const result = await fetchOriginal(input, init);
                const response = await result.clone().json();
                window.qaTurns.push({ prompt: body.prompt, response });
                if (result.ok && ['rock', 'make a dark electronic beat'].includes(body.prompt) && response.type === 'update_tracks') {
                    return Response.json({ ...response, variationAvailable: true });
                }
                return result;
            };
        `,
    });
    const viewChecks = viewLinks ? await import('./test-studio-view-browser.mjs') : null;
    if (viewChecks) await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${viewChecks.observeViewActivity.toString()})()` });
    await send('Page.navigate', { url: app.href });
    const input = 'document.querySelector(\'input[placeholder^="e.g."]\')';
    const button = (label) => `Array.from(document.querySelectorAll('button')).find(button => button.getClientRects().length && button.textContent.trim().toUpperCase() === ${JSON.stringify(label.toUpperCase())})`;
    // The hosted transport fixtures work on individual rack tracks when they open Code.
    async function clickInRackWorkflow(locator, signal) {
        const opensCode = await evaluate(`(${locator})?.matches('nav[aria-label="Studio workspaces"] button[aria-label="Code"]') === true`);
        await click(locator, signal);
        if (opensCode) {
            await click(button('Channel rack'), signal);
            if (performQa && await evaluate(`document.querySelector('.wb-transport').dataset.transportMode !== 'PAT'`)) {
                await click(button('PAT'), signal);
            }
        }
    }
    if (!viewChecks) await waitFor(() => evaluate(`Boolean(${input})`), 'studio prompt', 90000);
    if (viewChecks) {
        await viewChecks.checkViewLinks({ app, evaluate, click, send, waitFor });
        assert.equal(viewModelRequests, 0, 'Workspace navigation must not even attempt to invoke a provider.');
        console.log('Chromium view links: seven workspaces, same room, history and chat; navigation remained silent. Voice audition started only after an explicit click.');
    } else if (channelMixer) {
        const { checkChannelMixer } = await import('./test-studio-channel-mixer-browser.mjs');
        await checkChannelMixer({ evaluate, click, send, waitFor, evidenceDirectory: process.argv[4] });
    } else if (multiPatch) {
        const { checkMultiPatch } = await import('./test-studio-multi-patch-browser.mjs');
        await checkMultiPatch({ app, output, evaluate, click, send, waitFor });
    } else if (joinedDj) {
        const djTransport = process.env.AETHER_QA_JOINED_DJ_TRANSPORT || 'http';
        assert.ok(['http', 'mcp', 'hosted-mcp'].includes(djTransport), 'Joined DJ transport must be http, mcp, or hosted-mcp.');
        const { runJoinedDjHttp, runJoinedDjMcp } = await import('./studio-joined-dj.ts');
        const djDriver = {
            read: evaluate, click,
            chat: async text => {
                const selector = 'document.querySelector(\'input[aria-label="Chat command input"]\')';
                await click(selector, AbortSignal.timeout(5000));
                assert.equal(await evaluate(`(${selector}).value`), '');
                await send('Input.insertText', { text });
                await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await waitFor(() => evaluate(`(${selector}).value === ''`), 'local DJ chat acknowledgment', 5000);
            },
        };
        const report = djTransport === 'http'
            ? await runJoinedDjHttp(app.origin, djDriver)
            : await runJoinedDjMcp(app.origin, djDriver, djTransport === 'hosted-mcp' ? 'hosted-http' : 'stdio', process.env.AETHER_QA_JOINED_CLIENTS_CHECKOUT || process.cwd());
        await waitFor(() => ['start', 'sync', 'revoke'].every(action => ownerRequests.has(action)), 'same-origin DJ owner session cleanup', 5000);
        console.log(JSON.stringify({ transport: djTransport, ...report }));
    } else if (joinedTransport) {
        const { runHostedBrowserAcceptance } = await import('./studio-joined-hosted-browser.ts');
        const report = await runHostedBrowserAcceptance({
            transport: joinedTransport, appOrigin: app.origin,
            relayOrigin: joinedRelay,
            clientsCheckout: process.env.AETHER_QA_JOINED_CLIENTS_CHECKOUT,
            verifyApplied: process.env.AETHER_QA_ASSERT_HOSTED_APPLIED === '1',
            driver: {
                read: evaluate, click: clickInRackWorkflow,
                insertDraftText: async (text, signal) => {
                    signal.throwIfAborted();
                    await send('Input.dispatchKeyEvent', {
                        type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, commands: ['selectAll'],
                    });
                    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
                    signal.throwIfAborted();
                    return send('Input.insertText', { text });
                },
                downloadTo: (downloadPath, signal) => {
                    signal.throwIfAborted();
                    return send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath });
                },
            },
        });
        assert.ok(['start', 'sync', 'revoke'].every(action => ownerRequests.has(action)), 'Chromium must use the configured v1 owner route to start, sync and revoke.');
        console.log(JSON.stringify({ ...report, pairingRoute: joinedRelay === app.origin ? 'same_origin' : 'loopback_fixture' }));
        if (!report.joined.ok || report.bassRead !== 'passed' || report.disconnect !== 'confirmed') process.exitCode = 1;
    } else if (performQa) {
        const { runHostedPerformBrowserAcceptance } = await import('./studio-perform-browser.ts');
        const report = await runHostedPerformBrowserAcceptance({
            appOrigin: app.origin,
            localOnly: localTransportQa,
            driver: {
                read: evaluate,
                click: clickInRackWorkflow,
                insertText: async (text, signal) => {
                    signal.throwIfAborted();
                    await send('Input.dispatchKeyEvent', {
                        type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, commands: ['selectAll'],
                    });
                    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
                    signal.throwIfAborted();
                    await send('Input.insertText', { text });
                },
                setSyncBlocked: async (blocked) => {
                    performSyncBlocked = blocked;
                    if (blocked) await waitFor(() => inFlightOwnerSync.size === 0, 'in-flight owner sync to drain', 6000);
                },
                setOffline: async (offline) => {
                    performOffline = offline;
                    await send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
                },
            },
        });
        if (!localTransportQa) assert.ok(['start', 'sync', 'revoke'].every(action => ownerRequests.has(action)), 'Chromium must use the same-origin pairing route.');
        console.log(JSON.stringify(report));
    } else {
    await click(button('Hub'));
    await click(button('initialize audio'));
    await waitFor(() => evaluate('Boolean(window.aetherAudioQA && window.__strudelScheduler__)'), 'audio graph', 45000);
    await evaluate(`(() => {
        const evaluate = window.__strudelEvaluate__;
        window.qaScheduled = [];
        window.__strudelEvaluate__ = (code, ...args) => {
            window.qaScheduled.push(code);
            return evaluate(code, ...args);
        };
    })()`);

    const calibration = await evaluate(`(async () => {
        const master = window.getStudioAudioOutput();
        const audio = master.context;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        gain.gain.value = 0.5;
        osc.frequency.value = 1000;
        osc.connect(gain).connect(master);
        osc.start();
        try { return (await window.aetherAudioQA.report(0.2, ['master'])).master; }
        finally { osc.stop(); osc.disconnect(); gain.disconnect(); }
    })()`);
    assert.ok(Math.abs(calibration.peakDbfs - (-6.02)) <= 0.2, JSON.stringify(calibration));
    assert.ok(Math.abs(calibration.rmsDbfs - (-9.03)) <= 0.2, JSON.stringify(calibration));
    assert.ok(Math.abs(calibration.peakFrequencyHz - 1000) <= calibration.sampleRate / 4096, JSON.stringify(calibration));
    console.log('Master calibration', calibration);

    async function typePrompt(prompt) {
        await click(input);
        await send('Input.insertText', { text: prompt });
        await click(`${input}.form.querySelector('button[type="submit"]:enabled')`);
    }
    async function submit(prompt) {
        await typePrompt(prompt);
        const result = await waitFor(() => evaluate(`window.qaTurns.find(turn => turn.prompt === ${JSON.stringify(prompt)})?.response`), prompt);
        assert.equal(await evaluate(`window.qaTurns.filter(turn => turn.prompt === ${JSON.stringify(prompt)}).length`), 1);
        return result;
    }
    async function record(label, bpm, roles) {
        const seconds = bars * 4 * 60 / bpm;
        const orbitIds = roles.filter(role => role !== 'master').map(role => ({ drums: 11, bass: 12, melody: 13, voice: 14, fx: 15 })[role]);
        await waitFor(() => evaluate(`${JSON.stringify(orbitIds)}.every(id => Boolean(window.getStudioOrbitOutput(id)))`), `${label} stem outputs`, 10000);
        await delay(4 * 60_000 / bpm);
        // Base64 is chunked across the DevTools socket to keep each response bounded.
        const captures = await evaluate(`(async () => {
            window.qaCaptures = await window.aetherAudioQA.capture(${seconds}, ${JSON.stringify(roles)});
            window.qaWavs = Object.fromEntries(Object.entries(window.qaCaptures).filter(([, value]) => value)
                .map(([name, value]) => [name, new Uint8Array(window.aetherAudioQA.wav(value))]));
            return Object.fromEntries(Object.entries(window.qaWavs).map(([role, bytes]) => [role, bytes.length]));
        })()`);
        const metrics = {};
        for (const role of roles) {
            assert.ok(captures[role], `Expected captured ${label} ${role}.`);
            const buffers = [];
            for (let offset = 0; offset < captures[role]; offset += 48000) {
                const base64 = await evaluate(`btoa(String.fromCharCode(...window.qaWavs[${JSON.stringify(role)}].subarray(${offset}, ${offset + 48000})))`);
                buffers.push(Buffer.from(base64, 'base64'));
            }
            const wav = Buffer.concat(buffers);
            let peak = 0;
            let energy = 0;
            for (let offset = 44; offset < wav.length; offset += 2) {
                const sample = wav.readInt16LE(offset) / 32768;
                peak = Math.max(peak, Math.abs(sample));
                energy += sample * sample;
            }
            assert.ok(peak > 0.001, `Expected non-silent ${label} ${role}.`);
            if (!label.startsWith('baseline-')) assert.ok(peak < 0.999, `Clipping in ${label} ${role}.`);
            metrics[role] = { peakDbfs: 20 * Math.log10(peak), rmsDbfs: 10 * Math.log10(energy / ((wav.length - 44) / 2)) };
            await writeFile(join(output, `${label}-${role}.wav`), wav);
        }
        console.log(label, metrics);
        return metrics;
    }
    async function checkTrackDraft(bpm) {
        const chatDraft = 'document.getElementById("studio-draft-chat")';
        const codeDraft = 'document.getElementById("studio-draft-code")';
        const codePanel = 'document.querySelector(\'[aria-label="Track drafts in Code"]\')';
        const action = (placement, label) => `Array.from(document.getElementById("studio-draft-${placement}").closest('section').querySelectorAll('button')).find(item => item.textContent === ${JSON.stringify(label)})`;
        const panelAction = label => `Array.from(${codePanel}.querySelectorAll('button')).find(item => item.textContent === ${JSON.stringify(label)})`;
        const exportSnapshot = async label => {
            const directory = await mkdtemp(join(output, `project-${label}-`));
            const path = join(directory, 'studio-project.json');
            await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: directory });
            await click(panelAction('Export snapshot'));
            const snapshot = await waitFor(async () => {
                try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
            }, `${label} browser snapshot`);
            return { snapshot, path };
        };
        const original = await evaluate('window.qaScheduled.at(-1)');
        const initialTurnCount = await evaluate('window.qaTurns.length');
        await typePrompt('show me the bass code');
        const source = await waitFor(() => evaluate(`${chatDraft}?.value`), 'bass draft from chat');
        assert.match(source, /aether_rock_bass/);
        await typePrompt('change only the last bass bar');
        const edited = await waitFor(() => evaluate(`${chatDraft}?.value.startsWith('slowcat') && ${chatDraft}.value`), 'last bass bar draft');
        assert.equal(await evaluate('window.qaScheduled.at(-1)'), original, 'staging does not change playback');
        assert.equal(await evaluate('window.qaTurns.length'), initialTurnCount, 'local draft does not call a provider');
        await click(action('chat', 'Open in Code'));
        await waitFor(() => evaluate(`${codeDraft}?.getClientRects().length`), 'Code workspace');
        assert.equal(await evaluate(`${codeDraft}.value`), edited);
        const { snapshot: before } = await exportSnapshot('before-bass-edit');
        const replaceDraft = async (value) => {
            await click(codeDraft);
            await evaluate(`${codeDraft}.select()`);
            await send('Input.insertText', { text: value });
            await waitFor(() => evaluate(`${codeDraft}.value === ${JSON.stringify(value)}`), 'draft edited');
        };
        await replaceDraft('s("triangle").unknownMethod()');
        assert.equal(await evaluate(`${action('code', 'Apply draft')}.disabled`), true);
        assert.equal(await evaluate('window.qaScheduled.at(-1)'), original, 'invalid draft leaves the audible take intact');
        await replaceDraft(edited);
        await click(action('code', 'Audition next bar'));
        try {
            await waitFor(() => evaluate('window.qaScheduled.at(-1)?.includes("studioDraftPattern(1)")'), 'interpreted bass audition', 12000);
        } catch (error) {
            console.error('Draft audition diagnostics', await evaluate(`({
                panel: ${codeDraft}?.closest('section')?.textContent,
                alerts: Array.from(document.querySelectorAll('[role="alert"]'), item => item.textContent),
                scheduled: window.qaScheduled.at(-1),
            })`));
            throw error;
        }
        const metrics = await record('draft-bass-audition', bpm, ['bass']);
        assert.ok(metrics.bass.rmsDbfs > -55, 'draft bass reaches the real audio bus');
        await click(action('code', 'Apply draft'));
        await waitFor(() => evaluate(`!${codeDraft} && document.body.textContent.includes('Draft applied to the track.')`), 'draft committed');
        assert.equal(await evaluate('window.__strudelScheduler__?.started'), true, 'apply preserves transport');
        const { snapshot: applied } = await exportSnapshot('applied-bass-edit');
        assert.equal(applied.revision, before.revision + 1, 'apply advances the revision once');
        assert.notEqual(applied.tracks.bass, before.tracks.bass, 'apply changed the bass');
        for (const role of ['drums', 'melody', 'voice', 'fx']) {
            assert.equal(applied.tracks[role], before.tracks[role], `apply preserved ${role} source byte-for-byte`);
        }
        await click(panelAction('Undo'));
        await click(`${codePanel}.querySelector('[aria-label="Select Bass source"]')`);
        await click(panelAction('Edit Bass source'));
        assert.equal(await evaluate(`${codeDraft}.value`), source, 'undo restored the previous bass document');
        await click(action('code', 'Discard'));
        const { snapshot, path: snapshotPath } = await exportSnapshot('undone-bass-edit');
        assert.equal(snapshot.revision, applied.revision + 1, 'undo advances the revision once');
        assert.deepEqual(snapshot.tracks, before.tracks, 'undo restores all five track documents');
        const cliSource = 'note("e1 ~ e1 ~").s("triangle").gain(0.35)';
        const staged = spawnSync(process.execPath, ['--import', 'tsx', 'tools/studio-cli.ts', 'code', 'patch', '--file', snapshotPath, '--input', '-'], {
            input: JSON.stringify({ trackId: 'bass', source: cliSource, baseRevision: snapshot.revision }),
            encoding: 'utf8',
        });
        assert.equal(staged.status, 0, staged.stderr);
        assert.equal(JSON.parse(staged.stdout).ok, true);
        const { root } = await send('DOM.getDocument');
        const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="Track drafts in Code"] input[type="file"]' });
        assert.ok(nodeId);
        await send('DOM.setFileInputFiles', { nodeId, files: [snapshotPath] });
        await waitFor(() => evaluate(`${codeDraft}?.value === ${JSON.stringify(cliSource)}`), 'CLI draft imported back into Code');
        await click(action('code', 'Discard'));
        if (process.env.AETHER_QA_PAIRING === '1') await checkLivePairing(codeDraft, action);
        await checkGardenAudio(bpm, action);
        await click(button('Hub'));
        await waitFor(() => evaluate(`Boolean(${input})`), 'Hub restored');
        const previousTurns = await evaluate('window.qaTurns.length');
        await typePrompt('plan a sixteen-bar transition from Deck B to Deck A');
        await waitFor(() => evaluate(`document.querySelector('[aria-label="Transition source deck"]')?.value === "B"
            && document.querySelector('[aria-label="Transition length in bars"]')?.value === "16"`), 'chat stages a DJ proposal');
        assert.equal(await evaluate('window.qaTurns.length'), previousTurns, 'the plan does not call an AI provider');
        assert.equal(await evaluate(`!!${button('Cancel transition')}`), false, 'chat action cannot schedule playback');
        await click(button('Hub'));
    }
    async function checkGardenAudio(bpm, action) {
        assert.equal(await evaluate('window.__strudelScheduler__?.started'), true);
        await click(button('Garden'));
        const gardenDraft = 'document.getElementById("studio-draft-garden")';
        const schedulerEntries = await evaluate('window.qaScheduled.length');
        await click(button('Prepare Garden patch'));
        const source = await waitFor(() => evaluate(`${gardenDraft}?.value`), 'Garden bass draft');
        assert.match(source, /note\("c2 ~ c2 ~ g1/);
        const applied = await evaluate(`${gardenDraft}.closest('section').querySelector('details pre').textContent`);
        assert.match(applied, /aether_rock_bass/);
        assert.equal(await evaluate('window.qaScheduled.length'), schedulerEntries, 'preparing a Garden patch schedules nothing');
        await click(action('garden', 'Audition next bar'));
        await waitFor(() => evaluate(`window.qaScheduled.length > ${schedulerEntries} && window.qaScheduled.at(-1)?.includes("studioDraftPattern(1)")`), 'Garden patch scheduled through the shared bass interpreter');
        const auditionEntries = await evaluate('window.qaScheduled.length');
        const metrics = await record('garden-bass-audition', bpm, ['bass']);
        assert.ok(metrics.bass.rmsDbfs > -60, 'Garden patch must reach the real Web Audio bass bus');
        const wav = await readFile(join(output, 'garden-bass-audition-bass.wav'));
        const frameBytes = wav.readUInt16LE(22) * 2;
        const sampleRate = wav.readUInt32LE(24);
        const blockSize = Math.floor(sampleRate / 4);
        const weights = Array.from({ length: blockSize }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (blockSize - 1)));
        function powerAt(hz) {
            const coefficient = 2 * Math.cos(2 * Math.PI * hz / sampleRate);
            let power = 0;
            for (let start = 44; start + blockSize * frameBytes <= wav.length; start += blockSize * frameBytes) {
                let previous = 0;
                let older = 0;
                for (let i = 0; i < blockSize; i++) {
                    const next = wav.readInt16LE(start + i * frameBytes) * weights[i] + coefficient * previous - older;
                    older = previous;
                    previous = next;
                }
                power += previous ** 2 + older ** 2 - coefficient * previous * older;
            }
            return power;
        }
        const [lowPeak] = Array.from({ length: 57 }, (_, index) => index + 44).map(hz => [hz, powerAt(hz)]).sort((a, b) => b[1] - a[1])[0];
        assert.ok(Math.min(Math.abs(lowPeak - 65.4), Math.abs(lowPeak - 49)) < 4, `Expected C2 or G1 in Garden bass, found ${lowPeak} Hz`);
        console.log(`Garden bass audition: strongest bass peak ${lowPeak} Hz.`);
        await click(action('garden', 'Return to original'));
        await waitFor(() => evaluate(`window.qaScheduled.length > ${auditionEntries} && ${action('garden', 'Audition next bar')} != null`), 'returning to the original bass after Garden audition');
        assert.equal(await evaluate(`${gardenDraft}.closest('section').querySelector('details pre').textContent`), applied, 'audition never overwrites the applied bass');
        await click(action('garden', 'Discard'));
        assert.equal(await evaluate('window.__strudelScheduler__?.started'), true, 'discard keeps playback running');
    }
    async function checkLivePairing(codeDraft, action) {
        const panel = `Array.from(document.querySelectorAll('summary')).find(item => item.textContent === 'Connect an IDE locally')`;
        await click(panel);
        await click(`Array.from(${panel}.parentElement.querySelectorAll('label')).find(item => item.textContent.includes('Allow the IDE to propose drafts')).querySelector('input')`);
        await click(`${panel}.parentElement.querySelector('button')`);
        const code = await waitFor(() => evaluate('document.querySelector(\'[aria-label="IDE pairing code"]\')?.textContent'), 'browser generated a local pairing code');
        const broker = 'http://127.0.0.1:43761';
        const redeem = () => fetch(`${broker}/v1/pair/redeem`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
        });
        const redeemed = await redeem();
        assert.equal(redeemed.status, 200);
        const { result: { sessionId, token } } = await redeemed.json();
        assert.equal((await redeem()).status, 401, 'pair code must be single-use');
        const call = (suffix, body) => fetch(`${broker}/v1/sessions/${sessionId}/${suffix}`, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const { result: snapshot } = await (await call('project')).json();
        const client = new Client({ name: 'local-browser-qa', version: '1.0.0' });
        const transport = new StdioClientTransport({
            command: process.execPath, args: ['--import', 'tsx', resolve('tools/studio-mcp.ts'), '--live-session', sessionId, '--write'],
            env: { STUDIO_PAIRING_TOKEN: token }, stderr: 'ignore',
        });
        try {
            await client.connect(transport);
            const { tools } = await client.listTools();
            assert.ok(tools.some(({ name }) => name === 'code_patch'));
            assert.ok(!tools.some(({ name }) => name === 'code_apply' || name.includes('play')));
            const live = await client.callTool({ name: 'code_read', arguments: { trackId: 'bass' } });
            assert.equal(live.structuredContent.result.source, snapshot.tracks.bass);
            const source = 'note("e1 b1 ~ e1").s("triangle").gain(0.3)';
            const requestId = 'browser-qa-bass';
            const proposed = await client.callTool({ name: 'code_patch', arguments: { requestId, trackId: 'bass', source, baseRevision: snapshot.revision } });
            assert.equal(proposed.structuredContent.result.status, 'pending');
            await waitFor(async () => {
                const result = await client.callTool({ name: 'paired_draft_status', arguments: { requestId } });
                return result.structuredContent.result?.status === 'staged';
            }, 'browser acknowledged local IDE draft');
            assert.equal(await evaluate(`${codeDraft}?.value`), source);
            assert.equal((await (await call('project')).json()).result.revision, snapshot.revision, 'an IDE draft must not auto-apply');
            await click(action('code', 'Discard'));
            const plan = await client.callTool({ name: 'garden_plan_patch', arguments: { trackId: 'bass', seed: 'subsoil', depth: 'gentle', branch: 0 } });
            assert.ok(plan.structuredContent.result.browserApprovalRequired);
            const gardenRequest = 'browser-qa-garden';
            const garden = await client.callTool({ name: 'garden_propose_patch', arguments: { plan: plan.structuredContent.result.plan, baseRevision: snapshot.revision, requestId: gardenRequest } });
            assert.equal(garden.structuredContent.result.status, 'pending');
            await waitFor(async () => {
                const result = await client.callTool({ name: 'paired_draft_status', arguments: { requestId: gardenRequest } });
                return result.structuredContent.result?.status === 'staged';
            }, 'browser acknowledged the IDE Garden patch');
            assert.equal(await evaluate(`${codeDraft}?.value`), plan.structuredContent.result.source);
            const afterGarden = (await (await call('project')).json()).result;
            assert.equal(afterGarden.revision, snapshot.revision, 'a paired Garden draft must not auto-apply');
            assert.deepEqual(afterGarden.tracks, snapshot.tracks);
            await click(action('code', 'Discard'));
            await click(`Array.from(${panel}.parentElement.querySelectorAll('button')).find(item => item.textContent === 'Disconnect IDE')`);
            await waitFor(async () => (await call('project')).status === 401, 'revoked IDE token rejected');
            const denied = await client.callTool({ name: 'code_read', arguments: { trackId: 'bass' } });
            assert.equal(denied.isError, true);
        } finally {
            await client.close();
        }
        console.log('Loopback IDE pairing staged both a reviewable code draft and Garden patch, then revoked the client token.');
    }
    assert.equal((await submit('hi')).type, 'chat');
    if (process.env.AETHER_QA_FAST === '1') await evaluate('window.qaFailSample = true');
    const rock = await submit('rock');
    assert.equal(rock.type, 'update_tracks');
    assert.match(rock.tracks.drums, /aether_rock_/);
    assert.match(rock.tracks.bass, /aether_rock_bass/);
    assert.match(rock.tracks.melody, /aether_rock_guitar/);
    if (process.env.AETHER_QA_FAST === '1') {
        await waitFor(() => evaluate(`Array.from(document.querySelectorAll('[role="alert"]')).some(item => /samples could not load/.test(item.textContent))`), 'sample load error');
        await click(button('Retry audio'));
    }
    await waitFor(() => evaluate(`Boolean(window.qaScheduled.at(-1)?.includes('aether_rock_guitar'))`), 'rock scheduling');
    if (process.env.AETHER_QA_DRAFT_ONLY === '1') {
        await checkTrackDraft(rock.bpm);
        console.log(`Shared chat/Code draft audio verified. Capture: ${output}`);
        process.exitCode = 0;
    } else {
    const rockMetrics = await record('rock', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    const lastCodeContains = (expression) => evaluate(`Boolean(window.qaScheduled.at(-1)?.includes(${JSON.stringify(expression)}))`);
    await waitFor(() => evaluate(`Boolean(${button('Audition variation')})`), 'AI variation');
    assert.equal(await lastCodeContains('.postgain(0.1)'), false);
    await click(button('Audition variation'));
    await waitFor(() => lastCodeContains('.postgain(0.1)'), 'variation scheduling');
    await click(button('Revert'));
    await waitFor(async () => !await lastCodeContains('.postgain(0.1)'), 'preview scheduling');
    const edit = await submit('add a little distortion to the guitar');
    assert.equal(edit.type, 'update_tracks');
    assert.equal(edit.bpm, rock.bpm);
    assert.deepEqual(Object.values(edit.tracks), [null, null, null, null, null]);
    assert.deepEqual(Object.keys(edit.statePatch.tracks), ['melody']);
    assert.ok(edit.statePatch.tracks.melody.fx.distortion > 0);
    await waitFor(() => lastCodeContains('.distortvol('), 'guitar drive scheduling');
    const drivenMetrics = await record('rock-driven', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    assert.ok(Math.abs(drivenMetrics.melody.rmsDbfs - rockMetrics.melody.rmsDbfs) > 0.5, 'guitar drive must change the measured guitar stem');
    for (const role of ['drums', 'bass']) {
        assert.ok(Math.abs(drivenMetrics[role].rmsDbfs - rockMetrics[role].rmsDbfs) < 0.6, `guitar drive should preserve ${role} level`);
    }
    const bypass = await submit('bypass distortion on guitar');
    assert.equal(bypass.statePatch.tracks.melody.fx.distortion, 0);
    try {
        await waitFor(async () => !await lastCodeContains('.distortvol('), 'guitar bypass');
    } catch (error) {
        console.error('Guitar bypass diagnostics', await evaluate(`({
            code: window.qaScheduled.at(-1),
            alerts: Array.from(document.querySelectorAll('[role="alert"]'), item => item.textContent),
            bpm: window.__strudelScheduler__?.cps * 240,
        })`));
        throw error;
    }
    const electronic = await submit('make a dark electronic beat');
    assert.equal(electronic.type, 'update_tracks');
    await waitFor(() => lastCodeContains('.penv('), 'electronic kick scheduling');
    const electronicMetrics = await record('electronic', electronic.bpm, ['master', 'drums', 'bass', 'fx']);
    const muted = await submit('mute fx');
    assert.equal(muted.statePatch.tracks.fx.muted, true);
    await waitFor(async () => !await lastCodeContains('.orbit(15)'), 'FX stem mute');
    await delay(2200);
    const mutedLevel = await evaluate(`window.aetherAudioQA.report(0.4, ['fx']).then(result => result.fx.peakDbfs)`);
    assert.ok(mutedLevel < -65, `Muted FX peak ${mutedLevel} dBFS`);

    const delayFixture = { fx: 'note(m("a4 ~ ~ ~")).s("sine").att(0.001).decay(0.015).sustain(0).rel(0.01).gain(0.5).delay(0.6).delaytime(0.25).delayfeedback(0.34)' };
    await evaluate(`window.aetherAudioQA.playFixture(120, ${JSON.stringify(delayFixture)})`);
    await delay(2300);
    const delayHits = await evaluate(`(async () => {
        const { fx } = await window.aetherAudioQA.capture(4.2, ['fx']);
        const pcm = fx.channels[0];
        const hits = [];
        for (let i = 0; i < pcm.length; i++) {
            const seconds = i / fx.sampleRate;
            if (Math.abs(pcm[i]) > 0.009 && (!hits.length || seconds - hits.at(-1) > 0.1)) hits.push(seconds);
        }
        return hits;
    })()`);
    assert.ok(delayHits.some((hit, index) => Math.abs(hit - delayHits[index - 1] - 0.25) < 0.012), `Expected eighth-note repeat in ${delayHits}`);
    await evaluate(`window.aetherAudioQA.playFixture(${rock.bpm}, ${JSON.stringify(baselineRock)})`);
    const baselineRockMetrics = await record('baseline-rock', rock.bpm, ['master', 'drums', 'bass', 'melody']);
    await evaluate(`window.aetherAudioQA.playFixture(${electronic.bpm}, ${JSON.stringify(baselineElectronic)})`);
    const baselineElectronicMetrics = await record('baseline-electronic', electronic.bpm, ['master', 'drums']);
    const listeningRmsDbfs = {
        rock: await writeListeningPair('baseline-rock', 'rock', baselineRockMetrics.master, rockMetrics.master),
        electronic: await writeListeningPair('baseline-electronic', 'electronic', baselineElectronicMetrics.master, electronicMetrics.master),
    };
    await writeFile(join(output, 'measurements.json'), JSON.stringify({
        calibration, rock, rockMetrics, edit, drivenMetrics, electronic, electronicMetrics, mutedLevel, delayHits,
        baselineRockMetrics, baselineElectronicMetrics, listeningRmsDbfs,
    }, null, 2));
    console.log(`${bars}-bar studio captures saved to ${output}`);
    }
    }
} finally {
    if (joinedTransport || multiPatch || viewLinks) {
        if (browser.exitCode === null && browser.signalCode === null) {
            const stopped = new Promise(done => browser.once('exit', done));
            if (socket?.readyState === WebSocket.OPEN) {
                await requestBrowserClose?.().catch(() => {});
                await Promise.race([stopped, delay(2_000, undefined, { ref: false })]);
            }
            if (browser.exitCode === null && browser.signalCode === null) {
                browser.kill();
                await Promise.race([stopped, delay(2_000, undefined, { ref: false })]);
            }
        }
        socket?.close();
        if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith('aether-browser-')) {
            await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
        }
    } else {
        socket?.close();
        browser.kill();
    }
}
