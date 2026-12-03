// node tools/test-studio-editor-bridge-browser.mjs http://127.0.0.1:3171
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

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3171');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)
    && !base.username && !base.password, 'Use a local HTTP Studio origin.');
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

async function call(name, args = {}) {
    const { structuredContent } = await client.callTool(
        { name, arguments: args }, undefined, { signal: AbortSignal.timeout(15_000) },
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

async function waitFor(label, read, timeout = 10_000) {
    const deadline = performance.now() + timeout;
    do {
        const matched = await read();
        if (matched) return matched;
        await delay(150);
    } while (performance.now() < deadline);
    assert.fail('Timed out waiting for ' + label);
}

const readState = () => ok('get_project_state');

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
    const context = await browser.newContext({ viewport: { width: 1460, height: 1050 } });
    await context.route('**/*', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/complete') return route.fulfill({ json: { completion: '' } });
        return /^\/api\/agent(?:\/|$)/.test(pathname) ? route.abort() : route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByRole('button', { name: 'Code editor', exact: true }).click({ timeout: 60_000 });
    const editor = page.locator(editorSelector);
    await editor.waitFor({ state: 'visible' });
    const original = await editor.inputValue();
    assert.ok(original.includes('.lpf(520)'), 'The isolated room starter must have its bass filter intact.');

    const wrench = page.locator('summary[aria-label="Studio IDE pairing and mixer drafts"]');
    const panel = page.locator('[data-studio-pairing-panel]');
    const pairedBadge = panel.getByText('IDE paired', { exact: true });
    const pairingCode = panel.getByLabel('IDE pairing code', { exact: true });

    async function openPairingPanel() {
        if (!await panel.isVisible()) await wrench.click();
        if (await panel.getAttribute('open') === null) await panel.locator(':scope > summary').click();
    }

    async function pair(checkDefaults = false) {
        await openPairingPanel();
        for (const label of [
            'Share the Code editor text',
            'Allow edits I approve in chat (Undo available)',
            'Allow Run/Stop in this tab',
        ]) {
            const permission = panel.getByLabel(label, { exact: true });
            if (checkDefaults) assert.equal(await permission.isChecked(), false, label + ' defaults to off');
            await permission.check();
        }
        await panel.getByRole('button', { name: 'Create pairing code', exact: true }).click();
        await pairingCode.waitFor({ state: 'visible' });
        const code = (await pairingCode.textContent())?.trim();
        assert.ok(/^[A-Za-z0-9_-]{24}$/.test(code ?? ''), 'The local browser issued a one-time pairing code.');
        const connected = await ok('studio_pair', { code });
        assert.deepEqual([...connected.scopes].sort(), ['edit', 'perform', 'read']);
        assert.equal(connected.room, room);
        await pairedBadge.waitFor({ state: 'visible' });
        assert.equal(await pairingCode.count(), 0, 'The browser hides the redeemed code.');
    }

    async function verifyEditor(expected) {
        await page.waitForFunction(({ selector, source }) => document.querySelector(selector)?.value === source,
            { selector: editorSelector, source: expected });
        return waitFor('matching broker editor source', async () => {
            const state = await readState();
            return state.source === expected ? state : null;
        });
    }

    async function capture(name) {
        if (!screenshotDir) return;
        assert.equal(await pairingCode.count(), 0, 'Screenshot may only run after the one-time code is removed.');
        await mkdir(screenshotDir, { recursive: true });
        await page.screenshot({ path: join(screenshotDir, name) });
    }

    await pair(true);
    const initial = await readState();
    assert.equal(initial.room, room);
    assert.equal(initial.source, original);
    assert.equal(initial.sourceHash, createHash('sha256').update(original).digest('hex'));
    console.log('PASS 1. Paired state matches the exact visible editor text and its SHA-256.');

    const nextSource = original.replace('.lpf(520)', '.lpf(620)');
    const firstPreview = await preview(initial, nextSource);
    assert.equal(firstPreview.changedLines.old.length, 1);
    assert.equal(firstPreview.changedLines.new.length, 1);
    assert.match(firstPreview.changedLines.old[0].text, /\.lpf\(520\)/);
    assert.match(firstPreview.changedLines.new[0].text, /\.lpf\(620\)/);
    assert.equal(await editor.inputValue(), original, 'Preview does not write the editor.');
    const firstApply = await ok('apply_code', approval(firstPreview));
    assert.equal(firstApply.status, 'applied');
    assert.equal(firstApply.revision, initial.revision + 1);
    const applied = await verifyEditor(nextSource);
    assert.equal(applied.revision, firstApply.revision);
    assert.equal(applied.playback.editor, 'idle', 'Applying leaves playback idle.');
    await openPairingPanel();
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
    const cold = await readState();
    assert.equal(cold.playback.audioUnlocked, false);
    assert.equal(cold.playback.editor, 'idle');
    console.log('PASS 5. A cold remote Run asks for a local user gesture and leaves playback idle.');

    if (await panel.isVisible()) await wrench.click();
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    const manualRun = await waitFor('manual Run mix to unlock and play', async () => {
        const state = await readState();
        return state.playback.audioUnlocked && state.playback.editor === 'playing' ? state : null;
    }, 25_000);
    assert.equal(manualRun.playback.runningRevision, ready.revision);
    const remoteRun = await ok('run_code', target(manualRun));
    assert.equal(remoteRun.status, 'running');
    assert.equal(remoteRun.playback.runningRevision, ready.revision);
    assert.equal(remoteRun.heard, 'unknown');
    assert.ok(Number.isFinite(remoteRun.levels?.peakDbfs), 'Remote Run returns a measured master peak.');
    assert.ok(Number.isFinite(remoteRun.levels?.rmsDbfs), 'Remote Run returns a measured master RMS.');
    assert.ok(remoteRun.levels.peakDbfs >= remoteRun.levels.rmsDbfs, 'Master peak is at least master RMS.');
    assert.ok(remoteRun.levels.rmsDbfs > -120, 'The starter produces non-silent master PCM.');
    await openPairingPanel();
    await capture('editor-bridge-running.png');
    console.log('PASS 6. After the local Run mix gesture, remote Run plays the requested revision at '
        + remoteRun.levels.peakDbfs.toFixed(1) + ' dBFS peak and ' + remoteRun.levels.rmsDbfs.toFixed(1) + ' dBFS RMS.');

    const stopped = await ok('stop_playback');
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.playback.editor, 'idle');
    const beforeUndo = await readState();
    const undone = await ok('undo_edit', target(beforeUndo));
    assert.equal(undone.status, 'undone');
    assert.equal(undone.revision, ready.revision + 1);
    const afterUndo = await verifyEditor(original);
    assert.equal(afterUndo.revision, undone.revision);
    assert.equal(afterUndo.playback.editor, 'idle');
    console.log('PASS 7. Remote Stop returns idle and Undo restores the original editor text.');

    await openPairingPanel();
    await panel.getByRole('button', { name: 'Disconnect IDE', exact: true }).click();
    await waitFor('explicit broker revocation', async () => {
        const reply = await call('get_project_state');
        return !reply.ok && errorCode(reply) === 'pairing_revoked';
    });
    console.log('PASS 8. Disconnect revokes the session with pairing_revoked.');

    await pair();
    assert.equal((await readState()).source, original);
    const closeStarted = performance.now();
    await page.close();
    await waitFor('the closed tab lease to expire', async () => {
        const reply = await call('get_project_state');
        if (reply.ok) return false;
        assert.equal(errorCode(reply), 'tab_unreachable');
        return true;
    }, 35_000 - (performance.now() - closeStarted));
    assert.ok(performance.now() - closeStarted <= 35_000, 'The closed tab lease expires within 35 seconds.');
    console.log('PASS 9. A closed tab becomes tab_unreachable within 35 seconds.');
} finally {
    await browser?.close();
    await client.close();
}
