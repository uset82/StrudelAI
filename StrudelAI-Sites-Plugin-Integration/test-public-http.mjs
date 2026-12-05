// Run from any directory with the repository's node_modules installed and OpenSSL on PATH.
// Starts a separate, temporary Next app using the actual route sources and a local OAuth issuer fixture.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Next's webpack entrypoint paths must be relative to a directory on the same drive as its modules.
const tempRoot = parse(tmpdir()).root.toLowerCase() === parse(repository).root.toLowerCase()
    ? resolve(tmpdir()) : dirname(repository);
const fixture = await mkdtemp(join(tempRoot, 'strudel-next-plugin-'));
const host = '127.0.0.1';
const canonicalOrigin = 'https://studio.example.test';
const endpoint = '/api/strudel-plugin/mcp';
const metadataPath = '/.well-known/oauth-protected-resource' + endpoint;
const directoryChallenge = 'fixture-public-domain-proof';
const clients = [];
let next, issuer, modulesLinked = false;

async function copy(relative) {
    const to = join(fixture, relative);
    await mkdir(dirname(to), { recursive: true });
    await cp(join(repository, relative), to, { recursive: true });
}

try {
    for (const relative of ['src/lib', 'src/types', 'src/agents', 'src/app/api/strudel-plugin',
        'src/app/api/studio/v1', 'src/app/.well-known', 'tsconfig.json', 'package.json']) await copy(relative);
    await symlink(join(repository, 'node_modules'), join(fixture, 'node_modules'), 'junction');
    modulesLinked = true;
    await writeFile(join(fixture, 'src/app/layout.tsx'),
        'export default function Layout({children}) {return <html><body>{children}</body></html>}');

    const cert = join(fixture, 'fixture-ca.crt');
    const key = join(fixture, 'fixture-ca.key');
    const certConfig = join(fixture, 'openssl.cnf');
    await writeFile(certConfig, '[req]\ndistinguished_name=dn\n[dn]\n');
    execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
        '-config', certConfig, '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
        '-keyout', key, '-out', cert], { stdio: 'ignore', windowsHide: true });
    const signing = await generateKeyPair('ES256');
    const jwk = { ...await exportJWK(signing.publicKey), alg: 'ES256', kid: 'fixture' };
    issuer = createServer({ cert: await readFile(cert), key: await readFile(key) }, (req, res) => {
        if (req.url !== '/jwks') { res.writeHead(404).end(); return; }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ keys: [jwk] }));
    });
    issuer.listen(0, host);
    await once(issuer, 'listening');
    const authority = 'https://' + host + ':' + issuer.address().port;
    // An isolated project and clean environment keep repository .env files and real OAuth credentials out of the fixture.
    const env = Object.fromEntries(Object.entries(process.env)
        .filter(([k]) => /^(path|systemroot|comspec|home|userprofile|temp|tmp|localappdata|appdata)$/i.test(k)));
    Object.assign(env, {
        NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', NODE_EXTRA_CA_CERTS: cert,
        STRUDEL_PLUGIN_ORIGIN: canonicalOrigin, STRUDEL_PLUGIN_OAUTH_ISSUER: authority,
        STRUDEL_PLUGIN_OAUTH_JWKS_URL: authority + '/jwks',
        STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'),
        STRUDEL_PLUGIN_DOMAIN_CHALLENGE: directoryChallenge,
        AETHER_HOSTED_PAIRING: '1', AETHER_HOSTED_PAIRING_STORE_PATH: join(fixture, 'pairing.json'),
    });
    const launcher = join(fixture, 'serve.cjs');
    await writeFile(launcher, `
        const http = require('node:http');
        const app = require('next')({ dev: true, webpack: true, dir: __dirname, hostname: '127.0.0.1' });
        const server = http.createServer(app.getRequestHandler());
        app.prepare().then(() => server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            process.env.AETHER_HOSTED_PAIRING_ORIGINS = 'http://127.0.0.1:' + port;
            process.send({ port });
        })).catch(error => { console.error(error.message); process.exit(1) });
    `);
    next = spawn(process.execPath, [launcher], { cwd: fixture, env, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let logs = '';
    for (const stream of [next.stdout, next.stderr]) {
        stream.on('data', data => { logs = (logs + data).slice(-8000); });
    }
    const started = await Promise.race([
        once(next, 'message', { signal: AbortSignal.timeout(90_000) }).then(([message]) => message),
        once(next, 'exit').then(([code]) => { throw new Error('Next exited during startup: ' + code + '\n' + logs); }),
    ]);
    const origin = 'http://' + host + ':' + started.port;
    const url = new URL(endpoint, origin);
    async function fetchApp(path, options = {}) {
        const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(60_000), ...options });
        if (response.status >= 500) throw new Error(path + ' failed: ' + response.status + '\n' + logs);
        return response;
    }
    const meta = await fetchApp(metadataPath);
    assert.equal(meta.status, 200);
    assert.equal((await meta.json()).resource, canonicalOrigin + endpoint);
    assert.equal(await (await fetchApp('/.well-known/openai-apps-challenge')).text(), directoryChallenge);
    const anonymous = await fetchApp(endpoint, { method: 'POST' });
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate'), /resource_metadata=.*oauth-protected-resource/);

    async function connect(sub) {
        const token = await new SignJWT({ scope: 'studio:control' })
            .setProtectedHeader({ alg: 'ES256', kid: 'fixture' }).setSubject(sub).setIssuer(authority)
            .setAudience(canonicalOrigin + endpoint).setExpirationTime('5m').sign(signing.privateKey);
        const client = new Client({ name: 'strudel-http-smoke', version: '1.0.0' });
        clients.push(client);
        await client.connect(new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { Authorization: 'Bearer ' + token } },
        }));
        return client;
    }
    const alice = await connect('fixture-alice');
    const bob = await connect('fixture-bob');
    const tools = (await alice.listTools()).tools;
    assert.deepEqual(tools.map(tool => tool.name).sort(),
        ['edit_status', 'edit_tracks', 'mix_tracks', 'pair_studio', 'read_studio']);
    const fx = { lpf: 0, reverb: 0, delay: 0, distortion: 0, speed: 0.5, pitch: 0.5 };
    const tracks = { drums: 's("bd")', bass: 'note("c2")', melody: '', voice: '', fx: '' };
    const mixer = { revision: 0, bpm: 95, tracks: Object.fromEntries(Object.keys(tracks)
        .map(id => [id, { gain: 1, muted: false, solo: false, fx }])) };
    const snapshot = { revision: 0, tracks, mixer };
    async function owner(path, body, token) {
        const res = await fetchApp('/api/studio/v1/' + path, {
            method: 'POST', headers: { Origin: origin, 'content-type': 'application/json',
                ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body),
        });
        assert.equal(res.ok, true, 'Owner HTTP status ' + res.status);
        return (await res.json()).result;
    }
    const call = (client, name, args) => client.callTool({ name, arguments: args });
    const pair = await call(alice, 'pair_studio', {});
    assert.equal(pair.isError, false);
    const { studio, connectionRequest, studioUrl } = pair.structuredContent;
    assert.equal(new URL(studioUrl).origin, canonicalOrigin);
    assert.equal(new URL(studioUrl).searchParams.get('studioRequest'), connectionRequest);
    assert.equal((await call(alice, 'read_studio', { studio })).isError, true);
    const grant = await owner('pair/start', { projectId: 'fixture-project', snapshot, scopes: ['read', 'draft', 'control'] });
    const approval = { connectionRequest, sessionId: grant.sessionId, ownerToken: grant.ownerToken };
    const approve = browserOrigin => fetchApp('/api/strudel-plugin/approve', {
        method: 'POST', headers: { Origin: browserOrigin, 'content-type': 'application/json' },
        body: JSON.stringify(approval),
    });
    assert.equal((await approve('https://unrelated.example.test')).status, 403);
    assert.equal((await approve(origin)).status, 200);
    const read = await call(alice, 'read_studio', { studio });
    assert.deepEqual(read.structuredContent.tracks, tracks);
    assert.equal((await call(bob, 'read_studio', { studio })).isError, true);
    const requestId = 'fixture-pattern';
    const source = 's("bd hh")';
    const edit = { studio, requestId, baseRevision: 0, edits: [{ trackId: 'drums', source }] };
    assert.equal((await call(alice, 'edit_tracks', edit)).structuredContent.status, 'pending');
    const sync = body => owner('owner/' + grant.sessionId + '/sync', body, grant.ownerToken);
    const delivered = await sync({ snapshot });
    assert.equal(delivered.direct, true);
    assert.equal(delivered.pending.requestId, requestId);
    snapshot.revision = 1;
    snapshot.tracks.drums = source;
    await sync({ snapshot, ack: { requestId, status: 'applied' } });
    const receipt = (await call(alice, 'edit_status', { studio, requestId })).structuredContent;
    assert.equal(receipt.status, 'applied');
    const mix = { studio, requestId: 'fixture-mute', baseRevision: 0,
        operations: [{ type: 'set_mute', trackId: 'drums', muted: true }] };
    assert.equal((await call(alice, 'mix_tracks', mix)).structuredContent.status, 'pending');
    assert.equal((await sync({ snapshot })).pending.requestId, mix.requestId);
    snapshot.mixer.tracks.drums.muted = true;
    snapshot.mixer.revision = 1;
    await sync({ snapshot, ack: { requestId: mix.requestId, status: 'applied' } });
    const final = (await call(alice, 'read_studio', { studio })).structuredContent;
    assert.equal(final.mixer.tracks.drums.muted, true);
    assert.equal(final.mixer.tracks.bass.muted, false);
    assert.deepEqual(final.tracks, tracks);
    await owner('owner/' + grant.sessionId + '/revoke', {}, grant.ownerToken);
    assert.equal((await call(alice, 'read_studio', { studio })).isError, true);
    console.log('PASS: Next routes, domain challenge, OAuth metadata and token verification, SDK negotiation, five tools, browser-only approval, pending access, track and mixer acknowledgements, user isolation and revocation.');
} finally {
    await Promise.allSettled(clients.map(client => client.close()));
    if (next && next.exitCode === null && next.signalCode === null) {
        const exited = once(next, 'exit');
        next.kill();
        await exited;
    }
    if (issuer) {
        issuer.closeAllConnections();
        await new Promise(resolveClose => issuer.close(resolveClose));
    }
    if (modulesLinked) await unlink(join(fixture, 'node_modules'));
    if (dirname(fixture) !== tempRoot || !basename(fixture).startsWith('strudel-next-plugin-')) {
        throw new Error('Unexpected fixture path');
    }
    await rm(fixture, { force: true, recursive: true, maxRetries: 3 });
}
