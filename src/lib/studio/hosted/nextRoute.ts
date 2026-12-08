import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { D1HostedPairingStore, D1HostedRateLimiter, type D1DatabaseLike } from './d1Store';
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
export const HOSTED_PAIRING_RATE_KEY_SECRET_ENV = 'AETHER_HOSTED_PAIRING_RATE_KEY_SECRET' as const;
export const HOSTED_PAIRING_DEV_STORE_PATH_ENV = 'AETHER_HOSTED_PAIRING_STORE_PATH' as const;
export const HOSTED_PAIRING_TRUST_PROXY_ENV = 'AETHER_HOSTED_PAIRING_TRUST_PROXY_PROTO' as const;
/**
 * Platform-injected Netlify client IP header. Netlify's edge strips/overwrites any client-supplied
 * value before invoking serverless functions, unlike `X-Forwarded-For` which clients can spoof.
 */
export const NETLIFY_CLIENT_IP_HEADER = 'x-nf-client-connection-ip' as const;
/**
 * Platform-injected Cloudflare client IP header. Trusted ONLY when executing inside
 * the Cloudflare Workers runtime (`navigator.userAgent === 'Cloudflare-Workers'`),
 * where Cloudflare's edge strips any client-supplied value before invoking the Worker.
 */
export const CLOUDFLARE_CLIENT_IP_HEADER = 'cf-connecting-ip' as const;
export const CLOUDFLARE_D1_BINDING_NAME = 'HOSTED_PAIRING_DB' as const;
export const MIN_HOSTED_RATE_KEY_SECRET_LENGTH = 16;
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

export function isCloudflareWorkersRuntime(): boolean {
    return typeof globalThis.navigator !== 'undefined' && globalThis.navigator.userAgent === 'Cloudflare-Workers';
}

async function resolveCloudflareRequestEnv(): Promise<{
    d1: D1DatabaseLike | null;
    envVars: Record<string, string | undefined>;
}> {
    if (!isCloudflareWorkersRuntime()) return { d1: null, envVars: {} };
    try {
        const mod = await import('@opennextjs/cloudflare');
        const ctx = await mod.getCloudflareContext({ async: true });
        const rawEnv = (ctx?.env ?? {}) as Record<string, unknown>;
        const candidate = rawEnv[CLOUDFLARE_D1_BINDING_NAME] as Partial<D1DatabaseLike> | undefined;
        const d1 =
            candidate && typeof candidate.prepare === 'function' && typeof candidate.batch === 'function'
                ? (candidate as D1DatabaseLike)
                : null;
        const envVars: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(rawEnv)) {
            if (typeof v === 'string') envVars[k] = v;
        }
        return { d1, envVars };
    } catch {
        return { d1: null, envVars: {} };
    }
}

/**
 * Conservatively detect production or serverless function environments where local
 * filesystem storage (including temp files) is NOT durable across invocations.
 */
export function isProductionOrServerlessEnv(env: NodeJS.ProcessEnv): boolean {
    if (env.NODE_ENV === 'production') return true;
    if (isCloudflareWorkersRuntime()) return true;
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

const IPV4_MAPPED_DECIMAL_PATTERN = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX_PATTERN = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

function normalizeIpLiteral(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 64) return null;
    const unbracketed =
        trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
    const family = isIP(unbracketed);
    if (family === 4) {
        return unbracketed;
    }
    if (family !== 6) {
        return null;
    }

    const mappedDecimal = unbracketed.match(IPV4_MAPPED_DECIMAL_PATTERN);
    if (mappedDecimal && isIP(mappedDecimal[1]) === 4) {
        return mappedDecimal[1];
    }

    try {
        const canonical = new URL(`http://[${unbracketed}]/`).hostname.slice(1, -1).toLowerCase();
        const mappedHex = canonical.match(IPV4_MAPPED_HEX_PATTERN);
        if (mappedHex) {
            const hi = Number.parseInt(mappedHex[1], 16);
            const lo = Number.parseInt(mappedHex[2], 16);
            return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
        return canonical;
    } catch {
        return unbracketed.toLowerCase();
    }
}

/**
 * Extract the verified client IP from Netlify's `x-nf-client-connection-ip` header or,
 * exclusively inside Cloudflare Workers (`navigator.userAgent === 'Cloudflare-Workers'`),
 * Cloudflare's edge-injected `cf-connecting-ip` header. Never trusts client-spoofable
 * headers such as `X-Forwarded-For`, `X-Real-IP`, or `Client-IP`.
 */
export function extractTrustedHostedClientIp(request: Request): string | null {
    const netlifyRaw = request.headers.get(NETLIFY_CLIENT_IP_HEADER);
    if (netlifyRaw) return normalizeIpLiteral(netlifyRaw);
    if (isCloudflareWorkersRuntime()) {
        const cfRaw = request.headers.get(CLOUDFLARE_CLIENT_IP_HEADER);
        if (cfRaw) return normalizeIpLiteral(cfRaw);
    }
    return null;
}

/**
 * Compute an opaque, non-reversible HMAC-SHA256 rate-limit key for a request using a
 * server-only secret. Raw IP addresses are never returned, persisted, logged, or echoed.
 */
export function deriveHostedRateLimitClientKey(
    request: Request,
    secret: string,
    options?: { fallbackTag?: string },
): string {
    const ip = extractTrustedHostedClientIp(request);
    const input = ip ? `ip:${ip}` : `fallback:${options?.fallbackTag ?? 'missing-ip'}`;
    return createHmac('sha256', secret).update(input, 'utf8').digest('base64url').slice(0, 32);
}

interface CachedHandler {
    cacheKey: string;
    handler: HostedPairingHttpHandler;
    service: HostedPairingService;
}

/** In-process adapter for another authenticated transport sharing the browser's store. */
export type HostedServiceHandler = (service: HostedPairingService) => Promise<Response>;

/**
 * Create a feature-flagged Next.js App Router handler for `/api/studio/v1/[...path]`.
 *
 * Security & operational invariants:
 * - Off by default: without `AETHER_HOSTED_PAIRING=1`, always returns `404 not_found`
 *   and never initializes or touches any store.
 * - Uses Postgres via `@neondatabase/serverless` when `AETHER_HOSTED_PAIRING_DATABASE_URL`
 *   (or `NETLIFY_DATABASE_URL`) is configured.
 * - Fails closed with `503 storage_unavailable` in production or serverless environments
 *   whenever no durable store backend or DB URL is configured, whenever
 *   `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` is missing/too short, or if tables are missing /
 *   connection fails — never falling back to temp files and never leaking secrets or raw IPs.
 * - Derives per-client rate-limit keys exclusively from HMAC-SHA256 of Netlify's trusted
 *   `x-nf-client-connection-ip` header so one client cannot exhaust limits for everyone else.
 * - Reads allowed browser origins strictly from `AETHER_HOSTED_PAIRING_ORIGINS` (never `NEXT_PUBLIC_*`).
 */
export function createHostedPairingNextRoute(options: HostedPairingNextRouteOptions = {}) {
    const getEnv = options.getEnv ?? (() => process.env);
    let cached: CachedHandler | null = null;
    let devEphemeralRateKeySecret: string | null = null;

    const handleRequest = async (request: Request, dispatchToService?: HostedServiceHandler): Promise<Response> => {
        const cf = options.getEnv ? { d1: null, envVars: {} } : await resolveCloudflareRequestEnv();
        const baseEnv = getEnv();
        const env: NodeJS.ProcessEnv = cf.envVars && Object.keys(cf.envVars).length > 0
            ? { ...cf.envVars, ...baseEnv }
            : baseEnv;
        const isHead = request.method.toUpperCase() === 'HEAD';

        // 1. Feature flag gate (off by default): return 404 without creating any store.
        if (env[HOSTED_PAIRING_ENABLED_ENV] !== '1') {
            return errorJsonResponse(404, 'not_found', 'Hosted studio pairing is not enabled.', isHead);
        }

        const productionOrServerless = isProductionOrServerlessEnv(env);
        const databaseUrl = resolveHostedPairingDatabaseUrl(env);
        const d1Db = !options.createDurableStore && !databaseUrl ? cf.d1 : null;

        // 2. Fail closed immediately in production/serverless if no durable store, DB URL, or Cloudflare D1 binding is configured.
        if (productionOrServerless && !options.createDurableStore && !databaseUrl && !d1Db) {
            return errorJsonResponse(
                503,
                'storage_unavailable',
                'Hosted studio pairing requires a configured durable store in production or serverless environments.',
                isHead,
            );
        }

        // 3. Per-client HMAC rate-limit secret (fail closed in production/serverless if missing or weak).
        const configuredRateKeySecret = env[HOSTED_PAIRING_RATE_KEY_SECRET_ENV]?.trim() ?? '';
        if (
            (productionOrServerless && configuredRateKeySecret.length < MIN_HOSTED_RATE_KEY_SECRET_LENGTH) ||
            (configuredRateKeySecret.length > 0 && configuredRateKeySecret.length < MIN_HOSTED_RATE_KEY_SECRET_LENGTH)
        ) {
            return errorJsonResponse(
                503,
                'storage_unavailable',
                'Hosted studio pairing requires a configured rate-limit key secret in production or serverless environments.',
                isHead,
            );
        }
        const effectiveRateKeySecret =
            configuredRateKeySecret.length >= MIN_HOSTED_RATE_KEY_SECRET_LENGTH
                ? configuredRateKeySecret
                : (devEphemeralRateKeySecret ??= randomBytes(32).toString('hex'));

        // 4. Server-only allowed browser origins (never read NEXT_PUBLIC_*).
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
        const useCloudflareD1 = !options.createDurableStore && !useNeonPostgres && Boolean(d1Db);
        const configuredDevStorePath =
            !productionOrServerless && !options.createDurableStore && !databaseUrl && !d1Db
                ? resolve(
                      env[HOSTED_PAIRING_DEV_STORE_PATH_ENV]?.trim() ||
                          options.defaultDevStorePath ||
                          resolve(process.cwd(), 'scratch', 'hosted-pairing-dev.json'),
                  )
                : '';

        const trustProxyProto =
            Boolean(options.createDurableStore) ||
            useNeonPostgres ||
            useCloudflareD1 ||
            isCloudflareWorkersRuntime() ||
            env[HOSTED_PAIRING_TRUST_PROXY_ENV] === '1';

        // Cloudflare D1 bindings are request-scoped I/O objects in Workers and must never
        // be cached in module-global state across requests.
        if (useCloudflareD1 && d1Db) {
            const store = new D1HostedPairingStore({ db: d1Db });
            const rateLimiter = options.createRateLimiter
                ? await options.createRateLimiter(env)
                : new D1HostedRateLimiter({ db: d1Db });
            const service = new HostedPairingService({
                store,
                now: options.now,
                rateLimiter,
                onEvent: options.onEvent,
            });
            const fallbackTag = productionOrServerless ? 'missing-ip' : 'local-dev';
            const requestHandler = createHostedPairingHttpHandler(service, {
                allowedOrigins,
                prefix: STUDIO_HOSTED_API_PREFIX,
                trustProxyProto,
                getClientKey: (incoming) =>
                    deriveHostedRateLimitClientKey(incoming, effectiveRateKeySecret, { fallbackTag }),
            });
            return dispatchToService ? dispatchToService(service) : requestHandler.handleRequest(request);
        }

        const cacheKey = JSON.stringify({
            allowedOrigins,
            configuredDevStorePath,
            productionOrServerless,
            trustProxyProto,
            hasDurableFactory: Boolean(options.createDurableStore),
            dbHash: useNeonPostgres ? hashEnvFingerprint(databaseUrl) : '',
            rateKeySecretHash: hashEnvFingerprint(effectiveRateKeySecret),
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
            const fallbackTag = productionOrServerless ? 'missing-ip' : 'local-dev';
            activeHandler = createHostedPairingHttpHandler(service, {
                allowedOrigins,
                prefix: STUDIO_HOSTED_API_PREFIX,
                trustProxyProto,
                getClientKey: (incoming) =>
                    deriveHostedRateLimitClientKey(incoming, effectiveRateKeySecret, { fallbackTag }),
            });
            cached = { cacheKey, handler: activeHandler, service };
        }

        return dispatchToService ? dispatchToService(cached.service) : activeHandler.handleRequest(request);
    };

    const resetCache = () => {
        cached = null;
        devEphemeralRateKeySecret = null;
    };

    return { handleRequest, resetCache };
}

const defaultHostedPairingNextRoute = createHostedPairingNextRoute();

export function handleHostedPairingNextRequest(request: Request): Promise<Response> {
    return defaultHostedPairingNextRoute.handleRequest(request);
}

export function withHostedPairingService(request: Request, dispatchToService: HostedServiceHandler): Promise<Response> {
    return defaultHostedPairingNextRoute.handleRequest(request, dispatchToService);
}

export function resetDefaultHostedPairingNextRoute(): void {
    defaultHostedPairingNextRoute.resetCache();
}
