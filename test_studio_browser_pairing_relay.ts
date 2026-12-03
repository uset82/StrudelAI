import assert from 'node:assert/strict';
import test from 'node:test';
import { browserPairingScopes, canStartBrowserPairing, discoverHostedPairing, resolveBrowserPairingRelay } from './src/lib/studio/browser-pairing-relay';

const fallback = { origin: 'http://127.0.0.1:43761', prefix: '', hostedFixture: false } as const;

test('hosted pairings keep their existing draft and performance scopes', () => {
    const hosted = resolveBrowserPairingRelay(false, undefined, 'enabled');
    assert.deepEqual(browserPairingScopes(hosted), ['read']);
    assert.deepEqual(browserPairingScopes(hosted, true), ['read', 'draft']);
    assert.deepEqual(browserPairingScopes(hosted, false, true), ['read', 'perform']);
    assert.deepEqual(browserPairingScopes(hosted, true, true), ['read', 'draft', 'perform']);
    assert.deepEqual(browserPairingScopes(hosted, true, true, true), ['read', 'draft', 'perform']);
    const hostedFixture = resolveBrowserPairingRelay(true, 'http://127.0.0.1:43762');
    assert.deepEqual(browserPairingScopes(hostedFixture, true, true, true), ['read', 'draft', 'perform']);
});

test('local pairings grant editor edit and performance only when explicitly selected', () => {
    assert.deepEqual(browserPairingScopes(fallback), ['read']);
    assert.deepEqual(browserPairingScopes(fallback, true), ['read', 'draft']);
    assert.deepEqual(browserPairingScopes(fallback, false, true), ['read', 'perform']);
    assert.deepEqual(browserPairingScopes(fallback, false, false, true), ['read', 'edit']);
    assert.deepEqual(browserPairingScopes(fallback, true, true, true), ['read', 'draft', 'edit', 'perform']);
});

test('only an explicit development loopback port can select the hosted acceptance relay', () => {
    const origin = 'http://127.0.0.1:43762';
    assert.deepEqual(resolveBrowserPairingRelay(false, origin), fallback);
    assert.deepEqual(resolveBrowserPairingRelay(true, origin), { origin, prefix: '/api/studio', hostedFixture: true });
    assert.deepEqual(resolveBrowserPairingRelay(true, undefined), fallback);
    for (const invalid of [
        'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:1\n',
        'http://127.0.0.1:8080/path', 'http://127.0.0.1:8080#hash', 'http://127.0.0.1:8080?token=x',
        'http://127.0.0.1@studio.example:8080', 'https://studio.example', 'http://10.0.0.1:8080',
    ]) assert.deepEqual(resolveBrowserPairingRelay(true, invalid), fallback);
});

test('the verified status selects a fixed same-origin URL and allows HTTPS without enabling arbitrary insecure origins', async () => {
    const signal = new AbortController().signal;
    const status = await discoverHostedPairing(signal, async (url, options) => {
        assert.equal(url, '/api/studio/capabilities');
        assert.deepEqual(options, { mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', signal });
        return Response.json({ hostedPairing: 'enabled', pairingOrigin: 'https://not-studio.example' });
    });
    const hosted = resolveBrowserPairingRelay(true, 'http://127.0.0.1:43762', status);
    assert.deepEqual(hosted, { origin: '', prefix: '/api/studio', hostedFixture: false });
    assert.equal(canStartBrowserPairing({ protocol: 'https:', hostname: 'studio.example' }, hosted), true);
    assert.equal(canStartBrowserPairing({ protocol: 'http:', hostname: 'studio.example' }, hosted), false);
    assert.equal(canStartBrowserPairing({ protocol: 'http:', hostname: '127.0.0.1' }, hosted), true);
    assert.equal(canStartBrowserPairing({ protocol: 'https:', hostname: 'studio.example' }, fallback), false);
});

test('missing, malformed, redirected, aborted or failed discovery keeps the local relay available', async () => {
    const signal = new AbortController().signal;
    const redirect = Object.defineProperty(Response.json({ hostedPairing: 'enabled' }), 'redirected', { value: true });
    for (const response of [
        Response.json({ hostedPairing: 'disabled' }), Response.json({ hostedPairing: true }), Response.json({}),
        Response.json(null), Response.json({ hostedPairing: 'enabled' }, { status: 503 }), new Response('{broken'), redirect,
    ]) {
        const status = await discoverHostedPairing(signal, async () => response);
        assert.deepEqual(resolveBrowserPairingRelay(false, undefined, status), fallback);
    }
    const aborted = AbortSignal.abort();
    assert.equal(await discoverHostedPairing(aborted, async (_url, options) => {
        options?.signal?.throwIfAborted();
        return Response.json({ hostedPairing: 'enabled' });
    }), 'disabled');
    const cancelledDuringRequest = new AbortController();
    assert.equal(await discoverHostedPairing(cancelledDuringRequest.signal, async () => {
        cancelledDuringRequest.abort();
        return Response.json({ hostedPairing: 'enabled' });
    }), 'disabled');
    assert.equal(await discoverHostedPairing(signal, async () => { throw new TypeError('network unavailable'); }), 'disabled');
});
