import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_URL = process.env.STRUDEL_TEST_URL || 'http://localhost:3163';
const OUT_DIR = process.env.STRUDEL_SHOT_DIR || fileURLToPath(new URL('../scratch/home-chat-mobile-evidence/header/', import.meta.url));
const EDGE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const VIEWPORTS = [
    { label: '320x568-portrait', w: 320, h: 568, touch: true, shot: 'after_header_320x568.png' },
    { label: '360x780-portrait', w: 360, h: 780, touch: true, shot: 'after_header_360x780.png' },
    { label: '390x844-portrait', w: 390, h: 844, touch: true, shot: 'after_header_390x844.png' },
    { label: '430x932-portrait', w: 430, h: 932, touch: true, shot: 'after_header_430x932.png' },
    { label: '667x375-landscape', w: 667, h: 375, touch: true },
    { label: '844x390-landscape', w: 844, h: 390, touch: true, shot: 'after_header_844x390_landscape.png' },
    { label: '768x1024-tablet', w: 768, h: 1024, touch: true, shot: 'after_header_768x1024.png' },
    { label: '1024x768-tablet-land', w: 1024, h: 768, touch: true, shot: 'after_header_1024x768.png' },
];

await mkdir(OUT_DIR, { recursive: true });
const browser = await chromium.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'],
});

let fails = 0;
try {
    for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({
            viewport: { width: vp.w, height: vp.h },
            hasTouch: vp.touch,
            isMobile: vp.touch && vp.w < 700,
        });
        const page = await ctx.newPage();
        await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForSelector('[data-testid="home-header"]', { timeout: 15000 });
        await page.waitForTimeout(700);

        const m = await page.evaluate(() => {
            const h = document.querySelector('[data-testid="home-header"]');
            const hero = document.querySelector('h1');
            const brand = h.querySelector('span');
            const tabs = Array.from(h.querySelectorAll('nav button')).filter((b) => b.getBoundingClientRect().width > 0);
            const gear = h.querySelector('button[aria-label="Studio settings"]');
            const open = h.querySelector('button[aria-label="Open Studio"]');
            const hs = getComputedStyle(h);
            const hr = h.getBoundingClientRect();
            const br = brand.getBoundingClientRect();
            const gr = gear.getBoundingClientRect();
            const or = open.getBoundingClientRect();
            const heror = hero ? hero.getBoundingClientRect() : null;
            const studio = tabs.find((t) => t.textContent.trim() === 'Studio');
            const proj = tabs.find((t) => t.textContent.trim() === 'My Projects');
            const btns = Array.from(h.querySelectorAll('button')).filter((b) => b.getBoundingClientRect().width > 0);
            const brandOverlap =
                (br.right > gr.left + 1 && Math.abs(br.top - gr.top) < 20) ||
                tabs.some((t) => {
                    const r = t.getBoundingClientRect();
                    return Math.abs(br.top - r.top) < 20 && br.right > r.left + 1;
                });
            return {
                overflow: document.documentElement.scrollWidth - window.innerWidth,
                sticky: hs.position === 'sticky',
                opaque: /^rgb\(/.test(hs.backgroundColor),
                noNegMargin: parseFloat(hs.marginLeft) >= -0.5 && parseFloat(hs.marginRight) >= -0.5,
                headerH: Math.round(hr.height * 10) / 10,
                heroGap: heror && heror.height > 0 ? Math.round((heror.top - hr.bottom) * 10) / 10 : null,
                brandOverlap,
                truncated: tabs.filter((t) => t.scrollWidth > t.clientWidth + 2).map((t) => t.textContent.trim()),
                openRightDelta: Math.round((or.right - window.innerWidth) * 10) / 10,
                openText: open.innerText.trim(),
                minTarget: Math.round(Math.min(...btns.map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))) * 10) / 10,
                equalTabs: Boolean(studio && proj && Math.abs(studio.getBoundingClientRect().width - proj.getBoundingClientRect().width) <= 2.5),
            };
        });

        const checks = [
            m.overflow <= 1,
            m.sticky,
            m.opaque,
            m.noNegMargin,
            !m.brandOverlap,
            m.truncated.length === 0,
            m.openRightDelta <= 1,
            m.minTarget >= 43.5,
            vp.w < 600 && vp.h >= 500 ? m.equalTabs && (vp.h <= 620 ? (m.heroGap === null || m.heroGap >= 23.5) : (m.heroGap ?? 0) >= 23.5) : true,
            vp.w < 360 ? m.openText === 'Open' : m.openText === 'Open Studio',
            vp.h < 500 ? m.headerH >= 46 && m.headerH <= 50 : true,
        ];
        const ok = checks.every(Boolean);
        console.log(ok ? 'PASS' : 'FAIL', vp.label, JSON.stringify(m));
        if (!ok) fails++;
        if (vp.shot) await page.screenshot({ path: path.join(OUT_DIR, vp.shot), fullPage: false });
        await ctx.close();
    }
} finally {
    await browser.close();
}

if (fails > 0) process.exit(1);
console.log('ALL 8 HOME HEADER VIEWPORTS PASSED!');
