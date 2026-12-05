import assert from 'node:assert/strict';
import test from 'node:test';

test('Cloudflare coding and Garden requests use only openrouter/free when paid models are configured', async () => {
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalFetch = globalThis.fetch;
    const settings = {
        OPENROUTER_API_KEY: 'fixture-key',
        OPENROUTER_MODEL: 'openai/gpt-5',
        OPENROUTER_FALLBACK_MODELS: 'anthropic/claude-sonnet-4.5,openrouter/auto',
    };
    const originalSettings = Object.keys(settings).map(name => [name, process.env[name]] as const);
    const requests: { url: string; model: unknown }[] = [];

    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true, value: { userAgent: 'Cloudflare-Workers' },
        });
        Object.assign(process.env, settings);
        globalThis.fetch = async (input, init) => {
            const request = new Request(input, init);
            const { model } = await request.json();
            requests.push({ url: request.url, model });
            return Response.json({ error: { code: 429, message: 'Test quota limit' } }, { status: 429 });
        };

        const { getOpenRouterModelCandidates } = await import('./src/lib/ai/openrouter-config');
        assert.deepEqual(getOpenRouterModelCandidates(), ['openrouter/free']);

        const { POST: codingPost } = await import('./src/app/api/agent/route');
        const coding = await codingPost(new Request('http://localhost/api/agent', {
            method: 'POST',
            body: JSON.stringify({
                prompt: 'Make a drum beat with a three-hit pickup',
                codingContext: { history: [] },
            }),
        }));
        assert.equal(coding.status, 200);
        const codingResponse = await coding.json();
        assert.equal(codingResponse.type, 'chat');
        assert.equal(codingResponse.retry, true);

        const { POST: gardenPost } = await import('./src/app/api/garden/interpret/route');
        const garden = await gardenPost(new Request('http://localhost/api/garden/interpret', {
            method: 'POST',
            body: JSON.stringify({
                prompt: 'Give this bass more sub punch and make it warmer',
                trackId: 'bass',
                seed: 'bass-subsoil',
                timbre: { synth: 'triangle', cutoffHz: 820, resonance: 4, attack: 0.004, decay: 0.16 },
                bpm: 120,
            }),
        }));
        assert.equal(garden.status, 200);
        const gardenResponse = await garden.json();
        assert.equal(gardenResponse.source, 'local');
        assert.equal(gardenResponse.providerError, 'rate_limited');

        assert.deepEqual(requests, [
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: 'openrouter/free' },
            { url: 'https://openrouter.ai/api/v1/responses', model: 'openrouter/free' },
        ]);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else Reflect.deleteProperty(globalThis, 'navigator');
        for (const [name, value] of originalSettings) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});
