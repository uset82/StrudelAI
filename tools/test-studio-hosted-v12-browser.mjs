// End-to-end Chromium acceptance for hosted v1.2 lanes (arrangement, ssnn, voice, mixer),
// multi-track drafts (C1b), rejection diagnostics, and revocation against the real Studio
// server (or --mock-diagnostics with NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN).
//
// Usage:
//   node --import tsx tools/test-studio-hosted-v12-browser.mjs http://127.0.0.1:3000 --transport=http
//   node --import tsx tools/test-studio-hosted-v12-browser.mjs http://127.0.0.1:3000 --transport=mcp
//   node --import tsx tools/test-studio-hosted-v12-browser.mjs http://127.0.0.1:3000 --transport=hosted-mcp
//   node --import tsx tools/test-studio-hosted-v12-browser.mjs http://127.0.0.1:3000 --mock-diagnostics http://127.0.0.1:43762
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.match(base.origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/, 'Use an exact 127.0.0.1 loopback HTTP origin.');
const modeArg = process.argv[3] ?? '--transport=http';
const mockDiagnostics = modeArg === '--mock-diagnostics';
const relayOrigin = mockDiagnostics ? (process.argv[4] ?? base.origin) : base.origin;
assert.match(relayOrigin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const transportKind = mockDiagnostics ? 'http' : modeArg.replace(/^--transport=/, '');
assert.ok(['http', 'mcp', 'hosted-mcp'].includes(transportKind), 'Transport must be http, mcp, or hosted-mcp.');

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const profile = await mkdtemp(join(tmpdir(), 'aether-v12-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=0',
    '--window-size=1440,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });

async function waitFor(label, check, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let lastErr;
    while (Date.now() < deadline) {
        try {
            const value = await check();
            if (value) return value;
        } catch (err) {
            lastErr = err;
        }
        await delay(120);
    }
    throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function createIdeAdapter(kind, origin) {
    if (kind === 'http') {
        const { StudioHostedHttpClient } = await import(pathToFileURL(resolve('tools/studio-hosted/http-client.mjs')).href);
        const client = new StudioHostedHttpClient({ baseUrl: origin, timeoutMs: 5000 });
        return {
            async redeem(code) {
                const res = await client.redeem(code);
                assert.equal('token' in res, false);
                return res;
            },
            project: () => client.getProject(),
            proposeDraft: (draft) => client.proposeDraft(draft),
            proposeLane: (lane, plan, requestId = randomUUID()) => client.proposeLane({ lane, plan, requestId }),
            proposeMulti: (baseRevision, edits, requestId = randomUUID()) => client.proposeMultiDraft({ baseRevision, edits, requestId }),
            proposeRange: (range) => client.proposeRangeDraft({ requestId: randomUUID(), ...range }),
            status: (requestId) => client.isApplied(requestId),
            rawRequest: (requestId) => client.getRequest(requestId),
            close: async () => {},
        };
    }

    const mcp = new Client({ name: `studio-v12-qa-${kind}`, version: '1.0.0' });
    const transport = kind === 'hosted-mcp'
        ? new StreamableHTTPClientTransport(new URL('/api/studio/v1/mcp', origin))
        : new StdioClientTransport({
            command: process.execPath,
            args: [resolve('tools/studio-hosted/mcp-server.mjs')],
            stderr: 'ignore',
            env: { STUDIO_HOSTED_BASE_URL: origin },
        });
    await mcp.connect(transport, { signal: AbortSignal.timeout(15_000) });

    const call = async (name, args = {}) => {
        const reply = await mcp.callTool({ name, arguments: args }, undefined, { signal: AbortSignal.timeout(10_000) });
        if (reply.isError) {
            const payload = reply.structuredContent ?? {};
            const err = new Error(payload?.error?.message ?? `MCP ${name} failed`);
            err.code = payload?.error?.code ?? 'mcp_error';
            if (payload?.error?.diagnostics) err.diagnostics = payload.error.diagnostics;
            throw err;
        }
        return reply.structuredContent;
    };

    return {
        async redeem(code) {
            const res = await call('hosted_pair_redeem', { code });
            assert.equal('token' in res, false);
            assert.deepEqual(Object.keys(res).sort(), ['expiresAt', 'scopes', 'sessionId']);
            return res;
        },
        project: () => call('hosted_project_read'),
        proposeDraft: (draft) => call('hosted_draft_propose', draft),
        proposeLane: (lane, plan, requestId = randomUUID()) => call('hosted_lane_propose', { lane, plan, requestId }),
        proposeMulti: (baseRevision, edits, requestId = randomUUID()) => call('hosted_multi_draft_propose', { baseRevision, edits, requestId }),
        proposeRange: (range) => call('hosted_range_draft_propose', { requestId: randomUUID(), ...range }),
        status: (requestId) => call('hosted_request_status', { requestId }),
        rawRequest: (requestId) => call('hosted_request_status', { requestId }),
        close: () => mcp.close().catch(() => {}),
    };
}

let socket;
let mockServer;
try {
    if (mockDiagnostics) {
        const { startMockStudioServer } = await import(pathToFileURL(resolve('tools/studio-hosted/mock-server.mjs')).href);
        mockServer = await startMockStudioServer({ port: Number(new URL(relayOrigin).port), origins: [base.origin] });
    }
    const port = await waitFor('DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    socket = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });

    let seq = 0;
    let modelCalls = 0;
    const ownerCalls = new Set();
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++seq;
        const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 15_000);
        pending.set(id, { done, fail, timeout });
        socket.send(JSON.stringify({ id, method, params }));
    });

    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Fetch.requestPaused') {
            const { requestId, request } = message.params;
            const url = new URL(request.url);
            const model = /^\/api\/(?:agent|complete)(?:\/|$)/.test(url.pathname);
            if (model) modelCalls++;
            const hostedRoute = /^\/api\/studio\/v1\//.test(url.pathname);
            const allowed = !model && (url.origin === base.origin || (url.origin === relayOrigin && hostedRoute));
            if (allowed && url.origin === relayOrigin && request.method === 'POST') {
                if (url.pathname === '/api/studio/v1/pair/start') ownerCalls.add('start');
                if (/^\/api\/studio\/v1\/owner\/[^/]+\/sync$/.test(url.pathname)) ownerCalls.add('sync');
                if (/^\/api\/studio\/v1\/owner\/[^/]+\/revoke$/.test(url.pathname)) ownerCalls.add('revoke');
            }
            void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
            return;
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

    const visible = (selector, cond = 'true') =>
        `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.getClientRects().length && (${cond}))`;
    const navButton = (label) => visible('nav[aria-label="Studio workspaces"] button', `el.textContent.trim() === ${JSON.stringify(label)}`);
    const button = (label) => visible('button', `!el.disabled && el.textContent.trim() === ${JSON.stringify(label)}`);
    const panel = 'document.querySelector("[data-studio-pairing-panel]")';
    const panelSummary = 'document.querySelector("[data-studio-pairing-panel] > summary")';

    async function click(locator, label) {
        const point = await waitFor(label, () => read(`(() => {
            const node = ${locator};
            if (!node || node.disabled || !node.getClientRects().length) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const rect = node.getBoundingClientRect();
            for (const fraction of [0.5, 0.3, 0.7]) {
                const x = rect.left + rect.width * fraction, y = rect.top + rect.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (hit === node || node.contains(hit)) return { x, y };
            }
            if (node.matches('button,summary')) {
                node.focus({ preventScroll: true });
                if (document.activeElement === node) return { keyboard: true };
            }
            return null;
        })()`));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
        }
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    }

    await send('Page.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
            const guards = { ssnnWorkers: 0, mic: 0, resumes: 0 };
            const NativeWorker = window.Worker;
            const nativePost = NativeWorker.prototype.postMessage;
            window.Worker = new Proxy(NativeWorker, {
                construct(target, args) {
                    const worker = Reflect.construct(target, args);
                    let counted = /ssnn[._-]worker/i.test(String(args[0]));
                    if (counted) guards.ssnnWorkers++;
                    worker.postMessage = function(message, ...rest) {
                        if (!counted && message?.type === 'INIT' && typeof message.data?.state?.isEnabled === 'boolean') {
                            counted = true;
                            guards.ssnnWorkers++;
                        }
                        return nativePost.call(this, message, ...rest);
                    };
                    return worker;
                },
            });
            if (navigator.mediaDevices?.getUserMedia) {
                const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                navigator.mediaDevices.getUserMedia = function(...args) { guards.mic++; return orig(...args); };
            }
            const origResume = AudioContext.prototype.resume;
            AudioContext.prototype.resume = function(...args) { guards.resumes++; return origResume.apply(this, args); };
            window.__qaV12Guards = () => ({ ...guards, started: Boolean(window.__strudelScheduler__?.started) });
        })()`,
    });

    const pageUrl = new URL('/', base);
    pageUrl.searchParams.set('room', `v12-qa-${process.pid}-${transportKind}`);
    await send('Page.navigate', { url: pageUrl.href });
    await waitFor('Studio loaded', () => read(`Boolean(${navButton('Code')})`), 60_000);
    await click(navButton('Code'), 'open Code workspace');
    await click(button('Channel rack'), 'open the rack for track draft review');
    await click(panelSummary, 'open pairing disclosure');

    async function startPairingWithLabels(labels) {
        for (const label of labels) {
            const box = `Array.from(${panel}.querySelectorAll('label')).find(el => el.textContent.includes(${JSON.stringify(label)}))?.querySelector('input[type="checkbox"]')`;
            const checked = await read(`(${box})?.checked`);
            if (!checked) await click(box, `check ${label}`);
        }
        await click(button('Create pairing code'), 'create pairing code');
        return waitFor('one-time pairing code', async () => {
            const code = await read(`${panel}?.querySelector('[aria-label="IDE pairing code"]')?.textContent?.trim()`);
            return typeof code === 'string' && /^[A-Za-z0-9_-]{24}$/.test(code) ? code : null;
        });
    }

    async function disconnectPairing() {
        await click(navButton('Code'), 'return to Code');
        if (!await read(`${panel}?.open`)) await click(panelSummary, 'reopen pairing panel');
        await click(button('Disconnect IDE'), 'disconnect IDE');
        await waitFor('revocation confirmed', () => read(`${panel}?.querySelector('[role="status"]')?.textContent?.includes('revoked') === true`));
    }

    const isRevokedError = (err) => transportKind === 'hosted-mcp'
        ? (err.code === 'unauthorized' || (err.code === 404 && /mcp_session_not_found/.test(err.message)))
        : err.code === 'unauthorized';

    if (mockDiagnostics) {
        const code = await startPairingWithLabels(['Allow the IDE to propose drafts']);
        const ide = await createIdeAdapter('http', relayOrigin);
        try {
            await ide.redeem(code);
            const snap = await ide.project();
            // 1. Single-track invalid source rejected by browser with 1-based clamped diagnostics.
            const badSingleId = 'diag-single-1';
            await ide.proposeDraft({
                requestId: badSingleId,
                trackId: 'bass',
                baseRevision: snap.revision,
                source: 'fetch("https://example.invalid")',
            });
            const singleReceipt = await waitFor('single-track browser diagnostic rejection', async () => {
                const r = await ide.rawRequest(badSingleId);
                return r.status === 'rejected' ? r : null;
            });
            assert.ok(Array.isArray(singleReceipt.diagnostics) && singleReceipt.diagnostics.length >= 1, 'Expected diagnostics on rejected single-track receipt');
            assert.ok(singleReceipt.diagnostics.every((d) => Number.isInteger(d.line) && d.line >= 1 && Number.isInteger(d.column) && d.column >= 1 && typeof d.message === 'string' && d.trackId === undefined));

            // 2. Multi-track invalid sources rejected by browser with per-track trackId diagnostics.
            const badMultiId = 'diag-multi-1';
            await ide.proposeMulti(snap.revision, [
                { trackId: 'bass', source: 'fetch("https://example.invalid")' },
                { trackId: 'drums', source: 'window.location = "https://example.invalid"' },
            ], badMultiId);
            const multiReceipt = await waitFor('multi-track browser diagnostic rejection', async () => {
                const r = await ide.rawRequest(badMultiId);
                return r.status === 'rejected' ? r : null;
            });
            assert.ok(Array.isArray(multiReceipt.diagnostics) && multiReceipt.diagnostics.length >= 2, 'Expected per-track diagnostics on rejected multi-track receipt');
            const tracksTagged = new Set(multiReceipt.diagnostics.map((d) => d.trackId));
            assert.ok(tracksTagged.has('bass') && tracksTagged.has('drums'), 'Multi-track diagnostics must tag failing trackId');

            // 3. Range draft invalid spliced source rejected by browser with trackId diagnostics.
            const badRangeId = 'diag-range-1';
            const bassNow = snap.tracks.bass;
            await ide.proposeRange({
                requestId: badRangeId,
                trackId: 'bass',
                baseRevision: snap.revision,
                start: 0,
                end: bassNow.length,
                expected: bassNow,
                replacement: 'fetch("https://example.invalid")',
            });
            const rangeReceipt = await waitFor('range draft browser diagnostic rejection', async () => {
                const r = await ide.rawRequest(badRangeId);
                return r.status === 'rejected' ? r : null;
            });
            assert.ok(Array.isArray(rangeReceipt.diagnostics) && rangeReceipt.diagnostics.length >= 1, 'Expected diagnostics on rejected range receipt');
            assert.ok(rangeReceipt.diagnostics.every((d) => d.trackId === 'bass' && Number.isInteger(d.line) && d.line >= 1 && Number.isInteger(d.column) && d.column >= 1 && typeof d.message === 'string'));
            assert.deepEqual(await read('window.__qaV12Guards()'), { ssnnWorkers: 0, mic: 0, resumes: 0, started: false });
        } finally {
            await disconnectPairing();
            await assert.rejects(() => ide.project(), isRevokedError);
            await ide.close();
        }
        console.log(JSON.stringify({ ok: true, mode: 'mock-diagnostics', singleDiagnostics: true, multiTrackDiagnostics: true, rangeDiagnostics: true, disconnect: 'confirmed' }));
    } else {
        // Phase A: unshared lanes return 409 <lane>_unavailable and omit lane snapshots.
        const unsharedCode = await startPairingWithLabels(['Allow the IDE to propose drafts']);
        const unsharedIde = await createIdeAdapter(transportKind, relayOrigin);
        try {
            await unsharedIde.redeem(unsharedCode);
            const snap = await unsharedIde.project();
            for (const lane of ['arrangement', 'ssnn', 'voice', 'mixer', 'dj']) {
                assert.equal(lane in snap, false, `Unshared ${lane} must be omitted from project snapshot`);
            }
            const samplePlans = {
                arrangement: { version: 1, baseRevision: 0, command: { type: 'add_marker', markerId: 'm1', name: 'M1', bar: 2 } },
                ssnn: { version: 1, baseRevision: 0, presetId: 2 },
                voice: { version: 1, baseRevision: 0, presetId: 'old_telephone' },
                mixer: { version: 1, baseRevision: 0, operations: [{ type: 'set_tempo', bpm: 128 }] },
                dj: { version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 } },
            };
            for (const [lane, plan] of Object.entries(samplePlans)) {
                await assert.rejects(
                    () => unsharedIde.proposeLane(lane, plan),
                    (err) => err.code === `${lane}_unavailable`,
                    `Expected ${lane}_unavailable when ${lane} is not shared`,
                );
            }
        } finally {
            await disconnectPairing();
            await assert.rejects(() => unsharedIde.project(), isRevokedError);
            await unsharedIde.close();
        }

        // Uncheck or verify opt-ins and enable the 4 non-DJ lanes + draft scope for Phase B.
        const sharedCode = await startPairingWithLabels([
            'Share arrangement lanes, clips and markers',
            'Share SSNN preset settings',
            'Share voice effect settings',
            'Share mixer settings',
            'Allow the IDE to propose drafts',
        ]);
        const ide = await createIdeAdapter(transportKind, relayOrigin);
        try {
            await ide.redeem(sharedCode);
            const initial = await ide.project();
            assert.ok(initial.arrangement && initial.ssnn && initial.voice && initial.mixer, 'All 4 shared lanes must appear in project snapshot');
            assert.equal('dj' in initial, false, 'DJ remains unshared when checkbox was left off');

            // 1. Server-side invalid_draft & range_conflict defense on real server (single, multi-track & range).
            await assert.rejects(
                () => ide.proposeDraft({ requestId: 'bad-srv-1', trackId: 'bass', baseRevision: initial.revision, source: 'fetch("https://example.invalid")' }),
                (err) => err.code === 'invalid_draft',
            );
            await assert.rejects(
                () => ide.proposeMulti(initial.revision, [
                    { trackId: 'bass', source: 'note("e2").s("triangle")' },
                    { trackId: 'drums', source: 'fetch("https://example.invalid")' },
                ], 'bad-srv-multi'),
                (err) => err.code === 'invalid_draft',
            );
            await assert.rejects(
                () => ide.proposeRange({
                    requestId: 'bad-srv-range-conflict',
                    trackId: 'bass',
                    baseRevision: initial.revision,
                    start: 0,
                    end: 0,
                    expected: 'NEVER_MATCHES',
                    replacement: 'note("e2").s("triangle")',
                }),
                (err) => err.code === 'range_conflict',
            );
            await assert.rejects(
                () => ide.proposeRange({
                    requestId: 'bad-srv-range-invalid',
                    trackId: 'bass',
                    baseRevision: initial.revision,
                    start: 0,
                    end: initial.tracks.bass.length,
                    expected: initial.tracks.bass,
                    replacement: 'fetch("https://example.invalid")',
                }),
                (err) => {
                    const diags = err.diagnostics ?? err.details?.diagnostics;
                    return err.code === 'invalid_draft' && Array.isArray(diags) && diags.length >= 1 && diags[0].trackId === 'bass';
                },
            );

            // 2. Arrange lane: propose -> staged -> Apply -> Undo.
            const arrReq = await ide.proposeLane('arrangement', {
                version: 1,
                baseRevision: initial.arrangement.revision,
                command: { type: 'add_marker', markerId: 'v12-marker', name: 'V12 Marker', bar: 4 },
            });
            assert.equal(arrReq.status, 'pending');
            await waitFor('arrangement draft staged', async () => (await ide.status(arrReq.requestId)).status === 'staged');
            assert.equal((await ide.project()).arrangement.revision, initial.arrangement.revision);
            await click(navButton('Arrange'), 'open Arrange');
            await click(button('Apply to arrangement'), 'apply arrangement draft');
            await waitFor('arrangement revision incremented', async () => {
                const p = await ide.project();
                return p.arrangement.revision === initial.arrangement.revision + 1
                    && p.arrangement.markers.some((m) => m.id === 'v12-marker');
            });
            await click(button('Undo arrangement edit'), 'undo arrangement draft');
            await waitFor('arrangement undone', async () => {
                const p = await ide.project();
                return p.arrangement.revision === initial.arrangement.revision + 2
                    && !p.arrangement.markers.some((m) => m.id === 'v12-marker');
            });

            // 3. SSNN lane: propose -> staged -> Apply -> Undo (zero Workers / mic).
            const ssnnBase = (await ide.project()).ssnn;
            const targetPresetId = ssnnBase.presetId === 3 ? 2 : 3;
            const ssnnReq = await ide.proposeLane('ssnn', {
                version: 1,
                baseRevision: ssnnBase.revision,
                presetId: targetPresetId,
            });
            assert.equal(ssnnReq.status, 'pending');
            await waitFor('SSNN draft staged', async () => (await ide.status(ssnnReq.requestId)).status === 'staged');
            assert.equal((await ide.project()).ssnn.revision, ssnnBase.revision);
            await click(navButton('SSNN'), 'open SSNN');
            await click(button('Apply SSNN preset'), 'apply SSNN preset');
            await waitFor('SSNN revision incremented', async () => {
                const p = await ide.project();
                return p.ssnn.revision === ssnnBase.revision + 1 && p.ssnn.presetId === targetPresetId;
            });
            await click(button('Undo SSNN preset'), 'undo SSNN preset');
            await waitFor('SSNN undone', async () => (await ide.project()).ssnn.presetId === ssnnBase.presetId);

            // 4. Voice lane: propose -> staged -> Apply -> Undo (no mic/TTS/uploads).
            const voiceBase = (await ide.project()).voice;
            const nextVoicePreset = voiceBase.presetId === 'old_telephone' ? 'warm_radio' : 'old_telephone';
            const voiceReq = await ide.proposeLane('voice', {
                version: 1,
                baseRevision: voiceBase.revision,
                presetId: nextVoicePreset,
            });
            assert.equal(voiceReq.status, 'pending');
            await waitFor('Voice draft staged', async () => (await ide.status(voiceReq.requestId)).status === 'staged');
            assert.equal((await ide.project()).voice.revision, voiceBase.revision);
            if (await read("Boolean(document.querySelector('nav[data-ssnn-menus]'))")) {
                await click(button('Window'), 'open SSNN Window menu');
                await click(visible('nav[data-ssnn-menus] [role="menuitem"]', "el.textContent.trim() === 'Voice'"), 'open Voice');
            } else await click(navButton('Voice'), 'open Voice');
            await click(button('Apply voice preset'), 'apply Voice preset');
            await waitFor('Voice revision incremented', async () => {
                const p = await ide.project();
                return p.voice.revision === voiceBase.revision + 1 && p.voice.presetId === nextVoicePreset;
            });
            await click(button('Undo voice preset'), 'undo Voice preset');
            await waitFor('Voice undone', async () => (await ide.project()).voice.presetId === voiceBase.presetId);

            // 5. Mixer lane: propose -> staged -> Apply -> Undo.
            await click(navButton('Code'), 'return to Code for Mixer and Multi-track review');
            await click(button('Channel rack'), 'open channel draft controls');
            const mixerBase = (await ide.project()).mixer;
            const nextBpm = mixerBase.bpm === 132 ? 126 : 132;
            const mixerReq = await ide.proposeLane('mixer', {
                version: 1,
                baseRevision: mixerBase.revision,
                operations: [{ type: 'set_tempo', bpm: nextBpm }, { type: 'set_scale', scale: 'D dorian' }],
            });
            assert.equal(mixerReq.status, 'pending');
            await waitFor('Mixer draft staged', async () => (await ide.status(mixerReq.requestId)).status === 'staged');
            assert.equal((await ide.project()).mixer.revision, mixerBase.revision);
            await click(button('Apply mixer draft'), 'apply Mixer draft');
            await waitFor('Mixer revision incremented', async () => {
                const p = await ide.project();
                return p.mixer.revision === mixerBase.revision + 1 && p.mixer.bpm === nextBpm && p.mixer.scale === 'D dorian';
            });
            await click(button('Undo mixer edit'), 'undo Mixer draft');
            await waitFor('Mixer undone', async () => (await ide.project()).mixer.bpm === mixerBase.bpm);

            // 6. Multi-track draft (C1b): propose 2 tracks -> staged (applied:false) -> Apply all tracks (applied:true, +1 rev) -> Undo (+1 rev, applied:false, 5 tracks restored).
            const beforeMulti = await ide.project();
            const multiEdits = [
                { trackId: 'drums', source: 's("bd hh bd sd")' },
                { trackId: 'bass', source: 'note("e2 ~ g2 b2").s("triangle")' },
            ];
            const multiReq = await ide.proposeMulti(beforeMulti.revision, multiEdits);
            assert.equal(multiReq.status, 'pending');
            const multiStaged = await waitFor('multi-track draft staged in browser', async () => {
                const s = await ide.status(multiReq.requestId);
                return s.status === 'staged' ? s : null;
            });
            assert.equal(multiStaged.applied, false);
            assert.equal(await read(`document.querySelectorAll('[aria-label="Track drafts in Code"] section[aria-label$=" comparison"]').length`), 2);
            const stillUnapplied = await ide.project();
            assert.equal(stillUnapplied.revision, beforeMulti.revision);
            assert.deepEqual(stillUnapplied.tracks, beforeMulti.tracks);

            await click(button('Apply all tracks'), 'apply multi-track draft');
            const multiApplied = await waitFor('multi-track draft applied', async () => {
                const s = await ide.status(multiReq.requestId);
                return s.applied === true ? s : null;
            });
            assert.equal(multiApplied.revision, beforeMulti.revision + 1);
            const afterApply = await ide.project();
            assert.equal(afterApply.revision, beforeMulti.revision + 1);
            assert.equal(afterApply.tracks.melody, beforeMulti.tracks.melody);
            assert.equal(afterApply.tracks.voice, beforeMulti.tracks.voice);
            assert.equal(afterApply.tracks.fx, beforeMulti.tracks.fx);

            const codeDrafts = 'document.querySelector(\'[aria-label="Track drafts in Code"]\')';
            await click(`Array.from(${codeDrafts}.querySelectorAll('button')).find(el => !el.disabled && el.textContent.trim() === 'Undo')`, 'undo multi-track draft');
            await waitFor('multi-track draft undone', async () => {
                const p = await ide.project();
                const s = await ide.status(multiReq.requestId);
                return p.revision === beforeMulti.revision + 2 && s.applied === false ? p : null;
            });
            assert.deepEqual((await ide.project()).tracks, beforeMulti.tracks);

            // 7. Hosted range draft (A4 + C12 + D9): ensure bass has notes (insert via range draft if empty),
            //    then replace only the last bass note via range draft -> staged (applied:false) -> Apply (applied:true, +1 rev)
            //    -> Undo (+1 rev, applied:false, exact track restored).
            let beforeRange = await ide.project();
            if (!beforeRange.tracks.bass.includes('e2')) {
                const seedSource = 'note("e2 e2 e2 e2").s("triangle")';
                const seedReq = await ide.proposeRange({
                    trackId: 'bass',
                    baseRevision: beforeRange.revision,
                    start: 0,
                    end: beforeRange.tracks.bass.length,
                    expected: beforeRange.tracks.bass,
                    replacement: seedSource,
                });
                assert.equal(seedReq.status, 'pending');
                await waitFor('seed range draft staged', async () => (await ide.status(seedReq.requestId)).status === 'staged');
                await click(button('Apply draft'), 'apply seed range draft');
                await waitFor('seed range draft applied', async () => (await ide.status(seedReq.requestId)).applied === true);
                beforeRange = await ide.project();
                assert.equal(beforeRange.tracks.bass, seedSource);
            }
            const lastE2 = beforeRange.tracks.bass.lastIndexOf('e2');
            assert.ok(lastE2 >= 0, 'expected e2 in bass track before range replacement');
            const expectedAfterRange = `${beforeRange.tracks.bass.slice(0, lastE2)}b1${beforeRange.tracks.bass.slice(lastE2 + 2)}`;
            const rangeReq = await ide.proposeRange({
                trackId: 'bass',
                baseRevision: beforeRange.revision,
                start: lastE2,
                end: lastE2 + 2,
                expected: 'e2',
                replacement: 'b1',
            });
            assert.equal(rangeReq.status, 'pending');
            const rangeStaged = await waitFor('range draft staged in browser', async () => {
                const s = await ide.status(rangeReq.requestId);
                return s.status === 'staged' ? s : null;
            });
            assert.equal(rangeStaged.applied, false);
            assert.equal(rangeStaged.kind, 'range');
            assert.equal(
                await read(`document.querySelector('[aria-label="Track drafts in Code"]')?.textContent?.includes(${JSON.stringify(`Replace characters [${lastE2}, ${lastE2 + 2}):`)}) === true`),
                true,
                'Code review panel must show the exact character range selection',
            );
            assert.equal(
                await read(`document.querySelector('#studio-draft-code')?.readOnly === true`),
                true,
                'Range draft textarea stays read-only during review',
            );
            const stillUnappliedRange = await ide.project();
            assert.equal(stillUnappliedRange.revision, beforeRange.revision);
            assert.deepEqual(stillUnappliedRange.tracks, beforeRange.tracks);

            await click(button('Apply draft'), 'apply hosted range draft');
            const rangeApplied = await waitFor('range draft applied', async () => {
                const s = await ide.status(rangeReq.requestId);
                return s.applied === true ? s : null;
            });
            assert.equal(rangeApplied.revision, beforeRange.revision + 1);
            const afterRangeApply = await ide.project();
            assert.equal(afterRangeApply.revision, beforeRange.revision + 1);
            assert.equal(afterRangeApply.tracks.bass, expectedAfterRange, 'range apply must preserve every untouched character byte-for-byte');
            assert.equal(afterRangeApply.tracks.drums, beforeRange.tracks.drums);
            assert.equal(afterRangeApply.tracks.melody, beforeRange.tracks.melody);
            assert.equal(afterRangeApply.tracks.voice, beforeRange.tracks.voice);
            assert.equal(afterRangeApply.tracks.fx, beforeRange.tracks.fx);

            await click(`Array.from(${codeDrafts}.querySelectorAll('button')).find(el => !el.disabled && el.textContent.trim() === 'Undo')`, 'undo hosted range draft');
            await waitFor('range draft undone', async () => {
                const p = await ide.project();
                const s = await ide.status(rangeReq.requestId);
                return p.revision === beforeRange.revision + 2 && s.applied === false ? p : null;
            });
            assert.deepEqual((await ide.project()).tracks, beforeRange.tracks);

            // Verify zero audio, zero SSNN workers, zero mic, zero model calls throughout.
            assert.deepEqual(await read('window.__qaV12Guards()'), { ssnnWorkers: 0, mic: 0, resumes: 0, started: false });
            assert.equal(modelCalls, 0);
        } finally {
            await disconnectPairing();
            await assert.rejects(() => ide.project(), isRevokedError);
            await ide.close();
        }
        await waitFor('same-origin owner calls observed', () => ['start', 'sync', 'revoke'].every((k) => ownerCalls.has(k)), 5000);
        console.log(JSON.stringify({
            ok: true,
            transport: transportKind,
            unsharedUnavailable: 'passed',
            lanes: { arrangement: 'passed', ssnn: 'passed', voice: 'passed', mixer: 'passed' },
            multiTrack: { stagedApplied: false, postApplyApplied: true, postUndoApplied: false, restoredAllFiveTracks: true },
            rangeDraft: { stagedApplied: false, postApplyApplied: true, postUndoApplied: false, byteExactSpliceAndUndo: true },
            guards: { ssnnWorkers: 0, mic: 0, resumes: 0, started: false, modelCalls: 0 },
            disconnect: 'confirmed',
        }));
    }
} finally {
    socket?.close();
    await mockServer?.stop().catch(() => {});
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise((done) => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('aether-v12-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
