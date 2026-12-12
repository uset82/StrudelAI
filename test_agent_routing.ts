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

    // The reported Canner conversation, exercised through both API contracts.
    const history: { role: 'user' | 'assistant'; content: string }[] = [];
    for (const prompt of ['hi', 'quien eres?']) {
        const reply = await (await post({ prompt, codingContext: { history } })).json();
        assert.equal(reply.type, 'chat');
        assert.match(reply.message, /StrudelAI/i);
        if (prompt === 'quien eres?') assert.match(reply.message, /soy/i);
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: reply.message });
    }
    const spanishPrompt = 'toca una salsa';
    const customPrompt = 'Make a dark house groove at 122 BPM';
    const unavailable = await (await post({ prompt: customPrompt, codingContext: { history } })).json();
    assert.equal(unavailable.type, 'chat');
    assert.equal(unavailable.failureCode, 'not_configured');
    assert.equal(unavailable.retry, true);
    assert.equal(unavailable.builtInAvailable, true);
    assert.match(unavailable.message, /built-in take.*122 BPM/);
    const local = await (await post({ prompt: customPrompt, codingContext: { history, action: 'builtin' } })).json();
    assert.equal(local.type, 'update_tracks');
    assert.equal(local.bpm, 122);
    assert.equal(local.author, 'builtin');
    for (const codingContext of [undefined, { history }, { history, action: 'builtin' }]) {
        const take = await (await post({ prompt: spanishPrompt, codingContext, currentState: fixture })).json();
        assert.equal(take.type, 'update_tracks');
        assert.match(take.thought, /tumbao/);
        assert.match(take.tracks.drums, /vcsl_wood/);
        assert.match(take.tracks.drums, /vcsl_conga/);
        assert.match(take.tracks.bass, /aether_rock_bass/);
        assert.match(take.tracks.melody, /piano/);
        assert.doesNotMatch(take.tracks.bass, /lpf\(220\)|f#-1/);
        if (codingContext) assert.equal(take.disposition, 'play');
    }

    const salsaPrompt = 'play some salsa';
    const workstation = { musicalKey: 'C minor', bars: 16, knobs: { filter: 0.88 } };
    const salsa = await (await post({ prompt: salsaPrompt, workstationContext: workstation })).json();
    assert.equal(salsa.type, 'update_tracks');
    assert.match(salsa.thought, /built-in generator/i);
    assert.ok(salsa.bpm >= 160 && salsa.bpm <= 200);
    assert.deepEqual(Object.keys(salsa.tracks).sort(), ['bass', 'drums', 'fx', 'melody', 'voice']);
    assert.doesNotMatch(salsa.tracks.drums, /\.lpf\(620\)$/);
    assert.doesNotMatch(salsa.tracks.bass, /\.lpf\(220\)/);
    assert.doesNotMatch(salsa.thought, /bass low-pass/);

    const core = await import('@strudel/core');
    const mini = await import('@strudel/mini');
    await core.evalScope(core, mini);
    mini.miniAllStrings();
    const events = async (code: string) => (await core.evaluate(code)).pattern.queryArc(0, 2) as
        Array<{ whole: { begin: number }; value: { s: string; note?: string } }>;
    const drums = await events(salsa.tracks.drums);
    const clave = drums.filter(hit => hit.value.s === 'vcsl_wood').map(hit => Number(hit.whole.begin));
    assert.deepEqual(clave, [0, 3 / 8, 3 / 4, 1 + 1 / 4, 1 + 1 / 2], '3–2 son clave over two bars');
    assert.ok(drums.some(hit => hit.value.s === 'vcsl_conga'));
    const bass = await events(salsa.tracks.bass);
    assert.deepEqual(bass.map(hit => Number(hit.whole.begin)), [3 / 8, 3 / 4, 1 + 3 / 8, 1 + 3 / 4],
        'the tumbao anticipates the downbeat in both bars');
    const melody = await events(salsa.tracks.melody);
    assert.ok(new Set(melody.map(hit => Number(hit.whole.begin))).size < melody.length,
        'the montuno sounds chord tones together');

    const shifted = await (await post({ prompt: salsaPrompt, workstationContext: { ...workstation, musicalKey: 'D minor' } })).json();
    assert.deepEqual((await events(shifted.tracks.bass)).map(hit => hit.value.note), ['a2', 'c2', 'g2', 'd2'],
        'the API transposes the tumbao from C to D exactly once');
    const percOnly = await (await post({ prompt: 'salsa drums only', generationMode: 'preview' })).json();
    assert.match(percOnly.tracks.drums, /vcsl_wood/);
    for (const id of ['bass', 'melody', 'voice', 'fx']) assert.equal(percOnly.tracks[id], 'silence');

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
