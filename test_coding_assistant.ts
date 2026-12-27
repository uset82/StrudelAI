import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerCodingRequest } from './src/lib/music-agent/codingAssistant';
import type { CodingContext } from './src/lib/music-agent/codingContract';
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

    // DJB-015: Spanish commentary prompts ("haz un comentario...") must accept chat replies without forcing code-gen.
    let commentCalls = 0;
    const commentReply = await answerCodingRequest(
        input('haz un comentario corto en español sobre este drop', context),
        async () => {
            commentCalls++;
            return JSON.stringify({ type: 'chat', message: 'Ese drop entra con buen pulso y deja espacio para el bajo.' });
        },
    );
    assert.equal(commentCalls, 1);
    assert.equal(commentReply.type, 'chat');
    if (commentReply.type === 'chat') {
        assert.match(commentReply.message, /drop/i);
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

test('a custom composition returned as chat code is repaired into editor tracks', async () => {
    let calls = 0;
    const reply = await answerCodingRequest(input('Make a drum beat with a three-hit pickup'), async () =>
        ++calls === 1 ? JSON.stringify({ type: 'chat', message: 'Here you go: s("bd bd sd")' }) :
            JSON.stringify({ ...salsa, thought: 'Here is s("bd bd sd")', tracks: { ...empty, drums: "s('bd bd sd')" } }));
    assert.equal(reply.type, 'update_tracks');
    if (reply.type === 'update_tracks') assert.doesNotMatch(reply.thought, /s\("/);
    assert.equal(calls, 2);
});

test('default hip-hop roles use the stock beat and extra modifiers still reach the provider', async () => {
    const compose = (prompt: string) => answerCodingRequest(input(prompt), async () => assert.fail('stock beat must stay local'));
    const stock = await compose('Make a 90 BPM boom-bap groove.');
    assert.equal(stock.type, 'update_tracks');
    for (const roles of ['drums and bass', 'bass and drums']) {
        assert.deepEqual(await compose(`Make a 90 BPM boom-bap groove with ${roles}.`), stock);
    }
    for (const roles of ['only drums and bass', 'drums and bass and a flute solo']) {
        let calls = 0;
        await answerCodingRequest(input(`Make a 90 BPM boom-bap groove with ${roles}.`), async () => {
            calls++;
            throw { status: 429 };
        });
        assert.equal(calls, 1, roles);
    }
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
        assert.match(local.tracks.bass ?? '', /double_bass/);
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
        assert.ok(ms > 0 && ms <= 30_000);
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

test('casual Spanish slang greetings reply warmly in Spanish and plain banter never fails validation', async () => {
    const noProvider = async () => assert.fail('casual Spanish greetings should reply immediately without failing validation');
    for (const prompt of ['hola perri', 'hola perro', 'qué onda bro', 'buenas causa']) {
        const reply = await answerCodingRequest(input(prompt), noProvider);
        assert.equal(reply.type, 'chat', prompt);
        if (reply.type === 'chat') {
            assert.match(reply.message, /StrudelAI/);
            assert.equal(reply.retry, undefined);
        }
    }

    // Casual non-music banter that reaches OpenRouter accepts warm plain prose cleanly.
    const banter = await answerCodingRequest(
        input('qué tal el día de hoy'),
        async () => '¡Todo súper bien por aquí! ¿Qué estilo armamos hoy?',
    );
    assert.equal(banter.type, 'chat');
    if (banter.type === 'chat') {
        assert.equal(banter.author, 'openrouter');
        assert.match(banter.message, /Todo súper bien/);
    }

    // Casual Spanish drop commands detect Spanish and set play disposition.
    const drop = await answerCodingRequest(input('lanza perro'), async () => JSON.stringify({
        type: 'update_tracks',
        thought: '¡Sale un ritmo sabroso!',
        bpm: 120,
        tracks: { ...empty, drums: 's("bd ~ cp ~ hh ~ cp ~")' },
    }));
    assert.equal(drop.type, 'update_tracks');
    if (drop.type === 'update_tracks') {
        assert.equal(drop.disposition, 'play');
    }
});

test('7-turn Salsa transcript regression: unlocks selectedStem on "dale mas sabor", cleans stack/gain(0) bloat, keeps Spanish, and evolves full band on "aun mas mas sabor"', async () => {
    // Turn 1: "toca una salsa" -> instant 4-stem Cuban Salsa built-in take
    const turn1 = await answerCodingRequest(input('toca una salsa'));
    assert.equal(turn1.type, 'update_tracks');
    if (turn1.type !== 'update_tracks') throw Error('expected update_tracks');
    assert.equal(turn1.bpm, 176);
    assert.match(turn1.tracks.drums ?? '', /clave:2/);
    assert.match(turn1.tracks.bass ?? '', /double_bass/);
    assert.match(turn1.tracks.melody ?? '', /piano/);
    assert.match(turn1.tracks.voice ?? '', /horns/);

    const history: CodingContext['history'] = [
        { role: 'user', content: 'toca una salsa' },
        { role: 'assistant', content: turn1.thought },
    ];

    // Turn 2: "una salsa cubana" -> reaches OpenRouter with salsa genreExample & auto-repairs omitted null keys + LilyPond accidentals
    let turn2Calls = 0;
    const turn2 = await answerCodingRequest(input('una salsa cubana', { history }), async messages => {
        turn2Calls++;
        const payload = JSON.parse(messages.at(-1)!.content);
        assert.equal(payload.genreGuidance?.genre, 'salsa');
        assert.ok(payload.genreExample?.drums, 'must pass salsa genreExample to model');
        return JSON.stringify({
            type: 'update_tracks',
            thought: 'Salsa cubana a 176 BPM con clave 3-2, conga, bajo tumbao y montuno de piano en C menor.',
            bpm: 176,
            tracks: {
                drums: "stack(s('<[clave:2 ~ ~ clave:2 ~ ~ clave:2 ~] [~ ~ clave:2 ~ clave:2 ~ ~ ~]>').gain(1.4), s('~ vcsl_conga:1 vcsl_conga:0 conga:18 ~ vcsl_conga:1 conga:24 conga:24').gain(1.2))",
                bass: "note(m('~ ~ g2 ~ ~ bes1 ~ ~ ~ ~ f2 ~ ~ c2 ~')).slow(2).s('double_bass').gain(0.76)",
                melody: "note(m('~ [g4,ees5] ~ c5 ~ [ees4,g4] ~ [d4,f4] bes4 ~ [d4,f4] ~ <bes4 d5> [f4,bes4] ~ [ees4,g4]')).slow(2).s('piano').reverb(0.18).gain(0.45)",
            },
        });
    });
    assert.equal(turn2Calls, 1, 'auto-repaired LilyPond notes, .reverb(), omitted null keys, and 15->16 tumbao in 1 pass');
    assert.equal(turn2.type, 'update_tracks');
    if (turn2.type !== 'update_tracks') throw Error('expected update_tracks');
    assert.ok(!turn2.tracks.bass?.includes('bes1'), 'LilyPond bes1 must normalize to bb1');
    assert.match(turn2.tracks.melody ?? '', /\.room\(0\.18\)/);

    history.push({ role: 'user', content: 'una salsa cubana' }, { role: 'assistant', content: turn2.thought });

    // Simulate bloated editor buffer + sticky selectedStem: 'bass' from previous quick edits:
    const bloatedSource = `stack(
  // drums
  stack(s('vcsl_wood ~ vcsl_wood vcsl_wood ~ vcsl_wood ~ ~ vcsl_wood ~ vcsl_wood vcsl_wood ~ vcsl_wood ~ ~').slow(2).gain(0.15), s('~ vcsl_conga:1 vcsl_conga:0 ~ ~ vcsl_conga:1 vcsl_conga:0 vcsl_conga:0').gain(0.2)),
  // bass
  stack(
    stack(
      note(m('~ ~ g2 ~ ~ bb1 ~ ~ ~ ~ f2 ~ ~ c2 ~')).slow(2).s('aether_rock_bass').clip(2.7).rel(0.07).gain(0.28),
      note(m('~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~')).slow(2).s('aether_rock_bass').gain(0.0)
    ),
    note("~ ~ g1 ~ ~ bb1 ~ ~ ~ ~ f1 ~ ~ c1 ~ ~").slow(2).s("sine").lpf(140).release(0.16).gain(0.32)
  ),
  // melody
  note(m('~ [g4,eb5] ~ c5 ~ [eb4,g4] ~ [d4,f4] bb4 ~ [d4,f4] ~ <bb4 d5> [f4,bb4] ~ [eb4,g4]')).slow(2).s('piano').gain(0.42)
)`;
    const stuckBassDoc = {
        documentId: 'home/take-1',
        revision: 4,
        sourceHash: 'b'.repeat(64),
        source: bloatedSource,
    };

    // Turn 4: "dale mas sabor ala salsa" -> MUST unlock full editableRange (NOT trapped in selectedStem: 'bass'!)
    const turn4 = await answerCodingRequest({
        prompt: 'dale mas sabor ala salsa',
        coding: { document: stuckBassDoc, history, selectedStem: 'bass' },
        music: buildMusicContext({ currentCode: bloatedSource, currentState: { bpm: 176, scale: 'C minor' } }),
    }, async messages => {
        const payload = JSON.parse(messages.at(-1)!.content);
        assert.equal(payload.selectedStem, undefined, 'whole-groove prompt must clear sticky selectedStem');
        assert.deepEqual(payload.editableRange, { start: 0, end: bloatedSource.length }, 'editableRange must cover full score');
        assert.equal(payload.genreGuidance?.genre, 'salsa', 'session genre must resolve to salsa');
        return JSON.stringify({
            type: 'update_tracks',
            thought: '¡Más sabor para toda la salsa con campana, bongó y metales de mambo!',
            bpm: 176,
            tracks: {
                drums: "stack(s('<[clave:2 ~ ~ clave:2 ~ ~ clave:2 ~] [~ ~ clave:2 ~ clave:2 ~ ~ ~]>').gain(1.5), s('~ vcsl_conga:1 vcsl_conga:0 conga:18 ~ vcsl_conga:1 conga:24 conga:24').gain(1.25), s('cowbell:6 ~ cowbell:6 [~ cowbell:6]').gain(1.05))",
                bass: "stack(note('<[~ ~ ~ g1 ~ ~ f2 ~] [~ ~ ~ c2 ~ ~ g1 ~]>').s('double_bass').gain(0.8), note('<[~ ~ ~ g1 ~ ~ f1 ~] [~ ~ ~ c1 ~ ~ g1 ~]>').s('sine').lpf(140).gain(0.32))",
                melody: "note('<[~ [eb4,g4,c5] ~ c4 ~ [eb4,g4] ~ [f4,ab4]] [c5 ~ [f4,ab4] ~ d4 [f4,ab4,c5] ~ [d4,g4,b4]]>').s('piano').clip(0.75).gain(0.46)",
                voice: "note('<~ [~ ~ [g4,c5] ~ [ab4,c5] [g4,b4] ~ ~]>').s('horns').clip(0.8).room(0.22).gain(0.62)",
                fx: null,
            },
        });
    });
    assert.equal(turn4.type, 'update_tracks');
    if (turn4.type === 'update_tracks') {
        assert.match(turn4.tracks.voice ?? '', /horns/);
        assert.match(turn4.tracks.drums ?? '', /cowbell:6/);
    }

    history.push({ role: 'user', content: 'dale mas sabor' }, { role: 'assistant', content: '¡Más sabor en toda la banda!' });

    // Turn 7: "aun mas mas sabor" when free OpenRouter model produces broken syntax twice ->
    // MUST stay in Spanish, clean all .gain(0) / nested stack bloat, and return a validated multi-stem salsa mambo upgrade!
    const turn7 = await answerCodingRequest({
        prompt: 'aun mas mas sabor',
        coding: { document: stuckBassDoc, history, selectedStem: 'bass' },
        music: buildMusicContext({ currentCode: bloatedSource, currentState: { bpm: 176, scale: 'C minor' } }),
    }, async () => '{{{broken free-model output');
    assert.equal(turn7.type, 'code_proposal', 'must recover via contextual salsa groove upgrade instead of syntax snag');
    if (turn7.type === 'code_proposal') {
        assert.match(turn7.thought, /sabor|orquesta|mambo|Descarga/i, 'thought must stay in Spanish');
        assert.doesNotMatch(turn7.thought, /small syntax snag/i);
        assert.ok(!turn7.source.includes('gain(0.0)'), 'cleaned score must strip dead .gain(0.0) layers');
        assert.match(turn7.source, /cowbell:6/, 'must add mambo cowbell');
        assert.match(turn7.source, /horns/, 'must add mambo horns');
        assert.ok(checkAssistantEdit(bloatedSource, turn7.source).ok);
    }
});
