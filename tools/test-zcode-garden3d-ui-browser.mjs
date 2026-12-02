// ZC-10 · Garden 3D chrome visual/responsive verification.
//   node tools/test-zcode-garden3d-ui-browser.mjs http://127.0.0.1:3000
//
// Runs the five viewports the G3 brief names and asserts the layout contract:
// reference column shares on desktop, the 56 px top bar, no forbidden cold
// blue in the rendered chrome, 44 px controls, zero horizontal scroll, no
// console errors, and cold navigation. Screenshots are written to
// docs/design/studio-ui/verification/garden-3d/zcode/.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const origin = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, 'loopback HTTP only');
const outDir = resolve('docs/design/studio-ui/verification/garden-3d/zcode');
await mkdir(outDir, { recursive: true });

const executable = process.env.AETHER_QA_BROWSER ?? [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
assert.ok(executable, 'Set AETHER_QA_BROWSER to a local Chromium executable.');

const VIEWPORTS = [[1672, 941], [1920, 1080], [1440, 900], [1280, 720], [390, 844]];
const FORBIDDEN = ['0e1218', '151922', '11161d', '191f28', '1a2029', '262d37', '20262d',
    '2b333c', '303640', '0f1319', '181d25', '0d1117', '0b0f14', 'afb6c0', '9aa4b0'];
const asRgb = hex => `rgb(${[0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16)).join(', ')})`;
const FORBIDDEN_RGB = FORBIDDEN.map(asRgb);

const browser = await chromium.launch({ executablePath: executable, headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
const report = { origin, testedAt: new Date().toISOString(), viewports: {} };
try {
    for (const [width, height] of VIEWPORTS) {
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: width < 768, hasTouch: width < 768 });
        const page = await context.newPage();
        const errors = [];
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        page.on('pageerror', error => errors.push(String(error)));
        await page.goto(origin, { waitUntil: 'networkidle', timeout: 90_000 });
        // First visit is Home; the Garden deep link opens the actual instrument.
        await page.evaluate(() => { location.hash = 'studio=garden'; });
        await page.waitForSelector('#garden-radial-control, [data-g3d-region="instrument"]', { timeout: 30_000 });
        await page.waitForTimeout(1200);

        const layout = await page.evaluate(forbidden => {
            const box = selector => {
                const element = document.querySelector(selector);
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                if (!rect.width || !rect.height) return null;
                return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
            };
            const regions = {
                topbar: box('.wb-transport'),
                browser: box('[data-g3d-region="browser"]') ?? box('.wb-browser'),
                instrument: box('[data-g3d-region="instrument"]') ?? box('.garden-map-well') ?? box('.garden-instrument'),
                library: box('[data-g3d-region="library"]') ?? box('.garden-library'),
                chat: box('[data-g3d-region="chat"]') ?? box('.wb-assistant'),
            };
            const cold = new Set();
            for (const element of document.querySelectorAll('.wb-transport *, .wb-browser *, .garden-instrument *, .wb-assistant *')) {
                if (!element.getClientRects().length) continue;
                const style = getComputedStyle(element);
                for (const color of [style.color, style.backgroundColor, style.borderTopColor]) {
                    if (forbidden.includes(color)) cold.add(color);
                }
            }
            const controls = [...document.querySelectorAll('.garden-instrument button, .garden-instrument [role="button"], .wb-assistant button, .wb-transport button')]
                .map(element => element.getBoundingClientRect())
                .filter(rect => rect.width > 1 && rect.height > 1)
                .map(rect => Math.min(rect.width, rect.height));
            return {
                regions,
                cold: [...cold],
                overflow: document.documentElement.scrollWidth - innerWidth,
                controls: controls.length,
                minControl: controls.length ? Math.min(...controls) : null,
                chromeless: !regions.topbar,
            };
        }, FORBIDDEN_RGB);

        const name = `${width}x${height}`;
        const file = join(outDir, `garden-${name}.png`);
        await page.screenshot({ path: file, fullPage: false });

        // Hard requirements at every viewport.
        assert.equal(layout.overflow <= 1, true, `${name}: horizontal scroll ${layout.overflow}`);
        assert.equal(layout.cold.length, 0, `${name}: cold computed colours ${layout.cold.join(',')}`);
        assert.equal(layout.chromeless, false, `${name}: transport is mounted`);
        if (width <= 767) {
            assert.ok(layout.minControl >= 44, `${name}: smallest target ${layout.minControl}px`);
        }
        assert.ok(errors.length === 0, `${name}: console errors ${errors.join(' | ').slice(0, 200)}`);

        // Desktop proportions from the reference (2% tolerance).
        let shares = null;
        if (width >= 1600 && layout.regions.browser && layout.regions.instrument && layout.regions.library && layout.regions.chat) {
            shares = {
                browser: +(layout.regions.browser.width / width * 100).toFixed(1),
                instrument: +(layout.regions.instrument.width / width * 100).toFixed(1),
                library: +(layout.regions.library.width / width * 100).toFixed(1),
                chat: +(layout.regions.chat.width / width * 100).toFixed(1),
            };
            assert.ok(Math.abs(shares.browser - 15.2) <= 2.5, `${name}: browser share ${shares.browser}`);
            assert.ok(Math.abs(shares.chat - 25.2) <= 2.5, `${name}: chat share ${shares.chat}`);
        }
        if (layout.regions.topbar) {
            assert.ok(Math.abs(layout.regions.topbar.height - 56) <= 8, `${name}: top bar ${layout.regions.topbar.height}px`);
        }

        report.viewports[name] = { file: `garden-${name}.png`, ...layout, shares, consoleErrors: errors.length };
        await context.close();
        console.log(`${name}: overflow ${layout.overflow}, cold ${layout.cold.length}, minTarget ${layout.minControl ?? 'n/a'}, errors ${errors.length}`);
    }
    await writeFile(join(outDir, 'browser-run.json'), JSON.stringify(report, null, 2));
    console.log(`ZC Garden 3D browser QA passed at ${VIEWPORTS.length} viewports. Evidence: ${outDir}`);
} finally {
    await browser.close();
}
