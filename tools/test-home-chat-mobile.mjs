// node tools/test-home-chat-mobile.mjs http://127.0.0.1:3163 [--screenshots]
// AETHER_HOME_CHAT_BROWSER=webkit exercises the same layout in Playwright WebKit.
// Set AETHER_QA_BROWSER to use a local browser executable.
// Set AETHER_HOME_CHAT_VIEWPORT (for example, 390x844) to run one case.
// Set AETHER_HOME_CHAT_GEOMETRY_ONLY=1 to assert layout and keyboard fit using one page.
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
        offsetLeft: { get: () => native?.offsetLeft ?? 0 },
        offsetTop: { get: () => override?.offsetTop ?? native?.offsetTop ?? 0 },
        pageLeft: { get: () => native?.pageLeft ?? scrollX },
        pageTop: { get: () => scrollY + (fixture.offsetTop ?? 0) },
        scale: { get: () => native?.scale ?? 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fixture });
    window.qaResizeHomeViewport = (height, offsetTop = 0) => {
        override = height === null ? null : { height, offsetTop };
        fixture.dispatchEvent(new Event('resize'));
        fixture.dispatchEvent(new Event('scroll'));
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
        const tools = buttons(transport).map(box);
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
    assert.ok(meter.height > 0 && meter.bottom <= transport.top + 1, name + ' places the spectrum and meters above transport');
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
    if (kind === 'landscape') {
        assert.ok(transport.right <= panel.left + 1, name + ' places the chat to the right of the deck and transport');
        assert.ok(Math.min(input.bottom, send.bottom) > Math.max(input.top, send.top), name + ' keeps Generate alongside the field');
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
    await send.getByText('Generando…', { exact: true }).waitFor({ state: 'visible' });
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

async function openFixturePage(context, viewport) {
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
        await route.fulfill({ json: { type: 'chat', message: 'Fixture reply ' + index + '. Your next music request can build on this mix.' } });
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

const phone = engineName === 'webkit' ? devices['iPhone 13'] : devices['Pixel 7'];
const context = await browser.newContext({ ...phone, deviceScaleFactor: 1, reducedMotion: 'reduce' });
let failedCases = 0;
let geometryPage;
console.log('Checking ' + layoutCases.length + ' Home chat layouts in ' + engineName);
try {
    for (const { width, height, kind, interactive } of layoutCases) {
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
    if (screenshotDir) console.log('Visual evidence in ' + screenshotDir);
} finally {
    await context.close();
    await browser.close();
}
if (failedCases) process.exitCode = 1;
