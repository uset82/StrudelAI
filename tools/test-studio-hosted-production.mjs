import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const host = '127.0.0.1';

before(async () => {
    await access('.next/BUILD_ID').catch(() => assert.fail('Run npm run build before the production smoke test.'));
});

async function getLocalPort() {
    const listener = createServer();
    listener.listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
    return port;
}

async function waitForCapabilities(origin, child) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        assert.ok(child.exitCode === null && child.signalCode === null, 'Next exited before serving requests.');
        try {
            return await fetch(`${origin}/api/studio/capabilities`, {
                redirect: 'error',
                signal: AbortSignal.timeout(750),
            });
        } catch {
            await delay(200);
        }
    }
    assert.fail('Next did not serve capabilities on loopback before the timeout.');
}

for (const scenario of [
    { flag: '0', pairing: 'disabled', status: 404, code: 'not_found' },
    { flag: '1', pairing: 'enabled', status: 503, code: 'storage_unavailable' },
]) {
    test(`production hosted pairing ${scenario.pairing} without a DB URL returns ${scenario.status} ${scenario.code}`, async () => {
        const port = await getLocalPort();
        const origin = `http://${host}:${port}`;
        const child = spawn(process.execPath, [
            require.resolve('next/dist/bin/next'), 'start', '--hostname', host, '--port', String(port),
        ], {
            env: {
                ...process.env,
                NODE_ENV: 'production',
                AETHER_HOSTED_PAIRING: scenario.flag,
                AETHER_HOSTED_PAIRING_ORIGINS: origin,
                // Next must not fill these from an env file. The route trims blanks to missing.
                AETHER_HOSTED_PAIRING_DATABASE_URL: ' ',
                NETLIFY_DATABASE_URL: ' ',
            },
            stdio: 'ignore',
            windowsHide: true,
        });
        child.once('error', () => {});
        const closed = new Promise((resolve) => child.once('close', resolve));
        try {
            assert.ok(child.pid, 'Could not start Next on loopback.');
            const capabilities = await waitForCapabilities(origin, child);
            assert.equal(capabilities.status, 200);
            assert.equal((await capabilities.json()).hostedPairing === scenario.pairing, true,
                'The capability flag was not reflected in discovery.');
            assert.match(capabilities.headers.get('cache-control') ?? '', /\bno-store\b/);

            const response = await fetch(`${origin}/api/studio/v1/pair/start`, {
                method: 'POST',
                headers: { Origin: origin, 'Content-Type': 'application/json' },
                body: '{}',
                redirect: 'error',
                signal: AbortSignal.timeout(5_000),
            });
            assert.equal(response.status, scenario.status);
            const result = await response.json();
            assert.equal(result.ok === false && result.error?.code === scenario.code, true,
                `Expected the ${scenario.code} error envelope.`);
            assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/);
        } finally {
            if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGKILL');
            await closed;
        }
    });
}

test('PGlite is test-only and is absent from production dependency traces and output', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
    const name = '@electric-sql/pglite';
    assert.ok(pkg.devDependencies?.[name]);
    assert.equal(pkg.dependencies?.[name], undefined);
    assert.equal(lock.packages?.[`node_modules/${name}`]?.dev, true);

    const server = '.next/server';
    const browser = '.next/static';
    const testArtifact = /@electric-sql[\\/]pglite|(?:pglite|initdb|postgresql)\.wasm/i;
    const serverFiles = await readdir(server, { recursive: true });
    const traces = serverFiles.filter((path) => path.endsWith('.nft.json'));
    assert.ok(traces.length > 0, 'No production server dependency traces found.');
    for (const path of traces) {
        const { files } = JSON.parse(await readFile(join(server, path), 'utf8'));
        assert.ok(Array.isArray(files), `Dependency trace has no file list: ${path}`);
        assert.ok(files.every((file) => !testArtifact.test(file)), `Found PGlite in the trace for ${path}`);
    }
    for (const [root, paths] of [[server, serverFiles], [browser, await readdir(browser, { recursive: true })]]) {
        for (const path of paths) {
            assert.doesNotMatch(path, testArtifact);
            if (!/\.(?:js|mjs|cjs)$/.test(path)) continue;
            assert.ok(!testArtifact.test(await readFile(join(root, path), 'utf8')), `Found PGlite in ${path}`);
        }
    }
});
