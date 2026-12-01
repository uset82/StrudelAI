import assert from 'node:assert/strict';
import type { TrackMap } from './src/lib/music/genreTemplates';

type Preview = { bpm: number; tracks: TrackMap };

function providerStream(value: unknown) {
    const text = JSON.stringify(value);
    const message = {
        id: 'message-test',
        role: 'assistant',
        status: 'completed',
        type: 'message',
        content: [{ type: 'output_text', text, annotations: [] }],
    };
    const response = {
        completed_at: 0,
        created_at: 0,
        error: null,
        frequency_penalty: null,
        id: 'response-test',
        incomplete_details: null,
        instructions: null,
        metadata: null,
        model: 'test-model',
        object: 'response',
        output: [message],
        parallel_tool_calls: false,
        presence_penalty: null,
        status: 'completed',
        temperature: null,
        tool_choice: 'auto',
        tools: [],
        top_p: null,
    };
    const event = { type: 'response.completed', sequence_number: 1, response };
    return new Response(`event: response.completed\ndata: ${JSON.stringify(event)}\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
    });
}

async function main() {
    // Every provider call in this test is intercepted.
    process.env.OPENROUTER_API_KEY = 'test-key';
    process.env.OPENROUTER_MODEL = 'test-model';
    process.env.OPENROUTER_FALLBACK_MODELS = 'test-model-2,test-model-3';
    process.env.OPENROUTER_TIMEOUT_MS = '1500';
    let providerValue: unknown;
    let providerStatus: number | null = null;
    let aborted = false;
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        assert.match(request.url, /^https:\/\/openrouter\.ai\/api\/v1\/responses$/);
        calls++;
        if (providerStatus !== null) {
            return Response.json({ error: { message: 'Rate limit exceeded', code: 429 } }, { status: providerStatus });
        }
        if (providerValue) return providerStream(providerValue);
        return new Promise((_resolve, reject) => {
            const onAbort = () => {
                aborted = true;
                reject(request.signal.reason);
            };
            if (request.signal.aborted) onAbort();
            else request.signal.addEventListener('abort', onAbort, { once: true });
        });
    };

    const { POST } = await import('./src/app/api/agent/route');
    const prompt = 'rock';
    const post = (body: Record<string, unknown>, signal?: AbortSignal) => POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        body: JSON.stringify({ prompt, ...body }),
        signal,
    }));
    try {
        const preview = await (await post({ generationMode: 'preview' })).json() as Preview & { variationAvailable?: boolean };
        assert.equal(calls, 0, 'preview must not wait on the provider');
        assert.equal(preview.variationAvailable, true);
        assert.ok(preview.tracks.melody);

        const providerTracks = { ...preview.tracks, melody: `${preview.tracks.melody}.gain(0.75)` };
        providerValue = { type: 'update_tracks', thought: 'A new guitar take.', bpm: preview.bpm + 4, tracks: providerTracks };
        const variation = await (await post({ generationMode: 'variation', preview })).json();
        assert.equal(variation.type, 'update_tracks');
        assert.equal(variation.bpm, preview.bpm);
        assert.equal(variation.tracks.melody, providerTracks.melody);
        assert.equal(calls, 1);

        providerValue = { type: 'update_tracks', thought: 'Same take', bpm: preview.bpm, tracks: preview.tracks };
        const noOp = await (await post({ generationMode: 'variation', preview })).json();
        assert.equal(noOp.type, 'chat');

        // 429 is terminal: one built-in take, no model rotation, no retry.
        providerValue = undefined;
        providerStatus = 429;
        const { setLocalPipelineOverride, buildLocalMusicAgentPipeline } = await import('./src/lib/music-agent/pipeline');
        const { resetProviderQuotaCooldown } = await import('./src/lib/music-agent/providerFallback');
        const { HOME_BUILTIN_NOTICE } = await import('./src/components/homeGardenContracts');
        resetProviderQuotaCooldown();
        let builtInGenerations = 0;
        setLocalPipelineOverride(input => {
            builtInGenerations++;
            return buildLocalMusicAgentPipeline(input);
        });
        try {
            const callsBeforeQuota = calls;
            const fallback = await (await post({ generationMode: 'variation', preview })).json();
            assert.equal(fallback.type, 'update_tracks', JSON.stringify(fallback));
            assert.match(fallback.thought, /^Made with the built-in generator\./);
            assert.equal(fallback.thought.slice(0, HOME_BUILTIN_NOTICE.length), HOME_BUILTIN_NOTICE, 'notice matches the WorkBuddy contract');
            assert.equal(calls - callsBeforeQuota, 1, 'one provider request only');
            assert.equal(builtInGenerations, 1, 'exactly one built-in generation');
            assert.notDeepEqual(fallback.tracks, preview.tracks, 'the fallback is a usable alternate take');

            const retried = await (await post({ generationMode: 'variation', preview })).json();
            assert.equal(retried.type, 'update_tracks');
            assert.equal(retried.thought, fallback.thought);
            assert.deepEqual(retried.tracks, fallback.tracks, 'a retried refinement gets the cached built-in take');
            assert.equal(calls - callsBeforeQuota, 1, 'retries must not call the provider again');
            assert.equal(builtInGenerations, 1, 'retries must not generate again');

            // A different server path for the same prompt (the regular provider
            // path) must also respect the quota cooldown.
            const sameRequest = await (await post({ currentState: null })).json();
            assert.equal(sameRequest.type, 'update_tracks');
            assert.match(sameRequest.thought, /^Made with the built-in generator\./);
            assert.equal(calls - callsBeforeQuota, 1, 'no external call after the quota for the same prompt');
        } finally {
            setLocalPipelineOverride(null);
            providerStatus = null;
            resetProviderQuotaCooldown();
        }

        providerValue = undefined;
        const started = performance.now();
        // Keep the process alive so Node can exercise the SDK's unref'd timeout.
        const keepAlive = setInterval(() => undefined, 1_000);
        try {
            const timeout = await (await post({ generationMode: 'variation', preview })).json();
            assert.equal(timeout.type, 'update_tracks');
            assert.match(timeout.thought, /^Made with the built-in generator\./);
            assert.ok(aborted, 'provider transport should be aborted at the deadline');
            assert.ok(performance.now() - started < 5_000);
        } finally {
            clearInterval(keepAlive);
        }
    } finally {
        globalThis.fetch = originalFetch;
    }
    console.log('Agent variation regressions passed.');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
