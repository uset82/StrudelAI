type NetlifyRuntime = typeof globalThis & {
    Netlify?: {
        env?: {
            get?: (name: string) => string | undefined;
        };
    };
};

export function getServerEnv(name: string) {
    const netlifyValue = (globalThis as NetlifyRuntime).Netlify?.env?.get?.(name);
    return (netlifyValue || process.env[name] || '').trim();
}

export const OPENROUTER_API_KEY =
    getServerEnv('OPENROUTER_API_KEY') ||
    getServerEnv('OPENROUTER_KEY');

// The free router regularly needs 20-25 s for the coding assistant's contract, so a
// 15 s deadline cancelled requests that would otherwise have succeeded.
const DEFAULT_TIMEOUT_MS = 45000;

export const OPENROUTER_TIMEOUT_MS = (() => {
    const raw = Number(getServerEnv('OPENROUTER_TIMEOUT_MS') || DEFAULT_TIMEOUT_MS);
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
})();

export const OPENROUTER_FREE_MODEL = 'openrouter/free';

export function isCloudflareWorker() {
    return globalThis.navigator?.userAgent === 'Cloudflare-Workers';
}

// Cloudflare production and previews always use the free router. Other hosts can pin a model.
export const OPENROUTER_MODEL = isCloudflareWorker()
    ? OPENROUTER_FREE_MODEL
    : getServerEnv('OPENROUTER_MODEL') || OPENROUTER_FREE_MODEL;

export function getOpenRouterModelCandidates() {
    return [OPENROUTER_MODEL];
}

export const OPENROUTER_HEADERS = {
    'HTTP-Referer':
        getServerEnv('NEXT_PUBLIC_APP_URL') ||
        getServerEnv('URL') ||
        getServerEnv('DEPLOY_URL') ||
        'http://localhost:3000',
    'X-Title': 'Aether Sonic',
};
