// Automated Playwright StrudelAI Live DJ Benchmark Runner & Reference Agent Verifier
// Usage:
//   node tools/run-dj-benchmark.mjs http://127.0.0.1:3163 --duration 20 --reference-agent
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const urlArg = args.find((a) => /^https?:\/\//i.test(a)) ?? 'http://127.0.0.1:3163';
const durIdx = args.indexOf('--duration');
const durationSec = durIdx >= 0 ? Math.max(15, Number(args[durIdx + 1]) || 120) : 120;
const runReferenceAgent = args.includes('--reference-agent');
const outDir = resolve(process.env.STRUDEL_BENCHMARK_OUT ?? 'scratch/dj-benchmark');
await mkdir(outDir, { recursive: true });

const base = new URL(urlArg);
base.searchParams.set('benchmark', '1');
base.searchParams.set('duration', String(durationSec));

const executablePath =
    process.env.AETHER_QA_BROWSER ||
    [
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        '/usr/bin/chromium',
    ].find(existsSync);
assert.ok(executablePath, 'No Chromium/Edge executable found. Set AETHER_QA_BROWSER.');

const browser = await chromium.launch({
    executablePath,
    headless: !args.includes('--headed'),
    args: [
        '--no-first-run',
        '--no-proxy-server',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=user-gesture-required',
    ],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(10_000);

try {
    await page.goto(base.href, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('dj-benchmark-hud').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => Boolean(window.__strudelWorkstation3D?.ready), null, { timeout: 25_000 });

    if (runReferenceAgent) {
        // 1. Ignition: Start playback and sculpt BPM + Key
        const transport = page.getByTestId('home-deck-transport');
        await transport.getByRole('button', { name: 'Play', exact: true }).click();
        await page.waitForFunction(
            () => document.querySelector('[data-testid="home-deck-transport"]')?.getAttribute('data-state') === 'playing',
        );
        await transport.getByRole('button', { name: 'Deck', exact: true }).click();
        const deckPopover = page.getByRole('region', { name: 'Deck controls' });
        await deckPopover.getByLabel('BPM').fill('128');
        await deckPopover.getByLabel('Key').selectOption('E phrygian');
        await page.keyboard.press('Escape');

        // 2. Verify zero-timeout hit-tested actuation on projected 3D pads & knobs!
        const t0 = performance.now();
        await page.locator('[data-pad-stem="drums"]').click(); // Breakdown mute
        await page.locator('[data-knob="filter"]').fill('0.58');
        await page.locator('[data-knob="resonance"]').fill('0.62');
        await page.locator('[data-control="pitch-fader"]').fill('0.03');
        const hitLatencyMs = Math.round(performance.now() - t0);
        assert.ok(hitLatencyMs < 3000, `Projected 3D controls must actuate without 15s occlusion timeout (took ${hitLatencyMs}ms)`);

        await page.waitForTimeout(Math.round(durationSec * 250));
        await page.locator('[data-pad-stem="drums"]').click(); // Drop drums back in

        // 3. Hot-swap live-coded E Phrygian acid pattern with .acidenv() on OLED
        const oled = page.getByTestId('turntable-oled');
        const cm = oled.locator('.cm-content');
        await cm.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.insertText(
            [
                'stack(',
                '  // drums',
                '  s("aether_rock_kick*2 [~ aether_rock_snare] aether_rock_kick aether_rock_snare, aether_rock_hat*8").gain(0.74),',
                '  // bass',
                '  note("e1 e2 f1 e2 g1 f1 bb1 b1").s("sawtooth").lpf(420).lpq(9).acidenv(0.75).gain(0.72),',
                '  // melody',
                '  note("e4 f4 g4 b4").s("rhodes").room(0.5).delay(0.35).gain(0.46)',
                ')',
            ].join('\n'),
        );
        await oled.getByRole('button', { name: 'Run', exact: true }).click();

        const remainingMs = Math.max(2500, durationSec * 1000 - Math.round(durationSec * 250) - 3500);
        await page.waitForTimeout(remainingMs);

        // 4. Clean DJ outro stop
        await transport.getByRole('button', { name: 'Stop', exact: true }).click();
        await page.waitForTimeout(400);
    } else {
        await page.waitForTimeout(durationSec * 1000);
    }

    const report = await page.evaluate(() => window.__STRUDEL_BENCHMARK__?.exportReport() ?? null);
    assert.ok(report, 'Benchmark report missing from window.__STRUDEL_BENCHMARK__');

    const jsonPath = join(outDir, 'dj-benchmark-report.json');
    await writeFile(jsonPath, JSON.stringify(report, null, 2));
    console.log('StrudelAI DJ Benchmark Report:', JSON.stringify(report.scorecard, null, 2));
    console.log('Saved full report to:', jsonPath);
} finally {
    await browser.close();
}
