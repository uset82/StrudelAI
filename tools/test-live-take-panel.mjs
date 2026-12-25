// Exercise the visible Code panel and the real Web Audio master with no remote control connected.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const origin = loopbackOrigin(process.argv[2] || 'http://127.0.0.1:3197');
const qa = await launchGardenBrowser({origin, disableWebGL:true});
const { page } = qa;
const errors = [];
page.on('pageerror', e => errors.push(e.message));
try {
    await page.goto(origin + '/?room=take-panel-' + Date.now() + '#studio=code', {waitUntil:'domcontentloaded'});
    const editor = page.locator('#strudel-code-editor');
    const source = 'stack(\n // drums\n stack(s("bd*4").gain(.2), note("a5*8").s("sine").gain(.25).release(.04)),\n // bass\n note("a3*8").s("sine").gain(.32).release(.04)\n)';
    await editor.fill(source);
    // F-004: type 128 WITHOUT pressing Enter — debounce + Start flush must record 128 BPM.
    const bpmField = page.getByLabel('Live session tempo in beats per minute');
    await bpmField.fill('128');
    await page.getByLabel('Live take controls').click();
    await page.locator('[data-live-take-tempo]').getByText(/128 BPM/).waitFor({timeout:5_000});
    await page.getByLabel('Length (bars)').fill('10');
    await page.getByLabel('Echo tail (s)').fill('0.8');
    await page.getByLabel('Section map').fill('1 Entry\n5 Response');
    // F-013: auto-download is OFF by default — verify Start does not trigger an unwanted auto-download.
    let unexpectedAutoDownloads = 0;
    const onUnexpectedDownload = () => { unexpectedAutoDownloads += 1; };
    page.on('download', onUnexpectedDownload);
    await page.getByRole('button',{name:'Start recorded take'}).click();
    const take = page.locator('[data-live-take]');
    await take.getByText('Bar 1 / 10', {exact:true}).waitFor({timeout:15_000});
    // F-002: confirm drum sample status badge is visible and evaluated stack kept s("bd...") when samples loaded.
    const drumStatus = await page.locator('[data-drum-samples]').getAttribute('data-drum-samples');
    const evalCode = await page.evaluate(() => window.__aetherLastEvaluatedCode__ || '');
    assert.ok(drumStatus === 'samples' || drumStatus === 'fallback', 'Expected drum sample status badge, got ' + drumStatus);
    if (drumStatus === 'samples') {
        assert.ok(/s\(["']bd/.test(evalCode), 'Expected real s("bd...") to survive evaluation: ' + evalCode);
    }
    await page.getByLabel('From', {exact:true}).fill('.12');
    await page.getByLabel('To', {exact:true}).fill('.92');
    await page.getByLabel('Ramp bars').fill('4');
    await page.getByRole('button',{name:'Arm fader ramp'}).click();
    await take.locator('summary').getByText(/Armed.*bass/).waitFor();
    await page.getByLabel('Drums level',{exact:true}).press('ArrowLeft');
    await page.waitForFunction(() => {
        const value = Number(document.querySelector('input[aria-label="Bass level"]')?.value);
        return value > .41 && value < .48;
    });
    // Stop issuing commands for the remainder of the ramp; playback and the fader run in the studio.
    await page.waitForTimeout(6000);
    assert.ok(Math.abs(Number(await page.getByLabel('Bass level', {exact:true}).inputValue()) - .92) < .011);
    const candidate = source.replace('a5*8','e5*8');
    await editor.fill(candidate);
    await page.getByLabel('Edit label').fill('High answer');
    await page.getByRole('button',{name:'Arm editor change'}).click();
    await take.locator('summary').getByText(/Armed.*High answer/).waitFor();
    await take.locator('summary').getByText(/Armed.*High answer/).waitFor({state:'hidden'});
    const manual = candidate.replace('e5*8','c5*8');
    await editor.fill(manual);
    await page.getByRole('button',{name:'Run mix', exact:true}).click();
    for (const kind of ['mute','solo']) {
        await take.getByLabel('Mix change').selectOption(kind);
        await take.getByRole('button',{name:'Arm '+kind, exact:true}).click();
        const armed = take.locator('summary').getByText(new RegExp('Armed.*bass '+kind+' on'));
        await armed.waitFor();
        await armed.waitFor({state:'hidden'});
    }
    await take.locator('summary').getByText('Ended',{exact:true}).waitFor({timeout:65_000});
    assert.equal(unexpectedAutoDownloads, 0, 'F-013: take must not auto-download by default');
    page.off('download', onUnexpectedDownload);
    // F-014: in-panel ledger table displays landed cues.
    assert.ok((await page.locator('[data-live-ledger] tbody tr').count()) >= 3, 'Expected ledger rows in panel');
    // F-013: explicit Download master from recoverable archive.
    const [audio] = await Promise.all([
        page.waitForEvent('download', {timeout:15_000}),
        page.getByRole('button',{name:'Download master', exact:true}).click(),
    ]);
    assert.ok(/\.webm$|\.ogg$|\.m4a$/.test(audio.suggestedFilename()));
    assert.ok((await readFile(await audio.path())).length > 5000);
    const logPromise = page.waitForEvent('download');
    await page.getByRole('button',{name:'Download take log'}).click();
    const log = JSON.parse(await readFile(await (await logPromise).path(),'utf8'));
    assert.equal(log.start.bpm, 128, 'F-004: take log must record 128 BPM typed without Enter');
    assert.equal(log.start.source,source);
    assert.ok(log.ledger.some(e => e.label === 'bass fader ramp'));
    const mute = log.ledger.find(e => e.label === 'bass mute on');
    const solo = log.ledger.find(e => e.label === 'bass solo on');
    assert.ok(mute && solo && mute.bar < solo.bar);
    const secPerBar = 240 / log.start.bpm;
    for (const [entry,kind] of [[mute,'mute'],[solo,'solo']]) {
        assert.deepEqual(entry.changes,[{track:'bass',kind,value:true}]);
        assert.ok(Math.abs(entry.seconds-(entry.bar-1)*secPerBar)<.02);
    }
    assert.ok(log.ledger.some(e => e.changes.some(c => c.track === 'drums' && c.kind === 'gain' && c.value === .99)));
    assert.ok(log.ledger.find(e => e.label === 'High answer')?.changes.some(e => e.kind === 'source' && e.value === candidate));
    assert.ok(log.ledger.find(e => e.label === 'Run mix')?.changes.some(e => e.kind === 'source' && e.value === manual));
    // The report owns up to sound the room lost. The browser keeps that count, so stand in for it.
    await page.evaluate(() => {
        window.__qaDropouts = 5;
        Object.defineProperty(AudioContext.prototype, 'playbackStats', { configurable: true, get() {
            const events = window.__qaDropouts;
            return events === null ? undefined : { underrunEvents: events, underrunDuration: events / 100, totalDuration: this.currentTime };
        } });
    });
    const report = page.locator('[data-live-check-report]');
    for (const [during, verdict, line] of [[17, 'warn', 'Dropouts: 12 (120 ms), speakers only'], [null, 'pass', 'Dropouts: not measured']]) {
        await page.getByLabel('Length (bars)').fill('2');
        await page.getByLabel('Section map').fill('1 Entry');
        await page.getByRole('button',{name:'Start recorded take'}).click();
        await take.getByText('Bar 1 / 2', {exact:true}).waitFor({timeout:15_000});
        await page.evaluate(events => { window.__qaDropouts = events; }, during);
        await take.locator('summary').getByText('Ended',{exact:true}).waitFor({timeout:30_000});
        await report.getByText(line, {exact:true}).waitFor();
        assert.equal(await report.getAttribute('data-live-check-report'), verdict, line);
    }
    console.log(JSON.stringify({bpm:log.start.bpm,drumStatus,bars:log.endBar,elapsedSeconds:log.elapsedSeconds, file:audio.suggestedFilename(), changes:log.ledger.map(e => ({bar:e.bar,label:e.label}))}));
} catch (error) {
    console.error('Panel', await page.locator('[data-live-take]').innerText().catch(() => ''), 'Errors', errors);
    throw error;
} finally { await qa.close(); }
