import {
    storedHostedSessionSchema,
    type HostedCreateSessionOptions,
    type HostedPairingStore,
    type HostedSessionExpiryOptions,
    type HostedStoreMutationResult,
    type StoredHostedSession,
} from './store';
import {
    HostedPairingError,
    type HostedRateLimitAction,
    type HostedRateLimitDecision,
    type HostedRateLimiter,
} from './types';

const SAFE_SQL_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Minimal parameterized SQL query result compatible with `@neondatabase/serverless`
 * (HTTP `neon()`), `@electric-sql/pglite` (`PGlite`), and `pg`.
 */
export interface HostedSqlQueryResult<Row = Record<string, unknown>> {
    rows: Row[];
    rowCount?: number | null;
    affectedRows?: number | null;
}

/**
 * Minimal stateless parameterized SQL executor.
 * Satisfied directly by `PGlite` and by `@neondatabase/serverless` HTTP `neon()`
 * via `createNeonHttpSqlExecutor` — requires no persistent sockets or interactive transactions.
 */
export interface HostedSqlExecutor {
    query<Row = Record<string, unknown>>(
        text: string,
        params?: unknown[],
    ): Promise<HostedSqlQueryResult<Row>>;
}

/**
 * Subset of the Neon HTTP function returned by `neon(connectionString)` in
 * `@neondatabase/serverless`.
 */
export interface NeonHttpQueryClient {
    query?(
        text: string,
        params?: unknown[],
        options?: { fullResults?: boolean },
    ): PromiseLike<Record<string, unknown>[] | { rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

export interface HostedPairingPostgresSchemaOptions {
    sessionsTable?: string;
    rateLimitsTable?: string;
}

function assertSqlIdentifier(name: string, label: string): string {
    if (!SAFE_SQL_IDENTIFIER.test(name)) {
        throw new Error(`Invalid SQL identifier for ${label}: use lowercase letters, digits, and underscores only.`);
    }
    return name;
}

/**
 * Build the ordered list of idempotent PostgreSQL DDL statements (one statement per call,
 * compatible with stateless Neon HTTP `.query()` and PGlite).
 */
export function buildHostedPairingPostgresDdl(options: HostedPairingPostgresSchemaOptions = {}): string[] {
    const sessionsTable = assertSqlIdentifier(options.sessionsTable ?? 'hosted_pairing_sessions', 'sessionsTable');
    const rateLimitsTable = assertSqlIdentifier(options.rateLimitsTable ?? 'hosted_pairing_rate_limits', 'rateLimitsTable');
    return [
        `CREATE TABLE IF NOT EXISTS ${sessionsTable} (
            session_id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            slot_index INTEGER NOT NULL CHECK (slot_index >= 0),
            pair_code_hash TEXT,
            client_token_hash TEXT,
            pair_expires_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            last_browser_sync_at BIGINT NOT NULL,
            data TEXT NOT NULL
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${sessionsTable}_pair_code_hash_uidx
            ON ${sessionsTable} (pair_code_hash)
            WHERE pair_code_hash IS NOT NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${sessionsTable}_slot_index_uidx
            ON ${sessionsTable} (slot_index)`,
        `CREATE INDEX IF NOT EXISTS ${sessionsTable}_expiry_idx
            ON ${sessionsTable} (expires_at, last_browser_sync_at, pair_expires_at)`,
        `CREATE TABLE IF NOT EXISTS ${rateLimitsTable} (
            bucket_key TEXT PRIMARY KEY,
            count INTEGER NOT NULL,
            reset_at BIGINT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS ${rateLimitsTable}_reset_idx
            ON ${rateLimitsTable} (reset_at)`,
    ];
}

/** Reference idempotent PostgreSQL schema SQL for documentation and manual inspection. */
export const HOSTED_PAIRING_POSTGRES_SCHEMA_SQL = buildHostedPairingPostgresDdl()
    .map((statement) => `${statement};`)
    .join('\n\n');

/**
 * Run all idempotent schema migrations sequentially using any `HostedSqlExecutor`
 * (Neon HTTP or PGlite). Safe to invoke repeatedly.
 */
export async function migrateHostedPairingPostgres(
    sql: HostedSqlExecutor,
    options: HostedPairingPostgresSchemaOptions = {},
): Promise<void> {
    const statements = buildHostedPairingPostgresDdl(options);
    for (const statement of statements) {
        await sql.query(statement);
    }
}

/**
 * Adapt a `@neondatabase/serverless` HTTP `neon(connectionString)` client to `HostedSqlExecutor`.
 */
export function createNeonHttpSqlExecutor(neonClient: NeonHttpQueryClient): HostedSqlExecutor {
    if (!neonClient || typeof neonClient.query !== 'function') {
        throw new Error('Expected a Neon HTTP sql client exposing .query(text, params).');
    }
    const runQuery = neonClient.query.bind(neonClient);
    return {
        async query<Row = Record<string, unknown>>(
            text: string,
            params: unknown[] = [],
        ): Promise<HostedSqlQueryResult<Row>> {
            const raw = await runQuery(text, params, { fullResults: true });
            if (Array.isArray(raw)) {
                return { rows: raw as Row[], rowCount: raw.length };
            }
            const rows = Array.isArray(raw.rows) ? (raw.rows as Row[]) : [];
            const rowCount = typeof raw.rowCount === 'number' ? raw.rowCount : rows.length;
            return { rows, rowCount };
        },
    };
}

function getPgErrorCode(error: unknown): string | undefined {
    if (typeof error !== 'object' || error === null) return undefined;
    if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
        return (error as { code: string }).code;
    }
    if ('cause' in error) {
        return getPgErrorCode((error as { cause?: unknown }).cause);
    }
    return undefined;
}

function getPgConstraintName(error: unknown): string | undefined {
    if (typeof error !== 'object' || error === null) return undefined;
    if ('constraint' in error && typeof (error as { constraint?: unknown }).constraint === 'string') {
        return (error as { constraint: string }).constraint;
    }
    if ('detail' in error && typeof (error as { detail?: unknown }).detail === 'string') {
        return (error as { detail: string }).detail;
    }
    if ('cause' in error) {
        return getPgConstraintName((error as { cause?: unknown }).cause);
    }
    return undefined;
}

function storageUnavailableError(): HostedPairingError {
    return new HostedPairingError('storage_unavailable', 'Hosted studio pairing storage is unavailable.', 503);
}

function effectiveRowCount(result: HostedSqlQueryResult<unknown>): number {
    if (result.rows.length > 0) return result.rows.length;
    if (typeof result.rowCount === 'number') return result.rowCount;
    if (typeof result.affectedRows === 'number') return result.affectedRows;
    return 0;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

interface SessionRow {
    version: number | string;
    data: unknown;
}

function decodeSessionRow(row: SessionRow): StoredHostedSession {
    let rawData: unknown = row.data;
    if (typeof rawData === 'string') {
        try {
            rawData = JSON.parse(rawData) as unknown;
        } catch {
            throw new HostedPairingError('store_corrupt', 'The persisted pairing session JSON is malformed.', 500);
        }
    }
    const parsed = storedHostedSessionSchema.safeParse(rawData);
    if (!parsed.success) {
        throw new HostedPairingError('store_corrupt', 'The persisted pairing session failed schema validation.', 500);
    }
    const rowVersion = Number(row.version);
    if (!Number.isSafeInteger(rowVersion) || rowVersion !== parsed.data.version) {
        throw new HostedPairingError('store_corrupt', 'The persisted pairing session version metadata is inconsistent.', 500);
    }
    return structuredClone(parsed.data) as StoredHostedSession;
}

export interface PostgresHostedPairingStoreOptions {
    /** Stateless parameterized SQL executor (`createNeonHttpSqlExecutor(neon(url))` or `PGlite`). */
    sql: HostedSqlExecutor;
    /** Target sessions table name (default `hosted_pairing_sessions`). */
    tableName?: string;
    /** Maximum optimistic CAS / slot-allocation retry attempts (default `12`). */
    maxCasRetries?: number;
}

/**
 * Durable serverless PostgreSQL implementation of `HostedPairingStore`.
 *
 * Uses strictly stateless single-statement SQL over `HostedSqlExecutor` (no sockets,
 * no interactive transactions) so the exact same code runs on Neon HTTP (`@neondatabase/serverless`)
 * and PGlite (`@electric-sql/pglite`):
 * - `redeemByCodeHash` and `updateSession` enforce optimistic CAS on `version` (plus
 *   `AND pair_code_hash = $10` on redeem) with bounded retries.
 * - `createSession` guarantees strict `maxActiveSessions` even under concurrent `READ COMMITTED`
 *   requests via a unique `slot_index` in `[0, maxActiveSessions - 1]` backed by a `UNIQUE` index.
 * - Persists only the SHA-256 secret hashes already generated by `HostedPairingService`.
 * - Fails closed on corrupt JSON/schema (`500 store_corrupt`) and maps missing tables (`42P01`)
 *   or backend failures to redacted `503 storage_unavailable` without leaking connection URLs.
 */
export class PostgresHostedPairingStore implements HostedPairingStore {
    private readonly sql: HostedSqlExecutor;
    private readonly table: string;
    private readonly maxCasRetries: number;

    constructor(options: PostgresHostedPairingStoreOptions) {
        if (!options?.sql || typeof options.sql.query !== 'function') {
            throw new Error('PostgresHostedPairingStore requires a sql executor with .query().');
        }
        this.sql = options.sql;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_sessions', 'tableName');
        const retries = options.maxCasRetries ?? 12;
        if (!Number.isSafeInteger(retries) || retries < 1 || retries > 64) {
            throw new Error('PostgresHostedPairingStore option "maxCasRetries" must be an integer between 1 and 64.');
        }
        this.maxCasRetries = retries;
    }

    private async exec<Row = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<HostedSqlQueryResult<Row>> {
        try {
            return await this.sql.query<Row>(text, params);
        } catch (error) {
            if (error instanceof HostedPairingError) throw error;
            // Never leak raw connection URLs, hostnames, or SQL details to callers.
            throw storageUnavailableError();
        }
    }

    async createSession(session: StoredHostedSession, options: HostedCreateSessionOptions): Promise<void> {
        const validated = storedHostedSessionSchema.parse(structuredClone(session)) as StoredHostedSession;
        const maxActive = options.maxActiveSessions;
        if (!Number.isSafeInteger(maxActive) || maxActive <= 0) {
            throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
        }

        await this.pruneExpired(options);

        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const startOffset = Math.floor(Math.random() * maxActive);
            try {
                const inserted = await this.sql.query<{ session_id: string }>(
                    `INSERT INTO ${this.table} (
                        session_id, project_id, version, slot_index, pair_code_hash, client_token_hash,
                        pair_expires_at, expires_at, last_browser_sync_at, data
                    )
                    SELECT $1, $2, $3, s.slot, $4, $5, $6, $7, $8, $9
                    FROM generate_series(0, $10::int - 1) AS s(slot)
                    WHERE NOT EXISTS (
                        SELECT 1 FROM ${this.table} WHERE slot_index = s.slot
                    )
                      AND (SELECT COUNT(*) FROM ${this.table}) < $10::int
                    ORDER BY ((s.slot + $11::int) % $10::int)
                    LIMIT 1
                    RETURNING session_id`,
                    [
                        validated.sessionId,
                        validated.projectId,
                        validated.version,
                        validated.pairCodeHash ?? null,
                        validated.clientTokenHash ?? null,
                        validated.pairExpiresAt,
                        validated.expiresAt,
                        validated.lastBrowserSyncAt,
                        JSON.stringify(validated),
                        maxActive,
                        startOffset,
                    ],
                );
                if (effectiveRowCount(inserted) === 1) {
                    return;
                }
                throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
            } catch (error) {
                if (error instanceof HostedPairingError) throw error;
                if (getPgErrorCode(error) === '23505') {
                    const constraint = getPgConstraintName(error) ?? '';
                    const isSlotCollision =
                        constraint.includes('slot_index') ||
                        (!constraint.includes('pkey') &&
                            !constraint.includes('session_id') &&
                            !constraint.includes('pair_code_hash') &&
                            (await this.getSession(validated.sessionId)) === null);
                    if (isSlotCollision && attempt + 1 < this.maxCasRetries) {
                        await delay(3 + Math.floor(Math.random() * 10));
                        continue;
                    }
                    if (!isSlotCollision) {
                        throw new HostedPairingError('session_conflict', 'A pairing session with this ID already exists.', 409);
                    }
                    throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
                }
                throw storageUnavailableError();
            }
        }

        throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
    }

    async getSession(sessionId: string): Promise<StoredHostedSession | null> {
        const result = await this.exec<SessionRow>(
            `SELECT version, data FROM ${this.table} WHERE session_id = $1`,
            [sessionId],
        );
        if (result.rows.length === 0) return null;
        return decodeSessionRow(result.rows[0]);
    }

    async updateSession<T>(
        sessionId: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const found = await this.exec<SessionRow>(
                `SELECT version, data FROM ${this.table} WHERE session_id = $1`,
                [sessionId],
            );
            const current = found.rows.length > 0 ? decodeSessionRow(found.rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') {
                return outcome.result;
            }
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.exec<{ session_id: string }>(
                    `DELETE FROM ${this.table} WHERE session_id = $1 AND version = $2 RETURNING session_id`,
                    [sessionId, previousVersion],
                );
                if (effectiveRowCount(deleted) === 1) return outcome.result;
            } else {
                if (!current) {
                    throw storageUnavailableError();
                }
                const nextSession = storedHostedSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedSession;
                const updated = await this.exec<{ version: number }>(
                    `UPDATE ${this.table}
                     SET version = $2,
                         pair_code_hash = $3,
                         client_token_hash = $4,
                         pair_expires_at = $5,
                         expires_at = $6,
                         last_browser_sync_at = $7,
                         data = $8
                     WHERE session_id = $1 AND version = $9
                     RETURNING version`,
                    [
                        sessionId,
                        nextSession.version,
                        nextSession.pairCodeHash ?? null,
                        nextSession.clientTokenHash ?? null,
                        nextSession.pairExpiresAt,
                        nextSession.expiresAt,
                        nextSession.lastBrowserSyncAt,
                        JSON.stringify(nextSession),
                        previousVersion,
                    ],
                );
                if (effectiveRowCount(updated) === 1) return outcome.result;
            }

            if (attempt + 1 < this.maxCasRetries) {
                await delay(4 + Math.floor(Math.random() * 12));
            }
        }

        throw storageUnavailableError();
    }

    async redeemByCodeHash<T>(
        pairCodeHash: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const found = await this.exec<SessionRow>(
                `SELECT version, data FROM ${this.table} WHERE pair_code_hash = $1`,
                [pairCodeHash],
            );
            const current = found.rows.length > 0 ? decodeSessionRow(found.rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') {
                return outcome.result;
            }
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.exec<{ session_id: string }>(
                    `DELETE FROM ${this.table} WHERE session_id = $1 AND version = $2 RETURNING session_id`,
                    [current.sessionId, previousVersion],
                );
                if (effectiveRowCount(deleted) === 1) return outcome.result;
            } else {
                if (!current) {
                    throw storageUnavailableError();
                }
                const nextSession = storedHostedSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedSession;
                const updated = await this.exec<{ version: number }>(
                    `UPDATE ${this.table}
                     SET version = $2,
                         pair_code_hash = $3,
                         client_token_hash = $4,
                         pair_expires_at = $5,
                         expires_at = $6,
                         last_browser_sync_at = $7,
                         data = $8
                     WHERE session_id = $1 AND version = $9 AND pair_code_hash = $10
                     RETURNING version`,
                    [
                        current.sessionId,
                        nextSession.version,
                        nextSession.pairCodeHash ?? null,
                        nextSession.clientTokenHash ?? null,
                        nextSession.pairExpiresAt,
                        nextSession.expiresAt,
                        nextSession.lastBrowserSyncAt,
                        JSON.stringify(nextSession),
                        previousVersion,
                        pairCodeHash,
                    ],
                );
                if (effectiveRowCount(updated) === 1) return outcome.result;
            }

            if (attempt + 1 < this.maxCasRetries) {
                await delay(4 + Math.floor(Math.random() * 12));
            }
        }

        throw storageUnavailableError();
    }

    async pruneExpired({ now, browserLeaseMs }: HostedSessionExpiryOptions): Promise<number> {
        const result = await this.exec<{ session_id: string }>(
            `DELETE FROM ${this.table}
             WHERE expires_at <= $1
                OR last_browser_sync_at + $2 <= $1
                OR (client_token_hash IS NULL AND pair_expires_at <= $1)
             RETURNING session_id`,
            [now, browserLeaseMs],
        );
        return effectiveRowCount(result);
    }
}

export interface PostgresHostedRateLimiterOptions {
    sql: HostedSqlExecutor;
    tableName?: string;
    windowMs?: number;
    limits?: Partial<Record<HostedRateLimitAction, number>>;
}

const DEFAULT_PG_RATE_LIMITS: Record<HostedRateLimitAction, number> = {
    pair_start: 20,
    pair_redeem: 20,
    owner_sync: 240,
    owner_revoke: 30,
    agent_read: 180,
    agent_draft: 60,
    agent_status: 240,
};

/**
 * Shared PostgreSQL fixed-window rate limiter safe across parallel serverless function instances.
 * Uses a single atomic `INSERT ... ON CONFLICT DO UPDATE` statement per check and maps missing
 * tables or backend errors to redacted `503 storage_unavailable`.
 */
export class PostgresHostedRateLimiter implements HostedRateLimiter {
    private readonly sql: HostedSqlExecutor;
    private readonly table: string;
    private readonly windowMs: number;
    private readonly limits: Record<HostedRateLimitAction, number>;

    constructor(options: PostgresHostedRateLimiterOptions) {
        if (!options?.sql || typeof options.sql.query !== 'function') {
            throw new Error('PostgresHostedRateLimiter requires a sql executor with .query().');
        }
        this.sql = options.sql;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_rate_limits', 'tableName');
        this.windowMs = options.windowMs ?? 60_000;
        this.limits = { ...DEFAULT_PG_RATE_LIMITS, ...options.limits };
    }

    async check({
        key,
        action,
        now,
    }: {
        key: string;
        action: HostedRateLimitAction;
        now: number;
    }): Promise<HostedRateLimitDecision> {
        const bucketKey = `${action}:${key}`;
        const limit = this.limits[action];
        const nextResetAt = now + this.windowMs;

        let result: HostedSqlQueryResult<{ count: number | string; reset_at: number | string }>;
        try {
            result = await this.sql.query<{ count: number | string; reset_at: number | string }>(
                `INSERT INTO ${this.table} (bucket_key, count, reset_at)
                 VALUES ($1, 1, $2)
                 ON CONFLICT (bucket_key) DO UPDATE
                 SET count = CASE WHEN ${this.table}.reset_at <= $3 THEN 1 ELSE ${this.table}.count + 1 END,
                     reset_at = CASE WHEN ${this.table}.reset_at <= $3 THEN $2 ELSE ${this.table}.reset_at END
                 RETURNING count, reset_at`,
                [bucketKey, nextResetAt, now],
            );
        } catch {
            throw storageUnavailableError();
        }

        if (result.rows.length !== 1) {
            throw storageUnavailableError();
        }
        const count = Number(result.rows[0].count);
        const resetAt = Number(result.rows[0].reset_at);
        if (count > limit) {
            return { allowed: false, retryAfterMs: Math.max(0, resetAt - now) };
        }
        return { allowed: true };
    }

    async pruneExpired(now: number): Promise<number> {
        try {
            const result = await this.sql.query<{ bucket_key: string }>(
                `DELETE FROM ${this.table} WHERE reset_at <= $1 RETURNING bucket_key`,
                [now],
            );
            return effectiveRowCount(result);
        } catch {
            throw storageUnavailableError();
        }
    }
}
