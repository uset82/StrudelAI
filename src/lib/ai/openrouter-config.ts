type NetlifyRuntime = typeof globalThis & {
    Netlify?: {
        env?: {
            get?: (name: string) => string | undefined;
        };
    };
};

type CloudflareContextGlobal = Record<symbol, { env?: Record<string, unknown> } | undefined>;

const CLOUDFLARE_CONTEXT_SYMBOL = Symbol.for('__cloudflare-context__');

const BLOCKED_PAID_AI_HOSTS = new Set([
    'api.openai.com',
    'api.anthropic.com',
    'generativelanguage.googleapis.com',
    'api.cohere.ai',
    'api.mistral.ai',
    'api.together.xyz',
    'api.replicate.com',
]);

export const OPENROUTER_PRIMARY_FREE_MODEL = 'nvidia/nemotron-3.5-super-vl:free' as const;
export const OPENROUTER_FREE_MODEL = 'openrouter/free' as const;
export const CLOUDFLARE_ALLOWED_FREE_MODELS = [
    OPENROUTER_PRIMARY_FREE_MODEL,
    OPENROUTER_FREE_MODEL,
] as const;

export type CloudflareAllowedFreeModel = (typeof CLOUDFLARE_ALLOWED_FREE_MODELS)[number];

export function getServerEnv(name: string) {
    const netlifyValue = (globalThis as NetlifyRuntime).Netlify?.env?.get?.(name);
    if (netlifyValue && netlifyValue.trim()) return netlifyValue.trim();

    const processValue = process.env[name];
    if (processValue && processValue.trim()) return processValue.trim();

    const cfEnv = (globalThis as CloudflareContextGlobal)[CLOUDFLARE_CONTEXT_SYMBOL]?.env;
    const cfValue = cfEnv?.[name];
    if (typeof cfValue === 'string' && cfValue.trim()) return cfValue.trim();

    return '';
}

export function getOpenRouterApiKey() {
    return getServerEnv('OPENROUTER_API_KEY') || getServerEnv('OPENROUTER_KEY');
}

export const OPENROUTER_API_KEY = getOpenRouterApiKey();

// Free models and the free router regularly need 20-35 s for structured JSON
// contracts, so a 15 s deadline cancelled requests that would have succeeded.
const DEFAULT_TIMEOUT_MS = 45000;

export function getOpenRouterTimeoutMs() {
    const raw = Number(getServerEnv('OPENROUTER_TIMEOUT_MS') || DEFAULT_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

export const OPENROUTER_TIMEOUT_MS = getOpenRouterTimeoutMs();

export function isCloudflareWorker() {
    return globalThis.navigator?.userAgent === 'Cloudflare-Workers';
}

export function isCloudflareAllowedFreeModel(model: string): model is CloudflareAllowedFreeModel {
    return (CLOUDFLARE_ALLOWED_FREE_MODELS as readonly string[]).includes(model);
}

export function filterCloudflareFreeModels(models: readonly string[]): CloudflareAllowedFreeModel[] {
    const allowed: CloudflareAllowedFreeModel[] = [];
    for (const candidate of models) {
        const trimmed = candidate.trim();
        if (isCloudflareAllowedFreeModel(trimmed) && !allowed.includes(trimmed)) {
            allowed.push(trimmed);
        }
    }
    for (const fallback of CLOUDFLARE_ALLOWED_FREE_MODELS) {
        if (!allowed.includes(fallback)) {
            allowed.push(fallback);
        }
    }
    return allowed;
}

export function assertCloudflareFreeModel(model: string): string {
    if (isCloudflareWorker() && !isCloudflareAllowedFreeModel(model)) {
        throw new Error(`Blocked non-free OpenRouter model on Cloudflare Workers: "${model}".`);
    }
    return model;
}

export function shouldTryNextFreeModel(
    currentModel: string,
    nextModel: string | undefined,
    status: number | null,
): boolean {
    if (!nextModel || nextModel === currentModel) return false;
    // Never rotate on bad credentials, payment-required, or client/request timeouts.
    if (status === 401 || status === 402 || status === 408) return false;
    // Allow upstream per-model 429 on a specific free model to fall back once to
    // the openrouter/free router, while keeping generic rate-limit rotation off.
    if (status === 429) {
        return nextModel === OPENROUTER_FREE_MODEL && currentModel !== OPENROUTER_FREE_MODEL;
    }
    return true;
}

export function assertCloudflareFreeOpenRouterBody(body: unknown): void {
    if (!isCloudflareWorker()) return;

    let payload: unknown = body;
    if (typeof body === 'string') {
        const trimmed = body.trim();
        if (!trimmed) return;
        try {
            payload = JSON.parse(trimmed);
        } catch {
            throw new Error('Blocked unparseable OpenRouter request payload on Cloudflare Workers.');
        }
    }

    if (!payload || typeof payload !== 'object') {
        throw new Error('Blocked invalid OpenRouter request payload on Cloudflare Workers.');
    }

    const record = payload as Record<string, unknown>;
    if (typeof record.model !== 'string' || !isCloudflareAllowedFreeModel(record.model)) {
        throw new Error(
            `Blocked non-free OpenRouter model on Cloudflare Workers: "${String(record.model ?? '')}".`,
        );
    }

    if (Array.isArray(record.models)) {
        for (const entry of record.models) {
            if (typeof entry !== 'string' || !isCloudflareAllowedFreeModel(entry)) {
                throw new Error(
                    `Blocked non-free OpenRouter fallback model on Cloudflare Workers: "${String(entry)}".`,
                );
            }
        }
    }
}

export function createCloudflareGuardedFetch(): typeof fetch {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (isCloudflareWorker()) {
            const rawUrl =
                typeof input === 'string'
                    ? input
                    : input instanceof URL
                        ? input.toString()
                        : input.url;
            let parsedUrl: URL | null = null;
            try {
                parsedUrl = new URL(rawUrl);
            } catch {
                parsedUrl = null;
            }
            if (parsedUrl && BLOCKED_PAID_AI_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
                throw new Error(`Blocked paid AI host on Cloudflare Workers: "${parsedUrl.hostname}".`);
            }
            if (parsedUrl && parsedUrl.hostname.toLowerCase() === 'openrouter.ai') {
                const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
                if (method === 'POST') {
                    let bodyText: string | null = null;
                    if (typeof init?.body === 'string') {
                        bodyText = init.body;
                    } else if (init?.body instanceof Uint8Array || init?.body instanceof ArrayBuffer) {
                        bodyText = new TextDecoder().decode(init.body);
                    } else if (input instanceof Request) {
                        bodyText = await input.clone().text();
                    }
                    if (bodyText !== null) {
                        assertCloudflareFreeOpenRouterBody(bodyText);
                    }
                }
            }
        }
        return globalThis.fetch(input, init);
    };
}

export function createCloudflareOpenRouterBeforeRequestHook() {
    return {
        beforeRequest: async (_hookCtx: unknown, request: Request): Promise<Request> => {
            if (isCloudflareWorker()) {
                let parsedUrl: URL | null = null;
                try {
                    parsedUrl = new URL(request.url);
                } catch {
                    parsedUrl = null;
                }
                if (parsedUrl && BLOCKED_PAID_AI_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
                    throw new Error(`Blocked paid AI host on Cloudflare Workers: "${parsedUrl.hostname}".`);
                }
                if (request.method.toUpperCase() === 'POST') {
                    const bodyText = await request.clone().text();
                    assertCloudflareFreeOpenRouterBody(bodyText);
                }
            }
            return request;
        },
    };
}

export function getOpenRouterModelCandidates(): string[] {
    const primaryEnv = getServerEnv('OPENROUTER_MODEL');
    const fallbackEnv = getServerEnv('OPENROUTER_FALLBACK_MODELS')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);

    if (isCloudflareWorker()) {
        return filterCloudflareFreeModels([primaryEnv, ...fallbackEnv]);
    }

    if (primaryEnv) {
        return [primaryEnv];
    }

    return [...CLOUDFLARE_ALLOWED_FREE_MODELS];
}

// Cloudflare production and previews always resolve strictly to allowed free models.
export const OPENROUTER_MODEL = getOpenRouterModelCandidates()[0];

export function getOpenRouterHeaders() {
    return {
        'HTTP-Referer':
            getServerEnv('NEXT_PUBLIC_APP_URL') ||
            getServerEnv('URL') ||
            getServerEnv('DEPLOY_URL') ||
            'http://localhost:3000',
        'X-Title': 'Aether Sonic',
    };
}

export const OPENROUTER_HEADERS = getOpenRouterHeaders();
