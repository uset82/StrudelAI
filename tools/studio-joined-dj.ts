import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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
    const nav = (name: string) => `Array.from(document.querySelectorAll('nav[aria-label="Studio workspaces"] button')).find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(name)})`;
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
    await click(nav('Code')); await click('document.querySelector("[data-studio-pairing-panel] > summary")');
    const readyUntil = Date.now() + 8_000;
    while (!await driver.read(`Boolean(${button('Create pairing code')})`)) {
        if (Date.now() >= readyUntil) throw Error('Pairing panel did not finish hosted discovery.');
        await sleep(150);
    }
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
                const unlockUntil = Date.now() + 8_000;
                while (!await driver.read(`document.body.innerText.includes('DJ audio unlocked locally.')`)) {
                    if (Date.now() >= unlockUntil) throw Error('DJ audio did not finish unlocking.');
                    await sleep(100);
                }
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

export async function runJoinedDjMcp(appOrigin: string, driver: Driver, mode: 'stdio' | 'hosted-http' = 'stdio', clientsCheckout = process.cwd()) {
    assert.match(appOrigin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
    const gate = AbortSignal.timeout(125_000), panel = 'document.querySelector("[data-studio-pairing-panel]")';
    const panelSummary = 'document.querySelector("[data-studio-pairing-panel] > summary")';
    const button = (name: string) => `Array.from(document.querySelectorAll("button")).find(e => e.getClientRects().length && !e.disabled && e.textContent.trim() === ${JSON.stringify(name)})`;
    const nav = (name: string) => `Array.from(document.querySelectorAll('nav[aria-label="Studio workspaces"] button')).find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(name)})`;
    const click = (locator: string) => driver.click(`location.origin === ${JSON.stringify(appOrigin)} ? (${locator}) : null`, gate);

    await click(nav('Code')); await click(panelSummary);
    const readyUntil = Date.now() + 8_000;
    while (!await driver.read(`Boolean(${button('Create pairing code')})`)) {
        if (Date.now() >= readyUntil) throw Error('Pairing panel did not finish hosted discovery.');
        await sleep(150);
    }
    for (const label of ['Share DJ with the IDE', 'Allow the IDE to propose', 'Allow playback control']) {
        const box = `Array.from(${panel}.querySelectorAll('label')).find(e => e.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;
        assert.equal(await driver.read(`(${box})?.checked`), false, 'Expected unchecked opt-in: ' + label);
        await click(box);
    }
    await click(button('Create pairing code'));

    const mcp = new McpClient({ name: `studio-joined-dj-${mode}`, version: '1.0.0' });
    const transport = mode === 'hosted-http'
        ? new StreamableHTTPClientTransport(new URL('/api/studio/v1/mcp', appOrigin))
        : new StdioClientTransport({
            command: process.execPath,
            args: [resolve(clientsCheckout, 'tools', 'studio-hosted', 'mcp-server.mjs')],
            stderr: 'ignore',
            env: { STUDIO_HOSTED_BASE_URL: appOrigin },
        });

    try {
        await mcp.connect(transport, { signal: gate });
        let code;
        const until = Date.now() + 12_000;
        do {
            code = await driver.read(panel + `?.querySelector('[aria-label="IDE pairing code"]')?.textContent`);
            if (typeof code === 'string' && /^[A-Za-z0-9_-]{24}$/.test(code)) break;
            await sleep(200);
        } while (Date.now() < until);
        if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code)) throw Error('No hosted DJ challenge; verify v1.2 on the loopback server.');

        const redeemed = await mcp.callTool({ name: 'hosted_pair_redeem', arguments: { code } }, undefined, { signal: gate });
        assert.equal(redeemed.isError, false, 'MCP redeem failed');
        const meta = redeemed.structuredContent as { sessionId?: unknown; scopes?: unknown; expiresAt?: unknown; token?: unknown };
        assert.equal(meta.token, undefined, 'MCP redeem must never return bearer token');
        assert.deepEqual(Object.keys(meta).sort(), ['expiresAt', 'scopes', 'sessionId']);
        assert.deepEqual([...(meta.scopes as string[])].sort(), ['draft', 'perform', 'read']);

        const callTool = async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
            const res = await mcp.callTool({ name, arguments: args }, undefined, { signal: gate });
            if (res.isError) throw Error(`MCP tool ${name} failed: ${JSON.stringify(res.structuredContent)}`);
            return res.structuredContent as T;
        };

        const report = await runJoinedDjScenario({
            project: async () => {
                const proj = await callTool<Project>('hosted_project_read');
                const djOnly = await callTool<Project['dj']>('hosted_dj_read');
                assert.deepEqual(djOnly, proj.dj);
                return proj;
            },
            post: async (lane, body) => {
                if (lane === 'dj-drafts' && 'plan' in body) {
                    const receipt = mode === 'hosted-http'
                        ? await callTool<{ status: string }>('hosted_dj_propose_set', { requestId: body.requestId, plan: body.plan })
                        : await callTool<{ status: string }>('hosted_lane_propose', { lane: 'dj', requestId: body.requestId, plan: body.plan });
                    return receipt.status;
                }
                if (lane === 'commands' && 'command' in body) {
                    const cmd = body.command;
                    const receipt = await callTool<{ status: string }>('hosted_dj_perform', {
                        requestId: body.requestId,
                        action: cmd.action,
                        ...('deck' in cmd ? { deck: cmd.deck } : {}),
                        ...('planRequestId' in cmd ? { planRequestId: cmd.planRequestId } : {}),
                    });
                    return receipt.status;
                }
                throw Error('Unsupported DJ MCP lane: ' + lane);
            },
            status: async (lane, id) => {
                const tool = lane === 'requests' ? 'hosted_request_status' : 'hosted_command_status';
                return (await callTool<{ status: string }>(tool, { requestId: id })).status;
            },
        }, {
            approve: async () => { await click(nav('DJ')); await click(button('Load planned decks')); },
            prepare: async () => {
                for (const deck of ['A', 'B'] as const) {
                    await driver.chat('/dj grid ' + deck + ' ' + scenario.fixtureDownbeatSeconds[deck]);
                    await click(button('Apply deck edits'));
                }
                await click(button('Prepare B at cue 1'));
                await click(button('Enable DJ audio'));
                const unlockUntil = Date.now() + 8_000;
                while (!await driver.read(`document.body.innerText.includes('DJ audio unlocked locally.')`)) {
                    if (Date.now() >= unlockUntil) throw Error('DJ audio did not finish unlocking.');
                    await sleep(100);
                }
            },
        });
        return report;
    } finally {
        const cleanup = AbortSignal.timeout(6500);
        if (await driver.read(`Boolean(${button('Stop DJ decks')})`)) await driver.click(button('Stop DJ decks'), cleanup);
        await driver.click(nav('Code'), cleanup);
        if (await driver.read(`Boolean(${button('Disconnect IDE')})`)) await driver.click(button('Disconnect IDE'), cleanup);
        await mcp.close().catch(() => {});
    }
}
