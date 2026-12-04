/**
 * Provider failure handling shared by the chat API and the music-agent path.
 *
 * The release contract is intentionally small:
 * - a provider quota/rate limit must stop external calls immediately;
 * - the same request/context is answered by exactly one built-in generation;
 * - the response keeps the normal `update_tracks` shape and carries the short
 *   built-in-generator notice inside the existing `thought` field.
 *
 * This module has no provider or React imports so it is safe on the server and
 * in plain Node tests.
 */

export const BUILT_IN_GENERATOR_NOTICE = 'Made with the built-in generator.';

export type ProviderFailureKind = 'quota' | 'timeout' | 'unavailable';

/** A short-lived guard so a retried client request cannot hit the provider again. */
const QUOTA_COOLDOWN_MS = 60_000;
const quotaCooldown = new Map<string, number>();
const builtInFallbackCache = new Map<string, { until: number; value: unknown }>();

export function providerStatusCode(error: unknown): number | null {
    const candidate = error as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } } | null;
    for (const value of [candidate?.statusCode, candidate?.status, candidate?.response?.status]) {
        const numeric = Number(value);
        if (Number.isInteger(numeric) && numeric >= 100 && numeric <= 599) return numeric;
    }
    return null;
}

function errorText(error: unknown) {
    if (error instanceof Error) return `${error.name} ${error.message}`.toLowerCase();
    if (typeof error === 'string') return error.toLowerCase();
    try {
        return JSON.stringify(error).toLowerCase();
    } catch {
        return String(error).toLowerCase();
    }
}

/**
 * Classify only failures that should change the user-visible response. A bad
 * response body (invalid JSON, no variation) is not a provider failure and is
 * left to the existing chat fallback.
 */
export function providerFailureKind(error: unknown): ProviderFailureKind | null {
    const status = providerStatusCode(error);
    if (status === 429 || status === 402) return 'quota';
    if (status === 408) return 'timeout';
    if (status !== null) return 'unavailable';

    const text = errorText(error);
    if (/\b(429|rate.?limit|too many requests|quota|credits?|payment required)\b/.test(text)) return 'quota';
    if (/\b(timeout|timed out|etimedout|aborted|abort)\b/.test(text)) return 'timeout';
    return 'unavailable';
}

export function withBuiltInGeneratorNotice(thought: string | null | undefined): string {
    const body = (thought || '').trim();
    if (body.startsWith(BUILT_IN_GENERATOR_NOTICE)) return body;
    return body ? `${BUILT_IN_GENERATOR_NOTICE} ${body}` : BUILT_IN_GENERATOR_NOTICE;
}

/** Stable key for one musical request, including the preview it is refining. */
export function providerRequestKey(prompt: string, preview?: { bpm: number; tracks: Record<string, string | null> } | null): string {
    const tracks = preview
        ? ['drums', 'bass', 'melody', 'voice', 'fx'].map(id => preview.tracks[id] ?? '').join('|')
        : '';
    return `${prompt.trim()}\u0000${preview?.bpm ?? ''}\u0000${tracks}`;
}

export function providerQuotaCoolingDown(key: string, now = Date.now()): boolean {
    const until = quotaCooldown.get(key);
    if (until === undefined) return false;
    if (until > now) return true;
    quotaCooldown.delete(key);
    return false;
}

export function markProviderQuota(key: string, now = Date.now()): void {
    quotaCooldown.set(key, now + QUOTA_COOLDOWN_MS);
}

/**
 * The one built-in answer for a quota-limited request. A retried client call
 * for the same prompt/preview receives this exact response without running the
 * generator again or touching the provider.
 */
export function cacheBuiltInFallback<T>(key: string, value: T, now = Date.now()): void {
    builtInFallbackCache.set(key, { until: now + QUOTA_COOLDOWN_MS, value });
}

export function cachedBuiltInFallback<T>(key: string, now = Date.now()): T | null {
    const entry = builtInFallbackCache.get(key);
    if (!entry) return null;
    if (entry.until <= now) {
        builtInFallbackCache.delete(key);
        return null;
    }
    return entry.value as T;
}

/** Test hook only; production requests rotate through the normal cooldown. */
export function resetProviderQuotaCooldown(): void {
    quotaCooldown.clear();
    builtInFallbackCache.clear();
}
