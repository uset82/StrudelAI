import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    createNeonHttpSqlExecutor,
    migrateHostedPairingPostgres,
    type HostedSqlExecutor,
} from './postgresStore';

export const HOSTED_PAIRING_DATABASE_URL_ENV = 'AETHER_HOSTED_PAIRING_DATABASE_URL' as const;
export const NETLIFY_DATABASE_URL_ENV = 'NETLIFY_DATABASE_URL' as const;

/**
 * Resolve the PostgreSQL connection string from server-only environment variables:
 * prefers `AETHER_HOSTED_PAIRING_DATABASE_URL`, falling back to `NETLIFY_DATABASE_URL`.
 * Callers must NEVER log or echo the returned value.
 */
export function resolveHostedPairingDatabaseUrl(
    env: Record<string, string | undefined> = process.env,
): string | undefined {
    const primary = env[HOSTED_PAIRING_DATABASE_URL_ENV]?.trim();
    if (primary) return primary;
    const fallback = env[NETLIFY_DATABASE_URL_ENV]?.trim();
    if (fallback) return fallback;
    return undefined;
}

export interface RunHostedMigrationCliOptions {
    env?: Record<string, string | undefined>;
    createSql?: (databaseUrl: string) => Promise<HostedSqlExecutor> | HostedSqlExecutor;
    writeStdout?: (line: string) => void;
    writeStderr?: (line: string) => void;
}

async function defaultCreateNeonSql(databaseUrl: string): Promise<HostedSqlExecutor> {
    const { neon } = await import('@neondatabase/serverless');
    return createNeonHttpSqlExecutor(neon(databaseUrl));
}

/**
 * Execute the idempotent Postgres schema migration for hosted pairing.
 * Never prints database URLs, credentials, hostnames, or raw driver error messages.
 */
export async function runHostedPairingMigrationCli(options: RunHostedMigrationCliOptions = {}): Promise<number> {
    const env = options.env ?? process.env;
    const writeStdout = options.writeStdout ?? ((line: string) => process.stdout.write(line));
    const writeStderr = options.writeStderr ?? ((line: string) => process.stderr.write(line));
    const createSql = options.createSql ?? defaultCreateNeonSql;

    const databaseUrl = resolveHostedPairingDatabaseUrl(env);
    if (!databaseUrl) {
        writeStderr(
            `Missing database URL. Set ${HOSTED_PAIRING_DATABASE_URL_ENV} or ${NETLIFY_DATABASE_URL_ENV} before running migration.\n`,
        );
        return 1;
    }

    try {
        const sql = await createSql(databaseUrl);
        await migrateHostedPairingPostgres(sql);
        writeStdout('Hosted pairing Postgres schema migration completed.\n');
        return 0;
    } catch {
        // Redact driver errors so credentials, hostnames, or connection strings are never printed.
        writeStderr('Hosted pairing Postgres schema migration failed. Verify database reachability and permissions.\n');
        return 1;
    }
}

function isExecutedDirectly(): boolean {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        const current = realpathSync(fileURLToPath(import.meta.url));
        const target = realpathSync(resolve(entry));
        return process.platform === 'win32' ? current.toLowerCase() === target.toLowerCase() : current === target;
    } catch {
        return false;
    }
}

if (isExecutedDirectly()) {
    void runHostedPairingMigrationCli().then((code) => {
        process.exitCode = code;
    });
}
