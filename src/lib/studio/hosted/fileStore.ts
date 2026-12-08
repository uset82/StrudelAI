import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
    isHostedSessionExpired,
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
import { HostedPairingError } from './types';

const persistedStoreSchema = z.strictObject({
    schemaVersion: z.literal(1),
    sessions: z.record(z.string(), storedHostedSessionSchema),
    mcpSessions: z.record(z.string(), storedHostedMcpSessionSchema).optional(),
});

interface PersistedStoreDocument {
    schemaVersion: 1;
    sessions: Record<string, StoredHostedSession>;
    mcpSessions: Record<string, StoredHostedMcpSession>;
}

export interface FileHostedPairingStoreOptions {
    /** Path to the JSON store file on local disk. Parent directories are created automatically. */
    filePath: string;
    /** Maximum time to wait for the cross-process lock file before failing (default 5000ms). */
    lockTimeoutMs?: number;
    /** Age after which an orphaned lock file is considered stale and cleared (default 15000ms). */
    staleLockMs?: number;
}

function isErrno(error: unknown, codes: string[]): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && codes.includes(String((error as { code?: unknown }).code));
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Local filesystem-backed implementation of `HostedPairingStore`.
 *
 * Uses an in-process async queue, an exclusive cross-process lock file, and atomic
 * temp-file write + fsync + rename so state survives service restarts and separate
 * local processes.
 *
 * IMPORTANT: Local disk storage is for local verification and development only.
 * It does NOT provide durability across stateless Netlify serverless functions;
 * production/preview deployments must inject a shared external store implementing
 * `HostedPairingStore`.
 */
export class FileHostedPairingStore implements HostedPairingStore {
    private readonly filePath: string;
    private readonly lockPath: string;
    private readonly lockTimeoutMs: number;
    private readonly staleLockMs: number;
    private inProcessQueue: Promise<void> = Promise.resolve();

    constructor({ filePath, lockTimeoutMs = 5_000, staleLockMs = 15_000 }: FileHostedPairingStoreOptions) {
        if (!filePath || typeof filePath !== 'string') {
            throw new Error('FileHostedPairingStore requires a non-empty filePath.');
        }
        this.filePath = filePath;
        this.lockPath = `${filePath}.lock`;
        this.lockTimeoutMs = lockTimeoutMs;
        this.staleLockMs = staleLockMs;
    }

    private async withLock<T>(operation: () => Promise<T>): Promise<T> {
        const previous = this.inProcessQueue;
        let releaseInProcess!: () => void;
        this.inProcessQueue = new Promise<void>((resolve) => {
            releaseInProcess = resolve;
        });

        await previous;
        try {
            await mkdir(dirname(this.filePath), { recursive: true });
            await this.acquireFileLock();
            try {
                return await operation();
            } finally {
                await unlink(this.lockPath).catch(() => {});
            }
        } finally {
            releaseInProcess();
        }
    }

    private async acquireFileLock(): Promise<void> {
        const deadline = Date.now() + this.lockTimeoutMs;
        while (true) {
            try {
                const handle = await open(this.lockPath, 'wx');
                try {
                    await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
                } finally {
                    await handle.close();
                }
                return;
            } catch (error) {
                if (!isErrno(error, ['EEXIST'])) throw error;
                try {
                    const info = await stat(this.lockPath);
                    if (Date.now() - info.mtimeMs >= this.staleLockMs) {
                        await unlink(this.lockPath).catch(() => {});
                        continue;
                    }
                } catch {
                    // Lock vanished between open and stat; retry immediately.
                    continue;
                }
                if (Date.now() >= deadline) {
                    throw new HostedPairingError('store_unavailable', 'The pairing store is busy; retry shortly.', 503);
                }
                await delay(10 + Math.floor(Math.random() * 20));
            }
        }
    }

    private async readDocument(): Promise<PersistedStoreDocument> {
        try {
            const raw = await readFile(this.filePath, 'utf8');
            const parsedJson = JSON.parse(raw) as unknown;
            const validated = persistedStoreSchema.safeParse(parsedJson);
            if (!validated.success) {
                throw new HostedPairingError('store_corrupt', 'The persisted pairing store failed schema validation.', 500);
            }
            return {
                schemaVersion: 1,
                sessions: structuredClone(validated.data.sessions) as Record<string, StoredHostedSession>,
                mcpSessions: structuredClone(validated.data.mcpSessions ?? {}) as Record<string, StoredHostedMcpSession>,
            };
        } catch (error) {
            if (isErrno(error, ['ENOENT'])) {
                return { schemaVersion: 1, sessions: {}, mcpSessions: {} };
            }
            if (error instanceof HostedPairingError) throw error;
            throw new HostedPairingError('store_corrupt', 'The persisted pairing store could not be read.', 500);
        }
    }

    private async writeDocument(doc: PersistedStoreDocument): Promise<void> {
        const tmpPath = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        const payload = JSON.stringify(doc);
        const handle = await open(tmpPath, 'wx');
        try {
            await handle.writeFile(payload, 'utf8');
            await handle.sync();
        } catch (error) {
            await handle.close().catch(() => {});
            await unlink(tmpPath).catch(() => {});
            throw error;
        }
        await handle.close();

        for (let attempt = 0; attempt < 6; attempt += 1) {
            try {
                await rename(tmpPath, this.filePath);
                return;
            } catch (error) {
                if (isErrno(error, ['EPERM', 'EBUSY', 'EACCES']) && attempt < 5) {
                    await delay(15 * (attempt + 1));
                    continue;
                }
                await unlink(tmpPath).catch(() => {});
                throw error;
            }
        }
    }

    private pruneDocument(doc: PersistedStoreDocument, { now, browserLeaseMs }: HostedSessionExpiryOptions): number {
        let removed = 0;
        for (const [id, session] of Object.entries(doc.sessions)) {
            if (isHostedSessionExpired(session, now, browserLeaseMs)) {
                delete doc.sessions[id];
                removed += 1;
            }
        }
        for (const [hash, mcpSession] of Object.entries(doc.mcpSessions)) {
            const expiredUnpaired = !mcpSession.pairingSessionId && mcpSession.unpairedExpiresAt <= now;
            const orphanedPaired = Boolean(mcpSession.pairingSessionId && !Object.hasOwn(doc.sessions, mcpSession.pairingSessionId));
            if (expiredUnpaired || orphanedPaired) {
                delete doc.mcpSessions[hash];
            }
        }
        return removed;
    }

    async createSession(session: StoredHostedSession, options: HostedCreateSessionOptions): Promise<void> {
        await this.withLock(async () => {
            const doc = await this.readDocument();
            this.pruneDocument(doc, options);
            const activeCount = Object.keys(doc.sessions).length;
            if (activeCount >= options.maxActiveSessions) {
                throw new HostedPairingError('capacity', 'Too many active pairings. Disconnect an existing session first.', 429);
            }
            if (Object.hasOwn(doc.sessions, session.sessionId)) {
                throw new HostedPairingError('session_conflict', 'A pairing session with this ID already exists.', 409);
            }
            doc.sessions[session.sessionId] = storedHostedSessionSchema.parse(structuredClone(session)) as StoredHostedSession;
            await this.writeDocument(doc);
        });
    }

    async getSession(sessionId: string): Promise<StoredHostedSession | null> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const found = Object.hasOwn(doc.sessions, sessionId) ? doc.sessions[sessionId] : undefined;
            return found ? structuredClone(found) : null;
        });
    }

    async updateSession<T>(
        sessionId: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const current = Object.hasOwn(doc.sessions, sessionId) ? structuredClone(doc.sessions[sessionId]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current);

            if (outcome.kind === 'commit') {
                const nextSession: StoredHostedSession = {
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                };
                doc.sessions[sessionId] = storedHostedSessionSchema.parse(nextSession) as StoredHostedSession;
                await this.writeDocument(doc);
            } else if (outcome.kind === 'delete') {
                if (Object.hasOwn(doc.sessions, sessionId)) {
                    delete doc.sessions[sessionId];
                    await this.writeDocument(doc);
                }
            }
            return outcome.result;
        });
    }

    async redeemByCodeHash<T>(
        pairCodeHash: string,
        mutate: (session: StoredHostedSession | null) => HostedStoreMutationResult<T>,
    ): Promise<T> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const match = Object.values(doc.sessions).find((candidate) => candidate.pairCodeHash === pairCodeHash);
            const current = match ? structuredClone(match) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current);

            if (outcome.kind === 'commit') {
                const nextSession: StoredHostedSession = {
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                };
                doc.sessions[nextSession.sessionId] = storedHostedSessionSchema.parse(nextSession) as StoredHostedSession;
                await this.writeDocument(doc);
            } else if (outcome.kind === 'delete' && current) {
                delete doc.sessions[current.sessionId];
                await this.writeDocument(doc);
            }
            return outcome.result;
        });
    }

    async pruneExpired(options: HostedSessionExpiryOptions): Promise<number> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const beforeMcp = Object.keys(doc.mcpSessions).length;
            const removed = this.pruneDocument(doc, options);
            if (removed > 0 || Object.keys(doc.mcpSessions).length !== beforeMcp) {
                await this.writeDocument(doc);
            }
            return removed;
        });
    }

    async createMcpSession(session: StoredHostedMcpSession, options: HostedCreateMcpSessionOptions): Promise<void> {
        await this.withLock(async () => {
            const doc = await this.readDocument();
            this.pruneDocument(doc, options);
            if (Object.keys(doc.mcpSessions).length >= options.maxActiveMcpSessions) {
                throw new HostedPairingError('capacity', 'Too many active MCP sessions. Retry shortly.', 429);
            }
            if (Object.hasOwn(doc.mcpSessions, session.mcpSessionHash)) {
                throw new HostedPairingError('session_conflict', 'An MCP session with this ID already exists.', 409);
            }
            doc.mcpSessions[session.mcpSessionHash] = storedHostedMcpSessionSchema.parse(
                structuredClone(session),
            ) as StoredHostedMcpSession;
            await this.writeDocument(doc);
        });
    }

    async getMcpSession(mcpSessionHash: string): Promise<StoredHostedMcpSession | null> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const found = Object.hasOwn(doc.mcpSessions, mcpSessionHash) ? doc.mcpSessions[mcpSessionHash] : undefined;
            return found ? structuredClone(found) : null;
        });
    }

    async commitPluginPairing(browser: StoredHostedSession, mcp: StoredHostedMcpSession,
        remainingMs: () => number): Promise<boolean> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            if (remainingMs() <= 0 || doc.sessions[browser.sessionId]?.version !== browser.version ||
                doc.mcpSessions[mcp.mcpSessionHash]?.version !== mcp.version) return false;
            doc.sessions[browser.sessionId] = storedHostedSessionSchema.parse({ ...browser, version: browser.version + 1 });
            doc.mcpSessions[mcp.mcpSessionHash] = storedHostedMcpSessionSchema.parse({ ...mcp, version: mcp.version + 1 });
            await this.writeDocument(doc);
            return true;
        });
    }

    async updateMcpSession<T>(
        mcpSessionHash: string,
        mutate: (session: StoredHostedMcpSession | null) => HostedMcpStoreMutationResult<T>,
    ): Promise<T> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const current = Object.hasOwn(doc.mcpSessions, mcpSessionHash) ? structuredClone(doc.mcpSessions[mcpSessionHash]) : null;
            const previousVersion = current?.version ?? 0;
            const outcome = mutate(current);
            if (outcome.kind === 'commit') {
                const nextSession: StoredHostedMcpSession = {
                    ...structuredClone(outcome.session),
                    version: previousVersion + 1,
                };
                doc.mcpSessions[mcpSessionHash] = storedHostedMcpSessionSchema.parse(nextSession) as StoredHostedMcpSession;
                await this.writeDocument(doc);
            } else if (outcome.kind === 'delete' && Object.hasOwn(doc.mcpSessions, mcpSessionHash)) {
                delete doc.mcpSessions[mcpSessionHash];
                await this.writeDocument(doc);
            }
            return outcome.result;
        });
    }

    async deleteMcpSession(mcpSessionHash: string): Promise<boolean> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            if (!Object.hasOwn(doc.mcpSessions, mcpSessionHash)) return false;
            delete doc.mcpSessions[mcpSessionHash];
            await this.writeDocument(doc);
            return true;
        });
    }

    async listPendingMcpPairRequests(now: number): Promise<StoredHostedMcpSession[]> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            const found: StoredHostedMcpSession[] = [];
            for (const entry of Object.values(doc.mcpSessions)) {
                const pairExp = entry.idePairRequest?.expiresAt ?? entry.unpairedExpiresAt;
                if (
                    entry.idePairRequest &&
                    entry.idePairRequest.status === 'pending' &&
                    !entry.pairingSessionId &&
                    entry.unpairedExpiresAt > now &&
                    pairExp > now
                ) {
                    found.push(structuredClone(entry));
                }
            }
            return found;
        });
    }

    async findMcpSessionByPairRequestId(requestId: string): Promise<StoredHostedMcpSession | null> {
        return this.withLock(async () => {
            const doc = await this.readDocument();
            for (const entry of Object.values(doc.mcpSessions)) {
                if (entry.idePairRequest?.requestId === requestId) {
                    return structuredClone(entry);
                }
            }
            return null;
        });
    }
}
