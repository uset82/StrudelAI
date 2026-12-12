import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerCodingRequest } from './src/lib/music-agent/codingAssistant';
import { GENRE_TEMPLATES, type TrackMap } from './src/lib/music/genreTemplates';
import { buildMusicContext } from './src/lib/music/musicIntent';

const music = buildMusicContext({});
const input = (prompt: string) => ({ prompt, music, coding: { history: [] } });
const answer = (tracks: TrackMap) => JSON.stringify({ type: 'update_tracks', tracks, bpm: 176, thought: 'Salsa.' });
const salsa = GENRE_TEMPLATES.salsa.tracks;

test('a generic 808/clap loop labelled salsa needs a musical repair before playback', async () => {
    const reported = {
        ...GENRE_TEMPLATES.latin.tracks,
        bass: "note(m('f#-1 ~ c#0 ~ e-1 ~ c#0 ~')).s('triangle').lpf(220)",
        melody: "note(m('f#2 a2 c#3 ~ e2 c#3 a2 ~')).s('sine').slow(2)",
    };
    let attempts = 0;
    const reply = await answerCodingRequest(input('Play salsa with crisp accents'), async messages => {
        if (++attempts === 1) return answer(reported);
        assert.match(messages.at(-1)!.content, /clave|percussion/);
        return answer(salsa);
    });
    assert.equal(attempts, 2);
    assert.equal(reply.type, 'update_tracks');
    if (reply.type === 'update_tracks') assert.deepEqual(reply.tracks, salsa);
});

test('a salsa arrangement needs accompaniment, while percussion and solo bass requests keep their scope', async () => {
    const percussion = { drums: salsa.drums, bass: null, melody: null, voice: null, fx: null };
    const incomplete = await answerCodingRequest(input('Play salsa with crisp accents'), async () => answer(percussion));
    assert.equal(incomplete.type, 'chat');
    assert.equal(incomplete.failureCode, 'invalid_response');
    assert.equal(incomplete.builtInAvailable, true);
    for (const [prompt, tracks] of [
        ['Play salsa percussion only with crisp accents', percussion],
        ['Write a salsa bass line', { ...percussion, drums: null, bass: salsa.bass }],
    ] as const) {
        const reply = await answerCodingRequest(input(prompt), async () => answer(tracks));
        assert.equal(reply.type, 'update_tracks', prompt);
        if (reply.type === 'update_tracks') assert.deepEqual(reply.tracks, tracks);
    }
});
