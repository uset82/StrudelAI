import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { FileHostedPairingStore } from './fileStore';
import {
    createHostedPairingHttpHandler,
    FixedWindowRateLimiter,
    type HostedPairingHttpHandler,
} from './http';
import {
    HOSTED_PAIRING_DATABASE_URL_ENV,
    NETLIFY_DATABASE_URL_ENV,
    resolveHostedPairingDatabaseUrl,
} from './postgresMigrate';
import {
    createNeonHttpSqlExecutor,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
} from './postgresStore';
import { HostedPairingService } from './service';
import type { HostedPairingStore } from './store';
import { STUDIO_HOSTED_API_PREFIX, type HostedPairingAuditEvent, type HostedRateLimiter } from './types';

export const HOSTED_PAIRING_ENABLED_ENV = 'AETHER_HOSTED_PAIRING' as const;
export const HOSTED_PAIRING_ORIGINS_ENV = 'AETHER_HOSTED_PAIRING_ORIGINS' as const;
export const HOSTED_PAIRING_DEV_STORE_PATH_ENV = 'AETHER_HOSTED_PAIRING_STORE_PATH' as const;
export const HOSTED_PAIRING_TRUST_PROXY_ENV = 'AETHER_HOSTED_PAIRING_TRUST_PROXY_PROTO' as const;
export { HOSTED_PAIRING_DATABASE_URL_ENV, NETLIFY_DATABASE_URL_ENV, resolveHostedPairingDatabaseUrl };

export interface HostedPairingNextRouteOptions {
    /** Inject a process-env reader for deterministic testing (defaults to `() => process.env`). */
    getEnv?: () => NodeJS.ProcessEnv;
    /**
     * Optional durable store factory (for example, PGlite in tests or a custom store adapter).
     * When omitted, `AETHER_HOSTED_PAIRING_DATABASE_URL` (or `NETLIFY_DATABASE_URL`) is used
     * with `@neondatabase/serverless`. Without either, production and serverless runtimes fail
     * closed with `503 storage_unavailable`.
     */
    createDurableStore?: (env: NodeJS.ProcessEnv) => Promise<HostedPairingStore | null> | HostedPairingStore | null;
    /** Optional shared rate limiter factory. */
    createRateLimiter?: (env: NodeJS.ProcessEnv) => Promise<HostedRateLimiter> | HostedRateLimiter;
    /** Optional default local dev store file path (used only outside production/serverless when no DB URL is set). */
    defaultDevStorePath?: string;
    /** Optional clock override for tests. */
    now?: () => number;
    /** Optional redacted audit event callback. */
    onEvent?: (event: HostedPairingAuditEvent) => void;
}

function errorJsonResponse(status: number, code: string, message: string, headOnly = false): Response {
    const body = headOnly ? null : JSON.stringify({ ok: false, error: { code, message } });
    return new Response(body, {
        status,
        headers: {
            'Cache-Control': 'no-store',
            Pragma: 'no-cache',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            Vary: 'Origin',
            'Content-Type': 'application/json; charset=utf-8',
        },
    });
}

/**
 * Conservatively detect production or serverless function environments where local
 * filesystem storage (including temp files) is NOT durable across invocations.
 */
export function isProductionOrServerlessEnv(env: NodeJS.ProcessEnv): boolean {
    if (env.NODE_ENV === 'production') return true;
    return Boolean(
        env.NETLIFY ||
            env.AWS_LAMBDA_FUNCTION_NAME ||
            env.LAMBDA_TASK_ROOT ||
            env.AWS_EXECUTION_ENV ||
            env.VERCEL ||
            env.CF_PAGES ||
            env.CONTEXT,
    );
}

/**
 * Parse exact comma-separated allowed browser origins exclusively from the server-only
 * `AETHER_HOSTED_PAIRING_ORIGINS` variable. Never reads `NEXT_PUBLIC_*`.
 */
export function parseHostedPairingOriginsEnv(env: NodeJS.ProcessEnv): string[] {
    const raw = env[HOSTED_PAIRING_ORIGINS_ENV];
    if (!raw || typeof raw !== 'string') return [];
    return raw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}

function isValidConfiguredOrigin(origin: string): boolean {
    try {
        const parsed = new URL(origin);
        if (parsed.origin !== origin) return false;
        if (parsed.protocol === 'https:') return true;
        return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    } catch {
        return false;
    }
}

function hashEnvFingerprint(value: string | undefined): string {
    if (!value) return '';
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

interface CachedHandler {
    cacheKey: string;
    handler: HostedPairingHttpHandler;
}

/**
 * Create a feature-flagged Next.js App Router handler for `/api/studio/v1/[...path]`.
 *
 * Security & operational invariants:
 * - Off by default: without `AETHER_HOSTED_PAIRING=1`, always returns `404 not_found`
 *   and never initializes or touches any store.
 * - Uses Postgres via `@neondatabase/serverless` when `AETHER_HOSTED_PAIRING_DATABASE_URL`
 *   (or `NETLIFY_DATABASE_URL`) is configured.
 * - Fails closed with `503 storage_unavailable` in production or serverless environments
 *   whenever no durable store backend or DB URL is configured, or if tables are missing /
 *   connection fails — never falling back to temp files and never leaking the DB URL.
 * - Reads allowed browser origins strictly from `AETHER_HOSTED_PAIRING_ORIGINS` (never `NEXT_PUBLIC_*`).
 */
export function createHostedPairingNextRoute(options: HostedPairingNextRouteOptions = {}) {
    const getEnv = options.getEnv ?? (() => process.env);
    let cached: CachedHandler | null = null;

    const handleRequest = async (request: Request): Promise<Response> => {
        const env = getEnv();
        const isHead = request.method.toUpperCase() === 'HEAD';

        // 1. Feature flag gate (off by default): return 404 without creating any store.
        if (env[HOSTED_PAIRING_ENABLED_ENV] !== '1') {
            return errorJsonResponse(404, 'not_found', 'Hosted studio pairing is not enabled.', isHead);
        }

        const productionOrServerless = isProductionOrServerlessEnv(env);
        const databaseUrl = resolveHostedPairingDatabaseUrl(env);

        // 2. Fail closed immediately in production/serverless if neither a durable store factory nor a DB URL is configured.
        if (productionOrServerless && !options.createDurableStore && !databaseUrl) {
            return errorJsonResponse(
                503,
                'storage_unavailable',
                'Hosted studio pairing requires a configured durable store in production or serverless environments.',
                isHead,
            );
        }

        // 3. Server-only allowed browser origins (never read NEXT_PUBLIC_*).
        const allowedOrigins = parseHostedPairingOriginsEnv(env);
        if (allowedOrigins.length === 0 || allowedOrigins.some((origin) => !isValidConfiguredOrigin(origin))) {
            return errorJsonResponse(
                503,
                'invalid_configuration',
                'Hosted studio pairing requires exact allowed origins in AETHER_HOSTED_PAIRING_ORIGINS.',
                isHead,
            );
        }

        const useNeonPostgres = !options.createDurableStore && Boolean(databaseUrl);
        const configuredDevStorePath =
            !productionOrServerless && !options.createDurableStore && !databaseUrl
                ? resolve(
                      env[HOSTED_PAIRING_DEV_STORE_PATH_ENV]?.trim() ||
                          options.defaultDevStorePath ||
                          resolve(process.cwd(), 'scratch', 'hosted-pairing-dev.json'),
                  )
                : '';

        const trustProxyProto =
            Boolean(options.createDurableStore) || useNeonPostgres || env[HOSTED_PAIRING_TRUST_PROXY_ENV] === '1';

        const cacheKey = JSON.stringify({
            allowedOrigins,
            configuredDevStorePath,
            productionOrServerless,
            trustProxyProto,
            hasDurableFactory: Boolean(options.createDurableStore),
            dbHash: useNeonPostgres ? hashEnvFingerprint(databaseUrl) : '',
        });

        let activeHandler: HostedPairingHttpHandler;
        if (cached && cached.cacheKey === cacheKey) {
            activeHandler = cached.handler;
        } else {
            let store: HostedPairingStore | null = null;
            let rateLimiter: HostedRateLimiter | null = null;

            if (options.createDurableStore) {
                store = await options.createDurableStore(env);
                if (productionOrServerless && !store) {
                    return errorJsonResponse(
                        503,
                        'storage_unavailable',
                        'Hosted studio pairing requires a configured durable store in production or serverless environments.',
                        isHead,
                    );
                }
            } else if (databaseUrl) {
                try {
                    const { neon } = await import('@neondatabase/serverless');
                    const sql = createNeonHttpSqlExecutor(neon(databaseUrl));
                    store = new PostgresHostedPairingStore({ sql });
                    rateLimiter = options.createRateLimiter
                        ? await options.createRateLimiter(env)
                        : new PostgresHostedRateLimiter({ sql });
                } catch {
                    return errorJsonResponse(
                        503,
                        'storage_unavailable',
                        'Hosted studio pairing storage is unavailable.',
                        isHead,
                    );
                }
            }

            if (!store) {
                if (productionOrServerless) {
                    return errorJsonResponse(
                        503,
                        'storage_unavailable',
                        'Hosted studio pairing requires a configured durable store in production or serverless environments.',
                        isHead,
                    );
                }
                store = new FileHostedPairingStore({ filePath: configuredDevStorePath });
            }

            const resolvedRateLimiter =
                rateLimiter ?? (options.createRateLimiter ? await options.createRateLimiter(env) : new FixedWindowRateLimiter());

            const service = new HostedPairingService({
                store,
                now: options.now,
                rateLimiter: resolvedRateLimiter,
                onEvent: options.onEvent,
            });
            activeHandler = createHostedPairingHttpHandler(service, {
                allowedOrigins,
                prefix: STUDIO_HOSTED_API_PREFIX,
                trustProxyProto,
            });
            cached = { cacheKey, handler: activeHandler };
        }

        return activeHandler.handleRequest(request);
    };

    const resetCache = () => {
        cached = null;
    };

    return { handleRequest, resetCache };
}

const defaultHostedPairingNextRoute = createHostedPairingNextRoute();

export function handleHostedPairingNextRequest(request: Request): Promise<Response> {
    return defaultHostedPairingNextRoute.handleRequest(request);
}

export function resetDefaultHostedPairingNextRoute(): void {
    defaultHostedPairingNextRoute.resetCache();
}
