import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertCold, evidenceRoot, gardenViewports, launchGardenBrowser, pcmStats, saveWav } from './garden3d-browser.mjs';

const args = process.argv.slice(2);
const sourceCssDiagnostic = args.includes('--diagnostic-source-css');
const toneOnly = args.includes('--tone-only');
const origin = args.find(arg => !arg.startsWith('--'));
const output = join(evidenceRoot, sourceCssDiagnostic ? 'source-css-diagnostic' : toneOnly ? 'tone-controls' : 'browser');
await mkdir(output, { recursive: true });
const report = { sourceCssDiagnostic, checks: [], pending: [] };
const viewport = { width: 1440, height: 900 };
const qa = await launchGardenBrowser({ origin, headed: args.includes('--headed') });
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
    const peak = pcm.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    const onset = pcm.findIndex(value => Math.abs(value) >= peak * .15);
    if (peak < .001 || onset < 0) return null;
    const start = onset + Math.floor(sampleRate * .035);
    const steady = pcm.slice(start, start + Math.floor(sampleRate * .16)).filter((_, index) => index % 4 === 0);
    if (steady.length < sampleRate / 64) return null;
    const window = steady.map((value, index) => value * (.5 - .5 * Math.cos(2 * Math.PI * index / (steady.length - 1))));
    const rate = sampleRate / 4;
    let bestMidi = null, strongest = 0;
    // Search the bass fundamental range, ignoring brighter harmonics and the pluck attack.
    for (let midi = 34; midi <= 49; midi += .125) {
        const omega = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / rate;
        let real = 0, imaginary = 0;
        for (let index = 0; index < window.length; index++) {
            real += window[index] * Math.cos(omega * index);
            imaginary += window[index] * Math.sin(omega * index);
        }
        const energy = real * real + imaginary * imaginary;
        if (energy > strongest) {
            strongest = energy;
            bestMidi = midi;
        }
    }
    return bestMidi;
}

const annotatedViewport = { width: 1170, height: 960 };
const toneControls = [
    ['tuningCents', 'Tuning', 0],
    ['atonality', 'Atonality', 0],
    ['effect', 'Effect', 0],
    ['releaseSeconds', 'Release', .05],
    ['volumeDb', 'Volume', 0],
];

async function measureToneLayout() {
    return page.evaluate(() => {
        const bounds = element => element.getBoundingClientRect();
        const ring = bounds(document.querySelector('#garden-radial-control'));
        const grow = bounds(document.querySelector('.garden-grow'));
        const knobs = [...document.querySelectorAll('[data-tone-control]')].map(control => {
            const input = control.querySelector('input[type="range"]');
            const dial = control.querySelector('[data-tone-dial]');
            const face = bounds(dial);
            const target = bounds(input);
            const label = bounds(control.querySelector('label'));
            const resetButton = control.querySelector('button');
            const reset = resetButton?.getBoundingClientRect();
            const resetIcon = resetButton?.querySelector('svg')?.getBoundingClientRect();
            const cx = face.left + face.width / 2;
            const cy = face.top + face.height / 2;
            const hit = (x, y) => document.elementFromPoint(x, y) === input;
            const radial = window.__garden3dLayout?.knobs[control.dataset.toneControl];
            const ringX = ring.left + ring.width / 2;
            const ringY = ring.top + ring.height / 2;
            return {
                key: control.dataset.toneControl,
                labelVisible: label.top >= grow.top - .5 && label.bottom <= grow.bottom + .5
                    && !(resetIcon && label.left < resetIcon.right && label.right > resetIcon.left
                        && label.top < resetIcon.bottom && label.bottom > resetIcon.top),
                resetOverRing: reset ? Math.hypot(
                    ringX - Math.min(reset.right, Math.max(reset.left, ringX)),
                    ringY - Math.min(reset.bottom, Math.max(reset.top, ringY)),
                ) < ring.width * .51 : false,
                face: face.toJSON(), target: target.toJSON(), cx, cy,
                alignment: radial ? Math.hypot(cx - radial.cx, cy - radial.cy) : null,
                faceHits: [
                    [cx, cy], [cx + .38 * face.width, cy], [cx - .38 * face.width, cy],
                    [cx, cy + .38 * face.height], [cx, cy - .38 * face.height],
                ].every(([x, y]) => hit(x, y)),
                cornerHit: hit(face.left + 2, face.top + 2),
            };
        });
        return { ring: ring.toJSON(), knobs, overflow: document.documentElement.scrollWidth - innerWidth };
    });
}

async function checkToneLayout() {
    const sizes = [[annotatedViewport.width, annotatedViewport.height], ...gardenViewports];
    const viewports = [];
    for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForFunction(() => {
            const ring = document.querySelector('#garden-radial-control')?.getBoundingClientRect();
            const rendered = window.__garden3dLayout?.ringScreen;
            return ring && rendered && Math.abs(rendered.cx - (ring.left + ring.width / 2)) < 1
                && Math.abs(rendered.r - ring.width / 2) < 1;
        }, undefined, { timeout: 8000 });
        await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        const layout = await measureToneLayout();
        const name = width + 'x' + height;
        await qa.screenshot(join(output, 'tone-controls-' + name + '.png'));
        assert.equal(layout.knobs.length, 5);
        assert.ok(layout.overflow <= 1, name + ' has horizontal page overflow');
        for (const knob of layout.knobs) {
            assert.ok(knob.target.width >= 44 && knob.target.height >= 44, knob.key + ' native input is too small at ' + name);
            if (knob.face.width === 0) continue;
            assert.ok(Math.abs(knob.face.width - knob.face.height) < 1, knob.key + ' dial is not square at ' + name);
            assert.ok(knob.alignment !== null && knob.alignment < 1, knob.key + ' render and input centers differ at ' + name);
            if (width !== annotatedViewport.width) continue;
            assert.ok(knob.labelVisible, knob.key + ' label is clipped or behind Reset at ' + name);
            assert.ok(!knob.resetOverRing, knob.key + ' Reset covers the ring at ' + name);
            assert.ok(knob.faceHits, knob.key + ' native slider misses points on the knob at ' + name);
            assert.equal(knob.cornerHit, false, knob.key + ' captures its empty corner at ' + name);
        }
        const tuning = layout.knobs.find(knob => knob.key === 'tuningCents');
        // The rendered rim extends past the 200-unit radial control's DOM box.
        const tuningGap = tuning.face.width > 0 ? layout.ring.top - tuning.face.bottom - layout.ring.width * .0125 : null;
        if (width === annotatedViewport.width) {
            assert.ok(tuningGap >= 7.5, 'Tuning needs an 8px visible gap to the brass rim at ' + name + ', found ' + tuningGap);
        }
        viewports.push({ name, tuningGap, layout });
    }
    await page.setViewportSize(annotatedViewport);
    return { viewports };
}

async function checkToneInput() {
    const instrument = page.locator('.garden-instrument');
    const waitForSilence = () => page.waitForFunction(() =>
        document.querySelector('.garden-instrument').dataset.gardenListening === 'false',
    undefined, { timeout: 5000 });
    const waitForAudition = () => page.waitForFunction(() =>
        document.querySelector('.garden-instrument').dataset.gardenListening === 'true',
    undefined, { timeout: 5000 });
    const values = {};
    for (const [key, label, neutral] of toneControls) {
        const control = instrument.locator('[data-tone-control="' + key + '"]');
        const dial = control.locator('[data-tone-dial]');
        const input = control.getByRole('slider', { name: new RegExp('^' + label + '$', 'i') });
        await dial.waitFor({ state: 'visible' });
        const box = await dial.boundingBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const initial = Number(await input.inputValue());
        if (key === 'tuningCents') {
            // The first native click can start audio. Warm the capture tap before
            // measuring the bounded note so late worklet creation cannot miss it.
            await page.mouse.click(x, y);
            await page.waitForFunction(() => window.__gardenQaPcm.recordingReady(), undefined, { timeout: 5000 });
            await waitForSilence();
            assert.equal(Number(await input.inputValue()), initial, 'Clicking cold moved Tuning');
        }
        const tap = await record(key + '-tap.wav', async () => {
            await page.mouse.click(x, y);
            assert.equal(Number(await input.inputValue()), initial, 'Clicking moved ' + label);
            await page.waitForTimeout(450);
        });
        await waitForSilence();

        const min = Number(await input.getAttribute('min'));
        const max = Number(await input.getAttribute('max'));
        const direction = initial < (min + max) / 2 ? 1 : -1;
        // Move the side knobs vertically to avoid starting a separate proximity note at the ring.
        const point = distance => key === 'tuningCents' ? [x + direction * distance, y] : [x, y - direction * distance];
        const drag = await record(key + '-drag.wav', async () => {
            await page.mouse.move(x, y);
            await page.mouse.down();
            try {
                await page.mouse.move(...point(24), { steps: 3 });
                await waitForAudition();
                await page.waitForTimeout(250);
                // Step outside the dial to prove the native pointer stays captured.
                await page.mouse.move(...point(80), { steps: 4 });
                assert.ok((Number(await input.inputValue()) - initial) * direction > 0, 'Dragging did not change ' + label);
            } finally { await page.mouse.up(); }
            await page.waitForTimeout(250);
        });
        const changed = Number(await input.inputValue());
        await waitForSilence();
        await page.mouse.move(...point(105));
        assert.equal(Number(await input.inputValue()), changed, label + ' kept moving after release');

        const step = Number(await input.getAttribute('step'));
        await input.press(changed <= max - step ? 'ArrowUp' : 'ArrowDown');
        assert.ok(Math.abs(Number(await input.inputValue()) - changed) >= step - .0001, 'Keyboard did not move ' + label);
        await waitForSilence();
        await control.getByRole('button', { name: 'Reset ' + label, exact: true }).click();
        assert.equal(Number(await input.inputValue()), neutral, 'Reset did not restore ' + label);
        values[key] = { initial, changed, reset: neutral, tap, drag };
    }
    return { viewport: annotatedViewport, values };
}

async function checkToneTouch() {
    await page.setViewportSize({ width: 390, height: 844 });
    const control = page.locator('[data-tone-control="atonality"]');
    const input = control.getByRole('slider', { name: /^Atonality$/i });
    await input.scrollIntoViewIfNeeded();
    const box = await input.boundingBox();
    assert.ok(box && box.height >= 44, 'Touch slider must have a 44px target');
    const initial = Number(await input.inputValue());
    const y = box.y + box.height / 2;
    const touch = await qa.context.newCDPSession(page);
    try {
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await touch.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [{ x: box.x + 12, y }],
        });
        try {
            for (const position of [.25, .45, .65, .8]) {
                await touch.send('Input.dispatchTouchEvent', {
                    type: 'touchMove', touchPoints: [{ x: box.x + position * box.width, y }],
                });
            }
        } finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
        await page.waitForFunction(previous =>
            Number(document.querySelector('[data-tone-control="atonality"] input').value) !== previous,
        initial, { timeout: 5000 });
        await page.waitForFunction(() =>
            document.querySelector('.garden-instrument').dataset.gardenListening === 'false',
        undefined, { timeout: 5000 });
        return { viewport: '390x844', initial, value: Number(await input.inputValue()) };
    } finally {
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await touch.detach();
    }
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

async function runGeneralChecks() {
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
        await page.getByRole('button', { name: 'Enable Garden audio', exact: true }).click();
        await page.waitForFunction(() => window.__gardenQaPcm.recordingReady());
        // The showcase deliberately has tuning and atonality offsets. Neutralize them
        // with the real controls before comparing PCM pitch to chromatic labels.
        for (const label of ['Tuning', 'Atonality', 'Effect', 'Release']) {
            const reset = page.getByRole('button', { name: 'Reset ' + label, exact: true });
            if (await reset.count()) await reset.click();
        }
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
        const chat = page.locator('#studio-chat');
        const input = chat.getByRole('textbox', { name: 'Chat command input' });
        await input.fill('Give this bass more sub punch and make it warmer');
        await input.press('Enter');
        await chat.getByText('Three bass variations ready.', { exact: true }).waitFor({ timeout: 15000 });
        await page.locator('button[data-slot="A"][aria-pressed="true"]').waitFor({ timeout: 5000 });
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
        assert.equal(interpretationRequests, 1);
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

    await run('Garden chat only adds an arrangement clip on Apply and one Undo removes it', async () => {
        const chat = page.locator('#studio-chat');
        const navigation = page.getByRole('navigation', { name: 'Studio workspaces' });
        const navigate = label => navigation.getByRole('button', { name: label, exact: true }).click();
        const clip = page.locator('[data-clip-id="garden-clip-bass"]');
        await page.locator('button[data-slot="A"]').click({ timeout: 20000 });
        await navigate('Arrange');
        assert.equal(await clip.count(), 0);
        await navigate('Garden');
        await chat.getByRole('button', { name: 'Apply to Arrange', exact: true }).click({ timeout: 20000 });
        await chat.getByText(/Applied to Bass at bar/).waitFor({ timeout: 10000 });
        await navigate('Arrange');
        await clip.waitFor({ timeout: 10000 });
        await page.keyboard.press('Control+z');
        await clip.waitFor({ state: 'detached', timeout: 10000 });
        await navigate('Garden');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('button[data-slot="A"][aria-pressed="true"]').waitFor({ timeout: 10000 });
        return { undo: true, restoredSlot: 'A' };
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
            await fallback.page.getByRole('button', { name: 'Enable Garden audio', exact: true }).click();
            await fallback.page.waitForFunction(() => window.__gardenQaPcm.recordingReady());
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
}

try {
    if (!toneOnly) await runGeneralChecks();
    await qa.open('garden', annotatedViewport, { visualQA: true });
    assertCold(await qa.activity());
    assert.equal((await qa.waitForGarden3d())?.renderer, 'r3f', 'Tone controls require the live knob renderer');
    await run('Tone layout at the annotated and supported viewports', checkToneLayout);
    await run('Five tone controls respond to direct click, drag, keyboard and Reset', checkToneInput);
    await run('Narrow tone controls accept touch drag and end audition', checkToneTouch);
} finally {
    const errors = qa.collectConsoleErrors();
    if (errors.length) report.checks.push({ name: 'console errors', status: 'fail', errors });
    await writeFile(join(output, 'browser-results.json'), JSON.stringify(report, null, 2) + '\n');
    await qa.close();
}
if (report.pending.length || report.checks.some(check => check.status === 'fail')) process.exitCode = 1;
