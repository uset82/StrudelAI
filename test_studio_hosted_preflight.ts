import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import {
    HOSTED_PAIRING_DATABASE_URL_ENV,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    HOSTED_PAIRING_TRUST_PROXY_ENV,
    migrateHostedPairingPostgres,
    NETLIFY_DATABASE_URL_ENV,
    runHostedPairingPreflightCli,
} from './src/lib/studio/hosted';

const execFileAsync = promisify(execFile);

const FAKE_DB_URL = 'postgres://preview_user:super-secret-db-pass@ep-preview.neon.invalid/neondb';
const FAKE_RATE_SECRET = 'preview-rate-key-secret-at-least-16-chars-xyz';
const PREVIEW_ORIGINS = 'https://deploy-preview-42--strudelai.netlify.app, https://studio.strudelai.example';

test('preflight.ts passes (exit 0) when flag, exact https origins, migrated PGlite DB, rate secret, and proxy config are valid, and never prints secrets', async () => {
    const pg = new PGlite();
    await migrateHostedPairingPostgres(pg);
    try {
        let output = '';
        const exitCode = await runHostedPairingPreflightCli({
            env: {
                [HOSTED_PAIRING_ENABLED_ENV]: '1',
                [HOSTED_PAIRING_ORIGINS_ENV]: PREVIEW_ORIGINS,
                [NETLIFY_DATABASE_URL_ENV]: FAKE_DB_URL,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: FAKE_RATE_SECRET,
            },
            createSql: () => pg,
            writeStdout: (line) => {
                output += line;
            },
        });

        assert.equal(exitCode, 0);
        assert.match(output, /AETHER_HOSTED_PAIRING\s+ok/);
        assert.match(output, /AETHER_HOSTED_PAIRING_ORIGINS\s+ok/);
        assert.match(output, /NETLIFY_DATABASE_URL/);
        assert.match(output, /postgres_connection\s+ok/);
        assert.match(output, /postgres_schema_tables\s+ok/);
        assert.match(output, /AETHER_HOSTED_PAIRING_RATE_KEY_SECRET\s+ok/);
        assert.match(output, /proxy_and_env_isolation\s+ok/);
        assert.equal(output.includes('falta'), false);
        assert.equal(output.includes(FAKE_DB_URL), false);
        assert.equal(output.includes('super-secret-db-pass'), false);
        assert.equal(output.includes(FAKE_RATE_SECRET), false);
    } finally {
        await pg.close();
    }
});

test('preflight.ts detects missing flag, non-https origins, missing/unreachable/unmigrated DB, short secret, and bad proxy/NEXT_PUBLIC vars (exit != 0) without leaking values', async () => {
    // 1. Unmigrated PGlite + http:// origin + short secret + forbidden NEXT_PUBLIC_* env -> reports exact `falta` rows.
    const unmigratedPg = new PGlite();
    try {
        let out1 = '';
        const code1 = await runHostedPairingPreflightCli({
            env: {
                [HOSTED_PAIRING_ENABLED_ENV]: '0',
                [HOSTED_PAIRING_ORIGINS_ENV]: 'http://localhost:3000',
                [HOSTED_PAIRING_DATABASE_URL_ENV]: FAKE_DB_URL,
                [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: 'short-secret',
                NEXT_PUBLIC_AETHER_HOSTED_PAIRING_RATE_KEY_SECRET: FAKE_RATE_SECRET,
            },
            createSql: () => unmigratedPg,
            writeStdout: (line) => {
                out1 += line;
            },
        });
        assert.equal(code1, 1);
        assert.match(out1, /AETHER_HOSTED_PAIRING\s+falta/);
        assert.match(out1, /AETHER_HOSTED_PAIRING_ORIGINS\s+falta/);
        assert.match(out1, /postgres_connection\s+ok/);
        assert.match(out1, /postgres_schema_tables\s+falta/);
        assert.match(out1, /AETHER_HOSTED_PAIRING_RATE_KEY_SECRET\s+falta/);
        assert.match(out1, /proxy_and_env_isolation\s+falta/);
        assert.equal(out1.includes(FAKE_DB_URL), false);
        assert.equal(out1.includes('short-secret'), false);
        assert.equal(out1.includes(FAKE_RATE_SECRET), false);
    } finally {
        await unmigratedPg.close();
    }

    // 2. Unreachable DB throwing an error containing credentials -> redacted, exit 1.
    let out2 = '';
    const code2 = await runHostedPairingPreflightCli({
        env: {
            [HOSTED_PAIRING_ENABLED_ENV]: '1',
            [HOSTED_PAIRING_ORIGINS_ENV]: 'https://preview--strudelai.netlify.app',
            [HOSTED_PAIRING_DATABASE_URL_ENV]: FAKE_DB_URL,
            [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: FAKE_RATE_SECRET,
            [HOSTED_PAIRING_TRUST_PROXY_ENV]: 'invalid-bool',
        },
        createSql: () => {
            throw new Error(`ECONNREFUSED ${FAKE_DB_URL}`);
        },
        writeStdout: (line) => {
            out2 += line;
        },
    });
    assert.equal(code2, 1);
    assert.match(out2, /postgres_connection\s+falta/);
    assert.match(out2, /proxy_and_env_isolation\s+falta/);
    assert.equal(out2.includes(FAKE_DB_URL), false);
    assert.equal(out2.includes('super-secret-db-pass'), false);

    // 3. Direct CLI execution (`npx tsx src/lib/studio/hosted/preflight.ts`) with empty env exits non-zero and prints table.
    const tsxCli = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const preflightPath = join(process.cwd(), 'src', 'lib', 'studio', 'hosted', 'preflight.ts');
    await assert.rejects(
        () =>
            execFileAsync(process.execPath, [tsxCli, preflightPath], {
                cwd: process.cwd(),
                env: { NODE_ENV: 'test', PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT },
            }),
        (err: { code?: number; stdout?: string }) => {
            assert.equal(err.code, 1);
            assert.match(err.stdout ?? '', /COMPROBACI/);
            assert.match(err.stdout ?? '', /falta/);
            return true;
        },
    );
});
