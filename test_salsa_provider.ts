import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerCodingRequest } from './src/lib/music-agent/codingAssistant';
import { GENRE_TEMPLATES, type TrackMap } from './src/lib/music/genreTemplates';
import { buildMusicContext } from './src/lib/music/musicIntent';

const music = buildMusicContext({});
const input = (prompt: string) => ({ prompt, music, coding: { history: [] } });
/** The studio answers a plain request itself. With a draft open for review, it asks the model. */
const reviewing = (prompt: string) => ({ prompt, music, coding: { history: [], pendingDraft: { source: 's("bd")', bpm: 176 } } });
const answer = (tracks: TrackMap) => JSON.stringify({ type: 'update_tracks', tracks, bpm: 176, thought: 'Salsa.' });
const salsa = GENRE_TEMPLATES.salsa.tracks;

test('a generic 808/clap loop labelled salsa needs a musical repair before playback', async () => {
    const reported = {
        ...GENRE_TEMPLATES.latin.tracks,
        bass: "note(m('f#-1 ~ c#0 ~ e-1 ~ c#0 ~')).s('triangle').lpf(220)",
        melody: "note(m('f#2 a2 c#3 ~ e2 c#3 a2 ~')).s('sine').slow(2)",
    };
    let attempts = 0;
    const reply = await answerCodingRequest(reviewing('toca una salsa'), async messages => {
        if (++attempts === 1) return answer(reported);
        assert.match(messages.at(-1)!.content, /clave|percussion/);
        return answer(salsa);
    });
    assert.equal(attempts, 2);
    assert.equal(reply.type, 'update_tracks');
    if (reply.type === 'update_tracks') assert.deepEqual(reply.tracks, salsa);
});

test('a bare salsa request needs accompaniment, while percussion and solo bass requests keep their scope', async () => {
    const percussion = { drums: salsa.drums, bass: null, melody: null, voice: null, fx: null };
    const incomplete = await answerCodingRequest(reviewing('play some salsa'), async () => answer(percussion));
    assert.equal(incomplete.type, 'chat');
    const own = await answerCodingRequest(input('play some salsa'), async () => assert.fail('The studio has its own salsa'));
    assert.equal(own.type, 'update_tracks');
    if (own.type === 'update_tracks') for (const id of ['drums', 'bass', 'melody'] as const) assert.ok(own.tracks[id] && own.tracks[id] !== 'silence', id);
    for (const [prompt, tracks] of [
        ['Play salsa percussion only', percussion],
        ['Write a salsa bass line', { ...percussion, drums: null, bass: salsa.bass }],
    ] as const) {
        const reply = await answerCodingRequest(reviewing(prompt), async () => answer(tracks));
        assert.equal(reply.type, 'update_tracks', prompt);
        if (reply.type === 'update_tracks') assert.deepEqual(reply.tracks, tracks);
    }
});
