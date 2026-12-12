import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerCodingRequest } from './src/lib/music-agent/codingAssistant';
import { CODING_PROVIDER_TIMEOUT_MS, type CodingContext } from './src/lib/music-agent/codingContract';
import { buildMusicContext } from './src/lib/music/musicIntent';
import { buildDisplayCode } from './src/lib/music-agent/soundDesign';
import { checkAssistantEdit } from './src/lib/studio/editorBridge';

const music = buildMusicContext({});
const empty = { drums: null, bass: null, melody: null, voice: null, fx: null };
const input = (prompt: string, coding: CodingContext = { history: [] }) => ({ prompt, music, coding });
const salsa = {
    type: 'update_tracks', thought: '3–2 clave with piano montuno.', bpm: 96,
    tracks: { ...empty, drums: "s('vcsl_wood ~ ~ vcsl_wood ~ ~ vcsl_wood ~ ~ ~ vcsl_wood ~ vcsl_wood ~ ~ ~').slow(2)",
        bass: "note(m('~ ~ ~ a1 ~ ~ d2 ~')).s('triangle')",
        melody: "note(m('~ [f4,a4] ~ [g4,bb4]')).s('piano')" },
};
const document = {
    documentId: 'live', revision: 6, sourceHash: 'a'.repeat(64),
    source: "stack(\n  // Drums\n  s('bd sd'),\n  // Bass\n  slowcat(note('d2'),note('a1'))\n)",
};
const edit = (before: string, after: string) => JSON.stringify({ type: 'edit', thought: 'Updated the bass.', before, after });

test('Spanish check-ins and questions about a failed turn stay in chat with a stem selected', async () => {
    const noProvider = async () => assert.fail('conversational turns should use no provider calls');
    const context: CodingContext = { document, history: [], selectedStem: 'drums' };
    for (const prompt of ['como vas?', '¿Cómo te va?', 'hola, ¿cómo estás?']) {
        const reply = await answerCodingRequest(input(prompt, context), noProvider);
        assert.equal(reply.type, 'chat');
        if (reply.type === 'chat') assert.match(reply.message, /bien/i);
    }
    const reply = await answerCodingRequest(input('que paso`?', {
        ...context, lastRequestError: 'OpenRouter could not produce a valid result for this request after one repair.',
    }), noProvider);
    assert.equal(reply.type, 'chat');
    if (reply.type === 'chat') {
        assert.match(reply.message, /validar/);
        assert.doesNotMatch(reply.message, /drums|batería|[0-9]+ BPM/i);
    }
});

test('plain beat requests produce playable tracks without waiting for a provider', async () => {
    let calls = 0;
    for (const prompt of ['make me a nice beat', 'hazme un ritmo', 'make a house beat at 124 BPM', 'make a 90 BPM boom-bap beat']) {
        const reply = await answerCodingRequest(input(prompt), async () => { calls++; throw Error('offline'); });
        assert.equal(reply.type, 'update_tracks', prompt);
        if (reply.type === 'update_tracks') {
            assert.equal(reply.author, 'builtin');
            assert.ok(checkAssistantEdit('', buildDisplayCode(reply.tracks, { bpm: reply.bpm })).ok);
            assert.ok(reply.tracks.drums?.trim());
            assert.ok(reply.tracks.bass?.trim());
            if (prompt.includes('124')) assert.equal(reply.bpm, 124);
            if (prompt.includes('90')) {
                assert.equal(reply.bpm, 90);
                assert.match(reply.tracks.drums ?? '', /RolandTR808_bd/);
                assert.match(reply.tracks.bass ?? '', /note\(/);
            }
            if (prompt.startsWith('hazme')) assert.match(reply.thought, /batería/);
        }
    }
    assert.equal(calls, 0);
    const occupied = await answerCodingRequest({
        ...input('Make a 90 BPM boom-bap beat.', {
            document: { ...document, selection: { start: 18, end: 24 } }, history: [], selectedStem: 'bass',
        }),
        music: buildMusicContext({ currentCode: document.source, currentState: { bpm: 120 } }),
    }, async () => { calls++; throw Error('offline'); });
    assert.equal(calls, 0);
    assert.equal(occupied.type, 'update_tracks');
    if (occupied.type === 'update_tracks') {
        assert.equal(occupied.bpm, 90);
        assert.match(occupied.tracks.drums ?? '', /RolandTR808_bd/);
    }
});

test('warm house compositions with a clear bassline stay in the local house pipeline', async () => {
    let calls = 0;
    for (const [prompt, bpm, disposition] of [
        ['Make a short warm house groove with a clear bassline', 124, 'draft'],
        ['Play a warm short house groove with a clear bass line at 127 BPM.', 127, 'play'],
    ] as const) {
        const reply = await answerCodingRequest(input(prompt), async () => { calls++; throw Error('offline'); });
        assert.equal(reply.type, 'update_tracks', prompt);
        assert.equal(reply.author, 'builtin');
        assert.equal(reply.bpm, bpm);
        assert.equal(reply.disposition, disposition);
        assert.match(reply.tracks.bass ?? '', /triangle/);
        assert.match(reply.tracks.drums ?? '', /RolandTR808_bd\*4/);
        assert.ok(checkAssistantEdit('', buildDisplayCode(reply.tracks, { bpm })).ok);
    }
    assert.equal(calls, 0);
});

test('provider failures keep the editor intact and offer a validated local action without a provider retry', async () => {
    for (const [reason, attempts] of [['quota', 1], ['timeout', 1], ['invalid_response', 2]] as const) {
        const prompt = 'Play a dark house groove with a clear bassline at 122 BPM';
        const context = { history: [], document: { ...document } };
        let calls = 0;
        const provider = async () => {
            calls++;
            if (reason === 'invalid_response') return 'not a response';
            throw { status: reason === 'quota' ? 429 : 408 };
        };
        const failure = await answerCodingRequest(input(prompt, context), provider);
        assert.equal(failure.type, 'chat');
        assert.equal(failure.failureCode, reason);
        assert.equal(failure.builtInAvailable, true);
        assert.match(failure.message, /built-in take.*122 BPM/);
        assert.equal('tracks' in failure || 'source' in failure, false);
        assert.deepEqual(context.document, document);
        const local = await answerCodingRequest(input(prompt, { ...context, action: 'builtin' }), provider);
        assert.equal(calls, attempts);
        assert.equal(local.type, 'update_tracks');
        assert.equal(local.author, 'builtin');
        assert.equal(local.bpm, 122);
        assert.equal(local.disposition, 'play');
        assert.match(local.tracks.melody ?? '', /lpf\(1600\)/);
        assert.match(local.tracks.bass ?? '', /triangle/);
        assert.ok(checkAssistantEdit(document.source, buildDisplayCode(local.tracks, { bpm: local.bpm })).ok);
    }
});

test('deadline and caller cancellation release an unresponsive provider without waiting for it', async (t) => {
    const deadline = new AbortController();
    const caller = new AbortController();
    t.mock.method(AbortSignal, 'timeout', (ms: number) => {
        assert.ok(ms > 0 && ms <= CODING_PROVIDER_TIMEOUT_MS && ms <= 12_000);
        return deadline.signal;
    });
    const prompt = 'Make a driving techno beat at 138 BPM';
    const stalled = () => new Promise<string>(() => {});
    const cancelled = answerCodingRequest({ ...input(prompt), signal: caller.signal }, stalled);
    caller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    const pending = answerCodingRequest(input(prompt), stalled);
    deadline.abort();
    const reply = await pending;
    assert.equal(reply.type, 'chat');
    assert.equal(reply.failureCode, 'timeout');
    assert.equal(reply.builtInAvailable, true);
});

test('ambiguous edits, pending drafts and unsupported constraints never offer replacement arrangements', async () => {
    for (const request of [
        input('Make a dark house beat', { document, history: [], pendingDraft: { source: document.source } }),
        input('Edit this into a dark house beat', { document, history: [] }),
        input('Make a short warm house groove with a flute solo'),
        input('Make a short warm house groove in D minor for 8 bars'),
        input('Make a dark house beat at 350 BPM'),
    ]) {
        const reply = await answerCodingRequest(request, async () => { throw { status: 429 }; });
        assert.equal(reply.type, 'chat', request.prompt);
        assert.equal(reply.builtInAvailable, undefined);
        assert.equal(reply.failureCode, 'quota');
        const explicit = await answerCodingRequest({ ...request, coding: { ...request.coding, action: 'builtin' } });
        assert.equal(explicit.type, 'chat');
    }
});

test('a custom composition returned as chat code is repaired into editor tracks', async () => {
    let calls = 0;
    const reply = await answerCodingRequest(input('Make a drum beat with a three-hit pickup'), async () =>
        ++calls === 1 ? JSON.stringify({ type: 'chat', message: 'Here you go: s("bd bd sd")' }) :
            JSON.stringify({ ...salsa, thought: 'Here is s("bd bd sd")', tracks: { ...empty, drums: "s('bd bd sd')" } }));
    assert.equal(reply.type, 'update_tracks');
    if (reply.type === 'update_tracks') assert.doesNotMatch(reply.thought, /s\("/);
    assert.equal(calls, 2);
});

test('an excluded kick triggers one repair and a validated arrangement plays at the requested tempo', async () => {
    let requests = 0;
    const result = await answerCodingRequest(input('Play salsa at 96 BPM with no kick and a piano montuno, with crisp accents'), async messages => {
        requests++;
        if (requests === 1) return JSON.stringify({ ...salsa, tracks: { ...salsa.tracks, drums: "s('bd sd')" } });
        assert.match(messages.at(-1)!.content, /excluded kick/);
        return JSON.stringify(salsa);
    });
    assert.equal(requests, 2);
    assert.deepEqual(result, { ...salsa, author: 'openrouter', disposition: 'play' });
});

test('a written eight-bar bass draft uses the actual key, explicit duration and single stem', async () => {
    let attempts = 0;
    const sequence = "slowcat(" + ['d2','a1','f2','c2','g1','bb1','c2','d2'].map(note => 'note("' + note + '")').join(',') + ").s('aether_rock_bass')";
    const result = await answerCodingRequest(input('Write an eight-bar bass line in D minor.'), async () => {
        attempts++;
        return JSON.stringify({ type: 'update_tracks', bpm: 120, thought: 'Eight-bar D minor bass.', tracks: {
            ...empty, bass: attempts === 1 ? "note('f#2').s('triangle')" : sequence,
        } });
    });
    assert.equal(attempts, 2);
    assert.equal(result.type, 'update_tracks');
    if (result.type === 'update_tracks') {
        assert.equal(result.disposition, 'draft');
        assert.equal(result.tracks.bass, sequence);
    }
});

test('a last-bar edit cannot alter earlier bars, and the document revision and preceding draft comments survive', async () => {
    const draft = document.source.replace("note('d2')", "note('e2')");
    const ctx = { history: [{ role: 'user' as const, content: 'Write a two-bar bass' }], document, pendingDraft: { source: draft } };
    let requests = 0;
    const result = await answerCodingRequest(input('Keep the drums, change only the last bar of bass', ctx), async messages => {
        requests++;
        assert.ok(messages.some(m => m.content.includes('Write a two-bar bass')));
        return requests === 1 ? edit("note('e2')", "note('f2')") : edit("note('a1')", "note('g1')");
    });
    assert.equal(result.type, 'code_proposal');
    if (result.type === 'code_proposal') {
        assert.equal(result.baseRevision, 6);
        assert.equal(result.sourceHash, document.sourceHash);
        assert.equal(result.source, draft.replace("note('a1')", "note('g1')"));
    }
    assert.equal(requests, 2);
});

test('selected source preserves unselected copies, while unsupported last-bar boundaries ask for a selection', async () => {
    const source = "stack(note('d2'), note('d2'))";
    const ctx = { history: [], document: { ...document, source, selection: { start: 18, end: 28 } } };
    const result = await answerCodingRequest(input('Edit that note', ctx), async () => edit('d2', 'f2'));
    assert.equal(result.type, 'code_proposal');
    if (result.type === 'code_proposal') assert.equal(result.source, "stack(note('d2'), note('f2'))");
    const ambiguous = await answerCodingRequest(input('Change only the last bar', { history: [], document: { ...document, source } }), async () => edit(source, "note('e1')"));
    assert.equal(ambiguous.type, 'chat');
});

test('diagnosis receives the current source and last playback error without changing the session', async () => {
    const result = await answerCodingRequest(input('Why is this silent?', { document, history: [], lastPlaybackError: 'Audio is suspended' }), async messages => {
        const state = JSON.parse(messages.at(-1)!.content);
        assert.equal(state.lastPlaybackError, 'Audio is suspended');
        assert.equal(state.editableSource, document.source);
        return JSON.stringify({ type: 'chat', message: 'The browser reports audio is suspended. Press Play to unlock audio.' });
    });
    assert.equal(result.type, 'chat');
    assert.equal(result.author, 'openrouter');
});

test('an ambiguous stem instruction produces a question and never stages an unrelated composition', async () => {
    let requests = 0;
    const result = await answerCodingRequest(input('Make that brighter', { history: [], document }), async () => {
        return ++requests === 1 ? JSON.stringify(salsa) : JSON.stringify({ type: 'chat', message: 'The drums or the bass?' });
    });
    assert.equal(requests, 2);
    assert.equal(result.type, 'chat');
});

test('describing music to play over does not request playback', async () => {
    const result = await answerCodingRequest(input('Write a bass line to play over these chords'), async () =>
        JSON.stringify({ ...salsa, tracks: { ...empty, bass: "note('d2 a1').s('triangle')" } }));
    assert.equal(result.type, 'update_tracks');
    if (result.type === 'update_tracks') assert.equal(result.disposition, 'draft');
});

test('failed custom requests keep their scope, while supported genres work offline', async () => {
    let calls = 0;
    const invalid = await answerCodingRequest(input('Write an eight-bar bass'), async () => {
        calls++;
        return JSON.stringify({ ...salsa, tracks: { ...empty, bass: 'arbitraryUnsupportedHelper()' } });
    });
    assert.equal(calls, 2);
    assert.equal(invalid.type, 'chat');
    if (invalid.type === 'chat') { assert.equal(invalid.retry, true); assert.equal(invalid.builtInAvailable, undefined); }
    calls = 0;
    const quota = await answerCodingRequest(input('play salsa with a flute solo'), async () => { calls++; throw { status: 429 }; });
    assert.equal(calls, 1);
    assert.equal(quota.type, 'chat');
    if (quota.type === 'chat') assert.equal(quota.builtInAvailable, undefined);
    const local = await answerCodingRequest(input('play some salsa', { history: [], action: 'builtin' }), async () => assert.fail('should not call provider'));
    assert.equal(local.author, 'builtin');
});

test('explicit local salsa with a kick exclusion retains bass, piano montuno, and 96 BPM', async () => {
    const prompt = 'Play salsa at 96 BPM with no kick and a piano montuno.';
    const local = await answerCodingRequest(input(prompt, { history: [], action: 'builtin' }));
    assert.deepEqual(await answerCodingRequest(input(prompt), async () => { throw { status: 429 }; }), local);
    assert.equal(local.type, 'update_tracks');
    if (local.type === 'update_tracks') {
        assert.equal(local.bpm, 96);
        assert.equal(local.author, 'builtin');
        assert.match(local.tracks.bass ?? '', /aether_rock_bass/);
        assert.match(local.tracks.melody ?? '', /\bpiano\b/);
        assert.match(local.tracks.drums ?? '', /\bvcsl_conga\b/);
        assert.doesNotMatch(local.tracks.drums ?? '', /(?:^|[^a-z0-9])(?:bd|kick)(?:$|[^a-z0-9])/i);
    }
    const drums = await answerCodingRequest(input('Play salsa percussion only', { history: [], action: 'builtin' }));
    assert.equal(drums.type, 'update_tracks');
    if (drums.type === 'update_tracks') {
        assert.match(drums.tracks.drums ?? '', /vcsl_conga/);
        for (const role of ['bass', 'melody', 'voice', 'fx'] as const) assert.equal(drums.tracks[role], 'silence');
    }
});

test('custom requests get safe, localized diagnostics when the provider is unavailable', async () => {
    const internal = 'private-upstream-fixture';
    for (const [status, en, es] of [
        [401, /API key \(401\)/, /clave API del estudio \(401\)/],
        [403, /denied.*403/, /denegó.*403/],
        [404, /endpoint or model.*404/, /servicio o modelo.*404/],
        [502, /error \(HTTP 502\)/, /error \(HTTP 502\)/],
        [429, /credit limit/, /créditos/],
        [408, /timed out/, /tardó demasiado/],
        [undefined, /server connection/, /conexión del servidor/],
    ] as const) {
        for (const [prompt, expected] of [['play salsa with a flute solo', en], ['toca una salsa con un solo de flauta', es]] as const) {
            const reply = await answerCodingRequest(input(prompt), async () => {
                throw { response: { status }, message: internal };
            });
            assert.equal(reply.type, 'chat');
            if (reply.type === 'chat') {
                assert.match(reply.message, expected);
                assert.equal(reply.message.includes(internal), false);
                assert.equal(reply.retry, true);
                assert.equal(reply.builtInAvailable, undefined);
            }
        }
    }
});

test('a slow edit and its repair share one deadline and never replace the draft with another song', async (t) => {
    const deadline = new AbortController();
    const budget = t.mock.method(AbortSignal, 'timeout', (ms: number) => {
        assert.ok(ms > 0 && ms <= CODING_PROVIDER_TIMEOUT_MS);
        return deadline.signal;
    });
    let attempts = 0;
    const failure = await answerCodingRequest(input('Change the bass in the last bar', { history: [], document }), async (_, signal) => {
        assert.equal(signal, deadline.signal);
        if (++attempts === 1) return 'invalid JSON';
        deadline.abort(new Error('timeout'));
        return edit("note('a1')", "note('g1')");
    });
    assert.equal(budget.mock.callCount(), 1);
    assert.equal(attempts, 2);
    assert.equal(failure.type, 'chat');
    if (failure.type === 'chat') assert.match(failure.message, /timed out/);
});

test('an explicit explanation can include a short Strudel example in chat', async () => {
    const reply = await answerCodingRequest(input('How do I change the kick?', { history: [], document }), async () =>
        JSON.stringify({ type: 'chat', message: 'In s("bd ~ bd ~"), bd plays the kick.' }));
    assert.equal(reply.type, 'chat');
    if (reply.type === 'chat') assert.match(reply.message, /bd plays/);
});

test('instrument and mix edits require a patch to existing source and new arrangements still compose', async () => {
    for (const prompt of ['Add reverb to the bass', 'Make the drums quieter', 'Transpose it up two semitones', 'Remove the kick']) {
        let attempts = 0;
        const result = await answerCodingRequest(input(prompt, { history: [], document }), async () => {
            if (!attempts++) return JSON.stringify(salsa);
            return /drums|kick/i.test(prompt) ? edit('bd sd', 'sd ~') : edit("note('d2')", "note('e2')");
        });
        assert.equal(attempts, 2, prompt);
        assert.equal(result.type, 'code_proposal', prompt);
    }
    const composed = await answerCodingRequest(input('Make a track with a piano montuno and conga', { history: [], document }), async () => JSON.stringify(salsa));
    assert.equal(composed.type, 'update_tracks');
});

test('naming the hi-hats targets drums even when Bass was last selected', async () => {
    const source = document.source.replace("s('bd sd')", "stack(s('bd sd'), s('hh*4').gain(0.2))");
    const ctx: CodingContext = { document: { ...document, source }, history: [], selectedStem: 'bass' };
    for (const name of ['hi-hats', 'hihats', 'high hats', 'hats', 'hh']) {
        let calls = 0;
        const reply = await answerCodingRequest(input('Change only the ' + name, ctx), async messages => {
            if (++calls === 1) {
                const state = JSON.parse(messages.at(-1)!.content);
                assert.deepEqual(state.requestedRoles, ['drums']);
                const { start, end } = state.editableRange;
                assert.match(source.slice(start, end), /hh\*4/);
                assert.doesNotMatch(source.slice(start, end), /note\(/);
                return edit("note('d2')", "note('f2')");
            }
            return edit('hh*4', 'hh*8');
        });
        assert.equal(calls, 2);
        assert.equal(reply.type, 'code_proposal', name);
        if (reply.type === 'code_proposal') assert.equal(reply.source, source.replace('hh*4', 'hh*8'));
    }
});

test('Spanish commands distinguish playing, writing and custom arrangements', async () => {
    for (const [prompt, disposition] of [
        ['¿Puedes tocar una salsa?', 'play'],
        ['Por favor, ponme una salsa a 96 BPM sin bombo y con montuno de piano.', 'play'],
        ['Escribe una salsa', 'draft'],
        ['Genera una salsa', 'draft'],
    ]) {
        const reply = await answerCodingRequest(input(prompt, { history: [], action: 'builtin' }));
        assert.equal(reply.type, 'update_tracks', prompt);
        if (reply.type === 'update_tracks') {
            assert.equal(reply.disposition, disposition);
            assert.match(reply.tracks.melody ?? '', /piano/);
            if (prompt.includes('96')) assert.equal(reply.bpm, 96);
        }
    }
    const custom = await answerCodingRequest(input('toca una salsa con un solo de flauta'), async () => { throw { status: 429 }; });
    assert.equal(custom.type, 'chat');
    if (custom.type === 'chat') assert.equal(custom.builtInAvailable, undefined);
    const drums = await answerCodingRequest(input('toca una salsa solo percusión', { history: [], action: 'builtin' }));
    assert.equal(drums.type, 'update_tracks');
    if (drums.type === 'update_tracks') {
        assert.match(drums.tracks.drums ?? '', /vcsl_conga/);
        assert.equal(drums.tracks.bass, 'silence');
        assert.equal(drums.tracks.melody, 'silence');
    }
});
