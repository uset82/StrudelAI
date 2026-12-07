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
let serviceClockOffset = 0;
const service = new HostedPairingService({
    store: new FileHostedPairingStore({ filePath: join(folder, 'room.json') }),
    now: () => Date.now() + serviceClockOffset,
    commandTtlMs: 12_000,
});
const handler = createHostedPairingHttpHandler(service, { allowedOrigins: [origin] });
const qa = await launchGardenBrowser({ origin, disableWebGL: true });
const { page, context } = qa;
context.setDefaultTimeout(60_000);
const env = { STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'), AETHER_HOSTED_PAIRING_ORIGINS: origin };
const call = (name, input) => callPluginTool(service, env, 'browser-qa-musician', name, input);
let delayedId;
let responseHeld = false;
let dropFirstAck;
const consentLabel = 'Allow ChatGPT to edit track patterns and share mixer settings for gain, mute and solo';

async function openTools(target = page) {
    const panel = target.locator('[data-studio-pairing-panel]');
    if (!await panel.isVisible()) await target.getByLabel('Studio IDE pairing and mixer drafts').click();
    if (await panel.getAttribute('open') === null) await panel.locator('summary').first().click();
    return panel;
}

// The public tool emits a canonical HTTPS URL. Keep its actual request parameters on loopback.
function fixtureLink(request, room) {
    const link = new URL(request.studioUrl);
    const local = new URL('/', origin);
    local.search = link.search;
    local.searchParams.set('room', room);
    local.hash = link.hash;
    return local.href;
}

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
    const starts = [];
    let approvals = 0;
    let revocations = 0;
    let expireDuringApproval;
    let failNextApproval = false;
    await context.route('**/api/strudel-plugin/approve', async route => {
        approvals++;
        if (failNextApproval) {
            failNextApproval = false;
            return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Studio approval is temporarily unavailable.' } } });
        }
        if (expireDuringApproval !== undefined) {
            // Let the musician open a valid link, then advance the service clock while their POST is in flight.
            serviceClockOffset = expireDuringApproval + 1 - Date.now();
            expireDuringApproval = undefined;
        }
        const response = await approveStudioRequest(new Request(route.request().url(), {
            method: 'POST', headers: { ...await route.request().allHeaders(), origin }, body: route.request().postData(),
        }), env, async (_, handle) => handle(service));
        await route.fulfill({ status: response.status, json: await response.json() });
    });
    await context.route('**/api/studio/capabilities', route => route.fulfill({ json: { hostedPairing: 'enabled' } }));
    await context.route('**/api/studio/v1/**', async route => {
        const incoming = route.request();
        const body = incoming.postDataJSON();
        if (incoming.url().endsWith('/pair/start')) starts.push({ scopes: body.scopes, snapshot: body.snapshot });
        if (incoming.url().endsWith('/revoke')) revocations++;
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
    // An older tab can have only the local relay. Opening the hosted workflow must preserve this tab's draft.
    const localTab = await context.newPage();
    await localTab.route('**/api/studio/capabilities', route => route.fulfill({ json: { hostedPairing: 'disabled' } }));
    await localTab.goto(origin + '/?room=qa-local-tab#studio=code', { waitUntil: 'domcontentloaded' });
    const localDraft = 's("cp*3").gain(0.12)';
    const localEditor = localTab.locator('#strudel-code-editor');
    await localEditor.fill(localDraft);
    const localPanel = await openTools(localTab);
    await localPanel.getByText('Connect an IDE locally', { exact: true }).waitFor();
    assert.equal(await localPanel.getByRole('button', { name: 'Create pairing code' }).isVisible(), true);

    // The musician's intended draft is already open when a link opens a separate Code tab.
    await page.goto(origin + '/?room=qa-plugin#studio=code', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('#strudel-code-editor');
    await editor.waitFor({ timeout: 60000 });
    const score = 'stack(\n // drums\n note("a5*8").s("sine").gain(0.3).release(0.02),\n // bass\n note("a3*8").s("sine").gain(0.3).release(0.02)\n)';
    await editor.fill(score);
    const panel = await openTools();
    const tools = page.getByLabel('Studio IDE pairing and mixer drafts');
    const input = panel.getByRole('textbox', { name: 'ChatGPT connection request' });
    await input.waitFor();
    const firstRequest = await call('pair_studio', {});
    const linkTab = await context.newPage();
    // Same URL and room can select two distinct tabs with independent running engines.
    const firstLink = fixtureLink(firstRequest, 'qa-plugin');
    await linkTab.goto(firstLink, { waitUntil: 'domcontentloaded' });
    const linkEditor = linkTab.locator('#strudel-code-editor');
    const linkDraft = 'stack(\n // drums\n s("bd*3").gain(0.41)\n)';
    await linkEditor.fill(linkDraft);
    const linkPanel = linkTab.locator('[data-studio-pairing-panel]');
    await linkPanel.getByRole('textbox', { name: 'ChatGPT connection request' }).waitFor();
    const approvedPanelId = await panel.locator('[data-studio-panel-id]').innerText();
    assert.match(approvedPanelId, /^[A-F0-9]{10}$/);
    assert.notEqual(await linkPanel.locator('[data-studio-panel-id]').innerText(), approvedPanelId);
    await linkPanel.getByText('Awaiting approval', {exact:true}).waitFor();
    assert.ok((await linkPanel.getByRole('textbox', { name: 'ChatGPT connection request' }).inputValue()).includes(firstRequest.connectionRequest));
    assert.equal(new URL(linkTab.url()).searchParams.has('studioRequest'), false);
    const linkDeadline = linkPanel.locator('time');
    await linkDeadline.waitFor();
    assert.equal(await linkDeadline.getAttribute('datetime'), new Date(firstRequest.expiresAt).toISOString());
    await input.fill(firstLink);
    await page.bringToFront();
    const approve = panel.getByRole('button', { name: 'Authorize this studio session' });
    const consent = panel.getByRole('checkbox', { name: consentLabel, exact: true });
    await consent.waitFor();
    assert.equal(await consent.isChecked(), false);
    const decksPermission = panel.locator('[data-studio-pairing-decks]');
    assert.equal(await panel.getByRole('checkbox').count(), 2);
    assert.equal(await decksPermission.isChecked(), false);
    await panel.getByText('Select the permission above to authorize this tab.', { exact: true }).waitFor();
    await panel.getByText(/This Code tab will share .+Workspace draft/).waitFor();
    assert.equal(await approve.isDisabled(), true);
    assert.equal(approvals, 0);
    assert.equal(starts.length, 0);
    await assert.rejects(call('read_studio', { studio: firstRequest.studio }));

    await consent.check();
    const viewports = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        const disclosure = panel.locator(':scope > summary');
        assert.ok((await disclosure.boundingBox()).height >= 44);
        const field = await input.evaluate(el => ({
            height: el.getBoundingClientRect().height, fontSize: parseFloat(getComputedStyle(el).fontSize),
            border: parseFloat(getComputedStyle(el).borderLeftWidth), overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        assert.ok(field.height >= 44 && field.fontSize >= 16 && field.border >= 1 && !field.overflow, JSON.stringify(field));
        await disclosure.click();
        await input.waitFor({ state: 'hidden' });
        await disclosure.click();
        await input.focus();
        await page.keyboard.press('Tab');
        assert.ok(await consent.evaluate(el => el === document.activeElement));
        await page.keyboard.press('Tab');
        assert.ok(await decksPermission.evaluate(el => el === document.activeElement));
        await page.keyboard.press('Tab');
        assert.ok(await approve.evaluate(el => el === document.activeElement));
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        assert.ok(await tools.evaluate(el => el === document.activeElement));
        await openTools();
        assert.equal(await input.inputValue(), firstLink);
        assert.ok(await consent.isChecked());
        const rack = page.getByRole('button', { name: 'Channel rack', exact: true });
        await rack.click();
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await rack.getAttribute('aria-pressed'), 'true');
        await page.getByRole('button', { name: 'Code editor', exact: true }).click();
        await openTools();
        assert.equal(await input.inputValue(), firstLink);
        assert.equal(await editor.inputValue(), score);
    }
    expireDuringApproval = firstRequest.expiresAt;
    await approve.click();
    await panel.getByText(/fresh (pairing |studio )?(request|link)/i).first().waitFor();
    await until(() => revocations === 1, 'clean up the unusable request');
    assert.equal(await input.isVisible(), true);
    assert.equal(await editor.inputValue(), score);
    await assert.rejects(call('read_studio', { studio: firstRequest.studio }));
    serviceClockOffset = 0;
    const request = await call('pair_studio', {});
    await input.fill(fixtureLink(request, 'qa-plugin'));
    assert.equal(await consent.isChecked(), false);
    await consent.check();
    failNextApproval = true;
    await approve.click();
    await panel.getByRole('status').filter({ hasText: /temporarily unavailable.*try authorizing again/i }).waitFor();
    await until(() => revocations === 2, 'clean up after temporary approval failure');
    assert.equal(await approve.isVisible(), true);
    assert.equal(await editor.inputValue(), score);
    assert.ok((await input.inputValue()).includes(request.connectionRequest));
    await consent.check();
    await approve.click();
    await panel.waitFor({ state: 'hidden' });
    await until(() => tools.evaluate(summary => document.activeElement === summary), 'return keyboard focus to the wrench');
    assert.equal(approvals, 3);
    assert.equal(starts.length, 3);
    for (const { scopes, snapshot } of starts) {
        assert.deepEqual(scopes.toSorted(), ['control', 'draft', 'read']);
        assert.deepEqual(Object.keys(snapshot).sort(), ['mixer', 'panel', 'performance', 'revision', 'scoreState', 'tracks']);
        assert.equal(snapshot.panel.id, approvedPanelId);
        assert.equal(snapshot.panel.room, 'qa-plugin');
        assert.equal(snapshot.panel.view, 'code');
        assert.equal(snapshot.scoreState, 'labelled');
        assert.deepEqual(snapshot.mixer.routedTrackIds, ['drums', 'bass']);
    }
    assert.equal(await panel.getByLabel('IDE pairing code').count(), 0);
    const edit = (requestId, baseRevision, edits) => call('edit_tracks', { studio: request.studio, requestId, baseRevision, edits });
    const project = () => call('read_studio', { studio: request.studio });
    const receipt = requestId => call('edit_status', { studio: request.studio, requestId });
    const applied = id => until(async () => (await receipt(id)).status === 'applied', id);
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await openTools();
        await panel.getByRole('button', { name: 'Disconnect IDE' }).focus();
        await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        assert.ok(await tools.evaluate(el => el === document.activeElement));
        await openTools();
        await panel.getByText('ChatGPT controls this Code workspace', { exact: true }).waitFor();
        const rack = page.getByRole('button', { name: 'Channel rack', exact: true });
        await rack.click();
        await panel.waitFor({ state: 'hidden' });
        assert.equal(await rack.getAttribute('aria-pressed'), 'true');
        await page.getByRole('button', { name: 'Code editor', exact: true }).click();
        assert.equal((await project()).tracks.drums.includes('a5*8'), true);
    }
    const snapshot = await project();
    const approvedSnapshot = starts.at(-1).snapshot;
    assert.deepEqual(snapshot.panel, approvedSnapshot.panel);
    await openTools();
    const access = panel.getByRole('region', {name:'Panel connection'});
    await access.getByText('Authorized', {exact:true}).waitFor();
    await access.getByText('Confirmed at approval', {exact:true}).waitFor();
    await linkPanel.getByText('Awaiting approval', {exact:true}).waitFor();
    await tools.click();
    await page.getByRole('navigation', {name:'Studio workspaces'}).getByRole('button', {name:'DJ', exact:true}).click();
    await until(async () => (await project()).panel.view === 'dj', 'authorized panel entering DJ');
    assert.equal((await project()).panel.id, approvedPanelId);
    await page.getByRole('button', {name:'Panel ' + approvedPanelId, exact:true}).click();
    await access.getByText('Authorized', {exact:true}).waitFor();
    await until(async () => (await project()).panel.view === 'code', 'return to the same Code panel');
    await tools.click();
    assert.equal(snapshot.revision, approvedSnapshot.revision);
    assert.deepEqual(snapshot.tracks, approvedSnapshot.tracks);
    assert.match(snapshot.tracks.drums, /a5\*8/);
    assert.match(snapshot.tracks.bass, /a3\*8/);
    assert.equal(await editor.inputValue(), score);
    assert.equal(await linkEditor.inputValue(), linkDraft);
    assert.equal(await localEditor.inputValue(), localDraft);
    const bass = snapshot.tracks.bass.replace('0.3', '0.26');
    const drums = snapshot.tracks.drums.replace('0.3', '0.32');
    const melody = 'note("c4 eb4 g4").s("sine").gain(0.1)';
    dropFirstAck = 'three-tracks';
    await edit('three-tracks', snapshot.revision, [
        { trackId: 'bass', source: bass }, { trackId: 'drums', source: drums }, { trackId: 'melody', source: melody },
    ]);
    await applied('three-tracks');
    const editedScore = await editor.inputValue();
    for (const pattern of [bass, drums, melody]) assert.ok(editedScore.includes(pattern));
    assert.equal(await page.locator('[data-studio-main-transport="playing"]').count(), 0);
    assert.equal(await panel.isVisible(), false);
    await openTools();
    await panel.getByText('ChatGPT controls this Code workspace', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Disconnect IDE' }).isVisible(), true);
    await panel.getByRole('button', { name: 'Undo last plugin change' }).click();
    assert.equal(await editor.inputValue(), score);
    await tools.click();
    await page.getByRole('button', { name: 'Living Code', exact: true }).click();
    await page.getByRole('button', { name: 'Run mix', exact: true }).click();
    await page.waitForSelector('[data-studio-main-transport="playing"]');
    await until(async () => (await project()).panel.audioUnlocked, 'actual Code audio state');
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

    const reviewAction = page.getByLabel('Review pending studio edit', { exact: true });
    const review = panel.getByRole('region', { name: 'Review studio change' });
    const stageConflict = async (id, manualPattern) => {
        if (await panel.isVisible()) await page.keyboard.press('Escape');
        await panel.waitFor({ state: 'hidden' });
        const before = await editor.inputValue();
        await until(async () => before.includes((await project()).tracks.drums), 'sync the base score');
        const base = await project();
        const manual = before.replace(base.tracks.drums, manualPattern);
        assert.notEqual(manual, before);
        responseHeld = false;
        delayedId = id;
        try {
            await edit(id, base.revision, [{ trackId: 'drums', source: 's("bd")' }]);
            await until(() => responseHeld, 'browser sync containing ' + id);
            await editor.fill(manual);
        } finally { delayedId = undefined; }
        await until(async () => (await receipt(id)).status === 'staged', 'conflict review');
        assert.equal(await panel.isVisible(), false);
        assert.equal(await editor.inputValue(), manual);
        assert.ok(await editor.evaluate(el => document.activeElement === el));
        assert.equal(await reviewAction.innerText(), 'Review edit');
        await page.getByRole('status').filter({ hasText: 'A studio edit is waiting for review.' }).waitFor();
        return manual;
    };
    const openReview = async (activation = 'pointer') => {
        if (activation === 'keyboard') await reviewAction.press('Space');
        else await reviewAction.click();
        await review.waitFor();
        await until(() => review.evaluate(el => el === document.activeElement), 'focus requested review');
    };
    await stageConflict('conflict-keep', 's("hh*2")');
    await openReview('keyboard');
    await panel.getByRole('button', { name: 'Keep my edit' }).click();
    await until(async () => (await receipt('conflict-keep')).status === 'rejected', 'discard receipt');
    assert.equal((await project()).tracks.drums, 's("hh*2")');
    await reviewAction.waitFor({ state: 'detached' });
    await stageConflict('conflict-apply', 's("hh*3")');
    await openReview();
    await panel.getByRole('button', { name: 'Apply reviewed change' }).click();
    await applied('conflict-apply');
    assert.equal((await project()).tracks.drums, 's("bd")');
    assert.ok((await editor.inputValue()).includes('s("bd")'));
    await reviewAction.waitFor({ state: 'detached' });
    await stageConflict('conflict-expire', 's("hh*4")');
    await reviewAction.waitFor({ state: 'detached', timeout: 40000 });
    assert.equal((await receipt('conflict-expire')).status, 'expired');
    assert.equal((await project()).tracks.drums, 's("hh*4")');
    const manual = await stageConflict('conflict-disconnect', 's("hh*5")');
    await openReview();
    responseHeld = false;
    delayedId = 'late';
    await edit(delayedId, (await project()).revision, [{ trackId: 'bass', source: 'note("g3")' }]);
    await until(() => responseHeld, 'owner response containing the queued edit');
    await panel.getByRole('button', { name: 'Disconnect IDE' }).click();
    await reviewAction.waitFor({ state: 'detached' });
    delayedId = undefined;
    await until(async () => { try { await project(); return false; } catch { return true; } }, 'revoked session');
    assert.equal(await editor.inputValue(), manual);
    assert.equal(await panel.locator('[data-studio-pairing-control]').isChecked(), false);
    assert.equal(await linkEditor.inputValue(), linkDraft);
    assert.equal(await localEditor.inputValue(), localDraft);
    // An ordinary IDE needs the one-time code to stay on screen until its client pairs.
    await panel.getByRole('button', { name: 'Create pairing code' }).click();
    await panel.getByLabel('IDE pairing code').waitFor();
    await panel.getByRole('button', { name: 'Disconnect IDE' }).click();
    console.log(JSON.stringify({ publicConsent: true, restoredWrenchFocus: true, idePairingCodeVisible: true, twoTabDrafts: true, localOnlyTab: true, expiryRecovery: true, temporaryFailureRecovery: true, directPatterns: true, undo: true, conflict: true, cancelledDelivery: true, revoked: true, both, muted, solo }));
} finally {
    delayedId = undefined;
    await context.unrouteAll({ behavior: 'wait' });
    await qa.close();
    await rm(folder, { recursive: true, force: true });
}
