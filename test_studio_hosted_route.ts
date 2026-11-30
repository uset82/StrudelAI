import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as routeModule from './src/app/api/studio/v1/[...path]/route';
import {
    createHostedPairingNextRoute,
    FileHostedPairingStore,
    HOSTED_PAIRING_DEV_STORE_PATH_ENV,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    NETLIFY_CLIENT_IP_HEADER,
    resetDefaultHostedPairingNextRoute,
    STUDIO_HOSTED_API_PREFIX,
    type HostedDraftReceipt,
    type HostedPairingSnapshot,
    type HostedRedeemResult,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PREFIX = STUDIO_HOSTED_API_PREFIX;
const LOCAL_ORIGIN = 'http://localhost:3000';
const PROD_ORIGIN = 'https://strudelai.netlify.app';
const TEST_RATE_KEY_SECRET = 'test-only-rate-key-secret-do-not-use-in-prod-012345';

const SNAPSHOT_REV3: HostedPairingSnapshot = {
    revision: 3,
    tracks: {
        drums: 's("bd sd bd sd")',
        bass: 'note("e2 e2 g2 a2").s("triangle")',
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    },
};

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'strudel-hosted-route-'));
    try {
        return await run(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function withEnvOverrides<T>(overrides: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(overrides)) {
        previous.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    resetDefaultHostedPairingNextRoute();
    try {
        return await run();
    } finally {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        resetDefaultHostedPairingNextRoute();
    }
}

test('Next.js /api/studio/v1 route exports nodejs runtime and returns 404 without creating a store when flag is off', async () => {
    assert.equal(routeModule.runtime, 'nodejs');
    assert.equal(routeModule.dynamic, 'force-dynamic');

    await withTempDir(async (dir) => {
        const untouchedStorePath = join(dir, 'must-not-be-created.json');
        let durableFactoryCalls = 0;

        // 1. Default route exports with flag unset or non-"1" return 404 not_found and touch no files.
        for (const flagValue of [undefined, '', '0', 'true']) {
            await withEnvOverrides(
                {
                    [HOSTED_PAIRING_ENABLED_ENV]: flagValue,
                    [HOSTED_PAIRING_ORIGINS_ENV]: LOCAL_ORIGIN,
                    [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: untouchedStorePath,
                    NODE_ENV: 'development',
                },
                async () => {
                    const getRes = await routeModule.GET(
                        new Request(`http://127.0.0.1:3000${PREFIX}/sessions/00000000-0000-4000-8000-000000000000/project`),
                    );
                    assert.equal(getRes.status, 404);
                    assert.equal(getRes.headers.get('cache-control'), 'no-store');
                    assert.equal(getRes.headers.get('access-control-allow-origin'), null);
                    assert.equal((await getRes.json()).error.code, 'not_found');

                    const postRes = await routeModule.POST(
                        new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, {
                            method: 'POST',
                            headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
                            body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
                        }),
                    );
                    assert.equal(postRes.status, 404);
                    assert.equal((await postRes.json()).error.code, 'not_found');

                    const optRes = await routeModule.OPTIONS(
                        new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, {
                            method: 'OPTIONS',
                            headers: { Origin: LOCAL_ORIGIN, 'Access-Control-Request-Method': 'POST' },
                        }),
                    );
                    assert.equal(optRes.status, 404);
                    assert.equal(optRes.headers.get('access-control-allow-origin'), null);

                    const headRes = await routeModule.HEAD(
                        new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, { method: 'HEAD' }),
                    );
                    assert.equal(headRes.status, 404);
                    assert.equal(await headRes.text(), '');
                },
            );
        }

        // 2. Factory also guarantees createDurableStore is never invoked when flag is off.
        const route = createHostedPairingNextRoute({
            getEnv: () => ({ NODE_ENV: 'development' }),
            createDurableStore: () => {
                durableFactoryCalls += 1;
                return new FileHostedPairingStore({ filePath: untouchedStorePath });
            },
        });
        const res = await route.handleRequest(
            new Request(`http://127.0.0.1:3000${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'AAAAAAAAAAAAAAAAAAAAAAAA' }),
            }),
        );
        assert.equal(res.status, 404);
        assert.equal(durableFactoryCalls, 0);
        await assert.rejects(() => stat(untouchedStorePath), 'Disabled route must never create a store file.');
    });
});

test('Next.js /api/studio/v1 route reads origins strictly from AETHER_HOSTED_PAIRING_ORIGINS and ignores NEXT_PUBLIC_*', async () => {
    await withTempDir(async (dir) => {
        const untouchedStorePath = join(dir, 'must-not-exist.json');

        // Setting NEXT_PUBLIC_* without AETHER_HOSTED_PAIRING_ORIGINS must fail closed.
        const onlyPublic = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'development',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                NEXT_PUBLIC_AETHER_HOSTED_PAIRING_ORIGINS: LOCAL_ORIGIN,
                NEXT_PUBLIC_AETHER_QA_HOSTED_PAIRING_ORIGIN: LOCAL_ORIGIN,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: untouchedStorePath,
            }),
        });
        const resMissing = await onlyPublic.handleRequest(
            new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, {
                method: 'POST',
                headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
                body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(resMissing.status, 503);
        assert.equal((await resMissing.json()).error.code, 'invalid_configuration');
        await assert.rejects(() => stat(untouchedStorePath));

        // Wildcard or non-loopback plain HTTP origins are rejected without creating a store.
        for (const badOrigins of ['*', 'http://strudelai.netlify.app', 'https://strudelai.netlify.app/path']) {
            const badRoute = createHostedPairingNextRoute({
                getEnv: () => ({
                    NODE_ENV: 'development',
                    [HOSTED_PAIRING_ENABLED_ENV]: '1',
                    [HOSTED_PAIRING_ORIGINS_ENV]: badOrigins,
                    [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: untouchedStorePath,
                }),
            });
            const badRes = await badRoute.handleRequest(
                new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, {
                    method: 'POST',
                    headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
                }),
            );
            assert.equal(badRes.status, 503);
            assert.equal((await badRes.json()).error.code, 'invalid_configuration');
        }
        await assert.rejects(() => stat(untouchedStorePath));
    });
});

test('Next.js /api/studio/v1 route fails closed with 503 storage_unavailable in production or serverless without durable store', async () => {
    await withTempDir(async (dir) => {
        const forbiddenFile = join(dir, 'never-in-serverless.json');
        const envs: NodeJS.ProcessEnv[] = [
            {
                NODE_ENV: 'production',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: forbiddenFile,
            },
            {
                NODE_ENV: 'development',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: forbiddenFile,
            },
            {
                NODE_ENV: 'development',
                AWS_LAMBDA_FUNCTION_NAME: 'studio-api',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: forbiddenFile,
            },
            {
                NODE_ENV: 'development',
                CONTEXT: 'deploy-preview',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: forbiddenFile,
            },
        ];

        for (const env of envs) {
            const route = createHostedPairingNextRoute({ getEnv: () => env });
            const res = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                    method: 'POST',
                    headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
                }),
            );
            assert.equal(res.status, 503);
            assert.equal(res.headers.get('cache-control'), 'no-store');
            assert.equal((await res.json()).error.code, 'storage_unavailable');
        }

        // Also check when createDurableStore is provided but returns null (unconfigured backend).
        const nullDurable = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_KEY_SECRET,
            }),
            createDurableStore: () => null,
        });
        const nullRes = await nullDurable.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                method: 'POST',
                headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json' },
                body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(nullRes.status, 503);
        assert.equal((await nullRes.json()).error.code, 'storage_unavailable');
        await assert.rejects(() => stat(forbiddenFile), 'Must never create local/temp store files in serverless/production.');
    });
});

test('Next.js /api/studio/v1 route delegates full pairing workflow locally when enabled, and works in production when a durable store is injected', async () => {
    await withTempDir(async (dir) => {
        const devStorePath = join(dir, 'local-dev-store.json');

        // 1. Local development flow directly via src/app/api/studio/v1/[...path]/route.ts exports.
        await withEnvOverrides(
            {
                NODE_ENV: 'development',
                NETLIFY: undefined,
                AWS_LAMBDA_FUNCTION_NAME: undefined,
                LAMBDA_TASK_ROOT: undefined,
                AWS_EXECUTION_ENV: undefined,
                VERCEL: undefined,
                CF_PAGES: undefined,
                CONTEXT: undefined,
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: `${LOCAL_ORIGIN}, http://127.0.0.1:3000`,
                [HOSTED_PAIRING_DEV_STORE_PATH_ENV]: devStorePath,
            },
            async () => {
                const startRes = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/pair/start`, {
                        method: 'POST',
                        headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ projectId: 'next-route-dev', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 }),
                    }),
                );
                assert.equal(startRes.status, 200);
                const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

                const redeemRes = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/pair/redeem`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ code: owner.code }),
                    }),
                );
                assert.equal(redeemRes.status, 200);
                const client = ((await redeemRes.json()) as { ok: true; result: HostedRedeemResult }).result;

                const projectRes = await routeModule.GET(
                    new Request(`http://127.0.0.1:3000${PREFIX}/sessions/${client.sessionId}/project`, {
                        headers: { Authorization: `Bearer ${client.token}` },
                    }),
                );
                assert.equal(projectRes.status, 200);
                assert.deepEqual(await projectRes.json(), { ok: true, result: SNAPSHOT_REV3 });

                const draft = {
                    requestId: 'bass-01',
                    trackId: 'bass',
                    baseRevision: 3,
                    source: 'note("e2 g2").s("triangle")',
                };
                const submitRes = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/sessions/${client.sessionId}/drafts`, {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify(draft),
                    }),
                );
                assert.equal(submitRes.status, 200);
                const receipt = ((await submitRes.json()) as { ok: true; result: HostedDraftReceipt }).result;
                assert.equal(receipt.status, 'pending');

                const syncDeliver = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: {
                            Origin: LOCAL_ORIGIN,
                            Authorization: `Bearer ${owner.ownerToken}`,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
                    }),
                );
                assert.equal(
                    ((await syncDeliver.json()) as { ok: true; result: HostedSyncResult }).result.pending?.requestId,
                    'bass-01',
                );

                const syncAck = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/owner/${owner.sessionId}/sync`, {
                        method: 'POST',
                        headers: {
                            Origin: LOCAL_ORIGIN,
                            Authorization: `Bearer ${owner.ownerToken}`,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify({ snapshot: SNAPSHOT_REV3, ack: { requestId: 'bass-01', status: 'staged' } }),
                    }),
                );
                assert.equal(syncAck.status, 200);

                const statusRes = await routeModule.GET(
                    new Request(`http://127.0.0.1:3000${PREFIX}/sessions/${client.sessionId}/requests/bass-01`, {
                        headers: { Authorization: `Bearer ${client.token}` },
                    }),
                );
                const statusBody = (await statusRes.json()) as { ok: true; result: HostedDraftReceipt };
                assert.equal(statusBody.result.status, 'staged');
                assert.equal('baseRevision' in statusBody.result, false);
                assert.equal('applied' in statusBody.result, false);

                const revokeRes = await routeModule.POST(
                    new Request(`http://127.0.0.1:3000${PREFIX}/owner/${owner.sessionId}/revoke`, {
                        method: 'POST',
                        headers: {
                            Origin: LOCAL_ORIGIN,
                            Authorization: `Bearer ${owner.ownerToken}`,
                            'Content-Type': 'application/json',
                        },
                        body: '{}',
                    }),
                );
                assert.equal(revokeRes.status, 200);

                const afterRevoke = await routeModule.GET(
                    new Request(`http://127.0.0.1:3000${PREFIX}/sessions/${client.sessionId}/project`, {
                        headers: { Authorization: `Bearer ${client.token}` },
                    }),
                );
                assert.equal(afterRevoke.status, 401);
            },
        );

        // 2. Production/Netlify with an injected durable store initializes lazily once and honors HTTPS proxy proto.
        const durablePath = join(dir, 'injected-durable.json');
        let factoryCount = 0;
        const prodRoute = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_KEY_SECRET,
            }),
            createDurableStore: () => {
                factoryCount += 1;
                return new FileHostedPairingStore({ filePath: durablePath });
            },
        });

        const prodStart = await prodRoute.handleRequest(
            new Request(`http://netlify-lambda.internal${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    'Content-Type': 'application/json',
                    'X-Forwarded-Proto': 'https',
                    [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.10',
                },
                body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(prodStart.status, 200);
        const prodOwner = ((await prodStart.json()) as { ok: true; result: HostedStartPairingResult }).result;

        const prodRedeem = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.11',
                },
                body: JSON.stringify({ code: prodOwner.code }),
            }),
        );
        assert.equal(prodRedeem.status, 200);
        assert.equal(factoryCount, 1, 'Durable store factory must be initialized lazily once per configuration.');
    });
});
