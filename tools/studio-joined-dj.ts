import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import scenario from './fixtures/joined-dj-demo.json';
import { buildStudioDjSetPlan, type StudioDjSetPlan } from '../src/lib/studio/djSetPlan';
import type { BrowserDjCommand } from '../src/lib/studio/browser-perform';

type Project = { revision: number; tracks: Record<string, string>; dj: { decks: Record<'A' | 'B', { assetId: string | null; playing: boolean }>; crossfader: number } };
interface Client {
    project(): Promise<Project>;
    post(lane: 'dj-drafts' | 'commands', body: { requestId: string; plan: StudioDjSetPlan } | { requestId: string; command: BrowserDjCommand }): Promise<string>;
    status(lane: 'requests' | 'commands', id: string): Promise<string>;
}
interface Musician { approve(): Promise<void>; prepare(): Promise<void> }

/** Same saved set and assertions for HTTP and any future MCP adapter; exports stay local. */
export async function runJoinedDjScenario(client: Client, musician: Musician, pause = (ms: number) => sleep(ms)) {
    const checked = buildStudioDjSetPlan(scenario.plan);
    assert.ok(checked.ok);
    const before = await client.project(), planId = randomUUID(), plan = checked.plan;
    assert.ok(before.dj && !before.dj.decks.A.playing && !before.dj.decks.B.playing, 'Fresh shared DJ should be stopped.');
    async function waitFor<T>(check: () => Promise<T | undefined>, label: string, ms = 12_000): Promise<T> {
        const deadline = Date.now() + ms;
        do { const v = await check(); if (v !== undefined) return v; await pause(700); } while (Date.now() < deadline);
        throw Error('DJ scenario timed out at ' + label);
    }
    const expectStatus = (lane: 'requests' | 'commands', id: string, expected: string, ms?: number) => waitFor(async () => {
        const status = await client.status(lane, id);
        if (status === expected) return true;
        assert.ok(['pending', 'scheduled'].includes(status), 'Unexpected DJ receipt: ' + status);
    }, expected, ms);
    const command = async (cmd: BrowserDjCommand) => {
        const requestId = randomUUID();
        assert.equal(await client.post('commands', { requestId, command: cmd }), 'pending');
        await expectStatus('commands', requestId, 'scheduled');
        return requestId;
    };
    assert.equal(await client.post('dj-drafts', { requestId: planId, plan }), 'pending');
    assert.equal(await client.status('requests', planId), 'pending');
    assert.deepEqual((await client.project()).dj.decks, before.dj.decks);
    await musician.approve();
    await expectStatus('requests', planId, 'staged');
    const loaded = (await client.project()).dj.decks;
    for (const deck of ['A', 'B'] as const) { assert.equal(loaded[deck].assetId, plan.decks[deck]); assert.equal(loaded[deck].playing, false); }
    await musician.prepare();
    await command({ type: 'dj', action: 'play', deck: 'A' });
    await waitFor(async () => (await client.project()).dj.decks.A.playing || undefined, 'A playing');
    const fade = await command({ type: 'dj', action: 'perform_transition', planRequestId: planId });
    await expectStatus('commands', fade, scenario.expectedTerminal, 50_000);
    await waitFor(async () => (await client.project()).dj.crossfader === 1 || undefined, 'fader at B');
    await command({ type: 'dj', action: 'stop' });
    const after = await waitFor(async () => { const p = await client.project(); return !p.dj.decks.A.playing && !p.dj.decks.B.playing ? p : undefined; }, 'both stopped');
    assert.equal(after.revision, before.revision); assert.deepEqual(after.tracks, before.tracks);
    return { ok: true, scenario: scenario.id, version: scenario.version, draft: 'staged', transition: 'completed', stopped: true };
}

type Driver = { read(expression: string): Promise<unknown>; click(selector: string, signal: AbortSignal): Promise<void>; chat(text: string): Promise<void> };
/** Test-only requests to the Studio under test. Never persist or report the pairing credentials. */
export async function runJoinedDjHttp(appOrigin: string, driver: Driver) {
    assert.match(appOrigin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
    const gate = AbortSignal.timeout(125_000), panel = 'document.querySelector("[data-studio-pairing-panel]")';
    const button = (name: string) => `Array.from(document.querySelectorAll("button")).find(e => e.getClientRects().length && !e.disabled && e.textContent.trim() === ${JSON.stringify(name)})`;
    const nav = (name: string) => `Array.from(document.querySelectorAll('header nav button')).find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(name)})`;
    const click = (locator: string) => driver.click(`location.origin === ${JSON.stringify(appOrigin)} ? (${locator}) : null`, gate);
    let sessionId = '', bearer = '';
    async function call(path: string, body?: object) {
        const response = await fetch(appOrigin + '/api/studio/v1' + path, {
            method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
            headers: { ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.any([gate, AbortSignal.timeout(5000)]),
        });
        const reply = await response.json();
        if (!response.ok || !reply.ok) throw Error('DJ acceptance route returned HTTP ' + response.status);
        return reply.result;
    }
    await click(nav('Code')); await click(panel + ' > summary');
    for (const label of ['Share DJ with the IDE', 'Allow the IDE to propose', 'Allow playback control']) {
        const box = `Array.from(${panel}.querySelectorAll('label')).find(e => e.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;
        assert.equal(await driver.read(`(${box})?.checked`), false, 'Expected unchecked opt-in: ' + label);
        await click(box);
    }
    await click(button('Create pairing code'));
    try {
        let code;
        const until = Date.now() + 12_000;
        do {
            code = await driver.read(panel + `?.querySelector('[aria-label="IDE pairing code"]')?.textContent`);
            if (typeof code === 'string' && /^[A-Za-z0-9_-]{24}$/.test(code)) break;
            await sleep(200);
        } while (Date.now() < until);
        if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code)) throw Error('No hosted DJ challenge; verify v1.2 on the loopback server.');
        const pair = await call('/pair/redeem', { code });
        assert.ok(typeof pair.sessionId === 'string' && /^[a-f0-9-]{36}$/i.test(pair.sessionId) && typeof pair.token === 'string');
        assert.deepEqual([...pair.scopes].sort(), ['draft', 'perform', 'read']);
        sessionId = pair.sessionId; bearer = pair.token;
        const root = '/sessions/' + encodeURIComponent(sessionId);
        return await runJoinedDjScenario({
            project: () => call(root + '/project'),
            post: async (lane, body) => (await call(root + '/' + lane, body)).status,
            status: async (lane, id) => (await call(root + '/' + lane + '/' + encodeURIComponent(id))).status,
        }, {
            approve: async () => { await click(nav('DJ')); await click(button('Load planned decks')); },
            prepare: async () => {
                for (const deck of ['A', 'B'] as const) {
                    await driver.chat('/dj grid ' + deck + ' ' + scenario.fixtureDownbeatSeconds[deck]);
                    await click(button('Apply deck edits'));
                }
                await click(button('Prepare B at cue 1'));
                await click(button('Enable DJ audio'));
            },
        });
    } finally {
        bearer = '';
        // Use a separate cleanup deadline so an assertion/timeout never leaves audio armed.
        const cleanup = AbortSignal.timeout(6500);
        if (await driver.read(`Boolean(${button('Stop DJ decks')})`)) await driver.click(button('Stop DJ decks'), cleanup);
        await driver.click(nav('Code'), cleanup);
        if (await driver.read(`Boolean(${button('Disconnect IDE')})`)) await driver.click(button('Disconnect IDE'), cleanup);
    }
}
