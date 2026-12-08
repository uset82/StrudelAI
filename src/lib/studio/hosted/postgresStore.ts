import {
    storedHostedMcpSessionSchema,
    storedHostedSessionSchema,
    type HostedCreateMcpSessionOptions,
    type HostedCreateSessionOptions,
    type HostedMcpStoreMutationResult,
    type HostedPairingStore,
    type HostedSessionExpiryOptions,
    type HostedStoreMutationResult,
    type StoredHostedMcpSession,
    type StoredHostedSession,
} from './store';
import {
    DEFAULT_HOSTED_CLIENT_RATE_LIMITS,
    DEFAULT_HOSTED_GLOBAL_RATE_LIMITS,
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
    mcpSessionsTable?: string;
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
    const mcpSessionsTable = assertSqlIdentifier(options.mcpSessionsTable ?? 'hosted_pairing_mcp_sessions', 'mcpSessionsTable');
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
        `CREATE TABLE IF NOT EXISTS ${mcpSessionsTable} (
            mcp_session_hash TEXT PRIMARY KEY,
            version INTEGER NOT NULL,
            slot_index INTEGER NOT NULL CHECK (slot_index >= 0),
            pairing_session_id TEXT,
            created_at BIGINT NOT NULL,
            unpaired_expires_at BIGINT NOT NULL,
            data TEXT NOT NULL
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${mcpSessionsTable}_slot_index_uidx
            ON ${mcpSessionsTable} (slot_index)`,
        `CREATE INDEX IF NOT EXISTS ${mcpSessionsTable}_expiry_idx
            ON ${mcpSessionsTable} (unpaired_expires_at, pairing_session_id)`,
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

function decodeMcpSessionRow(row: SessionRow): StoredHostedMcpSession {
    let rawData: unknown = row.data;
    if (typeof rawData === 'string') {
        try {
            rawData = JSON.parse(rawData) as unknown;
        } catch {
            throw new HostedPairingError('store_corrupt', 'The persisted MCP session JSON is malformed.', 500);
        }
    }
    const parsed = storedHostedMcpSessionSchema.safeParse(rawData);
    if (!parsed.success) {
        throw new HostedPairingError('store_corrupt', 'The persisted MCP session failed schema validation.', 500);
    }
    const rowVersion = Number(row.version);
    if (!Number.isSafeInteger(rowVersion) || rowVersion !== parsed.data.version) {
        throw new HostedPairingError('store_corrupt', 'The persisted MCP session version metadata is inconsistent.', 500);
    }
    return structuredClone(parsed.data) as StoredHostedMcpSession;
}

export interface PostgresHostedPairingStoreOptions {
    /** Stateless parameterized SQL executor (`createNeonHttpSqlExecutor(neon(url))` or `PGlite`). */
    sql: HostedSqlExecutor;
    /** Target sessions table name (default `hosted_pairing_sessions`). */
    tableName?: string;
    /** Target MCP sessions table name (default `hosted_pairing_mcp_sessions`). */
    mcpTableName?: string;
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
    private readonly mcpTable: string;
    private readonly maxCasRetries: number;

    constructor(options: PostgresHostedPairingStoreOptions) {
        if (!options?.sql || typeof options.sql.query !== 'function') {
            throw new Error('PostgresHostedPairingStore requires a sql executor with .query().');
        }
        this.sql = options.sql;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_sessions', 'tableName');
        this.mcpTable = assertSqlIdentifier(options.mcpTableName ?? 'hosted_pairing_mcp_sessions', 'mcpTableName');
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
        // Best-effort purge of expired unpaired or orphaned MCP sessions if the MCP table exists.
        await this.sql
            .query(
                `DELETE FROM ${this.mcpTable}
                 WHERE (pairing_session_id IS NULL AND unpaired_expires_at <= $1)
                    OR (pairing_session_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM ${this.table} s WHERE s.session_id = ${this.mcpTable}.pairing_session_id
                    ))`,
                [now],
            )
            .catch(() => {});
        return effectiveRowCount(result);
    }

    async createMcpSession(session: StoredHostedMcpSession, options: HostedCreateMcpSessionOptions): Promise<void> {
        const validated = storedHostedMcpSessionSchema.parse(structuredClone(session)) as StoredHostedMcpSession;
        const maxActive = options.maxActiveMcpSessions;
        if (!Number.isSafeInteger(maxActive) || maxActive <= 0) {
            throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
        }

        await this.pruneExpired(options);

        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const startOffset = Math.floor(Math.random() * maxActive);
            try {
                const inserted = await this.sql.query<{ mcp_session_hash: string }>(
                    `INSERT INTO ${this.mcpTable} (
                        mcp_session_hash, version, slot_index, pairing_session_id,
                        created_at, unpaired_expires_at, data
                    )
                    SELECT $1, $2, s.slot, $3, $4, $5, $6
                    FROM generate_series(0, $7::int - 1) AS s(slot)
                    WHERE NOT EXISTS (
                        SELECT 1 FROM ${this.mcpTable} WHERE slot_index = s.slot
                    )
                      AND (SELECT COUNT(*) FROM ${this.mcpTable}) < $7::int
                    ORDER BY ((s.slot + $8::int) % $7::int)
                    LIMIT 1
                    RETURNING mcp_session_hash`,
                    [
                        validated.mcpSessionHash,
                        validated.version,
                        validated.pairingSessionId ?? null,
                        validated.createdAt,
                        validated.unpairedExpiresAt,
                        JSON.stringify(validated),
                        maxActive,
                        startOffset,
                    ],
                );
                if (effectiveRowCount(inserted) === 1) return;
                throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
            } catch (error) {
                if (error instanceof HostedPairingError) throw error;
                if (getPgErrorCode(error) === '23505') {
                    const constraint = getPgConstraintName(error) ?? '';
                    const isSlotCollision =
                        constraint.includes('slot_index') ||
                        (!constraint.includes('pkey') &&
                            !constraint.includes('mcp_session_hash') &&
                            (await this.getMcpSession(validated.mcpSessionHash)) === null);
                    if (isSlotCollision && attempt + 1 < this.maxCasRetries) {
                        await delay(3 + Math.floor(Math.random() * 10));
                        continue;
                    }
                    if (!isSlotCollision) {
                        throw new HostedPairingError('session_conflict', 'An MCP session with this ID already exists.', 409);
                    }
                    throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
                }
                throw storageUnavailableError();
            }
        }

        throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
    }

    async getMcpSession(mcpSessionHash: string): Promise<StoredHostedMcpSession | null> {
        const result = await this.exec<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable} WHERE mcp_session_hash = $1`,
            [mcpSessionHash],
        );
        if (result.rows.length === 0) return null;
        return decodeMcpSessionRow(result.rows[0]);
    }

    async commitPluginPairing(browser: StoredHostedSession, mcp: StoredHostedMcpSession,
        remainingMs: () => number): Promise<boolean> {
        const nextBrowser = storedHostedSessionSchema.parse({ ...browser, version: browser.version + 1 });
        const nextMcp = storedHostedMcpSessionSchema.parse({ ...mcp, version: mcp.version + 1 });
        const remaining = remainingMs();
        if (remaining <= 0) return false;
        // One statement is a transaction even with the stateless Neon HTTP driver. Both
        // row locks must be acquired at the observed versions before either link is written.
        const updated = await this.exec(
            `WITH candidate AS MATERIALIZED (
                 SELECT s.session_id, m.mcp_session_hash FROM ${this.table} s CROSS JOIN ${this.mcpTable} m
                 WHERE s.session_id = $1 AND m.mcp_session_hash = $2 AND s.version = $3 AND m.version = $4
                 FOR UPDATE OF s, m
             ), linked AS (
                 UPDATE ${this.table} s SET version = s.version + 1, pair_code_hash = NULL,
                     client_token_hash = $5, data = $6
                 FROM candidate c WHERE c.session_id = s.session_id
                     AND clock_timestamp() < statement_timestamp() + ($8::double precision * interval '1 millisecond')
                 RETURNING s.session_id
             )
             UPDATE ${this.mcpTable} m SET version = m.version + 1, pairing_session_id = c.session_id, data = $7
             FROM candidate c JOIN linked l ON l.session_id = c.session_id
             WHERE m.mcp_session_hash = c.mcp_session_hash RETURNING m.version`,
            [browser.sessionId, mcp.mcpSessionHash, browser.version, mcp.version, nextBrowser.clientTokenHash,
                JSON.stringify(nextBrowser), JSON.stringify(nextMcp), remaining],
        );
        return effectiveRowCount(updated) === 1;
    }

    async updateMcpSession<T>(
        mcpSessionHash: string,
        mutate: (session: StoredHostedMcpSession | null) => HostedMcpStoreMutationResult<T>,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const found = await this.exec<SessionRow>(
                `SELECT version, data FROM ${this.mcpTable} WHERE mcp_session_hash = $1`,
                [mcpSessionHash],
            );
            const current = found.rows.length > 0 ? decodeMcpSessionRow(found.rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') return outcome.result;
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.exec<{ mcp_session_hash: string }>(
                    `DELETE FROM ${this.mcpTable} WHERE mcp_session_hash = $1 AND version = $2 RETURNING mcp_session_hash`,
                    [mcpSessionHash, previousVersion],
                );
                if (effectiveRowCount(deleted) === 1) return outcome.result;
            } else {
                if (!current) throw storageUnavailableError();
                const nextSession = storedHostedMcpSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedMcpSession;
                const updated = await this.exec<{ version: number }>(
                    `UPDATE ${this.mcpTable}
                     SET version = $2,
                         pairing_session_id = $3,
                         unpaired_expires_at = $4,
                         data = $5
                     WHERE mcp_session_hash = $1 AND version = $6
                     RETURNING version`,
                    [
                        mcpSessionHash,
                        nextSession.version,
                        nextSession.pairingSessionId ?? null,
                        nextSession.unpairedExpiresAt,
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

    async deleteMcpSession(mcpSessionHash: string): Promise<boolean> {
        const deleted = await this.exec<{ mcp_session_hash: string }>(
            `DELETE FROM ${this.mcpTable} WHERE mcp_session_hash = $1 RETURNING mcp_session_hash`,
            [mcpSessionHash],
        );
        return effectiveRowCount(deleted) === 1;
    }

    async listPendingMcpPairRequests(now: number): Promise<StoredHostedMcpSession[]> {
        const result = await this.exec<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable}
             WHERE pairing_session_id IS NULL AND unpaired_expires_at > $1`,
            [now],
        );
        const out: StoredHostedMcpSession[] = [];
        for (const row of result.rows) {
            const decoded = decodeMcpSessionRow(row);
            const pairExp = decoded.idePairRequest?.expiresAt ?? decoded.unpairedExpiresAt;
            if (decoded.idePairRequest?.status === 'pending' && pairExp > now) {
                out.push(decoded);
            }
        }
        return out;
    }

    async findMcpSessionByPairRequestId(requestId: string): Promise<StoredHostedMcpSession | null> {
        const result = await this.exec<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable}`,
            [],
        );
        for (const row of result.rows) {
            const decoded = decodeMcpSessionRow(row);
            if (decoded.idePairRequest?.requestId === requestId) {
                return decoded;
            }
        }
        return null;
    }
}

export interface PostgresHostedRateLimiterOptions {
    sql: HostedSqlExecutor;
    tableName?: string;
    windowMs?: number;
    limits?: Partial<Record<HostedRateLimitAction, number>>;
    globalLimits?: Partial<Record<HostedRateLimitAction, number>>;
    /** Enable bounded automatic pruning of expired windows (default `true`). */
    autoPrune?: boolean;
    /** Minimum time elapsed before automatic pruning runs again on this instance (default `60_000` ms). */
    pruneIntervalMs?: number;
    /** Number of allowed checks on this instance before running a bounded prune (default `64`). */
    pruneEveryChecks?: number;
    /** Maximum expired rows deleted per automatic prune cycle (default `500`). */
    pruneBatchLimit?: number;
}

const DEFAULT_RATE_LIMIT_PRUNE_INTERVAL_MS = 60_000;
const DEFAULT_RATE_LIMIT_PRUNE_EVERY_CHECKS = 64;
const DEFAULT_RATE_LIMIT_PRUNE_BATCH_LIMIT = 500;

function assertPositiveRateLimitInt(name: string, value: number): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`PostgresHostedRateLimiter option "${name}" must be a positive integer.`);
    }
    return value;
}

interface CombinedRateLimitRow {
    client_count: number | string;
    client_reset_at: number | string;
    global_count: number | string | null;
    global_reset_at: number | string | null;
}

/**
 * Shared PostgreSQL fixed-window rate limiter safe across parallel serverless function instances.
 *
 * - Enforces both a per-client bucket (`<action>:c:<key>`) and a higher global backup bucket
 *   (`<action>:global`) in a **single atomic CTE statement** per check.
 * - Per-client denial short-circuits the global CTE so a single abusive client cannot exhaust
 *   the global backup bucket for honest clients.
 * - Automatically prunes expired rows in bounded batches (`LIMIT pruneBatchLimit`) on a periodic
 *   interval / check-count cadence (and once on cold-start `pair_start`) without adding a `DELETE`
 *   query to every request.
 * - Maps missing tables or backend errors to redacted `503 storage_unavailable`.
 */
export class PostgresHostedRateLimiter implements HostedRateLimiter {
    private readonly sql: HostedSqlExecutor;
    private readonly table: string;
    private readonly windowMs: number;
    private readonly limits: Record<HostedRateLimitAction, number>;
    private readonly globalLimits: Record<HostedRateLimitAction, number>;
    private readonly autoPrune: boolean;
    private readonly pruneIntervalMs: number;
    private readonly pruneEveryChecks: number;
    private readonly pruneBatchLimit: number;
    private lastPruneAt: number | null = null;
    private checksSincePrune = 0;
    private pruning = false;

    constructor(options: PostgresHostedRateLimiterOptions) {
        if (!options?.sql || typeof options.sql.query !== 'function') {
            throw new Error('PostgresHostedRateLimiter requires a sql executor with .query().');
        }
        this.sql = options.sql;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_rate_limits', 'tableName');
        this.windowMs = assertPositiveRateLimitInt('windowMs', options.windowMs ?? 60_000);
        this.autoPrune = options.autoPrune ?? true;
        this.pruneIntervalMs = assertPositiveRateLimitInt(
            'pruneIntervalMs',
            options.pruneIntervalMs ?? DEFAULT_RATE_LIMIT_PRUNE_INTERVAL_MS,
        );
        this.pruneEveryChecks = assertPositiveRateLimitInt(
            'pruneEveryChecks',
            options.pruneEveryChecks ?? DEFAULT_RATE_LIMIT_PRUNE_EVERY_CHECKS,
        );
        this.pruneBatchLimit = assertPositiveRateLimitInt(
            'pruneBatchLimit',
            options.pruneBatchLimit ?? DEFAULT_RATE_LIMIT_PRUNE_BATCH_LIMIT,
        );

        const clientLimits: Record<HostedRateLimitAction, number> = {
            ...DEFAULT_HOSTED_CLIENT_RATE_LIMITS,
            ...options.limits,
        };
        const resolvedGlobalLimits = {} as Record<HostedRateLimitAction, number>;
        for (const action of Object.keys(DEFAULT_HOSTED_CLIENT_RATE_LIMITS) as HostedRateLimitAction[]) {
            const clientLimit = assertPositiveRateLimitInt(`limits.${action}`, clientLimits[action]);
            const explicitGlobal = options.globalLimits?.[action];
            const globalLimit =
                explicitGlobal !== undefined
                    ? explicitGlobal
                    : Math.max(DEFAULT_HOSTED_GLOBAL_RATE_LIMITS[action], clientLimit);
            if (!Number.isSafeInteger(globalLimit) || globalLimit < clientLimit) {
                throw new Error(
                    `PostgresHostedRateLimiter global backup limit for "${action}" must be an integer >= per-client limit (${clientLimit}).`,
                );
            }
            resolvedGlobalLimits[action] = globalLimit;
        }
        this.limits = clientLimits;
        this.globalLimits = resolvedGlobalLimits;
    }

    private shouldRunAutoPrune(action: HostedRateLimitAction, now: number, allowed: boolean): boolean {
        if (!this.autoPrune || this.pruning) return false;
        if (this.lastPruneAt === null) {
            if (action === 'pair_start' && allowed) {
                return true;
            }
            this.lastPruneAt = now;
            this.checksSincePrune = allowed ? 1 : 0;
            return false;
        }
        if (allowed) {
            this.checksSincePrune += 1;
        }
        if (now - this.lastPruneAt >= this.pruneIntervalMs) {
            return true;
        }
        return allowed && this.checksSincePrune >= this.pruneEveryChecks;
    }

    private async runBoundedAutoPrune(now: number): Promise<void> {
        this.pruning = true;
        this.lastPruneAt = now;
        this.checksSincePrune = 0;
        try {
            await this.pruneExpired(now, this.pruneBatchLimit);
        } catch {
            // Best-effort maintenance must never fail an otherwise valid request.
        } finally {
            this.pruning = false;
        }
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
        const clientBucketKey = `${action}:c:${key}`;
        const globalBucketKey = `${action}:global`;
        const clientLimit = this.limits[action];
        const globalLimit = this.globalLimits[action];
        const nextResetAt = now + this.windowMs;

        let result: HostedSqlQueryResult<CombinedRateLimitRow>;
        try {
            result = await this.sql.query<CombinedRateLimitRow>(
                `WITH client_bucket AS (
                    INSERT INTO ${this.table} (bucket_key, count, reset_at)
                    VALUES ($1, 1, $2)
                    ON CONFLICT (bucket_key) DO UPDATE
                    SET count = CASE
                            WHEN ${this.table}.reset_at <= $3 THEN 1
                            WHEN ${this.table}.count > $5 THEN ${this.table}.count
                            ELSE ${this.table}.count + 1
                        END,
                        reset_at = CASE
                            WHEN ${this.table}.reset_at <= $3 THEN $2
                            ELSE ${this.table}.reset_at
                        END
                    RETURNING count, reset_at
                ),
                global_bucket AS (
                    INSERT INTO ${this.table} (bucket_key, count, reset_at)
                    SELECT $4, 1, $2
                    FROM client_bucket
                    WHERE client_bucket.count <= $5
                    ON CONFLICT (bucket_key) DO UPDATE
                    SET count = CASE
                            WHEN ${this.table}.reset_at <= $3 THEN 1
                            WHEN ${this.table}.count > $6 THEN ${this.table}.count
                            ELSE ${this.table}.count + 1
                        END,
                        reset_at = CASE
                            WHEN ${this.table}.reset_at <= $3 THEN $2
                            ELSE ${this.table}.reset_at
                        END
                    RETURNING count, reset_at
                )
                SELECT
                    c.count AS client_count,
                    c.reset_at AS client_reset_at,
                    g.count AS global_count,
                    g.reset_at AS global_reset_at
                FROM client_bucket c
                LEFT JOIN global_bucket g ON TRUE`,
                [clientBucketKey, nextResetAt, now, globalBucketKey, clientLimit, globalLimit],
            );
        } catch {
            throw storageUnavailableError();
        }

        if (result.rows.length !== 1) {
            throw storageUnavailableError();
        }

        const row = result.rows[0];
        const clientCount = Number(row.client_count);
        const clientResetAt = Number(row.client_reset_at);
        let decision: HostedRateLimitDecision;
        if (clientCount > clientLimit) {
            decision = { allowed: false, retryAfterMs: Math.max(0, clientResetAt - now) };
        } else {
            if (row.global_count === null || row.global_reset_at === null) {
                throw storageUnavailableError();
            }
            const globalCount = Number(row.global_count);
            const globalResetAt = Number(row.global_reset_at);
            if (globalCount > globalLimit) {
                decision = { allowed: false, retryAfterMs: Math.max(0, globalResetAt - now) };
            } else {
                decision = { allowed: true };
            }
        }

        if (this.shouldRunAutoPrune(action, now, decision.allowed)) {
            await this.runBoundedAutoPrune(now);
        }

        return decision;
    }

    async pruneExpired(now: number, maxRows?: number): Promise<number> {
        try {
            if (maxRows !== undefined) {
                const bounded = assertPositiveRateLimitInt('maxRows', maxRows);
                const result = await this.sql.query<{ bucket_key: string }>(
                    `DELETE FROM ${this.table}
                     WHERE bucket_key IN (
                         SELECT bucket_key
                         FROM ${this.table}
                         WHERE reset_at <= $1
                         ORDER BY reset_at ASC
                         LIMIT $2
                     )
                     RETURNING bucket_key`,
                    [now, bounded],
                );
                return effectiveRowCount(result);
            }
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
