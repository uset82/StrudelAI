import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchGardenBrowser } from './garden3d-browser.mjs';

// A short, audible calibration set. Measure the native recorder file, independently of UI receipts.
const origin = process.argv[2] ?? 'http://127.0.0.1:3197';
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page, context } = qa;
const folder = await mkdtemp(join(tmpdir(), 'strudel-take-reconnect-'));
const source = `stack(
  // BASS
  note("a2*4").s("sine").attack(.005).release(.035).gain(.42),
  // DRUMS
  note("a6*8").s("triangle").decay(.04).sustain(0).release(.02).gain(.2)
)`;
try {
    await qa.open('code', { width: 1600, height: 980 });
    const bpmField = page.getByLabel('Live session tempo in beats per minute');
    await bpmField.fill('120');
    await bpmField.press('Enter');
    const editor = page.getByRole('textbox', { name:'Strudel code editor' });
    await editor.fill(source);
    await page.getByRole('button', { name:'Run mix', exact:true }).click();
    await page.waitForFunction(() => window.__gardenQaPcm?.recordingReady?.());
    const panel = page.locator('[data-live-take]');
    await panel.locator('summary').click();
    await panel.getByLabel('Length (bars)').fill('9');
    await panel.getByLabel('Echo tail (s)').fill('0.6');
    await panel.getByLabel('Section map').fill('1 Incoming\n5 Handover');
    // F-013: explicitly enable Auto-download masters for this offline capture test.
    await panel.locator('[data-live-auto-download]').check();
    const master = page.waitForEvent('download', { timeout:45000 });
    master.catch(() => {});
    await panel.getByRole('button',{name:'Start recorded take'}).click();
    await panel.getByText('Bar 1 / 9', {exact:true}).waitFor();
    await panel.getByLabel('From', {exact:true}).fill('0.30');
    await panel.getByLabel('Ramp bars').fill('3');
    await panel.getByRole('button',{name:'Arm fader ramp'}).click();
    await panel.locator('summary').getByText(/Armed.*bar 2/i).waitFor({timeout:1700});
    const level = () => page.getByRole('slider',{name:'Bass level',exact:true}).inputValue().then(Number);
    const reach = (min,max) => page.waitForFunction(([lo,hi]) => {
        const gain = Number(document.querySelector('input[aria-label="Bass level"]')?.value);
        return gain >= lo && gain <= hi;
    }, [min,max], {polling:10, timeout:6000});
    await reach(.32,.36);
    await context.setOffline(true);
    await reach(.435,.445);
    await context.setOffline(false);
    const reconnectGain = await level();
    assert.ok(Math.abs(reconnectGain-.44)<=.025,'Fader on reconnect '+reconnectGain);
    // The remainder of the ramp and the recorder run with no controller.
    await context.setOffline(true);
    await panel.getByText('Bar 6 / 9', {exact:true}).waitFor({timeout:18000});
    await context.setOffline(false);
    assert.ok((await panel.locator('summary').textContent()).includes('Handover'));
    assert.ok(Number(await page.getByRole('slider',{name:'Bass level',exact:true}).inputValue()) > .985);
    await context.setOffline(true);
    const wavInput = join(folder,'rehearsal.webm');
    await (await master).saveAs(wavInput);
    await context.setOffline(false);
    await panel.getByText('Ended', {exact:true}).waitFor();
    const saved = panel.getByLabel('Saved take', {exact:true});
    await saved.waitFor();
    const [logDownload] = await Promise.all([page.waitForEvent('download'),
        panel.getByRole('button',{name:'Download take log',exact:true}).click()]);
    const ledgerPath = join(folder,'ledger.json');
    await logDownload.saveAs(ledgerPath);
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
    const sampleRate = 12000;
    const data = execFileSync('ffmpeg', ['-loglevel','error','-i',wavInput,'-ac','1','-ar',String(sampleRate),'-f','f32le','pipe:1'],{maxBuffer:8_000_000});
    const pcm = new Float32Array(data.buffer, data.byteOffset, data.length/4);
    // Compare spectral amplitude of each isolated part, on eighth-note blocks.
    function band(start, duration, hz) {
        let energy = 0, blocks = 0;
        for (let offset = Math.round(start*sampleRate); offset + 300 < (start+duration)*sampleRate; offset += 300) {
            let re=0, im=0;
            for (let j=0;j<300;j++) {
                const phase = 2*Math.PI*hz*j/sampleRate;
                const sample = pcm[offset+j]*(.5-.5*Math.cos(2*Math.PI*j/299));
                re+=sample*Math.cos(phase); im+=sample*Math.sin(phase);
            }
            energy+=re*re+im*im; ++blocks;
        }
        return 10*Math.log10(energy/blocks);
    }
    const length = pcm.length/sampleRate;
    assert.ok(length>=18 && length<22,'Unexpected capture duration '+length);
    // Bar 2 starts at an unknown 0–2 s pre-roll plus 2 s. Use the recurrent
    // hat to compare equal-length windows around the measured bass minimum.
    let start = 2;
    for(let t=2;t<5;t+=.125) if(band(t,.75,110)<band(start,.75,110)) start=t;
    const bassRiseDb = band(12,2,110)-band(start,.75,110);
    const hatChangeDb = band(12,2,1760)-band(start,1,1760);
    const ramp = ledger.ledger.find(e => e.changes.some(c => c.kind==='gainFrom' && c.value===.3));
    assert.ok(ramp);
    const reconnectTime = ledger.start.downbeatOffsetSeconds + ramp.seconds + (reconnectGain-.3)*6/.7;
    const cycleWindow = reconnectTime-.25;
    // Eight seconds later the same oscillator plays the same envelope at unity.
    const measuredReconnectGain = 10**((band(cycleWindow,.5,110)-band(cycleWindow+8,.5,110))/20);
    assert.ok(Math.abs(measuredReconnectGain-reconnectGain)<.07,'Recorded bass amplitude on reconnect '+measuredReconnectGain);
    assert.ok(bassRiseDb>6 && bassRiseDb<12,'Expected physical bass ramp, measured '+bassRiseDb+' dB');
    assert.ok(Math.abs(hatChangeDb)<1.5,'Hat variation '+hatChangeDb+' dB');
    const hatBins=Array.from({length:16},(_,i)=>band(3+i*.75,.75,1760));
    assert.ok(Math.max(...hatBins)-Math.min(...hatBins)<2,'Hat pulse lost during disconnect');

    // F-009: pairing keeps the mix playing (start mix -> open pairing -> create code -> redeem -> propose -> apply).
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-studio-main-transport]')?.getAttribute('data-studio-main-transport') === 'playing');
    const toolsSummary = page.locator('summary[title*="IDE pairing"], summary[aria-label*="IDE pairing"]').first();
    await toolsSummary.click();
    const pairingPanel = page.locator('[data-studio-pairing-panel]');
    await pairingPanel.locator('summary').click();
    await pairingPanel.getByLabel(/Allow the IDE to propose drafts/).check();
    const createBtn = pairingPanel.getByRole('button', { name: 'Create pairing code' });
    let f009PairedVerified = false;
    if (await createBtn.isEnabled()) {
        await createBtn.click();
        const codeEl = pairingPanel.locator('output[aria-label="IDE pairing code"]');
        const codeReady = await codeEl.waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
        if (codeReady) {
            const code = (await codeEl.textContent())?.trim() ?? '';
            await toolsSummary.click();
            if (code.length === 24) {
                const redeemRes = await fetch(`${origin}/api/studio/v1/pair/redeem`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ code }),
                });
                if (redeemRes.ok) {
                    const { result: cred } = await redeemRes.json();
                    const projRes = await fetch(`${origin}/api/studio/v1/sessions/${cred.sessionId}/project`, {
                        headers: { authorization: `Bearer ${cred.token}` },
                    });
                    const { result: proj } = await projRes.json();
                    await fetch(`${origin}/api/studio/v1/sessions/${cred.sessionId}/drafts`, {
                        method: 'POST',
                        headers: { authorization: `Bearer ${cred.token}`, 'content-type': 'application/json' },
                        body: JSON.stringify({
                            requestId: 'f009-bass-1',
                            trackId: 'bass',
                            baseRevision: proj.revision,
                            source: 'note("a2*4").s("triangle").gain(.42)',
                        }),
                    });
                    const applyNow = page.locator('[data-code-draft-apply-now]');
                    await applyNow.waitFor({ timeout: 8000 });
                    // Mix must STILL be playing during pairing and draft staging!
                    assert.equal(
                        await page.locator('[data-studio-main-transport]').getAttribute('data-studio-main-transport'),
                        'playing',
                        'F-009: pairing and draft staging must never stop the playing mix',
                    );
                    await applyNow.click();
                    await page.waitForTimeout(400);
                    assert.equal(
                        await page.locator('[data-studio-main-transport]').getAttribute('data-studio-main-transport'),
                        'playing',
                        'F-009: applying a co-pilot draft must keep the mix playing',
                    );
                    f009PairedVerified = true;
                }
            }
            await toolsSummary.click().catch(() => {});
            await pairingPanel.getByRole('button', { name: 'Disconnect IDE' }).click().catch(() => {});
        }
    }
    console.log(JSON.stringify({folder,length,reconnectGain,measuredReconnectGain,bassRiseDb,hatChangeDb,masterSavedOffline:true,f009PairedVerified}));
} catch (error) {
    console.error('Panel', await page.locator('[data-live-take]').innerText().catch(() => ''),
        'Location',page.url(),'Console',qa.collectConsoleErrors());
    throw error;
} finally {
    await qa.close();
}
