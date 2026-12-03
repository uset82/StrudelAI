// Run against a fresh local Studio: node tools/test-studio-ssnn-browser.mjs http://127.0.0.1:3000
// Requires Node 22+ and Chromium/Edge; set AETHER_QA_BROWSER to override the browser executable.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'SSNN browser QA is loopback only.');
const relay = 'http://127.0.0.1:43761';
const testPairing = process.env.AETHER_QA_PAIRING === '1';
const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to the local Chromium executable.');
const profile = await mkdtemp(join(tmpdir(), 'aether-ssnn-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0',
    '--window-size=1400,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', (error) => { startupError = error; });

async function waitFor(label, check, timeout = 18000) {
    let cause;
    const deadline = Date.now() + timeout;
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
            const requestsModel = url.pathname === '/api/agent' || url.pathname === '/api/complete';
            if (requestsModel) modelRequests++;
            if (url.origin === base.origin && url.pathname === '/api/agent' && JSON.parse(request.postData ?? '{}').prompt === 'play the QA bass fixture') {
                void send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from(JSON.stringify({ type: 'update_tracks', bpm: 120, thought: 'Local test fixture',
                        tracks: { drums: 'silence', bass: 'note("c2 ~ c2 ~").s("sine").gain(0.15)', melody: 'silence', voice: 'silence', fx: 'silence' },
                        statePatch: { isPlaying: true, ssnn: { isEnabled: true, specListen: true, wetDry: 0.25 } },
                    })).toString('base64'),
                }).catch(() => {});
                return;
            }
            const permitted = (url.origin === base.origin && !requestsModel) || (testPairing && url.origin === relay);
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
    const visible = (selector, expression = 'true') => `Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .find(el => el.getClientRects().length && (${expression}))`;
    const textButton = (text) => visible('button', `el.textContent.trim() === ${JSON.stringify(text)}`);
    const aria = (name, tag = 'button') => visible(`${tag}[aria-label="${name}"]`);
    const panel = `Array.from(document.querySelectorAll('section')).find(el => el.getClientRects().length &&
        Array.from(el.querySelectorAll('h2,h3')).some(heading => heading.textContent.trim() === 'SSNN preset drafts'))`;
    const presetSelect = visible('select', `el.getAttribute('aria-label') === 'Factory SSNN preset' ||
        Array.from(el.labels ?? []).some(label => label.textContent.trim().startsWith('Factory SSNN preset'))`);
    const hasAction = (name) => read(`Boolean(${aria(name)})`);
    const liveStopped = () => read(`Boolean(document.querySelector('[data-studio-main-transport][data-studio-transport-armed="false"]')) &&
        !document.querySelector('[data-studio-main-transport="playing"]') && !window.__strudelScheduler__?.started`);
    const actionVisible = (locator) => read(`Boolean(${locator})`);
    async function click(locator, description) {
        const point = await waitFor(description, () => read(`(async () => {
            const node = ${locator};
            if (!node || !node.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const rect = node.getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        })()`));
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }
    const menuItem = (label) => visible('nav[data-ssnn-menus] [role="menuitem"]', `el.textContent.trim() === ${JSON.stringify(label)}`);
    async function openWorkspaceFromSsnn(label, description) {
        await click(await actionVisible(aria('Workspace menu')) ? aria('Workspace menu') : textButton('Window'), 'open SSNN workspace menu');
        await click(menuItem(label), description);
    }
    async function press(key, code) {
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
    }
    async function sendChat(prompt) {
        await click(aria('Chat command input', 'input'), 'visible chat command input');
        await send('Input.insertText', { text: prompt });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
    async function choosePreset(id) {
        // A select's picker is native and may not be rendered headless. Exercise
        // React's real change handler with the native DOM setter and input events.
        const selected = await read(`(() => {
            const select = ${presetSelect};
            if (!select || !Array.from(select.options).some(option => option.value === ${JSON.stringify(String(id))})) return false;
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(String(id))});
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return select.value === ${JSON.stringify(String(id))};
        })()`);
        assert.equal(selected, true, 'A labeled factory preset select must expose the requested option.');
    }
    const stats = () => read('window.qaSsnnReport()');
    async function idle(label) {
        await delay(300);
        const values = await stats();
        assert.equal(values.workers, 0, `${label}: no Worker is constructed`);
        assert.equal(values.mic.length, 0, `${label}: no microphone request`);
        assert.equal(values.neuralRecorders, 0, `${label}: no dedicated neural DSP recorder`);
        assert.equal(values.neuralContextStates.length, 0, `${label}: no SSNN audio context`);
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const calls = { mic: [], neuralRecorders: 0, limiters: [], workers: [] };
        const NativeWorker = window.Worker;
        const nativePost = NativeWorker.prototype.postMessage;
        const nativeTerminate = NativeWorker.prototype.terminate;
        window.Worker = new Proxy(NativeWorker, {
            construct(target, args) {
                const worker = Reflect.construct(target, args);
                const entry = { neural: /ssnn[._-]worker/i.test(String(args[0])), starts: 0, stops: 0, ticks: 0, terminated: false, presetName: null, enabled: null };
                calls.workers.push(entry);
                worker.addEventListener('message', ({ data }) => { if (data?.type === 'TICK') entry.ticks++; });
                worker.postMessage = function(message, ...rest) {
                    if (window.qaHoldGeneMatch && message?.samples instanceof Float32Array) return;
                    if (message?.type === 'INIT' && typeof message.data?.state?.isEnabled === 'boolean') {
                        entry.neural = true;
                        entry.presetName = message.data.state.presetName;
                        entry.enabled = message.data.state.isEnabled;
                    }
                    if (message?.type === 'START') entry.starts++;
                    if (message?.type === 'STOP') entry.stops++;
                    return nativePost.call(this, message, ...rest);
                };
                worker.terminate = function() {
                    entry.terminated = true;
                    return nativeTerminate.call(this);
                };
                return worker;
            },
        });
        if (navigator.mediaDevices) {
            Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: (constraints) => {
                calls.mic.push({ audio: !!constraints?.audio, video: !!constraints?.video });
                return Promise.reject(new DOMException('Test microphone denied', 'NotAllowedError'));
            }, configurable: true });
        }
        const nativeRecorder = AudioContext.prototype.createScriptProcessor;
        AudioContext.prototype.createScriptProcessor = function(...args) {
            if (args[0] === 2048 && args[1] === 1 && args[2] === 1) {
                calls.neuralRecorders++;
            }
            return nativeRecorder.apply(this, args);
        };
        const nativeCompressor = AudioContext.prototype.createDynamicsCompressor;
        AudioContext.prototype.createDynamicsCompressor = function() {
            const node = nativeCompressor.call(this);
            calls.limiters.push(node);
            return node;
        };
        window.qaSsnnReport = () => ({
            mic: calls.mic, neuralRecorders: calls.neuralRecorders, workers: calls.workers.filter(entry => entry.neural).length,
            neuralContextStates: [...new Set(calls.limiters.filter(node =>
                node.threshold.value === -12 && node.knee.value === 18 && node.ratio.value === 8
            ).map(node => node.context))].map(context => context.state),
            micInstrumented: typeof navigator.mediaDevices?.getUserMedia === 'function',
            active: calls.workers.filter(entry => entry.neural && entry.starts > 0 && !entry.terminated),
            entries: calls.workers.filter(entry => entry.neural),
        });
    })()` });
    const page = new URL('/', base);
    page.searchParams.set('room', `ssnn-lifecycle-qa-${process.pid}`);
    const navigation = await send('Page.navigate', { url: page.href });
    assert.equal(navigation.errorText, undefined);
    await click(textButton('Code'), 'Code tab');
    assert.ok((await stats()).micInstrumented, 'The localhost browser must expose observable microphone access.');
    await idle('opening Code');
    await sendChat('/ssnn {"presetId":2}');
    await waitFor('local assistant stages the SSNN preset', () => read(`/SSNN.{0,40}(draft|preset).{0,100}(review|PulsesNPercs)|PulsesNPercs.{0,100}(review|draft)/i.test(document.body.innerText)`));
    assert.equal(await actionVisible(panel), false, 'Chat must not move to the SSNN view.');
    assert.equal(modelRequests, 0, 'The typed /ssnn command is handled locally.');
    await idle('drafting a preset from chat');

    await click(aria('Project browser'), 'collapse the desktop Project Browser before entering SSNN');
    assert.equal(await read(`(${aria('Project browser')}).getAttribute('aria-pressed')`), 'false');
    await click(textButton('SSNN'), 'SSNN tab');
    await waitFor('SSNN preset drafts workspace', () => actionVisible(panel));
    const activePreset = () => read(`(${panel})?.querySelector('span strong')?.textContent`);
    const initialPreset = await activePreset();
    assert.ok(initialPreset && initialPreset !== 'PulsesNPercs', 'A fresh workspace begins with a different preset.');
    const apply = textButton('Apply SSNN preset');
    const discard = visible('button', `/^Discard (?:SSNN|preset)/i.test(el.textContent.trim())`);
    await waitFor('chat draft available for review', () => actionVisible(apply));
    await idle('opening SSNN');
    const spikeCanvas = 'document.querySelector(".ssnn-monitor canvas")';
    await waitFor('idle spike matrix has dark olive cells', () => read(`Array.from(${spikeCanvas}.getContext('2d').getImageData(2,2,1,1).data).join(',') === '24,35,29,255'`));
    assert.equal(await actionVisible(aria('Project browser')), false, 'SSNN hides the Project Browser button');
    assert.equal(await read('Boolean(document.querySelector(".wb-browser"))'), false);
    await press('F8', 119);
    assert.equal(await read('Boolean(document.querySelector(".wb-browser, .wb-drawer-browser"))'), false, 'F8 must not open a Project Browser in SSNN');
    await read(`(${textButton('File')}).focus()`);
    await press('ArrowDown', 40);
    await waitFor('File menu focuses its first item', () => read(`document.activeElement === (${menuItem('Open session…')})`));
    await press('End', 35);
    assert.equal(await read(`document.activeElement === (${menuItem('Save SSNN preset')})`), true);
    await press('Escape', 27);
    assert.equal(await read(`document.activeElement === (${textButton('File')})`), true, 'Escape returns focus to the File button');
    assert.equal(await actionVisible(menuItem('Save SSNN preset')), false);
    for (const [width,height] of [[1440,900],[1280,720],[390,844]]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
        await waitFor('primary SSNN activity canvas at ' + width, () => read(`(() => {
            const rect = css => document.querySelector(css).getBoundingClientRect();
            const plot = rect('.ssnn-monitor'), input = rect('.ssnn-controls'), synth = rect('.ssnn-engines');
            return ${width} < 768 ? plot.top < input.top && plot.top < synth.top
                : plot.width > input.width && plot.width > synth.width;
        })()`));
        assert.equal(await actionVisible(aria('Workspace menu')), width < 768);
        if (width < 768) {
            assert.equal(await actionVisible(textButton('File')), false, 'Phone consolidates the three top menus');
            assert.equal(await read('document.documentElement.scrollWidth <= innerWidth'), true);
            assert.equal(await read(`(() => {
                const { width, height } = (${aria('Workspace menu')}).getBoundingClientRect();
                return width >= 44 && height >= 44;
            })()`), true, 'Compact menu is a 44px touch target');
            await click(aria('Workspace menu'), 'open compact File, Edit and Window menu');
            assert.ok(await actionVisible(menuItem('Save session')));
            assert.ok(await actionVisible(menuItem('Duplicate preset')));
            assert.ok(await actionVisible(menuItem('Living Neural Network')));
            await press('Escape', 27);
            assert.equal(await read(`document.activeElement === (${aria('Workspace menu')})`), true);
        }
    }
    await send('Emulation.clearDeviceMetricsOverride');
    await click(discard, 'discard the chat draft');
    await waitFor('chat draft discarded', async () => !await actionVisible(apply));
    await choosePreset(2);
    await click(textButton('Preview SSNN preset'), 'preview factory preset 2');
    await waitFor('factory preset preview shows its name', () => read(`(${panel})?.innerText.includes('PulsesNPercs') && Boolean(${apply})`));
    assert.equal(await activePreset(), initialPreset, 'Preview does not apply the selected preset.');
    await idle('previewing the factory preset');
    assert.ok(await hasAction('Run SSNN'));
    await click(apply, 'apply the SSNN draft while stopped');
    await waitFor('factory preset applied', async () => !await actionVisible(apply) && await activePreset() === 'PulsesNPercs' && await hasAction('Run SSNN'));
    await idle('applying the preset while stopped');
    const undo = textButton('Undo SSNN preset');
    if (await actionVisible(undo)) {
        await click(undo, 'undo the SSNN settings change');
        await waitFor('previous preset restored', async () => await activePreset() === initialPreset);
        await idle('undoing the preset while stopped');
        await click(textButton('Preview SSNN preset'), 'preview again for the playback test');
        await click(apply, 'reapply the SSNN preset');
        await waitFor('factory preset again ready', async () => await activePreset() === 'PulsesNPercs');
    }

    if (testPairing) {
        await openWorkspaceFromSsnn('Code', 'open Code for local pairing');
        const pairingMenu = aria('Studio IDE pairing and mixer drafts', 'summary');
        if (await actionVisible(pairingMenu)) await click(pairingMenu, 'open IDE tools');
        await click(visible('summary', 'el.textContent.trim() === "Connect an IDE locally"'), 'open pairing consent');
        const checkbox = (label) => visible('input[type="checkbox"]', `el.labels?.[0]?.textContent.includes(${JSON.stringify(label)})`);
        await click(checkbox('Share SSNN preset settings'), 'opt in to sharing SSNN settings');
        await click(checkbox('Allow the IDE to propose drafts'), 'allow proposals');
        await click(textButton('Create pairing code'), 'create the one-time code');
        const code = await waitFor('one-time pairing code available', () => read(`(${aria('IDE pairing code', 'output')})?.textContent`));
        const redeemed = await fetch(`${relay}/v1/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
        assert.equal(redeemed.status, 200);
        const { result: { sessionId, token } } = await redeemed.json();
        const call = (endpoint, body) => fetch(`${relay}/v1/sessions/${sessionId}/${endpoint}`, {
            method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(4000),
        });
        const before = (await (await call('project')).json()).result.ssnn;
        assert.equal(before.name, 'PulsesNPercs');
        assert.ok(!('isEnabled' in before) && !('specListen' in before));
        const requestId = 'preset-qa';
        const write = await call('ssnn-drafts', { requestId, plan: { version: 1, baseRevision: before.revision, presetId: 3 } });
        assert.equal((await write.json()).result.status, 'pending');
        await waitFor('paired preset staged', async () => (await (await call(`requests/${requestId}`)).json()).result.status === 'staged');
        await click(textButton('SSNN'), 'review externally staged preset');
        assert.equal(await activePreset(), 'PulsesNPercs');
        assert.deepEqual((await (await call('project')).json()).result.ssnn, before);
        await idle('a proposal from a paired client');
        await click(apply, 'browser applies the paired preset locally');
        await waitFor('new preset revision is readable', async () => {
            const snapshot = (await (await call('project')).json()).result.ssnn;
            return snapshot.name === 'LM12' && snapshot.revision === before.revision + 1;
        });
        await idle('paired preset after local application');
        await click(undo, 'restore PulsesNPercs for audio tests');
        await waitFor('restored PulsesNPercs', async () => await activePreset() === 'PulsesNPercs');
        await click(textButton('Match sound'), 'open the browser-owned reference picker');
        await send('DOM.enable');
        const { root } = await send('DOM.getDocument');
        const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="Reference audio file"]' });
        assert.ok(nodeId, 'The browser owns the reference picker.');
        await send('DOM.setFileInputFiles', { nodeId, files: [resolve('public/audio/ssnn/kalimba-a4.wav')] });
        await waitFor('reference decoded locally', () => actionVisible(textButton('Replace audio')));
        await click(aria('Close sound match'), 'return to the review panel');
        const mcp = new Client({ name: 'ssnn-gene-browser-qa', version: '1' });
        await mcp.connect(new StdioClientTransport({
            command: process.execPath, args: ['--import', 'tsx', 'tools/studio-mcp.ts', '--live-session', sessionId, '--write'],
            env: { ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => typeof value === 'string')), STUDIO_PAIRING_TOKEN: token },
        }));
        try {
            const inspect = async () => (await mcp.callTool({ name: 'ssnn_inspect', arguments: {} })).structuredContent?.result?.ssnn;
            assert.ok((await mcp.listTools()).tools.some(tool => tool.name === 'ssnn_list_genes'));
            const ready = await waitFor('browser published an opaque reference ID', async () => {
                const settings = await inspect();
                return settings?.match?.status === 'ready' && settings;
            });
            const propose = async (id, operation, revision = ready.revision) =>
                (await mcp.callTool({ name: 'ssnn_propose_preset', arguments: {
                    requestId: id, plan: { version: 2, baseRevision: revision, operation },
                } })).structuredContent;
            const referenceId = ready.match.referenceId;
            assert.ok(referenceId && !JSON.stringify(ready.match).includes('kalimba'));
            const cli = await promisify(execFile)(process.execPath, [
                '--import', 'tsx', 'tools/studio-cli.ts', 'call', 'ssnn_inspect', '--live-session', sessionId,
            ], { env: { ...process.env, STUDIO_PAIRING_TOKEN: token }, windowsHide: true });
            assert.equal(JSON.parse(cli.stdout).result.ssnn.match.referenceId, referenceId);
            await read('window.qaHoldGeneMatch = true');
            assert.equal((await propose('gene-match-hold-qa', { kind: 'match-start', referenceId })).ok, true);
            await click(textButton('Start proposed match'), 'start a held search to verify IDE cancellation');
            await waitFor('IDE sees browser search running', async () => (await inspect())?.match.status === 'running');
            assert.equal((await propose('gene-match-cancel-qa', { kind: 'match-cancel', referenceId })).ok, true);
            await click(aria('Close sound match'), 'return to the draft review without interrupting the running search');
            await click(textButton('Cancel current match'), 'confirm the IDE cancellation proposal locally');
            await waitFor('IDE sees the cancelled search', async () => (await inspect())?.match.status === 'cancelled');
            await read('window.qaHoldGeneMatch = false');
            assert.equal((await propose('gene-match-start-qa', { kind: 'match-start', referenceId })).ok, true);
            await waitFor('IDE match awaits browser review', () => actionVisible(textButton('Start proposed match')));
            assert.equal((await inspect()).match.status, 'cancelled');
            await click(textButton('Start proposed match'), 'start the match from explicit browser review');
            const fitted = await waitFor('IDE reads browser match candidates', async () => {
                const settings = await inspect();
                return settings?.match?.status === 'complete' && settings;
            }, 30000);
            assert.ok(fitted.match.candidates.length > 0);
            await click(aria('Close sound match'), 'close the matcher to review an IDE patch');
            const operation = { kind: 'use-candidate', referenceId, column: 2, candidateId: fitted.match.candidates[0].id };
            assert.equal((await propose('gene-match-use-qa', operation, fitted.revision)).ok, true);
            await click(textButton('Listen to gene patch'), 'explicitly audition the IDE patch');
            await click(apply, 'apply the matched sound into column two');
            const edited = await waitFor('column has the applied candidate', async () => {
                const settings = await inspect();
                return settings?.columns[1].genePatch?.version === 1 && settings;
            });
            assert.equal((await propose('gene-match-stale-qa', { kind: 'edit-genes', column: 2, changes: { fm: 0.3 } }, fitted.revision)).ok, false);
            assert.equal((await propose('gene-edit-qa', { kind: 'edit-genes', column: 2, changes: { fm: 0.37 } }, edited.revision)).ok, true);
            await click(apply, 'apply the named gene change');
            await waitFor('named gene edit was applied', async () => (await inspect())?.columns[1].genePatch?.genes.fm === 0.37);
            await click(undo, 'restore the preset after the matched patch');
            await waitFor('gene edit undo sync', async () => (await inspect())?.columns[1].genePatch?.genes.fm === edited.columns[1].genePatch.genes.fm);
            await choosePreset(2);
            await click(textButton('Preview SSNN preset'), 'prepare the original factory settings again');
            await click(apply, 'restore the factory settings for the audio tests');
        } finally {
            await mcp.close();
        }
        await openWorkspaceFromSsnn('Code', 'return to pairing controls');
        if (!await actionVisible(textButton('Disconnect IDE')) && await actionVisible(pairingMenu)) {
            await click(pairingMenu, 'reopen IDE tools');
        }
        await click(textButton('Disconnect IDE'), 'revoke the paired client');
        await waitFor('revocation denies the client', async () => (await call('project')).status === 401);
        await click(textButton('SSNN'), 'return to SSNN');
        console.log('SSNN pairing passed: opted-in settings only, staged proposal, local Apply, and revocation.');
    }

    assert.ok(await liveStopped(), 'The Studio transport stays stopped throughout preset review.');
    await click(aria('Run SSNN'), 'explicitly start the SSNN');
    const running = await waitFor('native SSNN worker emits real TICK messages', async () => {
        const report = await stats();
        return report.active.some(({ ticks }) => ticks > 0) && report;
    }, 30000);
    assert.equal(running.active.length, 1);
    assert.equal(running.active[0].presetName, 'PulsesNPercs', 'The worker should initialize with the applied preset.');
    assert.equal(running.active[0].enabled, true);
    assert.equal(running.neuralRecorders, 0, 'Autonomous playback does not record its own output.');
    assert.deepEqual(running.neuralContextStates, ['running']);
    assert.equal(running.mic.length, 0, 'Starting SSNN does not give microphone consent.');
    assert.ok(await liveStopped(), 'Run SSNN works without starting the main transport.');

    const masterGain = () => read("document.querySelector('[aria-label=\"Main gain\"]').value");
    const masterLevel = () => read("parseFloat(document.querySelector('.ssnn-master-strip .ssnn-strip-meter span').style.transform.slice(7))");
    const unmutedGain = await masterGain();
    await waitFor('measured sound reaches the SSNN output', async () => await masterLevel() > 0.25);
    await click(textButton('Mute'), 'mute only the SSNN output');
    await waitFor('muting makes the SSNN output silent', async () => await masterLevel() === 0);
    assert.equal(await masterGain(), unmutedGain, 'Muting must preserve the patch gain.');
    assert.ok(await hasAction('Stop SSNN'), 'Muting must leave the synth running.');
    await click(textButton('Mute'), 'restore the SSNN output');
    await waitFor('unmuting restores the measured output', async () => await masterLevel() > 0.25);

    const engineRoutes = () => read(`Array.from(document.querySelectorAll('.ssnn-strip-routing select'), node => node.value)`);
    const columnGain = () => read(`document.querySelector('[aria-label="Column 2 gain"]').value`);
    const beforeRoutes = await engineRoutes();
    const beforeGain = await columnGain();
    await click(aria('Route to column 2'), 'select the second mixer column');
    const switchedEngine = beforeRoutes[1] === 'fm' ? 'modal' : 'fm';
    const switchedEngineLabel = switchedEngine === 'fm' ? 'FM' : 'Modal';
    await click(textButton(switchedEngineLabel), 'switch the running column from the DSP router');
    assert.deepEqual(await engineRoutes(), beforeRoutes.map((engine, index) => index === 1 ? switchedEngine : engine));
    assert.equal(await columnGain(), beforeGain, 'Switching engine must preserve the column fader.');
    assert.ok(await hasAction('Stop SSNN'), 'Switching engines must leave SSNN running.');
    const columnLevel = () => read(`parseFloat(document.querySelectorAll('.ssnn-channel-strip .ssnn-strip-meter span')[1].style.transform.slice(7))`);
    await waitFor('new engine reaches the selected column meter', async () => await columnLevel() > 0.05);
    await read(`(() => {
        const fader = document.querySelector('[aria-label="Column 2 gain"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(fader, '0');
        fader.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor('moving the fader to zero quiets the selected column', async () => Number(await columnGain()) === 0 && await columnLevel() === 0);

    await click(aria('Stop SSNN'), 'stop SSNN without stopping the transport');
    await waitFor('worker terminated and its DSP context became idle', async () => {
        const report = await stats();
        return report.active.length === 0 && report.entries.some(({ terminated, stops }) => terminated && stops > 0)
            && report.neuralContextStates.every(state => state === 'suspended' || state === 'closed');
    });
    assert.ok(await liveStopped(), 'Stopping standalone SSNN must leave the main transport stopped.');
    assert.ok(await hasAction('Run SSNN'));
    assert.equal((await stats()).mic.length, 0);

    if (process.env.AETHER_QA_SSNN_DENIED_MIC === '1') {
        await click(aria('Run SSNN'), 'explicitly restart the neural worker');
        await waitFor('worker restarted', async () => (await stats()).active.length === 1);
        await click(textButton('SpecListen'), 'explicitly attempt spectral microphone analysis');
        await waitFor('explicit SpecListen requests microphone', async () => (await stats()).mic.length >= 1);
        assert.deepEqual((await stats()).mic[0], { audio: true, video: false });
        await waitFor('microphone denial turns off the local listener without stopping SSNN', () => read(`(${textButton('SpecListen')})?.getAttribute('aria-pressed') === 'false' && document.body.innerText.includes('Microphone unavailable')`));
        assert.equal((await stats()).mic.length, 1, 'denied microphone access is not retried automatically');
        assert.ok(await hasAction('Stop SSNN'), 'microphone denial does not stop autonomous SSNN');
        await click(aria('Stop SSNN'), 'stop after denied microphone permission');
        await waitFor('denied permission leaves no live worker after stop', async () => (await stats()).active.length === 0);
    }
    const stopped = await stats();
    await openWorkspaceFromSsnn('Code', 'open Code for the local playback fixture');
    assert.equal(await read(`(${aria('Project browser')}).getAttribute('aria-pressed')`), 'false', 'SSNN leaves the desktop Project Browser preference intact');
    const unlock = textButton('START AUDIO');
    if (await actionVisible(unlock)) {
        await click(unlock, 'unlock Studio audio');
        await waitFor('Studio audio ready', async () => !await actionVisible(unlock), 30000);
    }
    await sendChat('play the QA bass fixture');
    try {
        await waitFor('main transport plays a local bass track while SSNN is off', () => read('window.__strudelScheduler__?.started && Boolean(window.getStudioOrbitOutput?.(12))'), 12000);
    } catch (error) {
        console.error('Local playback fixture status:', { modelRequests, ...await read(`({
            alerts: Array.from(document.querySelectorAll('[role="alert"]')).filter(el => el.getClientRects().length).map(el => el.textContent),
            notes: document.body.innerText.split('\n').filter(line => /QA bass fixture|not turn on|Initialization|Controls updated|Preparing audio|Agent|Error:/.test(line)).slice(-14),
            hasScheduler: Boolean(window.__strudelScheduler__),
        })`) });
        throw error;
    }
    assert.equal(modelRequests, 1, 'Only the intercepted, local fixture used the model route.');
    const mainOnly = await stats();
    assert.equal(mainOnly.workers, stopped.workers, 'Main playback alone does not construct an SSNN worker.');
    assert.equal(mainOnly.neuralRecorders, stopped.neuralRecorders, 'Main playback alone does not construct an SSNN audio graph.');
    assert.equal(mainOnly.mic.length, stopped.mic.length, 'Incoming settings cannot turn on listening.');
    await click(textButton('SSNN'), 'open SSNN while Studio playback runs');
    assert.ok(await hasAction('Run SSNN'), 'Opening SSNN after a server settings update does not start it.');
    await click(aria('Run SSNN'), 'start SSNN alongside main playback');
    await waitFor('SSNN parallel worker running', async () => (await stats()).active.length === 1);
    await openWorkspaceFromSsnn('Code', 'leave SSNN');
    await waitFor('leaving SSNN releases the worker and closes the context', async () => {
        const report = await stats();
        return report.active.length === 0 && report.neuralContextStates.every(state => state === 'closed');
    });
    assert.ok(await read('window.__strudelScheduler__?.started'), 'Leaving SSNN does not stop the Studio scheduler.');
    await click(textButton('SSNN'), 'reopen SSNN');
    assert.ok(await hasAction('Run SSNN'), 'Reopening the tab does not restart SSNN.');
    assert.equal(await activePreset(), 'PulsesNPercs');
    console.log('SSNN browser QA passed: local preset drafts, idle DSP/mic, explicit worker startup and teardown, independent transport.');
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-ssnn-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
