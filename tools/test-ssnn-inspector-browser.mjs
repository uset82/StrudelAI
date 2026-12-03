// Run against local Studio: node tools/test-ssnn-inspector-browser.mjs http://127.0.0.1:3000
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Use a local Studio.');
base.hash = 'studio=ssnn';
const executablePath = process.env.AETHER_QA_BROWSER ?? (process.platform === 'win32' ? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync) : undefined);
const artifacts = process.env.AETHER_QA_ARTIFACTS;
if (artifacts) await mkdir(artifacts, { recursive: true });

const desktop = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
try {
    const page = await desktop.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: 'reduce' });
    await page.addInitScript(() => {
        let workerTicks = 0;
        let neuralMeshDraws = 0;
        let neuralBurstDraws = 0;
        let neuralSparkDraws = 0;
        window.qaSsnnInspectorTicks = () => workerTicks;
        window.qaSsnnInspectorDraws = () => neuralMeshDraws;
        window.qaSsnnBurstDraws = () => neuralBurstDraws;
        window.qaSsnnSparkDraws = () => neuralSparkDraws;
        const originalGradient = CanvasRenderingContext2D.prototype.createRadialGradient;
        CanvasRenderingContext2D.prototype.createRadialGradient = function (...args) {
            if (this.canvas.closest('[data-ssnn-inspector-view="2d"]')) neuralBurstDraws++;
            return originalGradient.apply(this, args);
        };
        const OriginalWorker = window.Worker;
        window.Worker = class extends OriginalWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener('message', ({ data }) => {
                    if (data?.type === 'TICK' && data.visualSpikes?.length === 960) workerTicks++;
                });
            }
        };
        const originalDraw = WebGL2RenderingContext.prototype.drawArraysInstanced;
        WebGL2RenderingContext.prototype.drawArraysInstanced = function (...args) {
            if (args[3] === 960) neuralMeshDraws++;
            return originalDraw.apply(this, args);
        };
        const originalPoints = WebGL2RenderingContext.prototype.drawArrays;
        WebGL2RenderingContext.prototype.drawArrays = function (mode, first, count) {
            if (mode === this.POINTS && count >= 33 && count <= 97
                && this.canvas.closest('[data-ssnn-inspector-view="3d"]')) neuralSparkDraws++;
            return originalPoints.call(this, mode, first, count);
        };
    });
    await page.goto(base.href);
    const open = page.getByRole('button', { name: 'Expand inspector' });
    await open.click({ timeout: 45_000 });
    const dialog = page.getByRole('dialog', { name: 'Living Neural Network' });
    const source = dialog.locator('[data-ssnn-inspector-source]');
    assert.equal(await source.innerText(), 'Stopped');
    const layer = dialog.getByLabel('Layer', { exact: true });
    const neuron = dialog.getByLabel('Neuron', { exact: true });
    await layer.selectOption('18');
    await neuron.selectOption('22');
    const canvas = dialog.locator('[data-ssnn-inspector-view="3d"] canvas');
    await canvas.waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => window.qaSsnnInspectorDraws() > 0);
    const beforeOrbit = await canvas.screenshot({ animations: 'disabled' });
    if (artifacts) await page.screenshot({ path: join(artifacts, 'inspector-desktop.png') });
    const box = await canvas.boundingBox();
    assert.ok(box && box.width > 600 && box.height > 300);
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.48);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.54, { steps: 5 });
    await page.mouse.up();
    const afterOrbit = await canvas.screenshot({ animations: 'disabled' });
    assert.ok(!beforeOrbit.equals(afterOrbit), 'Orbit drag must change the rendered frame');
    assert.equal(await layer.inputValue(), '18');
    assert.equal(await neuron.inputValue(), '22');
    if (artifacts) await page.screenshot({ path: join(artifacts, 'inspector-orbit.png') });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await open.evaluate(element => element === document.activeElement), true);

    await page.getByRole('button', { name: 'Run SSNN', exact: true }).click();
    const stop = page.getByRole('button', { name: 'Stop SSNN', exact: true });
    await stop.waitFor();
    await open.click();
    assert.equal(await source.innerText(), 'Live activity');
    await dialog.getByRole('button', { name: '2D', exact: true }).click();
    await dialog.locator('[data-ssnn-inspector-view="2d"] canvas').waitFor();
    await page.waitForFunction(() => window.qaSsnnInspectorTicks() > 0
        && /^\d+%$/.test(document.querySelector('[aria-label="Selected activity"]')?.value ?? ''));
    const trace = dialog.getByRole('region', { name: 'Neuron model' });
    await trace.locator('canvas[data-neuron-samples]').waitFor();
    await page.waitForFunction(() => {
        const canvas = document.querySelector('dialog canvas[data-neuron-samples]');
        return Number(canvas?.dataset.neuronSamples) >= 25 && Number(canvas?.dataset.neuronResets) > 0;
    });
    assert.match(await trace.innerText(), /Layer 19 · Neuron 23/);
    assert.match(await trace.getByLabel('Selected neuron voltage').evaluate(element => element.value), /^\d+\.\d{2}$/);
    const effects = dialog.getByRole('button', { name: 'Spike effects' });
    assert.equal(await effects.count(), 0, 'Reduced motion removes the burst control.');
    assert.equal(await page.evaluate(() => window.qaSsnnBurstDraws()), 0, 'Reduced motion suppresses live bursts.');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await effects.waitFor();
    assert.equal(await effects.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(() => window.qaSsnnBurstDraws() > 0);
    if (artifacts) await page.screenshot({ path: join(artifacts, 'inspector-running.png') });
    await effects.click();
    assert.equal(await effects.getAttribute('aria-pressed'), 'false');
    const pausedEffects = await page.evaluate(() => ({ ticks: window.qaSsnnInspectorTicks(), draws: window.qaSsnnBurstDraws() }));
    await page.waitForFunction(({ ticks }) => window.qaSsnnInspectorTicks() >= ticks + 20, pausedEffects);
    assert.equal(await page.evaluate(() => window.qaSsnnBurstDraws()), pausedEffects.draws, 'The effects switch stops only the burst animation.');
    await dialog.getByRole('button', { name: '3D', exact: true }).click();
    await canvas.waitFor();
    assert.equal(await page.evaluate(() => window.qaSsnnSparkDraws()), 0, 'Disabling effects also stops 3D sparks.');
    await effects.click();
    await page.waitForFunction(() => window.qaSsnnSparkDraws() > 0);
    if (artifacts) await page.screenshot({ path: join(artifacts, 'inspector-3d-burst.png') });
    await page.keyboard.press('Escape');
    await stop.click();
    await open.click();
    assert.equal(await source.innerText(), 'Stopped');
    assert.equal(await dialog.locator('[aria-label="Selected activity"]').evaluate(element => element.value), '—');
    assert.equal(await trace.getByLabel('Selected neuron voltage').evaluate(element => element.value), '—');
    console.log('SSNN inspector desktop passed: 3D orbit, live membrane potential with resets, real worker ticks, no playback interruption, stopped readout, Escape and focus return.');
} finally {
    await desktop.close();
}

const mobile = await chromium.launch({ executablePath, args: ['--disable-webgl', '--disable-webgl2'] });
try {
    const page = await mobile.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
    await page.goto(base.href);
    await page.getByRole('button', { name: 'Expand inspector' }).tap({ timeout: 45_000 });
    const dialog = page.getByRole('dialog', { name: 'Living Neural Network' });
    await dialog.locator('[data-ssnn-inspector-view="2d"] canvas').waitFor({ timeout: 45_000 });
    assert.equal(await dialog.getByRole('button', { name: '3D', exact: true }).isDisabled(), true);
    assert.equal(await dialog.getByRole('button', { name: '2D', exact: true }).getAttribute('aria-pressed'), 'true');
    const layer = dialog.getByLabel('Layer', { exact: true });
    await layer.selectOption('31');
    assert.equal(await layer.inputValue(), '31');
    assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth), true);
    if (artifacts) await page.screenshot({ path: join(artifacts, 'inspector-fallback-390.png') });
    await dialog.getByRole('button', { name: 'Close inspector' }).tap();
    await dialog.waitFor({ state: 'hidden' });
    console.log('SSNN inspector fallback passed: 390px touch, 2D with WebGL disabled, Layer 32 and no horizontal overflow.');
} finally {
    await mobile.close();
}
