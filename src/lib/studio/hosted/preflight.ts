import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    HOSTED_PAIRING_TRUST_PROXY_ENV,
    MIN_HOSTED_RATE_KEY_SECRET_LENGTH,
    NETLIFY_CLIENT_IP_HEADER,
} from './nextRoute';
import {
    HOSTED_PAIRING_DATABASE_URL_ENV,
    NETLIFY_DATABASE_URL_ENV,
    resolveHostedPairingDatabaseUrl,
} from './postgresMigrate';
import { createNeonHttpSqlExecutor, type HostedSqlExecutor } from './postgresStore';

export const REQUIRED_HOSTED_POSTGRES_TABLES = Object.freeze([
    'hosted_pairing_sessions',
    'hosted_pairing_mcp_sessions',
    'hosted_pairing_rate_limits',
]);

export const REQUIRED_HOSTED_POSTGRES_INDEXES = Object.freeze([
    'hosted_pairing_sessions_pair_code_hash_uidx',
    'hosted_pairing_sessions_slot_index_uidx',
    'hosted_pairing_mcp_sessions_slot_index_uidx',
]);

export interface HostedPreflightCheck {
    name: string;
    status: 'ok' | 'falta';
    detail: string;
}

export interface HostedPreflightReport {
    ok: boolean;
    checks: HostedPreflightCheck[];
}

export interface RunHostedPreflightOptions {
    env?: Record<string, string | undefined>;
    createSql?: (databaseUrl: string) => Promise<HostedSqlExecutor> | HostedSqlExecutor;
    writeStdout?: (line: string) => void;
}

async function defaultCreateNeonSql(databaseUrl: string): Promise<HostedSqlExecutor> {
    const { neon } = await import('@neondatabase/serverless');
    return createNeonHttpSqlExecutor(neon(databaseUrl));
}

function isExactHttpsOrigin(origin: string): boolean {
    try {
        const parsed = new URL(origin);
        return parsed.protocol === 'https:' && parsed.origin === origin;
    } catch {
        return false;
    }
}

function findForbiddenPublicEnvKeys(env: Record<string, string | undefined>): string[] {
    return Object.keys(env).filter((key) => {
        if (!key.startsWith('NEXT_PUBLIC_')) return false;
        const val = env[key]?.trim();
        if (!val) return false;
        return /HOSTED_PAIRING.*(SECRET|DATABASE|ORIGINS|TOKEN)/i.test(key);
    });
}

/**
 * Evaluate all Netlify Deploy Preview preflight invariants without ever exposing
 * database URLs, secrets, hostnames, or raw driver errors.
 */
export async function evaluateHostedPairingPreflight(
    options: Omit<RunHostedPreflightOptions, 'writeStdout'> = {},
): Promise<HostedPreflightReport> {
    const env = options.env ?? process.env;
    const createSql = options.createSql ?? defaultCreateNeonSql;
    const checks: HostedPreflightCheck[] = [];

    // 1. Feature flag must be explicitly enabled ("1").
    const flagEnabled = env[HOSTED_PAIRING_ENABLED_ENV] === '1';
    checks.push({
        name: HOSTED_PAIRING_ENABLED_ENV,
        status: flagEnabled ? 'ok' : 'falta',
        detail: flagEnabled ? 'enabled ("1")' : 'must be set to "1"',
    });

    // 2. Exact https:// allowed origins (no http://, paths, or wildcards in preview/production).
    const rawOrigins = (env[HOSTED_PAIRING_ORIGINS_ENV] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
    const originsValid = rawOrigins.length > 0 && rawOrigins.every(isExactHttpsOrigin);
    checks.push({
        name: HOSTED_PAIRING_ORIGINS_ENV,
        status: originsValid ? 'ok' : 'falta',
        detail:
            rawOrigins.length === 0
                ? 'missing allowed origins'
                : originsValid
                  ? `${rawOrigins.length} exact https:// origin(s)`
                  : 'all preview origins must be exact https:// origins (no http://, paths, or *)',
    });

    // 3. Database URL presence (report variable name only, never its value).
    const hasPrimaryDb = Boolean(env[HOSTED_PAIRING_DATABASE_URL_ENV]?.trim());
    const hasFallbackDb = Boolean(env[NETLIFY_DATABASE_URL_ENV]?.trim());
    const databaseUrl = resolveHostedPairingDatabaseUrl(env);
    checks.push({
        name: `${HOSTED_PAIRING_DATABASE_URL_ENV} | ${NETLIFY_DATABASE_URL_ENV}`,
        status: databaseUrl ? 'ok' : 'falta',
        detail: hasPrimaryDb
            ? `present via ${HOSTED_PAIRING_DATABASE_URL_ENV}`
            : hasFallbackDb
              ? `present via ${NETLIFY_DATABASE_URL_ENV}`
              : 'missing database URL variable',
    });

    // 4 & 5. Database connectivity and required schema tables/indexes.
    if (!databaseUrl) {
        checks.push({
            name: 'postgres_connection',
            status: 'falta',
            detail: 'skipped (no database URL)',
        });
        checks.push({
            name: 'postgres_schema_tables',
            status: 'falta',
            detail: 'skipped (no database URL)',
        });
    } else {
        let sql: HostedSqlExecutor | null = null;
        let connected = false;
        try {
            sql = await createSql(databaseUrl);
            const ping = await sql.query<{ ok: number }>('SELECT 1 AS ok');
            connected = ping.rows.length === 1 && Number(ping.rows[0].ok) === 1;
        } catch {
            connected = false;
        }
        checks.push({
            name: 'postgres_connection',
            status: connected ? 'ok' : 'falta',
            detail: connected ? 'reachable (SELECT 1)' : 'connection failed (redacted)',
        });

        if (!connected || !sql) {
            checks.push({
                name: 'postgres_schema_tables',
                status: 'falta',
                detail: 'skipped (database unreachable)',
            });
        } else {
            try {
                const tableRes = await sql.query<{ table_name: string }>(
                    `SELECT table_name
                     FROM information_schema.tables
                     WHERE table_schema = 'public'`,
                );
                const indexRes = await sql.query<{ indexname: string }>(
                    `SELECT indexname
                     FROM pg_indexes
                     WHERE schemaname = 'public'`,
                );
                const foundTables = new Set(tableRes.rows.map((r) => r.table_name));
                const foundIndexes = new Set(indexRes.rows.map((r) => r.indexname));
                const missingTables = REQUIRED_HOSTED_POSTGRES_TABLES.filter((t) => !foundTables.has(t));
                const missingIndexes = REQUIRED_HOSTED_POSTGRES_INDEXES.filter((idx) => !foundIndexes.has(idx));
                const allPresent = missingTables.length === 0 && missingIndexes.length === 0;
                checks.push({
                    name: 'postgres_schema_tables',
                    status: allPresent ? 'ok' : 'falta',
                    detail: allPresent
                        ? `${REQUIRED_HOSTED_POSTGRES_TABLES.length} tables + required unique indexes present`
                        : `missing ${[...missingTables, ...missingIndexes].join(', ')} (run postgresMigrate.ts)`,
                });
            } catch {
                checks.push({
                    name: 'postgres_schema_tables',
                    status: 'falta',
                    detail: 'could not inspect schema catalog (redacted)',
                });
            }
        }
    }

    // 6. Rate-limit HMAC secret length (never print secret value or exact length).
    const rawSecret = env[HOSTED_PAIRING_RATE_KEY_SECRET_ENV]?.trim() ?? '';
    const secretOk = rawSecret.length >= MIN_HOSTED_RATE_KEY_SECRET_LENGTH;
    checks.push({
        name: HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
        status: secretOk ? 'ok' : 'falta',
        detail:
            rawSecret.length === 0
                ? 'missing secret'
                : secretOk
                  ? `configured (>= ${MIN_HOSTED_RATE_KEY_SECRET_LENGTH} chars)`
                  : `too short (requires >= ${MIN_HOSTED_RATE_KEY_SECRET_LENGTH} chars)`,
    });

    // 7. Proxy / server-only configuration check.
    const rawProxyFlag = env[HOSTED_PAIRING_TRUST_PROXY_ENV]?.trim();
    const proxyFlagValid = rawProxyFlag === undefined || rawProxyFlag === '' || rawProxyFlag === '1';
    const leakedPublicKeys = findForbiddenPublicEnvKeys(env);
    const proxyEffective = Boolean(databaseUrl) || rawProxyFlag === '1';
    const proxyOk = proxyFlagValid && proxyEffective && leakedPublicKeys.length === 0;
    let proxyDetail: string;
    if (leakedPublicKeys.length > 0) {
        proxyDetail = `forbidden client-exposed env var(s): ${leakedPublicKeys.join(', ')}`;
    } else if (!proxyFlagValid) {
        proxyDetail = `${HOSTED_PAIRING_TRUST_PROXY_ENV} must be "1" or unset`;
    } else if (!proxyEffective) {
        proxyDetail = `proxy TLS trust inactive (configure DB URL or ${HOSTED_PAIRING_TRUST_PROXY_ENV}=1)`;
    } else {
        proxyDetail = `X-Forwarded-Proto https + ${NETLIFY_CLIENT_IP_HEADER} ready`;
    }
    checks.push({
        name: 'proxy_and_env_isolation',
        status: proxyOk ? 'ok' : 'falta',
        detail: proxyDetail,
    });

    return {
        ok: checks.every((c) => c.status === 'ok'),
        checks,
    };
}

export function formatHostedPreflightTable(report: HostedPreflightReport, summaryOverride?: string): string {
    const nameWidth = Math.max('COMPROBACIÓN'.length, ...report.checks.map((c) => c.name.length));
    const statusWidth = 'ESTADO'.length;
    const header = `${'COMPROBACIÓN'.padEnd(nameWidth)}  ${'ESTADO'.padEnd(statusWidth)}  DETALLE`;
    const divider = `${'-'.repeat(nameWidth)}  ${'-'.repeat(statusWidth)}  ${'-'.repeat(24)}`;
    const rows = report.checks.map(
        (c) => `${c.name.padEnd(nameWidth)}  ${c.status.padEnd(statusWidth)}  ${c.detail}`,
    );
    const summary = report.ok
        ? 'Resultado preflight: OK (listo para Deploy Preview).'
        : 'Resultado preflight: FALTA (corrige las filas marcadas antes de activar el preview).';
    return [header, divider, ...rows, divider, summaryOverride ?? summary].join('\n') + '\n';
}

export async function runHostedPairingPreflightCli(options: RunHostedPreflightOptions = {}): Promise<number> {
    const writeStdout = options.writeStdout ?? ((line: string) => process.stdout.write(line));
    const report = await evaluateHostedPairingPreflight({
        env: options.env,
        createSql: options.createSql,
    });
    writeStdout(formatHostedPreflightTable(report));
    return report.ok ? 0 : 1;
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
    void runHostedPairingPreflightCli().then((code) => {
        process.exitCode = code;
    });
}
