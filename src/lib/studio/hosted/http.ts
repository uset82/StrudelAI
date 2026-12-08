import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { HOSTED_MULTI_TRACK_ROUTE, HOSTED_RANGE_ROUTE, HOSTED_SETLIST_ROUTE, hostedLaneFromRoute, type HostedLane } from '../hostedLanes';
import { handleHostedMcpHttpRequest } from './mcp';
import { defaultHintForHostedError, type HostedPairingService } from './service';
import {
    DEFAULT_HOSTED_CLIENT_RATE_LIMITS,
    DEFAULT_HOSTED_GLOBAL_RATE_LIMITS,
    HOSTED_PAIRING_DEFAULTS,
    HostedPairingError,
    STUDIO_HOSTED_API_PREFIX,
    type HostedApiEnvelope,
    type HostedRateLimitAction,
    type HostedRateLimitDecision,
    type HostedRateLimiter,
} from './types';

const UUID_PATTERN = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}';
const REQUEST_ID_PATTERN = '[A-Za-z0-9_-]{1,80}';
const SAFE_PATH_PATTERN = /^[A-Za-z0-9_/-]+$/;
const BEARER_HEADER_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/i;
const OWNER_ROUTE_PATTERN = new RegExp(`^/owner/(${UUID_PATTERN})/(sync|revoke|renew|reissue-code|revoke-control)$`);
const OWNER_PAIR_REQUESTS_PATTERN = /^\/owner\/pair-requests$/;
const OWNER_PAIR_REQUEST_DECIDE_PATTERN = new RegExp(`^/owner/pair-requests/(${REQUEST_ID_PATTERN})/decide$`);
const AGENT_PAIR_REQUEST_CLAIM_PATTERN = new RegExp(`^/pair/request/(${REQUEST_ID_PATTERN})/claim$`);
const SESSION_PROJECT_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/project$`);
const SESSION_TAKE_STATUS_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/take-status$`);
const SESSION_TAKE_WAIT_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/take-wait$`);
const SESSION_DRAFTS_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/drafts$`);
const SESSION_SETLIST_DRAFTS_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/${HOSTED_SETLIST_ROUTE}$`);
const SESSION_LANE_DRAFTS_PATTERN = new RegExp(
    `^/sessions/(${UUID_PATTERN})/(arrange-drafts|ssnn-drafts|voice-drafts|mixer-drafts|dj-drafts)$`,
);
const SESSION_MULTI_TRACK_DRAFTS_PATTERN = new RegExp(
    `^/sessions/(${UUID_PATTERN})/${HOSTED_MULTI_TRACK_ROUTE}$`,
);
const SESSION_RANGE_DRAFTS_PATTERN = new RegExp(
    `^/sessions/(${UUID_PATTERN})/${HOSTED_RANGE_ROUTE}$`,
);
const SESSION_REQUEST_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/requests/(${REQUEST_ID_PATTERN})$`);
const SESSION_COMMANDS_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/commands$`);
const SESSION_COMMAND_PATTERN = new RegExp(`^/sessions/(${UUID_PATTERN})/commands/(${REQUEST_ID_PATTERN})$`);

export interface HostedPairingHttpOptions {
    /**
     * Exact allowed browser origins for owner routes (`pair/start`, `owner/{id}/sync`, `owner/{id}/revoke`).
     * Each entry must be an exact `https://` origin, or an exact loopback `http://` origin for local testing.
     */
    allowedOrigins: readonly string[];
    /** Route prefix. Defaults to `/api/studio/v1`. */
    prefix?: string;
    /**
     * Enforce HTTPS transport on incoming requests.
     * Defaults to `true` when all `allowedOrigins` use `https:`, or `false` if a loopback `http:` origin is configured.
     */
    requireHttps?: boolean;
    /** Trust the `X-Forwarded-Proto` header when deployed behind a TLS-terminating proxy (default `false`). */
    trustProxyProto?: boolean;
    /** Optional extractor for a non-secret rate-limiting client key (for example, a hashed client IP). */
    getClientKey?: (request: Request) => string;
    /** Max JSON body size in bytes for browser owner endpoints (default 1,100,000). */
    ownerBodyLimitBytes?: number;
    /** Max JSON body size in bytes for IDE/agent endpoints (default 65,536). */
    agentBodyLimitBytes?: number;
}

export interface HostedPairingHttpHandler {
    readonly prefix: string;
    handleRequest(request: Request): Promise<Response>;
}

export interface FixedWindowRateLimiterOptions {
    windowMs?: number;
    limits?: Partial<Record<HostedRateLimitAction, number>>;
    globalLimits?: Partial<Record<HostedRateLimitAction, number>>;
    maxBuckets?: number;
}

function resolveRateLimitConfig(
    limits?: Partial<Record<HostedRateLimitAction, number>>,
    globalLimits?: Partial<Record<HostedRateLimitAction, number>>,
): {
    clientLimits: Record<HostedRateLimitAction, number>;
    resolvedGlobalLimits: Record<HostedRateLimitAction, number>;
} {
    const clientLimits: Record<HostedRateLimitAction, number> = {
        ...DEFAULT_HOSTED_CLIENT_RATE_LIMITS,
        ...limits,
    };
    const resolvedGlobalLimits = {} as Record<HostedRateLimitAction, number>;
    for (const action of Object.keys(DEFAULT_HOSTED_CLIENT_RATE_LIMITS) as HostedRateLimitAction[]) {
        const clientLimit = clientLimits[action];
        if (!Number.isSafeInteger(clientLimit) || clientLimit <= 0) {
            throw new Error(`Rate limiter per-client limit for "${action}" must be a positive integer.`);
        }
        const explicitGlobal = globalLimits?.[action];
        const globalLimit =
            explicitGlobal !== undefined
                ? explicitGlobal
                : Math.max(DEFAULT_HOSTED_GLOBAL_RATE_LIMITS[action], clientLimit);
        if (!Number.isSafeInteger(globalLimit) || globalLimit < clientLimit) {
            throw new Error(
                `Rate limiter global backup limit for "${action}" must be an integer >= per-client limit (${clientLimit}).`,
            );
        }
        resolvedGlobalLimits[action] = globalLimit;
    }
    return { clientLimits, resolvedGlobalLimits };
}

/**
 * Simple bounded in-memory fixed-window rate limiter with per-client isolation and a higher
 * global backup cap for local verification and single-instance use.
 * Multi-instance production deployments on Netlify use `PostgresHostedRateLimiter`.
 */
export class FixedWindowRateLimiter implements HostedRateLimiter {
    private readonly windowMs: number;
    private readonly limits: Record<HostedRateLimitAction, number>;
    private readonly globalLimits: Record<HostedRateLimitAction, number>;
    private readonly maxBuckets: number;
    private readonly buckets = new Map<string, { count: number; resetAt: number }>();

    constructor(options: FixedWindowRateLimiterOptions = {}) {
        const windowMs = options.windowMs ?? 60_000;
        if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
            throw new Error('FixedWindowRateLimiter option "windowMs" must be a positive integer.');
        }
        const maxBuckets = options.maxBuckets ?? 2_048;
        if (!Number.isSafeInteger(maxBuckets) || maxBuckets <= 0) {
            throw new Error('FixedWindowRateLimiter option "maxBuckets" must be a positive integer.');
        }
        const { clientLimits, resolvedGlobalLimits } = resolveRateLimitConfig(options.limits, options.globalLimits);
        this.windowMs = windowMs;
        this.limits = clientLimits;
        this.globalLimits = resolvedGlobalLimits;
        this.maxBuckets = maxBuckets;
    }

    private sweepExpired(now: number): void {
        if (this.buckets.size < this.maxBuckets) return;
        for (const [bucketKey, entry] of this.buckets) {
            if (entry.resetAt <= now) this.buckets.delete(bucketKey);
        }
    }

    check({ key, action, now }: { key: string; action: HostedRateLimitAction; now: number }): HostedRateLimitDecision {
        this.sweepExpired(now);

        // 1. Per-client bucket checked first so one abusive client cannot exhaust the global backup cap.
        const clientBucketKey = `${action}:c:${key}`;
        const clientLimit = this.limits[action];
        const existingClient = this.buckets.get(clientBucketKey);
        if (existingClient && existingClient.resetAt > now && existingClient.count >= clientLimit) {
            return { allowed: false, retryAfterMs: Math.max(0, existingClient.resetAt - now) };
        }
        if (!existingClient || existingClient.resetAt <= now) {
            this.buckets.set(clientBucketKey, { count: 1, resetAt: now + this.windowMs });
        } else {
            existingClient.count += 1;
        }

        // 2. Higher global backup cap protects aggregate capacity across many distinct clients.
        const globalBucketKey = `${action}:global`;
        const globalLimit = this.globalLimits[action];
        const existingGlobal = this.buckets.get(globalBucketKey);
        if (existingGlobal && existingGlobal.resetAt > now && existingGlobal.count >= globalLimit) {
            return { allowed: false, retryAfterMs: Math.max(0, existingGlobal.resetAt - now) };
        }
        if (!existingGlobal || existingGlobal.resetAt <= now) {
            this.buckets.set(globalBucketKey, { count: 1, resetAt: now + this.windowMs });
        } else {
            existingGlobal.count += 1;
        }

        return { allowed: true };
    }
}

function isAllowedOriginSyntax(origin: string): { ok: boolean; isHttps: boolean } {
    try {
        const parsed = new URL(origin);
        if (parsed.origin !== origin) return { ok: false, isHttps: false };
        if (parsed.protocol === 'https:') return { ok: true, isHttps: true };
        if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
            return { ok: true, isHttps: false };
        }
        return { ok: false, isHttps: false };
    } catch {
        return { ok: false, isHttps: false };
    }
}

function normalizePrefix(prefix: string): string {
    if (!prefix || !prefix.startsWith('/') || prefix.endsWith('/') || !SAFE_PATH_PATTERN.test(prefix) || prefix.includes('//')) {
        throw new Error('Hosted pairing HTTP prefix must start with "/", omit trailing "/", and contain only safe path characters.');
    }
    return prefix;
}

function readBearerToken(authorizationHeader: string | null): string | undefined {
    const match = authorizationHeader?.match(BEARER_HEADER_PATTERN);
    return match?.[1];
}

function securityHeaders(allowOrigin?: string, extra?: Record<string, string>): Headers {
    const headers = new Headers({
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        Vary: 'Origin',
        ...extra,
    });
    if (allowOrigin) {
        headers.set('Access-Control-Allow-Origin', allowOrigin);
    }
    return headers;
}

function jsonResponse<T>(status: number, body: HostedApiEnvelope<T>, allowOrigin?: string, extra?: Record<string, string>): Response {
    const headers = securityHeaders(allowOrigin, {
        'Content-Type': 'application/json; charset=utf-8',
        ...extra,
    });
    return new Response(JSON.stringify(body), { status, headers });
}

export async function readJsonBody(request: Request, limitBytes: number): Promise<unknown> {
    const contentType = request.headers.get('content-type') ?? '';
    if (!/^application\/json(?:;|$)/i.test(contentType)) {
        throw new HostedPairingError('invalid_content_type', 'Studio pairing requires application/json.', 415);
    }

    const declaredLength = request.headers.get('content-length');
    if (declaredLength !== null) {
        const parsedLength = Number(declaredLength);
        if (Number.isFinite(parsedLength) && parsedLength > limitBytes) {
            throw new HostedPairingError('body_limit', 'Studio pairing body is too large.', 413);
        }
    }

    if (!request.body) {
        throw new HostedPairingError('invalid_json', 'Studio pairing request is not valid JSON.', 400);
    }

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalBytes += value.byteLength;
            if (totalBytes > limitBytes) {
                await reader.cancel().catch(() => {});
                throw new HostedPairingError('body_limit', 'Studio pairing body is too large.', 413);
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
    }

    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(combined);
        return JSON.parse(text) as unknown;
    } catch {
        throw new HostedPairingError('invalid_json', 'Studio pairing request is not valid JSON.', 400);
    }
}

type MatchedRoute =
    | { channel: 'owner'; action: 'pair_start'; allow: string }
    | { channel: 'owner'; action: 'owner_sync'; sessionId: string; allow: string }
    | { channel: 'owner'; action: 'owner_revoke'; sessionId: string; allow: string }
    | { channel: 'owner'; action: 'owner_renew'; sessionId: string; allow: string }
    | { channel: 'owner'; action: 'owner_reissue'; sessionId: string; allow: string }
    | { channel: 'owner'; action: 'owner_revoke_control'; sessionId: string; allow: string }
    | { channel: 'owner'; action: 'owner_pair_requests'; allow: string }
    | { channel: 'owner'; action: 'owner_pair_request_decide'; requestId: string; allow: string }
    | { channel: 'agent'; action: 'pair_redeem'; allow: string }
    | { channel: 'agent'; action: 'pair_request'; allow: string }
    | { channel: 'agent'; action: 'pair_request_claim'; requestId: string; allow: string }
    | { channel: 'agent'; action: 'mcp'; allow: string }
    | { channel: 'agent'; action: 'project'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'take_status'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'take_wait'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'drafts'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'setlist_drafts'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'multi_track_drafts'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'range_drafts'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'lane_drafts'; sessionId: string; lane: HostedLane; allow: string }
    | { channel: 'agent'; action: 'request_status'; sessionId: string; requestId: string; allow: string }
    | { channel: 'agent'; action: 'commands'; sessionId: string; allow: string }
    | { channel: 'agent'; action: 'command_status'; sessionId: string; requestId: string; allow: string };

function matchRoute(subpath: string): MatchedRoute | null {
    if (subpath === '/pair/start') return { channel: 'owner', action: 'pair_start', allow: 'POST, OPTIONS' };
    if (subpath === '/pair/redeem') return { channel: 'agent', action: 'pair_redeem', allow: 'POST' };
    if (subpath === '/pair/request') return { channel: 'agent', action: 'pair_request', allow: 'POST' };
    if (subpath === '/mcp') return { channel: 'agent', action: 'mcp', allow: 'POST, DELETE' };

    const pairClaimMatch = subpath.match(AGENT_PAIR_REQUEST_CLAIM_PATTERN);
    if (pairClaimMatch) {
        return { channel: 'agent', action: 'pair_request_claim', requestId: pairClaimMatch[1], allow: 'POST' };
    }

    if (OWNER_PAIR_REQUESTS_PATTERN.test(subpath)) {
        return { channel: 'owner', action: 'owner_pair_requests', allow: 'POST, OPTIONS' };
    }
    const ownerDecideMatch = subpath.match(OWNER_PAIR_REQUEST_DECIDE_PATTERN);
    if (ownerDecideMatch) {
        return { channel: 'owner', action: 'owner_pair_request_decide', requestId: ownerDecideMatch[1], allow: 'POST, OPTIONS' };
    }

    const ownerMatch = subpath.match(OWNER_ROUTE_PATTERN);
    if (ownerMatch) {
        const op = ownerMatch[2];
        const action =
            op === 'sync' ? 'owner_sync' :
            op === 'revoke' ? 'owner_revoke' :
            op === 'renew' ? 'owner_renew' :
            op === 'revoke-control' ? 'owner_revoke_control' : 'owner_reissue';
        return {
            channel: 'owner',
            action,
            sessionId: ownerMatch[1],
            allow: 'POST, OPTIONS',
        };
    }

    const projectMatch = subpath.match(SESSION_PROJECT_PATTERN);
    if (projectMatch) return { channel: 'agent', action: 'project', sessionId: projectMatch[1], allow: 'GET' };

    const takeStatusMatch = subpath.match(SESSION_TAKE_STATUS_PATTERN);
    if (takeStatusMatch) return { channel: 'agent', action: 'take_status', sessionId: takeStatusMatch[1], allow: 'GET' };

    const takeWaitMatch = subpath.match(SESSION_TAKE_WAIT_PATTERN);
    if (takeWaitMatch) return { channel: 'agent', action: 'take_wait', sessionId: takeWaitMatch[1], allow: 'POST' };

    const draftsMatch = subpath.match(SESSION_DRAFTS_PATTERN);
    if (draftsMatch) return { channel: 'agent', action: 'drafts', sessionId: draftsMatch[1], allow: 'POST' };

    const setlistMatch = subpath.match(SESSION_SETLIST_DRAFTS_PATTERN);
    if (setlistMatch) return { channel: 'agent', action: 'setlist_drafts', sessionId: setlistMatch[1], allow: 'POST' };

    const multiTrackMatch = subpath.match(SESSION_MULTI_TRACK_DRAFTS_PATTERN);
    if (multiTrackMatch) {
        return { channel: 'agent', action: 'multi_track_drafts', sessionId: multiTrackMatch[1], allow: 'POST' };
    }

    const rangeMatch = subpath.match(SESSION_RANGE_DRAFTS_PATTERN);
    if (rangeMatch) {
        return { channel: 'agent', action: 'range_drafts', sessionId: rangeMatch[1], allow: 'POST' };
    }

    const laneDraftsMatch = subpath.match(SESSION_LANE_DRAFTS_PATTERN);
    if (laneDraftsMatch) {
        const lane = hostedLaneFromRoute(laneDraftsMatch[2]);
        if (lane) {
            return { channel: 'agent', action: 'lane_drafts', sessionId: laneDraftsMatch[1], lane, allow: 'POST' };
        }
    }

    const requestMatch = subpath.match(SESSION_REQUEST_PATTERN);
    if (requestMatch) {
        return {
            channel: 'agent',
            action: 'request_status',
            sessionId: requestMatch[1],
            requestId: requestMatch[2],
            allow: 'GET',
        };
    }

    const commandsMatch = subpath.match(SESSION_COMMANDS_PATTERN);
    if (commandsMatch) return { channel: 'agent', action: 'commands', sessionId: commandsMatch[1], allow: 'POST' };

    const commandMatch = subpath.match(SESSION_COMMAND_PATTERN);
    if (commandMatch) {
        return {
            channel: 'agent',
            action: 'command_status',
            sessionId: commandMatch[1],
            requestId: commandMatch[2],
            allow: 'GET',
        };
    }

    return null;
}

/**
 * Create a Web Standard Fetch (`Request` -> `Response`) HTTP handler for the hosted Studio
 * pairing contract under `/api/studio/v1`.
 *
 * This handler is transport-agnostic so Next.js Route Handlers (Netlify) and local Node HTTP
 * servers share identical routing, origin enforcement, authorization, and error envelopes.
 */
export function createHostedPairingHttpHandler(
    service: HostedPairingService,
    options: HostedPairingHttpOptions,
): HostedPairingHttpHandler {
    if (!options.allowedOrigins.length) {
        throw new Error('Hosted pairing HTTP handler requires at least one allowed browser origin.');
    }
    const allowedOrigins = new Set<string>();
    let allHttps = true;
    for (const origin of options.allowedOrigins) {
        const checked = isAllowedOriginSyntax(origin);
        if (!checked.ok) {
            throw new Error(`Invalid allowed origin for hosted pairing: expected exact https:// or loopback http:// origin.`);
        }
        if (!checked.isHttps) allHttps = false;
        allowedOrigins.add(origin);
    }

    const prefix = normalizePrefix(options.prefix ?? STUDIO_HOSTED_API_PREFIX);
    const requireHttps = options.requireHttps ?? allHttps;
    const trustProxyProto = options.trustProxyProto ?? false;
    const ownerBodyLimitBytes = options.ownerBodyLimitBytes ?? HOSTED_PAIRING_DEFAULTS.ownerBodyLimitBytes;
    const agentBodyLimitBytes = options.agentBodyLimitBytes ?? HOSTED_PAIRING_DEFAULTS.agentBodyLimitBytes;

    const handleRequest = async (request: Request): Promise<Response> => {
        let corsOrigin: string | undefined;
        let allowHeader: string | undefined;

        try {
            let url: URL;
            try {
                url = new URL(request.url);
            } catch {
                throw new HostedPairingError('invalid_input', 'Malformed request URL.', 400);
            }

            if (requireHttps) {
                const forwarded = trustProxyProto
                    ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
                    : undefined;
                if (url.protocol !== 'https:' && forwarded !== 'https') {
                    throw new HostedPairingError('insecure_transport', 'Hosted studio pairing requires HTTPS.', 403);
                }
            }

            if (url.search !== '') {
                throw new HostedPairingError(
                    'invalid_input',
                    'Query parameters and URL credentials are not permitted on studio pairing endpoints.',
                    400,
                );
            }

            const pathname = url.pathname;
            if (!pathname.startsWith(`${prefix}/`) || !SAFE_PATH_PATTERN.test(pathname) || pathname.includes('//')) {
                throw new HostedPairingError('not_found', 'This studio pairing endpoint is unavailable.', 404);
            }

            const subpath = pathname.slice(prefix.length);
            const route = matchRoute(subpath);
            if (!route) {
                throw new HostedPairingError('not_found', 'This studio pairing endpoint is unavailable.', 404);
            }

            const method = request.method.toUpperCase();
            const origin = request.headers.get('origin');

            if (route.channel === 'owner') {
                if (!origin || !allowedOrigins.has(origin)) {
                    throw new HostedPairingError('invalid_origin', 'This origin is not authorized for this pairing operation.', 403);
                }
                corsOrigin = origin;

                if (method === 'OPTIONS') {
                    const reqMethod = request.headers.get('access-control-request-method')?.toUpperCase();
                    if (reqMethod !== 'POST') {
                        allowHeader = route.allow;
                        throw new HostedPairingError('invalid_method', 'This browser endpoint requires POST.', 405);
                    }
                    const privateNetworkHeader =
                        request.headers.get('access-control-request-private-network') === 'true'
                            ? { 'Access-Control-Allow-Private-Network': 'true' }
                            : undefined;
                    return new Response(null, {
                        status: 204,
                        headers: securityHeaders(corsOrigin, {
                            'Access-Control-Allow-Methods': 'POST',
                            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
                            ...privateNetworkHeader,
                        }),
                    });
                }

                if (method !== 'POST') {
                    allowHeader = route.allow;
                    throw new HostedPairingError('method_not_allowed', 'Method not allowed for this pairing endpoint.', 405);
                }
            } else {
                // External IDE / agent routes never emit CORS headers and reject browser Origin contexts.
                if (origin !== null) {
                    throw new HostedPairingError('invalid_origin', 'This origin is not authorized for this pairing operation.', 403);
                }
                if (route.action === 'mcp') {
                    const callContext = options.getClientKey ? { rateLimitKey: options.getClientKey(request) } : undefined;
                    return await handleHostedMcpHttpRequest(request, service, {
                        context: callContext,
                        readBody: async (req) => {
                            try {
                                return { ok: true, value: await readJsonBody(req, agentBodyLimitBytes) };
                            } catch (err) {
                                return {
                                    ok: false,
                                    error:
                                        err instanceof HostedPairingError
                                            ? err
                                            : new HostedPairingError('invalid_json', 'Studio pairing request is not valid JSON.', 400),
                                };
                            }
                        },
                    });
                }
                const expectedMethod =
                    route.action === 'project' || route.action === 'take_status' || route.action === 'request_status' || route.action === 'command_status'
                        ? 'GET'
                        : 'POST';
                if (method !== expectedMethod) {
                    allowHeader = route.allow;
                    throw new HostedPairingError('method_not_allowed', 'Method not allowed for this pairing endpoint.', 405);
                }
            }

            const token = readBearerToken(request.headers.get('authorization'));
            const callContext = options.getClientKey ? { rateLimitKey: options.getClientKey(request) } : undefined;

            let result: unknown;
            if (route.action === 'pair_start') {
                const body = await readJsonBody(request, ownerBodyLimitBytes);
                result = await service.startPairing(corsOrigin!, body, callContext);
            } else if (route.action === 'owner_sync') {
                const body = await readJsonBody(request, ownerBodyLimitBytes);
                result = await service.syncBrowser(route.sessionId, corsOrigin!, token, body, callContext);
            } else if (route.action === 'owner_revoke') {
                await request.body?.cancel().catch(() => {});
                result = await service.revokeSession(route.sessionId, corsOrigin!, token, callContext);
            } else if (route.action === 'owner_renew') {
                await request.body?.cancel().catch(() => {});
                result = await service.renewSession(route.sessionId, corsOrigin!, token, callContext);
            } else if (route.action === 'owner_reissue') {
                await request.body?.cancel().catch(() => {});
                result = await service.reissuePairCode(route.sessionId, corsOrigin!, token, callContext);
            } else if (route.action === 'owner_revoke_control') {
                await request.body?.cancel().catch(() => {});
                result = await service.revokeControl(route.sessionId, corsOrigin!, token, callContext);
            } else if (route.action === 'owner_pair_requests') {
                let room: string | undefined;
                const ct = request.headers.get('content-type')?.toLowerCase() ?? '';
                if (ct.includes('application/json') && request.body) {
                    const body = await readJsonBody(request, ownerBodyLimitBytes).catch(() => null);
                    if (body && typeof body === 'object' && typeof (body as { room?: unknown }).room === 'string') {
                        const trimmed = (body as { room: string }).room.trim();
                        if (trimmed) room = trimmed;
                    }
                } else {
                    await request.body?.cancel().catch(() => {});
                }
                result = await service.listPendingPairRequests(corsOrigin!, callContext, room ? { room } : undefined);
            } else if (route.action === 'owner_pair_request_decide') {
                const body = await readJsonBody(request, ownerBodyLimitBytes);
                result = await service.decidePairRequest(route.requestId, corsOrigin!, body, callContext);
            } else if (route.action === 'pair_redeem') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.redeemPairing(body, callContext);
            } else if (route.action === 'pair_request') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.createHttpPairRequest(body, callContext);
            } else if (route.action === 'pair_request_claim') {
                let waitMs = 0;
                const ct = request.headers.get('content-type')?.toLowerCase() ?? '';
                if (ct.includes('application/json') && request.body) {
                    const body = await readJsonBody(request, agentBodyLimitBytes).catch(() => null);
                    if (body && typeof body === 'object' && typeof (body as { waitMs?: unknown }).waitMs === 'number') {
                        waitMs = (body as { waitMs: number }).waitMs;
                    }
                } else {
                    await request.body?.cancel().catch(() => {});
                }
                result = await service.claimHttpPairRequest(route.requestId, token, callContext, { waitMs });
            } else if (route.action === 'project') {
                result = await service.getProject(route.sessionId, token, callContext);
            } else if (route.action === 'take_status') {
                result = await service.getTakeStatus(route.sessionId, token, callContext);
            } else if (route.action === 'take_wait') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.waitTakeStatus(route.sessionId, token, body, callContext);
            } else if (route.action === 'drafts') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitDraft(route.sessionId, token, body, callContext);
            } else if (route.action === 'setlist_drafts') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitSetlistDraft(route.sessionId, token, body, callContext);
            } else if (route.action === 'multi_track_drafts') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitMultiTrackDraft(route.sessionId, token, body, callContext);
            } else if (route.action === 'range_drafts') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitRangeDraft(route.sessionId, token, body, callContext);
            } else if (route.action === 'lane_drafts') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitLaneDraft(route.sessionId, token, route.lane, body, callContext);
            } else if (route.action === 'request_status') {
                result = await service.getRequestStatus(route.sessionId, token, route.requestId, callContext);
            } else if (route.action === 'commands') {
                const body = await readJsonBody(request, agentBodyLimitBytes);
                result = await service.submitCommand(route.sessionId, token, body, callContext);
            } else {
                result = await service.getCommandStatus(route.sessionId, token, route.requestId, callContext);
            }

            return jsonResponse(200, { ok: true, result }, corsOrigin);
        } catch (error) {
            const failure =
                error instanceof HostedPairingError
                    ? error
                    : new HostedPairingError('internal_error', 'The hosted studio pairing service could not fulfill this request.', 500);
            const extraHeaders: Record<string, string> = {};
            if (allowHeader) extraHeaders.Allow = allowHeader;
            if (failure.retryAfterMs !== undefined) {
                extraHeaders['Retry-After'] = String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000)));
            }
            const extra = Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined;
            const responseCorsOrigin = failure.code === 'invalid_origin' ? undefined : corsOrigin;
            return jsonResponse(
                failure.status,
                {
                    ok: false,
                    error: {
                        code: failure.code,
                        message: failure.message,
                        hint: failure.hint ?? defaultHintForHostedError(failure.code),
                        ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
                        ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}),
                    },
                },
                responseCorsOrigin,
                extra,
            );
        }
    };

    return { prefix, handleRequest };
}

function sendNodeError(response: ServerResponse, status: number, code: string, message: string): void {
    response.statusCode = status;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Vary', 'Origin');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ ok: false, error: { code, message } }));
}

async function readNodeRequestBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
    const declaredLength = Number(request.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new HostedPairingError('body_limit', 'Studio pairing body is too large.', 413);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
            throw new HostedPairingError('body_limit', 'Studio pairing body is too large.', 413);
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}

/**
 * Wrap the hosted Fetch HTTP handler in a Node `http.Server` for local integration,
 * client compatibility, and restart verification tests.
 */
export function createHostedPairingHttpServer(
    service: HostedPairingService,
    options: HostedPairingHttpOptions,
): Server {
    const handler = createHostedPairingHttpHandler(service, options);
    const maxBodyBytes = Math.max(
        options.ownerBodyLimitBytes ?? HOSTED_PAIRING_DEFAULTS.ownerBodyLimitBytes,
        options.agentBodyLimitBytes ?? HOSTED_PAIRING_DEFAULTS.agentBodyLimitBytes,
    );

    const server = createServer(
        { requestTimeout: 8_000, headersTimeout: 5_000, keepAliveTimeout: 3_000 },
        async (req: IncomingMessage, res: ServerResponse) => {
            try {
                const rawUrl = req.url ?? '/';
                const queryIndex = rawUrl.indexOf('?');
                const rawPath = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
                if (!SAFE_PATH_PATTERN.test(rawPath) || rawPath.includes('//') || rawPath.includes('..')) {
                    if (!req.complete) {
                        res.setHeader('Connection', 'close');
                        req.resume();
                    }
                    sendNodeError(res, 404, 'not_found', 'This studio pairing endpoint is unavailable.');
                    return;
                }

                const rawHost = req.headers.host;
                if (!rawHost || /[\s/\\]/.test(rawHost)) {
                    if (!req.complete) {
                        res.setHeader('Connection', 'close');
                        req.resume();
                    }
                    sendNodeError(res, 400, 'invalid_host', 'Missing or invalid Host header.');
                    return;
                }

                const method = (req.method ?? 'GET').toUpperCase();
                const headers = new Headers();
                for (const [key, value] of Object.entries(req.headers)) {
                    if (value === undefined) continue;
                    if (Array.isArray(value)) {
                        for (const item of value) headers.append(key, item);
                    } else {
                        headers.set(key, value);
                    }
                }

                const isTlsSocket = 'encrypted' in req.socket && Boolean((req.socket as { encrypted?: boolean }).encrypted);
                const protocol = isTlsSocket ? 'https' : 'http';
                const fullUrl = `${protocol}://${rawHost}${rawUrl}`;

                let body: ArrayBuffer | undefined;
                if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
                    const buf = await readNodeRequestBody(req, maxBodyBytes);
                    body = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
                } else {
                    req.resume();
                }

                const webRequest = new Request(fullUrl, {
                    method,
                    headers,
                    ...(body !== undefined ? { body } : {}),
                });

                const webResponse = await handler.handleRequest(webRequest);
                res.statusCode = webResponse.status;
                webResponse.headers.forEach((value, key) => {
                    res.setHeader(key, value);
                });
                if (webResponse.status === 204 || method === 'HEAD') {
                    res.end();
                } else {
                    const payload = Buffer.from(await webResponse.arrayBuffer());
                    res.end(payload);
                }
            } catch (error) {
                if (!req.complete) {
                    res.setHeader('Connection', 'close');
                    req.resume();
                }
                const failure =
                    error instanceof HostedPairingError
                        ? error
                        : new HostedPairingError('internal_error', 'The hosted studio pairing service could not fulfill this request.', 500);
                sendNodeError(res, failure.status, failure.code, failure.message);
            }
        },
    );

    server.setTimeout(8_000, (socket) => socket.destroy());
    server.maxConnections = 64;
    return server;
}
