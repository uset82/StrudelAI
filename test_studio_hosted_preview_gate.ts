import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
    createHostedPairingNextRoute,
    evaluateHostedPreviewGate,
    FixedWindowRateLimiter,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    migrateHostedPairingPostgres,
    NETLIFY_CLIENT_IP_HEADER,
    PostgresHostedPairingStore,
    runHostedPreviewGateCli,
    runHostedPreviewGateDryRun,
    sanitizePreviewGateText,
} from './src/lib/studio/hosted';

test('previewGate --dry-run passes durable pairing across cold instances, shared 429 + client isolation, and flag-off 404 with zero secret leaks', async () => {
    const lines: string[] = [];
    const errs: string[] = [];
    const exitCode = await runHostedPreviewGateCli({
        args: ['--dry-run'],
        writeStdout: (line) => lines.push(line),
        writeStderr: (line) => errs.push(line),
    });
    assert.equal(exitCode, 0, `stderr=${errs.join('\n')}\nstdout=${lines.join('\n')}`);
    assert.equal(errs.length, 0);
    const output = lines.join('\n');
    assert.match(output, /\[OK\] durable_pairing:/);
    assert.match(output, /\[OK\] shared_rate_limiter:/);
    assert.match(output, /\[OK\] other_client_unaffected:/);
    assert.match(output, /\[OK\] flag_off_404:/);
    assert.match(output, /Overall: PASS/);
    assert.doesNotMatch(output, /Bearer\s+|postgres:\/\/|postgresql:\/\/|[A-Za-z0-9_-]{43}/);
});

test('previewGate detects an unshared per-instance rate limiter across serverless invocations', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    try {
        const origin = 'https://preview-unshared.strudelai.invalid';
        const secret = 'test-preview-gate-secret-1234567890';
        // Bug simulation: each instance uses an isolated in-memory FixedWindowRateLimiter (limit 15 each -> 30 combined > 23 probes)
        const makeUnsharedInstance = () =>
            createHostedPairingNextRoute({
                getEnv: () => ({
                    NODE_ENV: 'production',
                    NETLIFY: 'true',
                    [HOSTED_PAIRING_ENABLED_ENV]: '1',
                    [HOSTED_PAIRING_ORIGINS_ENV]: origin,
                    [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: secret,
                }),
                createDurableStore: () => new PostgresHostedPairingStore({ sql: pg }),
                createRateLimiter: () => new FixedWindowRateLimiter({ limits: { pair_redeem: 15 } }),
            });
        const instA = makeUnsharedInstance();
        const instB = makeUnsharedInstance();
        let i = 0;
        const roundRobinFetch: typeof fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            const headers = new Headers(init?.headers);
            headers.set(NETLIFY_CLIENT_IP_HEADER, '203.0.113.55');
            headers.set('x-forwarded-proto', 'https');
            return (i++ % 2 === 0 ? instA : instB).handleRequest(new Request(url, { ...init, headers }));
        };

        const report = await evaluateHostedPreviewGate({
            baseUrl: origin,
            fetchImpl: roundRobinFetch,
            expectedRedeemLimit: 20,
        });
        assert.equal(report.ok, false, 'unshared in-memory rate limiters across instances must fail the gate');
        assert.equal(report.checks.find((c) => c.name === 'shared_rate_limiter')?.status, 'fail');
    } finally {
        await pg.close();
    }
});

test('previewGate CLI rejects bad URLs and redacts secret-shaped strings', async () => {
    const errs: string[] = [];
    const code1 = await runHostedPreviewGateCli({
        args: ['http://insecure.example.com/some/path'],
        writeStdout: () => {},
        writeStderr: (line) => errs.push(line),
    });
    assert.equal(code1, 2);
    assert.ok(errs.some((l) => /exact origin/i.test(l)));

    const code2 = await runHostedPreviewGateCli({
        args: ['--dry-run', 'https://example.com'],
        writeStdout: () => {},
        writeStderr: (line) => errs.push(line),
    });
    assert.equal(code2, 2);

    const redacted = sanitizePreviewGateText(
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG postgres://user:pass@db.neon.tech/neondb',
    );
    assert.doesNotMatch(redacted, /abcdefghijklmnopqrstuvwxyz|user:pass|neon\.tech/);

    const dryJson: string[] = [];
    const code3 = await runHostedPreviewGateCli({
        args: ['--dry-run', '--json'],
        writeStdout: (line) => dryJson.push(line),
        writeStderr: () => {},
    });
    assert.equal(code3, 0);
    const parsed = JSON.parse(dryJson[0]) as Awaited<ReturnType<typeof runHostedPreviewGateDryRun>>;
    assert.equal(parsed.ok, true);
    assert.equal(parsed.checks.length, 4);
});
