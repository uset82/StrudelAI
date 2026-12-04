// Exercise Home, the deployed agent route and the audio engine in a fresh browser session.
// Run with: node --import tsx tools/test-spanish-salsa-browser.mjs <studio URL>
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';

const { validateGeneratedTracks } = createRequire(import.meta.url)('../src/lib/music/strudelValidation.ts');
const url = new URL(process.argv[2]);
url.searchParams.set('room', 'salsa-check-' + Date.now());
url.hash = 'home';
const executablePath = process.env.AETHER_QA_BROWSER || (process.platform === 'win32'
    ? ['C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
    : undefined);
const browser = await chromium.launch({ executablePath });
try {
    const page = await browser.newPage();
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    const input = page.getByRole('textbox', { name: 'Music request' });
    const response = () => page.waitForResponse(r =>
        new URL(r.url()).pathname === '/api/agent' && r.request().method() === 'POST', { timeout: 65000 });
    async function ask(prompt) {
        await input.fill(prompt);
        const [r] = await Promise.all([response(), page.getByRole('button', { name: 'Send', exact: true }).click()]);
        assert.equal(r.status(), 200, prompt);
        return r.json();
    }
    for (const prompt of ['hi', 'quien eres?']) {
        const greeting = await ask(prompt);
        assert.equal(greeting.type, 'chat', prompt);
        assert.ok(greeting.message && !greeting.retry, prompt);
    }
    const prompt = 'toca una salsa';
    let take = await ask(prompt);
    const review = page.getByRole('region', { name: 'Coding assistant review' });
    if (take.type === 'chat') {
        assert.equal(take.builtInAvailable, true, 'An unavailable provider should offer salsa');
        const [r] = await Promise.all([response(), review.getByRole('button', { name: /built-in|generador local/i }).click()]);
        assert.equal(r.status(), 200);
        take = await r.json();
    }
    assert.equal(take.type, 'update_tracks');
    assert.ok(['openrouter', 'builtin'].includes(take.author));
    assert.equal(take.disposition, 'play');
    const validation = validateGeneratedTracks(take.tracks, prompt);
    assert.ok(validation.valid, JSON.stringify(validation.issues));
    assert.doesNotMatch(take.thought, /moved the bass low-pass down/i);
    await review.waitFor();
    const play = review.getByRole('button', { name: 'Play', exact: true });
    const undo = review.getByRole('button', { name: 'Undo', exact: true });
    await play.or(undo).first().waitFor();
    if (await play.isVisible()) await play.click();
    await undo.waitFor();
    const peak = await page.evaluate(async () => {
        const output = window.getStudioAudioOutput();
        const analyser = output.context.createAnalyser();
        output.connect(analyser);
        try {
            const samples = new Float32Array(analyser.fftSize);
            let max = 0;
            for (let i = 0; i < 80; i++) {
                analyser.getFloatTimeDomainData(samples);
                for (const sample of samples) max = Math.max(max, Math.abs(sample));
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            return max;
        } finally { output.disconnect(analyser); }
    });
    assert.ok(peak > 0.001, 'Salsa should reach the master output');
    console.log(JSON.stringify({ origin: url.origin, author: take.author, bpm: take.bpm, peak }));
} finally {
    await browser.close();
}
