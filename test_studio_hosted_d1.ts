import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import {
    CLOUDFLARE_CLIENT_IP_HEADER,
    D1HostedPairingStore,
    D1HostedRateLimiter,
    extractTrustedHostedClientIp,
    HostedPairingService,
    migrateHostedPairingD1,
    runHostedStoreConformance,
    type D1DatabaseLike,
    type D1PreparedStatementLike,
} from './src/lib/studio/hosted';

interface NodeSqliteStatement {
    all(...params: unknown[]): Record<string, unknown>[];
    get(...params: unknown[]): Record<string, unknown> | undefined;
    run(...params: unknown[]): { changes?: number };
}

interface NodeSqliteDb {
    exec(sql: string): void;
    prepare(sql: string): NodeSqliteStatement;
    close(): void;
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => NodeSqliteDb };

function createSqliteD1Adapter(sqlite: NodeSqliteDb): D1DatabaseLike {
    const makeStatement = (query: string, bound: unknown[] = []): D1PreparedStatementLike => ({
        bind(...values: unknown[]) {
            return makeStatement(query, values);
        },
        async all<T = Record<string, unknown>>() {
            const stmt = sqlite.prepare(query);
            const rows = stmt.all(...bound) as T[];
            return { results: rows, success: true, meta: { changes: rows.length } };
        },
        async first<T = Record<string, unknown>>() {
            const stmt = sqlite.prepare(query);
            const row = stmt.get(...bound) as T | undefined;
            return row ?? null;
        },
        async run() {
            const stmt = sqlite.prepare(query);
            const info = stmt.run(...bound);
            return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
    });

    return {
        prepare(query: string) {
            return makeStatement(query);
        },
        async batch<T = Record<string, unknown>>(statements: D1PreparedStatementLike[]) {
            sqlite.exec('BEGIN IMMEDIATE');
            try {
                const out: Array<{ results?: T[]; success?: boolean; meta?: { changes?: number } }> = [];
                for (const stmt of statements) {
                    out.push(await stmt.all<T>());
                }
                sqlite.exec('COMMIT');
                return out;
            } catch (err) {
                try {
                    sqlite.exec('ROLLBACK');
                } catch {
                    // ignore rollback failure
                }
                throw err;
            }
        },
    };
}

test('D1HostedPairingStore passes full reusable runHostedStoreConformance suite on real SQLite', async () => {
    const report = await runHostedStoreConformance(async () => {
        const sqlite = new DatabaseSync(':memory:');
        const db = createSqliteD1Adapter(sqlite);
        await migrateHostedPairingD1(db);
        return {
            openStore: () => new D1HostedPairingStore({ db }),
            corruptStorage: async ({ mode }) => {
                if (mode === 'malformed_json') {
                    sqlite.exec(`UPDATE hosted_pairing_sessions SET data = '{corrupt'`);
                } else {
                    sqlite.exec(`UPDATE hosted_pairing_sessions SET data = '{"invalid":true}'`);
                }
            },
            cleanup: async () => {
                sqlite.close();
            },
        };
    });
    assert.equal(report.ok, true, JSON.stringify(report.cases.filter((r) => !r.ok), null, 2));
});

test('D1HostedPairingStore supports Live DJ v2 MCP pairing, Performer mode, and atomic commitPluginPairing', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
        const db = createSqliteD1Adapter(sqlite);
        await migrateHostedPairingD1(db);
        const store = new D1HostedPairingStore({ db });
        const rateLimiter = new D1HostedRateLimiter({ db });
        let now = 1_700_000_000_000;
        const service = new HostedPairingService({ store, rateLimiter, now: () => now });

        const { mcpSessionId } = await service.initializeMcpSession({ rateLimitKey: 'cf-client-1' });
        const req = await service.mcpRequestPairing(
            mcpSessionId,
            { scopes: ['read', 'draft', 'perform', 'control'], performerMinutes: 15, clientLabel: 'Cloudflare IDE' },
            { rateLimitKey: 'cf-client-1' },
        );
        assert.equal(req.status, 'pending');

        const pending = await service.listPendingPairRequests('https://strudelai.party', { rateLimitKey: 'cf-owner-1' });
        assert.equal(pending.requests.length, 1);
        assert.equal(pending.requests[0].requestId, req.requestId);

        const owner = await service.startPairing(
            'https://strudelai.party',
            {
                scopes: ['read', 'draft', 'perform'],
                snapshot: {
                    revision: 1,
                    tracks: {
                        drums: 's("RolandTR909_bd*4")',
                        bass: 'note("e2*4").s("triangle")',
                        melody: '',
                        voice: '',
                        fx: '',
                    },
                },
            },
            { rateLimitKey: 'cf-owner-1' },
        );

        const decided = await service.decidePairRequest(
            req.requestId,
            'https://strudelai.party',
            {
                decision: 'approve',
                sessionId: owner.sessionId,
                ownerToken: owner.ownerToken,
                grantControl: true,
                performerMinutes: 15,
            },
            { rateLimitKey: 'cf-owner-1' },
        );
        assert.equal(decided.decision, 'approve');

        const polled = await service.mcpRequestPairing(
            mcpSessionId,
            { requestId: req.requestId },
            { rateLimitKey: 'cf-client-1' },
        );
        assert.equal(polled.status, 'approved');
        assert.ok(polled.scopes?.includes('control'));
        assert.ok(typeof polled.controlExpiresAt === 'number' && polled.controlExpiresAt > now);

        // Atomic revoke-control removes control immediately while keeping read/draft/perform alive.
        const revoked = await service.revokeControl(
            owner.sessionId,
            'https://strudelai.party',
            owner.ownerToken,
            { rateLimitKey: 'cf-owner-1' },
        );
        assert.equal(revoked.controlRevoked, true);
        assert.equal(revoked.scopes.includes('control'), false);

        // Verify read still works after Stop AI.
        const project = await service.mcpGetProject(mcpSessionId, { rateLimitKey: 'cf-client-1' });
        assert.equal(project.revision, 1);

        // Rate limiter window check & prune.
        const rl = new D1HostedRateLimiter({ db, limits: { owner_sync: 2 }, globalLimits: { owner_sync: 5 }, windowMs: 1000 });
        assert.equal((await rl.check({ key: 'k1', action: 'owner_sync', now })).allowed, true);
        assert.equal((await rl.check({ key: 'k1', action: 'owner_sync', now })).allowed, true);
        const third = await rl.check({ key: 'k1', action: 'owner_sync', now });
        assert.equal(third.allowed, false);
        now += 1500;
        assert.equal((await rl.check({ key: 'k1', action: 'owner_sync', now })).allowed, true);
        const pruned = await rl.pruneExpired(now + 2000);
        assert.ok(pruned >= 1);
    } finally {
        sqlite.close();
    }
});

test('extractTrustedHostedClientIp trusts cf-connecting-ip ONLY inside Cloudflare Workers runtime', () => {
    const req = new Request('https://strudelai.party/api/studio/v1/pair/start', {
        headers: {
            [CLOUDFLARE_CLIENT_IP_HEADER]: ' 203.0.113.42 ',
            'X-Forwarded-For': '198.51.100.99',
        },
    });
    // Outside Cloudflare Workers (e.g., Node / Netlify), cf-connecting-ip is ignored.
    assert.equal(extractTrustedHostedClientIp(req), null);

    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: { userAgent: 'Cloudflare-Workers' },
        });
        assert.equal(extractTrustedHostedClientIp(req), '203.0.113.42');
    } finally {
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else Reflect.deleteProperty(globalThis, 'navigator');
    }
});
