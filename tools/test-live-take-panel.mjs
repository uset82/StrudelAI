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
    const source = 'stack(\n // drums\n note("a5*8").s("sine").gain(.25).release(.04),\n // bass\n note("a3*8").s("sine").gain(.32).release(.04)\n)';
    await editor.fill(source);
    await page.getByLabel('Live take controls').click();
    await page.getByLabel('Length (bars)').fill('12');
    await page.getByLabel('Echo tail (s)').fill('0.8');
    await page.getByLabel('Section map').fill('1 Entry\n5 Response');
    const tempo = page.getByRole('spinbutton',{name:'Live session tempo in beats per minute'});
    await tempo.fill('128');
    const recorded = page.waitForEvent('download', {timeout:65_000});
    await page.getByRole('button',{name:'Start recorded take'}).click();
    const take = page.locator('[data-live-take]');
    await take.getByText('Bar 1 / 12', {exact:true}).waitFor({timeout:15_000});
    assert.equal(await tempo.isDisabled(),true,'The tempo field must stay locked during the take');
    await take.locator('summary').getByText('128 BPM',{exact:true}).waitFor();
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
    const candidate = '// BPM: 164\n' + source.replace('a5*8','e5*8');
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
    const audio = await recorded;
    assert.ok(/\.webm$|\.ogg$|\.m4a$/.test(audio.suggestedFilename()));
    assert.ok((await readFile(await audio.path())).length > 5000);
    await take.locator('summary').getByText('Ended',{exact:true}).waitFor();
    const logPromise = page.waitForEvent('download');
    await page.getByRole('button',{name:'Download take log'}).click();
    const log = JSON.parse(await readFile(await (await logPromise).path(),'utf8'));
    assert.equal(log.start.source,source);
    assert.equal(log.start.bpm,128,'A tempo change committed by clicking Start must reach the recorder');
    assert.ok(Math.abs(log.elapsedSeconds-(12*240/128+.8))<.15,'The scheduled score must preserve the tempo lock');
    assert.ok(log.ledger.some(e => e.label === 'bass fader ramp'));
    const mute = log.ledger.find(e => e.label === 'bass mute on');
    const solo = log.ledger.find(e => e.label === 'bass solo on');
    assert.ok(mute && solo && mute.bar < solo.bar);
    for (const [entry,kind] of [[mute,'mute'],[solo,'solo']]) {
        assert.deepEqual(entry.changes,[{track:'bass',kind,value:true}]);
        assert.ok(Math.abs(entry.seconds-(entry.bar-1)*240/128)<.01);
    }
    assert.ok(log.ledger.some(e => e.changes.some(c => c.track === 'drums' && c.kind === 'gain' && c.value === .99)));
    assert.ok(log.ledger.find(e => e.label === 'High answer')?.changes.some(e => e.kind === 'source' && e.value === candidate));
    assert.ok(log.ledger.find(e => e.label === 'Run mix')?.changes.some(e => e.kind === 'source' && e.value === manual));
    console.log(JSON.stringify({bars:log.endBar,elapsedSeconds:log.elapsedSeconds, file:audio.suggestedFilename(), changes:log.ledger.map(e => ({bar:e.bar,label:e.label}))}));
} catch (error) {
    console.error('Panel', await page.locator('[data-live-take]').innerText().catch(() => ''), 'Errors', errors);
    throw error;
} finally { await qa.close(); }
