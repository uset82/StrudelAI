// ZCode P3.15/P3.16/P6.31–P7.41 mounted verification.
//   node tools/test-zcode-oled-home-browser.mjs http://127.0.0.1:3000
//
// Real headless Chromium. Asserts the hero composition at three viewports,
// that no forbidden cold-blue computed colour survives on Home or in the
// chat, 44 px primary targets, no horizontal scroll, and that Space typed in
// the OLED editor never starts the transport.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Loopback HTTP only.');
const outDir = resolve(process.env.STRUDEL_QA_EVIDENCE_DIR ?? 'docs/design/studio-ui/verification/turntable-3d/zcode');
await mkdir(outDir, { recursive: true });

const FORBIDDEN_RGB = [
    '#0e1218', '#151922', '#11161d', '#191f28', '#1a2029', '#262d37', '#20262d',
    '#2b333c', '#303640', '#0f1319', '#181d25', '#0d1117', '#0b0f14', '#afb6c0', '#9aa4b0',
].map(hex => {
    const n = Number.parseInt(hex.slice(1), 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
});

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const profile = await mkdtemp(join(tmpdir(), 'oled-home-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--no-proxy-server', '--remote-debugging-port=0', '--window-size=1440,900', '--use-gl=swiftshader',
    '--enable-unsafe-swiftshader', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', error => { startupError = error; });

async function waitFor(label, check, timeout = 25_000) {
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
        const timer = setTimeout(() => { pending.delete(id); fail(new Error(`CDP ${method} timed out`)); }, 25_000);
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
        return name;
    };
    const viewport = (width, height, mobile = width < 768) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const button = label => `Array.from(document.querySelectorAll('button')).find(el => el.getClientRects().length && (el.getAttribute('aria-label') === ${JSON.stringify(label)} || el.textContent.trim() === ${JSON.stringify(label)}))`;
    const click = async (locator, label) => {
        const point = await waitFor(label, () => read(`(() => {
            const node = ${locator};
            if (!node?.getClientRects().length) return null;
            node.scrollIntoView({ block: 'center' });
            const r = node.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`));
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    };

    await send('Page.enable');
    // Bare root is Home; `?room=` deep-links to the studio.
    await send('Page.navigate', { url: new URL('/', base).href });
    await waitFor('home ready', () => read(`document.readyState === 'complete' && Boolean(document.querySelector('#home-music-request'))`), 60_000);

    assert.equal(await read(`document.querySelectorAll('[data-testid="studio-presentation"]').length`), 1);
    assert.match(await read(`document.querySelector('h1')?.textContent ?? ''`), /Turn a sentence into live Strudel music\./);
    assert.equal(await read(`document.querySelectorAll('#home-music-request').length`), 1);
    assert.ok(await read(`Boolean(${button('Send')})`), 'Send exists');
    assert.ok(await read(`Boolean(${button('Open Studio')})`), 'Open Studio still exists');
    // Wait for the projected or compact display.
    await waitFor('OLED present', () => read(`document.querySelectorAll('[data-testid="turntable-oled"]').length > 0`), 20_000);

    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
        await viewport(width, height);
        await waitFor(`${width} viewport`, () => read(`innerWidth === ${width}`));
        await delay(300);
        const layout = await read(`(() => {
            const root = document.querySelector('[data-testid="studio-presentation"]');
            const bad = new Set(${JSON.stringify(FORBIDDEN_RGB.map(rgb => rgb))});
            const hits = [];
            for (const element of root.querySelectorAll('*')) {
                const style = getComputedStyle(element);
                for (const [prop, value] of [['background-color', style.backgroundColor], ['color', style.color], ['border-top-color', style.borderTopColor]]) {
                    if (bad.has(value)) hits.push(element.tagName + '.' + String(element.className).split(' ')[0] + ' ' + prop + '=' + value);
                }
            }
            const box = selector => { const el = document.querySelector(selector); if (!el?.getClientRects().length) return null; const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
            const deckControls = Object.fromEntries([...root.querySelectorAll('[data-testid="home-deck-transport"] > button')].map(el => {
                const rect = el.getBoundingClientRect();
                return [el.textContent.trim().toLowerCase(), [Math.round(rect.width), Math.round(rect.height)]];
            }));
            return {
                coldHits: [...new Set(hits)],
                send: box('button[aria-label="Send"]'),
                open: box('button[aria-label="Open Studio"]') ?? box('button[aria-label="Studio settings"]'),
                request: box('#home-music-request'),
                hero: box('h1'),
                oled: box('[data-testid="turntable-oled"]'),
                deckControls,
                horizontal: document.documentElement.scrollWidth - innerWidth,
                displays: document.querySelectorAll('[data-testid="turntable-oled"]').length,
                inDisplayTransport: Boolean(root.querySelector('[data-testid="turntable-oled"] :is([aria-label="Play"],[aria-label="Stop"],[aria-label$=" view"])')),
            };
        })()`);
        assert.deepEqual(layout.coldHits, [], `${width}: cold-blue computed colours remain`);
        assert.ok(layout.hero && layout.hero[1] > 20, `${width}: hero is rendered`);
        assert.equal(layout.displays, 1, `${width}: one LCD`);
        assert.equal(layout.inDisplayTransport, false, `${width}: transport and view controls are off the glass`);
        assert.ok(layout.horizontal <= 1, `${width}: no page-level horizontal scroll (${layout.horizontal})`);
        assert.ok(layout.send[0] >= 44 && layout.send[1] >= 44, `${width}: Send is ${layout.send.join('x')}`);
        assert.ok(layout.request[1] >= 40, `${width}: request bar is ${layout.request?.join('x')}`);
        for (const target of ['play', 'stop', 'deck']) {
            const size = layout.deckControls[target];
            assert.ok(size?.every(axis => axis >= 44), `${width}: ${target} is ${size?.join('x')}`);
        }
        if (width === 390) {
            assert.ok(layout.open[0] >= 44 && layout.open[1] >= 44, `phone Open Studio/settings is ${layout.open?.join('x')}`);
        }
        report.viewports[`${width}x${height}`] = { ...layout, file: await shoot(`home-${width}x${height}.png`) };
    }

    // Space inside the OLED editor must not reach the DAW shortcut.
    await viewport(1440, 900);
    await waitFor('desktop', () => read(`innerWidth === 1440`));
    const chip = `document.querySelector('[data-testid="turntable-oled"] [class*="liveChip"]')?.textContent ?? ''`;
    assert.match(await read(chip), /STANDBY/);
    await click(`document.querySelector('[data-testid="turntable-oled"] [class*="cm-content"]')`, 'code surface');
    await read(`document.querySelector('[data-testid="turntable-oled"] [class*="cm-content"]').focus(); true`);
    assert.equal(await read(`Boolean(document.activeElement?.closest('[data-testid="turntable-oled"]'))`), true, 'the editor holds focus');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await delay(500);
    assert.match(await read(chip), /STANDBY/, 'Space typed in the editor did not start playback');
    report.spaceContained = true;

    // Typing reaches the document.
    const before = await read(`document.querySelector('[data-testid="turntable-oled"] .cm-content')?.textContent?.length ?? 0`);
    await send('Input.insertText', { text: 's("bd")' });
    await delay(300);
    const after = await read(`document.querySelector('[data-testid="turntable-oled"] .cm-content')?.textContent?.length ?? 0`);
    assert.ok(after > before, `editor accepts typing (${before} -> ${after})`);
    report.editorTyping = { before, after };
    await shoot('oled-editor-typing.png');

    await writeFile(join(outDir, 'browser-run.json'), JSON.stringify(report, null, 2));
    console.log(`Home/OLED QA passed: one screen, off-glass Deck controls, 44 px actions, 0 h-scroll, Space contained. Evidence in ${outDir}`);
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise(done => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('oled-home-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
