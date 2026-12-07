// Run with Node 22+ against an already-built Vinext Sites project.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { verifyPublicSignIn } from './verify-production-sign-in.mjs';

const [projectPath] = process.argv.slice(2);
if (!projectPath) throw new Error('Usage: node test-sites-worker.mjs <built-sites-project-directory>');
const project = resolve(projectPath);
const dist = join(project, 'dist', 'server');
const config = JSON.parse(await readFile(join(dist, 'wrangler.json'), 'utf8'));
const { Miniflare } = createRequire(join(project, 'package.json'))('miniflare');
const entry = resolve(dist, config.main);
const files = await readdir(dist, { recursive: true, withFileTypes: true });
const modules = [];
// Miniflare treats the first module as the worker entry. Vinext also emits
// lazy server chunks that must be available to workerd by their original paths.
for (const file of files) {
    if (!file.isFile() || !/\.m?js$/.test(file.name)) continue;
    const path = join(file.parentPath, file.name);
    const workerModule = { type: 'ESModule', path, contents: await readFile(path, 'utf8') };
    if (path === entry) modules.unshift(workerModule);
    else modules.push(workerModule);
}
assert.equal(modules[0]?.path, entry, 'Missing configured worker entry');

const settings = JSON.parse(await readFile(new URL('./production-pairing.settings.json', import.meta.url), 'utf8'));
const production = Object.fromEntries(settings.set_values.map(({ key, value }) => [key, value]));
const origin = production.STRUDEL_PLUGIN_ORIGIN;
const challenge = 'local-worker-domain-challenge';
const mf = new Miniflare({
    modules,
    modulesRoot: dist,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    bindings: {
        ...production,
        // These fixtures exercise the separate Site gateway and domain proof locally.
        STRUDEL_PLUGIN_DOMAIN_CHALLENGE: challenge,
        STRUDEL_PLUGIN_SITES_GATEWAY: '1',
    },
    outboundService: () => new Response('External network disabled in the worker smoke test', { status: 503 }),
});

async function check(path, status, options) {
    const res = await mf.dispatchFetch(origin + path, options);
    assert.equal(res.status, status, (options?.method ?? 'GET') + ' ' + path);
    return res;
}
function post(payload, headers = {}) {
    return { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) };
}

try {
    const proof = await check('/.well-known/openai-apps-challenge', 200);
    assert.equal(await proof.text(), challenge);
    const head = await check('/.well-known/openai-apps-challenge', 200, { method: 'HEAD' });
    assert.equal(await head.text(), '');
    await check('/.well-known/openai-apps-challenge', 405, post({}));
    await verifyPublicSignIn({
        origin, issuer: production.STRUDEL_PLUGIN_OAUTH_ISSUER,
        request: (path, options) => mf.dispatchFetch(origin + path, options),
    });

    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const site = await check('/mcp', 200, post(list, { 'oai-authenticated-user-id': 'local-fixture' }));
    const result = await site.json();
    assert.deepEqual(result.result.tools.map(tool => tool.name).sort(),
        ['control_decks', 'edit_status', 'edit_tracks', 'mix_tracks', 'pair_studio', 'read_studio']);
    await check('/mcp', 401, post(list));

    const approve = '/api/strudel-plugin/approve';
    await check(approve, 403, post({}));
    await check(approve, 403, post({}, { Origin: 'https://unrelated.example.test' }));
    const invalid = await check(approve, 400, post({}, { Origin: origin }));
    assert.equal((await invalid.json()).error.code, 'invalid_input');
    console.log('PASS: built Sites worker serves domain and OAuth discovery, all six authenticated tools, and browser approval with origin and payload checks.');
} finally {
    await mf.dispose();
}
