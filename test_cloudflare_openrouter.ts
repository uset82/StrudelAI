import assert from 'node:assert/strict';
import test from 'node:test';

const PRIMARY_FREE = 'nvidia/nemotron-3.5-super-vl:free';
const ROUTER_FREE = 'openrouter/free';

test('Cloudflare strictly enforces nvidia/nemotron-3.5-super-vl:free -> openrouter/free across coding, music-agent, and Garden even when paid models are configured', async () => {
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalFetch = globalThis.fetch;
    const settings = {
        OPENROUTER_API_KEY: 'fixture-key',
        OPENROUTER_MODEL: 'openai/gpt-5',
        OPENROUTER_FALLBACK_MODELS: 'anthropic/claude-sonnet-4.5,openrouter/auto',
    };
    const originalSettings = Object.keys(settings).map(name => [name, process.env[name]] as const);
    const requests: { url: string; model: unknown; reasoningEnabled: unknown }[] = [];
    let behavior: 'all_429' | 'fallback_ok' | 'all_402' = 'all_429';

    try {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true, value: { userAgent: 'Cloudflare-Workers' },
        });
        Object.assign(process.env, settings);
        globalThis.fetch = async (input, init) => {
            const request = new Request(input, init);
            const body = await request.json();
            requests.push({ url: request.url, model: body.model, reasoningEnabled: body.reasoning?.enabled });
            if (behavior === 'all_402') {
                return Response.json({ error: { code: 402, message: 'Payment required' } }, { status: 402 });
            }
            if (behavior === 'fallback_ok' && body.model === ROUTER_FREE) {
                return Response.json({
                    choices: [{
                        message: {
                            content: JSON.stringify({
                                type: 'update_tracks',
                                thought: 'Three-hit pickup drum beat.',
                                bpm: 120,
                                tracks: {
                                    drums: 's("bd bd bd sd")',
                                    bass: null,
                                    melody: null,
                                    voice: null,
                                    fx: null,
                                },
                            }),
                        },
                    }],
                });
            }
            return Response.json({ error: { code: 429, message: 'Test upstream rate limit' } }, { status: 429 });
        };

        const {
            CLOUDFLARE_ALLOWED_FREE_MODELS,
            assertCloudflareFreeModel,
            assertCloudflareFreeOpenRouterBody,
            createCloudflareGuardedFetch,
            getOpenRouterModelCandidates,
        } = await import('./src/lib/ai/openrouter-config');

        assert.deepEqual(CLOUDFLARE_ALLOWED_FREE_MODELS, [PRIMARY_FREE, ROUTER_FREE]);
        assert.deepEqual(getOpenRouterModelCandidates(), [PRIMARY_FREE, ROUTER_FREE]);

        // Defense-in-depth guards block paid models and paid AI hosts before hitting fetch.
        assert.throws(() => assertCloudflareFreeModel('openai/gpt-5'), /Blocked non-free OpenRouter model/);
        assert.throws(() => assertCloudflareFreeModel('anthropic/claude-sonnet-4.5'), /Blocked non-free OpenRouter model/);
        assert.throws(() => assertCloudflareFreeOpenRouterBody({ model: 'openrouter/auto' }), /Blocked non-free OpenRouter model/);
        assert.throws(
            () => assertCloudflareFreeOpenRouterBody({ model: PRIMARY_FREE, models: [PRIMARY_FREE, 'openai/gpt-4o'] }),
            /Blocked non-free OpenRouter fallback model/,
        );

        const guardedFetch = createCloudflareGuardedFetch();
        const requestsBeforeGuardCheck = requests.length;
        await assert.rejects(
            () => guardedFetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({ model: 'openai/gpt-5', messages: [] }),
            }),
            /Blocked non-free OpenRouter model/,
        );
        await assert.rejects(
            () => guardedFetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
            }),
            /Blocked paid AI host/,
        );
        await assert.rejects(
            () => guardedFetch('https://generativelanguage.googleapis.com/v1beta/models', { method: 'POST', body: '{}' }),
            /Blocked paid AI host/,
        );
        assert.equal(requests.length, requestsBeforeGuardCheck, 'guarded fetch must never dispatch blocked requests');

        // 1. Coding assistant tries primary free model, falls back to openrouter/free on 429, never hits paid models.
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

        // 2. When Nemotron returns 429 and openrouter/free succeeds, coding succeeds via free router.
        behavior = 'fallback_ok';
        const codingFallback = await codingPost(new Request('http://localhost/api/agent', {
            method: 'POST',
            body: JSON.stringify({
                prompt: 'Make a drum beat with a three-hit pickup',
                codingContext: { history: [] },
            }),
        }));
        assert.equal(codingFallback.status, 200);
        const codingFallbackResponse = await codingFallback.json();
        assert.equal(codingFallbackResponse.type, 'update_tracks');
        assert.equal(codingFallbackResponse.author, 'openrouter');

        // 3. Garden interpreter tries primary free model, falls back to openrouter/free on 429, then local.
        behavior = 'all_429';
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

        // 4. Music Agent pipeline (openrouterAgent.ts / @openrouter/agent) tries primary free model,
        //    falls back to openrouter/free on 429, then returns the built-in local fallback.
        const { runMusicAgentPipeline } = await import('./src/lib/music-agent/openrouterAgent');
        const { resetProviderQuotaCooldown } = await import('./src/lib/music-agent/providerFallback');
        resetProviderQuotaCooldown();
        const musicAgent = await runMusicAgentPipeline({
            prompt: 'make a hypnotic techno groove at 130 bpm',
            enableOpenRouter: true,
        });
        assert.equal(musicAgent.type, 'update_tracks');
        assert.match(musicAgent.thought, /^Made with the built-in generator\./);

        // 5. OpenRouter BeforeRequestHook blocks paid models on Cloudflare Workers before sending.
        const { createCloudflareOpenRouterBeforeRequestHook } = await import('./src/lib/ai/openrouter-config');
        const beforeHook = createCloudflareOpenRouterBeforeRequestHook();
        await assert.rejects(
            () => beforeHook.beforeRequest({}, new Request('https://openrouter.ai/api/v1/responses', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: 'openai/gpt-5', input: 'hi' }),
            })),
            /Blocked non-free OpenRouter model/,
        );

        // 6. HTTP 402 Payment Required stops immediately without trying a second model.
        behavior = 'all_402';
        const before402 = requests.length;
        const coding402 = await codingPost(new Request('http://localhost/api/agent', {
            method: 'POST',
            body: JSON.stringify({
                prompt: 'Make a drum beat with a three-hit pickup',
                codingContext: { history: [] },
            }),
        }));
        assert.equal(coding402.status, 200);
        assert.equal(requests.length - before402, 1, 'HTTP 402 must not rotate models');

        assert.deepEqual(requests, [
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: PRIMARY_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: ROUTER_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: PRIMARY_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: ROUTER_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/responses', model: PRIMARY_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/responses', model: ROUTER_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/responses', model: PRIMARY_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/responses', model: ROUTER_FREE, reasoningEnabled: false },
            { url: 'https://openrouter.ai/api/v1/chat/completions', model: PRIMARY_FREE, reasoningEnabled: false },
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
