import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { observeViewActivity } from './test-studio-view-browser.mjs';

export const defaultOrigin = 'http://127.0.0.1:3163';
export const evidenceRoot = process.env.GARDEN_QA_EVIDENCE ?? 'docs/design/studio-ui/verification/garden-3d/codex';
export const gardenViewports = [[1672, 941], [1920, 1080], [1440, 900], [1280, 720], [390, 844]];
const dimensions = JSON.parse(readFileSync(new URL('../docs/design/garden-3d/parts.json', import.meta.url), 'utf8'));
const rimProfile = dimensions.parts.find(part => part.name === 'Brass_Rim').profile;
// The upper edge projects beyond the SVG box under the Garden camera's oblique shear.
export const rimTopOverhang = Math.max(...rimProfile.map(([radius, height]) => radius + 0.27 * height)) / dimensions.units.frame - 0.5;

export function loopbackOrigin(input) {
    const url = new URL(input);
    assert.ok(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
    'Browser QA requires a loopback HTTP origin.');
    return url.origin;
}

function observePcm() {
    const nativeConnect = AudioNode.prototype.connect;
    const taps = new Map();
    const contexts = [];
    const observedContext = window.AudioContext;
    if (observedContext) {
        const captureContext = new Proxy(observedContext, {
            construct(target, values, newTarget) {
                const context = Reflect.construct(target, values, newTarget);
                contexts.push(context);
                return context;
            },
        });
        window.AudioContext = captureContext;
        if (window.webkitAudioContext === observedContext) window.webkitAudioContext = captureContext;
    }
    let armed = false;
    window.__gardenQaPcm = {
        start() {
            for (const tap of taps.values()) tap.chunks = [];
            armed = true;
        },
        stop() {
            armed = false;
            return [...taps.values()].map(tap => ({ sampleRate: tap.sampleRate, chunks: tap.chunks }));
        },
        clocks() {
            return contexts.filter(context => context.state !== 'closed').map(context => context.currentTime);
        },
        recordingReady() {
            return [...taps.values()].some(tap => tap.ready);
        },
    };
    AudioNode.prototype.connect = function (destination, ...args) {
        const result = nativeConnect.call(this, destination, ...args);
        const ctx = this.context;
        if (!(ctx instanceof window.AudioContext) || destination !== ctx.destination) return result;
        let tap = taps.get(ctx);
        if (!tap) {
            const input = ctx.createGain();
            tap = { input, sampleRate: ctx.sampleRate, chunks: [], ready: false };
            taps.set(ctx, tap);
            // Retain native PCM even if a software WebGL frame blocks the main thread.
            const source = `
                class GardenQaCapture extends AudioWorkletProcessor {
                    constructor() {
                        super();
                        this.pcm = new Float32Array(4096);
                        this.offset = 0;
                    }
                    process([input]) {
                        const [left, right = left] = input;
                        if (!left) return true;
                        for (let i = 0; i < left.length; i++) {
                            this.pcm[this.offset++] = left[i];
                            this.pcm[this.offset++] = right[i];
                            if (this.offset === this.pcm.length) {
                                this.port.postMessage(this.pcm, [this.pcm.buffer]);
                                this.pcm = new Float32Array(4096);
                                this.offset = 0;
                            }
                        }
                        return true;
                    }
                }
                registerProcessor('garden-qa-capture', GardenQaCapture);
            `;
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
            void ctx.audioWorklet.addModule(url).then(() => {
                const processor = new AudioWorkletNode(ctx, 'garden-qa-capture', { channelCount: 2 });
                processor.port.onmessage = ({ data }) => {
                    if (!armed || tap.chunks.length >= 1500) return;
                    const left = [], right = [];
                    for (let i = 0; i < data.length; i += 2) {
                        left.push(data[i]);
                        right.push(data[i + 1]);
                    }
                    tap.chunks.push([left, right]);
                };
                nativeConnect.call(input, processor);
                nativeConnect.call(processor, destination);
                tap.ready = true;
            }).catch(() => {}).finally(() => URL.revokeObjectURL(url));
        }
        nativeConnect.call(this, tap.input, args[0] ?? 0, 0);
        return result;
    };
}

export async function launchGardenBrowser({ origin = defaultOrigin, headed = false, disableWebGL = false } = {}) {
    const base = loopbackOrigin(origin);
    const browserCache = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,
        'ms-playwright', 'chromium-1248', 'chrome-win64', 'chrome.exe');
    const args = ['--autoplay-policy=user-gesture-required'];
    if (disableWebGL) args.push('--disable-webgl');
    else if (!headed) args.push('--use-gl=swiftshader', '--enable-unsafe-swiftshader');
    const executablePath = process.env.AETHER_QA_BROWSER;
    const launch = { headless: !headed, args };
    let browser;
    if (executablePath) browser = await chromium.launch({ ...launch, executablePath });
    else {
        try { browser = await chromium.launch({ ...launch, channel: 'msedge' }); }
        catch (error) {
            if (!browserCache || !existsSync(browserCache)) throw error;
            browser = await chromium.launch({ ...launch, executablePath: browserCache });
        }
    }
    const context = await browser.newContext({ acceptDownloads: true });
    const errors = [];
    const redact = value => value.replace(/(?:https?:\/\/[^\s)]+|(?:sk-|Bearer\s+)[\w.-]+)/gi, '[redacted]');
    await context.addInitScript(observeViewActivity);
    await context.addInitScript(observePcm);
    await context.route('**/*', route => {
        if (route.request().isNavigationRequest() && new URL(route.request().url()).origin !== base) return route.abort();
        return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', error => errors.push(redact(error.message)));
    page.on('console', message => {
        if (message.type() === 'error') errors.push(redact(message.text()));
    });
    const session = await context.newCDPSession(page);
    const room = 'garden3d-qa-' + randomUUID().slice(0, 12);
    const routes = new Set(['hub', 'code', 'arrange', 'garden', 'dj', 'ssnn', 'voice']);
    async function open(view, { width, height }, { visualQA = false } = {}) {
        assert.ok(view === 'home' || view === '/dj' || routes.has(view), 'Unknown studio view');
        errors.length = 0;
        await page.setViewportSize({ width, height });
        const url = new URL(view === '/dj' ? '/dj' : '/', base);
        if (visualQA) url.searchParams.set('visualQA', '1');
        if (view !== 'home' && view !== '/dj') {
            url.searchParams.set('room', room);
            url.hash = '#studio=' + view;
        }
        // Force a fresh document even when two URLs differ only by a fragment.
        await page.goto('about:blank');
        const response = await page.goto(url.href, { waitUntil: 'domcontentloaded' });
        assert.ok(response?.ok(), 'Could not load ' + view);
        if (view === 'home') await page.getByTestId('studio-presentation').waitFor();
        else if (view === '/dj') await page.locator('.dj-mixer').first().waitFor({ state: 'attached' });
        else await page.waitForFunction(view => {
            const selected = document.querySelector('nav[aria-label="Studio workspaces"] [aria-pressed="true"]');
            return selected?.textContent.trim().toLowerCase() === view;
        }, view);
        return url;
    }
    async function waitForGarden3d({ timeout = 12_000 } = {}) {
        try { await page.waitForFunction(() => (window.__garden3d?.ready && window.__garden3d.specimen === 'blender'
            && document.querySelector('[data-garden-3d="r3f"] canvas')?.getClientRects().length)
            || (document.querySelector('[data-garden-plant-scene][data-renderer]')
                && ['loaded', 'failed', 'unavailable'].includes(document.querySelector('[data-garden-plant-scene]')?.dataset.botanicalStatus ?? '')
                && document.querySelector('#garden-radial-control')), undefined, { timeout }); }
        catch (error) {
            if (error.name !== 'TimeoutError') throw error;
            return null;
        }
        return page.evaluate(() => {
            if (window.__garden3d?.ready) return structuredClone({
                ...window.__garden3dLayout, ...window.__garden3d,
                botanicalModel: window.__garden3d.specimen === 'blender' ? 'loaded' : null,
                botanicalCanvas: Boolean(document.querySelector('[data-garden-3d="r3f"] canvas')),
            });
            const box = element => {
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0 ? rect.toJSON() : null;
            };
            const center = rect => rect && ({ cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 });
            const scene = document.querySelector('[data-garden-plant-scene][data-renderer]');
            const ringRect = box(document.querySelector('#garden-radial-control'));
            const knobs = Object.fromEntries(['tuningCents', 'atonality', 'effect', 'releaseSeconds', 'volumeDb'].map(key => {
                const rect = box(document.querySelector(`[data-tone-control="${key}"] svg`));
                return [key, center(rect)];
            }));
            const regions = Object.fromEntries(Object.entries({
                browser: '.wb-browser', instrument: '.garden-map-well', library: '.garden-library',
                chat: '.wb-assistant', topbar: '.wb-transport',
            }).map(([name, selector]) => [name, box(document.querySelector(selector))]));
            return {
                renderer: scene.dataset.renderer,
                botanicalModel: scene.dataset.botanicalModel ?? null,
                botanicalStatus: scene.dataset.botanicalStatus ?? null,
                botanicalCanvas: Boolean(document.querySelector('[data-garden-botanical-renderer] canvas')),
                source: 'GardenPlantScene DOM/WebGL canvas',
                ringScreen: ringRect && { cx: ringRect.x + ringRect.width / 2,
                    cy: ringRect.y + ringRect.height / 2, r: Math.max(ringRect.width, ringRect.height) / 2 },
                knobs, regions,
            };
        });
    }
    async function screenshot(path) {
        await mkdir(dirname(path), { recursive: true });
        return page.screenshot({ path, animations: 'disabled', style: 'nextjs-portal { display: none !important; }' });
    }
    async function activity() {
        const { result } = await session.send('Runtime.evaluate', {
            expression: 'window.qaViewActivity', returnByValue: true, userGesture: false,
        });
        return result.value;
    }
    return { browser, context, page, open, waitForGarden3d, screenshot, activity,
        collectConsoleErrors: () => [...errors], close: () => browser.close() };
}

export function assertCold(activity) {
    assert.ok(activity, 'Cold-load spies did not install');
    for (const [name, count] of Object.entries(activity)) assert.equal(count, 0, 'Cold page created ' + name);
}

export function pcmStats(pcm) {
    let count = 0, sum = 0, peak = 0, difference = 0;
    for (const [left, right] of pcm.chunks) {
        for (let i = 0; i < left.length; i++) {
            sum += left[i] ** 2 + right[i] ** 2;
            peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
            difference += (left[i] - right[i]) ** 2;
        }
        count += left.length;
    }
    return { frames: count, rms: Math.sqrt(sum / (2 * count || 1)), peak, stereoDifference: Math.sqrt(difference / (count || 1)) };
}

export async function saveWav(path, pcm) {
    const { frames } = pcmStats(pcm);
    const data = Buffer.alloc(44 + frames * 4);
    data.write('RIFF');
    data.writeUInt32LE(data.length - 8, 4);
    data.write('WAVEfmt ', 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(2, 22);
    data.writeUInt32LE(pcm.sampleRate, 24);
    data.writeUInt32LE(pcm.sampleRate * 4, 28);
    data.writeUInt16LE(4, 32);
    data.writeUInt16LE(16, 34);
    data.write('data', 36);
    data.writeUInt32LE(frames * 4, 40);
    let offset = 44;
    for (const [left, right] of pcm.chunks) {
        for (let i = 0; i < left.length; i++) {
            data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), offset);
            data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), offset + 2);
            offset += 4;
        }
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const qa = await launchGardenBrowser({ origin: process.argv[2] });
    try {
        await qa.open('garden', { width: 1440, height: 900 });
        await qa.page.locator('#garden-radial-control').waitFor();
        const activity = await qa.activity();
        assertCold(activity);
        console.log(JSON.stringify(activity));
    } finally {
        await qa.close();
    }
}
