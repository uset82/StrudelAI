import type { HostedPairingStatus } from './discovery';

const LOCAL_RELAY = 'http://127.0.0.1:43761';
const CAPABILITIES_PATH = '/api/studio/capabilities';
const STUDIO_API_PREFIX = '/api/studio';

const CAPABILITIES_CACHE_TTL_MS = 60_000;
let cachedCapabilities: { value: HostedPairingStatus; expiresAt: number } | null = null;
let inFlightCapabilities: Promise<HostedPairingStatus> | null = null;

/** Only a successful same-origin discovery response can select the hosted service. */
export async function discoverHostedPairing(signal: AbortSignal, request: typeof fetch = fetch): Promise<HostedPairingStatus> {
    const useSharedCache = request === fetch && typeof window !== 'undefined';
    if (useSharedCache && cachedCapabilities && Date.now() < cachedCapabilities.expiresAt) {
        return cachedCapabilities.value;
    }
    const runFetch = async (fetchSignal?: AbortSignal): Promise<HostedPairingStatus> => {
        try {
            fetchSignal?.throwIfAborted();
            const response = await request(CAPABILITIES_PATH, {
                mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: fetchSignal,
            });
            if (!response.ok || response.redirected) return 'disabled';
            const payload: unknown = await response.json();
            fetchSignal?.throwIfAborted();
            return typeof payload === 'object' && payload !== null && 'hostedPairing' in payload && payload.hostedPairing === 'enabled'
                ? 'enabled' : 'disabled';
        } catch {
            return 'disabled';
        }
    };
    if (!useSharedCache) {
        return runFetch(signal);
    }
    if (!inFlightCapabilities) {
        inFlightCapabilities = runFetch(AbortSignal.timeout(3500))
            .then((status) => {
                cachedCapabilities = { value: status, expiresAt: Date.now() + CAPABILITIES_CACHE_TTL_MS };
                return status;
            })
            .finally(() => {
                inFlightCapabilities = null;
            });
    }
    try {
        signal.throwIfAborted();
        return await inFlightCapabilities;
    } catch {
        return 'disabled';
    }
}

/** The explicit loopback override is for isolated local acceptance tests only. */
export function resolveBrowserPairingRelay(development: boolean, override: string | undefined, hostedPairing: HostedPairingStatus = 'disabled') {
    if (hostedPairing === 'enabled') {
        return { origin: '', prefix: STUDIO_API_PREFIX, hostedFixture: false } as const;
    }
    if (development && override) {
        const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(override);
        if (match?.[0] === override && Number(match[1]) <= 65535) {
            return { origin: override, prefix: STUDIO_API_PREFIX, hostedFixture: true } as const;
        }
    }
    return { origin: LOCAL_RELAY, prefix: '', hostedFixture: false } as const;
}

export type BrowserPairingRelay = ReturnType<typeof resolveBrowserPairingRelay>;

export function browserPairingScopes(
    relay: BrowserPairingRelay, allowDraft = false, allowPerform = false, allowEditorEdit = false, allowDirect = false,
): ('read' | 'draft' | 'edit' | 'perform' | 'control')[] {
    const scopes: ('read' | 'draft' | 'edit' | 'perform' | 'control')[] = ['read'];
    if (allowDraft || (relay.prefix && allowDirect)) scopes.push('draft');
    if (relay.prefix && allowDirect) scopes.push('control');
    if (!relay.prefix && allowEditorEdit) scopes.push('edit');
    if (allowPerform) scopes.push('perform');
    return scopes;
}

export function canStartBrowserPairing({ protocol, hostname }: { protocol: string; hostname: string }, relay: BrowserPairingRelay) {
    if (relay.origin === '' && protocol === 'https:') return true;
    return protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}
