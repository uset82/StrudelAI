import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { runProductionPairingPreflight } from './StrudelAI-Sites-Plugin-Integration/preflight-production-pairing';
import settings from './StrudelAI-Sites-Plugin-Integration/production-pairing.settings.json';
import { migrateHostedPairingPostgres } from './src/lib/studio/hosted/postgresStore';
import { MIN_HOSTED_RATE_KEY_SECRET_LENGTH } from './src/lib/studio/hosted/nextRoute';
import type { RunHostedPreflightOptions } from './src/lib/studio/hosted/preflight';

function productionEnv(): Record<string, string> {
    return {
        ...Object.fromEntries(settings.set_values.map(({ key, value }) => [key, value])),
        AETHER_HOSTED_PAIRING_DATABASE_URL: 'postgres://database.invalid/test',
        STRUDEL_PLUGIN_SESSION_KEY: randomBytes(32).toString('hex'),
        AETHER_HOSTED_PAIRING_RATE_KEY_SECRET: randomBytes(32).toString('hex'),
    };
}

async function runChecks(options: RunHostedPreflightOptions) {
    let report = '';
    const code = await runProductionPairingPreflight({ ...options, writeStdout: line => { report += line; } });
    return { code, report };
}

test('production pairing uses the primary database, verifies its schema and redacts private settings', async () => {
    const db = new PGlite();
    const env = productionEnv();
    // An existing valid rate-limit key stays usable across redeployments.
    env.AETHER_HOSTED_PAIRING_RATE_KEY_SECRET = randomBytes(32).toString('hex').slice(0, MIN_HOSTED_RATE_KEY_SECRET_LENGTH);
    try {
        await migrateHostedPairingPostgres(db);
        const { code, report } = await runChecks({
            env,
            createSql: url => {
                assert.equal(url, env.AETHER_HOSTED_PAIRING_DATABASE_URL);
                return db;
            },
        });
        assert.equal(code, 0);
        assert.match(report, /postgres_schema_tables\s+ok/);
        assert.match(report, /Production pairing preflight passed/);
        for (const privateValue of [env.STRUDEL_PLUGIN_SESSION_KEY, env.AETHER_HOSTED_PAIRING_RATE_KEY_SECRET, env.AETHER_HOSTED_PAIRING_DATABASE_URL]) {
            assert.equal(report.includes(privateValue), false);
        }
    } finally {
        await db.close();
    }
});

test('production pairing rejects mismatched Site values, reused secrets and client-visible aliases', async () => {
    const env = productionEnv();
    for (const { key } of settings.set_values) env[key] = 'wrong-site-value';
    env.AETHER_HOSTED_PAIRING_RATE_KEY_SECRET = env.STRUDEL_PLUGIN_SESSION_KEY;
    env.NEXT_PUBLIC_ALIAS = env.STRUDEL_PLUGIN_SESSION_KEY;
    const { code, report } = await runChecks({ env, createSql: () => { throw new Error(env.AETHER_HOSTED_PAIRING_DATABASE_URL); } });
    assert.equal(code, 1);
    for (const { key } of settings.set_values) assert.match(report, new RegExp(key + '\\s+falta'));
    assert.match(report, /independent_pairing_keys\s+falta/);
    assert.match(report, /client_visible_pairing_secrets\s+falta/);
    assert.match(report, /postgres_connection\s+falta/);
    for (const value of [env.STRUDEL_PLUGIN_SESSION_KEY, env.STRUDEL_PLUGIN_ORIGIN, env.AETHER_HOSTED_PAIRING_DATABASE_URL]) {
        assert.equal(report.includes(value), false);
    }
});

test('production pairing rejects missing or blank bindings and never queries a preview database', async () => {
    let queried = false;
    const { code, report } = await runChecks({
        env: {
            NETLIFY_DATABASE_URL: 'postgres://preview.invalid/test',
            AETHER_HOSTED_PAIRING_RATE_KEY_SECRET: 'a'.repeat(MIN_HOSTED_RATE_KEY_SECRET_LENGTH - 1),
            STRUDEL_PLUGIN_SESSION_KEY: ' '.repeat(32),
            NEXT_PUBLIC_STRUDEL_PLUGIN_SESSION_KEY: 'client-side-placeholder',
        },
        createSql: () => { queried = true; throw new Error('unexpected database call'); },
    });
    assert.equal(code, 1);
    assert.equal(queried, false);
    for (const name of ['AETHER_HOSTED_PAIRING_DATABASE_URL', 'AETHER_HOSTED_PAIRING_RATE_KEY_SECRET', 'STRUDEL_PLUGIN_SESSION_KEY', 'client_visible_pairing_secrets']) {
        assert.match(report, new RegExp(name + '\\s+falta'));
    }
});
