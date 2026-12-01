// ZC-02 / ZC-05 mounted evidence for the Arrange view.
//   node tools/test-zcode-arrange-ui-browser.mjs http://127.0.0.1:3000
//
// Drives a real headless Chromium, asserts the drum clip renders one row per
// voice, the mixer prints dB and the PAT/SONG drift pill appears when the two
// clocks differ, then saves 1440x900 / 1280x720 / 390x844 frames next to this
// script's evidence folder. Chat-driven frames (arrangementPatch/rhythmReport)
// need the DeepSeek/AG contract and are marked as such in the run output.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use a loopback HTTP URL.');
const outDir = resolve('docs/design/studio-ui/verification/arrange-chat');
await mkdir(outDir, { recursive: true });

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const profile = await mkdtemp(join(tmpdir(), 'arrange-ui-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--no-proxy-server', '--remote-debugging-port=0', '--window-size=1440,1000', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', error => { startupError = error; });

async function waitFor(label, check, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    let cause;
    while (Date.now() < deadline) {
        if (startupError) throw startupError;
        try { const value = await check(); if (value) return value; } catch (error) { cause = error; }
        await delay(100);
    }
    throw new Error(`Timed out: ${label}`, { cause });
}

const report = { url: base.href, testedAt: new Date().toISOString(), viewports: {} };
let socket;
try {
    const port = await waitFor('DevTools port', async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim());
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
    const target = pages.find(page => page.type === 'page' && page.url === 'about:blank') ?? pages.find(page => page.type === 'page');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
        socket.addEventListener('open', done, { once: true });
        socket.addEventListener('error', fail, { once: true });
    });
    let sequence = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((done, fail) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 20_000);
        pending.set(id, { done, fail, timer });
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        const task = pending.get(message.id);
        if (!task) return;
        pending.delete(message.id);
        clearTimeout(task.timer);
        if (message.error) task.fail(new Error(message.error.message));
        else task.done(message.result);
    });
    const read = async expression => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    };
    const shoot = async name => {
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await writeFile(join(outDir, name), Buffer.from(data, 'base64'));
        return join(outDir, name);
    };
    const viewport = (width, height, mobile = width < 768) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const button = label => `Array.from(document.querySelectorAll('button')).find(el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const click = async (locator, label) => {
        const point = await waitFor(label, () => read(`(() => {
            const node = ${locator};
            if (!node?.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const r = node.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`));
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    };

    await send('Page.enable');
    const url = new URL('/', base);
    url.searchParams.set('room', `arrange-ui-${process.pid}`);
    await send('Page.navigate', { url: url.href });
    await waitFor('document ready', () => read(`document.readyState === 'complete' && document.querySelectorAll('button').length > 3`), 45_000);
    await click(button('Arrange'), 'Arrange workspace');
    await waitFor('playlist mounted', () => read(`Boolean(document.querySelector('.studio-playlist'))`));

    const drumsClip = `document.querySelector('.playlist-clip-events[data-events="steps"]')`;
    await waitFor('drum clip preview', () => read(`Boolean(${drumsClip})`));

    // ── ZC-01: one row per voice, sample-driven and register-driven ──
    const voices = await read(`(() => {
        const el = ${drumsClip};
        const raw = el.getAttribute('data-voices') ?? '';
        const counts = Object.fromEntries(raw.split(' ').filter(Boolean).map(pair => pair.split(':')).map(([voice, count]) => [voice, Number(count)]));
        const paths = el.querySelectorAll('path:not(.playlist-clip-row-guide)');
        return { counts, eventCount: Number(el.getAttribute('data-event-count')), stroked: paths.length, guides: el.querySelectorAll('.playlist-clip-row-guide').length };
    })()`);
    assert.ok(voices.eventCount > 0, 'the default drum clip has events');
    assert.ok(voices.guides >= 4, 'one guide per drum row');
    assert.ok(voices.stroked === 1, 'all onsets are one path, grouped by row');
    const usedVoices = Object.entries(voices.counts).filter(([, count]) => count > 0).map(([voice]) => voice);
    assert.ok(usedVoices.length >= 3, `the register fallback separates the default clip (got ${usedVoices.join(',')})`);
    report.voices = voices;

    // ── ZC-02: dB readouts on every strip ──
    const mixer = await read(`(() => {
        const strips = Array.from(document.querySelectorAll('.playlist-strip'));
        return strips.map(strip => ({ name: strip.querySelector('.playlist-strip-name')?.textContent?.trim(), db: strip.querySelector('output')?.textContent?.trim() }));
    })()`);
    assert.ok(mixer.length > 0, 'the SONG mixer renders strips');
    for (const strip of mixer) assert.match(strip.db ?? '', /dB$/, `${strip.name} shows a dB value`);
    report.mixer = mixer;

    // ── ZC-02: drift pill appears only when PAT and SONG differ ──
    const drift = `document.querySelector('.playlist-bpm-drift')`;
    const sonBpm = await read(`document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value`);
    // Session clock is 120 by default; move the playlist clock away from it.
    await read(`(() => {
        const el = document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, '132');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.focus();
        return true;
    })()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await delay(250);
    const pill = await waitFor('PAT/SONG drift pill', () => read(`(() => {
        const el = ${drift};
        return el ? { text: el.textContent.trim(), role: el.getAttribute('role') } : null;
    })()`));
    assert.match(pill.text, /PAT \d+ · SONG 132 BPM/);
    assert.equal(pill.role, 'status');
    report.drift = { sessionBpm: Number(sonBpm), pill };

    // ── ZC-03/ZC-04: the real chat path (offline deterministic generator) ──
    const bassSource = await read(`(() => {
        const rows = Array.from(document.querySelectorAll('.playlist-track'));
        const bass = rows.find(row => /Bass/.test(row.textContent || ''));
        return bass?.querySelector('code')?.textContent ?? bass?.textContent?.slice(0, 120) ?? '';
    })()`);
    const drumsBefore = await read(`${drumsClip}.getAttribute('data-event-count')`);
    const voicesBefore = await read(`${drumsClip}.getAttribute('data-voices')`);
    const chatInput = `Array.from(document.querySelectorAll('input[aria-label="Chat command input"]')).find(el => el.getClientRects().length)`;
    await click(chatInput, 'chat input');
    await send('Input.insertText', { text: 'add more beats to the drums' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });

    const card = `document.querySelector('[data-arrange-card]')`;
    await waitFor('arrange card from chat', () => read(`Boolean(${card})`), 40_000);
    const cardText = await read(`${card}.textContent.replace(/\s+/g, ' ').trim()`);
    assert.match(cardText, /Arrange updated/);
    assert.match(cardText, /\d+ clips?/);
    // The Drums lane got denser ...
    const drumsAfter = await read(`${drumsClip}.getAttribute('data-event-count')`);
    const voicesAfter = await read(`${drumsClip}.getAttribute('data-voices')`);
    // The rewrite keeps the clip length, so the voice mix (not the total) proves the edit.
    assert.notEqual(voicesAfter, voicesBefore, `the drum groove was rewritten (${voicesBefore} -> ${voicesAfter})`);
    assert.ok(Number(drumsAfter) >= Number(drumsBefore), 'the rewrite does not thin the clip');
    // ... and the Bass lane clip survives the targeted edit.
    const bassAfter = await read(`(() => {
        const rows = Array.from(document.querySelectorAll('.playlist-track'));
        const bass = rows.find(row => /Bass/.test(row.textContent || ''));
        return bass?.querySelector('code')?.textContent ?? bass?.textContent?.slice(0, 120) ?? '';
    })()`);
    assert.equal(bassAfter, bassSource, 'the Bass clip is untouched by a drums request');
    const patchShot = await shoot('zc-arrange-after-chat.png');

    // A recommended tempo is offered as one click and applied to SONG.
    const applyTempo = `document.querySelector('[data-arrange-card] button[aria-label^="Apply "]')`;
    let tempoApplied = null;
    if (await read(`Boolean(${applyTempo})`)) {
        const before = await read(`document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value`);
        await click(applyTempo, 'apply recommended tempo');
        const applied = await waitFor('SONG tempo follows the recommendation', async () => {
            const now = await read(`document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value`);
            return now !== before ? Number(now) : null;
        });
        assert.ok(applied >= 40 && applied <= 240);
        await delay(250);
        const sessionNow = await read(`(() => { const el = document.querySelector('input[aria-label="Live session tempo in beats per minute"]'); return el ? Number(el.value) : null; })()`);
        if (sessionNow !== null) assert.equal(sessionNow, applied, 'PAT tempo follows SONG');
        assert.equal(await read(`Boolean(${drift})`), false, 'the drift pill clears once both clocks agree');
        // Ctrl+Z restores the playlist tempo and the clip.
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
        await delay(300);
        const restored = await read(`document.querySelector('input[aria-label="Arrangement tempo in beats per minute"]')?.value`);
        assert.equal(Number(restored), Number(before), `Ctrl+Z restores the tempo (${restored})`);
        tempoApplied = { from: Number(before), to: applied, restored: Number(restored) };
    }
    report.chat = {
        file: basename(patchShot), drumsBefore: Number(drumsBefore), drumsAfter: Number(drumsAfter),
        bassPreserved: bassAfter === bassSource, cardText, tempoApplied, voicesBefore, voicesAfter,
    };

    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
        await viewport(width, height);
        await waitFor(`${width} viewport`, () => read(`innerWidth === ${width}`));
        await delay(250);
        const layout = await read(`(() => {
            const el = ${drift};
            const pillBox = el ? el.getBoundingClientRect() : null;
            const clipBox = ${drumsClip}.getBoundingClientRect();
            return {
                pill: pillBox ? [Math.round(pillBox.width), Math.round(pillBox.height)] : null,
                clip: [Math.round(clipBox.width), Math.round(clipBox.height)],
                guides: ${drumsClip}.querySelectorAll('.playlist-clip-row-guide').length,
                horizontalScroll: document.documentElement.scrollWidth - innerWidth,
            };
        })()`);
        assert.equal(layout.guides, 5, `${width}: rows survive the reflow`);
        assert.ok(layout.clip[1] > 0, `${width}: the drum clip keeps height`);
        assert.ok(layout.pill && layout.pill[0] > 0, `${width}: the drift pill is visible`);
        if (width === 390) {
            assert.ok(layout.pill[0] >= 44 && layout.pill[1] >= 20, `phone pill is ${layout.pill.join('x')} px`);
        }
        assert.ok(layout.horizontalScroll <= 1, `${width}: no page-level horizontal scroll`);
        report.viewports[`${width}x${height}`] = { ...layout, file: basename(await shoot(`zc-arrange-${width}x${height}.png`)) };
    }

    await writeFile(join(outDir, 'zc-run.json'), JSON.stringify(report, null, 2));
    console.log(`Arrange UI QA passed: ${usedVoices.length} voice rows, ${mixer.length} dB strips, drift pill at 3 viewports, chat patch card with bass preserved (${report.chat?.bassPreserved}), tempo apply and Ctrl+Z restore (${JSON.stringify(report.chat?.tempoApplied ?? null)}). Evidence in ${outDir}`);
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise(done => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('arrange-ui-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
