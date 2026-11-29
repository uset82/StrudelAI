import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBrowserPairingRelay } from './src/lib/studio/browser-pairing-relay';

const fallback = { origin: 'http://127.0.0.1:43761', prefix: '', hostedFixture: false };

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
