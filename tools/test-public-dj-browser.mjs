// Run with node --import tsx. Use production handlers with an isolated local file store.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const require = createRequire(import.meta.url);
const { HostedPairingService, FileHostedPairingStore, createHostedPairingHttpHandler } = require('../src/lib/studio/hosted');
const { approveStudioRequest } = require('../src/lib/studio/plugin/approve');
const { callPluginTool } = require('../src/lib/studio/plugin/tools');
const origin = loopbackOrigin(process.argv[2] ?? 'http://127.0.0.1:3163');
const dir = await mkdtemp(join(tmpdir(), 'strudel-deck-control-'));
const service = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: join(dir, 'test.json') }) });
const handler = createHostedPairingHttpHandler(service, { allowedOrigins:[origin] });
const env = { STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'), AETHER_HOSTED_PAIRING_ORIGINS:origin };
const call = (name, args) => callPluginTool(service, env, 'deck-test-musician', name, args);
const browser = await launchGardenBrowser({origin, disableWebGL:true});
const {page, context} = browser;
context.setDefaultTimeout(45_000);

async function until(check, name) {
    const end = Date.now() + 18_000;
    while (Date.now() < end) {
        if (await check()) return;
        await page.waitForTimeout(300);
    }
    throw Error('Timed out waiting for ' + name);
}
try {
    await context.route('**/api/studio/capabilities', route => route.fulfill({json:{hostedPairing:'enabled'}}));
    await context.route('**/api/{studio/v1/**,strudel-plugin/approve}', async route => {
        const inreq = route.request();
        const req = new Request(inreq.url(), {method:inreq.method(),headers:{...await inreq.allHeaders(),origin},body:inreq.postData()});
        const response = req.url.endsWith('/approve') ? await approveStudioRequest(req,env,(_,fn)=>fn(service)) : await handler.handleRequest(req);
        await route.fulfill({status:response.status,json:await response.json()});
    });
    const fresh = await call('pair_studio', {});
    await page.goto(origin + '/?room=qa-public-dj#studio=code', {waitUntil:'domcontentloaded'});
    const panel = page.locator('[data-studio-pairing-panel]');
    await page.getByLabel('Studio IDE pairing and mixer drafts').click();
    if (await panel.getAttribute('open') === null) await panel.locator('summary').first().click();
    const localLink = new URL(fresh.studioUrl);
    await panel.getByLabel('ChatGPT connection request').fill(origin + '/' + localLink.search + localLink.hash);
    await panel.locator('[data-studio-pairing-control]').check();
    await panel.locator('[data-studio-pairing-decks]').check();
    await panel.getByRole('button',{name:'Authorize this studio session'}).click();
    await panel.waitFor({state:'hidden'});
    const studio = fresh.studio;
    const read = () => call('read_studio',{studio});
    await page.evaluate(() => {location.hash='studio=dj';});
    await page.getByRole('button',{name:'Enable DJ audio',exact:true}).click();
    await until(async () => (await read()).decks?.audioUnlocked, 'authorized DJ audio');
    const id = (await read()).panel.id;
    const args = {studio,requestId:'deck-fader',command:{action:'crossfader',value:0.72}};
    assert.equal((await call('control_decks',args)).status,'pending');
    const status = () => call('edit_status',{studio,requestId:args.requestId,target:'decks'});
    await until(async () => (await status()).status === 'applied', 'browser receipt');
    assert.equal((await call('control_decks',args)).status,'applied');
    const slider = page.getByRole('slider',{name:'crossfader',exact:true});
    assert.ok(Math.abs(Number(await slider.getAttribute('aria-valuenow')) - 0.44) < 0.002);
    await slider.focus();
    await slider.press('ArrowRight');
    await until(async () => (await read()).decks.crossfader > 0.73,'manual fader reported to plugin');
    const knobs = {studio,requestId:'deck-tone',command:{action:'mix',deck:'B',low:0.28,mid:0.45,high:0.59,echo:0.17,filter:0.73,fader:0.8}};
    await call('control_decks',knobs);
    await until(async () => Math.abs((await read()).decks.decks.B.echo - 0.17) < 0.002,'deck B echo');
    await page.evaluate(() => {location.hash='studio=code';});
    await page.getByLabel('Studio IDE pairing and mixer drafts').click();
    if (await panel.getAttribute('open') === null) await panel.locator('summary').first().click();
    assert.equal((await read()).panel.id,id);
    await panel.getByRole('button',{name:'Disconnect IDE'}).click();
    await until(async () => {
        try { await call('read_studio',{studio}); return false; } catch { return true; }
    },'revocation');
    await assert.rejects(call('control_decks',knobs));
    console.log('Public DJ consent, browser controls, manual fader readback, retry, same panel and revoke passed.');
} finally {
    await context.unrouteAll({behavior:'wait'});
    await browser.close();
    await rm(dir,{recursive:true,force:true});
}
