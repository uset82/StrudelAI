import { resolve } from 'node:path';
import { FileHostedPairingStore } from './fileStore';
import {
    createHostedPairingHttpHandler,
    FixedWindowRateLimiter,
    type HostedPairingHttpHandler,
} from './http';
import { HostedPairingService } from './service';
import type { HostedPairingStore } from './store';
import { STUDIO_HOSTED_API_PREFIX, type HostedPairingAuditEvent, type HostedRateLimiter } from './types';

export const HOSTED_PAIRING_ENABLED_ENV = 'AETHER_HOSTED_PAIRING' as const;
export const HOSTED_PAIRING_ORIGINS_ENV = 'AETHER_HOSTED_PAIRING_ORIGINS' as const;
export const HOSTED_PAIRING_DEV_STORE_PATH_ENV = 'AETHER_HOSTED_PAIRING_STORE_PATH' as const;
export const HOSTED_PAIRING_TRUST_PROXY_ENV = 'AETHER_HOSTED_PAIRING_TRUST_PROXY_PROTO' as const;

export interface HostedPairingNextRouteOptions {
    /** Inject a process-env reader for deterministic testing (defaults to `() => process.env`). */
    getEnv?: () => NodeJS.ProcessEnv;
    /**
     * Optional durable store factory (e.g., Neon Postgres or Upstash Redis adapter).
     * Called lazily only when `AETHER_HOSTED_PAIRING=1` and origins are valid.
     * When omitted or returning `null`, production and serverless runtimes fail closed
     * with `503 storage_unavailable`.
     */
    createDurableStore?: (env: NodeJS.ProcessEnv) => HostedPairingStore | null;
    /** Optional shared rate limiter factory (defaults to in-memory `FixedWindowRateLimiter` for local dev). */
    createRateLimiter?: (env: NodeJS.ProcessEnv) => HostedRateLimiter;
    /** Optional default local dev store file path (used only outside production/serverless). */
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
 * - Fails closed with `503 storage_unavailable` in production or serverless environments
 *   whenever no durable store backend is configured; never falls back to temp files.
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

        // 2. Fail closed immediately in production/serverless if no durable store factory exists.
        if (productionOrServerless && !options.createDurableStore) {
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

        const configuredDevStorePath = !productionOrServerless
            ? resolve(
                  env[HOSTED_PAIRING_DEV_STORE_PATH_ENV]?.trim() ||
                      options.defaultDevStorePath ||
                      resolve(process.cwd(), 'scratch', 'hosted-pairing-dev.json'),
              )
            : '';

        const trustProxyProto = Boolean(options.createDurableStore) || env[HOSTED_PAIRING_TRUST_PROXY_ENV] === '1';
        const cacheKey = JSON.stringify({
            allowedOrigins,
            configuredDevStorePath,
            productionOrServerless,
            trustProxyProto,
            hasDurableFactory: Boolean(options.createDurableStore),
        });

        let activeHandler: HostedPairingHttpHandler;
        if (cached && cached.cacheKey === cacheKey) {
            activeHandler = cached.handler;
        } else {
            const durableStore = options.createDurableStore ? options.createDurableStore(env) : null;
            if (productionOrServerless && !durableStore) {
                return errorJsonResponse(
                    503,
                    'storage_unavailable',
                    'Hosted studio pairing requires a configured durable store in production or serverless environments.',
                    isHead,
                );
            }

            const store = durableStore ?? new FileHostedPairingStore({ filePath: configuredDevStorePath });
            const rateLimiter = options.createRateLimiter ? options.createRateLimiter(env) : new FixedWindowRateLimiter();
            const service = new HostedPairingService({
                store,
                now: options.now,
                rateLimiter,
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
