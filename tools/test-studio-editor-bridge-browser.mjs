// node tools/test-studio-editor-bridge-browser.mjs http://127.0.0.1:3163 [--mobile]
// Requires the pairing broker on 127.0.0.1:43761 for this exact app origin.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright-core';

const mobile = process.argv.includes('--mobile');
const base = new URL(process.argv.slice(2).find(arg => arg !== '--mobile') ?? 'http://127.0.0.1:3163');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)
    && !base.username && !base.password && base.pathname === '/' && !base.search && !base.hash,
    'Use a local HTTP Studio origin.');
const root = fileURLToPath(new URL('../', import.meta.url));
const browserExecutable = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32' ? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync) : undefined);
const screenshotDir = process.env.AETHER_EDITOR_BRIDGE_QA_OUT;
const editorSelector = 'textarea[aria-label="Strudel code editor"]';
const room = 'qa-editor-bridge-' + process.pid;
const pageUrl = new URL('/', base.origin);
pageUrl.searchParams.set('room', room);
pageUrl.hash = 'studio=code';

const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
        resolve(root, 'node_modules/tsx/dist/cli.mjs'),
        '--tsconfig', resolve(root, 'tsconfig.json'),
        resolve(root, 'tools/studio-mcp.ts'), '--pairing',
    ],
    stderr: 'ignore',
});
const client = new Client({ name: 'studio-editor-bridge-browser-qa', version: '1.0.0' });

async function call(name, args = {}, timeout = 15_000) {
    const { structuredContent } = await client.callTool(
        { name, arguments: args }, undefined, { signal: AbortSignal.timeout(timeout) },
    );
    assert.ok(structuredContent, name + ' returned structured content');
    return structuredContent;
}

function errorCode(reply) {
    const code = reply.error?.code;
    return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : 'unexpected_reply';
}

async function ok(name, args) {
    const reply = await call(name, args);
    assert.ok(reply.ok, name + ' failed with ' + errorCode(reply));
    return reply.result;
}

async function rejects(name, args, code) {
    const reply = await call(name, args);
    assert.equal(reply.ok, false, name + ' should fail with ' + code);
    assert.equal(errorCode(reply), code, name + ' returned the wrong error');
    return reply.error;
}

async function waitFor(label, read, timeout = 10_000, pollMs = 150) {
    const deadline = performance.now() + timeout;
    do {
        const matched = await read();
        if (matched) return matched;
        await delay(pollMs);
    } while (performance.now() < deadline);
    assert.fail('Timed out waiting for ' + label);
}

const readState = () => ok('get_project_state');
const digest = source => createHash('sha256').update(source).digest('hex');

function target(state) {
    return { documentId: state.documentId, expectedRevision: state.revision };
}

const preview = (state, newSource) => ok('preview_edit', { ...target(state), newSource });
const approval = ({ approvalId, expectedRevision, diff }) => ({
    approvalId, expectedRevision, diff, summary: 'Adjust the bass low-pass filter in the browser fixture',
});

let browser;
try {
    await client.connect(transport, { signal: AbortSignal.timeout(20_000) });
    await rejects('get_project_state', {}, 'not_paired');
    browser = await chromium.launch({
        ...(browserExecutable ? { executablePath: browserExecutable } : {}),
        args: ['--autoplay-policy=user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
    });
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1672, height: 941 };
    console.log('Chromium ' + browser.version() + ' at ' + viewport.width + '×' + viewport.height);
    const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    let pairingStarts = 0;
    await context.route('**/*', (route) => {
        const { origin, pathname } = new URL(route.request().url());
        if (pathname === '/v1/pair/start' && route.request().method() === 'POST') {
            if (origin !== 'http://127.0.0.1:43761') return route.abort();
            pairingStarts++;
        }
        if (/^\/api\/(?:studio\/v1|strudel-plugin)\//.test(pathname)) return route.abort();
        if (pathname === '/api/complete') return route.fulfill({ json: { completion: '' } });
        return /^\/api\/agent(?:\/|$)/.test(pathname) ? route.abort() : route.continue();
    });
    const page = await context.newPage();
    const levels = [];
    // Observe only the public numeric meter event, never record socket handshakes or other frames.
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string' || !payload.startsWith('42["sonic:analysis",')) return;
        const [, { transport, peakDbfs, rmsDbfs }] = JSON.parse(payload.slice(2));
        if (Number.isFinite(peakDbfs) && Number.isFinite(rmsDbfs)) levels.push({ transport, peakDbfs, rmsDbfs });
    }));
    page.setDefaultTimeout(20_000);
    await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByRole('button', { name: 'Code editor', exact: true }).click({ timeout: 60_000 });
    const editor = page.locator(editorSelector);
    await editor.waitFor({ state: 'visible' });
    const original = await editor.inputValue();
    assert.ok(original.includes('.lpf(520)'), 'The isolated room starter must have its bass filter intact.');

    const wrench = page.locator('summary[aria-label="Studio IDE pairing and mixer drafts"]');
    const connect = page.getByRole('button', { name: 'Connect to Codex', exact: true });
    const strip = page.locator('[data-code-connection]');
    const mainTransport = page.locator('[data-studio-main-transport]');
    const panel = page.locator('[data-studio-pairing-panel]');
    const pairingCode = panel.getByLabel('IDE pairing code', { exact: true });

    async function expectPairing(status) {
        await strip.getByText(status, { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
    }

    async function closePanel() {
        if (await panel.isVisible()) await wrench.click();
        await panel.waitFor({ state: 'hidden' });
    }

    async function pair(previous = 'Disconnected') {
        await expectPairing(previous);
        const before = pairingStarts;
        await closePanel();
        await connect.click();
        await panel.waitFor({ state: 'visible' });
        assert.ok(await panel.getAttribute('open') !== null, 'Connect to Codex opens the permissions in one click.');
        for (const label of [
            'Share the Code editor text',
            'Allow edits I approve in chat (Undo available)',
            'Allow Run/Stop in this tab',
        ]) {
            const permission = panel.getByLabel(label, { exact: true });
            assert.equal(await permission.isChecked(), false, label + ' defaults to off');
            await permission.check();
        }
        assert.equal(pairingStarts, before, 'Opening the panel and selecting permissions cannot initiate pairing.');
        await panel.getByRole('button', { name: 'Create pairing code', exact: true }).click();
        await pairingCode.waitFor({ state: 'visible' });
        await expectPairing('Awaiting approval');
        const code = (await pairingCode.textContent())?.trim();
        assert.ok(/^[A-Za-z0-9_-]{24}$/.test(code ?? ''), 'The local browser issued a one-time pairing code.');
        const connected = await ok('studio_pair', { code });
        assert.deepEqual([...connected.scopes].sort(), ['edit', 'perform', 'read']);
        assert.equal(connected.room, room);
        await expectPairing('Paired');
        assert.equal(pairingStarts, before + 1, 'Only one local pairing attempt is needed.');
        assert.equal(await pairingCode.count(), 0, 'The browser hides the redeemed code.');
        await closePanel();
    }

    async function verifyEditor(expected) {
        await page.waitForFunction(({ selector, source }) => document.querySelector(selector)?.value === source,
            { selector: editorSelector, source: expected });
        return waitFor('matching broker editor source', async () => {
            const state = await readState();
            if (state.source !== expected) return null;
            assert.ok(state.visible && state.view === 'code' && state.room === room);
            assert.equal(state.sourceHash, digest(expected));
            return state;
        });
    }

    async function capture(name) {
        if (!screenshotDir) return;
        assert.equal(await pairingCode.count(), 0, 'Screenshot may only run after the one-time code is removed.');
        await mkdir(screenshotDir, { recursive: true });
        await page.screenshot({ path: join(screenshotDir, mobile ? 'mobile-' + name : name) });
    }

    async function verifyPlayback(expected, revision) {
        const state = await waitFor('editor and main transport to agree on ' + expected, async () => {
            const snapshot = await readState();
            const playback = snapshot.playback;
            const visible = await mainTransport.getAttribute('data-studio-main-transport');
            if (visible !== expected || playback.editor !== expected || playback.transport !== expected) return null;
            return playback.runningRevision === revision ? snapshot : null;
        }, expected === 'playing' ? 25_000 : 10_000);
        assert.equal(await mainTransport.getAttribute('data-studio-transport-armed'), String(expected === 'playing'));
        if (expected === 'playing') assert.equal(state.playback.audioUnlocked, true);
        const audio = expected === 'playing' ? 'Playing' : state.playback.audioUnlocked ? 'Ready' : 'Locked';
        await strip.getByText(audio, { exact: true }).first().waitFor();
        return state;
    }

    async function expectLeaseEnd(action, leave, timeout = 35_000) {
        const start = performance.now();
        const deadline = start + timeout;
        await leave();
        const reason = await waitFor(action + ' invalidates the old lease', async () => {
            const reply = await call('get_project_state', {}, Math.max(1, Math.ceil(deadline - performance.now())));
            if (reply.ok) return false;
            const code = errorCode(reply);
            assert.ok(code === 'pairing_revoked' || code === 'tab_unreachable', action + ' returned ' + code);
            return code;
        }, deadline - performance.now(), 750);
        const elapsed = Math.ceil(performance.now() - start);
        assert.ok(elapsed <= timeout, action + ' must invalidate the old lease within ' + timeout + ' ms.');
        console.log(action + ' returned ' + reason + ' after ' + elapsed + ' ms.');
    }

    assert.equal(pairingStarts, 0, 'A room URL alone never starts a pairing.');
    await pair();
    const initial = await verifyEditor(original);
    assert.ok(initial.documentId && Number.isSafeInteger(initial.revision));
    await verifyPlayback('idle', null);
    console.log('PASS 1. Paired state matches the exact visible editor text and its SHA-256.');

    const nextSource = original.replace('.lpf(520)', '.lpf(620)');
    const firstPreview = await preview(initial, nextSource);
    assert.equal(firstPreview.changedLines.old.length, 1);
    assert.equal(firstPreview.changedLines.new.length, 1);
    assert.match(firstPreview.changedLines.old[0].text, /\.lpf\(520\)/);
    assert.match(firstPreview.changedLines.new[0].text, /\.lpf\(620\)/);
    assert.equal(firstPreview.documentId, initial.documentId);
    assert.equal(firstPreview.expectedRevision, initial.revision);
    assert.equal(firstPreview.sourceHash, initial.sourceHash);
    assert.equal(firstPreview.newSourceHash, digest(nextSource));
    await rejects('apply_code', { ...approval(firstPreview), diff: firstPreview.diff + ' ' }, 'approval_mismatch');
    const untouched = await verifyEditor(original);
    assert.equal(untouched.revision, initial.revision);
    assert.equal(untouched.documentId, initial.documentId);
    assert.equal(untouched.undoDepth, initial.undoDepth);
    assert.deepEqual(untouched.playback, initial.playback);
    assert.equal(await mainTransport.getAttribute('data-studio-main-transport'), 'idle');
    const firstApply = await ok('apply_code', approval(firstPreview));
    assert.equal(firstApply.status, 'applied');
    assert.equal(firstApply.revision, initial.revision + 1);
    const applied = await verifyEditor(nextSource);
    assert.equal(applied.documentId, firstApply.documentId);
    assert.equal(applied.sourceHash, firstPreview.newSourceHash);
    assert.equal(applied.revision, firstApply.revision);
    assert.equal(applied.undoDepth, initial.undoDepth + 1);
    assert.equal(applied.playback.editor, 'idle', 'Applying leaves playback idle.');
    await capture('editor-bridge-applied.png');
    console.log('PASS 2. The approved one-line diff changes the visible editor and advances its revision.');

    const pending = await preview(applied, nextSource.replace('.lpf(620)', '.lpf(680)'));
    const typed = nextSource.replace('.lpf(620)', '.lpf(710)');
    await editor.fill(typed);
    const afterTyping = await verifyEditor(typed);
    assert.equal(afterTyping.revision, applied.revision + 1);
    await rejects('apply_code', approval(pending), 'revision_conflict');
    assert.equal(await editor.inputValue(), typed);
    console.log('PASS 3. Typing after preview protects the newer editor text with revision_conflict.');

    const diagnostics = await rejects('preview_edit', { ...target(afterTyping), newSource: 'note(' }, 'invalid_code');
    assert.ok(diagnostics.diagnostics?.length > 0, 'Invalid code returns diagnostics.');
    const unchanged = await verifyEditor(typed);
    assert.equal(unchanged.revision, afterTyping.revision);
    assert.deepEqual(unchanged.playback, afterTyping.playback);
    console.log('PASS 4. Invalid code leaves both editor text and playback unchanged.');

    // The typed revision invalidates the first undo. Restore the original text
    // as the user, then apply a fresh edit for the Run, Stop and Undo check.
    await editor.fill(original);
    const restored = await verifyEditor(original);
    const secondPreview = await preview(restored, nextSource);
    await ok('apply_code', approval(secondPreview));
    const ready = await verifyEditor(nextSource);
    assert.equal(ready.playback.audioUnlocked, false);
    await rejects('run_code', target(ready), 'user_action_required');
    const cold = await verifyPlayback('idle', null);
    assert.equal(cold.playback.audioUnlocked, false);
    assert.equal(cold.revision, ready.revision);
    assert.equal(cold.sourceHash, ready.sourceHash);
    assert.equal(await editor.inputValue(), nextSource);
    await strip.getByRole('button', { name: 'Enable audio', exact: true }).waitFor();
    console.log('PASS 5. A cold remote Run asks for a local user gesture and leaves playback idle.');

    // Loading can be shorter than a broker poll. Observe DOM transitions before
    // clicking, then compare the running and stopped snapshots through MCP.
    const transitions = await mainTransport.evaluateHandle(element => {
        const attr = 'data-studio-main-transport';
        const states = [element.getAttribute(attr)];
        const observer = new MutationObserver(records => {
            for (const record of records) {
                if (record.oldValue !== states.at(-1)) states.push(record.oldValue);
            }
            const current = element.getAttribute(attr);
            if (current !== states.at(-1)) states.push(current);
        });
        observer.observe(element, { attributeFilter: [attr], attributeOldValue: true });
        return { observer, states };
    });
    if (mobile) {
        await strip.getByRole('button', { name: 'Enable audio', exact: true }).click();
        await waitFor('local gesture to unlock without playback', async () => {
            const state = await readState();
            return state.playback.audioUnlocked && state.playback.editor === 'idle';
        }, 20_000);
    } else {
        await page.getByRole('button', { name: 'Run mix', exact: true }).click();
        await verifyPlayback('playing', ready.revision);
    }
    const remoteRun = await ok('run_code', target(ready));
    await verifyPlayback('playing', ready.revision);
    const observed = await transitions.evaluate(({ observer, states }) => {
        observer.disconnect();
        return states;
    });
    await transitions.dispose();
    // An already unlocked engine can commit within one React batch without a loading frame.
    assert.deepEqual(observed, mobile && observed.length === 2 ? ['idle', 'playing'] : ['idle', 'loading', 'playing']);
    assert.equal(remoteRun.status, 'running');
    assert.equal(remoteRun.playback.editor, 'playing');
    assert.equal(remoteRun.playback.transport, 'playing');
    assert.equal(remoteRun.playback.runningRevision, ready.revision);
    assert.equal(remoteRun.heard, 'unknown');
    assert.ok(Number.isFinite(remoteRun.levels?.peakDbfs), 'Remote Run returns a measured master peak.');
    assert.ok(Number.isFinite(remoteRun.levels?.rmsDbfs), 'Remote Run returns a measured master RMS.');
    assert.ok(remoteRun.levels.peakDbfs >= remoteRun.levels.rmsDbfs, 'Master peak is at least master RMS.');
    assert.ok(remoteRun.levels.rmsDbfs > -120, 'The starter produces non-silent master PCM.');
    if (process.env.AETHER_QA_REQUIRE_SOCKET === '1') {
        await waitFor('live socket meter to match the editor', () =>
            levels.some(sample => sample.transport === 'playing' && sample.rmsDbfs > -120 && sample.peakDbfs >= sample.rmsDbfs));
        levels.length = 0;
    }
    await capture('editor-bridge-running.png');
    console.log('PASS 6. After one local gesture, remote Run plays the requested revision at '
        + remoteRun.levels.peakDbfs.toFixed(1) + ' dBFS peak and ' + remoteRun.levels.rmsDbfs.toFixed(1) + ' dBFS RMS.');

    for (let count = 0; count < 2; count++) {
        const stopped = await ok('stop_playback');
        assert.equal(stopped.status, 'stopped');
        assert.equal(stopped.playback.editor, 'idle');
        assert.equal(stopped.playback.transport, 'idle');
        assert.equal(stopped.playback.runningRevision, null);
        const idle = await verifyPlayback('idle', null);
        assert.equal(idle.revision, ready.revision);
        assert.equal(idle.undoDepth, ready.undoDepth);
        assert.equal(idle.sourceHash, ready.sourceHash);
    }
    if (process.env.AETHER_QA_REQUIRE_SOCKET === '1') {
        await waitFor('live socket to report the stopped transport', () => levels.at(-1)?.transport === 'idle');
        console.log('PASS Socket.IO reports playing with non-silent PCM, then idle.');
    }
    const beforeUndo = await verifyEditor(nextSource);
    const undone = await ok('undo_edit', target(beforeUndo));
    assert.equal(undone.status, 'undone');
    assert.equal(undone.revision, ready.revision + 1);
    const afterUndo = await verifyEditor(original);
    assert.equal(afterUndo.revision, undone.revision);
    assert.equal(afterUndo.playback.editor, 'idle');
    console.log('PASS 7. Two remote Stops leave the editor idle. Undo restores the exact original source.');

    await mainTransport.getByRole('button', { name: 'Play', exact: true }).click();
    const topRun = await verifyPlayback('playing', afterUndo.revision);
    assert.equal(topRun.sourceHash, afterUndo.sourceHash);
    assert.equal(topRun.documentId, afterUndo.documentId);
    await mainTransport.getByRole('button', { name: 'Stop', exact: true }).click();
    await verifyPlayback('idle', null);
    console.log('PASS 8. Top Play runs the visible restored revision and top Stop returns to idle.');

    await strip.getByRole('button', { name: 'Manage pairing', exact: true }).click();
    await panel.getByRole('button', { name: 'Disconnect IDE', exact: true }).click();
    await expectPairing('Revoked');
    await waitFor('explicit broker revocation', async () => {
        const reply = await call('get_project_state');
        return !reply.ok && errorCode(reply) === 'pairing_revoked';
    });
    await pair('Revoked');
    const reconnected = await verifyEditor(original);
    assert.equal(reconnected.revision, afterUndo.revision);
    assert.equal(reconnected.documentId, afterUndo.documentId);
    console.log('PASS 9. Disconnect revokes the old grant. Connect to Codex grants a fresh session in one attempt.');

    const attemptsBeforeRefresh = pairingStarts;
    await expectLeaseEnd('Refresh', () => page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }));
    await expectPairing('Disconnected');
    await editor.waitFor({ state: 'visible' });
    assert.equal(page.url(), pageUrl.href);
    assert.equal(await editor.inputValue(), original);
    assert.equal(pairingStarts, attemptsBeforeRefresh, 'Refresh cannot silently reauthorize this tab.');
    await pair();
    const refreshed = await verifyEditor(original);
    assert.equal(refreshed.documentId, afterUndo.documentId);
    assert.equal(refreshed.revision, afterUndo.revision);
    assert.equal(refreshed.playback.audioUnlocked, false);
    await verifyPlayback('idle', null);
    console.log('PASS 10. Refresh preserves the room and draft but requires fresh consent and audio unlock.');
    await expectLeaseEnd('Tab close', () => page.close());
    console.log('PASS 11. Closing the tab invalidates its lease within 35 seconds.');
} finally {
    await browser?.close();
    await client.close();
}
