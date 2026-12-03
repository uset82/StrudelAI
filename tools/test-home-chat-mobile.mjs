// node tools/test-home-chat-mobile.mjs http://127.0.0.1:3163 [--screenshots]
// AETHER_HOME_CHAT_BROWSER=webkit exercises the same layout in Playwright WebKit.
// Set AETHER_QA_BROWSER to use a local browser executable.
// Set AETHER_HOME_CHAT_VIEWPORT (for example, 390x844) to run one case.
// Set AETHER_HOME_CHAT_GEOMETRY_ONLY=1 to assert layout and keyboard fit using one page.
// Set AETHER_HOME_CHAT_KEYBOARD_ONLY=1 to run the iPhone keyboard regression matrix.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, devices, webkit } from 'playwright-core';

const app = new URL(process.argv[2] ?? 'http://127.0.0.1:3163');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(app.hostname) && /^https?:$/.test(app.protocol)
    && !app.username && !app.password, 'Run this scripted QA against a local Studio origin.');
app.hash = '';
app.search = '';

const engineName = process.env.AETHER_HOME_CHAT_BROWSER ?? 'chromium';
assert.ok(engineName === 'chromium' || engineName === 'webkit', 'Select Chromium or WebKit.');
const engine = engineName === 'webkit' ? webkit : chromium;
const fallbackExecutables = process.platform === 'win32' ? [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
] : [];
const executablePath = process.env.AETHER_QA_BROWSER ?? (engineName === 'chromium' && !existsSync(chromium.executablePath())
    ? fallbackExecutables.find(existsSync) : undefined);
const screenshotDir = process.argv.includes('--screenshots')
    ? join(fileURLToPath(new URL('../scratch/home-chat-mobile-evidence/', import.meta.url)), engineName + '-' + Date.now())
    : undefined;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

const panelId = 'home-chat-panel';
const transportId = 'home-chat-transport';
const meterId = 'home-chat-meter';
const messagesId = 'home-chat-messages';
const composerId = 'home-chat-composer';
const suggestionsId = 'home-chat-suggestions';
const inputId = 'home-music-request';
const quickIdeas = ['Layer a sub bass', 'Add hi-hats', 'Add warm chords'];

const geometryOnly = process.env.AETHER_HOME_CHAT_GEOMETRY_ONLY === '1';
const keyboardOnly = process.env.AETHER_HOME_CHAT_KEYBOARD_ONLY === '1';
const layoutCases = [
    { width: 320, height: 568, kind: 'portrait' },
    { width: 360, height: 780, kind: 'portrait' },
    { width: 390, height: 844, kind: 'portrait', interactive: true },
    { width: 430, height: 932, kind: 'portrait' },
    { width: 768, height: 1024, kind: 'portrait' },
    { width: 568, height: 320, kind: 'landscape' },
    { width: 768, height: 430, kind: 'landscape' },
    { width: 780, height: 360, kind: 'landscape' },
    { width: 844, height: 390, kind: 'landscape', interactive: true },
    { width: 932, height: 430, kind: 'landscape' },
    { width: 1024, height: 768, kind: 'tablet-landscape' },
].filter(({ width, height }) => !process.env.AETHER_HOME_CHAT_VIEWPORT
    || process.env.AETHER_HOME_CHAT_VIEWPORT === width + 'x' + height)
    .map(layout => ({ ...layout, interactive: !geometryOnly && Boolean(layout.interactive) }))
    .sort((left, right) => Number(left.interactive) - Number(right.interactive));
assert.ok(layoutCases.length, 'Choose one of the supported Home chat viewports.');

const portraitKeyboardCases = [
    { width: 320, height: 568, visualHeight: 320, safeTop: 20 },
    { width: 360, height: 780, visualHeight: 400, safeTop: 24 },
    { width: 390, height: 844, visualHeight: 420, safeTop: 47 },
    { width: 430, height: 932, visualHeight: 465, safeTop: 59 },
].filter(({ width, height }) => !process.env.AETHER_HOME_CHAT_VIEWPORT
    || process.env.AETHER_HOME_CHAT_VIEWPORT === width + 'x' + height);

const browser = await engine.launch({
    ...(executablePath ? { executablePath } : {}),
    ...(engineName === 'chromium' ? { args: ['--disable-gpu', '--disable-webgl'] } : {}),
});

function installMobileFixtures() {
    const native = window.visualViewport;
    const fixture = new EventTarget();
    let override = null;
    Object.defineProperties(fixture, {
        width: { get: () => native?.width ?? innerWidth },
        height: { get: () => override?.height ?? native?.height ?? innerHeight },
        offsetLeft: { get: () => override?.offsetLeft ?? native?.offsetLeft ?? 0 },
        offsetTop: { get: () => override?.offsetTop ?? native?.offsetTop ?? 0 },
        pageLeft: { get: () => scrollX + fixture.offsetLeft },
        pageTop: { get: () => scrollY + (fixture.offsetTop ?? 0) },
        scale: { get: () => native?.scale ?? 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fixture });
    window.qaResizeHomeViewport = (height, offsetTop = 0, offsetLeft = 0, event = 'resize') => {
        override = height === null ? null : { height, offsetTop, offsetLeft };
        fixture.dispatchEvent(new Event(event));
    };
    const mediaDevices = navigator.mediaDevices ?? {};
    if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices });
    Object.defineProperty(mediaDevices, 'getUserMedia', {
        value: async () => ({ getTracks: () => [] }),
    });
    window.SpeechRecognition = class {
        start() {
            this.onstart?.();
            window.qaFinishDictation = transcript => {
                this.onresult?.({ results: [Object.assign([{ transcript }], { isFinal: true })] });
                this.onend?.();
            };
        }
        stop() {
            this.onend?.();
        }
    };
}

async function layoutMetrics(page) {
    return page.evaluate(({ panelId, transportId, meterId, messagesId, composerId, suggestionsId, inputId }) => {
        const select = id => document.querySelector('[data-testid="' + id + '"]');
        const panel = select(panelId);
        const transport = select(transportId);
        const meter = select(meterId);
        const messages = select(messagesId);
        const composer = select(composerId);
        const suggestions = select(suggestionsId);
        const input = document.getElementById(inputId);
        const mic = composer?.querySelector('button[aria-label*="dictat" i],button[aria-label*="microphone" i],button[aria-label*="voice input" i]');
        const send = composer?.querySelector('button[type="submit"]');
        if (![panel, transport, meter, messages, composer, suggestions, input, mic, send].every(Boolean)) return null;
        const box = element => element.getBoundingClientRect().toJSON();
        const buttons = element => [...element.querySelectorAll('button')].filter(button => button.getBoundingClientRect().height > 0);
        const tools = buttons(transport).filter(button => ['Play', 'Stop', 'Deck'].includes(button.textContent.trim())).map(box);
        const chips = buttons(suggestions).map(box);
        const assistant = messages.querySelector('[data-role="assistant"]');
        const paragraph = assistant?.querySelector('p');
        return {
            panel: box(panel), transport: box(transport), meter: box(meter), messages: box(messages), composer: box(composer),
            input: box(input), mic: box(mic), send: box(send), tools, chips,
            assistant: assistant && box(assistant),
            firstAssistantFull: paragraph ? paragraph.scrollHeight <= paragraph.clientHeight + 1 : null,
            firstAssistantFont: paragraph ? parseFloat(getComputedStyle(paragraph).fontSize) : null,
            firstAssistantName: assistant?.querySelector('strong')?.textContent ?? null,
            scrollMode: getComputedStyle(messages).overflowY,
            separateTransport: !panel.contains(transport) && !messages.contains(transport),
            suggestionsInComposer: composer.contains(suggestions),
            documentWidth: document.documentElement.scrollWidth,
        };
    }, { panelId, transportId, meterId, messagesId, composerId, suggestionsId, inputId });
}

function checkLayout(metrics, name, kind, viewport) {
    assert.ok(metrics, name + ' has each mobile chat zone and composer control');
    const { panel, transport, meter, tools, messages, composer, input, mic, send, chips, assistant } = metrics;
    assert.ok(metrics.documentWidth <= viewport.width + 1, name + ' has no document-wide horizontal scroll (width: ' + metrics.documentWidth + ')');
    assert.ok(metrics.separateTransport, name + ' places transport outside the conversation card');
    assert.ok(meter.height > 0, name + ' shows the spectrum and meters before opening the keyboard');
    assert.ok(metrics.suggestionsInComposer, name + ' locates suggestions inside the composer');
    assert.ok(['auto', 'scroll'].includes(metrics.scrollMode), name + ' scrolls the conversation internally');
    assert.ok(messages.height > 0 && messages.bottom <= composer.top + 1, name + ' preserves room for messages above the composer');
    assert.ok(transport.height >= 47.5 && tools.length === 3 && tools.every(key => key.height >= 43.5 && key.width >= 43.5),
        name + ' has exactly three 44 px transport keys');
    assert.ok(tools.every(key => Math.abs(key.width - tools[0].width) < 1 && Math.abs(key.top - tools[0].top) < 1),
        name + ' has evenly sized, single-row transport keys');
    assert.ok(tools.slice(1).every((key, index) => Math.abs(key.left - tools[index].right - 8) < 1.5),
        name + ' separates transport keys by 8 px');
    assert.ok(chips.length >= quickIdeas.length && chips.every(chip => Math.abs(chip.top - chips[0].top) < 1),
        name + ' keeps suggestions in one row');
    assert.ok(chips.every(chip => chip.height >= 35.5 && chip.height <= 44.5), name + ' uses compact suggestion chips');
    assert.ok(input.height >= 43.5 && mic.width >= 43.5 && mic.height >= 43.5 && send.width >= 43.5 && send.height >= 43.5,
        name + ' gives the field, microphone and Generate touch-sized targets');
    assert.ok(Math.min(input.bottom, mic.bottom, send.bottom) > Math.max(input.top, mic.top, send.top),
        name + ' keeps the field, microphone and Generate in one row');
    if (kind === 'landscape') {
        assert.ok(transport.right <= panel.left + 1 && meter.right <= panel.left + 1,
            name + ' places the chat to the right of the deck, spectrum and transport');
    } else if (kind === 'portrait') {
        assert.ok(transport.bottom <= panel.top + 1, name + ' separates chat and transport vertically');
    }
    assert.ok(assistant && metrics.firstAssistantFull && assistant.top >= messages.top - 1 && assistant.bottom <= messages.bottom + 1,
        name + ' leaves the whole first assistant message inside the visible conversation '
        + JSON.stringify({ assistant, messages, fullText: metrics.firstAssistantFull }));
    assert.ok(metrics.firstAssistantFont >= 15 && metrics.firstAssistantFont <= 16.5, name + ' uses readable assistant text');
    assert.match(metrics.firstAssistantName ?? '', /^StrudelAI$/i, name + ' identifies the assistant');
    assert.ok(assistant.width <= messages.width * 0.88 + 1, name + ' caps the assistant bubble width');
}

async function checkEditorInteraction(page, name, unblockFirstReply) {
    const panel = page.getByTestId(panelId);
    const transport = page.getByTestId(transportId);
    const messages = page.getByTestId(messagesId);
    const field = page.locator('#' + inputId);
    const mic = panel.getByRole('button', { name: /dictat|microphone|voice input/i });
    const send = panel.locator('button[type="submit"]');
    const deck = transport.getByRole('button', { name: /^Deck$/ });
    const deckSheet = page.getByRole('dialog', { name: 'Deck controls' });

    assert.ok(await send.isDisabled(), name + ' disables Generate for an empty field');
    await field.fill(' \n ');
    assert.ok(await send.isDisabled(), name + ' disables Generate for a whitespace-only prompt');
    await deck.click();
    await deckSheet.waitFor({ state: 'visible' });
    assert.ok(await deckSheet.getByRole('spinbutton', { name: 'Deck tempo in beats per minute' }).isVisible(),
        name + ' preserves Deck controls');
    const deckFonts = await deckSheet.locator('input, textarea, select').evaluateAll(controls =>
        controls.filter(control => control.getBoundingClientRect().height > 0)
            .map(control => parseFloat(getComputedStyle(control).fontSize)));
    assert.ok(deckFonts.length > 0 && deckFonts.every(size => size >= 16), name + ' prevents focus zoom in Deck fields');
    await page.keyboard.press('Escape');
    await deckSheet.waitFor({ state: 'hidden' });

    await mic.click();
    await panel.getByRole('button', { name: 'Stop dictation' }).waitFor({ state: 'visible' });
    const transcript = 'A mellow 90 BPM house groove';
    await page.evaluate(text => window.qaFinishDictation(text), transcript);
    await page.waitForFunction(({ inputId, transcript }) => document.getElementById(inputId)?.value === transcript,
        { inputId, transcript });

    await panel.getByRole('button', { name: 'Use example', exact: true }).click();
    assert.ok((await field.inputValue()).length > 0, name + ' lets Use example populate the visible composer');

    const measureFieldHeight = async () => (await field.boundingBox()).height;
    await field.fill('One');
    const oneLine = await measureFieldHeight();
    await field.fill('One\nTwo\nThree\nFour');
    const fourLines = await measureFieldHeight();
    await field.fill('One\nTwo\nThree\nFour\nFive\nSix\nSeven');
    const sevenLines = await measureFieldHeight();
    assert.ok(fourLines > oneLine + 20, name + ' grows past one line');
    assert.ok(sevenLines <= fourLines + 1, name + ' caps the composer at four lines');

    const prompt = 'Mobile chat layout fixture\nKeep the second line';
    await field.fill('Mobile chat layout fixture');
    await field.press('Shift+Enter');
    await page.keyboard.insertText('Keep the second line');
    assert.equal(await field.inputValue(), prompt);
    assert.ok(await send.isEnabled(), name + ' enables Generate for nonempty text');
    const [request] = await Promise.all([page.waitForRequest('**/api/agent'), field.press('Enter')]);
    await panel.getByRole('button', { name: 'Generando…', exact: true }).waitFor({ state: 'visible' });
    assert.equal(await send.getAttribute('aria-busy'), 'true', name + ' announces generation from the icon button');
    assert.ok(await send.isDisabled(), name + ' suppresses duplicate Generate while busy');
    assert.equal(request.postDataJSON().prompt, prompt, name + ' sends the original multiline prompt');
    unblockFirstReply();
    const firstReply = messages.getByText('Fixture reply 1. Your next music request can build on this mix.', { exact: true });
    await firstReply.waitFor({ state: 'visible' });
    const user = messages.locator('article[data-role="user"]').first();
    assert.ok((await user.boundingBox()).x > (await firstReply.boundingBox()).x, name + ' aligns user right and assistant left');

    for (let index = 2; index <= 4; index++) {
        await field.fill('Mobile chat follow-up ' + index);
        await field.press('Enter');
        await messages.getByText('Fixture reply ' + index + '. Your next music request can build on this mix.', { exact: true })
            .waitFor({ state: 'visible' });
    }
    await page.waitForFunction(id => {
        const list = document.querySelector('[data-testid="' + id + '"]');
        return list && list.scrollHeight > list.clientHeight && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 2;
    }, messagesId);
}

async function checkKeyboardLayout(page, name, keyboardHeight, draft, capture = false) {
    const field = page.locator('#' + inputId);
    await field.fill(draft);
    await field.focus();
    const offsetTop = 12;
    await page.evaluate(({ height, top }) => window.qaResizeHomeViewport(height, top), { height: keyboardHeight, top: offsetTop });
    await page.waitForFunction(({ panelId, messagesId, inputId }) => {
        const el = document.querySelector('[data-testid="' + panelId + '"]');
        const list = document.querySelector('[data-testid="' + messagesId + '"]');
        const field = document.getElementById(inputId);
        const send = el?.querySelector('button[type="submit"]');
        const mic = el?.querySelector('button[aria-label*="dictat" i],button[aria-label*="microphone" i],button[aria-label*="voice input" i]');
        const top = visualViewport.offsetTop;
        const bottom = top + visualViewport.height;
        return [field, send, mic].every(control => {
            if (!control) return false;
            const rect = control.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return rect.top >= top - 1 && rect.bottom <= bottom + 1 && control.contains(hit);
        }) && list && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 2;
    }, { panelId, messagesId, inputId });
    assert.equal(await field.inputValue(), draft, name + ' preserves the draft in a ' + keyboardHeight + ' px visual viewport');
    if (screenshotDir && capture) await page.screenshot({ path: join(screenshotDir, 'keyboard-' + name + '.png'), animations: 'disabled' });
    await page.evaluate(() => window.qaResizeHomeViewport(null));
    await field.blur();
}

async function openFixturePage(context, viewport, shortReplies = false) {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.setViewportSize(viewport);
    let replyIndex = 0;
    let unblockFirstReply;
    const firstReplyReady = new Promise(resolve => { unblockFirstReply = resolve; });
    await page.addInitScript(installMobileFixtures);
    await page.route('**/api/complete', route => route.fulfill({ json: { completion: '' } }));
    await page.route('**/api/agent', async route => {
        const index = ++replyIndex;
        if (index === 1) await Promise.race([firstReplyReady, delay(20000, undefined, { ref: false })]);
        const message = shortReplies
            ? (index === 1 ? 'Let’s start with drums.' : 'A soft bass works.')
            : 'Fixture reply ' + index + '. Your next music request can build on this mix.';
        await route.fulfill({ json: { type: 'chat', message } });
    });
    try {
        await page.goto(app.href, { waitUntil: 'commit', timeout: 60000 });
        await page.getByTestId(panelId).waitFor({ state: 'visible', timeout: 45000 });
    } catch (error) {
        await page.close();
        throw error;
    }
    return { page, unblockFirstReply };
}

async function prepareKeyboardTranscript(page, unblockFirstReply) {
    const field = page.locator('#' + inputId);
    const messages = page.getByTestId(messagesId);
    unblockFirstReply();
    await field.fill('Start a beat');
    await field.press('Enter');
    await messages.getByText('Let’s start with drums.', { exact: true }).waitFor();
    await field.fill('Add some bass');
    await field.press('Enter');
    await messages.getByText('A soft bass works.', { exact: true }).waitFor();
    await field.blur();
}

async function waitForViewportPaint(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function keyboardMetrics(page) {
    return page.evaluate(({ viewportId, panelId, transportId, messagesId, composerId, suggestionsId, inputId }) => {
        const select = id => document.querySelector('[data-testid="' + id + '"]');
        const root = document.documentElement;
        const panel = select(panelId);
        const shell = select(viewportId);
        const composer = select(composerId);
        const transport = select(transportId);
        const messages = select(messagesId);
        const suggestions = select(suggestionsId);
        const field = document.getElementById(inputId);
        const mic = composer.querySelector('button[aria-label*="dictat" i],button[aria-label*="microphone" i],button[aria-label*="voice input" i]');
        const send = composer.querySelector('button[type="submit"]');
        const chips = [...suggestions.querySelectorAll('button')].map(chip => chip.getBoundingClientRect());
        const controls = [field, mic, send].map(control => control.getBoundingClientRect());
        const messageBox = messages.getBoundingClientRect();
        const messageCards = [...messages.querySelectorAll('article[data-role]')].map(article => {
            const rect = article.getBoundingClientRect();
            const content = article.querySelector('p');
            return {
                text: content.textContent,
                complete: rect.top >= messageBox.top - 1 && rect.bottom <= messageBox.bottom + 1
                    && content.scrollHeight <= content.clientHeight + 1,
                fontSize: parseFloat(getComputedStyle(content).fontSize),
            };
        });
        return {
            transport: transport.getBoundingClientRect().toJSON(),
            composer: composer.getBoundingClientRect().toJSON(),
            controls: controls.map(rect => rect.toJSON()),
            fieldFont: parseFloat(getComputedStyle(field).fontSize),
            documentWidth: root.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            bodyOverflow: getComputedStyle(document.body).overflowY,
            xOverflow: [root, document.body, panel].map(el => getComputedStyle(el).overflowX),
            xContained: [shell, panel, composer, transport, field, mic, send].every(el => {
                const rect = el.getBoundingClientRect();
                return rect.left >= -1 && rect.right <= innerWidth + 1;
            }),
            scroll: { x: window.scrollX, y: window.scrollY },
            viewportScale: visualViewport.scale,
            viewportTop: visualViewport.offsetTop,
            viewportBottom: visualViewport.offsetTop + visualViewport.height,
            snapType: getComputedStyle(suggestions).scrollSnapType,
            chipAlignment: chips.every(chip => Math.abs(chip.top - chips[0].top) <= 1
                && chip.height >= 35.5 && chip.height <= 36.5),
            messageCards,
            scrollFromNewest: Math.abs(messages.scrollHeight - messages.clientHeight - messages.scrollTop),
        };
    }, { viewportId: 'home-viewport', panelId, transportId, messagesId, composerId, suggestionsId, inputId });
}

function assertPortraitKeyboard(metrics, scenario, name) {
    const { width, safeTop } = scenario;
    const { controls, composer, transport, viewportTop, viewportBottom } = metrics;
    assert.equal(metrics.viewportScale, 1, name + ' does not zoom the page when typing');
    assert.ok(metrics.fieldFont >= 16, name + ' keeps the text field at least 16px to avoid Safari focus zoom');
    assert.ok(metrics.xContained && metrics.documentWidth <= width + 1 && metrics.bodyWidth <= width + 1,
        name + ' keeps content within both screen edges ' + JSON.stringify(metrics));
    assert.ok(metrics.xOverflow.every(overflow => ['clip', 'hidden'].includes(overflow)), name + ' clips horizontal page overflow');
    assert.equal(metrics.bodyOverflow, 'hidden', name + ' locks body scrolling while the text field has focus');
    assert.deepEqual(metrics.scroll, { x: 0, y: 0 }, name + ' resists whole-page scrolling');
    assert.ok(transport.top >= viewportTop + safeTop - 1 && transport.height >= 47.5 && transport.height <= 48.5,
        name + ' places the 48px transport below the status area ' + JSON.stringify({ transport, viewportTop, safeTop }));
    assert.ok(composer.bottom <= viewportBottom + 1 && composer.bottom >= viewportBottom - 12,
        name + ' anchors the composer just above the keyboard ' + JSON.stringify({ composer, viewportBottom }));
    assert.ok(controls.every(rect => rect.height >= 43.5 && rect.top >= viewportTop && rect.bottom <= viewportBottom + 1)
        && Math.max(...controls.map(rect => rect.top)) < Math.min(...controls.map(rect => rect.bottom)),
        name + ' makes the three controls reachable in a single row');
    assert.ok(metrics.chipAlignment && /^(x|inline) /.test(metrics.snapType),
        name + ' keeps 36px suggestions in one scroll-snapping row');
    assert.ok(metrics.scrollFromNewest <= 2, name + ' keeps the chat at the newest message');
    assert.ok(metrics.messageCards.slice(-3).length === 3
        && metrics.messageCards.slice(-3).every(card => card.complete && card.fontSize === 16),
        name + ' shows the latest three short messages in full at 16px ' + JSON.stringify(metrics));
}

async function checkPortraitKeyboardSuite(context) {
    if (!portraitKeyboardCases.length) return 0;
    const { page, unblockFirstReply } = await openFixturePage(context, portraitKeyboardCases[0], true);
    const field = page.locator('#' + inputId);
    let failed = 0;
    try {
        const meta = await page.locator('meta[name="viewport"]').getAttribute('content');
        const viewport = Object.fromEntries(meta.split(',').map(entry => entry.trim().split(/\s*=\s*/, 2)));
        assert.equal(viewport.width, 'device-width');
        assert.equal(Number(viewport['initial-scale']), 1);
        assert.equal(viewport['viewport-fit'], 'cover');
        assert.ok(!viewport['maximum-scale'] || Number(viewport['maximum-scale']) > 1, 'panning fix preserves pinch zoom');
        assert.notEqual(viewport['user-scalable'], 'no');
        const device = engineName === 'chromium' ? await context.newCDPSession(page) : undefined;
        await prepareKeyboardTranscript(page, unblockFirstReply);
        for (const scenario of portraitKeyboardCases) {
            const { width, height, visualHeight, safeTop } = scenario;
            const name = width + 'x' + height + ' keyboard (' + visualHeight + 'px visible)';
            try {
                await page.setViewportSize({ width, height });
                // WebKit on desktop exposes the safe-area variables as zero and lacks CDP.
                if (device) {
                    await device.send('Emulation.setSafeAreaInsetsOverride', {
                        insets: { top: safeTop, topMax: safeTop, left: 0, leftMax: 0, right: 0, rightMax: 0, bottom: 34, bottomMax: 34 },
                    });
                } else {
                    await page.evaluate(top => {
                        document.documentElement.style.setProperty('--safe-top', top + 'px');
                        document.documentElement.style.setProperty('--safe-bottom', '34px');
                    }, safeTop);
                }
                await field.tap();
                await page.locator('html[data-home-keyboard-focus]').waitFor({ state: 'attached' });
                await field.fill('Add bass');
                await page.evaluate(h => window.qaResizeHomeViewport(h), visualHeight);
                await page.getByTestId(meterId).waitFor({ state: 'hidden' });
                await waitForViewportPaint(page);
                assertPortraitKeyboard(await keyboardMetrics(page), scenario, name + ' on resize');

                // Safari can report a pan as only a VisualViewport scroll event.
                await page.evaluate(h => {
                    window.scrollTo(51, 72);
                    window.qaResizeHomeViewport(h, 12, 9, 'scroll');
                }, visualHeight);
                await waitForViewportPaint(page);
                assertPortraitKeyboard(await keyboardMetrics(page), scenario, name + ' on pan');
                if (screenshotDir) {
                    await page.screenshot({
                        path: join(screenshotDir, 'keyboard-open-' + width + 'x' + height + '-simulated.png'),
                        animations: 'disabled',
                        clip: { x: 0, y: 12, width, height: visualHeight },
                    });
                }
                console.log('PASS ' + engineName + ' ' + name);
            } catch (error) {
                failed++;
                console.error('FAIL ' + engineName + ' ' + name, error);
            } finally {
                await field.blur();
                await page.evaluate(() => window.qaResizeHomeViewport(null));
                await page.locator('html[data-home-keyboard-focus]').waitFor({ state: 'detached' });
            }
        }
    } finally {
        await page.close();
    }
    return failed;
}

const phone = devices['iPhone 13'];
const context = await browser.newContext({ ...phone, deviceScaleFactor: 1, reducedMotion: 'reduce' });
let failedCases = 0;
let geometryPage;
console.log('Checking ' + (keyboardOnly ? 0 : layoutCases.length) + ' Home chat layouts and '
    + portraitKeyboardCases.length + ' keyboard scenarios in ' + engineName);
try {
    for (const { width, height, kind, interactive } of keyboardOnly ? [] : layoutCases) {
        const name = width + 'x' + height + '-' + kind;
        const viewport = { width, height };
        let page;
        try {
            let unblockFirstReply;
            if (interactive || !geometryPage) {
                ({ page, unblockFirstReply } = await openFixturePage(context, viewport));
                if (!interactive) geometryPage = page;
            } else {
                page = geometryPage;
                await page.setViewportSize(viewport);
                const field = page.locator('#' + inputId);
                await field.fill('');
                await field.blur();
                await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, viewport);
            }
            const panel = page.getByTestId(panelId);
            await panel.waitFor({ state: 'visible' });
            if (kind === 'tablet-landscape') {
                assert.ok(await panel.locator('#' + inputId).isVisible(), name + ' keeps the Home prompt visible after tablet rotation');
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width + 1, name + ' has no page overflow');
            } else {
                const transport = page.getByTestId(transportId);
                await page.getByTestId(meterId).waitFor({ state: 'visible' });
                for (const label of ['Play', 'Stop', 'Deck']) {
                    assert.ok(await transport.getByRole('button', { name: label, exact: true }).isVisible(), name + ' retains ' + label);
                }
                const suggestions = page.getByTestId(suggestionsId);
                await suggestions.waitFor({ state: 'visible' });
                for (const idea of quickIdeas) assert.ok(await suggestions.getByRole('button', { name: idea }).isVisible(), name + ' retains ' + idea);
                checkLayout(await layoutMetrics(page), name, kind, viewport);
                const scrollX = await suggestions.evaluate(node => {
                    const strip = [node, ...node.querySelectorAll('*')].find(el => el.scrollWidth > el.clientWidth + 2
                        && ['auto', 'scroll'].includes(getComputedStyle(el).overflowX));
                    if (!strip) return null;
                    strip.scrollLeft = strip.scrollWidth;
                    const endPosition = strip.scrollLeft;
                    strip.scrollLeft = 0;
                    return endPosition;
                });
                if (width <= 430) assert.ok(scrollX > 0, name + ' allows horizontal suggestion scrolling');
                if (screenshotDir) {
                    await panel.locator('#' + inputId).scrollIntoViewIfNeeded();
                    await page.screenshot({ path: join(screenshotDir, 'after-' + name + '.png'), animations: 'disabled' });
                }
                if (interactive) await checkEditorInteraction(page, name, unblockFirstReply);
                const keyboardHeight = Math.min(height - 115, height > 500 ? 420 : 245);
                await checkKeyboardLayout(page, name, keyboardHeight, 'Editable above the keyboard', interactive);
                if (width === 390 && kind === 'portrait') {
                    await checkKeyboardLayout(page, name, 210, 'First line\nSecond line\nThird line\nFourth line');
                }
            }
            console.log('PASS ' + engineName + ' ' + name);
        } catch (error) {
            failedCases++;
            console.error('FAIL ' + engineName + ' ' + name, error);
        } finally {
            if (interactive) await page?.close();
        }
    }
    failedCases += await checkPortraitKeyboardSuite(context);
    if (screenshotDir) console.log('Visual evidence in ' + screenshotDir);
} finally {
    await context.close();
    await browser.close();
}
if (failedCases) process.exitCode = 1;
