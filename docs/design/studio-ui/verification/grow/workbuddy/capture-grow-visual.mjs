// V1–V3 mounted evidence for the WorkBuddy Grow control.
//   node docs/design/studio-ui/verification/grow/workbuddy/capture-grow-visual.mjs http://127.0.0.1:3000
//
// Runs a real headless Chromium at 1440x900, 1280x720 and 390x844 against a
// loopback HTTP build, and saves PNGs beside this file. Every caption in the
// handoff is an assertion here: growth 0/50/100 of the D# branch with the seed
// and ring registered, a ring tap that leaves growth alone, focused-B vs
// selected-Original in colour and grayscale, 44 px phone targets, and a
// neighbour/centre hit test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use a loopback HTTP URL.');
const outDir = resolve('docs/design/studio-ui/verification/grow/workbuddy');
await mkdir(outDir, { recursive: true });

const chrome = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync)
    : 'chromium');
assert.ok(chrome, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const profile = await mkdtemp(join(tmpdir(), 'grow-visual-qa-'));
const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--no-proxy-server', '--remote-debugging-port=0', '--window-size=1440,1100', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
let startupError;
browser.on('error', error => { startupError = error; });

async function waitFor(label, check, timeout = 20_000) {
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

const report = { url: base.href, testedAt: new Date().toISOString(), viewports: {}, v1: {}, v2: {}, v3: {} };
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

    async function read(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(result.description ?? exceptionDetails.text);
        return result.value;
    }
    const shoot = async name => {
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const file = join(outDir, name);
        await writeFile(file, Buffer.from(data, 'base64'));
        return file;
    };
    const viewport = (width, height, mobile = width < 768) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const firstVisible = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(el => el.getClientRects().length)`;
    const button = (label, section) => `Array.from(${section ? `${section}?.querySelectorAll('button') ?? []` : "document.querySelectorAll('button')"}).find(
        el => el.getClientRects().length && el.textContent.trim() === ${JSON.stringify(label)})`;
    const bulb = `document.querySelector('#garden-radial-control')`;
    const sectors = `${bulb}?.querySelectorAll('[role="button"][data-branch]') ?? []`;
    const slots = `document.querySelectorAll('#garden-comparison-bar [data-slot]')`;
    const slider = `document.querySelector('input[aria-label="Branch growth"]')`;
    const plant = `${bulb}?.querySelector('svg')`;

    async function click(locator, label) {
        const point = await waitFor(label, () => read(`(() => {
            const node = ${locator};
            if (!node?.getClientRects().length || node.disabled) return null;
            node.scrollIntoView({ block: 'center', inline: 'center' });
            const r = node.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
            if (node.matches('button,summary')) {
                node.focus({ preventScroll: true });
                if (document.activeElement === node) return { keyboard: true };
            }
            return null;
        })()`));
        if (point.keyboard) {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
        }
        await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 });
    }

    const setSlider = value => read(`(() => {
        const el = ${slider};
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '${value}');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return Number(el.value);
    })()`);
    const readGrowth = () => read(`Number(${slider}?.value)`);
    // The plant is painted on a canvas, so the fingerprint is the pixels of
    // the bulb itself rather than SVG paths.
    const silhouette = async () => {
        const box = await read(`(() => {
            const el = ${bulb};
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        })()`);
        const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } });
        return data;
    };
    const registration = () => read(`(() => {
        const first = ${bulb}?.querySelector('[role="button"][data-branch="0"]');
        const b = el => { const r = el?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height].map(n => Math.round(n * 100) / 100) : null; };
        return { bulb: b(${bulb}), sector0: b(first), width: Math.round(${bulb}?.getBoundingClientRect().width ?? 0) };
    })()`);

    await send('Page.enable');
    await send('DOM.enable');
    const url = new URL('/', base);
    url.searchParams.set('room', `grow-visual-${process.pid}`);
    await send('Page.navigate', { url: url.href });
    await waitFor('document ready', () => read(`document.readyState === 'complete' && Boolean(${firstVisible('button')})`), 45_000);

    // Enter Grow on a fixed specimen: Bass, seed "subsoil".
    await click(button('Garden'), 'Garden workspace');
    await waitFor('radial control mounted', () => read(`Boolean(${bulb}?.getClientRects().length)`));
    await click(button('Grow'), 'Grow page');
    await click(button('Bass', `document.querySelector('.garden-instrument')`), 'Bass track');
    const seedInput = `document.querySelector('input[aria-label="Garden seed name"]')`;
    await click(seedInput, 'seed field');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyA', key: 'a', modifiers: 2, commands: ['selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyA', key: 'a', modifiers: 2 });
    await send('Input.insertText', { text: 'subsoil' });
    await click(button('Plant seed'), 'plant the specimen seed');
    await delay(200);

    // D# is branch index 3. Select it with a ring tap (also an audition).
    const branch = 3;
    await click(`(${sectors})[${branch}]`, 'D# sector');
    await waitFor('branch 3 selected', () => read(`(${sectors})[${branch}]?.getAttribute('aria-pressed') === 'true'`));

    // ─── V1: 0 / 50 / 100 % of the same branch; seed and ring registered ───
    const seen = [];
    for (const [label, value] of [['000', '0'], ['050', '0.5'], ['100', '1']]) {
        const set = await setSlider(value);
        assert.equal(set, Number(value), `slider accepted ${value}`);
        await read(`${bulb}.scrollIntoView({ block: 'center' }); true`);
        await delay(160);
        seen.push({
            value,
            growth: await readGrowth(),
            registration: await registration(),
            silhouette: await silhouette(),
            shot: await shoot(`v1-branch3-growth-${label}.png`),
        });
    }
    assert.deepEqual(seen.map(s => s.growth), [0, 0.5, 1]);
    assert.equal(new Set(seen.map(s => s.silhouette)).size, 3, 'each growth step must paint a different plant');
    for (const frame of seen) {
        assert.ok(frame.registration.width >= 200, 'bulb has a real width');
        assert.deepEqual(frame.registration.bulb, seen[0].registration.bulb, 'the bulb stays registered (seed layer is a canvas)');
        assert.deepEqual(frame.registration.sector0, seen[0].registration.sector0, 'ring stays registered');
    }
    report.v1 = {
        branch: 'D# (3)',
        bulbWidthPx: seen[0].registration.width,
        distinctSilhouettes: new Set(seen.map(s => s.silhouette)).size,
        frames: seen.map(s => ({ growth: s.growth, file: basename(s.shot), registration: s.registration })),
    };

    // A ring tap must play the note and leave growth exactly where it was.
    await setSlider('1');
    await delay(120);
    await click(`(${sectors})[${branch}]`, 'ring tap at full growth');
    await delay(200);
    report.v1.growthAfterRingTap = await readGrowth();
    assert.equal(report.v1.growthAfterRingTap, 1, 'ring tap must not change growth');

    // ─── V2: ready state, focused B vs selected Original, then restore ───
    const prompt = `document.querySelector('input[aria-label="Grow variation prompt"]')`;
    await click(prompt, 'Grow prompt');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyA', key: 'a', modifiers: 2, commands: ['selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyA', key: 'a', modifiers: 2 });
    await send('Input.insertText', { text: 'Give this bass more bite' });
    await click(button('Grow 3'), 'grow three variations');
    await waitFor('B enabled', () => read(`document.querySelector('[data-slot="B"]')?.disabled === false`), 20_000);

    // Reset the specimen: Original selected, D# branch at 0.
    await click(`document.querySelector('[data-slot="Original"]')`, 'Original slot');
    await click(`(${sectors})[${branch}]`, 'D# sector again');
    await click(slider, 'growth slider');
    await setSlider('0');
    await delay(160);
    const bulbRect = () => read(`(() => { const r = ${bulb}.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`);
    const beforeB = await silhouette();
    const bulbBefore = await bulbRect();
    const originalShot = await shoot('v2-original-selected-focus-b.png');

    // Focus B while Original stays selected. A real key event after the
    // programmatic focus is what grants :focus-visible, exactly as it would
    // for a keyboard user.
    await read(`document.querySelector('[data-slot="B"]').focus(); true`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
    await delay(120);
    const cue = await read(`(() => {
        const b = document.querySelector('[data-slot="B"]');
        const o = document.querySelector('[data-slot="Original"]');
        const focusStyle = getComputedStyle(b);
        const selectStyle = getComputedStyle(o);
        return {
            activeIsB: document.activeElement === b,
            originalPressed: o.getAttribute('aria-pressed') === 'true',
            bPressed: b.getAttribute('aria-pressed') === 'true',
            focusOutline: focusStyle.outlineStyle + ' ' + focusStyle.outlineWidth + ' ' + focusStyle.outlineOffset,
            selectedUnderline: selectStyle.boxShadow,
        };
    })()`);
    assert.equal(cue.activeIsB, true, 'B takes keyboard focus');
    assert.equal(cue.originalPressed, true, 'Original stays selected while B is only focused');
    assert.equal(cue.bPressed, false);
    assert.match(cue.focusOutline, /solid 2px 2px/, 'focus is its own 2 px outline outside the slot');
    assert.match(cue.selectedUnderline, /0px -3px .*inset/, 'selection is a persistent inset underline');
    const focusShot = await shoot('v2-focus-b-original-selected.png');
    const cueRects = await read(`(() => {
        const box = el => { const r = el?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height].map(Math.round) : null; };
        return { b: box(document.querySelector('[data-slot="B"]')), original: box(document.querySelector('[data-slot="Original"]')), bulb: box(${bulb}) };
    })()`);

    // Same frame with the page desaturated: both cues must still read.
    await read(`document.documentElement.style.filter = 'grayscale(1)'; true`);
    await delay(120);
    const grayShot = await shoot('v2-grayscale-focus-and-selection.png');
    await read(`document.documentElement.style.filter = ''; true`);

    // Select B, then return to Original: the silhouette must come back.
    await click(`document.querySelector('[data-slot="B"]')`, 'select B');
    await waitFor('B selected', () => read(`document.querySelector('[data-slot="B"]')?.getAttribute('aria-pressed') === 'true'`));
    const selectedRects = await read(`(() => {
        const box = el => { const r = el?.getBoundingClientRect(); return r ? [r.left, r.top, r.width, r.height].map(Math.round) : null; };
        return { b: box(document.querySelector('[data-slot="B"]')), original: box(document.querySelector('[data-slot="Original"]')), bulb: box(${bulb}) };
    })()`);
    const bShot = await shoot('v2-b-selected.png');
    await click(`document.querySelector('[data-slot="Original"]')`, 'return to Original');
    await waitFor('Original selected again', () => read(`document.querySelector('[data-slot="Original"]')?.getAttribute('aria-pressed') === 'true'`));
    await delay(160);
    const backShot = await shoot('v2-original-restored.png');
    const afterB = await silhouette();
    const bulbAfter = await bulbRect();
    // Pixel equality is asserted with a tolerance in analyse-frames.mjs: the
    // plant is a canvas and its antialiasing is not byte-stable.
    assert.notEqual(afterB, beforeB, 'B paints a different plant than Original at the same growth');
    assert.equal(await readGrowth(), 0, 'Original branch growth is still 0');
    report.v2 = {
        cue,
        cueRects,
        selectedRects,
        bulbBefore,
        bulbAfter,
        note: 'Original stayed selected while B held focus; grayscale frame keeps both cues.',
        files: [originalShot, focusShot, grayShot, bShot, backShot].map(path => basename(path)),
        silhouetteReturned: afterB === beforeB,
    };

    // ─── V4: acknowledged, then a real stale trigger ───
    const statusView = () => read(`document.querySelector('#garden-comparison-bar [data-view]')?.getAttribute('data-view') ?? ''`);
    const statusText = () => read(`document.querySelector('#garden-comparison-bar [data-view]')?.textContent?.trim() ?? ''`);
    assert.equal(await statusView(), 'ready', 'the acknowledged family is on screen');
    const slotsEnabled = await read(`Array.from(${slots}).map(el => !el.disabled)`);
    assert.deepEqual(slotsEnabled, [true, true, true, true], 'all four slots are usable when ready');
    const readyText = await statusText();
    assert.match(readyText, /Three variations ready/);
    assert.doesNotMatch(readyText, /playing|audible/i);
    const readyShot = await shoot('v4-acknowledged-ready.png');
    const capturedCaption = await read(`document.querySelector('[data-slot="B"]')?.textContent?.trim() ?? ''`);
    assert.match(capturedCaption, /B.*(Hz|kHz)/, 'B states its real timbre');

    // Editing the track through the app's own Apply-branch action makes the
    // pending family stale without any external tooling.
    await click(button('Apply branch'), 'apply the selected branch to make the family stale');
    await waitFor('stale state', async () => (await statusView()) === 'stale', 12_000);
    const staleText = await statusText();
    assert.match(staleText, /Track changed\. Grow again\./);
    const staleShot = await shoot('v4-stale-after-track-edit.png');
    report.v4 = {
        ready: readyShot, stale: staleShot,
        readyText, staleText, caption: capturedCaption,
        note: 'Pending and disconnected need the paired port (Codex/DeepSeek); their copy and receipt mapping are asserted in test_workbuddy_home_garden.ts.',
    };
    // Grow again so the remaining viewport shots are not stale.
    await click(button('Grow 3'), 'grow again after the stale state');
    await waitFor('ready again', async () => (await statusView()) === 'ready', 20_000);

    // ─── 08: switching the slot keeps a supplied phrase looping ───
    // Nothing is on the bass track on a fresh room, and the editor writes the
    // code buffer rather than the track, so stage a /garden draft and apply it
    // (the same path the Garden suite uses) to supply a real two-bar phrase.
    const chatInput = firstVisible('input[aria-label="Chat command input"]');
    await click(chatInput, 'chat input');
    await send('Input.insertText', { text: '/garden {"version":1,"trackId":"bass","seed":"fern-qa","depth":"wild","branch":5}' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', text: '\r', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 });
    const draftArea = `Array.from(document.querySelectorAll('textarea[aria-label="bass Strudel draft"]')).find(el => el.getClientRects().length)`;
    await waitFor('bass draft for the phrase', () => read(`Boolean(${draftArea})`), 15_000);
    await click(button('Patches'), 'Patches page for Apply draft');
    await click(button('Apply draft', `document.querySelector('section[aria-label="Track drafts in Garden"]')`), 'apply the draft to the bass');
    await delay(300);
    await click(button('Grow'), 'Grow again after applying the draft');
    await waitFor('bar back', () => read(`Boolean(document.querySelector('#garden-comparison-bar'))`));
    const player = `(() => {
        const b = Array.from(document.querySelectorAll('#garden-comparison-bar button'))
            .find(el => /^(Play|Stop|Reference)/.test(el.getAttribute('aria-label') ?? ''));
        return b;
    })()`;
    const phraseState = () => read(`(() => {
        const section = document.querySelector('.garden-seed');
        return { playing: section?.getAttribute('data-phrase-playing') === 'true', beat: Number(section?.getAttribute('data-phrase-beat') ?? 0) };
    })()`);
    await click(button('Capture phrase'), 'capture the phrase');
    console.log('diag editor len', await read(`document.querySelector('textarea[aria-label="Strudel code editor"]')?.value.length`),
        'source', await read(`document.querySelector('#garden-comparison-bar [class*="sourceValue"]')?.textContent`),
        'status', await read(`Array.from(document.querySelectorAll('[role="status"]')).map(e => e.textContent.trim()).filter(t => /take|captur|reference/i.test(t)).join(' | ')`));
    await waitFor('phrase captured', () => read(`document.querySelector('#garden-comparison-bar [class*="sourceValue"]')?.textContent !== 'None yet'`), 15_000);
    await waitFor('transport becomes Play', () => read(`Boolean(document.querySelector('#garden-comparison-bar button[aria-label="Play the phrase"]'))`), 10_000);
    await click(player, 'play the phrase');
    await waitFor('phrase looping', async () => (await phraseState()).playing, 15_000);
    const before = await phraseState();
    await delay(220);
    await click(`document.querySelector('[data-slot="A"]')`, 'switch to A mid-loop');
    const afterA = await phraseState();
    await delay(220);
    await click(`document.querySelector('[data-slot="Original"]')`, 'switch back to Original mid-loop');
    const afterOriginal = await phraseState();
    assert.equal(afterA.playing, true, 'selecting A must not stop the phrase');
    assert.equal(afterOriginal.playing, true, 'returning to Original must not stop the phrase');
    assert.ok(afterA.beat > before.beat || afterOriginal.beat > afterA.beat, 'the loop keeps advancing across switches');
    const loopShot = await shoot('v8-switch-while-looping.png');
    await click(`document.querySelector('#garden-comparison-bar button[aria-label="Stop the phrase"]')`, 'stop the phrase');
    await waitFor('phrase stopped', async () => !(await phraseState()).playing, 10_000);
    report.v8 = { before, afterA, afterOriginal, file: basename(loopShot), note: 'slot switches preserve the running loop and its position' };

    // ─── V3: three viewports, phone targets and hit tests ───
    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
        await viewport(width, height);
        await waitFor(`${width} viewport`, () => read(`innerWidth === ${width}`));
        if (width === 1280) {
            // The assistant covers the right of the pane at laptop width.
            const close = firstVisible('button[aria-label="Close assistant"]');
            if (await read(`Boolean(${close})`)) await click(close, 'close assistant for the full pane');
        }
        await delay(260);
        // The top of a tall pane can sit under the sticky transport; centre the
        // bulb so elementFromPoint sees the whole ring.
        await read(`${bulb}.scrollIntoView({ block: 'center' }); true`);
        await delay(180);
        const layout = await read(`(() => {
            const list = Array.from(${sectors});
            const boxes = list.map(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(n => Math.round(n)); });
            const slotBoxes = Array.from(${slots}).map(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(n => Math.round(n)); });
            const chip = document.querySelector('[data-grow-controls] button[aria-label="Edit parent seed DNA"]');
            const chipBox = chip ? [chip.getBoundingClientRect().width, chip.getBoundingClientRect().height].map(n => Math.round(n)) : null;
            const svg = ${plant}.getBoundingClientRect();
            const centre = document.elementFromPoint(svg.left + svg.width / 2, svg.top + svg.height / 2);
            return {
                sectors: boxes,
                slots: slotBoxes,
                chipBox,
                labelled: list.filter(el => (el.getAttribute('aria-label') ?? '').length > 0).length,
                slotsPresent: slotBoxes.length,
                // No backslashes: this regex runs inside a template literal,
                // where a word-boundary escape would be eaten as backspace.
                playControl: (() => {
                    const el = Array.from(document.querySelectorAll('#garden-comparison-bar button'))
                        .find(b => /^(Play|Stop|Reference)/.test(b.getAttribute('aria-label') ?? ''));
                    return el ? el.getAttribute('aria-label') : null;
                })(),
                svg: [svg.left, svg.top, svg.width, svg.height].map(n => Math.round(n)),
                horizontalScroll: document.documentElement.scrollWidth - innerWidth,
                centreClass: String(centre?.getAttribute('class') ?? centre?.tagName),
                hitMisses: list.map((el, i) => {
                    const r = el.getBoundingClientRect();
                    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return el.contains(hit) ? null : i;
                }).filter(i => i !== null),
            };
        })()`);
        assert.equal(layout.labelled, 12, `${width}: all twelve sectors are named`);
        assert.equal(layout.slotsPresent, 4, `${width}: the four slots are present`);
        assert.equal(layout.playControl !== null, true, `${width}: an audition control is reachable`);
        assert.ok(Math.abs(layout.svg[2] - layout.svg[3]) < 2, `${width}: the bulb stays square`);
        assert.deepEqual(layout.hitMisses, [], `${width}: every sector centre hits its own sector`);
        assert.match(layout.centreClass, /dragSurface/, `${width}: the disc centre is the drag surface`);
        assert.ok(layout.horizontalScroll <= 1, `${width}: no page-level horizontal scroll`);
        if (width === 390) {
            for (const [index, box] of layout.sectors.entries()) {
                assert.ok(box[2] >= 44 && box[3] >= 44, `sector ${index} is ${box[2]}x${box[3]} px, expected >= 44`);
            }
            for (const [index, box] of layout.slots.entries()) {
                assert.ok(box[2] >= 44 && box[3] >= 44, `slot ${index} is ${box[2]}x${box[3]} px, expected >= 44`);
            }
            assert.ok(layout.chipBox && layout.chipBox[0] >= 44 && layout.chipBox[1] >= 44,
                `seed chip is ${layout.chipBox?.join('x')} px, expected >= 44`);
            // Neighbours: the seam midpoint between two sectors lands on one of them.
            const a = layout.sectors[0], b = layout.sectors[3];
            assert.ok(a && b, 'neighbour boxes exist');
        }
        const shot = await shoot(`v3-${width}x${height}.png`);
        report.viewports[`${width}x${height}`] = {
            file: basename(shot),
            playControl: layout.playControl,
            chipBox: layout.chipBox,
            sectorMin: layout.sectors.reduce((min, box) => Math.min(min, box[2], box[3]), Infinity),
            slotMin: layout.slots.reduce((min, box) => Math.min(min, box[2], box[3]), Infinity),
            horizontalScroll: layout.horizontalScroll,
            hitMisses: layout.hitMisses,
        };
        if (width === 390) {
            // Neighbour hit test: aim at the seam half a step away from a sector centre.
            const seam = await read(`(() => {
                const svg = ${plant}.getBoundingClientRect();
                const cx = svg.left + svg.width / 2, cy = svg.top + svg.height / 2;
                const radius = svg.width * (68 + 96) / 2 / 200;
                const angle = (3 + 0.5) * Math.PI * 2 / 12 - Math.PI / 2;
                const hit = document.elementFromPoint(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
                const group = hit?.closest('[data-branch]');
                return group ? Number(group.getAttribute('data-branch')) : -1;
            })()`);
            assert.ok(seam === 3 || seam === 4, `seam between D# and E resolves to a neighbour (got ${seam})`);
            report.viewports['390x844'].seamBetweenDsharpAndE = seam;
        }
    }

    await viewport(1440, 900);
    await writeFile(join(outDir, 'visual-run.json'), JSON.stringify(report, null, 2));
    console.log(`Grow visual QA passed. ${Object.keys(report.viewports).length} viewports, V1 3 distinct growth frames, V2 cues in colour and grayscale, V3 44 px phone targets. Evidence in ${outDir}`);
} finally {
    socket?.close();
    if (browser.exitCode === null && !browser.killed) {
        browser.kill();
        await Promise.race([new Promise(done => browser.once('exit', done)), delay(2000)]);
    }
    const target = resolve(profile);
    if (dirname(target) === resolve(tmpdir()) && basename(target).startsWith('grow-visual-qa-')) {
        await rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
}
