// Rehearsed before the crowd hears it: in a running take a typo, a sound that doesn't exist and a jump in level are each
// held back while the music goes on unchanged, and a good score starts on its bar. "Arm anyway" plays a held-back score.
// The official AI tool gets the same report on a server with AETHER_HOSTED_PAIRING=1 (a local dev server).
//   node tools/test-rehearsal-browser.mjs http://127.0.0.1:3163
import assert from 'node:assert/strict';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';
import { isHosted, pairPerformer } from './studio-ai-client.mjs';
import { loudness, recordStems, runScore } from './studio-recording.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3163');
const hosted = await isHosted(origin);
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa, notes = [];
const write = stems => `stack(\n${Object.entries(stems).map(([stem, line]) => `  // ${stem.toUpperCase()}\n  ${line}`).join(',\n')}\n)`;
const mix = (gain = .35, kick = 's("bd*4")') => ({
    drums: `${kick}.gain(${(gain * 1.6).toFixed(2)})`,
    bass: `note("c2*8").s("sawtooth").lpf(900).clip(.9).gain(${gain})`,
    melody: `note("<[c4,eb4,g4] [ab3,c4,eb4]>").s("triangle").clip(1).gain(${gain})`,
});
const good = { ...mix(), melody: 'note("c5 eb5 g5 c6").s("triangle").clip(.9).gain(.35)' };
const scores = {
    Typo: { ...mix(), bass: 'note("c2*8").s("sawtooth").lpff(900).gain(.35)' },
    Missing: mix(.35, 's("bdd*4")'),
    Jump: mix(.8),
    Good: good,
};
const editor = page.locator('#strudel-code-editor'), row = label => page.locator('[data-live-cue-item]').filter({ hasText: label });
const untilBar = at => page.waitForFunction(at => window.__strudelScheduler__.now() - window.getLiveTakeOrigin() > at - 1, at, { timeout: 60_000, polling: 20 });
async function arm(label, stems, bar) {
    await editor.fill(write(stems));
    await page.locator('[data-live-grid]').selectOption('at_bar');
    await page.locator('[data-live-cue-bar]').fill(String(bar));
    await page.locator('[data-live-label]').fill(label);
    await page.locator('[data-live-arm-edit]').click();
}
const sounding = () => page.evaluate(() => window.__aetherLastEvaluatedCode__);

try {
    await page.goto(origin + '/?room=rehearsal-' + Date.now() + '#studio=code', { waitUntil: 'domcontentloaded' });
    await runScore(page, mix(), 120);
    await page.locator('[data-live-summary]').click();

    // The key, before the show. The reading is that of the live mix.
    const report = page.locator('[data-live-rehearsal]');
    await page.locator('[data-live-rehearse]').click();
    await page.locator('[data-live-rehearsal="ok"]').waitFor({ timeout: 30_000 });
    notes.push('Rehearse score: ' + await report.innerText());
    assert.match(await report.innerText(), /No problems\. -\d+ LUFS \(drums -\d+, bass -\d+, melody -\d+\)/);

    // Before a take the key goes through the whole setlist. The jump on bar 9 is measured against the loudest before it.
    for (const [label, bar, stems] of [['Louder', 5, mix(.55)], ['Lost sound', 7, scores.Missing], ['Too much', 9, mix(1.3)]]) {
        await editor.fill(write(stems));
        await page.locator('[data-live-cue-bar]').fill(String(bar));
        await page.locator('[data-live-label]').fill(label);
        await page.locator('[data-live-add-score-cue]').click();
    }
    await editor.fill(write(mix()));
    assert.equal(await page.locator('[data-live-rehearse]').innerText(), 'Rehearse set');
    await page.locator('[data-live-rehearse]').click();
    await page.locator('[data-live-rehearsal="problem"]').filter({ hasText: 'Too much' }).waitFor({ timeout: 45_000 });
    notes.push('Rehearse set: ' + await report.innerText());
    assert.match(await report.innerText(), /^Bar 7, Lost sound: No sound called bdd\. Did you mean bd\? Bar 9, Too much: 7\.\d dB louder than anything so far/);
    for (let left = 3; left; left--) await page.locator('[data-live-setlist-cue]').first().getByRole('button', { name: /remove/i }).click();

    await page.locator('[data-live-length]').fill(hosted ? '26' : '15');
    await page.locator('[data-live-tail]').fill('0');
    if (await page.locator('[data-live-auto-download]').isChecked()) await page.locator('[data-live-auto-download]').uncheck();
    await page.locator('[data-live-start]').click();
    await page.locator('[data-live-take="running"]').waitFor({ timeout: 30_000 });
    await page.evaluate(() => { window.qaHeld = 0; new PerformanceObserver(list => { for (const { duration } of list.getEntries()) window.qaHeld = Math.max(window.qaHeld, duration); }).observe({ type: 'longtask' }); });
    await arm('Typo', scores.Typo, 5);
    await arm('Missing', scores.Missing, 6);
    await arm('Jump', scores.Jump, 7);
    await arm('Good', scores.Good, 9);
    await untilBar(3.5);
    // From arming to here. The recording that follows needs work of its own.
    const busy = await page.evaluate(() => window.qaHeld);
    const music = await recordStems(page, ['drums', 'bass', 'melody'], 4);
    const expected = { Typo: /does not support the method lpff/, Missing: /Held back: .*bdd/, Jump: /Held back: 7\.\d dB louder than anything so far/ };
    for (const [label, reason] of Object.entries(expected)) {
        assert.equal(await row(label).getAttribute('data-status'), 'expired', label);
        const text = (await row(label).innerText()).replace(/\s+/g, ' ');
        assert.match(text, reason);
        notes.push(text.slice(0, 200));
    }
    for (const stem of ['drums', 'bass']) {
        const bars = [0, 1, 2, 3].map(n => loudness(music.bar(stem, n)));
        assert.ok(Math.max(...bars) - Math.min(...bars) < .3, `${stem} went on unchanged: ${bars.map(v => v.toFixed(1))}`);
    }
    // A good score starts on its bar, and then the jump once more: this time the musician wants it.
    await untilBar(9.1);
    await page.waitForFunction(() => document.querySelector('[data-live-cue-item][data-status="applied"]'), null, { timeout: 5000 });
    assert.equal(await row('Good').getAttribute('data-status'), 'applied');
    assert.match(await sounding(), /c5 eb5 g5 c6/);
    await row('Jump').locator('[data-live-arm-anyway]').click();
    await page.waitForFunction(() => /gain\(0\.8\)|gain\(\.8\)/.test(window.__aetherLastEvaluatedCode__), null, { timeout: 8000 });
    notes.push('"Arm anyway" played the jump');

    if (hosted) {
        const { tool, outcome } = await pairPerformer(page, origin, 'Rehearsal');
        const { takeId } = await tool('hosted_take_status');
        const tried = await tool('hosted_perform', { label: 'Only listening', source: write(mix(1.8)), rehearse: true });
        assert.equal((await outcome(tried.requestId)).status, 'completed');
        const { rehearsals } = await tool('hosted_take_status');
        notes.push('AI, rehearse: ' + JSON.stringify(rehearsals[0]).slice(0, 420));
        assert.equal(rehearsals[0].requestId, tried.requestId);
        assert.match(rehearsals[0].problems[0], /dB louder than anything so far|above the limiter/);
        assert.ok(rehearsals[0].stems.bass.low > rehearsals[0].stems.bass.high, 'A bass has more lows than highs');
        assert.doesNotMatch(await sounding(), /gain\(1\.8\)/, 'Nobody heard it');
        const next = async () => ({ takeId, afterBar: (await tool('hosted_take_status')).bar + 2, quantize: 'next_bar' });
        const refused = await outcome((await tool('hosted_perform', { label: 'Too loud', source: write(mix(1.8)), timing: await next() })).requestId);
        notes.push(`AI, armed: ${refused.status}, ${refused.reason}`);
        assert.deepEqual([refused.status, refused.reason?.slice(0, 10)], ['expired', 'Held back:']);
        const wanted = await outcome((await tool('hosted_perform', { label: 'As planned', source: write(mix(1.8)), anyway: true, timing: await next() })).requestId);
        assert.equal(wanted.status, 'applied', JSON.stringify(wanted));
        assert.match(await sounding(), /gain\(1\.8\)/);
    }
    await page.locator('[data-live-take="ended"]').waitFor({ timeout: 60_000 });
    const ending = (await page.locator('[data-live-take]').innerText()).replace(/\s+/g, ' '), dropouts = /Dropouts: [^.]*?(?=[A-Z]|$)/.exec(ending)?.[0].trim();
    notes.push(`${dropouts}; while four scores were armed and rehearsed the page was busy for ${busy ? Math.round(busy) : 'less than 50'} ms at a time at most`);
    assert.match(dropouts ?? ending, /Dropouts: (0|none)/i, 'The rehearsals did not disturb the live sound');
    // The studio also logs the typo.
    assert.deepEqual(qa.collectConsoleErrors().filter(line => !/favicon|404|lpff is not a function/.test(line)), []);
    console.log(`Rehearsal: pass${hosted ? '' : ' (the official tool is off on this server)'}\n  ${notes.join('\n  ')}`);
} catch (error) {
    console.log('  ' + notes.join('\n  '));
    console.log('  cues: ' + (await page.locator('[data-live-cue-item]').allInnerTexts().catch(() => [])).map(text => text.replace(/\s+/g, ' ')).join(' | ').slice(0, 900));
    throw error;
} finally {
    await qa.close();
}
