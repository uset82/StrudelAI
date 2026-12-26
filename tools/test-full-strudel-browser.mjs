// Redline, a two-minute set written in full Strudel by an AI, plays in the studio exactly as the studio's checker read it.
// Fifteen scores go into one take, two bars each: every stem must schedule the notes the checker promised, and be heard.
//   npx tsx tools/test-full-strudel-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const { strudelDraftPattern } = createRequire(import.meta.url)('../src/lib/studio/strudelDraftRuntime.ts');
const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const ORBITS = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 };
const BARS = 2;

/** What a listener would call the same hit: when it starts, and which sound or pitch it is. */
const hits = (haps, bar) => haps
    .map(hap => [Math.round((hap.begin - bar) * 1e4) / 1e4, hap.s ?? '', hap.note ?? '', hap.n ?? ''].join(' ')).sort();
const read = (code, bar) => hits(strudelDraftPattern(code).queryArc(bar, bar + 1).filter(hap => hap.hasOnset())
    .map(hap => ({ ...hap.value, begin: hap.whole.begin.valueOf() })), bar);

const stems = JSON.parse(readFileSync(new URL('../docs/fixtures/strudel-language/redline-stems.json', import.meta.url), 'utf8'));
const scores = [...Map.groupBy(stems, stem => stem.score)].map(([name, parts]) => ({ name, parts }));
// Some stems rest for a few bars, so each score gets two bars in which all of its stems have notes.
const fits = scores.map(({ parts }) => scores.map((_, slot) =>
    parts.every(part => read(part.code, slot * BARS).length + read(part.code, slot * BARS + 1).length > 0)));
const holder = [];
const place = (score, seen) => fits[score].some((fit, slot) => {
    if (!fit || seen.has(slot)) return false;
    seen.add(slot);
    if (holder[slot] !== undefined && !place(holder[slot], seen)) return false;
    holder[slot] = score;
    return true;
});
scores.forEach(({ name }, score) => assert.ok(place(score, new Set()), `${name} has no two bars in which every stem plays`));
const slots = holder.map((score, slot) => ({ first: slot * BARS, ...scores[score] }));
const score = parts => `stack(\n${parts.map(part => `  // ${part.stem.toUpperCase()}\n  ${part.code}`).join(',\n')}\n)`;

const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const complaints = [];
page.on('console', message => {
    if (/\[query\]|\[\w+\] (error|skip)|not found|could not load|is not a function/i.test(message.text())) complaints.push(message.text().slice(0, 200));
});
try {
    await page.goto(origin + '/?room=full-strudel-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    await editor.fill(score(slots[0].parts));
    const bpm = page.getByLabel('Live session tempo in beats per minute');
    await bpm.fill('200');
    await bpm.press('Enter');
    await page.getByLabel('Live take controls').click();
    const total = slots.length * BARS;
    await page.getByLabel('Length (bars)').fill(String(total));
    await page.getByLabel('Echo tail (s)').fill('0');
    await page.getByLabel('Section map').fill('1 Go');
    for (const slot of slots.slice(1)) {
        await editor.fill(score(slot.parts));
        await page.locator('[data-live-cue-bar]').fill(String(slot.first + 1));
        await page.locator('[data-live-label]').fill(slot.name);
        await page.locator('[data-live-add-score-cue]').click();
        await page.locator('[data-live-setlist-cue]').getByText(slot.name).waitFor();
    }
    await editor.fill(score(slots[0].parts));
    await page.getByRole('button', { name: 'Start recorded take' }).click();

    const summary = page.locator('[data-live-take] summary');
    await summary.getByText(new RegExp(`Bar 1 / ${total}`)).waitFor({ timeout: 60_000 });
    await page.evaluate(({ orbits, total }) => {
        const taps = new Map();
        const state = window.qaBars = Array.from({ length: total }, () => ({ haps: null, peaks: {} }));
        window.qaTimer = setInterval(() => {
            const scheduler = window.__strudelScheduler__;
            const start = window.getLiveTakeOrigin?.();
            if (!scheduler?.pattern || !Number.isFinite(start)) return;
            const now = scheduler.now() - start;
            const bar = Math.floor(now);
            if (!state[bar]) return;
            // Half-way through a bar the cue for it has long been taken.
            if (!state[bar].haps && now - bar > .5) {
                state[bar].haps = scheduler.pattern.queryArc(start + bar, start + bar + 1).filter(hap => hap.hasOnset())
                    .map(hap => ({ begin: hap.whole.begin.valueOf() - start, orbit: hap.value.orbit, s: hap.value.s, note: hap.value.note, n: hap.value.n }));
            }
            for (const orbit of orbits) {
                const output = window.getStudioOrbitOutput?.(orbit);
                if (!output) continue;
                if (!taps.has(orbit)) {
                    const tap = new AnalyserNode(output.context, { fftSize: 2048 });
                    output.connect(tap);
                    taps.set(orbit, { tap, samples: new Float32Array(2048) });
                }
                const { tap, samples } = taps.get(orbit);
                tap.getFloatTimeDomainData(samples);
                let peak = 0;
                for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
                state[bar].peaks[orbit] = Math.max(state[bar].peaks[orbit] ?? 0, peak);
            }
        }, 20);
    }, { orbits: Object.values(ORBITS), total });
    await summary.getByText('Ended', { exact: true }).waitFor({ timeout: 90_000 });
    const bars = await page.evaluate(() => { clearInterval(window.qaTimer); return window.qaBars; });

    let notes = 0, heard = 0;
    const silent = [];
    for (const slot of slots) {
        for (const part of slot.parts) {
            const orbit = ORBITS[part.stem];
            let promised = 0, peak = 0;
            for (let bar = slot.first; bar < slot.first + BARS; bar++) {
                assert.ok(bars[bar].haps, `Bar ${bar + 1} was never read`);
                const expected = read(part.code, bar);
                assert.deepEqual(hits(bars[bar].haps.filter(hap => hap.orbit === orbit), bar), expected, `${slot.name}, ${part.stem}, bar ${bar + 1}`);
                promised += expected.length;
                peak = Math.max(peak, bars[bar].peaks[orbit] ?? 0);
            }
            notes += promised;
            if (peak > 1e-3) heard++;
            else silent.push(`${slot.name} ${part.stem}: ${promised} notes, peak ${peak.toFixed(5)}`);
        }
    }
    assert.deepEqual(silent, [], 'Every stem must be heard');
    assert.deepEqual(complaints, [], 'Strudel must not complain');
    console.log(`${slots.length} scores in one take: ${notes} notes scheduled as the checker read them, ${heard} of ${stems.length} stems heard, no complaint from Strudel.`);
} finally { await qa.close(); }
