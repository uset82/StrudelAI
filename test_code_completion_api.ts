import assert from 'node:assert/strict';
import test from 'node:test';

test('explicit completions use the free router and both sides of the cursor, and recover on quota failure', async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.OPENROUTER_API_KEY;
    const originalModel = process.env.OPENROUTER_MODEL;
    let quotaExceeded = false;
    const requests: Array<{ model: string; messages: Array<{ content: string }> }> = [];
    try {
        process.env.OPENROUTER_API_KEY = 'test-completions-fixture';
        process.env.OPENROUTER_MODEL = 'configured-nonfree-model';
        globalThis.fetch = async (_input, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return quotaExceeded ? Response.json({}, { status: 429 })
                : Response.json({ choices: [{ message: { content: '.gain(0.4)' } }] });
        };
        const { POST } = await import('./src/app/api/complete/route');
        const source = 's("bd")\n// ending';
        const request = () => new Request('http://localhost/api/complete', {
            method: 'POST', body: JSON.stringify({ code: source, cursorPosition: 7 }),
        });
        assert.deepEqual(await (await POST(request())).json(), { completion: '.gain(0.4)' });
        assert.equal(requests[0].model, 'openrouter/free');
        assert.deepEqual(JSON.parse(requests[0].messages[1].content), { before: 's("bd")', after: '\n// ending' });
        quotaExceeded = true;
        assert.deepEqual(await (await POST(request())).json(), { completion: '' });
        assert.equal(requests.length, 2);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
        else process.env.OPENROUTER_API_KEY = originalKey;
        if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
        else process.env.OPENROUTER_MODEL = originalModel;
    }
});
