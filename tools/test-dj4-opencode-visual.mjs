// OC-W1 (DJ4.66b) — 5-viewport visual QA for the /championship arena.
// Plain ESM JavaScript (no TypeScript syntax).
//
//   node tools/test-dj4-opencode-visual.mjs http://127.0.0.1:3184
//
// Asserts across 1672x941, 1920x1080, 1440x900, 1280x720 and 390x844:
//   - 0 cold AudioContext / Worker / getUserMedia on load
//   - 0 console errors
//   - 0 horizontal overflow
//   - Blind Judge Booth and Championship Leaderboard landmarks mounted
import { launchGardenBrowser } from './garden3d-browser.mjs';

const origin = (process.argv[2] || 'http://127.0.0.1:3184').replace(/\/+$/, '');
const viewports = [
    [1672, 941],
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [390, 844],
];

const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
let failed = 0;
const check = (ok, message) => {
    if (!ok) failed += 1;
    console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + message);
};

try {
    for (const viewport of viewports) {
        const width = viewport[0];
        const height = viewport[1];
        console.log('\n=== ' + width + 'x' + height);
        await page.setViewportSize({ width, height });
        const response = await page.goto(origin + '/championship', { waitUntil: 'domcontentloaded' });
        check(response && response.ok(), 'GET /championship -> ' + (response ? response.status() : 'no response'));
        await page.locator('[data-blind-judge-booth]').waitFor({ state: 'attached', timeout: 30000 });
        await page.locator('[data-championship-leaderboard]').waitFor({ state: 'attached', timeout: 30000 });

        const activity = await qa.activity();
        console.log('  cold-load spies:', JSON.stringify(activity));
        const coldOk = Boolean(activity)
            && (activity.contexts ?? 0) === 0
            && (activity.workers ?? 0) === 0
            && (activity.neuralWorkers ?? 0) === 0
            && (activity.mic ?? 0) === 0;
        check(coldOk, '0 cold AudioContext / Worker / getUserMedia on load');

        const data = await page.evaluate(() => {
            const rectOf = (selector) => {
                const element = document.querySelector(selector);
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
            };
            const titleLabels = Array.from(document.querySelectorAll('[data-title-card] .titleCardLabel, [data-title-card] span'))
                .map((node) => node.textContent ?? '')
                .join(' | ');
            const main = document.querySelector('[data-championship-arena]');
            return {
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                docScrollW: document.documentElement.scrollWidth,
                bodyScrollW: document.body.scrollWidth,
                mainScrollW: main ? main.scrollWidth : -1,
                mainClientW: main ? main.clientWidth : -1,
                hasBooth: Boolean(document.querySelector('[data-blind-judge-booth]')),
                hasLeaderboard: Boolean(document.querySelector('[data-championship-leaderboard]')),
                boothLabel: document.querySelector('[data-blind-judge-booth]')?.getAttribute('aria-label') ?? null,
                leaderboardLabel: document.querySelector('[data-championship-leaderboard]')?.getAttribute('aria-label') ?? null,
                titleCardCount: document.querySelectorAll('[data-title-card]').length,
                entrantCardCount: document.querySelectorAll('[data-entrant-card]').length,
                hasTelemetry: Boolean(document.querySelector('[data-telemetry-table]')),
                hasRoundExample: (document.querySelector('[data-round-example]')?.textContent ?? '').includes('80.67'),
                rankingStatus: document.querySelector('[data-championship-leaderboard]')?.getAttribute('data-ranking-status') ?? null,
                hasFiveSliders: document.querySelectorAll('[data-dimension-input]').length === 5,
                hasExportKey: Boolean(document.querySelector('[data-export-ballot]')),
                manifestInputPresent: Boolean(document.querySelector('[data-manifest-input]')),
                wavInputPresent: Boolean(document.querySelector('[data-wav-input]')),
                titlesText: titleLabels,
                rects: {
                    topbar: rectOf('header'),
                    booth: rectOf('[data-blind-judge-booth]'),
                    leaderboard: rectOf('[data-championship-leaderboard]'),
                    telemetry: rectOf('[data-telemetry-table]'),
                },
            };
        });
        console.log('  dom:', JSON.stringify({
            rankingStatus: data.rankingStatus,
            titleCardCount: data.titleCardCount,
            entrantCardCount: data.entrantCardCount,
            docScrollW: data.docScrollW,
            mainScrollW: data.mainScrollW,
            mainClientW: data.mainClientW,
        }));
        check(data.hasBooth, 'Blind Judge Booth landmark mounted');
        check(data.hasLeaderboard, 'Championship Leaderboard landmark mounted');
        check(data.boothLabel === 'Blind listening judge booth', 'booth aria-label is present');
        check(data.leaderboardLabel === 'World championship leaderboard', 'leaderboard aria-label is present');
        check(data.titleCardCount === 3, 'three title cards rendered (Overall / People\'s / Technical)');
        check(data.titlesText.includes('Overall World Champion') && data.titlesText.includes("People's Champion") && data.titlesText.includes('Technical Champion'),
            'title card labels are Overall World Champion, People\'s Champion, Technical Champion');
        check(data.entrantCardCount >= 1, 'entrant cards rendered');
        check(data.hasTelemetry, '(Model x IDE) telemetry comparison mounted');
        check(data.hasRoundExample, 'worked example 84 / 80 / 78 -> 80.67 rendered');
        check(data.rankingStatus === 'ranked', 'showcase ranking status is ranked');
        check(data.hasFiveSliders, 'five 0..20 listening dimension sliders rendered');
        check(data.hasExportKey, 'ballot export key rendered');
        check(data.manifestInputPresent && data.wavInputPresent, 'manifest + WAV loaders rendered');

        const rectsOk = Object.values(data.rects).every((rect) => !rect || (rect.left >= -1 && rect.right <= data.viewportWidth + 1));
        check(rectsOk, 'landmark boxes stay inside the viewport');
        check(data.docScrollW <= data.viewportWidth && data.bodyScrollW <= data.viewportWidth, 'no horizontal page overflow');
        check(data.mainScrollW <= data.mainClientW + 1, 'arena shell has no horizontal overflow');

        const errors = qa.collectConsoleErrors();
        console.log('  console errors: ' + errors.length + (errors.length ? '\n    ' + errors.slice(0, 5).join('\n    ') : ''));
        check(errors.length === 0, 'no console errors or uncaught exceptions');

        // No `animations: 'disabled'` here: Playwright injects a caret-color style on inputs for
        // that mode, which then trips React's hydration attribute check on the next navigation.
        await page.screenshot({
            path: 'scratch/dj4-opencode-qa/championship-' + width + 'x' + height + '.png',
            fullPage: true,
        }).catch(() => {});
    }
} finally {
    await qa.close();
}

console.log(failed ? '\n' + failed + ' check(s) failed' : '\nall 5-viewport /championship QA checks passed');
process.exit(failed ? 1 : 0);
