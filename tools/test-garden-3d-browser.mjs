import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertCold, evidenceRoot, launchGardenBrowser, pcmStats, saveWav } from './garden3d-browser.mjs';

const args = process.argv.slice(2);
const sourceCssDiagnostic = args.includes('--diagnostic-source-css');
const origin = args.find(arg => !arg.startsWith('--'));
const output = join(evidenceRoot, sourceCssDiagnostic ? 'source-css-diagnostic' : 'browser');
await mkdir(output, { recursive: true });
const report = { sourceCssDiagnostic, checks: [], pending: [] };
const viewport = { width: 1440, height: 900 };
const qa = await launchGardenBrowser({ origin });
const { page } = qa;
let interpretationRequests = 0;
await qa.context.route('**/api/garden/interpret', route => {
    interpretationRequests++;
    return route.fulfill({ json: {
        source: 'local', intent: 'variation', reply: 'Three bass variations ready.',
        names: ['Warm Sub', 'Soft Pulse', 'Deep Grain'],
        biasOverrides: { bite: 0, brightness: -.3, warmth: .75, punch: .65, space: 0, movement: -.2 },
    } });
});

async function run(name, action) {
    try {
        const result = await action();
        report.checks.push({ name, status: 'pass', ...result });
        console.log('PASS', name);
    } catch (error) {
        const message = String(error.message).replace(/https?:\/\/[^\s)]+/g, '[redacted]').slice(0, 640);
        report.checks.push({ name, status: 'fail', message });
        console.error('FAIL', name, message);
    }
}

async function record(file, action) {
    await page.evaluate(() => window.__gardenQaPcm.start());
    let tracks;
    try { await action(); }
    finally { tracks = await page.evaluate(() => window.__gardenQaPcm.stop()); }
    const [pcm] = tracks.sort((a, b) => pcmStats(b).rms - pcmStats(a).rms);
    assert.ok(pcm, 'No audible output connection was available');
    const stats = pcmStats(pcm);
    assert.ok(stats.rms > .001, 'Output was silent');
    assert.ok(stats.peak < .999, 'Native output clipped');
    await saveWav(join(output, file), pcm);
    return { ...stats, midi: estimateBassMidi(pcm) };
}

async function instrumentCssState() {
    return page.evaluate(() => {
        const transport = document.querySelector('.wb-transport');
        const layouts = [...document.styleSheets].flatMap(sheet => {
            try {
                const rules = [...sheet.cssRules];
                return [{ url: sheet.href, rules: rules.length,
                    containsTransport: rules.some(rule => rule.selectorText?.includes('.wb-transport')) }];
            } catch { return []; }
        });
        return { transport: transport ? getComputedStyle(transport).display : null, layouts };
    });
}

function estimateBassMidi({ sampleRate, chunks }) {
    const pcm = chunks.flatMap(([left, right]) => left.map((value, index) => (value + right[index]) / 2));
    let loudest = 0;
    for (let i = 1; i < pcm.length; i++) if (Math.abs(pcm[i]) > Math.abs(pcm[loudest])) loudest = i;
    // Ignore the transient/previous-note overlap after a pointer switch. Garden
    // notes settle to their pitch after the pluck attack; the earliest window
    // can otherwise report the old note or a transient partial.
    let start = Math.max(0, loudest + Math.floor(sampleRate / 12));
    let steady = pcm.slice(start, start + sampleRate / 5);
    if (steady.length < sampleRate / 16) {
        start = Math.max(0, loudest - Math.floor(sampleRate / 32));
        steady = pcm.slice(start, start + sampleRate / 5);
    }
    const window = steady.filter((_, index) => index % 4 === 0);
    const average = window.reduce((sum, value) => sum + value, 0) / window.length;
    let previous = 0, current = 0, strongest = 0, bestLag = 0;
    const rate = sampleRate / 4;
    for (let lag = Math.floor(rate / 160); lag <= Math.floor(rate / 55); lag++) {
        let next = 0;
        for (let index = lag; index < window.length; index++) next += (window[index] - average) * (window[index - lag] - average);
        if (current > strongest && current > previous && current >= next) {
            bestLag = lag - 1;
            strongest = current;
        }
        previous = current;
        current = next;
    }
    return bestLag ? 69 + 12 * Math.log2(rate / (440 * bestLag)) : null;
}

// Observe the exported hook on the real dev bundle. The additional subscription lives
// only inside this disposable browser response. Application files stay untouched.
await qa.context.addInitScript(() => { window.__gardenQaHaps = []; });
await qa.context.route('**/_next/static/chunks/src_lib_*.js', async route => {
    const response = await route.fetch();
    const body = await response.text();
    const declaration = /function subscribeScheduledHaps\(listener\)\s*\{\s*return scheduledHapFeed\.subscribe\(listener\);\s*\}/;
    if (!declaration.test(body)) return route.fulfill({ response });
    return route.fulfill({ response, body: body.replace(declaration, original =>
        original + `
        if (typeof window !== 'undefined') {
            window.__gardenQaUnsubscribe = subscribeScheduledHaps(event => {
                const now = Math.max(...window.__gardenQaPcm.clocks());
                if (window.__gardenQaHaps.length < 1000) window.__gardenQaHaps.push({ ...event, lookahead: event.onset - now });
            });
        }`) });
});

try {
    await run('Garden cold entry', async () => {
        await qa.open('garden', viewport);
        await page.locator('#garden-radial-control').waitFor();
        const cold = await qa.activity();
        assertCold(cold);
        const scene = await qa.waitForGarden3d();
        assert.equal(scene?.botanicalModel, 'loaded', 'Garden must load the Blender botanical GLB');
        assert.equal(scene?.botanicalCanvas, true, 'Blender model must render through the Garden WebGL canvas');
        await qa.screenshot(join(output, 'garden-blender-glb-1440x900.png'));
        if (!scene) report.pending.push('R3F interaction and renderer contracts', 'AI Garden response and Apply to Arrange');
        const before = await instrumentCssState();
        if (sourceCssDiagnostic) {
            // Independent diagnosis of the stylesheet served by the shared dev process.
            // This capture is deliberately excluded from unmodified UI sign-off.
            await page.addStyleTag({ content: await readFile(new URL('../src/components/workstation.css', import.meta.url), 'utf8') });
            const after = await instrumentCssState();
            report.stylesheetDiagnostic = { before, after };
            assert.equal(after.transport, 'flex');
            await page.getByRole('button', { name: 'Browser', exact: true }).count();
            await qa.screenshot(join(output, 'restored-layout.png'));
        } else if (before.transport === 'block') {
            report.checks.push({ name: 'Studio transport layout', status: 'fail', observed: 'display:block' });
        }
        return { activity: cold, renderer: scene?.renderer, botanicalModel: scene.botanicalModel, botanicalCanvas: scene.botanicalCanvas };
    });

    await run('Compact desktop keeps the patch library reachable as an Escape-close drawer', async () => {
        await page.setViewportSize({ width: 1280, height: 720 });
        try {
            const trigger = page.getByRole('button', { name: 'Open patch library' });
            const drawer = page.locator('#garden-patch-library');
            assert.equal(await trigger.isVisible(), true, 'Patch library trigger should fit beside the seed header');
            await trigger.click();
            assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
            assert.equal(await drawer.isVisible(), true, 'Patch list should open over the compact Garden layout');
            assert.ok(await drawer.getByRole('button', { name: 'Grow Forest' }).isVisible());
            await page.keyboard.press('Escape');
            assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
            assert.equal(await drawer.isVisible(), false);
            assert.equal(await trigger.evaluate(element => document.activeElement === element), true, 'Focus should return to the drawer trigger');
            return { viewport: '1280x720', closesOnEscape: true, restoresFocus: true };
        } finally {
            await page.setViewportSize(viewport);
        }
    });

    await run('12 audible pitch ring sectors', async () => {
        const audible = [];
        const covered = [];
        for (let index = 0; index < 12; index++) {
            const sector = page.locator(`#garden-radial-control [role="button"][data-branch="${index}"]`);
            await sector.scrollIntoViewIfNeeded();
            const svg = await page.locator('#garden-radial-control').boundingBox();
            const theta = index * Math.PI / 6 - Math.PI / 2;
            const point = { x: svg.x + svg.width * (.5 + .42 * Math.cos(theta)),
                y: svg.y + svg.height * (.5 + .42 * Math.sin(theta)) };
            const label = await sector.getAttribute('aria-label');
            const hit = await sector.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), point);
            if (!hit) covered.push(label);
            const stats = await record('ring-' + index + '.wav', async () => {
                if (hit) await page.mouse.click(point.x, point.y);
                else {
                    await sector.focus();
                    await page.keyboard.press('Enter');
                }
                await page.waitForTimeout(450);
            });
            assert.equal(stats.midi === null ? null : (Math.round(stats.midi) % 12 + 12) % 12, index, 'PCM pitch class for ' + label);
            audible.push({ label, input: hit ? 'pointer' : 'keyboard', ...stats });
        }
        if (covered.length) report.checks.push({ name: 'Pitch ring pointer targets', status: 'fail', covered });
        return { audible };
    });

    await run('Audition Original and three grown variations', async () => {
        await page.getByRole('textbox', { name: 'Grow variation prompt' }).fill('Give this bass more sub punch and make it warmer');
        await page.getByRole('button', { name: 'Grow 3', exact: true }).click();
        const slots = [];
        for (const slot of ['Original', 'A', 'B', 'C']) {
            await page.locator(`button[data-slot="${slot}"]`).click();
            const phrase = page.getByRole('button', { name: 'Play the phrase', exact: true });
            const play = await phrase.count() ? phrase : page.getByRole('button', { name: /^Play Reference/ });
            const stats = await record('variation-' + slot + '.wav', async () => {
                await play.click();
                await page.waitForTimeout(700);
                const stop = page.getByRole('button', { name: 'Stop the phrase', exact: true });
                if (await stop.count()) await stop.click();
            });
            slots.push({ slot, ...stats });
        }
        return { slots, interpretationRequests };
    });

    await run('Branch drag grows and releases to silence', async () => {
        const bulb = page.locator('#garden-radial-control');
        await bulb.scrollIntoViewIfNeeded();
        const box = await bulb.boundingBox();
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
        let contact;
        for (const distance of [.17, .14, .12, .1]) {
            for (const angle of [0, -.06, .06, -.12, .12]) {
                const x = cx + box.width * distance * Math.sin(angle);
                const y = cy - box.height * distance * Math.cos(angle);
                await page.mouse.move(x, y);
                if (await bulb.getAttribute('data-hover-branch') === '0') {
                    contact = { x, y };
                    break;
                }
            }
            if (contact) break;
        }
        assert.ok(contact, 'Native pointer could not reach the C branch.');
        const radii = async () => JSON.parse(await bulb.getAttribute('data-radii'));
        const initial = await radii();
        let extended;
        const stats = await record('branch-drag.wav', async () => {
            await page.mouse.down();
            try {
                await page.mouse.move(contact.x, contact.y - box.width * .28, { steps: 14 });
                extended = (await radii())[0];
                await page.waitForTimeout(300);
                await page.mouse.move(contact.x, contact.y, { steps: 14 });
            } finally { await page.mouse.up(); }
            await page.mouse.move(2, 2);
            await page.waitForTimeout(450);
        });
        assert.ok(extended > initial[0], 'Drag must extend the branch.');
        assert.deepEqual(await radii(), initial);
        const [tail] = await page.evaluate(() => window.__gardenQaPcm.stop().map(track =>
            ({ sampleRate: track.sampleRate, chunks: track.chunks.slice(-5) })));
        assert.ok(tail && pcmStats(tail).frames > 0 && pcmStats(tail).rms < .00001, 'Release must reach silence.');
        return stats;
    });

    await run('Mod wheel keyboard sweep uses a held audio preview', async () => {
        const slider = page.getByRole('slider', { name: 'Mod wheel · Filter +' });
        await slider.focus();
        const stats = await record('filter-wheel.wav', async () => {
            await page.keyboard.down('End');
            await page.waitForTimeout(300);
            assert.equal(await slider.inputValue(), '100');
            await page.keyboard.up('End');
            await page.keyboard.down('Home');
            await page.waitForTimeout(300);
            await page.keyboard.up('Home');
        });
        return stats;
    });

    await run('Five tone controls respond to keyboard and keep output audible', async () => {
        const values = {};
        const names = ['tuningCents', 'atonality', 'effect', 'releaseSeconds', 'volumeDb'];
        for (const name of names) {
            const slider = page.locator(`[data-tone-control="${name}"] input`);
            await slider.focus();
            const base = Number(await slider.inputValue());
            const max = Number(await slider.getAttribute('max'));
            const key = base < max ? 'End' : 'ArrowLeft';
            const stats = await record('tone-' + name + '.wav', async () => {
                await page.keyboard.down(key);
                await page.waitForTimeout(340);
                assert.notEqual(Number(await slider.inputValue()), base, 'The ' + name + ' value must respond to keyboard input');
                await page.keyboard.up(key);
                await page.waitForTimeout(200);
            });
            values[name] = { value: Number(await slider.inputValue()), ...stats };
            await page.keyboard.press('Escape');
            await page.keyboard.press('Backspace');
        }
        return { values };
    });

    await run('WebGL-disabled Garden plays through the fallback', async () => {
        const fallback = await launchGardenBrowser({ origin, disableWebGL: true });
        try {
            await fallback.open('garden', viewport);
            assertCold(await fallback.activity());
            const scene = fallback.page.locator('[data-garden-plant-scene]');
            await scene.waitFor();
            const renderer = await scene.getAttribute('data-renderer');
            assert.ok(renderer === 'canvas2d' || renderer === 'fallback', 'Expected fallback, got ' + renderer);
            await fallback.page.evaluate(() => window.__gardenQaPcm.start());
            await fallback.page.locator('#garden-radial-control [role="button"][data-branch="0"]').focus();
            await fallback.page.keyboard.press('Enter');
            await fallback.page.waitForTimeout(450);
            const [pcm] = await fallback.page.evaluate(() => window.__gardenQaPcm.stop());
            assert.ok(pcm && pcmStats(pcm).rms > .001, 'Fallback has no audible signal');
            await saveWav(join(output, 'fallback-c.wav'), pcm);
            return { renderer, ...pcmStats(pcm), errors: fallback.collectConsoleErrors() };
        } finally { await fallback.close(); }
    });

    await run('PAT bass scheduled notes use the Web Audio clock', async () => {
        await qa.open('code', viewport);
        assertCold(await qa.activity());
        await page.waitForFunction(() => typeof window.__gardenQaUnsubscribe === 'function', undefined, { timeout: 8000 });
        await page.getByRole('button', { name: 'Channel rack', exact: true }).click();
        const rack = page.getByRole('region', { name: 'Track drafts in Code' });
        await rack.getByRole('button', { name: 'Select Bass source', exact: true }).click();
        await rack.getByRole('button', { name: 'Edit Bass source', exact: true }).click();
        await page.locator('#studio-draft-code').fill('note("c2 eb2 c2 eb2").s("triangle").gain(0.24)');
        await rack.getByRole('button', { name: 'Apply draft', exact: true }).click();
        await page.locator('.wb-transport').getByRole('button', { name: 'Play', exact: true }).click();
        try {
            await page.waitForFunction(() => window.__gardenQaHaps.filter(event => event.track === 'bass').length >= 4, undefined, { timeout: 12000 });
        } finally {
            await page.locator('.wb-transport').getByRole('button', { name: 'Stop', exact: true }).click();
        }
        const events = await page.evaluate(() => window.__gardenQaHaps.filter(event => event.track === 'bass').slice(0, 4));
        const pitches = events.map(event => event.pitchClass);
        assert.ok([[0, 3, 0, 3], [3, 0, 3, 0]].some(sequence =>
            sequence.every((pitch, index) => pitch === pitches[index])), JSON.stringify(events));
        assert.ok(events.every(event => Number.isFinite(event.lookahead) && event.lookahead > 0 && event.duration > 0), JSON.stringify(events));
        return { events };
    });
} finally {
    const errors = qa.collectConsoleErrors();
    if (errors.length) report.checks.push({ name: 'console errors', status: 'fail', errors });
    await writeFile(join(output, 'browser-results.json'), JSON.stringify(report, null, 2) + '\n');
    await qa.close();
}
if (report.pending.length || report.checks.some(check => check.status === 'fail')) process.exitCode = 1;
