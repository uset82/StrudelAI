import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    createHostedPairingNextRoute,
    HOSTED_PAIRING_ENABLED_ENV,
    HOSTED_PAIRING_ORIGINS_ENV,
    HOSTED_PAIRING_RATE_KEY_SECRET_ENV,
    NETLIFY_CLIENT_IP_HEADER,
} from './nextRoute';
import {
    migrateHostedPairingPostgres,
    PostgresHostedPairingStore,
    PostgresHostedRateLimiter,
    type HostedSqlExecutor,
} from './postgresStore';
import {
    DEFAULT_HOSTED_CLIENT_RATE_LIMITS,
    STUDIO_HOSTED_API_PREFIX,
    type HostedPairingSnapshot,
    type HostedRedeemResult,
    type HostedStartPairingResult,
} from './types';

export interface HostedPreviewGateCheck {
    name: string;
    status: 'ok' | 'fail' | 'skipped';
    detail: string;
}

export interface HostedPreviewGateReport {
    ok: boolean;
    mode: 'dry-run' | 'live' | 'expect-disabled';
    targetOrigin: string;
    checks: HostedPreviewGateCheck[];
}

export interface EvaluateHostedPreviewGateOptions {
    /** Exact origin of the preview deployment (`https://...`, or loopback `http://...` in local tests). */
    baseUrl: string;
    /** When true, expects the hosted feature flag to be off (`404 not_found`). */
    expectDisabled?: boolean;
    /** Primary HTTP client (`fetch` signature). */
    fetchImpl?: typeof fetch;
    /**
     * Optional secondary HTTP client representing an independent client IP (for example, a second
     * network interface or local test harness injecting a distinct `x-nf-client-connection-ip`).
     */
    secondClientFetchImpl?: typeof fetch;
    /** Per-client `pair_redeem` limit expected before `429 rate_limited` (defaults to 20). */
    expectedRedeemLimit?: number;
    /** Per-request timeout in ms (defaults to 10,000). */
    timeoutMs?: number;
}

export interface RunHostedPreviewGateDryRunOptions {
    createSql?: () => Promise<{ sql: HostedSqlExecutor; close?: () => Promise<void> }>;
    now?: () => number;
}

export interface RunHostedPreviewGateCliOptions {
    args?: readonly string[];
    fetchImpl?: typeof fetch;
    secondClientFetchImpl?: typeof fetch;
    createDryRunSql?: RunHostedPreviewGateDryRunOptions['createSql'];
    writeStdout?: (line: string) => void;
    writeStderr?: (line: string) => void;
}

const DUMMY_INVALID_PAIR_CODE = '000000000000000000000000';
const DISPOSABLE_SNAPSHOT: HostedPairingSnapshot = Object.freeze({
    revision: 1,
    tracks: Object.freeze({
        drums: 's("bd sd")',
        bass: 'note("e2 g2").s("triangle")',
        melody: '',
        voice: '',
        fx: '',
    }),
});

const SECRET_LIKE_PATTERNS = [
    /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
    /postgres(?:ql)?:\/\/\S+/gi,
    /\bnpg_[A-Za-z0-9_-]+/g,
    /\bsk-[A-Za-z0-9_-]{12,}/g,
    /\b[A-Za-z0-9_-]{43}\b/g,
];

/** Redact any accidental credential-shaped token or connection string before printing. */
export function sanitizePreviewGateText(text: string): string {
    let out = text;
    for (const pattern of SECRET_LIKE_PATTERNS) {
        out = out.replace(pattern, '[REDACTED]');
    }
    return out;
}

function parseExactPreviewOrigin(raw: string): string {
    let parsed: URL;
    try {
        parsed = new URL(raw.trim());
    } catch {
        throw new Error('Preview URL must be a valid exact origin (for example, https://deploy-preview-1--example.netlify.app).');
    }
    if (parsed.origin !== raw.trim().replace(/\/$/, '') || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
        throw new Error('Preview URL must be an exact origin without path, query, hash, or credentials.');
    }
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    if (!isHttps && !isLoopbackHttp) {
        throw new Error('Preview URL must use https:// (or loopback http:// in local tests).');
    }
    return parsed.origin;
}

async function readEnvelopeCode(response: Response): Promise<{ ok: boolean; code?: string; result?: unknown }> {
    try {
        const json = (await response.json()) as {
            ok?: boolean;
            result?: unknown;
            error?: { code?: string };
        };
        return {
            ok: json?.ok === true,
            code: typeof json?.error?.code === 'string' ? json.error.code : undefined,
            result: json?.result,
        };
    } catch {
        return { ok: false };
    }
}

export async function evaluateHostedPreviewGate(
    options: EvaluateHostedPreviewGateOptions,
): Promise<HostedPreviewGateReport> {
    const origin = parseExactPreviewOrigin(options.baseUrl);
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? 10_000;
    const expectedLimit = options.expectedRedeemLimit ?? DEFAULT_HOSTED_CLIENT_RATE_LIMITS.pair_redeem;
    const apiBase = `${origin}${STUDIO_HOSTED_API_PREFIX}`;
    const checks: HostedPreviewGateCheck[] = [];

    const sendJson = async (
        clientFetch: typeof fetch,
        path: string,
        init: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown } = {},
    ): Promise<{ status: number; ok: boolean; code?: string; result?: unknown }> => {
        const res = await clientFetch(`${apiBase}${path}`, {
            method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
            headers: {
                ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(init.headers ?? {}),
            },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
            redirect: 'error',
            cache: 'no-store',
            signal: AbortSignal.timeout(timeoutMs),
        });
        const parsed = await readEnvelopeCode(res);
        return { status: res.status, ...parsed };
    };

    if (options.expectDisabled) {
        try {
            const startRes = await sendJson(fetchImpl, '/pair/start', {
                headers: { Origin: origin },
                body: {
                    projectId: `gate-disabled-${randomUUID().slice(0, 8)}`,
                    scopes: ['read'],
                    snapshot: DISPOSABLE_SNAPSHOT,
                },
            });
            const redeemRes = await sendJson(fetchImpl, '/pair/redeem', {
                body: { code: DUMMY_INVALID_PAIR_CODE },
            });
            const bothDisabled =
                startRes.status === 404 &&
                startRes.code === 'not_found' &&
                redeemRes.status === 404 &&
                redeemRes.code === 'not_found';
            checks.push({
                name: 'flag_off_404',
                status: bothDisabled ? 'ok' : 'fail',
                detail: bothDisabled
                    ? 'pair/start and pair/redeem returned 404 not_found with flag off'
                    : `expected 404 not_found, received statuses ${startRes.status}/${redeemRes.status}`,
            });
        } catch {
            checks.push({
                name: 'flag_off_404',
                status: 'fail',
                detail: 'network or transport failure while checking disabled route',
            });
        }
        return {
            ok: checks.every((c) => c.status === 'ok'),
            mode: 'expect-disabled',
            targetOrigin: origin,
            checks,
        };
    }

    // 1. Durable disposable pairing: start -> redeem -> read project -> revoke -> verify 401.
    let sessionId = '';
    let ownerToken = '';
    try {
        const started = await sendJson(fetchImpl, '/pair/start', {
            headers: { Origin: origin },
            body: {
                projectId: `preview-gate-${randomUUID().slice(0, 8)}`,
                scopes: ['read'],
                snapshot: DISPOSABLE_SNAPSHOT,
            },
        });
        const startData = started.result as Partial<HostedStartPairingResult> | undefined;
        if (
            (started.status !== 200 && started.status !== 201) ||
            !started.ok ||
            typeof startData?.sessionId !== 'string' ||
            typeof startData?.code !== 'string' ||
            typeof startData?.ownerToken !== 'string'
        ) {
            checks.push({
                name: 'durable_pairing',
                status: 'fail',
                detail: `pair/start failed with HTTP ${started.status} (${started.code ?? 'unexpected_reply'})`,
            });
        } else {
            sessionId = startData.sessionId;
            ownerToken = startData.ownerToken;
            const pairCode = startData.code;

            const redeemed = await sendJson(fetchImpl, '/pair/redeem', {
                body: { code: pairCode },
            });
            const redeemData = redeemed.result as Partial<HostedRedeemResult> | undefined;
            if (redeemed.status !== 200 || !redeemed.ok || typeof redeemData?.token !== 'string') {
                checks.push({
                    name: 'durable_pairing',
                    status: 'fail',
                    detail: `pair/redeem failed with HTTP ${redeemed.status} (${redeemed.code ?? 'unexpected_reply'})`,
                });
            } else {
                const clientToken = redeemData.token;
                const projectRead = await sendJson(fetchImpl, `/sessions/${encodeURIComponent(sessionId)}/project`, {
                    method: 'GET',
                    headers: { Authorization: `Bearer ${clientToken}` },
                });
                const snap = projectRead.result as Partial<HostedPairingSnapshot> | undefined;
                const readMatches =
                    projectRead.status === 200 &&
                    projectRead.ok &&
                    snap?.revision === DISPOSABLE_SNAPSHOT.revision &&
                    snap?.tracks?.bass === DISPOSABLE_SNAPSHOT.tracks.bass;

                const revoked = await sendJson(fetchImpl, `/owner/${encodeURIComponent(sessionId)}/revoke`, {
                    headers: {
                        Origin: origin,
                        Authorization: `Bearer ${ownerToken}`,
                    },
                    body: {},
                });
                ownerToken = '';

                const afterRevoke = await sendJson(fetchImpl, `/sessions/${encodeURIComponent(sessionId)}/project`, {
                    method: 'GET',
                    headers: { Authorization: `Bearer ${clientToken}` },
                });
                const revokeClean =
                    revoked.status === 200 &&
                    afterRevoke.status === 401 &&
                    afterRevoke.code === 'unauthorized';

                checks.push({
                    name: 'durable_pairing',
                    status: readMatches && revokeClean ? 'ok' : 'fail',
                    detail:
                        readMatches && revokeClean
                            ? 'disposable pairing survived subsequent project read and revoked cleanly (401 after revoke)'
                            : `readMatches=${readMatches} (HTTP ${projectRead.status}), revokeClean=${revokeClean} (HTTP ${revoked.status}->${afterRevoke.status})`,
                });
            }
        }
    } catch {
        checks.push({
            name: 'durable_pairing',
            status: 'fail',
            detail: 'transport failure during disposable pairing check (redacted)',
        });
    } finally {
        if (sessionId && ownerToken) {
            await sendJson(fetchImpl, `/owner/${encodeURIComponent(sessionId)}/revoke`, {
                headers: { Origin: origin, Authorization: `Bearer ${ownerToken}` },
                body: {},
            }).catch(() => {});
        }
    }

    // 2. Shared per-client rate limiter: send invalid non-secret redeem probes until 429 rate_limited.
    let hit429At: number | null = null;
    try {
        const maxAttempts = expectedLimit + 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const probe = await sendJson(fetchImpl, '/pair/redeem', {
                body: { code: DUMMY_INVALID_PAIR_CODE },
            });
            if (probe.status === 429 && probe.code === 'rate_limited') {
                hit429At = attempt;
                break;
            }
            if (probe.status !== 401 || probe.code !== 'invalid_pair_code') {
                checks.push({
                    name: 'shared_rate_limiter',
                    status: 'fail',
                    detail: `unexpected HTTP ${probe.status} (${probe.code ?? 'unknown'}) on probe #${attempt} before 429`,
                });
                hit429At = -1;
                break;
            }
        }
        if (hit429At === null) {
            checks.push({
                name: 'shared_rate_limiter',
                status: 'fail',
                detail: `did not hit 429 rate_limited within ${expectedLimit + 3} pair/redeem probes`,
            });
        } else if (hit429At > 0) {
            checks.push({
                name: 'shared_rate_limiter',
                status: 'ok',
                detail: `client reached 429 rate_limited on probe #${hit429At}`,
            });
        }
    } catch {
        checks.push({
            name: 'shared_rate_limiter',
            status: 'fail',
            detail: 'transport failure during rate-limit check (redacted)',
        });
    }

    // 3. Independent client isolation while Client A is 429-throttled.
    if (!options.secondClientFetchImpl) {
        checks.push({
            name: 'other_client_unaffected',
            status: 'skipped',
            detail: 'single caller IP (run from a second network or use --dry-run to verify two-IP isolation)',
        });
    } else if (hit429At === null || hit429At <= 0) {
        checks.push({
            name: 'other_client_unaffected',
            status: 'fail',
            detail: 'skipped because primary client did not reach 429 rate_limited',
        });
    } else {
        try {
            const otherProbe = await sendJson(options.secondClientFetchImpl, '/pair/redeem', {
                body: { code: DUMMY_INVALID_PAIR_CODE },
            });
            const unaffected = otherProbe.status === 401 && otherProbe.code === 'invalid_pair_code';
            checks.push({
                name: 'other_client_unaffected',
                status: unaffected ? 'ok' : 'fail',
                detail: unaffected
                    ? 'second client remained unthrottled (401 invalid_pair_code, not 429)'
                    : `second client received unexpected HTTP ${otherProbe.status} (${otherProbe.code ?? 'unknown'})`,
            });
        } catch {
            checks.push({
                name: 'other_client_unaffected',
                status: 'fail',
                detail: 'transport failure on second client isolation check (redacted)',
            });
        }
    }

    return {
        ok: checks.every((c) => c.status === 'ok' || c.status === 'skipped') && checks.some((c) => c.status === 'ok'),
        mode: 'live',
        targetOrigin: origin,
        checks,
    };
}

async function defaultCreatePgliteSql(): Promise<{ sql: HostedSqlExecutor; close?: () => Promise<void> }> {
    // Dynamic specifier keeps @electric-sql/pglite out of Next.js production dependency traces.
    const pgliteModuleName = ['@electric-sql', 'pglite'].join('/');
    const mod = (await import(pgliteModuleName)) as {
        PGlite: new () => HostedSqlExecutor & { close?: () => Promise<void> };
    };
    const pg = new mod.PGlite();
    await migrateHostedPairingPostgres(pg);
    return {
        sql: pg,
        close: async () => {
            if (typeof pg.close === 'function') await pg.close();
        },
    };
}

/**
 * Self-contained local dry-run against PostgreSQL WASM (PGlite) simulating two separate
 * serverless route instances plus a third disabled-flag instance. Never touches network or Neon.
 */
export async function runHostedPreviewGateDryRun(
    options: RunHostedPreviewGateDryRunOptions = {},
): Promise<HostedPreviewGateReport> {
    const previewOrigin = 'https://preview-dry-run.strudelai.invalid';
    const ephemeralSecret = `dry-run-hmac-secret-${randomUUID()}`;
    const createSql = options.createSql ?? defaultCreatePgliteSql;
    const { sql, close } = await createSql();

    try {
        const makeRoute = (enabled: '1' | '0') =>
            createHostedPairingNextRoute({
                now: options.now,
                getEnv: () => ({
                    NODE_ENV: 'production',
                    NETLIFY: 'true',
                    [HOSTED_PAIRING_ENABLED_ENV]: enabled,
                    [HOSTED_PAIRING_ORIGINS_ENV]: previewOrigin,
                    [HOSTED_PAIRING_RATE_KEY_SECRET_ENV]: ephemeralSecret,
                }),
                createDurableStore: () => new PostgresHostedPairingStore({ sql }),
                createRateLimiter: () => new PostgresHostedRateLimiter({ sql }),
            });

        // Alternate requests across two separate route instances to prove state lives in Postgres, not memory.
        const instanceA = makeRoute('1');
        const instanceB = makeRoute('1');
        const disabledInstance = makeRoute('0');
        let toggle = 0;

        const makeClientFetch = (clientIp: string, routePicker: () => ReturnType<typeof makeRoute>): typeof fetch => {
            return async (input, init) => {
                const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
                const headers = new Headers(init?.headers);
                headers.set(NETLIFY_CLIENT_IP_HEADER, clientIp);
                headers.set('x-forwarded-proto', 'https');
                const req = new Request(url, { ...init, headers });
                return routePicker().handleRequest(req);
            };
        };

        const clientAFetch = makeClientFetch('203.0.113.10', () => (toggle++ % 2 === 0 ? instanceA : instanceB));
        const clientBFetch = makeClientFetch('198.51.100.22', () => instanceB);
        const disabledFetch = makeClientFetch('203.0.113.10', () => disabledInstance);

        const enabledReport = await evaluateHostedPreviewGate({
            baseUrl: previewOrigin,
            fetchImpl: clientAFetch,
            secondClientFetchImpl: clientBFetch,
        });
        const disabledReport = await evaluateHostedPreviewGate({
            baseUrl: previewOrigin,
            expectDisabled: true,
            fetchImpl: disabledFetch,
        });

        const checks = [...enabledReport.checks, ...disabledReport.checks];
        return {
            ok: checks.every((c) => c.status === 'ok'),
            mode: 'dry-run',
            targetOrigin: previewOrigin,
            checks,
        };
    } finally {
        if (close) await close().catch(() => {});
    }
}

export function formatHostedPreviewGateReport(report: HostedPreviewGateReport): string {
    const lines = [
        `Hosted Preview Gate (${report.mode}) — target: ${sanitizePreviewGateText(report.targetOrigin)}`,
        ...report.checks.map(
            (c) => `  [${c.status.toUpperCase()}] ${c.name}: ${sanitizePreviewGateText(c.detail)}`,
        ),
        `Overall: ${report.ok ? 'PASS' : 'FAIL'}`,
    ];
    return lines.join('\n');
}

export async function runHostedPreviewGateCli(
    options: RunHostedPreviewGateCliOptions = {},
): Promise<number> {
    const rawArgs = options.args ?? process.argv.slice(2);
    const writeOut = options.writeStdout ?? ((line: string) => process.stdout.write(`${line}\n`));
    const writeErr = options.writeStderr ?? ((line: string) => process.stderr.write(`${line}\n`));

    let dryRun = false;
    let expectDisabled = false;
    let jsonOut = false;
    let urlArg = '';

    for (let i = 0; i < rawArgs.length; i++) {
        const arg = rawArgs[i];
        if (arg === '--dry-run') {
            dryRun = true;
        } else if (arg === '--expect-disabled') {
            expectDisabled = true;
        } else if (arg === '--json') {
            jsonOut = true;
        } else if (arg === '--url' && i + 1 < rawArgs.length) {
            urlArg = rawArgs[++i];
        } else if (arg.startsWith('--url=')) {
            urlArg = arg.slice('--url='.length);
        } else if (!arg.startsWith('-') && !urlArg) {
            urlArg = arg;
        } else {
            writeErr(
                'Usage: tsx src/lib/studio/hosted/previewGate.ts (--dry-run | <https://preview-origin> [--expect-disabled]) [--json]',
            );
            return 2;
        }
    }

    if (dryRun && (urlArg || expectDisabled)) {
        writeErr('Cannot combine --dry-run with a target URL or --expect-disabled.');
        return 2;
    }
    if (!dryRun && !urlArg) {
        writeErr(
            'Provide --dry-run or an exact preview origin (for example, https://deploy-preview-1--example.netlify.app).',
        );
        return 2;
    }

    try {
        const report = dryRun
            ? await runHostedPreviewGateDryRun({ createSql: options.createDryRunSql })
            : await evaluateHostedPreviewGate({
                  baseUrl: urlArg,
                  expectDisabled,
                  fetchImpl: options.fetchImpl,
                  secondClientFetchImpl: options.secondClientFetchImpl,
              });
        if (jsonOut) {
            writeOut(sanitizePreviewGateText(JSON.stringify(report)));
        } else {
            writeOut(formatHostedPreviewGateReport(report));
        }
        return report.ok ? 0 : 1;
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Preview gate execution failed.';
        writeErr(`Preview gate error: ${sanitizePreviewGateText(msg)}`);
        return 2;
    }
}

function isExecutedDirectly(): boolean {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

if (isExecutedDirectly()) {
    runHostedPreviewGateCli().then((code) => {
        process.exitCode = code;
    });
}
