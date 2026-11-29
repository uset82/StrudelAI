import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
    createHostedPairingNextRoute,
    deriveHostedRateLimitClientKey,
    extractTrustedHostedClientIp,
    FixedWindowRateLimiter,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    STUDIO_HOSTED_API_PREFIX,
    type HostedPairingAuditEvent,
    type HostedPairingSnapshot,
    type HostedRedeemResult,
    type HostedSqlExecutor,
    type HostedStartPairingResult,
} from './src/lib/studio/hosted';

const PROD_ORIGIN = 'https://strudelai.netlify.app';
const PREFIX = STUDIO_HOSTED_API_PREFIX;
const TEST_RATE_SECRET = 'test-only-hmac-rate-secret-never-use-in-prod-42';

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

async function createMigratedPGlite(): Promise<PGlite> {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    return pg;
}

function createCountingSql(pg: PGlite): {
    sql: HostedSqlExecutor;
    queries: string[];
    deleteCount: () => number;
    resetCounts: () => void;
} {
    const queries: string[] = [];
    const sql: HostedSqlExecutor = {
        async query<Row = Record<string, unknown>>(text: string, params?: unknown[]) {
            queries.push(text.trim());
            return pg.query<Row>(text, params);
        },
    };
    return {
        sql,
        queries,
        deleteCount: () => queries.filter((q) => /^DELETE\s+FROM\s+hosted_pairing_rate_limits/i.test(q)).length,
        resetCounts: () => {
            queries.length = 0;
        },
    };
}

test('extractTrustedHostedClientIp trusts only x-nf-client-connection-ip, canonicalizes IPv4/IPv6, and ignores spoofable proxy headers', () => {
    const reqV4 = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: {
            [NETLIFY_CLIENT_IP_HEADER]: ' 203.0.113.10 ',
            'X-Forwarded-For': '198.51.100.99, 10.0.0.1',
            'X-Real-IP': '198.51.100.88',
            'Client-IP': '198.51.100.77',
        },
    });
    assert.equal(extractTrustedHostedClientIp(reqV4), '203.0.113.10');

    // IPv4-mapped IPv6 decimal and hex forms canonicalize to the same IPv4 address.
    const reqMappedDec = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: { [NETLIFY_CLIENT_IP_HEADER]: '::FFFF:203.0.113.10' },
    });
    const reqMappedHex = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: { [NETLIFY_CLIENT_IP_HEADER]: '::ffff:cb00:710a' },
    });
    assert.equal(extractTrustedHostedClientIp(reqMappedDec), '203.0.113.10');
    assert.equal(extractTrustedHostedClientIp(reqMappedHex), '203.0.113.10');
    assert.equal(
        deriveHostedRateLimitClientKey(reqV4, TEST_RATE_SECRET),
        deriveHostedRateLimitClientKey(reqMappedDec, TEST_RATE_SECRET),
    );
    assert.equal(
        deriveHostedRateLimitClientKey(reqV4, TEST_RATE_SECRET),
        deriveHostedRateLimitClientKey(reqMappedHex, TEST_RATE_SECRET),
    );

    // IPv6 canonicalization (brackets, leading zeroes, case) maps to the exact same HMAC key.
    const reqV6Expanded = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: { [NETLIFY_CLIENT_IP_HEADER]: '[2001:0DB8:0000:0000::0001]' },
    });
    const reqV6Compact = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: { [NETLIFY_CLIENT_IP_HEADER]: '2001:db8::1' },
    });
    assert.equal(extractTrustedHostedClientIp(reqV6Expanded), '2001:db8::1');
    assert.equal(
        deriveHostedRateLimitClientKey(reqV6Expanded, TEST_RATE_SECRET),
        deriveHostedRateLimitClientKey(reqV6Compact, TEST_RATE_SECRET),
    );

    // Spoofable headers without x-nf-client-connection-ip are NEVER trusted.
    const spoofedOnly = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: {
            'X-Forwarded-For': '198.51.100.1',
            'X-Real-IP': '198.51.100.2',
            'Client-IP': '198.51.100.3',
        },
    });
    assert.equal(extractTrustedHostedClientIp(spoofedOnly), null);

    // Comma-separated or malformed x-nf-client-connection-ip values are rejected safely.
    const malformed = new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
        headers: { [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.10, 198.51.100.2' },
    });
    assert.equal(extractTrustedHostedClientIp(malformed), null);

    // Derived HMAC keys never include the raw IP or secret.
    const derivedV4 = deriveHostedRateLimitClientKey(reqV4, TEST_RATE_SECRET);
    assert.equal(derivedV4.includes('203.0.113.10'), false);
    assert.equal(derivedV4.includes(TEST_RATE_SECRET), false);
    assert.notEqual(
        derivedV4,
        deriveHostedRateLimitClientKey(reqV4, 'different-test-only-hmac-secret-9999999'),
    );
});

test('production/serverless route fails closed with 503 storage_unavailable when AETHER_HOSTED_PAIRING_RATE_KEY_SECRET is missing or too short', async () => {
    const pg = await createMigratedPGlite();
    try {
        for (const badSecret of [undefined, '', '   ', 'too-short-15chr']) {
            let storeFactoryCalls = 0;
            const route = createHostedPairingNextRoute({
                getEnv: () => ({
                    NODE_ENV: 'production',
                    NETLIFY: 'true',
                    [HOSTED_PAIRING_ENABLED_ENV]: '1',
                    [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                    ...(badSecret !== undefined ? { [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: badSecret } : {}),
                }),
                createDurableStore: () => {
                    storeFactoryCalls += 1;
                    return new PostgresHostedPairingStore({ sql: pg });
                },
                createRateLimiter: () => new PostgresHostedRateLimiter({ sql: pg }),
            });

            const res = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                    method: 'POST',
                    headers: {
                        Origin: PROD_ORIGIN,
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: '203.0.113.10',
                    },
                    body: JSON.stringify({ scopes: ['read'], snapshot: SNAPSHOT_REV3 }),
                }),
            );
            assert.equal(res.status, 503);
            const text = await res.text();
            assert.equal(JSON.parse(text).error.code, 'storage_unavailable');
            assert.equal(storeFactoryCalls, 0, 'Must fail closed before touching durable storage.');
            if (badSecret && badSecret.trim()) {
                assert.equal(text.includes(badSecret.trim()), false);
            }
            assert.equal(text.includes('203.0.113.10'), false);
        }

        // Flag off still takes precedence and returns 404 not_found even without the secret.
        const disabledRoute = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
            }),
        });
        const res404 = await disabledRoute.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'AAAAAAAAAAAAAAAAAAAAAAAA' }),
            }),
        );
        assert.equal(res404.status, 404);
        assert.equal((await res404.json()).error.code, 'not_found');
    } finally {
        await pg.close();
    }
});

test('two distinct clients do not block each other, spoofed X-Forwarded-For cannot bypass limits, global backup cap enforces aggregate ceiling, and raw IPs never appear in DB, audit logs, or responses', async () => {
    const pg = await createMigratedPGlite();
    try {
        let now = 500_000;
        const auditEvents: HostedPairingAuditEvent[] = [];
        const responseTexts: string[] = [];

        const clientAIp = '203.0.113.10';
        const clientBIp = '198.51.100.20';
        const clientCIp = '2001:db8:abcd::42';
        const clientDIp = '192.0.2.77';
        const allClientIps = [clientAIp, clientBIp, clientCIp, clientDIp, '198.51.100.99'];

        const route = createHostedPairingNextRoute({
            getEnv: () => ({
                NODE_ENV: 'production',
                NETLIFY: 'true',
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PROD_ORIGIN,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: TEST_RATE_SECRET,
            }),
            createDurableStore: () => new PostgresHostedPairingStore({ sql: pg }),
            createRateLimiter: () =>
                new PostgresHostedRateLimiter({
                    sql: pg,
                    windowMs: 60_000,
                    limits: { pair_redeem: 2 },
                    globalLimits: { pair_redeem: 5 },
                    autoPrune: false,
                }),
            now: () => now,
            onEvent: (event) => auditEvents.push(event),
        });

        // Start a valid pairing session from Client B's browser.
        const startRes = await route.handleRequest(
            new Request(`https://strudelai.netlify.app${PREFIX}/pair/start`, {
                method: 'POST',
                headers: {
                    Origin: PROD_ORIGIN,
                    'Content-Type': 'application/json',
                    [NETLIFY_CLIENT_IP_HEADER]: clientBIp,
                },
                body: JSON.stringify({ projectId: 'isolation-test', scopes: ['read', 'draft'], snapshot: SNAPSHOT_REV3 }),
            }),
        );
        assert.equal(startRes.status, 200);
        const startText = await startRes.text();
        responseTexts.push(startText);
        const owner = (JSON.parse(startText) as { ok: true; result: HostedStartPairingResult }).result;

        const badCode = 'AAAAAAAAAAAAAAAAAAAAAAAA';
        const callRedeem = async (netlifyIp: string, code: string, spoofedXff?: string) => {
            const res = await route.handleRequest(
                new Request(`https://strudelai.netlify.app${PREFIX}/pair/redeem`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        [NETLIFY_CLIENT_IP_HEADER]: netlifyIp,
                        ...(spoofedXff ? { 'X-Forwarded-For': spoofedXff } : {}),
                    },
                    body: JSON.stringify({ code }),
                }),
            );
            const text = await res.text();
            responseTexts.push(text);
            return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, headers: res.headers };
        };

        // 1. Abusive Client A exhausts its per-client redeem budget (2) with bogus codes.
        assert.equal((await callRedeem(clientAIp, badCode, '198.51.100.99')).status, 401);
        assert.equal((await callRedeem(clientAIp, badCode, '198.51.100.100')).status, 401);

        // 2. Client A's 3rd..8th attempts are blocked (429), even when rotating spoofed X-Forwarded-For!
        //    Critically, these rejected attempts MUST NOT consume the global backup cap.
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const blocked = await callRedeem(clientAIp, badCode, `198.51.100.${110 + attempt}`);
            assert.equal(blocked.status, 429);
            assert.equal((blocked.body.error as { code: string }).code, 'rate_limited');
        }

        // 3. Honest Client B (different IP) is NOT blocked by Client A and redeems the real pairing code!
        const redeemB = await callRedeem(clientBIp, owner.code);
        assert.equal(redeemB.status, 200);
        const clientB = (redeemB.body as { ok: true; result: HostedRedeemResult }).result;
        assert.equal(clientB.sessionId, owner.sessionId);

        // Client B uses its 2nd redeem slot (global count is now 2 from A + 2 from B = 4 of 5).
        assert.equal((await callRedeem(clientBIp, badCode)).status, 401);

        // 4. Client C (IPv6) gets 1 allowed redeem (global count = 5 of 5).
        assert.equal((await callRedeem(clientCIp, badCode)).status, 401);

        // 5. Global backup cap (5) is now exhausted: Client C's 2nd attempt AND a brand-new Client D's 1st attempt
        //    are both blocked with 429 rate_limited!
        const globalBlockedC = await callRedeem(clientCIp, badCode);
        assert.equal(globalBlockedC.status, 429);
        assert.equal((globalBlockedC.body.error as { code: string }).code, 'rate_limited');

        const globalBlockedD = await callRedeem(clientDIp, badCode);
        assert.equal(globalBlockedD.status, 429);
        assert.equal((globalBlockedD.body.error as { code: string }).code, 'rate_limited');

        // 6. After the rate-limit window elapses, both per-client and global buckets reset cleanly.
        now += 60_001;
        assert.equal((await callRedeem(clientAIp, badCode)).status, 401);
        assert.equal((await callRedeem(clientDIp, badCode)).status, 401);

        // 7. Privacy invariant: NO raw IP address and NO HMAC secret appears in DB tables, audit logs, or HTTP responses!
        const rateLimitRows = await pg.query<{ bucket_key: string; count: number; reset_at: string }>(
            'SELECT bucket_key, count, reset_at FROM hosted_pairing_rate_limits ORDER BY bucket_key',
        );
        const sessionRows = await pg.query<{ session_id: string; data: string }>(
            'SELECT session_id, data FROM hosted_pairing_sessions',
        );
        const serializedRateRows = JSON.stringify(rateLimitRows.rows);
        const serializedSessions = JSON.stringify(sessionRows.rows);
        const serializedAudit = JSON.stringify(auditEvents);
        const serializedResponses = responseTexts.join('\n');

        assert.ok(rateLimitRows.rows.some((row) => row.bucket_key === 'pair_redeem:global'));
        assert.ok(rateLimitRows.rows.some((row) => /^pair_redeem:c:[A-Za-z0-9_-]{32}$/.test(row.bucket_key)));

        for (const sensitive of [...allClientIps, TEST_RATE_SECRET]) {
            assert.equal(serializedRateRows.includes(sensitive), false, `Rate limit table must never store "${sensitive}"`);
            assert.equal(serializedSessions.includes(sensitive), false, `Sessions table must never store "${sensitive}"`);
            assert.equal(serializedAudit.includes(sensitive), false, `Audit logs must never include "${sensitive}"`);
            assert.equal(serializedResponses.includes(sensitive), false, `HTTP responses must never include "${sensitive}"`);
        }
        assert.ok(auditEvents.some((entry) => entry.event === 'rate_limited'));
    } finally {
        await pg.close();
    }
});

test('PostgresHostedRateLimiter automatically prunes expired rows in bounded batches without adding DELETE to every request', async () => {
    const pg = await createMigratedPGlite();
    try {
        const counter = createCountingSql(pg);

        // 1. Time-based automatic pruning + zero DELETE on routine requests.
        const timeLimiter = new PostgresHostedRateLimiter({
            sql: counter.sql,
            windowMs: 10_000,
            limits: { pair_redeem: 5 },
            globalLimits: { pair_redeem: 20 },
            pruneIntervalMs: 30_000,
            pruneEveryChecks: 100,
            pruneBatchLimit: 50,
        });

        // 4 checks inside window [1_000 .. 5_000] from distinct clients -> strictly 4 queries, 0 DELETEs!
        assert.equal((await timeLimiter.check({ key: 'client-1', action: 'pair_redeem', now: 1_000 })).allowed, true);
        assert.equal((await timeLimiter.check({ key: 'client-2', action: 'pair_redeem', now: 2_000 })).allowed, true);
        assert.equal((await timeLimiter.check({ key: 'client-3', action: 'pair_redeem', now: 3_000 })).allowed, true);
        assert.equal((await timeLimiter.check({ key: 'client-4', action: 'pair_redeem', now: 4_000 })).allowed, true);
        assert.equal(counter.queries.length, 4, 'Routine check() must run strictly 1 SQL query with no per-request DELETE.');
        assert.equal(counter.deleteCount(), 0);

        // Even after window expires (now = 15_000 < 1_000 + 30_000), prune cooldown prevents running DELETE on every call.
        assert.equal((await timeLimiter.check({ key: 'client-5', action: 'pair_redeem', now: 15_000 })).allowed, true);
        assert.equal(counter.deleteCount(), 0);

        // Once pruneIntervalMs (30_000) elapses (now = 32_000 >= 31_000), a single bounded DELETE runs automatically
        // and removes all 5 expired per-client buckets (client-1..client-5 all have reset_at <= 25_000 < 32_000)!
        assert.equal((await timeLimiter.check({ key: 'client-6', action: 'pair_redeem', now: 32_000 })).allowed, true);
        assert.equal(counter.deleteCount(), 1, 'Expected exactly one bounded DELETE once pruneIntervalMs elapsed.');

        const remainingAfterTimePrune = await pg.query<{ bucket_key: string }>(
            'SELECT bucket_key FROM hosted_pairing_rate_limits ORDER BY bucket_key',
        );
        assert.deepEqual(
            remainingAfterTimePrune.rows.map((r) => r.bucket_key),
            ['pair_redeem:c:client-6', 'pair_redeem:global'],
        );

        // Subsequent request within cooldown triggers 0 additional DELETEs.
        assert.equal((await timeLimiter.check({ key: 'client-7', action: 'pair_redeem', now: 33_000 })).allowed, true);
        assert.equal(counter.deleteCount(), 1);

        // 2. Count-based bounded batch pruning (`pruneEveryChecks` + `pruneBatchLimit`) + denied spam does NOT trigger prune storms.
        await pg.query('DELETE FROM hosted_pairing_rate_limits');
        counter.resetCounts();

        // Seed 5 already-expired buckets directly.
        for (let i = 1; i <= 5; i += 1) {
            await pg.query(
                'INSERT INTO hosted_pairing_rate_limits (bucket_key, count, reset_at) VALUES ($1, 1, $2)',
                [`agent_read:c:stale-${i}`, 1_000 + i],
            );
        }
        counter.resetCounts();

        const batchLimiter = new PostgresHostedRateLimiter({
            sql: counter.sql,
            windowMs: 60_000,
            limits: { agent_read: 2 },
            globalLimits: { agent_read: 20 },
            pruneIntervalMs: 600_000,
            pruneEveryChecks: 4,
            pruneBatchLimit: 2,
        });

        // 2 allowed + 5 denied calls from the same client -> denied calls must NOT advance check-count pruning.
        assert.equal((await batchLimiter.check({ key: 'spammer', action: 'agent_read', now: 100_000 })).allowed, true);
        assert.equal((await batchLimiter.check({ key: 'spammer', action: 'agent_read', now: 100_001 })).allowed, true);
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await batchLimiter.check({ key: 'spammer', action: 'agent_read', now: 100_002 + i })).allowed, false);
        }
        assert.equal(counter.deleteCount(), 0, 'Denied spam must not trigger check-count prune queries.');

        // 3rd allowed check -> still 0 DELETEs; 4th allowed check hits pruneEveryChecks=4 -> 1 bounded DELETE removing strictly 2 oldest stale rows!
        assert.equal((await batchLimiter.check({ key: 'honest-1', action: 'agent_read', now: 100_010 })).allowed, true);
        assert.equal(counter.deleteCount(), 0);
        assert.equal((await batchLimiter.check({ key: 'honest-2', action: 'agent_read', now: 100_011 })).allowed, true);
        assert.equal(counter.deleteCount(), 1);

        const remainingStale = await pg.query<{ bucket_key: string }>(
            `SELECT bucket_key FROM hosted_pairing_rate_limits WHERE bucket_key LIKE 'agent_read:c:stale-%' ORDER BY bucket_key`,
        );
        assert.deepEqual(
            remainingStale.rows.map((r) => r.bucket_key),
            ['agent_read:c:stale-3', 'agent_read:c:stale-4', 'agent_read:c:stale-5'],
            'Bounded batch limit must delete strictly the 2 oldest expired rows per cycle.',
        );

        // 3. Cold-start `pair_start` runs one bounded cleanup and then honors `pruneIntervalMs` cooldown.
        counter.resetCounts();
        const coldInstanceLimiter = new PostgresHostedRateLimiter({
            sql: counter.sql,
            windowMs: 60_000,
            pruneIntervalMs: 60_000,
            pruneEveryChecks: 64,
            pruneBatchLimit: 10,
        });
        assert.equal((await coldInstanceLimiter.check({ key: 'owner-1', action: 'pair_start', now: 100_100 })).allowed, true);
        assert.equal(counter.deleteCount(), 1, 'Cold-start pair_start should run one bounded prune for stale rows.');
        assert.equal((await coldInstanceLimiter.check({ key: 'owner-2', action: 'pair_start', now: 100_200 })).allowed, true);
        assert.equal(counter.deleteCount(), 1, 'Subsequent pair_start inside cooldown must not run another DELETE.');

        const staleAfterColdStart = await pg.query<{ bucket_key: string }>(
            `SELECT bucket_key FROM hosted_pairing_rate_limits WHERE bucket_key LIKE 'agent_read:c:stale-%'`,
        );
        assert.equal(staleAfterColdStart.rows.length, 0);

        // 4. Concurrent Promise.all distributed burst across 12 distinct clients strictly honors globalLimits=5.
        await pg.query('DELETE FROM hosted_pairing_rate_limits');
        const globalBurstLimiter = new PostgresHostedRateLimiter({
            sql: pg,
            windowMs: 60_000,
            limits: { pair_redeem: 2 },
            globalLimits: { pair_redeem: 5 },
            autoPrune: false,
        });
        const burstDecisions = await Promise.all(
            Array.from({ length: 12 }, (_, idx) =>
                globalBurstLimiter.check({ key: `dist-client-${idx}`, action: 'pair_redeem', now: 200_000 }),
            ),
        );
        assert.equal(burstDecisions.filter((d) => d.allowed).length, 5);
        assert.equal(burstDecisions.filter((d) => !d.allowed).length, 7);
    } finally {
        await pg.close();
    }
});

test('FixedWindowRateLimiter also isolates clients, enforces a higher global backup cap, and rejects invalid global < client config', () => {
    assert.throws(
        () =>
            new FixedWindowRateLimiter({
                limits: { pair_redeem: 5 },
                globalLimits: { pair_redeem: 3 },
            }),
    );

    const limiter = new FixedWindowRateLimiter({
        windowMs: 10_000,
        limits: { pair_redeem: 2 },
        globalLimits: { pair_redeem: 4 },
    });

    // Client A uses its 2 allowed calls; 3rd & 4th are blocked without consuming global quota.
    assert.equal(limiter.check({ key: 'a', action: 'pair_redeem', now: 1_000 }).allowed, true);
    assert.equal(limiter.check({ key: 'a', action: 'pair_redeem', now: 1_000 }).allowed, true);
    assert.equal(limiter.check({ key: 'a', action: 'pair_redeem', now: 1_000 }).allowed, false);
    assert.equal(limiter.check({ key: 'a', action: 'pair_redeem', now: 1_000 }).allowed, false);

    // Client B still gets its 2 allowed calls (global count = 4 of 4).
    assert.equal(limiter.check({ key: 'b', action: 'pair_redeem', now: 1_000 }).allowed, true);
    assert.equal(limiter.check({ key: 'b', action: 'pair_redeem', now: 1_000 }).allowed, true);

    // Client C is blocked by the global backup cap.
    const blockedGlobal = limiter.check({ key: 'c', action: 'pair_redeem', now: 1_000 });
    assert.equal(blockedGlobal.allowed, false);
    assert.equal(blockedGlobal.retryAfterMs, 10_000);

    // After window expires, Client C is allowed again.
    assert.equal(limiter.check({ key: 'c', action: 'pair_redeem', now: 11_000 }).allowed, true);
});
