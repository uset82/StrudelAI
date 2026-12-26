import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMusicContext, routeMusicIntent } from './src/lib/music/musicIntent';
import { detectGenre, GENRE_TEMPLATES, templateForIntent, type GenreKey } from './src/lib/music/genreTemplates';
import { GENRE_RECIPES, RECIPE_KEYS, findRecipe, recipeNotes } from './src/lib/music/recipes';
import { buildLocalMusicAgentPipeline } from './src/lib/music-agent/pipeline';
import { repairRhythm } from './src/lib/music-agent/rhythmDiagnostics';
import { GENRE_STYLE_TRAITS, styleGuide } from './src/lib/music-agent/styleTraits';
import { cleanStrudelCode } from './src/lib/music/codeExtractor';
import { allSounds } from './src/lib/studio/soundFinder';
import { validateStrudelDraft } from './src/lib/studio/strudelDraft';
import { strudelDraftPattern } from './src/lib/studio/strudelDraftRuntime';

type Playable = { queryArc(from: number, to: number): Array<{ hasOnset(): boolean; whole?: { begin: unknown }; value: unknown }> };
type Note = { bar: number; at: number; note?: number; sound: string };
const STEPS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const midi = (value: unknown) => {
    if (typeof value === 'number') return value;
    const [, letter, marks, octave] = /^([a-g])([#b]*)(-?\d+)?$/i.exec(String(value)) ?? assert.fail(`not a note: ${value}`);
    return STEPS[letter.toLowerCase()] + [...marks].reduce((sum, mark) => sum + (mark === '#' ? 1 : -1), 0) + 12 * (Number(octave ?? 3) + 1);
};
const played = (code: string, bars = 16): Note[] => strudelDraftPattern<Playable>(code).queryArc(0, bars).filter(hap => hap.hasOnset()).map(hap => {
    const at = Number(hap.whole!.begin), value = hap.value as { note?: unknown; s?: string };
    return { bar: Math.floor(at), at: at % 1, sound: value.s ?? '', ...value.note === undefined ? {} : { note: midi(value.note) } };
});
const ranges = new Map(allSounds().map(({ name, range }) => [name, range]));
const song = { currentBpm: 100, tracks: { drums: 's("bd*4")', bass: 'note("c2*4").s("sine")', melody: 'note("c4 e4").s("piano")', voice: null, fx: null } };
const open = buildMusicContext({ currentCode: null, currentState: { bpm: 100, tracks: Object.fromEntries(Object.entries(song.tracks)
    .map(([id, pattern]) => [id, { id, pattern, muted: false }])) } as never });

test('every recipe is music the studio accepts, in the range of its instruments', () => {
    assert.equal(RECIPE_KEYS.length, 43);
    for (const key of RECIPE_KEYS) {
        const { play, bpm, tempo, avoid, names } = GENRE_RECIPES[key], bars = Array.from({ length: 16 }, () => [] as string[]);
        assert.ok(tempo[0] <= bpm && bpm <= tempo[1], `${key}: ${bpm} BPM lies outside its own range`);
        assert.ok(avoid.length >= 3 && names.every(name => name === name.normalize('NFD').replace(/[^\x20-\x7e]/g, '').toLowerCase()), key);
        assert.ok(Object.keys(play).length >= 2, `${key} needs at least two parts`);
        for (const [role, code] of Object.entries(play)) {
            const checked = validateStrudelDraft(code);
            assert.ok(checked.ok, `${key} ${role}: ${checked.ok ? '' : checked.diagnostics[0].message}`);
            const notes = played(code), pitched = notes.flatMap(({ note, sound }) => note === undefined ? [] : [{ note, sound }]);
            assert.ok(notes.length && notes.length / 16 <= 64, `${key} ${role}: ${notes.length / 16} notes per bar`);
            for (const { note, sound } of pitched) {
                const range = ranges.get(sound);
                // The console triangle is a wave: it plays any note.
                if (range && !sound.startsWith('z_')) assert.ok(note >= range[0] && note <= range[1], `${key} ${role}: ${sound} cannot play ${note}`);
            }
            if (role === 'bass' && key !== 'gamelan') {
                const middle = pitched.map(({ note }) => note).sort((a, b) => a - b)[pitched.length >> 1];
                assert.ok(middle < 49, `${key}: the bass sits at ${middle}`);
            }
            for (const { bar, at, note, sound } of notes) bars[bar].push(`${role} ${at.toFixed(3)} ${note} ${sound}`);
        }
        assert.ok(new Set(bars.map(bar => bar.sort().join('|'))).size >= 2, `${key} repeats one bar`);
    }
});

test('styles that have no drum kit have none', () => {
    for (const key of ['tango', 'bluegrass', 'classical', 'waltz', 'choral'] as const) assert.equal(GENRE_RECIPES[key].play.drums, undefined, key);
});

test('a waltz has three beats and the blues has twelve bars', () => {
    const steps = new Set(played(GENRE_RECIPES.waltz.play.bass!, 12).map(({ bar, at }) => (bar + at) * 4));
    assert.deepEqual([...steps].sort((a, b) => a - b).slice(0, 4), [0, 3, 6, 9]);
    const roots = Array.from({ length: 12 }, (_, bar) => played(GENRE_RECIPES.blues.play.bass!, 12).find(note => note.bar === bar)!.note! % 12);
    assert.deepEqual(roots, [9, 9, 9, 9, 2, 2, 9, 9, 4, 2, 9, 4]);
});

test('every style that people name reaches its recipe or a sensible parent', () => {
    const names: Record<string, GenreKey> = {
        'UK garage': 'uk_garage', gospel: 'gospel', samba: 'samba', hardstyle: 'hardstyle', gabber: 'gabber', electro: 'electro', IDM: 'idm', glitch: 'glitch',
        downtempo: 'downtempo', 'trip hop': 'downtempo', dancehall: 'dancehall', merengue: 'merengue', afrobeats: 'afrobeats', amapiano: 'amapiano',
        kizomba: 'kizomba', zouk: 'kizomba', flamenco: 'flamenco', 'bulería': 'flamenco', tango: 'tango', country: 'country', bluegrass: 'bluegrass',
        classical: 'classical', 'música clásica': 'classical', 'film score': 'film_score', cinematic: 'film_score', orchestral: 'film_score', waltz: 'waltz',
        vals: 'waltz', choral: 'choral', phonk: 'phonk', 'future bass': 'future_bass', Celtic: 'celtic', Irish: 'celtic', Arabic: 'arabic', 'música árabe': 'arabic',
        'Indian classical': 'indian_classical', raga: 'indian_classical', gamelan: 'gamelan', dubstep: 'dubstep', swing: 'swing', 'swing jazz': 'swing',
        'big band': 'swing', blues: 'blues', 'blues rock': 'blues', 'bossa nova': 'bossa_nova', disco: 'disco', 'nu disco': 'disco', trap: 'trap', drill: 'trap',
        'lo-fi': 'lofi', 'lofi hip hop': 'lofi', reggaeton: 'reggaeton', 'reguetón': 'reggaeton', cumbia: 'cumbia', bachata: 'bachata', soul: 'soul',
        'neo soul': 'soul', 'R&B': 'soul', motown: 'soul', folk: 'folk', acoustic: 'folk', 'acoustic guitar': 'folk', ska: 'ska', chiptune: 'chiptune', '8-bit': 'chiptune',
        jazz: 'jazz', bebop: 'jazz', rock: 'rock', punk: 'punk', metal: 'metal', 'folk metal': 'metal', funk: 'funk', pop: 'pop', 'hip hop': 'hiphop',
        'boom bap': 'hiphop', salsa: 'salsa', latin: 'latin', reggae: 'reggae', dub: 'reggae', techno: 'techno', house: 'house', 'disco house': 'house',
        'lofi house': 'house', trance: 'trance', 'drum and bass': 'dnb', 'drum & bass': 'dnb', jungle: 'dnb', breakbeat: 'dnb', synthwave: 'spacesynth',
        'italo disco': 'italo_80s', ambient: 'ambient', acid: 'acid', minimal: 'minimal', 'relaxing folk': 'folk', 'jazz guitar': 'jazz', guitar: 'rock',
    };
    assert.ok(Object.keys(names).length > 71);
    for (const [name, key] of Object.entries(names)) assert.equal(detectGenre(`play some ${name}`), key, name);
});

test('musicians set the style, and everyday words do not', () => {
    for (const [prompt, key] of [['something like Skrillex', 'dubstep'], ['in the style of Astor Piazzolla', 'tango'], ['like Django Reinhardt', 'swing'],
        ['like D’Angelo', 'soul'], ['like Hans Zimmer', 'film_score'], ['like Daft Punk', 'techno']] as const) assert.equal(detectGenre(prompt), key, prompt);
    for (const prompt of ['music from my country', 'play something from another country', 'the future of music', 'spice it up', 'una aventura'])
        assert.equal(findRecipe(prompt), null, prompt);
});

test('a style request starts that style; an edit keeps the song that is open', () => {
    for (const [prompt, key] of [['play some swing', 'swing'], ['play some jazz with a swing feel', 'jazz'], ['make me a samba', 'samba'], ['una cumbia', 'cumbia']] as const) {
        const intent = routeMusicIntent(prompt, open);
        assert.deepEqual([intent.kind, intent.templateId], ['create_full_style', key], prompt);
    }
    for (const prompt of ['make it more cinematic', 'make it a bit more gospel', 'make this song less jazzy', 'hazlo más orquestal']) {
        const intent = routeMusicIntent(prompt, open);
        assert.deepEqual([intent.kind, intent.templateId, intent.preserveTracks], ['modify_current_track', null, ['drums', 'bass', 'melody']], prompt);
        const { tracks } = buildLocalMusicAgentPipeline({ prompt, currentState: { bpm: 100, tracks: Object.fromEntries(Object.entries(open.tracks)
            .map(([id, pattern]) => [id, { id, pattern, muted: false }])) } as never, enableOpenRouter: false });
        assert.match(tracks.drums!, /bd\*4/, prompt);
    }
    for (const prompt of ['add some swing', 'make it swing']) assert.equal(routeMusicIntent(prompt, open).kind, 'modify_current_track', prompt);
    assert.equal(routeMusicIntent('add some swing to the drums', open).templateId, 'humanized_drums');
});

test('asking for the drums of a style brings only its drums', () => {
    for (const key of ['samba', 'afrobeats', 'trap'] as const) {
        const intent = routeMusicIntent(`${GENRE_RECIPES[key].names[0]} drums only`, buildMusicContext());
        const { tracks, requiredTracks } = templateForIntent(intent);
        assert.deepEqual([intent.templateId, tracks.drums, tracks.bass, requiredTracks], [key, GENRE_RECIPES[key].play.drums, 'silence', ['drums']]);
    }
});

test('the built-in musician plays each recipe exactly as written, at its tempo', () => {
    for (const key of RECIPE_KEYS) {
        const { play, names, bpm } = GENRE_RECIPES[key], answer = buildLocalMusicAgentPipeline({ prompt: `play some ${names[0]}`, enableOpenRouter: false });
        assert.ok(answer.validation.valid, `${key}: ${JSON.stringify(answer.validation.issues)}`);
        assert.equal(answer.bpm, bpm, key);
        for (const role of ['drums', 'bass', 'melody', 'voice', 'fx'] as const) {
            const normal = (code?: string | null) => (code ?? '').replace(/\s+/g, '').replace(/'/g, '"');
            assert.equal(normal(answer.tracks[role]), normal(play[role]), `${key} ${role}`);
        }
    }
});

test('the AI gets the rules of a style and one example', () => {
    const notes = recipeNotes('bossa_nova');
    for (const word of ['132 BPM', 'clave', 'nylon_guitar', 'never a copy', 'Avoid:']) assert.ok(notes.includes(word), word);
    assert.ok(Math.max(...RECIPE_KEYS.map(key => recipeNotes(key).length)) < 5_000);
    assert.equal(GENRE_STYLE_TRAITS.tango?.requiredTracks.includes('drums'), false);
});

test('the repair steps leave good rhythms alone', () => {
    const repaired = (drums: string, bass = 'note("c2").s("sine")') => repairRhythm({ prompt: '', bpm: 100, tracks: { drums, bass, melody: null, voice: null, fx: null } } as never).tracks;
    for (const drums of ['s("bd ~ ~ ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ <~ bd> ~")', 's("<[bd ~ bd ~] [bd bd ~ ~]>")', 's("bd ~ bd bd ~ bd")', 's("bd@3 sd@3 bd@2")', 's("bd ~ sd ~, hh*8")', 's("bd ~ ~ sd ~ ~").slow(3)'])
        assert.equal(repaired(drums).drums, drums);
    assert.equal(repaired('s("bd ~ sd ~ bd ~ sd")').drums, 's("bd ~ sd ~ bd ~ sd ~")', 'a bar that is one step short is filled up');
    for (const code of ['note("g2 ~ ~").slow(6).s("double_bass")', 's("pink").lpf(sine.range(200,900).slow(16))', 'note("c4").vowel("<a e i o>").s("sawtooth")', 's("hh*4").fast(1.5)'])
        assert.equal(cleanStrudelCode(code).replace(/\s+/g, ''), code.replace(/\s+/g, ''));
    assert.match(cleanStrudelCode('s("hh*4").fast(1.07)'), /fast\(1\)/);
});

test('an assistant can ask for a style by name, by musician or not at all', () => {
    const tango = styleGuide('Astor Piazzolla');
    assert.ok('example' in tango && tango.style === 'tango' && !('drums' in tango.example!));
    const list = styleGuide(''), unknown = styleGuide('zzz');
    assert.ok('styles' in list && list.styles!.length > 55 && list.styles!.some(({ name }) => name === 'gamelan') && !('hint' in list) && 'hint' in unknown);
});

test('no template writes a chord as one note per bar', () => {
    for (const [key, { tracks }] of Object.entries(GENRE_TEMPLATES)) for (const code of Object.values(tracks))
        assert.doesNotMatch(code ?? '', /^[^"']*["'][^"']*<[a-g][#b]?\d [a-g][#b]?\d [a-g][#b]?\d>(?: ~)*(?: <[a-g][#b]?\d [a-g][#b]?\d [a-g][#b]?\d>(?: ~)*)*["']/, key);
});
