import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('d:/Proyectos/StrudelAI-main/StrudelAI-main/node_modules/playwright-core');

const BASE = process.env.STRUDEL_URL || 'http://127.0.0.1:3163';
const SHOT_DIR = process.env.SHOT_DIR || 'C:/Users/carlos/.gemini/antigravity/brain/82b55c04-5ac0-4894-9c2f-755126a7e3e8';

const VIEWPORT_MATRIX = [
    { name: 'phone-320-portrait', w: 320, h: 667, touch: true },
    { name: 'phone-360-portrait', w: 360, h: 780, touch: true },
    { name: 'phone-390-portrait', w: 390, h: 844, touch: true },
    { name: 'phone-430-portrait', w: 430, h: 932, touch: true },
    { name: 'phone-667-landscape', w: 667, h: 375, touch: true },
    { name: 'phone-844-landscape', w: 844, h: 390, touch: true },
    { name: 'tablet-768-portrait', w: 768, h: 1024, touch: true },
    { name: 'tablet-1024-landscape', w: 1024, h: 768, touch: true },
    { name: 'desktop-1440', w: 1440, h: 900, touch: false },
];

async function checkNoHorizontalOverflow(page, label) {
    const m = await page.evaluate(() => ({
        innerW: window.innerWidth,
        scrollW: document.documentElement.scrollWidth,
        bodyScrollW: document.body.scrollWidth,
    }));
    assert.ok(
        m.scrollW <= m.innerW + 1 && m.bodyScrollW <= m.innerW + 1,
        `${label}: horizontal overflow detected (${JSON.stringify(m)})`,
    );
}

async function main() {
    const browser = await chromium.launch({
        headless: true,
        executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        args: [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist',
            '--autoplay-policy=no-user-gesture-required',
        ],
    });

    const summary = [];
    try {
        // 1. Viewport matrix check across Garden Grow + Playlist + Code
        for (const vp of VIEWPORT_MATRIX) {
            const ctx = await browser.newContext({
                viewport: { width: vp.w, height: vp.h },
                hasTouch: vp.touch,
                isMobile: vp.w < 768,
            });
            const page = await ctx.newPage();
            const errors = [];
            page.on('pageerror', e => errors.push(String(e)));

            // 1a. Garden Grow
            await page.goto(`${BASE}/#studio=garden`, { waitUntil: 'domcontentloaded', timeout: 45000 });
            await page.waitForSelector('#garden-radial-control', { timeout: 30000 });
            await page.waitForTimeout(900);
            await checkNoHorizontalOverflow(page, `${vp.name}:garden`);

            const gardenAudit = await page.evaluate(() => {
                const vw = window.innerWidth;
                const vh = window.innerHeight;
                const wheel = document.querySelector('#garden-radial-control')?.getBoundingClientRect();
                const prompt = document.querySelector('.wb-prompt')?.getBoundingClientRect();
                const genBtn = document.querySelector('.wb-prompt .wb-generate')?.getBoundingClientRect();
                const seedBtn = document.querySelector('[data-grow-controls] button[aria-label*="seed"]')?.getBoundingClientRect();
                const applyBtn = document.querySelector('#garden-comparison-bar button[aria-label*="Apply"]')?.getBoundingClientRect();
                const slotC = document.querySelector('#garden-comparison-bar button[data-slot="C"]')?.getBoundingClientRect();
                return {
                    vw, vh,
                    wheel: wheel ? { left: Math.round(wheel.left), right: Math.round(wheel.right), w: Math.round(wheel.width), h: Math.round(wheel.height) } : null,
                    prompt: prompt ? { bottom: Math.round(prompt.bottom), h: Math.round(prompt.height) } : null,
                    genBtn: genBtn ? { right: Math.round(genBtn.right), h: Math.round(genBtn.height) } : null,
                    seedBtn: seedBtn ? { right: Math.round(seedBtn.right), h: Math.round(seedBtn.height) } : null,
                    applyBtn: applyBtn ? { right: Math.round(applyBtn.right), h: Math.round(applyBtn.height) } : null,
                    slotC: slotC ? { right: Math.round(slotC.right), h: Math.round(slotC.height) } : null,
                };
            });

            assert.ok(gardenAudit.wheel, `${vp.name}: missing wheel`);
            assert.ok(gardenAudit.wheel.left >= -2 && gardenAudit.wheel.right <= vp.w + 2, `${vp.name}: wheel clipped (${JSON.stringify(gardenAudit.wheel)})`);
            assert.ok(Math.abs(gardenAudit.wheel.w - gardenAudit.wheel.h) <= 4, `${vp.name}: wheel not circular (${JSON.stringify(gardenAudit.wheel)})`);

            if (gardenAudit.genBtn) {
                assert.ok(gardenAudit.genBtn.right <= vp.w + 2, `${vp.name}: Generate button clipped (${JSON.stringify(gardenAudit.genBtn)})`);
                assert.ok(gardenAudit.prompt.bottom <= vp.h + 2, `${vp.name}: Chat bar below viewport (${JSON.stringify(gardenAudit.prompt)})`);
            }
            if (gardenAudit.slotC) {
                assert.ok(gardenAudit.slotC.right <= vp.w + 2, `${vp.name}: Variation C clipped (${JSON.stringify(gardenAudit.slotC)})`);
            }
            if (gardenAudit.applyBtn) {
                assert.ok(gardenAudit.applyBtn.right <= vp.w + 2, `${vp.name}: Apply sound clipped (${JSON.stringify(gardenAudit.applyBtn)})`);
            }

            if (vp.name === 'phone-390-portrait') {
                await page.screenshot({ path: `${SHOT_DIR}/after_portrait_grow_390x844.png` });
                // Verify 44px tap targets on portrait phone top bar
                const topTargets = await page.evaluate(() => {
                    const els = [...document.querySelectorAll('.wb-transport button')].filter(el => {
                        const r = el.getBoundingClientRect();
                        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
                    });
                    return els.map(el => ({
                        label: el.getAttribute('aria-label') || el.textContent?.trim(),
                        w: Math.round(el.getBoundingClientRect().width),
                        h: Math.round(el.getBoundingClientRect().height),
                    }));
                });
                const tiny = topTargets.filter(t => t.w < 42 || t.h < 42);
                assert.equal(tiny.length, 0, `Portrait 390px toolbar targets < 44px: ${JSON.stringify(tiny)}`);
            }
            if (vp.name === 'phone-844-landscape') {
                await page.screenshot({ path: `${SHOT_DIR}/after_landscape_grow_844x390.png` });
            }
            if (vp.name === 'desktop-1440') {
                await page.screenshot({ path: `${SHOT_DIR}/after_desktop_grow_1440x900.png` });
            }

            // 1b. Playlist / Arrange
            await page.goto(`${BASE}/#studio=arrange`, { waitUntil: 'domcontentloaded', timeout: 45000 });
            await page.waitForSelector('.studio-playlist', { timeout: 30000 });
            await page.waitForTimeout(700);
            await checkNoHorizontalOverflow(page, `${vp.name}:arrange`);

            const playlistAudit = await page.evaluate(() => {
                const scroll = document.querySelector('.playlist-scroll')?.getBoundingClientRect();
                const rows = [...document.querySelectorAll('.playlist-row')].map(r => r.getBoundingClientRect());
                const visibleRows = scroll
                    ? rows.filter(r => r.bottom > scroll.top + 8 && r.top < scroll.bottom - 8).length
                    : 0;
                const zoomIn = Boolean(document.querySelector('button[aria-label="Zoom in timeline"]'));
                const zoomOut = Boolean(document.querySelector('button[aria-label="Zoom out timeline"]'));
                return { visibleRows, totalRows: rows.length, scrollH: scroll ? Math.round(scroll.height) : 0, zoomIn, zoomOut };
            });
            assert.ok(playlistAudit.zoomIn && playlistAudit.zoomOut, `${vp.name}: missing playlist zoom buttons`);
            if (vp.name === 'phone-844-landscape' || vp.name === 'phone-667-landscape') {
                assert.ok(
                    playlistAudit.visibleRows >= 4,
                    `${vp.name}: expected >=4 visible playlist lanes in landscape, got ${JSON.stringify(playlistAudit)}`,
                );
            }
            if (vp.name === 'phone-390-portrait') {
                await page.screenshot({ path: `${SHOT_DIR}/after_portrait_playlist_390x844.png` });
            }
            if (vp.name === 'phone-844-landscape') {
                await page.screenshot({ path: `${SHOT_DIR}/after_landscape_playlist_844x390.png` });
            }

            // 1c. Code workspace
            await page.goto(`${BASE}/#studio=code`, { waitUntil: 'domcontentloaded', timeout: 45000 });
            await page.waitForSelector('#strudel-code-editor', { timeout: 30000 });
            await page.waitForTimeout(500);
            await checkNoHorizontalOverflow(page, `${vp.name}:code`);

            assert.equal(errors.length, 0, `${vp.name}: page errors: ${JSON.stringify(errors)}`);
            summary.push({ viewport: vp.name, gardenAudit, playlistAudit });
            await ctx.close();
        }

        // 2. Live Rotation State Preservation Test (390x844 -> 844x390 -> 390x844)
        const rotCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const rotPage = await rotCtx.newPage();
        await rotPage.goto(`${BASE}/#studio=garden`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await rotPage.waitForSelector('#garden-radial-control', { timeout: 30000 });
        await rotPage.waitForTimeout(700);
        // Click Play to start audio, type into Chat input, switch subtab to DNA
        const chatInput = rotPage.locator('.wb-prompt input[name="music-prompt"]');
        await chatInput.fill('rotation-state-check');
        await rotPage.locator('.garden-workflow-row nav button', { hasText: 'DNA' }).click();
        await rotPage.waitForTimeout(200);
        const beforeRot = await rotPage.evaluate(() => ({
            hash: window.location.hash,
            gardenPage: document.querySelector('.garden-instrument')?.getAttribute('data-garden-page'),
        }));
        // Rotate to landscape (844x390) without reloading!
        await rotPage.setViewportSize({ width: 844, height: 390 });
        await rotPage.waitForTimeout(350);
        const inLandscape = await rotPage.evaluate(() => ({
            hash: window.location.hash,
            gardenPage: document.querySelector('.garden-instrument')?.getAttribute('data-garden-page'),
            landscapeAttr: document.querySelector('.wb-studio')?.getAttribute('data-landscape-compact'),
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
        }));
        assert.equal(inLandscape.gardenPage, beforeRot.gardenPage, 'Rotation to landscape must preserve active Garden sub-tab');
        assert.equal(inLandscape.landscapeAttr, 'true', 'Landscape mode attribute must activate on rotation');
        assert.ok(inLandscape.scrollW <= inLandscape.innerW + 1, 'Zero horizontal overflow after live rotation');
        // Rotate back to portrait (390x844) and confirm prompt draft survived!
        await rotPage.setViewportSize({ width: 390, height: 844 });
        await rotPage.waitForTimeout(350);
        const draftAfter = await rotPage.locator('.wb-prompt input[name="music-prompt"]').inputValue();
        assert.equal(draftAfter, 'rotation-state-check', 'Live rotation back to portrait must preserve chat input draft');
        await rotCtx.close();

        console.log('MOBILE_RESPONSIVE_QA_SUMMARY:', JSON.stringify(summary.map(s => ({
            vp: s.viewport,
            wheel: s.gardenAudit.wheel,
            playlistVisibleRows: s.playlistAudit.visibleRows,
        })), null, 2));
        console.log('ALL_MOBILE_RESPONSIVE_QA_CHECKS_PASSED');
    } finally {
        await browser.close();
    }
}

main().catch(err => {
    console.error('MOBILE_RESPONSIVE_QA_FAILED:', err);
    process.exit(1);
});
