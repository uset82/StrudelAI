import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { handlePluginRequest } from './src/lib/studio/plugin/transport';
import { approveStudioRequest } from './src/lib/studio/plugin/approve';
import { CONTROL_SCOPE, MCP_PATH, METADATA_PATH, resourceMetadata } from './src/lib/studio/plugin/auth';
import { FileHostedPairingStore } from './src/lib/studio/hosted/fileStore';
import { HostedPairingService } from './src/lib/studio/hosted/service';
import { GET as domainChallenge } from './src/app/.well-known/openai-apps-challenge/route';

test('public OAuth discovery, tool scopes, browser acknowledgements and per-user pairing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-plugin-'));
    let now = Date.now();
    const service = new HostedPairingService({ now: () => now, store: new FileHostedPairingStore({ filePath: join(dir, 'store.json') }) });
    const issuer = 'https://id.example.test', origin = 'https://studio.example.test', audience = origin + MCP_PATH;
    const env = { ...process.env, STRUDEL_PLUGIN_ORIGIN: origin, STRUDEL_PLUGIN_OAUTH_ISSUER: issuer, AETHER_HOSTED_PAIRING_ORIGINS: origin,
        STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'), STRUDEL_PLUGIN_SITES_GATEWAY: '1' };
    const keys = await generateKeyPair('ES256');
    async function token(sub: string, scope: string = CONTROL_SCOPE, aud: string = audience, exp = '5m') {
        return new SignJWT({ scope }).setProtectedHeader({ alg: 'ES256' }).setSubject(sub).setIssuer(issuer)
            .setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(keys.privateKey);
    }
    const alice = await token('alice'), bob = await token('bob');
    function request(method: string, params: unknown = {}, bearer = alice, host?: string) {
        return new Request(audience, { method: 'POST', headers: { 'content-type': 'application/json',
            ...(bearer ? { authorization: 'Bearer ' + bearer } : {}), ...(host ? { Origin: host } : {}) },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    }
    const handle = (req: Request, surface: 'directory' | 'sites' = 'directory') =>
        handlePluginRequest(req, surface, { env, verifyKey: async () => keys.publicKey, service: (_, fn) => fn(service) });
    const call = async (name: string, args: unknown, bearer = alice) => {
        const response = await handle(request('tools/call', { name, arguments: args }, bearer));
        assert.equal(response.status, 200);
        return (await response.json()).result;
    };
    try {
        assert.equal(resourceMetadata(env).resource, audience);
        const missing = await handle(request('initialize', {}, ''));
        assert.equal(missing.status, 401);
        assert.ok(missing.headers.get('www-authenticate')?.includes(origin + METADATA_PATH));
        assert.equal((await handle(request('tools/list', {}, await token('alice', 'read')))).status, 403);
        assert.equal((await handle(request('tools/list', {}, await token('alice', CONTROL_SCOPE, issuer)))).status, 401);
        assert.equal((await handle(request('tools/list', {}, await token('alice', CONTROL_SCOPE, audience, '-1s')))).status, 401);
        assert.equal((await handle(request('tools/list', {}, alice, 'https://elsewhere.example'))).status, 403);
        const init = await (await handle(request('initialize', { protocolVersion: '2025-11-25' }))).json();
        assert.equal(init.result.protocolVersion, '2025-11-25');
        const tools = (await (await handle(request('tools/list'))).json()).result.tools;
        assert.deepEqual(tools.map((tool: {name: string}) => tool.name), ['pair_studio','read_studio','edit_tracks','mix_tracks','edit_status']);
        const siteReq = new Request(origin + '/mcp', request('server/discover', {}, ''));
        assert.equal((await handle(siteReq.clone(), 'sites')).status, 401);
        siteReq.headers.set('oai-authenticated-user-id', 'alice');
        assert.ok((await (await handle(siteReq, 'sites')).json()).result.supportedVersions.includes('2026-07-28'));
        let snapshot = { revision: 0, tracks: { drums: 's("bd")', bass: '', melody: '', voice: '', fx: '' } };
        const approve = (marker: string, from: string, sessionId: string, ownerToken: string,
            withService: Parameters<typeof approveStudioRequest>[2] = (_, callback) => callback(service)) => approveStudioRequest(
            new Request(origin + '/api/strudel-plugin/approve', { method: 'POST',
                headers: { Origin: from, 'Content-Type': 'application/json' },
                body: JSON.stringify({ connectionRequest: marker, sessionId, ownerToken }) }),
            env, withService);

        const original = (await call('pair_studio', {})).structuredContent;
        now = original.expiresAt - 1;
        const pending = await call('read_studio', { studio: original.studio });
        assert.equal(pending.isError, true);
        assert.equal(pending.structuredContent.code, 'not_paired');
        assert.match(pending.structuredContent.message, /Authorize this studio session/);
        const firstGrant = await service.startPairing(origin, { scopes: ['read', 'draft', 'control'], snapshot });
        now = original.expiresAt;
        const expired = await approve(original.connectionRequest, origin, firstGrant.sessionId, firstGrant.ownerToken);
        assert.equal(expired.ok, false);
        const { error } = await expired.json();
        assert.equal(error.code, 'request_unusable');
        assert.match(error.message, /fresh pairing link/i);
        assert.match(error.message, /current sign-in/i);
        const expiredRead = await call('read_studio', { studio: original.studio });
        assert.equal(expiredRead.structuredContent.code, 'mcp_session_not_found');
        assert.match(expiredRead.structuredContent.message, /fresh pairing link/i);
        await service.revokeSession(firstGrant.sessionId, origin, firstGrant.ownerToken);

        // The same signed-in musician obtains a replacement and authorizes it just before its deadline.
        const paired = await call('pair_studio', {});
        assert.equal(paired.isError, false);
        const { studio, connectionRequest, studioUrl, expiresAt } = paired.structuredContent;
        const link = new URL(studioUrl);
        assert.equal(link.searchParams.get('studioRequest'), connectionRequest);
        assert.equal(link.searchParams.get('studioRequestExpiresAt'), String(expiresAt));
        now = expiresAt - 1;
        const grant = await service.startPairing(origin, { scopes: ['read', 'draft', 'control'], snapshot });
        assert.equal((await call('pair_studio', { code: grant.code })).isError, true);
        const unavailable = () => Promise.resolve(Response.json({ error: 'storage unavailable' }, { status: 503 }));
        const toolOutage = await handlePluginRequest(request('tools/call', { name: 'read_studio', arguments: { studio } }),
            'directory', { env, verifyKey: async () => keys.publicKey, service: unavailable });
        assert.equal(toolOutage.status, 503);
        assert.match((await toolOutage.json()).error.message, /retry shortly/i);
        const approvalOutage = await approve(connectionRequest, origin, grant.sessionId, grant.ownerToken, unavailable);
        assert.equal(approvalOutage.status, 503);
        const retryable = (await approvalOutage.json()).error;
        assert.equal(retryable.code, 'unavailable');
        assert.match(retryable.message, /retry shortly/i);
        assert.equal((await approve(connectionRequest, 'https://wrong.example', grant.sessionId, grant.ownerToken)).status, 403);
        assert.notEqual((await approve(connectionRequest, origin, grant.sessionId, 'x'.repeat(43))).status, 200);
        assert.notEqual((await approve(studio, origin, grant.sessionId, grant.ownerToken)).status, 200);
        assert.equal((await approve(connectionRequest, origin, grant.sessionId, grant.ownerToken)).status, 200);
        now = expiresAt + 1;
        assert.equal((await call('read_studio', { studio: original.studio })).structuredContent.code, 'mcp_session_not_found');
        assert.equal((await call('read_studio', { studio: connectionRequest })).isError, true);
        const legacyRead = (await call('read_studio', { studio })).structuredContent;
        assert.equal(legacyRead.tracks.drums, 's("bd")');
        assert.ok(!Object.hasOwn(legacyRead, 'scoreState'));
        assert.ok(!Object.hasOwn(legacyRead, 'editableTrackIds'));
        assert.ok(!Object.hasOwn(legacyRead, 'recoveryHint'));
        assert.equal((await call('read_studio', { studio }, bob)).structuredContent.code, 'not_paired');
        assert.equal((await call('mix_tracks', { studio, requestId: 'fx', baseRevision: 0, operations: [{ type: 'set_tempo', bpm: 140 }] })).isError, true);
        const edit = { studio, requestId: 'beat', baseRevision: 0, edits: [{ trackId: 'drums', source: 's("bd hh")' }] };
        assert.equal((await call('edit_tracks', edit)).structuredContent.status, 'pending');
        const delivery = await service.syncBrowser(grant.sessionId, origin, grant.ownerToken, { snapshot });
        assert.equal(delivery.direct, true);
        snapshot = { revision: 1, tracks: { ...snapshot.tracks, drums: edit.edits[0].source } };
        await service.syncBrowser(grant.sessionId, origin, grant.ownerToken,
            { snapshot, ack: { requestId: 'beat', status: 'applied' } });
        assert.equal((await call('edit_status', { studio, requestId: 'beat' })).structuredContent.applied, true);
        await service.revokeSession(grant.sessionId, origin, grant.ownerToken);
        assert.equal((await call('read_studio', { studio })).isError, true);
    } finally { await rm(dir, { recursive: true, force: true }); }
});

test('serves the exact domain verification challenge only when supplied', async () => {
    const original = process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE;
    try {
        delete process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE;
        assert.equal(domainChallenge().status, 404);
        process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE = 'review-domain-fixture';
        assert.equal(await domainChallenge().text(), 'review-domain-fixture');
    } finally {
        if (original === undefined) delete process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE;
        else process.env.STRUDEL_PLUGIN_DOMAIN_CHALLENGE = original;
    }
});
