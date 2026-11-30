import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveBrowserPairingRelay } from '../src/lib/studio/browser-pairing-relay';
import { createJoinedBassBrowserAdapter } from './studio-joined-browser-adapter';
import { adaptJoinedBassHttp, adaptJoinedBassMcp, type JoinedBassHttpTransport } from './studio-joined-client-adapters';
import { createJoinedCodeHarness, type JoinedCodeDriver } from './studio-joined-code-driver';
import { runJoinedBassAcceptance, type JoinedBassClient } from './test-studio-joined-bass';

type HostedHttpClient = JoinedBassHttpTransport & {
    getBass(): Promise<unknown>;
    redeem(code: string): Promise<unknown>;
    isApplied(requestId: string): Promise<{ applied?: unknown }>;
};
type HostedHttpClass = new (options: { baseUrl: string }) => HostedHttpClient;

function pairingMetadataOnly(value: unknown) {
    if (typeof value !== 'object' || value === null) return false;
    const metadata = value as { sessionId?: unknown; scopes?: unknown; expiresAt?: unknown };
    return Object.keys(metadata).sort().join(',') === 'expiresAt,scopes,sessionId' &&
        typeof metadata.sessionId === 'string' && metadata.sessionId.length > 0 &&
        Array.isArray(metadata.scopes) && [...metadata.scopes].sort().join(',') === 'draft,read' &&
        typeof metadata.expiresAt === 'number' && Number.isFinite(metadata.expiresAt);
}

/** Disposable browser smoke against the local Next.js route or the separate hosted test server. */
export async function runHostedBrowserAcceptance(options: {
    appOrigin: string;
    relayOrigin: string;
    clientsCheckout: string;
    transport: 'http' | 'mcp';
    verifyApplied?: boolean;
    driver: JoinedCodeDriver & { insertDraftText(text: string, signal: AbortSignal): Promise<void> };
}) {
    const { driver, transport, relayOrigin, appOrigin, clientsCheckout, verifyApplied } = options;
    if (!resolveBrowserPairingRelay(true, relayOrigin).hostedFixture || !clientsCheckout) throw new Error('Configure the actual loopback server and local Zocde checkout.');
    const codeHarness = createJoinedCodeHarness({ isolatedFixture: true, origin: appOrigin, driver });
    const panel = `document.querySelector('[data-studio-pairing-panel] > summary')`;
    const bootstrap = AbortSignal.timeout(30_000);
    const click = (locator: string, signal = bootstrap) => driver.click(`location.origin === ${JSON.stringify(appOrigin)} ? (${locator}) : null`, signal);
    const setup = async <T>(step: string, action: () => Promise<T>) => {
        try { return await action(); }
        catch { throw new Error(`Joined browser fixture did not complete: ${step}.`); }
    };
    await setup('open Code', () => click(`Array.from(document.querySelectorAll('nav[aria-label="Studio workspaces"] button')).find(el => el.getClientRects().length && el.textContent.trim() === 'Code')`));
    // Start with a real bass document without ever playing or calling a model.
    const drafts = `document.querySelector('section[aria-label="Track drafts in Code"]')`;
    const nativeButton = (label: string) => `Array.from(${drafts}?.querySelectorAll('button') ?? []).find(el => !el.disabled && el.textContent.trim() === ${JSON.stringify(label)})`;
    const bassTextarea = `${drafts}?.querySelector('textarea[aria-label="bass Strudel draft"]')`;
    await setup('select bass', () => click(`${drafts}?.querySelector('[aria-label="Select Bass source"]')`));
    await setup('open bass draft', () => click(nativeButton('Edit Bass source')));
    await setup('focus bass draft', () => click(bassTextarea));
    await setup('enter bass fixture', async () => {
        if (!await driver.read(`(${bassTextarea}) != null && document.activeElement === (${bassTextarea})`, bootstrap)) throw new Error('Not focused.');
        await driver.insertDraftText('note("c2").s("triangle")', bootstrap);
    });
    await setup('apply bass fixture', () => click(nativeButton('Apply draft')));
    await setup('read applied bass fixture', async () => {
        for (;;) {
            bootstrap.throwIfAborted();
            if (await driver.read(`(${drafts}) != null && (${bassTextarea}) == null`, bootstrap)) return;
            await new Promise<void>(done => setTimeout(done, 100));
        }
    });
    await setup('open pairing panel', () => click(panel));
    await setup('enable draft review scope', () => click(`Array.from(${panel}?.parentElement.querySelectorAll('label') ?? []).find(el => el.textContent.includes('Allow the IDE to propose drafts'))?.querySelector('input')`));
    await setup('request pairing', () => click(`Array.from(${panel}?.parentElement.querySelectorAll('button') ?? []).find(el => !el.disabled && el.textContent === 'Create pairing code')`));
    const code = await setup('wait for pairing challenge', async () => {
        for (;;) {
            bootstrap.throwIfAborted();
            const value = await driver.read(`document.querySelector('[aria-label="IDE pairing code"]')?.textContent?.trim()`, bootstrap);
            if (typeof value === 'string' && /^[A-Za-z0-9_-]{16,30}$/.test(value)) return value;
            await new Promise<void>(done => setTimeout(done, 100));
        }
    });

    let mcp: Client | undefined;
    let http: HostedHttpClient | undefined;
    let disconnect: 'confirmed' | 'unconfirmed' = 'unconfirmed';
    let disconnectAttempted = false;
    const revoke = async () => {
        disconnectAttempted = true;
        const cleanup = AbortSignal.timeout(6_000);
        try {
            await click(`Array.from(${panel}?.parentElement.querySelectorAll('button') ?? []).find(el => el.textContent === 'Disconnect IDE')`, cleanup);
            for (;;) {
                cleanup.throwIfAborted();
                const revoked = await driver.read(`${panel}?.parentElement.querySelector('[role="status"]')?.textContent === 'The IDE pairing was revoked.'`, cleanup);
                if (revoked === true) { disconnect = 'confirmed'; break; }
                await new Promise<void>(done => setTimeout(done, 100));
            }
        } catch { /* A failed cleanup remains separately visible; do not discard the acceptance report. */ }
    };
    try {
        const moduleRoot = resolve(clientsCheckout, 'tools', 'studio-hosted');
        let client: JoinedBassClient;
        const reportBassTool = async (read: () => Promise<unknown>, transportClient: JoinedBassClient) => {
            try {
                const [result, response] = await Promise.all([read(), transportClient.readProject(bootstrap)]);
                const snapshot = (response as { ok?: boolean; result?: { revision?: unknown; tracks?: { bass?: unknown } } } | null);
                if (!snapshot?.ok || typeof snapshot.result?.tracks?.bass !== 'string' || typeof snapshot.result.revision !== 'number') return 'incompatible';
                const bass = result as { trackId?: unknown; source?: unknown; revision?: unknown } | null;
                return bass?.trackId === 'bass' && bass.source === snapshot.result.tracks.bass && bass.revision === snapshot.result.revision ? 'passed' : 'incompatible';
            } catch { return 'incompatible'; }
        };
        let bassRead: string;
        if (transport === 'http') {
            const url = pathToFileURL(resolve(moduleRoot, 'http-client.mjs')).href;
            const { StudioHostedHttpClient } = await import(url) as { StudioHostedHttpClient: HostedHttpClass };
            const connection = new StudioHostedHttpClient({ baseUrl: relayOrigin });
            http = connection;
            await setup('redeem HTTP pairing', async () => {
                if (!pairingMetadataOnly(await connection.redeem(code))) throw new Error('Invalid public pairing result.');
            });
            client = adaptJoinedBassHttp(connection);
            bassRead = await reportBassTool(() => connection.getBass(), client);
        } else {
            const connected = new Client({ name: 'studio-joined-bass-qa', version: '1.0.0' });
            mcp = connected;
            await connected.connect(new StdioClientTransport({
                command: process.execPath, args: [resolve(moduleRoot, 'mcp-server.mjs')], stderr: 'ignore',
                env: { STUDIO_HOSTED_BASE_URL: relayOrigin },
            }), { signal: bootstrap });
            await setup('redeem MCP pairing without exposing its credential', async () => {
                const result = await connected.callTool({ name: 'hosted_pair_redeem', arguments: { code } }, undefined, { signal: bootstrap });
                const content = result.content;
                if (result.isError || !pairingMetadataOnly(result.structuredContent) || !Array.isArray(content) || content.length !== 1 ||
                    content[0].type !== 'text' || !pairingMetadataOnly(JSON.parse(content[0].text))) {
                    throw new Error('The MCP pairing should expose metadata only.');
                }
            });
            client = adaptJoinedBassMcp(connected);
            bassRead = await reportBassTool(async () => {
                const result = await connected.callTool({ name: 'hosted_bass_read', arguments: {} }, undefined, { signal: bootstrap });
                return result.isError ? null : result.structuredContent;
            }, client);
        }
        const observedMcp = mcp;
        const observedHttp = http;
        const appliedSamples: (boolean | null)[] = [];
        const readApplied = verifyApplied ? async (requestId: string, signal: AbortSignal) => {
            signal.throwIfAborted();
            let applied: unknown;
            if (observedMcp) {
                const result = await observedMcp.callTool({ name: 'hosted_request_status', arguments: { requestId } }, undefined, { signal });
                const value = result.structuredContent as { applied?: unknown } | undefined;
                applied = result.isError ? undefined : value?.applied;
            } else if (observedHttp) {
                applied = (await observedHttp.isApplied(requestId)).applied;
            }
            signal.throwIfAborted();
            appliedSamples.push(typeof applied === 'boolean' ? applied : null);
            return applied;
        } : undefined;
        const joined = await runJoinedBassAcceptance({ browser: createJoinedBassBrowserAdapter(codeHarness), client, readApplied });
        // Revoke the owner connection before leaving this browser profile.
        await revoke();
        return { transport, bassRead, joined, disconnect, ...(readApplied ? { appliedReadout: joined.ok ? 'passed' : 'not_verified', appliedSamples } : {}) };
    } finally {
        if (!disconnectAttempted) await revoke();
        await mcp?.close().catch(() => {});
    }
}
