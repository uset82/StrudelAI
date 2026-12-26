import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GENRE_TEMPLATES } from './src/lib/music/genreTemplates';
import { SONG_KEYS, SongKeyListener } from './src/lib/studio/songKey';
import { strudelDraftPattern } from './src/lib/studio/strudelDraftRuntime';
import { toScheduledHapEvent } from './src/lib/strudel/scheduledHaps';

type Pattern = { queryArc(from: number, to: number): { hasOnset(): boolean; whole: { begin: { valueOf(): number } }; duration: { valueOf(): number }; value: Record<string, unknown> }[] };
const ORBITS: Record<string, number> = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 };

/** Play the stems bar by bar and return the key after each bar. */
function listen(listener: SongKeyListener, stems: Record<string, string>, bars: number[], startsAt = bars[0], barSeconds = 1.875) {
    const parts = Object.entries(stems).map(([stem, code]) => [ORBITS[stem], strudelDraftPattern<Pattern>(code)] as const);
    return bars.map(bar => {
        const notes = parts.flatMap(([orbit, pattern]) => pattern.queryArc(bar, bar + 1).filter(hap => hap.hasOnset())
            .map(hap => ({ at: hap.whole.begin.valueOf() - startsAt, event: toScheduledHapEvent({ ...hap.value, orbit }, 0, hap.duration.valueOf() * barSeconds) })));
        for (const { at, event } of notes.sort((a, b) => a.at - b.at)) listener.add(event, at);
        return listener.read();
    });
}
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

test('Redline is in F minor until bar 57 lifts it to G minor', () => {
    const stems: { score: string; stem: string; code: string }[] = JSON.parse(readFileSync('docs/fixtures/strudel-language/redline-stems.json', 'utf8'));
    const scores = [...new Set(stems.map(stem => stem.score))];
    const barOf = (score?: string) => score ? Number(score.slice(4, 6)) : 65;
    const playing: Record<string, string> = {}, listener = new SongKeyListener();
    scores.forEach((score, i) => {
        for (const stem of stems) if (stem.score === score) playing[stem.stem] = stem.code;
        const bars = range(barOf(score), barOf(scores[i + 1]));
        assert.deepEqual(new Set(listen(listener, playing, bars, 1)), new Set([bars[0] < 57 ? 'F minor' : 'G minor']), score);
    });
});

test('the studio templates are heard in the key they are written in', () => {
    // These share all their notes with another key, and a listener could call them either.
    const either: Record<string, string> = { jazz: 'A minor', salsa: 'G minor', latin: 'E minor', stranger_things: 'A minor', charli_360: 'C major',
        afrobeats: 'F# minor', samba: 'A minor', bossa_nova: 'A minor', swing: 'G minor', soul: 'D minor',
        // Dorian, hijaz and a scale of five notes also fit another key better than the one that they are named after.
        disco: 'G major', arabic: 'G minor', gamelan: 'D minor' };
    let heard = 0;
    for (const template of Object.values(GENRE_TEMPLATES) as { id: string; bpm?: number; scale?: string; tracks: Record<string, unknown> }[]) {
        const written = String(template.scale ?? '').replace(' pentatonic', '');
        if (!SONG_KEYS.includes(written) || template.id === 'undertale_determination') continue;
        const stems = Object.fromEntries(['bass', 'melody', 'voice', 'fx'].flatMap(stem => {
            const track = template.tracks[stem] as string | { pattern?: string } | undefined;
            const code = typeof track === 'string' ? track : track?.pattern;
            return code ? [[stem, code]] : [];
        }));
        const key = listen(new SongKeyListener(), stems, range(0, 8), 0, 240 / (template.bpm ?? 120)).at(-1);
        if (key === null) continue;
        assert.ok(key === written || key === either[template.id], `${template.id}: written in ${written}, heard as ${key}`);
        heard++;
    }
    assert.ok(heard > 20, `${heard} templates`);
});

test('drums and single notes say nothing about the key', () => {
    const listener = new SongKeyListener();
    assert.equal(listen(listener, { drums: 'note("c2 e2 g2 b2").s("bd")' }, range(0, 4)).at(-1), null);
    assert.equal(listen(listener, { bass: 'note("d2*8")' }, range(4, 8)).at(-1), null);
    assert.equal(listen(listener, { melody: 'note("d4 f4 a4 d5 a4 f4 e4 c#4")' }, range(8, 12)).at(-1), 'D minor');
    listener.reset();
    assert.equal(listener.read(), null);
});
