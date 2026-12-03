import { chromium } from 'playwright-core';
import path from 'node:path';

const BASE_URL = process.env.STRUDEL_TEST_URL || 'http://localhost:3163';
const OUT_DIR = process.env.STRUDEL_SHOT_DIR || 'C:/Users/carlos/.gemini/antigravity/brain/82b55c04-5ac0-4894-9c2f-755126a7e3e8';
const EDGE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const CASES = [
    { label: '320x568-portrait', w: 320, h: 568, touch: true, shot: 'restored_home_320x568.png' },
    { label: '390x844-portrait', w: 390, h: 844, touch: true, shot: 'restored_home_390x844_vertical.png' },
    { label: '844x390-landscape', w: 844, h: 390, touch: true, shot: 'restored_home_844x390_horizontal.png' },
    { label: '768x1024-tablet', w: 768, h: 1024, touch: true },
    { label: '1440x900-desktop', w: 1440, h: 900, touch: false, shot: 'restored_home_1440x900_desktop.png' },
];

const browser = await chromium.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'],
});

let fails = 0;
try {
    for (const vp of CASES) {
        const ctx = await browser.newContext({
            viewport: { width: vp.w, height: vp.h },
            hasTouch: vp.touch,
            isMobile: vp.touch && vp.w < 700,
        });
        const page = await ctx.newPage();
        await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForSelector('header nav', { timeout: 15000 });
        await page.waitForTimeout(2200);

        const m = await page.evaluate(() => {
            const header = document.querySelector('header');
            const hero = document.querySelector('h1');
            const brand = header.querySelector('span');
            const tabs = Array.from(header.querySelectorAll('nav button')).filter((b) => b.getBoundingClientRect().width > 0);
            const gear = header.querySelector('button[aria-label="Studio settings"]');
            const open = header.querySelector('button[aria-label="Open Studio"]');
            const stage = document.querySelector('[data-testid="workstation-3d-stage"], [data-testid="workstation-3d-fallback"]');
            const canvas = stage?.querySelector('canvas');
            const hr = header.getBoundingClientRect();
            const heror = hero?.getBoundingClientRect();
            const br = brand.getBoundingClientRect();
            const gr = gear.getBoundingClientRect();
            const or = open.getBoundingClientRect();
            const sr = stage?.getBoundingClientRect();
            const cr = canvas?.getBoundingClientRect();
            const studio = tabs.find((t) => t.textContent.trim() === 'Studio');
            const proj = tabs.find((t) => t.textContent.trim() === 'My Projects');
            const overlap =
                (br.right > gr.left + 1 && Math.abs(br.top - gr.top) < 20) ||
                tabs.some((t) => {
                    const r = t.getBoundingClientRect();
                    return Math.abs(br.top - r.top) < 20 && br.right > r.left + 1;
                });
            const twoRow = Boolean(studio && br && studio.getBoundingClientRect().top > br.bottom - 2);
            return {
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                noHorizScroll: document.documentElement.scrollWidth === window.innerWidth,
                overlap,
                headerOverlapsHero: Boolean(heror && heror.height > 0 && hr.bottom > heror.top + 1),
                headerHeight: Math.round(hr.height),
                heroGap: heror && heror.height > 0 ? Math.round(heror.top - hr.bottom) : null,
                twoRow,
                truncated: tabs.filter((t) => t.scrollWidth > t.clientWidth + 2).map((t) => t.textContent.trim()),
                equalTabs: Boolean(studio && proj && Math.abs(studio.getBoundingClientRect().width - proj.getBoundingClientRect().width) <= 2.5),
                openFits: or.right <= window.innerWidth + 1,
                turntableVisible: Boolean(sr && sr.width >= 200 && sr.height >= 150),
                canvasSize: cr ? `${Math.round(cr.width)}x${Math.round(cr.height)}` : 'fallback',
            };
        });

        const ok =
            m.noHorizScroll &&
            !m.overlap &&
            !m.headerOverlapsHero &&
            m.truncated.length === 0 &&
            m.openFits &&
            m.turntableVisible &&
            (vp.w < 600 && vp.h >= 500 ? m.twoRow && m.equalTabs : true);

        console.log(ok ? 'PASS' : 'FAIL', vp.label, JSON.stringify(m));
        if (!ok) fails++;
        if (vp.shot) await page.screenshot({ path: path.join(OUT_DIR, vp.shot), fullPage: false });
        await ctx.close();
    }
} finally {
    await browser.close();
}

if (fails > 0) process.exit(1);
console.log('ALL RESTORED HOME + TURNTABLE CHECKS PASSED!');
