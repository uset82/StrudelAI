import assert from 'node:assert/strict';
import { test } from 'node:test';

test('every real OpenRouter path stays on the free router despite model overrides', async () => {
    const envNames = ['OPENROUTER_API_KEY', 'OPENROUTER_MODEL', 'MODEL_NAME', 'OPENROUTER_FALLBACK_MODELS'] as const;
    const originalEnv = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
    const runtime = globalThis as typeof globalThis & {
        Netlify?: { env?: { get?: (name: string) => string | undefined } };
    };
    const originalNetlify = runtime.Netlify;
    const originalFetch = globalThis.fetch;
    const requests: { url: string; model: string }[] = [];

    try {
        process.env.OPENROUTER_API_KEY = 'test-key';
        process.env.OPENROUTER_MODEL = 'example/paid-model';
        process.env.MODEL_NAME = 'example/legacy-model';
        process.env.OPENROUTER_FALLBACK_MODELS = 'example/paid-fallback,example/other:free';
        const modelOverrides: Record<string, string> = {
            OPENROUTER_MODEL: 'example/runtime-model',
            MODEL_NAME: 'example/runtime-legacy',
            OPENROUTER_FALLBACK_MODELS: 'example/runtime-fallback',
        };
        runtime.Netlify = { env: { get: name => modelOverrides[name] } };

        globalThis.fetch = async (input, init) => {
            const request = input instanceof Request ? input : new Request(input, init);
            assert.match(request.url, /^https:\/\/openrouter\.ai\/api\/v1\/(chat\/completions|responses)$/);
            const body = await request.json();
            assert.equal(body.model, 'openrouter/free');
            assert.equal(body.models, undefined, 'no alternate models may be sent to the provider');
            requests.push({ url: request.url, model: body.model });
            // Fail the provider to exercise fallback without any real API call.
            return Response.json({ error: { message: 'Provider unavailable', code: 503 } }, { status: 503 });
        };

        const { OPENROUTER_MODEL, getOpenRouterModelCandidates } = await import('./src/lib/ai/openrouter-config');
        const { MODEL_NAME } = await import('./src/lib/ai/client');
        assert.equal(OPENROUTER_MODEL, 'openrouter/free');
        assert.equal(MODEL_NAME, 'openrouter/free', 'Socket.IO and the legacy agent use the same model');
        assert.deepEqual(getOpenRouterModelCandidates(), ['openrouter/free']);
        const candidates = getOpenRouterModelCandidates();
        candidates.push('example/injected-model');
        assert.deepEqual(getOpenRouterModelCandidates(), ['openrouter/free'], 'callers cannot mutate the model policy');

        const { POST } = await import('./src/app/api/complete/route');
        const completion = await POST(new Request('http://localhost/api/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: 'note("c4").', cursorPosition: 11 }),
        }));
        assert.equal(completion.status, 500);
        assert.equal((await completion.json()).completion, '');
        assert.equal(requests.length, 1, 'completion failure must not rotate to another model');

        const { interpretGardenRequest } = await import('./src/lib/music-agent/garden/gardenInterpreter');
        const interpretation = await interpretGardenRequest({
            prompt: 'Make this bass warmer',
            trackId: 'bass',
            seed: 'test-bass',
            timbre: { synth: 'triangle', cutoffHz: 820, resonance: 4, attack: 0.004, decay: 0.16 },
            bpm: 120,
            musicalKey: 'E minor',
        }, { models: ['example/paid-override'] });
        assert.equal(interpretation.source, 'local', 'Garden still provides its local fallback');
        assert.equal(interpretation.providerError, 'http_error');
        assert.equal(requests.length, 2, 'Garden must ignore model overrides for the real SDK');
        assert.ok(requests[1].url.endsWith('/responses'));

        const { runMusicAgentPipeline } = await import('./src/lib/music-agent/openrouterAgent');
        const music = await runMusicAgentPipeline({ prompt: 'make a techno beat', enableOpenRouter: true });
        assert.equal(music.type, 'update_tracks', 'music generation still provides its local fallback');
        assert.equal(requests.length, 3, 'music refinement must not rotate to another model');
        assert.ok(requests[2].url.endsWith('/responses'));
    } finally {
        globalThis.fetch = originalFetch;
        if (originalNetlify === undefined) delete runtime.Netlify;
        else runtime.Netlify = originalNetlify;
        for (const name of envNames) {
            if (originalEnv[name] === undefined) delete process.env[name];
            else process.env[name] = originalEnv[name];
        }
    }
});
