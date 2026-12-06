// Run with Node 22+. Both requests are anonymous and create no studio session.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const endpoint = '/api/strudel-plugin/mcp';
const discovery = '/.well-known/oauth-protected-resource' + endpoint;
const scope = 'studio:control';

export async function verifyPublicSignIn({ origin, issuer, request }) {
    const options = { redirect: 'error', credentials: 'omit', cache: 'no-store' };
    const only = (items, expected) => Array.isArray(items) && items.length === 1 && items[0] === expected;

    async function checkDiscovery() {
        const response = await request(discovery, { ...options, signal: AbortSignal.timeout(30_000) });
        if (response.status !== 200) throw new Error(`HTTP ${response.status}, expected 200`);
        const metadata = await response.json();
        if (metadata.resource !== origin + endpoint) throw new Error('Unexpected resource URL');
        if (!only(metadata.authorization_servers, issuer)) throw new Error('Unexpected authorization server');
        if (!only(metadata.scopes_supported, scope)) throw new Error('Unexpected OAuth scopes');
    }

    async function checkAnonymousConnection() {
        const response = await request(endpoint, {
            ...options, method: 'POST', signal: AbortSignal.timeout(30_000),
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 1, method: 'initialize',
                params: { protocolVersion: '2025-11-25', capabilities: {},
                    clientInfo: { name: 'strudelai-release-check', version: '1.0' } },
            }),
        });
        if (response.status !== 401) throw new Error(`HTTP ${response.status}, expected 401`);
        const header = response.headers.get('www-authenticate') ?? '';
        const params = /^Bearer\s+(.+)$/i.exec(header)?.[1].split(/\s*,\s*/) ?? [];
        if (!params.includes(`resource_metadata="${origin + discovery}"`) ||
            !params.includes(`scope="${scope}"`)) {
            throw new Error('HTTP 401 without the expected Bearer resource_metadata and scope');
        }
    }

    const checks = await Promise.allSettled([checkDiscovery(), checkAnonymousConnection()]);
    const labels = ['OAuth discovery', 'Anonymous MCP initialize'];
    const failures = checks.flatMap((check, i) =>
        check.status === 'rejected' ? [`${labels[i]}: ${check.reason.message}`] : []);
    if (failures.length) throw new Error(failures.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const settings = JSON.parse(await readFile(new URL('./production-pairing.settings.json', import.meta.url), 'utf8'));
        const values = new Map(settings.set_values.map(({ key, value }) => [key, value]));
        const origin = values.get('STRUDEL_PLUGIN_ORIGIN');
        const issuer = values.get('STRUDEL_PLUGIN_OAUTH_ISSUER');
        if (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin ||
            new URL(issuer).protocol !== 'https:') throw new Error('Expected an HTTPS studio origin and issuer');
        await verifyPublicSignIn({ origin, issuer, request: (path, options) => fetch(origin + path, options) });
        console.log('PASS: OAuth discovery returned 200 with the expected resource, issuer and scope.');
        console.log('PASS: Anonymous MCP initialize returned 401 with the expected Bearer challenge.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
