// Real browser, Strudel output and hosted pairing handlers. Route only the local test room to an isolated store.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { launchGardenBrowser, loopbackOrigin } from './garden3d-browser.mjs';

const require = createRequire(import.meta.url);
const { HostedPairingService, FileHostedPairingStore, createHostedPairingHttpHandler } = require('../src/lib/studio/hosted');
const { approveStudioRequest } = require('../src/lib/studio/plugin/approve');
const { callPluginTool } = require('../src/lib/studio/plugin/tools');
const origin = loopbackOrigin(process.argv[2] ?? 'http://127.0.0.1:3163');
const folder = await mkdtemp(join(tmpdir(), 'strudel-plugin-browser-'));
const service = new HostedPairingService({ store: new FileHostedPairingStore({ filePath: join(folder, 'room.json') }) });
const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [origin] });
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page } = qa;
const env = { STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'), AETHER_HOSTED_PAIRING_ORIGINS: origin };
const call = (name, input) => callPluginTool(service, env, 'browser-qa-musician', name, input);
let paused = false;
let delayedId;
let responseHeld = false;
let dropFirstAck;
async function until(test, name) {
    for (let i = 0; i < 100; i++) {
        if (await test()) return;
        await page.waitForTimeout(100);
    }
    throw Error('Timed out waiting for ' + name);
}

async function measure() {
    return page.evaluate(async () => {
        const out = window.getStudioAudioOutput();
        const analyser = out.context.createAnalyser();
        analyser.fftSize = 8192;
        analyser.smoothingTimeConstant = 0;
        out.connect(analyser);
        try {
            const bins = new Float32Array(analyser.frequencyBinCount);
            const peaks = [-200, -200];
            for (let i = 0; i < 20; i++) {
                analyser.getFloatFrequencyData(bins);
                [220, 880].forEach((hz, index) => {
                    const bin = Math.round(hz * analyser.fftSize / out.context.sampleRate);
                    peaks[index] = Math.max(peaks[index], ...bins.slice(bin - 1, bin + 2));
                });
                await new Promise(done => setTimeout(done, 40));
            }
            return { bass: peaks[0], drums: peaks[1] };
        } finally { out.disconnect(analyser); }
    });
}

try {
    const request = await call('pair_studio', {});
    let approvals = 0;
    await page.route('**/api/strudel-plugin/approve', async route => {
        approvals++;
        const response = await approveStudioRequest(new Request(route.request().url(), {
            method: 'POST', headers: { ...await route.request().allHeaders(), origin }, body: route.request().postData(),
        }), env, async (_, handle) => handle(service));
        await route.fulfill({ status: response.status, json: await response.json() });
    });
    await page.route('**/api/studio/capabilities', route => route.fulfill({ json: { hostedPairing: 'enabled' } }));
    await page.route('**/api/studio/v1/**', async route => {
        const incoming = route.request();
        if (paused && incoming.url().endsWith('/sync')) await until(() => !paused, 'resume owner sync');
        const body = incoming.postDataJSON();
        if (dropFirstAck && body?.ack?.requestId === dropFirstAck) {
            // A dropped POST never reaches the service. It will redeliver until the original receipt arrives.
            dropFirstAck = undefined;
            return route.abort();
        }
        const response = await handler.handleRequest(new Request(incoming.url(), {
            method: incoming.method(), headers: { ...await incoming.allHeaders(), origin }, body: incoming.postData(),
        }));
        const payload = await response.json();
        if (delayedId && payload?.result?.pending?.requestId === delayedId) {
            responseHeld = true;
            await until(() => !delayedId, 'release delayed owner response');
        }
        await route.fulfill({ status: response.status, contentType: 'application/json', body: JSON.stringify(payload) });
    });
    const deepLink = new URL(request.studioUrl);
    await page.goto(origin + '/' + deepLink.search + '&room=qa-plugin' + deepLink.hash, { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    await editor.waitFor({ timeout: 60000 });
    const score = 'stack(\n // drums\n note("a5*8").s("sine").gain(0.3).release(0.02),\n // bass\n note("a3*8").s("sine").gain(0.3).release(0.02)\n)';
    await editor.fill(score);
    const panel = page.locator('[data-studio-pairing-panel]');
    const tools = page.getByLabel('Studio IDE pairing and mixer drafts');
    const openTools = async () => {
        if (!await panel.isVisible()) await tools.click();
        if (!await panel.locator('input').first().isVisible() && !await panel.locator('button').first().isVisible())
            await panel.locator('summary').first().click();
    };
    await openTools();
    const input = panel.getByRole('textbox', { name: 'ChatGPT connection request' });
    assert.equal(await input.inputValue(), request.connectionRequest);
    assert.equal(new URL(page.url()).searchParams.has('studioRequest'), false);
    const approve = panel.getByRole('button', { name: 'Authorize this studio session' });
    assert.equal(await approve.isDisabled(), true);
    assert.equal(approvals, 0);
    await assert.rejects(call('read_studio', { studio: request.studio }));
    // Pasting a request into the current tab preserves its exact draft.
    await input.fill('');
    await input.fill(request.connectionRequest);
    await panel.locator('[data-studio-pairing-control]').check();
    await approve.click();
    await panel.getByText('ChatGPT is connected to this Code workspace for this session.').waitFor();
    assert.equal(approvals, 1);
    assert.equal(await panel.getByLabel('IDE pairing code').count(), 0);
    const edit = (requestId, baseRevision, edits) => call('edit_tracks', { studio: request.studio, requestId, baseRevision, edits });
    const project = () => call('read_studio', { studio: request.studio });
    const receipt = requestId => call('edit_status', { studio: request.studio, requestId });
    const applied = id => until(async () => (await receipt(id)).status === 'applied', id);
    const snapshot = await project();
    const bass = snapshot.tracks.bass.replace('0.3', '0.26');
    const drums = snapshot.tracks.drums.replace('0.3', '0.32');
    dropFirstAck = 'both';
    await edit('both', snapshot.revision, [{ trackId: 'bass', source: bass }, { trackId: 'drums', source: drums }]);
    await applied('both');
    assert.ok((await editor.inputValue()).includes(bass) && (await editor.inputValue()).includes(drums));
    assert.equal(await page.locator('[data-studio-main-transport="playing"]').count(), 0);
    await panel.getByRole('button', { name: 'Undo last plugin change' }).click();
    assert.equal(await editor.inputValue(), score);
    await tools.click();
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForSelector('[data-studio-main-transport="playing"]');
    const both = await measure();
    assert.ok(both.drums > -58 && both.bass > -58, JSON.stringify(both));
    const mix = async (id, operations) => {
        const p = await project();
        await call('mix_tracks', { studio: request.studio, requestId: id, baseRevision: p.mixer.revision, operations });
        await applied(id);
    };
    await mix('mute', [{ type: 'set_mute', trackId: 'drums', muted: true }]);
    assert.equal(await page.getByRole('button', { name: 'Mute Drums', exact: true }).getAttribute('aria-pressed'), 'true');
    const muted = await measure();
    assert.ok(muted.drums < both.drums - 18 && muted.bass > both.bass - 6, JSON.stringify({both, muted}));
    await mix('solo', [{ type: 'set_mute', trackId: 'drums', muted: false }, { type: 'set_solo', trackId: 'drums', solo: true },
        { type: 'set_gain', trackId: 'drums', gain: .5 }]);
    const solo = await measure();
    assert.ok(solo.drums > both.drums - 10 && solo.drums < both.drums - 2 && solo.bass < both.bass - 18, JSON.stringify({both, solo}));
    assert.equal(await editor.inputValue(), score);
    const current = await project();
    const softerDrums = current.tracks.drums.replace('0.3', '0.075');
    await edit('playing-edit', current.revision, [{ trackId: 'drums', source: softerDrums }]);
    await applied('playing-edit');
    await until(async () => (await measure()).drums < solo.drums - 8, 'changed drum level on the playing loop');
    await page.getByRole('button', { name: 'Stop audio', exact: true }).click();

    await openTools();
    paused = true;
    const rev = (await project()).revision;
    await edit('conflict', rev, [{ trackId: 'drums', source: 's("bd")' }]);
    const manual = (await editor.inputValue()).replace('0.075', '0.079');
    await editor.fill(manual);
    paused = false;
    await until(async () => (await receipt('conflict')).status === 'staged', 'conflict review');
    assert.equal(await editor.inputValue(), manual);
    await panel.getByRole('button', { name: 'Keep my edit' }).click();
    await until(async () => (await receipt('conflict')).status === 'rejected', 'discard receipt');
    delayedId = 'late';
    await edit(delayedId, (await project()).revision, [{ trackId: 'bass', source: 'note("g3")' }]);
    await until(() => responseHeld, 'owner response containing the queued edit');
    await panel.getByRole('button', { name: 'Disconnect IDE' }).click();
    delayedId = undefined;
    await until(async () => { try { await project(); return false; } catch { return true; } }, 'revoked session');
    assert.equal(await editor.inputValue(), manual);
    assert.equal(await panel.locator('[data-studio-pairing-control]').isChecked(), false);
    console.log(JSON.stringify({ publicConsent: true, directPatterns: true, undo: true, conflict: true, cancelledDelivery: true, revoked: true, both, muted, solo }));
} finally {
    paused = false;
    delayedId = undefined;
    await page.unrouteAll({ behavior: 'wait' });
    await qa.close();
    await rm(folder, { recursive: true, force: true });
}
