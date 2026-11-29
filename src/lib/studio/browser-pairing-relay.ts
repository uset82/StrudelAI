const LOCAL_RELAY = 'http://127.0.0.1:43761';

/** The hosted relay override is for isolated local acceptance tests only. */
export function resolveBrowserPairingRelay(development: boolean, override: string | undefined) {
    if (development && override) {
        const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(override);
        if (match?.[0] === override && Number(match[1]) <= 65535) {
            return { origin: override, prefix: '/api/studio', hostedFixture: true } as const;
        }
    }
    return { origin: LOCAL_RELAY, prefix: '', hostedFixture: false } as const;
}
