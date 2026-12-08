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

/** Minimal structural subset of Cloudflare Workers `D1PreparedStatement`. */
export interface D1PreparedStatementLike {
    bind(...values: unknown[]): D1PreparedStatementLike;
    all<T = Record<string, unknown>>(): Promise<{
        results?: T[];
        success?: boolean;
        meta?: { changes?: number };
    }>;
    first<T = Record<string, unknown>>(): Promise<T | null>;
    run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
}

/** Minimal structural subset of Cloudflare Workers `D1Database`. */
export interface D1DatabaseLike {
    prepare(query: string): D1PreparedStatementLike;
    batch<T = Record<string, unknown>>(
        statements: D1PreparedStatementLike[],
    ): Promise<Array<{ results?: T[]; success?: boolean; meta?: { changes?: number } }>>;
}

export interface HostedPairingD1SchemaOptions {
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
 * Build the ordered list of idempotent SQLite / Cloudflare D1 DDL statements
 * matching the PostgreSQL hosted pairing schema.
 */
export function buildHostedPairingD1Ddl(options: HostedPairingD1SchemaOptions = {}): string[] {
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
            pair_expires_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            last_browser_sync_at INTEGER NOT NULL,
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
            created_at INTEGER NOT NULL,
            unpaired_expires_at INTEGER NOT NULL,
            data TEXT NOT NULL
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${mcpSessionsTable}_slot_index_uidx
            ON ${mcpSessionsTable} (slot_index)`,
        `CREATE INDEX IF NOT EXISTS ${mcpSessionsTable}_expiry_idx
            ON ${mcpSessionsTable} (unpaired_expires_at, pairing_session_id)`,
        `CREATE TABLE IF NOT EXISTS ${rateLimitsTable} (
            bucket_key TEXT PRIMARY KEY,
            count INTEGER NOT NULL,
            reset_at INTEGER NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS ${rateLimitsTable}_reset_idx
            ON ${rateLimitsTable} (reset_at)`,
    ];
}

export const HOSTED_PAIRING_D1_SCHEMA_SQL: string = `${buildHostedPairingD1Ddl().join(';\n')};\n`;

export async function migrateHostedPairingD1(
    db: D1DatabaseLike,
    options: HostedPairingD1SchemaOptions = {},
): Promise<void> {
    const statements = buildHostedPairingD1Ddl(options).map((sql) => db.prepare(sql));
    await db.batch(statements);
}

interface SessionRow {
    version: number;
    data: string;
}

interface CodeSessionRow extends SessionRow {
    session_id: string;
}

function storageUnavailableError(): HostedPairingError {
    return new HostedPairingError('storage_unavailable', 'Hosted studio pairing storage is unavailable.', 503);
}

function corruptStoreError(): HostedPairingError {
    return new HostedPairingError('corrupt_store', 'Hosted studio pairing storage is corrupt.', 500);
}

function isUniqueConstraintError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const msg = 'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
    return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY/i.test(msg);
}

function errorMessage(error: unknown): string {
    if (!error || typeof error !== 'object') return String(error);
    return 'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
}

function decodeSessionRow(row: SessionRow): StoredHostedSession {
    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(row.data);
    } catch {
        throw corruptStoreError();
    }
    const parsed = storedHostedSessionSchema.safeParse(parsedJson);
    if (!parsed.success) {
        throw corruptStoreError();
    }
    const version = Number(row.version);
    if (!Number.isSafeInteger(version) || version <= 0 || parsed.data.version !== version) {
        throw corruptStoreError();
    }
    return parsed.data as StoredHostedSession;
}

function decodeMcpSessionRow(row: SessionRow): StoredHostedMcpSession {
    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(row.data);
    } catch {
        throw corruptStoreError();
    }
    const parsed = storedHostedMcpSessionSchema.safeParse(parsedJson);
    if (!parsed.success) {
        throw corruptStoreError();
    }
    const version = Number(row.version);
    if (!Number.isSafeInteger(version) || version <= 0 || parsed.data.version !== version) {
        throw corruptStoreError();
    }
    return parsed.data as StoredHostedMcpSession;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface D1HostedPairingStoreOptions {
    db: D1DatabaseLike;
    tableName?: string;
    mcpTableName?: string;
    maxCasRetries?: number;
}

/**
 * Native Cloudflare D1 (SQLite) durable store for hosted Studio pairing and remote MCP.
 * Mirrors `PostgresHostedPairingStore` invariants (optimistic CAS, atomic slot capacity,
 * single-use pairing code redemption, and atomic `db.batch()` plugin pairing).
 */
export class D1HostedPairingStore implements HostedPairingStore {
    private readonly db: D1DatabaseLike;
    private readonly table: string;
    private readonly mcpTable: string;
    private readonly maxCasRetries: number;

    constructor(options: D1HostedPairingStoreOptions) {
        this.db = options.db;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_sessions', 'tableName');
        this.mcpTable = assertSqlIdentifier(options.mcpTableName ?? 'hosted_pairing_mcp_sessions', 'mcpTableName');
        const retries = options.maxCasRetries ?? 16;
        if (!Number.isInteger(retries) || retries < 1 || retries > 64) {
            throw new Error('D1HostedPairingStore option "maxCasRetries" must be an integer between 1 and 64.');
        }
        this.maxCasRetries = retries;
    }

    private async all<Row = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<Row[]> {
        try {
            const res = await this.db.prepare(sql).bind(...params).all<Row>();
            if (res.success === false) throw storageUnavailableError();
            return res.results ?? [];
        } catch (error) {
            if (error instanceof HostedPairingError) throw error;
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
                const res = await this.db
                    .prepare(
                        `WITH RECURSIVE slots(slot) AS (
                            SELECT 0
                            UNION ALL
                            SELECT slot + 1 FROM slots WHERE slot + 1 < ?10
                        )
                        INSERT INTO ${this.table} (
                            session_id, project_id, version, slot_index, pair_code_hash, client_token_hash,
                            pair_expires_at, expires_at, last_browser_sync_at, data
                        )
                        SELECT ?1, ?2, ?3, s.slot, ?4, ?5, ?6, ?7, ?8, ?9
                        FROM slots s
                        WHERE NOT EXISTS (
                            SELECT 1 FROM ${this.table} WHERE slot_index = s.slot
                        )
                          AND (SELECT COUNT(*) FROM ${this.table}) < ?10
                        ORDER BY ((s.slot + ?11) % ?10)
                        LIMIT 1
                        RETURNING session_id`,
                    )
                    .bind(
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
                    )
                    .all<{ session_id: string }>();
                if (res.success === false) throw storageUnavailableError();
                if ((res.results?.length ?? 0) === 1) return;
                throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
            } catch (error) {
                if (error instanceof HostedPairingError) throw error;
                if (isUniqueConstraintError(error)) {
                    const msg = errorMessage(error);
                    const isSlotCollision =
                        msg.includes('slot_index') ||
                        (!msg.includes('session_id') &&
                            !msg.includes('pair_code_hash') &&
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
        const rows = await this.all<SessionRow>(
            `SELECT version, data FROM ${this.table} WHERE session_id = ?1`,
            [sessionId],
        );
        if (rows.length === 0) return null;
        return decodeSessionRow(rows[0]);
    }

    async updateSession<T>(
        sessionId: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const rows = await this.all<SessionRow>(
                `SELECT version, data FROM ${this.table} WHERE session_id = ?1`,
                [sessionId],
            );
            const current = rows.length > 0 ? decodeSessionRow(rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') return outcome.result;
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.all<{ session_id: string }>(
                    `DELETE FROM ${this.table} WHERE session_id = ?1 AND version = ?2 RETURNING session_id`,
                    [sessionId, previousVersion],
                );
                if (deleted.length === 1) return outcome.result;
            } else {
                if (!current) throw storageUnavailableError();
                const nextSession = storedHostedSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedSession;
                const updated = await this.all<{ version: number }>(
                    `UPDATE ${this.table}
                     SET version = ?2,
                         pair_code_hash = ?3,
                         client_token_hash = ?4,
                         pair_expires_at = ?5,
                         expires_at = ?6,
                         last_browser_sync_at = ?7,
                         data = ?8
                     WHERE session_id = ?1 AND version = ?9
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
                if (updated.length === 1) return outcome.result;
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
            const rows = await this.all<CodeSessionRow>(
                `SELECT session_id, version, data FROM ${this.table} WHERE pair_code_hash = ?1`,
                [pairCodeHash],
            );
            const current = rows.length > 0 ? decodeSessionRow(rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') return outcome.result;
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.all<{ session_id: string }>(
                    `DELETE FROM ${this.table}
                     WHERE session_id = ?1 AND version = ?2 AND pair_code_hash = ?3
                     RETURNING session_id`,
                    [current.sessionId, previousVersion, pairCodeHash],
                );
                if (deleted.length === 1) return outcome.result;
            } else {
                if (!current) throw storageUnavailableError();
                const nextSession = storedHostedSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedSession;
                const updated = await this.all<{ version: number }>(
                    `UPDATE ${this.table}
                     SET version = ?2,
                         pair_code_hash = ?3,
                         client_token_hash = ?4,
                         pair_expires_at = ?5,
                         expires_at = ?6,
                         last_browser_sync_at = ?7,
                         data = ?8
                     WHERE session_id = ?1 AND version = ?9 AND pair_code_hash = ?10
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
                if (updated.length === 1) return outcome.result;
            }

            if (attempt + 1 < this.maxCasRetries) {
                await delay(4 + Math.floor(Math.random() * 12));
            }
        }

        throw storageUnavailableError();
    }

    async pruneExpired({ now, browserLeaseMs }: HostedSessionExpiryOptions): Promise<number> {
        const deleted = await this.all<{ session_id: string }>(
            `DELETE FROM ${this.table}
             WHERE expires_at <= ?1
                OR last_browser_sync_at + ?2 <= ?1
                OR (client_token_hash IS NULL AND pair_expires_at <= ?1)
             RETURNING session_id`,
            [now, browserLeaseMs],
        );
        try {
            await this.db
                .prepare(
                    `DELETE FROM ${this.mcpTable}
                     WHERE (pairing_session_id IS NULL AND unpaired_expires_at <= ?1)
                        OR (pairing_session_id IS NOT NULL AND NOT EXISTS (
                            SELECT 1 FROM ${this.table} s WHERE s.session_id = ${this.mcpTable}.pairing_session_id
                        ))`,
                )
                .bind(now)
                .run();
        } catch {
            // Best-effort purge of orphaned/expired MCP sessions.
        }
        return deleted.length;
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
                const res = await this.db
                    .prepare(
                        `WITH RECURSIVE slots(slot) AS (
                            SELECT 0
                            UNION ALL
                            SELECT slot + 1 FROM slots WHERE slot + 1 < ?7
                        )
                        INSERT INTO ${this.mcpTable} (
                            mcp_session_hash, version, slot_index, pairing_session_id,
                            created_at, unpaired_expires_at, data
                        )
                        SELECT ?1, ?2, s.slot, ?3, ?4, ?5, ?6
                        FROM slots s
                        WHERE NOT EXISTS (
                            SELECT 1 FROM ${this.mcpTable} WHERE slot_index = s.slot
                        )
                          AND (SELECT COUNT(*) FROM ${this.mcpTable}) < ?7
                        ORDER BY ((s.slot + ?8) % ?7)
                        LIMIT 1
                        RETURNING mcp_session_hash`,
                    )
                    .bind(
                        validated.mcpSessionHash,
                        validated.version,
                        validated.pairingSessionId ?? null,
                        validated.createdAt,
                        validated.unpairedExpiresAt,
                        JSON.stringify(validated),
                        maxActive,
                        startOffset,
                    )
                    .all<{ mcp_session_hash: string }>();
                if (res.success === false) throw storageUnavailableError();
                if ((res.results?.length ?? 0) === 1) return;
                throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
            } catch (error) {
                if (error instanceof HostedPairingError) throw error;
                if (isUniqueConstraintError(error)) {
                    const msg = errorMessage(error);
                    const isSlotCollision =
                        msg.includes('slot_index') ||
                        (!msg.includes('mcp_session_hash') &&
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
        const rows = await this.all<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable} WHERE mcp_session_hash = ?1`,
            [mcpSessionHash],
        );
        if (rows.length === 0) return null;
        return decodeMcpSessionRow(rows[0]);
    }

    async commitPluginPairing(
        browser: StoredHostedSession,
        mcp: StoredHostedMcpSession,
        remainingMs: () => number,
    ): Promise<boolean> {
        const nextBrowser = storedHostedSessionSchema.parse({ ...browser, version: browser.version + 1 });
        const nextMcp = storedHostedMcpSessionSchema.parse({ ...mcp, version: mcp.version + 1 });
        if (remainingMs() <= 0) return false;
        try {
            // D1 executes `batch()` sequentially inside a single atomic SQLite transaction.
            // Statement 1 only commits if BOTH observed versions still match; Statement 2 only
            // commits if Statement 1 incremented the browser row to `browser.version + 1`.
            const results = await this.db.batch<{ version?: number; session_id?: string }>([
                this.db
                    .prepare(
                        `UPDATE ${this.table}
                         SET version = version + 1,
                             pair_code_hash = NULL,
                             client_token_hash = ?5,
                             data = ?6
                         WHERE session_id = ?1
                           AND version = ?3
                           AND EXISTS (
                               SELECT 1 FROM ${this.mcpTable}
                               WHERE mcp_session_hash = ?2 AND version = ?4
                           )
                         RETURNING session_id`,
                    )
                    .bind(
                        browser.sessionId,
                        mcp.mcpSessionHash,
                        browser.version,
                        mcp.version,
                        nextBrowser.clientTokenHash ?? null,
                        JSON.stringify(nextBrowser),
                    ),
                this.db
                    .prepare(
                        `UPDATE ${this.mcpTable}
                         SET version = version + 1,
                             pairing_session_id = ?1,
                             data = ?5
                         WHERE mcp_session_hash = ?2
                           AND version = ?4
                           AND EXISTS (
                               SELECT 1 FROM ${this.table}
                               WHERE session_id = ?1 AND version = ?3 + 1
                           )
                         RETURNING version`,
                    )
                    .bind(
                        browser.sessionId,
                        mcp.mcpSessionHash,
                        browser.version,
                        mcp.version,
                        JSON.stringify(nextMcp),
                    ),
            ]);
            const linkedBrowser = (results[0]?.results?.length ?? 0) === 1;
            const linkedMcp = (results[1]?.results?.length ?? 0) === 1;
            return linkedBrowser && linkedMcp;
        } catch {
            throw storageUnavailableError();
        }
    }

    async updateMcpSession<T>(
        mcpSessionHash: string,
        mutate: (session: StoredHostedMcpSession | null) => HostedMcpStoreMutationResult<T>,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxCasRetries; attempt += 1) {
            const rows = await this.all<SessionRow>(
                `SELECT version, data FROM ${this.mcpTable} WHERE mcp_session_hash = ?1`,
                [mcpSessionHash],
            );
            const current = rows.length > 0 ? decodeMcpSessionRow(rows[0]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current ? structuredClone(current) : null);

            if (outcome.kind === 'noop') return outcome.result;
            if (outcome.kind === 'delete') {
                if (!current) return outcome.result;
                const deleted = await this.all<{ mcp_session_hash: string }>(
                    `DELETE FROM ${this.mcpTable} WHERE mcp_session_hash = ?1 AND version = ?2 RETURNING mcp_session_hash`,
                    [mcpSessionHash, previousVersion],
                );
                if (deleted.length === 1) return outcome.result;
            } else {
                if (!current) throw storageUnavailableError();
                const nextSession = storedHostedMcpSessionSchema.parse({
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                }) as StoredHostedMcpSession;
                const updated = await this.all<{ version: number }>(
                    `UPDATE ${this.mcpTable}
                     SET version = ?2,
                         pairing_session_id = ?3,
                         unpaired_expires_at = ?4,
                         data = ?5
                     WHERE mcp_session_hash = ?1 AND version = ?6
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
                if (updated.length === 1) return outcome.result;
            }

            if (attempt + 1 < this.maxCasRetries) {
                await delay(4 + Math.floor(Math.random() * 12));
            }
        }
        throw storageUnavailableError();
    }

    async deleteMcpSession(mcpSessionHash: string): Promise<boolean> {
        const deleted = await this.all<{ mcp_session_hash: string }>(
            `DELETE FROM ${this.mcpTable} WHERE mcp_session_hash = ?1 RETURNING mcp_session_hash`,
            [mcpSessionHash],
        );
        return deleted.length === 1;
    }

    async listPendingMcpPairRequests(now: number): Promise<StoredHostedMcpSession[]> {
        const rows = await this.all<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable}
             WHERE pairing_session_id IS NULL AND unpaired_expires_at > ?1`,
            [now],
        );
        const out: StoredHostedMcpSession[] = [];
        for (const row of rows) {
            const decoded = decodeMcpSessionRow(row);
            const pairExp = decoded.idePairRequest?.expiresAt ?? decoded.unpairedExpiresAt;
            if (decoded.idePairRequest?.status === 'pending' && pairExp > now) {
                out.push(decoded);
            }
        }
        return out;
    }

    async findMcpSessionByPairRequestId(requestId: string): Promise<StoredHostedMcpSession | null> {
        const rows = await this.all<SessionRow>(
            `SELECT version, data FROM ${this.mcpTable}`,
            [],
        );
        for (const row of rows) {
            const decoded = decodeMcpSessionRow(row);
            if (decoded.idePairRequest?.requestId === requestId) {
                return decoded;
            }
        }
        return null;
    }
}

export interface D1HostedRateLimiterOptions {
    db: D1DatabaseLike;
    tableName?: string;
    windowMs?: number;
    limits?: Partial<Record<HostedRateLimitAction, number>>;
    globalLimits?: Partial<Record<HostedRateLimitAction, number>>;
    autoPrune?: boolean;
    pruneIntervalMs?: number;
    pruneEveryChecks?: number;
    pruneBatchLimit?: number;
}

interface D1BucketRow {
    count: number;
    reset_at: number;
}

/**
 * Shared Cloudflare D1 fixed-window rate limiter with per-client and global buckets.
 */
export class D1HostedRateLimiter implements HostedRateLimiter {
    private readonly db: D1DatabaseLike;
    private readonly table: string;
    private readonly windowMs: number;
    private readonly limits: Record<HostedRateLimitAction, number>;
    private readonly globalLimits: Record<HostedRateLimitAction, number>;
    private readonly autoPrune: boolean;
    private readonly pruneIntervalMs: number;
    private readonly pruneEveryChecks: number;
    private readonly pruneBatchLimit: number;
    private lastPruneAt = -Infinity;
    private checksSincePrune = 0;

    constructor(options: D1HostedRateLimiterOptions) {
        this.db = options.db;
        this.table = assertSqlIdentifier(options.tableName ?? 'hosted_pairing_rate_limits', 'tableName');
        this.windowMs = options.windowMs ?? 60_000;
        this.limits = { ...DEFAULT_HOSTED_CLIENT_RATE_LIMITS, ...options.limits };
        this.globalLimits = { ...DEFAULT_HOSTED_GLOBAL_RATE_LIMITS, ...options.globalLimits };
        this.autoPrune = options.autoPrune ?? true;
        this.pruneIntervalMs = options.pruneIntervalMs ?? 60_000;
        this.pruneEveryChecks = options.pruneEveryChecks ?? 64;
        this.pruneBatchLimit = options.pruneBatchLimit ?? 256;
    }

    private async upsertBucket(bucketKey: string, limit: number, now: number, nextResetAt: number): Promise<D1BucketRow> {
        const res = await this.db
            .prepare(
                `INSERT INTO ${this.table} (bucket_key, count, reset_at)
                 VALUES (?1, 1, ?2)
                 ON CONFLICT (bucket_key) DO UPDATE
                 SET count = CASE
                         WHEN ${this.table}.reset_at <= ?3 THEN 1
                         WHEN ${this.table}.count > ?4 THEN ${this.table}.count
                         ELSE ${this.table}.count + 1
                     END,
                     reset_at = CASE
                         WHEN ${this.table}.reset_at <= ?3 THEN ?2
                         ELSE ${this.table}.reset_at
                     END
                 RETURNING count, reset_at`,
            )
            .bind(bucketKey, nextResetAt, now, limit)
            .all<D1BucketRow>();
        if (res.success === false || !res.results || res.results.length !== 1) {
            throw storageUnavailableError();
        }
        return res.results[0];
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

        let decision: HostedRateLimitDecision;
        try {
            const clientRow = await this.upsertBucket(clientBucketKey, clientLimit, now, nextResetAt);
            const clientCount = Number(clientRow.count);
            const clientResetAt = Number(clientRow.reset_at);
            if (clientCount > clientLimit) {
                decision = { allowed: false, retryAfterMs: Math.max(0, clientResetAt - now) };
            } else {
                const globalRow = await this.upsertBucket(globalBucketKey, globalLimit, now, nextResetAt);
                const globalCount = Number(globalRow.count);
                const globalResetAt = Number(globalRow.reset_at);
                if (globalCount > globalLimit) {
                    decision = { allowed: false, retryAfterMs: Math.max(0, globalResetAt - now) };
                } else {
                    decision = { allowed: true };
                }
            }
        } catch (error) {
            if (error instanceof HostedPairingError) throw error;
            throw storageUnavailableError();
        }

        if (this.autoPrune && decision.allowed && action !== 'pair_redeem') {
            this.checksSincePrune += 1;
            if (now - this.lastPruneAt >= this.pruneIntervalMs || this.checksSincePrune >= this.pruneEveryChecks) {
                this.lastPruneAt = now;
                this.checksSincePrune = 0;
                void this.pruneExpired(now, this.pruneBatchLimit).catch(() => {});
            }
        }

        return decision;
    }

    async pruneExpired(now: number, maxRows?: number): Promise<number> {
        try {
            if (maxRows !== undefined) {
                const res = await this.db
                    .prepare(
                        `DELETE FROM ${this.table}
                         WHERE bucket_key IN (
                             SELECT bucket_key FROM ${this.table}
                             WHERE reset_at <= ?1
                             ORDER BY reset_at ASC
                             LIMIT ?2
                         )
                         RETURNING bucket_key`,
                    )
                    .bind(now, maxRows)
                    .all<{ bucket_key: string }>();
                return res.results?.length ?? 0;
            }
            const res = await this.db
                .prepare(`DELETE FROM ${this.table} WHERE reset_at <= ?1 RETURNING bucket_key`)
                .bind(now)
                .all<{ bucket_key: string }>();
            return res.results?.length ?? 0;
        } catch {
            throw storageUnavailableError();
        }
    }
}
