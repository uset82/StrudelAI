import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { assertCold, evidenceRoot, gardenViewports, launchGardenBrowser, rimTopOverhang } from './garden3d-browser.mjs';

const output = join(evidenceRoot, 'visual');
const gardenOnly = process.argv.includes('--garden-only');
const reference = fileURLToPath(new URL('../assets/references/garden-target.webp', import.meta.url));
const refSize = { width: 1672, height: 941 };
// Centers measured from the reference image, in its original pixels.
const refRing = { cx: 607, cy: 462, r: 210 };
const sideKnobRows = [
    { left: 'atonality', right: 'effect', fromRingTop: 0.235 },
    { left: 'releaseSeconds', right: 'volumeDb', fromRingTop: 0.675 },
];
const shares = { browser: 15.2, instrument: 37.8, library: 18.2, chat: 25.2 };
const forbidden = ['0e1218', '151922', '11161d', '191f28', '1a2029', '262d37', '20262d',
    '2b333c', '303640', '0f1319', '181d25', '0d1117', '0b0f14', 'afb6c0', '9aa4b0'];
const normalizeRgb = hex => hex.match(/../g).map(pair => parseInt(pair, 16)).join(',');

async function compare(image, name, { width, height }) {
    const target = await sharp(reference).resize(width, height, { fit: 'fill' }).removeAlpha().toBuffer();
    await sharp({ create: { width: width * 2, height, channels: 3, background: '#101814' } })
        .composite([{ input: target, left: 0, top: 0 }, { input: image, left: width, top: 0 }])
        .png().toFile(join(output, name + '-reference-left.png'));
    const a = await sharp(target).removeAlpha().raw().toBuffer();
    const b = await sharp(image).removeAlpha().raw().toBuffer();
    const heat = Buffer.alloc(a.length);
    let total = 0;
    for (let i = 0; i < a.length; i += 3) {
        const delta = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
        total += delta;
        heat[i] = Math.min(255, Math.round(delta * 3));
        heat[i + 1] = Math.max(0, Math.min(255, Math.round((delta - 60) * 3)));
    }
    await sharp(heat, { raw: { width, height, channels: 3 } }).png().toFile(join(output, name + '-diff.png'));
    return Number((total / (width * height * 255) * 100).toFixed(2));
}

function checkGeometry(viewport, shot, scene) {
    const { width, height } = viewport;
    const check = (metric, measured, expected, tolerance) => ({
        metric, measured, expected, tolerance,
        result: !Number.isFinite(measured) ? 'pending feature' : Math.abs(measured - expected) <= tolerance ? 'pass' : 'fail',
    });
    const rows = [];
    if (width > 1340) {
        for (const [key, share] of Object.entries(shares)) {
            rows.push(check(key + ' width share (%)', shot.regions[key]?.width / width * 100, share, 2));
        }
        rows.push(check('ring diameter (%)', scene?.ringScreen?.r * 200 / width, 25, 3));
        rows.push(check('ring center x (%)', scene?.ringScreen?.cx * 100 / width, refRing.cx * 100 / refSize.width, 3));
        rows.push(check('ring center y (%)', scene?.ringScreen?.cy * 100 / height, refRing.cy * 100 / refSize.height, 3));
        const ring = scene?.ringScreen;
        rows.push(check('Tuning horizontal alignment (px)', scene?.knobs?.tuningCents?.cx - ring?.cx, 0, 1));
        rows.push(check('Tuning clears rim by at least 8 px', shot.tuningGap >= 8 ? 1 : 0, 1, 0));
        for (const { left, right, fromRingTop } of sideKnobRows) {
            const leftKnob = scene?.knobs?.[left];
            const rightKnob = scene?.knobs?.[right];
            rows.push(check(left + ' / ' + right + ' center symmetry (px)', (leftKnob?.cx + rightKnob?.cx) / 2 - ring?.cx, 0, 1));
            for (const [name, knob] of [[left, leftKnob], [right, rightKnob]]) {
                rows.push(check(name + ' distance from center (ring radii)', Math.abs(knob?.cx - ring?.cx) / ring?.r, 1.24, 0.16));
                rows.push(check(name + ' height from ring top (ring diameters)', (knob?.cy - ring?.cy + ring?.r) / (2 * ring?.r), fromRingTop, 0.025));
            }
        }
        rows.push(check('tray after instrument', shot.regions.tray?.y >= shot.regions.instrument?.bottom ? 1 : 0, 1, 0));
    } else {
        rows.push(check('horizontal overflow (px)', shot.overflow, 0, 1));
        rows.push(check('ring fits pane', scene?.ringScreen?.r >= 100 && scene.ringScreen.cx >= scene.ringScreen.r
            && scene.ringScreen.cx + scene.ringScreen.r <= width + 1 ? 1 : 0, 1, 0));
        rows.push(check('library drawer trigger', shot.hasLibraryTrigger ? 1 : 0, 1, 0));
    }
    if (width > 767) rows.push(check('top bar height (px)', shot.regions.topbar?.height, 56, 6));
    if (width <= 767) {
        rows.push(check('five reachable 44px tone controls', shot.minTone >= 44 && shot.toneCount === 5 ? 1 : 0, 1, 0));
    }
    rows.push(check('stacked unstyled transport', shot.unstyledTransport ? 1 : 0, 0, 0));
    rows.push(check('legacy computed colors', shot.legacy.length, 0, 0));
    rows.push(check('console errors', shot.errors.length, 0, 0));
    return rows;
}

const qa = await launchGardenBrowser({ origin: process.argv[2] });
const captures = [], workspaces = [];
try {
    for (const [width, height] of gardenViewports) {
        const viewport = { width, height };
        await qa.open('garden', viewport, { visualQA: true });
        const scene = await qa.waitForGarden3d();
        if (!scene) await qa.page.locator('#garden-radial-control').waitFor();
        assertCold(await qa.activity());
        const geometry = await qa.page.evaluate(({ legacyColors, rimTopOverhang }) => {
            const selectors = { browser: '.wb-browser', instrument: '.garden-map-well', library: '.garden-library',
                chat: '.wb-assistant', topbar: '.wb-transport', tray: '#garden-comparison-bar' };
            const regions = Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
                const el = document.querySelector(`[data-g3d-region="${name}"]`) || document.querySelector(selector);
                const rect = el?.getBoundingClientRect();
                return [name, rect && rect.width > 0 && rect.height > 0 ? rect.toJSON() : null];
            }));
            const controls = [...document.querySelectorAll('[data-tone-control] input')]
                .map(el => el.getBoundingClientRect()).filter(rect => rect.width > 1 && rect.height > 1);
            const ring = document.querySelector('#garden-radial-control')?.getBoundingClientRect();
            const tuning = document.querySelector('[data-tone-control="tuningCents"] [data-tone-dial]')?.getBoundingClientRect();
            const tuningGap = ring && tuning?.width ? ring.top - tuning.bottom - ring.width * rimTopOverhang : null;
            const legacy = new Set();
            for (const el of document.querySelectorAll('.garden-instrument *, .wb-transport *, .studio-chat-dock *')) {
                if (!el.getClientRects().length) continue;
                const computed = getComputedStyle(el);
                for (const color of [computed.color, computed.backgroundColor, computed.borderTopColor]) {
                    const rgb = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                    if (rgb && legacyColors.includes(rgb.slice(1, 4).join(','))) legacy.add(color);
                }
            }
            const transport = document.querySelector('.wb-transport');
            return { regions, tuningGap, overflow: document.documentElement.scrollWidth - innerWidth,
                unstyledTransport: transport ? !['grid', 'flex'].includes(getComputedStyle(transport).display) : false,
                minTone: controls.length ? Math.min(...controls.map(rect => Math.min(rect.width, rect.height))) : null,
                toneCount: controls.length,
                hasLibraryTrigger: Boolean(document.querySelector('[aria-label="Open patch library"]')?.getClientRects().length),
                legacy: [...legacy] };
        }, { legacyColors: forbidden.map(normalizeRgb), rimTopOverhang });
        const name = width + 'x' + height;
        const path = join(output, name + '.png');
        await qa.screenshot(path);
        // The supplied reference is desktop. Mobile is audited using responsive constraints.
        const imageDiffPercent = width > 767 ? await compare(await readFile(path), name, viewport) : null;
        geometry.errors = qa.collectConsoleErrors();
        captures.push({ viewport: name, renderer: scene?.renderer ?? 'pending feature',
            imageDiffPercent, geometry, checks: checkGeometry(viewport, geometry, scene) });
        console.log(name, scene?.renderer ?? 'pending feature');
    }
    for (const view of gardenOnly ? [] : ['home', 'arrange', 'code', 'dj', 'ssnn', 'voice', 'hub']) {
        await qa.open(view, { width: 1440, height: 900 }, { visualQA: true });
        assertCold(await qa.activity());
        await qa.screenshot(join(output, view + '-1440x900.png'));
        workspaces.push({ view, errors: qa.collectConsoleErrors() });
    }
    await writeFile(join(output, 'visual-metrics.json'), JSON.stringify({ captures, workspaces }, null, 2) + '\n');
    const rows = captures.flatMap(({ viewport, checks }) => checks.map(({ metric, measured, expected, tolerance, result }) =>
        `| ${viewport} | ${metric} | ${Number.isFinite(measured) ? measured.toFixed(2) : '—'} | ${expected.toFixed(2)} ± ${tolerance} | ${result} |`));
    await writeFile(join(output, 'visual-metrics.md'), '# Garden 3D visual measurements\n\nComposites show the reference on the left. Heatmaps show absolute RGB differences. Desktop reference geometry is normalized to viewport dimensions. Mobile is evaluated on its own layout.\n\n| Viewport | Metric | Measured | Target | Result |\n|---|---|---:|---:|---|\n'
        + rows.join('\n') + '\n');
    const incomplete = captures.some(entry => entry.renderer === 'pending feature' || entry.checks.some(row => row.result !== 'pass'))
        || workspaces.some(entry => entry.errors.length);
    if (incomplete) process.exitCode = 1;
} finally {
    await qa.close();
}
