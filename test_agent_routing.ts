import assert from 'node:assert/strict';
import type { SonicSessionState } from './src/types/sonic';
import type { TrackMap } from './src/lib/music/genreTemplates';

async function main() {
    // Local tests must never contact the configured provider.
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_KEY;
    const { POST } = await import('./src/app/api/agent/route');
    const { AgentRuntime } = await import('./src/lib/agent/runtime');
    const { classifyAgentRequest, STUDIO_MEDIA_IMPORT_GUIDANCE } = await import('./src/lib/agent/requestIntent');
    const { isGenuineVariation } = await import('./src/lib/music-agent/openrouterAgent');
    const post = (body: Record<string, unknown>) => POST(new Request('http://localhost/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }));

    const fixture: SonicSessionState = {
        bpm: 134,
        scale: 'E minor',
        isPlaying: true,
        trackDescription: 'Recorded rock',
        tracks: {
            drums: { id: 'drums', name: 'Drums', pattern: "expr:s('bd sd')", volume: 0.7, muted: false },
            bass: { id: 'bass', name: 'Bass', pattern: "expr:note('e1').s('triangle')", volume: 0.8, muted: true },
            melody: { id: 'melody', name: 'Guitar', pattern: "expr:note('e2').s('aether_rock_guitar')", volume: 0.4, muted: false, fx: { delay: 0.2 } },
            voice: { id: 'voice', name: 'Voice', pattern: '', volume: 0.5, muted: false },
            fx: { id: 'fx', name: 'FX', pattern: '', volume: 0.5, muted: false },
        },
    };

    assert.equal(classifyAgentRequest('realistic drums'), 'session');
    assert.equal(classifyAgentRequest('generate AI drums'), 'musicgen');
    assert.equal(classifyAgentRequest('say "hello" in a robot voice'), 'voice');
    assert.equal(classifyAgentRequest('mute voice'), 'session');
    assert.equal(classifyAgentRequest('bass: note("c2")'), 'direct_track');
    assert.equal(classifyAgentRequest('s("bd")'), 'direct_code');
    assert.equal((await (await post({ prompt: 'hi' })).json()).type, 'chat');

    for (const currentState of [null, fixture]) {
        const response = await post({ prompt: 'rock', currentState, generationMode: 'preview' });
        const rock = await response.json();
        assert.equal(response.status, 200);
        assert.equal(rock.type, 'update_tracks');
        assert.ok(rock.tracks.drums && rock.tracks.bass && rock.tracks.melody, 'single-word rock creates a full arrangement');
        assert.deepEqual(Object.keys(rock.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
        assert.equal(rock.statePatch, undefined);
        assert.equal(rock.variationAvailable, undefined, 'local preview needs no provider');

        const result = await (await post({ prompt: 'rock', currentState, generationMode: 'variation', preview: rock })).json();
        assert.equal(result.type, 'chat', 'provider unavailable leaves the local preview active');
        assert.equal(result.tracks, undefined);
    }

    const control = await (await post({ prompt: 'add a little distortion to the guitar', currentState: fixture })).json();
    assert.equal(control.type, 'update_tracks');
    assert.equal(control.bpm, fixture.bpm);
    assert.ok(Object.values(control.tracks).every(pattern => pattern === null));
    assert.deepEqual(Object.keys(control.statePatch.tracks), ['melody']);
    assert.deepEqual(control.statePatch.tracks.melody, {
        ...fixture.tracks.melody,
        fx: { ...fixture.tracks.melody.fx, distortion: 0.15 },
    });
    const bypassed = await (await post({
        prompt: 'bypass distortion on the guitar',
        currentState: { ...fixture, tracks: { ...fixture.tracks, ...control.statePatch.tracks } },
    })).json();
    assert.equal(bypassed.statePatch.tracks.melody.fx.distortion, 0);
    assert.equal((await (await post({ prompt: 'add distortion to the guitar' })).json()).type, 'chat');

    const socketControl = await new AgentRuntime().processMessage('add a little distortion to the guitar', fixture);
    assert.deepEqual(socketControl.newState.tracks.drums, fixture.tracks.drums);
    assert.deepEqual(socketControl.newState.tracks.bass, fixture.tracks.bass);
    assert.deepEqual(socketControl.newState.tracks.melody, control.statePatch.tracks.melody);

    const preview: TrackMap = { drums: "s('aether_rock_kick ~ aether_rock_snare')", bass: null, melody: null, voice: null, fx: null };
    assert.equal(isGenuineVariation(preview, { ...preview, drums: 's ( "aether_rock_kick ~ aether_rock_snare" )' }), false);
    assert.equal(isGenuineVariation(preview, { ...preview, drums: "s('aether_rock_kick aether_rock_kick aether_rock_snare')" }), true);
    assert.equal(isGenuineVariation(preview, { ...preview, drums: "s('bd bd sd')" }), false);
    assert.equal(isGenuineVariation(preview, { ...preview, fx: "s('pink')" }), false);
    assert.equal((await post({ prompt: 'rock', generationMode: 'variation', preview: { tracks: {} } })).status, 400);

    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async input => {
        const url = String(input);
        if (url.endsWith('/health')) return new Response('ok');
        assert.ok(url.endsWith('/generate_stem'));
        ++requests;
        return Response.json({ audio_base64: 'dGVzdA==', duration: 8, generation_time: 0.1 });
    };
    try {
        for (const prompt of ['https://youtu.be/dQw4w9WgXcQ', 'mix https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://soundcloud.com/example/track']) {
            assert.equal(classifyAgentRequest(prompt), 'media_link');
            assert.deepEqual(await (await post({ prompt })).json(), { type: 'chat', message: STUDIO_MEDIA_IMPORT_GUIDANCE });
            assert.equal((await new AgentRuntime().processMessage(prompt, fixture)).response, STUDIO_MEDIA_IMPORT_GUIDANCE);
        }
        assert.equal(requests, 0, 'media links do not reach a provider or converter');
        for (const currentState of [null, fixture]) {
            const generated = await (await post({ prompt: 'generate AI drums', currentState, generationMode: 'preview' })).json();
            assert.equal(generated.type, 'musicgen');
            assert.equal(generated.stemType, 'drums');
        }
        assert.equal(requests, 2);
    } finally {
        globalThis.fetch = originalFetch;
    }
    console.log('Agent routing regressions passed.');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
