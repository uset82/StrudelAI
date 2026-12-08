import assert from 'node:assert/strict';
import test from 'node:test';

const PRIMARY_FREE = 'nvidia/nemotron-3.5-super-vl:free';
const ROUTER_FREE = 'openrouter/free';

test('Cloudflare completions use nvidia/nemotron-3.5-super-vl:free with openrouter/free fallback and recover on quota failure', async () => {
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.OPENROUTER_API_KEY;
    const originalModel = process.env.OPENROUTER_MODEL;
    let mode: 'primary_ok' | 'fallback_ok' | 'all_429' = 'primary_ok';
    const requests: Array<{ model: string; messages: Array<{ content: string }> }> = [];
    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true, value: { userAgent: 'Cloudflare-Workers' },
        });
        process.env.OPENROUTER_API_KEY = 'test-completions-fixture';
        process.env.OPENROUTER_MODEL = 'configured-alternate-model:free';
        globalThis.fetch = async (_input, init) => {
            const payload = JSON.parse(String(init?.body));
            requests.push(payload);
            if (mode === 'all_429') return Response.json({}, { status: 429 });
            if (mode === 'fallback_ok' && payload.model === PRIMARY_FREE) return Response.json({}, { status: 429 });
            return Response.json({ choices: [{ message: { content: '.gain(0.4)' } }] });
        };
        const { POST } = await import('./src/app/api/complete/route');
        const source = 's("bd")\n// ending';
        const request = () => new Request('http://localhost/api/complete', {
            method: 'POST', body: JSON.stringify({ code: source, cursorPosition: 7 }),
        });

        // 1. Primary free model succeeds directly.
        assert.deepEqual(await (await POST(request())).json(), { completion: '.gain(0.4)' });
        assert.equal(requests[0].model, PRIMARY_FREE);
        assert.deepEqual(JSON.parse(requests[0].messages[1].content), { before: 's("bd")', after: '\n// ending' });

        // 2. Primary rate-limited -> falls back to openrouter/free and succeeds.
        mode = 'fallback_ok';
        assert.deepEqual(await (await POST(request())).json(), { completion: '.gain(0.4)' });

        // 3. Both free models rate-limited -> returns empty completion gracefully.
        mode = 'all_429';
        assert.deepEqual(await (await POST(request())).json(), { completion: '' });

        assert.deepEqual(
            requests.map(request => request.model),
            [PRIMARY_FREE, PRIMARY_FREE, ROUTER_FREE, PRIMARY_FREE, ROUTER_FREE],
        );
    } finally {
        globalThis.fetch = originalFetch;
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else Reflect.deleteProperty(globalThis, 'navigator');
        if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
        else process.env.OPENROUTER_API_KEY = originalKey;
        if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
        else process.env.OPENROUTER_MODEL = originalModel;
    }
});
