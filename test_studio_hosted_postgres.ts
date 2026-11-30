import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
    createHostedPairingNextRoute,
    createNeonHttpSqlExecutor,
    HOSTED_PAIRING_DATABASE_URL_ENV,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    HOSTED_STORE_CONFORMANCE_CASES,
    HostedPairingError,
    HostedPairingService,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    NETLIFY_DATABASE_URL_ENV,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    resolveHostedPairingDatabaseUrl,
    runHostedPairingMigrationCli,
    runHostedStoreConformance,
    STUDIO_HOSTED_API_PREFIX,
    type HostedDraftReceipt,
    type HostedPairingSnapshot,
    type HostedRedeemResult,
    type HostedSqlExecutor,
    type HostedStartPairingResult,
    type HostedSyncResult,
} from './src/lib/studio/hosted';

const PGLITE_TWO_PROCESS_SKIP_REASON =
    'PGlite runs in-process in WASM and cannot be shared across separate OS processes; covered by interleaved in-process Promise.all races here and by two-process tests on FileHostedPairingStore.';

const PROD_ORIGIN = 'https://strudelai.netlify.app';
const PREFIX = STUDIO_HOSTED_API_PREFIX;
const TEST_RATE_KEY_SECRET = 'test-only-pg-rate-key-secret-do-not-use-in-prod-9876';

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

const SNAPSHOT_REV4: HostedPairingSnapshot = {
    revision: 4,
    tracks: {
        drums: 's("bd sd bd sd")',
        bass: 'expr:note("e2 g2").s("triangle")',
        melody: 'note("e4 g4 b4").s("sine")',
        voice: '',
        fx: '',
    },
};

async function createMigratedPGlite(): Promise<PGlite> {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    return pg;
}

/**
 * Wrap a real PGlite instance with a barrier hook right after matching SELECT queries
 * so concurrent `Promise.all` callers deterministically observe the exact same pre-mutation
 * row version before executing their real PostgreSQL conditional UPDATEs.
 */
function withSelectBarrier(
    pg: PGlite,
    pattern: RegExp,
    expectedWaiters: number,
): { sql: HostedSqlExecutor; reset: () => void } {
    let seen = 0;
    let release!: () => void;
    let gate = new Promise<void>((resolve) => {
        release = resolve;
    });

    const sql: HostedSqlExecutor = {
        async query<Row = Record<string, unknown>>(text: string, params?: unknown[]) {
            const res = await pg.query<Row>(text, params);
            if (pattern.test(text) && seen < expectedWaiters) {
                seen += 1;
                if (seen === expectedWaiters) release();
                await gate;
            }
            return res;
        },
    };

    const reset = () => {
        seen = 0;
        gate = new Promise<void>((resolve) => {
            release = resolve;
        });
    };

    return { sql, reset };
}

test('PostgresHostedPairingStore passes full runHostedStoreConformance against real PGlite (WASM Postgres)', async () => {
    const report = await runHostedStoreConformance(
        async () => {
            const pg = await createMigratedPGlite();
            return {
                openStore: () => new PostgresHostedPairingStore({ sql: pg }),
                corruptStorage: async ({ sessionId, mode }) => {
                    if (mode === 'malformed_json') {
                        await pg.query('UPDATE hosted_pairing_sessions SET data = $1 WHERE session_id = $2', [
                            '{"schemaVersion":1,broken',
                            sessionId,
                        ]);
                    } else {
                        await pg.query('UPDATE hosted_pairing_sessions SET data = $1 WHERE session_id = $2', [
                            JSON.stringify({ schemaVersion: 1, broken: true }),
                            sessionId,
                        ]);
                    }
                },
                cleanup: async () => {
                    await pg.close();
                },
            };
        },
        {
            requireCorruptionCheck: true,
            skipTwoProcessRaceReason: PGLITE_TWO_PROCESS_SKIP_REASON,
        },
    );

    assert.equal(report.ok, true);
    assert.deepEqual(
        report.cases.map((entry) => entry.id),
        [...HOSTED_STORE_CONFORMANCE_CASES],
    );
    const redeemCase = report.cases.find((entry) => entry.id === 'concurrent_redeem_single_winner');
    assert.equal(redeemCase?.skipped, true);
    assert.equal(redeemCase?.skipReason, PGLITE_TWO_PROCESS_SKIP_REASON);

    // Also confirm version-column mismatch fails closed with 500 store_corrupt on real PGlite.
    const pg = await createMigratedPGlite();
    try {
        const store = new PostgresHostedPairingStore({ sql: pg });
        const service = new HostedPairingService({ store });
        const owner = await service.startPairing(PROD_ORIGIN, { scopes: ['read'], snapshot: SNAPSHOT_REV3 });
        await pg.query('UPDATE hosted_pairing_sessions SET version = version + 10 WHERE session_id = $1', [
            owner.sessionId,
        ]);
        await assert.rejects(
            () => store.getSession(owner.sessionId),
            (err) => err instanceof HostedPairingError && err.code === 'store_corrupt' && err.status === 500,
        );
    } finally {
        await pg.close();
    }
});

test('two-process concurrent redeem against PGlite', { skip: PGLITE_TWO_PROCESS_SKIP_REASON }, () => {
    // Intentionally skipped: PGlite is an in-process WASM database.
});

test('interleaved in-process Promise.all races on real PGlite: single-use redeem, CAS updateSession, and strict maxActiveSessions capacity', async () => {
    const pg = await createMigratedPGlite();
    try {
        // 1. Interleaved single-use code redeem: 8 concurrent callers all read version 1 before any UPDATE runs.
        const redeemBarrier = withSelectBarrier(pg, /WHERE pair_code_hash = \$1/i, 8);
        const redeemStore = new PostgresHostedPairingStore({ sql: redeemBarrier.sql });
        const redeemService = new HostedPairingService({ store: redeemStore });
        const owner = await redeemService.startPairing(PROD_ORIGIN, {
            projectId: 'pglite-redeem-race',
            scopes: ['read', 'draft'],
            snapshot: SNAPSHOT_REV3,
        });

        // Verify plaintext secrets are NEVER stored in PostgreSQL rows.
        const rawBeforeRedeem = await pg.query<{ data: string }>(
            'SELECT data FROM hosted_pairing_sessions WHERE session_id = $1',
            [owner.sessionId],
        );
        assert.equal(rawBeforeRedeem.rows[0].data.includes(owner.ownerToken), false);
        assert.equal(rawBeforeRedeem.rows[0].data.includes(owner.code), false);

        const redeemOutcomes = await Promise.allSettled(
            Array.from({ length: 8 }, () => redeemService.redeemPairing({ code: owner.code })),
        );
        const winners = redeemOutcomes.filter(
            (item): item is PromiseFulfilledResult<HostedRedeemResult> => item.status === 'fulfilled',
        );
        const losers = redeemOutcomes.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
        assert.equal(winners.length, 1, 'Strictly one concurrent redeem must win on real Postgres.');
        assert.equal(losers.length, 7);
        for (const loser of losers) {
            assert.ok(loser.reason instanceof HostedPairingError && loser.reason.code === 'invalid_pair_code');
        }
        const client = winners[0].value;

        const rawAfterRedeem = await pg.query<{ data: string; pair_code_hash: string | null }>(
            'SELECT data, pair_code_hash FROM hosted_pairing_sessions WHERE session_id = $1',
            [owner.sessionId],
        );
        assert.equal(rawAfterRedeem.rows[0].pair_code_hash, null);
        assert.equal(rawAfterRedeem.rows[0].data.includes(client.token), false);

        // 2. Interleaved CAS updateSession: 4 identical draft retries + 1 conflicting draft + 1 browser revision bump.
        const casBarrier = withSelectBarrier(pg, /WHERE session_id = \$1/i, 6);
        const casStore = new PostgresHostedPairingStore({ sql: casBarrier.sql, maxCasRetries: 16 });
        const casService = new HostedPairingService({ store: casStore });
        const bassDraft = {
            requestId: 'bass-01',
            trackId: 'bass' as const,
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };

        const [retry1, retry2, retry3, retry4, conflicting, syncRev4] = await Promise.allSettled([
            casService.submitDraft(owner.sessionId, client.token, bassDraft),
            casService.submitDraft(owner.sessionId, client.token, bassDraft),
            casService.submitDraft(owner.sessionId, client.token, bassDraft),
            casService.submitDraft(owner.sessionId, client.token, bassDraft),
            casService.submitDraft(owner.sessionId, client.token, { ...bassDraft, source: 'note("e2 b2").s("triangle")' }),
            casService.syncBrowser(owner.sessionId, PROD_ORIGIN, owner.ownerToken, { snapshot: SNAPSHOT_REV4 }),
        ]);

        assert.equal(syncRev4.status, 'fulfilled');
        assert.equal((await casService.getProject(owner.sessionId, client.token)).revision, 4);

        const storedAfterCas = await new PostgresHostedPairingStore({ sql: pg }).getSession(owner.sessionId);
        assert.ok(storedAfterCas);
        const requestKeys = Object.keys(storedAfterCas.requests);
        assert.ok(requestKeys.length <= 1, 'Interleaved retries must never create duplicate requests.');

        // Depending on whether syncRev4 or bass-01 won the first CAS slot:
        if (requestKeys.length === 1) {
            assert.deepEqual(requestKeys, ['bass-01']);
            assert.equal(conflicting.status, 'rejected');
            assert.ok(
                conflicting.reason instanceof HostedPairingError &&
                    ['request_conflict', 'revision_conflict'].includes(conflicting.reason.code),
            );
            for (const retry of [retry1, retry2, retry3, retry4]) {
                if (retry.status === 'fulfilled') {
                    assert.equal(retry.value.requestId, 'bass-01');
                }
            }
        } else {
            // syncRev4 landed first -> all baseRevision: 3 drafts must have failed with 409 revision_conflict.
            for (const attempt of [retry1, retry2, retry3, retry4, conflicting]) {
                assert.equal(attempt.status, 'rejected');
                assert.ok(attempt.reason instanceof HostedPairingError && attempt.reason.code === 'revision_conflict');
            }
        }

        // 3. Strict concurrent maxActiveSessions capacity via unique slot_index on real PGlite.
        const capPg = await createMigratedPGlite();
        try {
            const capStore = new PostgresHostedPairingStore({ sql: capPg, maxCasRetries: 16 });
            const capService = new HostedPairingService({ store: capStore, maxActiveSessions: 3 });

            const burst = await Promise.allSettled(
                Array.from({ length: 10 }, (_, idx) =>
                    capService.startPairing(PROD_ORIGIN, {
                        projectId: `cap-${idx}`,
                        scopes: ['read'],
                        snapshot: SNAPSHOT_REV3,
                    }),
                ),
            );
            const created = burst.filter(
                (item): item is PromiseFulfilledResult<HostedStartPairingResult> => item.status === 'fulfilled',
            );
            const rejected = burst.filter((item): item is PromiseRejectedResult => item.status === 'rejected');

            assert.equal(created.length, 3, 'Strictly maxActiveSessions=3 concurrent sessions may succeed.');
            assert.equal(rejected.length, 7);
            for (const rej of rejected) {
                assert.ok(rej.reason instanceof HostedPairingError && rej.reason.code === 'capacity' && rej.reason.status === 429);
            }

            const countRow = await capPg.query<{ count: string | number }>('SELECT COUNT(*) AS count FROM hosted_pairing_sessions');
            assert.equal(Number(countRow.rows[0].count), 3);

            // Revoking one frees its slot_index so another session can be created immediately.
            await capService.revokeSession(created[0].value.sessionId, PROD_ORIGIN, created[0].value.ownerToken);
            const replacement = await capService.startPairing(PROD_ORIGIN, {
                projectId: 'cap-replacement',
                scopes: ['read'],
                snapshot: SNAPSHOT_REV3,
            });
            assert.ok(replacement.sessionId);
        } finally {
            await capPg.close();
        }
    } finally {
        await pg.close();
    }
});

test('idempotent schema migration, postgresMigrate CLI redaction/precedence, and createNeonHttpSqlExecutor adapter', async () => {
    const pg = new PGlite();
    try {
        // Running migration twice is strictly idempotent.
        await migrateHostedPairingPostgres(pg);
        await migrateHostedPairingPostgres(pg);

        const tables = await pg.query<{ table_name: string }>(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
        );
        assert.deepEqual(
            tables.rows.map((r) => r.table_name),
            ['hosted_pairing_mcp_sessions', 'hosted_pairing_rate_limits', 'hosted_pairing_sessions'],
        );

        // CLI env precedence: AETHER_HOSTED_PAIRING_DATABASE_URL > NETLIFY_DATABASE_URL, never printed.
        const fakePrimaryUrl = 'postgres://user:secret-primary@db.internal.invalid/studio';
        const fakeFallbackUrl = 'postgres://user:secret-fallback@db.internal.invalid/studio';
        assert.equal(
            resolveHostedPairingDatabaseUrl({
                [HOSTED_PAIRING_DATABASE_URL_ENV]: fakePrimaryUrl,
                [NETLIFY_DATABASE_URL_ENV]: fakeFallbackUrl,
            }),
            fakePrimaryUrl,
        );
        assert.equal(
            resolveHostedPairingDatabaseUrl({ [NETLIFY_DATABASE_URL_ENV]: fakeFallbackUrl }),
            fakeFallbackUrl,
        );
        assert.equal(resolveHostedPairingDatabaseUrl({}), undefined);

        // CLI missing URL fails cleanly without secrets.
        let out = '';
        let err = '';
        const missingExit = await runHostedPairingMigrationCli({
            env: {},
            writeStdout: (line) => {
                out += line;
            },
            writeStderr: (line) => {
                err += line;
            },
        });
        assert.equal(missingExit, 1);
        assert.equal(out, '');
        assert.match(err, /AETHER_HOSTED_PAIRING_DATABASE_URL/);

        // CLI success with injected PGlite never prints the URL.
        let seenUrl = '';
        out = '';
        err = '';
        const okExit = await runHostedPairingMigrationCli({
            env: { [HOSTED_PAIRING_DATABASE_URL_ENV]: fakePrimaryUrl },
            createSql: (url) => {
                seenUrl = url;
                return pg;
            },
            writeStdout: (line) => {
                out += line;
            },
            writeStderr: (line) => {
                err += line;
            },
        });
        assert.equal(okExit, 0);
        assert.equal(seenUrl, fakePrimaryUrl);
        assert.match(out, /completed/i);
        assert.equal(out.includes(fakePrimaryUrl), false);
        assert.equal(err.includes(fakePrimaryUrl), false);

        // CLI failure redacts driver error containing connection credentials.
        out = '';
        err = '';
        const failExit = await runHostedPairingMigrationCli({
            env: { [NETLIFY_DATABASE_URL_ENV]: fakeFallbackUrl },
            createSql: () => {
                throw new Error(`connect ECONNREFUSED ${fakeFallbackUrl}`);
            },
            writeStdout: (line) => {
                out += line;
            },
            writeStderr: (line) => {
                err += line;
            },
        });
        assert.equal(failExit, 1);
        assert.equal(err.includes('secret-fallback'), false);
        assert.equal(err.includes('db.internal.invalid'), false);
        assert.match(err, /migration failed/i);

        // createNeonHttpSqlExecutor adapts Neon-style `.query(text, params, { fullResults: true })`.
        const neonLike = {
            query: async <Row = Record<string, unknown>>(text: string, params?: unknown[]) => {
                const res = await pg.query<Row>(text, params);
                return { rows: res.rows, rowCount: res.rows.length };
            },
        };
        const adapted = createNeonHttpSqlExecutor(neonLike);
        const ping = await adapted.query<{ one: number }>('SELECT 1 AS one');
        assert.equal(ping.rows[0].one, 1);
    } finally {
        await pg.close();
    }
});

test('PostgresHostedRateLimiter enforces atomic window limits under Promise.all burst on real PGlite', async () => {
    const pg = await createMigratedPGlite();
    try {
        const limiter = new PostgresHostedRateLimiter({
            sql: pg,
            windowMs: 10_000,
            limits: { pair_redeem: 3 },
        });

        const burst = await Promise.all(
            Array.from({ length: 8 }, () => limiter.check({ key: 'client-burst', action: 'pair_redeem', now: 1_000 })),
        );
        const allowed = burst.filter((d) => d.allowed);
        const denied = burst.filter((d) => !d.allowed);
        assert.equal(allowed.length, 3);
        assert.equal(denied.length, 5);
        for (const d of denied) {
            assert.equal(d.retryAfterMs, 10_000);
        }

        // After window expires, bucket resets atomically.
        const nextWindow = await limiter.check({ key: 'client-burst', action: 'pair_redeem', now: 11_000 });
        assert.deepEqual(nextWindow, { allowed: true });

        // Prune expired removes both the per-client bucket and the global backup bucket past reset_at.
        assert.equal(await limiter.pruneExpired(25_000), 2);
    } finally {
        await pg.close();
    }
});

test('production Next.js /api/studio/v1 route with missing table returns redacted 503 storage_unavailable, and full production end-to-end flow works with migrated PGlite', async () => {
    // 1. Missing table (unmigrated real PGlite -> Postgres 42P01) returns 503 storage_unavailable without leaking details.
    const unmigratedPg = new PGlite();
    try {
        const missingTableRoute = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_KEY_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: unmigratedPg }),
            createRateLimiter: () => new PostgresHostedRateLimiter({ sql: unmigratedPg }),
        });

        const res503 = await missingTableRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.50',
                },
                body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(res503.status, 503);
        const text503 = await res503.text();
        const body503 = JSON.parse(text503) as { ok: false; error: { code: string; message: string } };
        assert.equal(body503.ok, false);
        assert.equal(body503.error.code, 'storage_unavailable');
        assert.equal(text503.includes('hosted_pairing_sessions'), false);
        assert.equal(text503.includes('42P01'), false);
    } finally {
        await unmigratedPg.close();
    }

    // 2. Malformed AETHER_HOSTED_PAIRING_DATABASE_URL in production returns 503 storage_unavailable and NEVER leaks the URL.
    const badUrl = 'not-a-valid-postgres-url-with-secret-token-xyz';
    const badUrlRoute = createHostedPairingNextRoute({
        getEnv: () => ({
            NODE_ENV: 'production',
            NETLIFY: 'true',
            [HOSTED_PAIRING_ENABLED_ENV]: '1',
            [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_KEY_SECRET,
            [HOSTED_PAIRING_DATABASE_URL_ENV]: badUrl,
        }),
    });
    const badUrlRes = await badUrlRoute.handleRequest(
        new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
            method: 'POST',
            headers: {
                Origin: PROD_ORIGIN,
                'Content-Type': 'application/json',
                [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.51',
            },
            body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
        }),
    );
    assert.equal(badUrlRes.status, 503);
    const badUrlText = await badUrlRes.text();
    assert.equal(JSON.parse(badUrlText).error.code, 'storage_unavailable');
    assert.equal(badUrlText.includes(badUrl), false);

    // 3. Full end-to-end production flow on migrated real PGlite (including shared rate limiter).
    const pg = await createMigratedPGlite();
    try {
        let now = 200_000;
        const prodRoute = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_KEY_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: pg }),
            createRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg, windowMs: 60_000, limits: { pair_redeem: 2 } }),
            now: () => now,
        });

        // Start pairing behind Netlify TLS proxy (`http://...` + `X-Forwarded-Proto: https`).
        const startRes = await prodRoute.handleRequest(
            new Request(`http://netlify-fn.internal${PREFIX}/pair/start`, {
                method: 'POST',
                headers: { Origin: PROD_ORIGIN, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
                body: JSON.stringify({ projectId: 'prod-pglite-e2e', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(startRes.status, 200);
        const owner = ((await startRes.json()) as { ok: true; result: HostedStartPairingResult }).result;

        // Redeem one-time code (attempt 1 of 2 allowed in window).
        const redeemRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: owner.code }),
            }),
        );
        assert.equal(redeemRes.status, 200);
        const client = ((await redeemRes.json()) as { ok: true; result: HostedRedeemResult }).result;

        // Read project -> revision 3, bass string.
        const projectRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/project`, {
                headers: { Authorization: `Bearer ${client.token}` },
            }),
        );
        assert.equal(projectRes.status, 200);
        assert.deepEqual(await projectRes.json(), { ok: true, result: SNAPSHOT_REV3 });

        // Submit draft -> pending, identical retry deduplicates, conflict -> 409 request_conflict, old rev -> 409 revision_conflict.
        const draft = {
            requestId: 'bass-01',
            trackId: 'bass',
            baseRevision: 3,
            source: 'note("e2 g2").s("triangle")',
        };
        const submit1 = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/drafts`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(draft),
            }),
        );
        assert.equal(submit1.status, 200);
        const receipt1 = ((await submit1.json()) as { ok: true; result: HostedDraftReceipt }).result;
        assert.equal(receipt1.status, 'pending');

        const submitRetry = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/drafts`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(draft),
            }),
        );
        assert.deepEqual(await submitRetry.json(), { ok: true, result: receipt1 });

        const reqConflict = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/drafts`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...draft, source: 'note("e2 a2").s("triangle")' }),
            }),
        );
        assert.equal(reqConflict.status, 409);
        assert.equal((await reqConflict.json()).error.code, 'request_conflict');

        const revConflict = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/drafts`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...draft, requestId: 'bass-stale', baseRevision: 2 }),
            }),
        );
        assert.equal(revConflict.status, 409);
        assert.equal((await revConflict.json()).error.code, 'revision_conflict');

        // Browser delivers & acknowledges staged (staged != applied).
        const ownerHeaders = {
            Origin: PROD_ORIGIN,
            Authorization: `Bearer ${owner.ownerToken}`,
            'Content-Type': 'application/json',
        };
        const deliverRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: ownerHeaders,
                body: JSON.stringify({ snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(((await deliverRes.json()) as { ok: true; result: HostedSyncResult }).result.pending?.requestId, 'bass-01');

        const ackRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: ownerHeaders,
                body: JSON.stringify({ snapshot: SNAPSHOT_REV3, ack: { requestId: 'bass-01', status: 'staged' } }),
            }),
        );
        assert.equal(ackRes.status, 200);

        const reqStatusRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/requests/bass-01`, {
                headers: { Authorization: `Bearer ${client.token}` },
            }),
        );
        const reqStatusBody = (await reqStatusRes.json()) as { ok: true; result: HostedDraftReceipt };
        assert.equal(reqStatusBody.result.status, 'staged');
        assert.equal('baseRevision' in reqStatusBody.result, false);
        assert.equal('applied' in reqStatusBody.result, false);

        // Still revision 3 before manual browser apply.
        const beforeApplyRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/project`, {
                headers: { Authorization: `Bearer ${client.token}` },
            }),
        );
        assert.deepEqual(await beforeApplyRes.json(), { ok: true, result: SNAPSHOT_REV3 });

        // Manual apply in browser -> revision 4.
        await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/sync`, {
                method: 'POST',
                headers: ownerHeaders,
                body: JSON.stringify({ snapshot: SNAPSHOT_REV4 }),
            }),
        );
        const afterApplyRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/project`, {
                headers: { Authorization: `Bearer ${client.token}` },
            }),
        );
        assert.deepEqual(await afterApplyRes.json(), { ok: true, result: SNAPSHOT_REV4 });

        // Shared Postgres rate limiter blocks 3rd redeem in window (2nd -> 401 invalid_pair_code, 3rd -> 429 rate_limited).
        const badCode = 'AAAAAAAAAAAAAAAAAAAAAAAA';
        const r2 = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: badCode }),
            }),
        );
        assert.equal(r2.status, 401);
        const r3 = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: badCode }),
            }),
        );
        assert.equal(r3.status, 429);
        assert.equal((await r3.json()).error.code, 'rate_limited');

        // Revoke erases row in PGlite and denies further IDE access with 401.
        now += 100;
        const revokeRes = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/owner/${owner.sessionId}/revoke`, {
                method: 'POST',
                headers: ownerHeaders,
                body: '{}',
            }),
        );
        assert.equal(revokeRes.status, 200);
        const afterRevoke = await prodRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/sessions/${client.sessionId}/project`, {
                headers: { Authorization: `Bearer ${client.token}` },
            }),
        );
        assert.equal(afterRevoke.status, 401);
        const remaining = await pg.query<{ count: string | number }>('SELECT COUNT(*) AS count FROM hosted_pairing_sessions');
        assert.equal(Number(remaining.rows[0].count), 0);
    } finally {
        await pg.close();
    }
});
