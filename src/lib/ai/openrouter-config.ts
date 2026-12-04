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

export const OPENROUTER_TIMEOUT_MS = (() => {
    const raw = Number(getServerEnv('OPENROUTER_TIMEOUT_MS') || 15000);
    return Number.isFinite(raw) ? raw : 15000;
})();

// Keep all OpenRouter requests on the free router, including retries.
// Deployment model overrides and named fallback models must not change this.
export const OPENROUTER_MODEL = 'openrouter/free';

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
