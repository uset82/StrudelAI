import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertCold, evidenceRoot, launchGardenBrowser } from './garden3d-browser.mjs';

const output = join(evidenceRoot, 'perf');
await mkdir(output, { recursive: true });
const qa = await launchGardenBrowser({ origin: process.argv[2], headed: true });
const { page } = qa;
const report = { viewports: [] };
const passes = [];
await qa.context.addInitScript(() => {
    const state = { calls: 0, triangles: 0, contexts: 0 };
    window.__gardenQaGl = {
        reset() { state.calls = 0; state.triangles = 0; },
        snapshot() { return { calls: state.calls, triangles: state.triangles, contexts: state.contexts }; },
    };
    const prototypes = [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype].filter(Boolean);
    const triangleCount = (context, mode, count, instances = 1) => {
        if (mode === context.TRIANGLES) return Math.floor(count / 3) * instances;
        if (mode === context.TRIANGLE_STRIP || mode === context.TRIANGLE_FAN) return Math.max(0, count - 2) * instances;
        return 0;
    };
    const methods = [
        ['drawArrays', (_ctx, args) => [args[0], args[2], 1]],
        ['drawElements', (_ctx, args) => [args[0], args[1], 1]],
        ['drawArraysInstanced', (_ctx, args) => [args[0], args[2], args[3]]],
        ['drawElementsInstanced', (_ctx, args) => [args[0], args[1], args[4]]],
    ];
    for (const proto of prototypes) for (const [name, read] of methods) {
        const original = proto[name];
        if (typeof original !== 'function' || original.__gardenQaWrapped) continue;
        const wrapped = function (...args) {
            state.calls++;
            const [mode, count, instances] = read(this, args);
            state.triangles += triangleCount(this, mode, count, instances);
            return original.apply(this, args);
        };
        Object.defineProperty(wrapped, '__gardenQaWrapped', { value: true });
        try { Object.defineProperty(proto, name, { configurable: true, writable: true, value: wrapped }); }
        catch { /* A browser may expose native methods as non-configurable. */ }
    }
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        const context = originalGetContext.call(this, type, ...args);
        if (context && /^(?:webgl|webgl2|experimental-webgl)$/i.test(String(type)) && !this.dataset.gardenQaCounted) {
            this.dataset.gardenQaCounted = 'true';
            state.contexts++;
        }
        return context;
    };
});
try {
    for (const [width, height] of [[1920, 1080], [1440, 900]]) {
        const viewport = { width, height };
        await qa.open('garden', viewport);
        assertCold(await qa.activity());
        const scene = await qa.waitForGarden3d();
        const data = { width, height, states: {} };
        report.viewports.push(data);
        if (!scene || !['r3f', 'webgl'].includes(scene.renderer)) {
            data.status = 'pending feature';
            data.reason = 'A live WebGL renderer is required to measure the instrument.';
            continue;
        }
        const cdp = await qa.context.newCDPSession(page);
        async function sample(name, gesture = null, checkBudgets = true) {
            await page.evaluate(() => window.__gardenQaGl?.reset());
            const samples = page.evaluate(() => new Promise(resolve => {
                const samples = [];
                let first, last, frames = 0;
                const frame = now => {
                    frames++;
                    first ??= now;
                    if (last !== undefined) samples.push(now - last);
                    last = now;
                    if (now - first < 5000) requestAnimationFrame(frame);
                    else resolve({ samples, frames, info: window.__garden3d?.info ?? window.__gardenQaGl?.snapshot(),
                        perFrame: Boolean(window.__garden3d?.info), quality: window.__garden3d?.quality ?? document.querySelector('[data-garden-plant-scene]')?.dataset.renderer ?? 'unreported' });
                };
                requestAnimationFrame(frame);
            }));
            await gesture?.();
            const { samples: intervals, frames, info: measured, quality, perFrame } = await samples;
            const sorted = [...intervals].sort((a, b) => a - b);
            const triangleLimit = quality === 'high' ? 250000 : 120000;
            const info = measured && { ...measured, calls: measured.calls / (perFrame ? 1 : frames), triangles: measured.triangles / (perFrame ? 1 : frames),
                frames, totalCalls: measured.calls, totalTriangles: measured.triangles };
            const result = { fps: intervals.length * 1000 / intervals.reduce((a, b) => a + b, 0),
                p95FrameMs: sorted[Math.floor(sorted.length * .95)], info, quality,
                budgetsPass: info?.calls <= 90 && info?.triangles <= triangleLimit };
            data.states[name] = result;
            if (checkBudgets) passes.push(result.budgetsPass);
        }
        async function drag(start, finish) {
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            try {
                for (let i = 0; i < 24; i++) {
                    const progress = i < 12 ? i / 12 : (24 - i) / 12;
                    await page.mouse.move(start.x + (finish.x - start.x) * progress, start.y + (finish.y - start.y) * progress);
                    await page.waitForTimeout(195);
                }
            } finally { await page.mouse.up(); }
        }
        const browserCdp = await qa.browser.newBrowserCDPSession();
        const gpu = await browserCdp.send('SystemInfo.getInfo').catch(() => null);
        await browserCdp.detach();
        // Read the renderer attached to an existing canvas. Do not request a new context.
        data.devices = gpu?.gpu.devices.map(({ vendorString, deviceString }) => ({ vendorString, deviceString })) ?? [];
        await sample('idle');
        const controls = page.locator('.wb-transport');
        await controls.getByRole('button', { name: 'Play', exact: true }).click();
        try { await sample('transport'); }
        finally { await controls.getByRole('button', { name: 'Stop', exact: true }).click(); }
        const ring = (await qa.waitForGarden3d()).ringScreen;
        const bulb = page.locator('#garden-radial-control');
        let contact;
        for (const radius of [.35, .30, .25, .20, .15]) {
            await page.mouse.move(ring.cx, ring.cy - ring.r * radius);
            if (await bulb.getAttribute('data-hover-branch') === '0') {
                contact = { x: ring.cx, y: ring.cy - ring.r * radius };
                break;
            }
        }
        if (!contact) throw new Error('Playable C branch could not be found for the frame-rate gesture.');
        await sample('drag', () => drag(contact, { x: contact.x, y: contact.y - ring.r * .30 }));
        const knob = (await qa.waitForGarden3d()).knobs.tuningCents;
        await sample('knob', () => drag({ x: knob.cx, y: knob.cy }, { x: knob.cx, y: knob.cy - 70 }));

        async function memory() {
            await cdp.send('HeapProfiler.collectGarbage');
            return page.evaluate(() => ({ heap: performance.memory?.usedJSHeapSize,
                liveGardenCanvases: document.querySelectorAll('[data-garden-plant-scene] canvas').length,
                glContextsCreated: window.__gardenQaGl?.snapshot().contexts ?? null }));
        }
        const nav = page.getByRole('navigation', { name: 'Studio workspaces' });
        async function switchWorkspace() {
            await nav.getByRole('button', { name: 'Arrange', exact: true }).click();
            await nav.getByRole('button', { name: 'Garden', exact: true }).click();
            if (!await qa.waitForGarden3d()) throw new Error('R3F did not return after changing workspaces.');
        }
        await switchWorkspace();
        const before = await memory();
        for (let i = 0; i < 10; i++) await switchWorkspace();
        const after = await memory();
        const leakPass = Number.isFinite(before.heap) && Number.isFinite(after.heap) && after.heap <= before.heap * 1.05
            && before.liveGardenCanvases === after.liveGardenCanvases;
        data.memory = { before, after, leakPass };
        passes.push(leakPass);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });
        try { await sample('under-load', () => drag(contact, { x: contact.x, y: contact.y - ring.r * .24 }), false); }
        finally { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); }
        data.qualityDowngrade = data.states.idle.quality === 'high' && data.states['under-load'].quality === 'low';
        data.qualityDowngradeStatus = data.qualityDowngrade ? 'pass' : 'not exposed by Garden renderer';
        passes.push(data.qualityDowngrade);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const reducedBulb = page.locator('#garden-radial-control');
        const reducedBox = await reducedBulb.boundingBox();
        let reducedContact;
        for (const distance of [.17, .14, .12, .1]) {
            for (const angle of [0, -.06, .06, -.12, .12]) {
                const x = reducedBox.x + reducedBox.width * (.5 + distance * Math.sin(angle));
                const y = reducedBox.y + reducedBox.height * (.5 - distance * Math.cos(angle));
                await page.mouse.move(x, y);
                if (await reducedBulb.getAttribute('data-hover-branch') !== null) { reducedContact = { x, y }; break; }
            }
            if (reducedContact) break;
        }
        if (!reducedContact) throw new Error('Reduced-motion branch could not be reached.');
        const plant = page.locator('[data-garden-plant-scene]');
        await page.waitForTimeout(100);
        const still = await plant.screenshot();
        await page.waitForTimeout(450);
        data.reducedMotion = still.equals(await plant.screenshot());
        passes.push(data.reducedMotion);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        data.status = 'measured';
    }
} finally {
    await writeFile(join(output, 'performance.json'), JSON.stringify(report, null, 2) + '\n');
    await qa.close();
}
if (report.viewports.some(entry => entry.status !== 'measured') || passes.includes(false)) process.exitCode = 1;
