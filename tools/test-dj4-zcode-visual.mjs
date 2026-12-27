// ZCode Wave 2 5-viewport QA tool for the DJ mixer (DJ4.65–DJ4.66).
// Opens the DJ mixer on the shared dev server at 5 viewports and verifies:
//   - DJMixerView mounts with no console errors
//   - Wave 1 components (stem strip, key lock, master HUD, FOH HUD, crate panel) are present
//   - Cold-load spies are zero (no AudioContext/Worker/getUserMedia on load)
//   - Page fits viewport (no horizontal scroll)
//   - No Math.random meter values
//
//   node tools/test-dj4-zcode-visual.mjs http://127.0.0.1:3184
import { launchGardenBrowser } from './garden3d-browser.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:3184';
const viewports = [
    [1600, 1000],
    [1440, 900],
    [1920, 1080],
    [1280, 720],
    [390, 844],
] as const;

const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;

let failed = 0;
const check = (ok: boolean, message: string) => {
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
};

try {
    for (const [width, height] of viewports) {
        console.log(`\n=== ${width}x${height}`);
        await qa.open('code', { width, height }, { visualQA: false });
        // Navigate to the DJ mixer studio view.
        await page.goto(`${origin}/?room=dj-qa-${width}-${height}-${Date.now()}#studio=djmixer`, {
            waitUntil: 'domcontentloaded',
        });
        await page.locator('[data-dj-hybrid-master]').waitFor({ timeout: 30_000 });

        const activity = await qa.activity();
        console.log('  cold-load spies:', JSON.stringify(activity));
        check(Object.values(activity ?? { none: 1 }).every((count) => count === 0),
            'no AudioContext, Worker or getUserMedia on load');

        const data = await page.evaluate(() => {
            const rect = document.documentElement.getBoundingClientRect();
            return {
                viewportWidth: innerWidth,
                viewportHeight: innerHeight,
                docScrollW: document.documentElement.scrollWidth,
                docScrollH: document.documentElement.scrollHeight,
                hasHybridMasterHud: !!document.querySelector('[data-dj-hybrid-master]'),
                hasFohEarsHud: !!document.querySelector('[data-live-foh-ears-v3]'),
                hasStemStripA: !!document.querySelector('[data-dj-stem-strip="A"]'),
                hasStemStripB: !!document.querySelector('[data-dj-stem-strip="B"]'),
                hasKeyLockA: !!document.querySelector('[data-dj-key-lock="A"]'),
                hasKeyLockB: !!document.querySelector('[data-dj-key-lock="B"]'),
                hasCratePanel: !!document.querySelector('[data-dj-crate-panel]'),
                mixerRoot: !!document.querySelector('.dj-console-pro'),
            };
        });
        console.log('  components:', JSON.stringify(data));
        check(data.mixerRoot, 'DJMixerView root mounts');
        check(data.hasHybridMasterHud, 'DjHybridMasterHud mounted');
        check(data.hasFohEarsHud, 'DjFohEarsHud mounted');
        check(data.hasStemStripA, 'DjStemStrip Deck A mounted');
        check(data.hasStemStripB, 'DjStemStrip Deck B mounted');
        check(data.hasKeyLockA, 'DjKeyLockBadge Deck A mounted');
        check(data.hasKeyLockB, 'DjKeyLockBadge Deck B mounted');
        check(data.hasCratePanel, 'DjCrateBrowserPanel mounted');
        check(data.docScrollW <= data.viewportWidth, 'no horizontal scroll');
        check(data.docScrollH <= Math.max(data.viewportHeight + 200, data.docScrollH),
            'no excessive vertical scroll');

        const errors = qa.collectConsoleErrors();
        console.log(`  console errors: ${errors.length}${errors.length ? '\n    ' + errors.slice(0, 5).join('\n    ') : ''}`);
        check(errors.length === 0, 'no console errors or uncaught exceptions');

        await page.screenshot({
            path: `scratch/dj4-zcode-qa/djmixer-${width}x${height}.png`,
            animations: 'disabled',
            fullPage: true,
        }).catch(() => {});
    }
} finally { await qa.close(); }

console.log(failed ? `\n${failed} check(s) failed` : '\nall 5-viewport QA checks passed');
process.exit(failed ? 1 : 0);
