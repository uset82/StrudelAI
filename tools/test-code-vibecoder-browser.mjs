import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchGardenBrowser, assertCold, pcmStats } from './garden3d-browser.mjs';

const origin = process.env.STRUDEL_ORIGIN || 'http://127.0.0.1:3163';
const outDir = process.env.VIBECODER_QA_OUT || path.resolve('scratch/code-vibecoder-qa');
await mkdir(outDir, { recursive: true });

const VIEWPORTS = [
    { name: '1672x941', width: 1672, height: 941 },
    { name: '1920x1080', width: 1920, height: 1080 },
    { name: '1440x900', width: 1440, height: 900 },
    { name: '1280x720', width: 1280, height: 720 },
    { name: '390x844', width: 390, height: 844 },
];

const report = { origin, checks: [] };

async function check(name, fn) {
    try {
        const result = await fn();
        report.checks.push({ name, status: 'pass', ...result });
        console.log(`PASS  ${name}`);
    } catch (error) {
        report.checks.push({ name, status: 'fail', error: String(error?.stack || error) });
        console.error(`FAIL  ${name}: ${error?.message || error}`);
        process.exitCode = 1;
    }
}

const qa = await launchGardenBrowser({ origin });
try {
    const { page } = qa;

    await check('Cold load #studio=code has 0 AudioContexts, 0 Workers, and loads 3D Living Code GLB', async () => {
        await qa.open('code', { width: 1672, height: 941 });
        const cold = await qa.activity();
        assertCold(cold);

        await page.locator('[data-vibecoder-workspace="true"]').waitFor({ timeout: 10000 });
        await page.locator('[data-living-code-scene="true"][data-renderer="r3f"][data-botanical-model="loaded"]').waitFor({ timeout: 15000 });
        await page.locator('[data-live-sound-lab="true"]').waitFor({ timeout: 5000 });

        // Confirm top bar Chat switch and Browser/Mixer switches are all visible in 1672x941 without clipping
        const dockVisibility = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('.wb-dock-switches button'));
            return buttons.map(btn => {
                const rect = btn.getBoundingClientRect();
                return {
                    label: btn.getAttribute('aria-label'),
                    width: Math.round(rect.width),
                    right: Math.round(rect.right),
                    clipped: rect.right > window.innerWidth + 1,
                };
            });
        });
        assert.ok(dockVisibility.every(b => b.width > 10 && !b.clipped), `Top bar dock buttons clipped: ${JSON.stringify(dockVisibility)}`);

        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(outDir, 'vibecoder_idle_1672x941.png') });
        return { activity: cold, dockVisibility };
    });

    await check('Clicking Living Code stem HUD badges syncs active stem highlight across Editor, Browser, and Mixer', async () => {
        await page.locator('[data-stem-hud="drums"]').click();
        await page.locator('[data-ai-draft-track="drums"]').waitFor({ timeout: 4000 });
        const drumsMixerSelected = await page.locator('[data-lab-channel="drums"]').getAttribute('data-selected');
        assert.equal(drumsMixerSelected, 'true', 'Drums mixer strip should highlight when Drums branch is selected');

        await page.locator('[data-stem-hud="bass"]').click();
        await page.locator('[data-ai-draft-track="bass"]').waitFor({ timeout: 4000 });
        const bassMixerSelected = await page.locator('[data-lab-channel="bass"]').getAttribute('data-selected');
        assert.equal(bassMixerSelected, 'true', 'Bass mixer strip should highlight when Bass branch is selected');
        return { synced: ['drums', 'bass'] };
    });

    await check('Run mix produces live non-silent Strudel audio and animates Live Sound Laboratory', async () => {
        await page.getByRole('button', { name: 'Run mix', exact: true }).click();
        await page.waitForFunction(() => window.__gardenQaPcm?.recordingReady?.(), undefined, { timeout: 15000 });
        await page.evaluate(() => window.__gardenQaPcm.start());
        await page.waitForTimeout(1100);
        await page.screenshot({ path: path.join(outDir, 'vibecoder_playing_1672x941.png') });
        const [pcm] = await page.evaluate(() => window.__gardenQaPcm.stop());
        await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
        const stats = pcm ? pcmStats(pcm) : null;
        assert.ok(stats && stats.rms > 0.001, `Expected audible Strudel PCM output, got ${JSON.stringify(stats)}`);
        return { pcm: stats };
    });

    await check('Channel rack E2E workflow remains intact from VibeCoder header', async () => {
        await page.getByRole('button', { name: 'Channel rack', exact: true }).click();
        const rack = page.getByRole('region', { name: 'Track drafts in Code' });
        await rack.waitFor({ timeout: 5000 });
        await rack.getByRole('button', { name: 'Select Bass source', exact: true }).click();
        await rack.getByRole('button', { name: 'Edit Bass source', exact: true }).click();
        await page.locator('#studio-draft-code').waitFor({ timeout: 5000 });
        // Confirm structured CodeRefinementCard also appears in Strudel chat while Bass draft is open
        await page.locator('[data-code-refinement-card="true"]').waitFor({ timeout: 5000 });
        await page.getByRole('button', { name: 'Living Code', exact: true }).click();
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(outDir, 'vibecoder_ai_draft_1672x941.png') });
        await page.locator('[data-code-refinement-card="true"]').getByRole('button', { name: 'Discard', exact: true }).click();
        return { refinementCardVerified: true };
    });

    await check('All 5 target viewports render with zero horizontal overflow', async () => {
        const overflowResults = [];
        for (const vp of VIEWPORTS) {
            await page.setViewportSize({ width: vp.width, height: vp.height });
            await page.waitForTimeout(300);
            const metrics = await page.evaluate(() => ({
                innerWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
            }));
            overflowResults.push({ ...vp, ...metrics });
            assert.ok(metrics.scrollWidth <= metrics.innerWidth + 2, `Horizontal overflow at ${vp.name}: ${JSON.stringify(metrics)}`);
            await page.screenshot({ path: path.join(outDir, `vibecoder_${vp.name}.png`) });
        }
        return { viewports: overflowResults };
    });

    const errors = qa.collectConsoleErrors();
    assert.equal(errors.length, 0, `Unexpected console/page errors: ${JSON.stringify(errors)}`);
} finally {
    await qa.close();
}

await check('WebGL-disabled fallback renders interactive SVG tree cleanly with 0 workers', async () => {
    const fb = await launchGardenBrowser({ origin, disableWebGL: true });
    try {
        await fb.open('code', { width: 1440, height: 900 });
        const cold = await fb.activity();
        assertCold(cold);
        await fb.page.locator('[data-living-code-scene="true"][data-renderer="fallback"]').waitFor({ timeout: 10000 });
        await fb.page.locator('[data-stem-hud="melody"]').click();
        await fb.page.locator('[data-ai-draft-track="melody"]').waitFor({ timeout: 4000 });
        const errors = fb.collectConsoleErrors();
        assert.equal(errors.length, 0, `Fallback console errors: ${JSON.stringify(errors)}`);
        return { renderer: 'fallback', activity: cold };
    } finally {
        await fb.close();
    }
});

await writeFile(path.join(outDir, 'vibecoder-qa-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Saved report to', path.join(outDir, 'vibecoder-qa-report.json'));
