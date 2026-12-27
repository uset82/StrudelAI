import type { ScheduledHapEvent } from '../strudel/scheduledHaps';

/** How well each step above the tonic fits a key (Krumhansl and Kessler's listening tests). */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** The steps that belong to each key. In minor, the raised seventh does too. */
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11], MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10, 11];
const MAJOR_ROOTS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

/** Every key the studio can show, major and minor in turn: C major, C minor, Db major and so on. */
export const SONG_KEYS: readonly string[] = MAJOR_ROOTS.flatMap((root, i) => [`${root} major`, `${MINOR_ROOTS[i]} minor`]);
const KEYS = SONG_KEYS.map((_, i) => {
    const root = i >> 1, turn = (pitch: number) => (pitch - root + 12) % 12;
    const twelve = Array.from({ length: 12 }, (_, pitch) => pitch);
    return {
        profile: centred(twelve.map(pitch => (i % 2 ? MINOR : MAJOR)[turn(pitch)])),
        outside: twelve.filter(pitch => !(i % 2 ? MINOR_STEPS : MAJOR_STEPS).includes(turn(pitch))),
    };
});

function centred(values: readonly number[]) {
    const mean = total(values) / values.length;
    const moved = values.map(value => value - mean);
    const size = Math.hypot(...moved);
    return size ? moved.map(value => value / size) : moved;
}
function total(values: readonly number[]) { return values.reduce((sum, value) => sum + value, 0); }
/** The share of the notes that don't belong to a key. */
function foreign(weights: readonly number[], key: number) {
    return KEYS[key].outside.reduce((sum, pitch) => sum + weights[pitch], 0) / total(weights);
}

/** A note counts half as much this many bars later. The song is what is known so far, the moment is what is new. */
const SONG_BARS = 8, MOMENT_BARS = 1.5;
/**
 * Another key must fit clearly better than the one shown, twice in a row, so a passing chord doesn't change the display.
 * In the first bars of a song every chord is news, so there the best key simply wins.
 */
const MARGIN = .05, FIRST_BARS = 8;
/** The share of notes from outside the key that means the music has moved to another one. */
const MOVED = .15;
/**
 * What decides between keys that share their notes, such as F minor and Ab major. Tuned on Redline and the studio's
 * genre templates: phrases tend to start at home, the bass rests on the root, and club music leans to minor.
 */
const HOME_BAR = 2.5, FOREIGN = 4, BASS = .6, LEAN = .15;

/** How much of each of the twelve notes was heard, in all and in the bass. Older notes fade. */
class Heard {
    notes = new Array<number>(12).fill(0);
    bass = new Array<number>(12).fill(0);
    constructor(private readonly halfLife: number) {}

    add(pitch: number, weight: number, low: boolean, elapsed: number) {
        const fade = 2 ** (-elapsed / this.halfLife);
        for (const list of [this.notes, this.bass]) for (let i = 0; i < 12; i++) list[i] *= fade;
        this.notes[pitch] += weight;
        if (low) this.bass[pitch] += weight;
    }
    copy(other: Heard) {
        this.notes = [...other.notes];
        this.bass = [...other.bass];
    }
    clear() {
        this.notes.fill(0);
        this.bass.fill(0);
    }
}

/** Listens to the notes being played and says which key they are in. Read it about once a bar. */
export class SongKeyListener {
    private song = new Heard(SONG_BARS);
    private moment = new Heard(MOMENT_BARS);
    private at = 0;
    private since = 0;
    private key: string | null = null;
    private next: string | null = null;

    /** The bar counts from the start of the music, so bars 0, 4, 8 and so on begin a phrase. */
    add(event: ScheduledHapEvent, bar: number) {
        if (event.pitchClass === null || event.track === 'drums' || !(event.gain > 0) || !Number.isFinite(bar)) return;
        // Notes are announced slightly out of order, and a new start counts from bar 0 again.
        const elapsed = Math.max(bar - this.at, 0);
        if (bar < this.at - 1 || this.key === null) this.since = bar;
        this.at = bar < this.at - 1 ? bar : Math.max(this.at, bar);
        // A long note says more than a short one.
        const weight = Math.min(Math.max(event.duration, .05), 1) * (((Math.floor(bar) % 4) + 4) % 4 === 0 ? HOME_BAR : 1);
        for (const heard of [this.song, this.moment]) heard.add(event.pitchClass, weight, event.midi !== null && event.midi < 52, elapsed);
    }

    /** The key in English, such as "F minor", or null while too little has been heard. */
    read(): string | null {
        const shown = this.key === null ? -1 : SONG_KEYS.indexOf(this.key);
        // When the music has moved to another key, what came before no longer counts.
        if (shown >= 0 && total(this.moment.notes) > 1 && foreign(this.moment.notes, shown) > MOVED) {
            this.song.copy(this.moment);
            this.since = this.at;
        }
        const { notes, bass } = this.song, sum = total(notes);
        if (sum < .5 || notes.filter(weight => weight > sum * .02).length < 3) return this.key;
        const heard = centred(notes), low = total(bass) || 1;
        const fits = KEYS.map(({ profile }, key) => total(profile.map((value, pitch) => value * heard[pitch]))
            - FOREIGN * foreign(notes, key) + BASS * bass[key >> 1] / low + (key % 2 ? LEAN : 0));
        const best = SONG_KEYS[fits.indexOf(Math.max(...fits))];
        const fresh = shown < 0 || this.at - this.since < FIRST_BARS;
        const better = fresh || fits[SONG_KEYS.indexOf(best)] > fits[shown] + MARGIN;
        if (fresh || (better && this.next === best)) this.key = best;
        this.next = better ? best : null;
        return this.key;
    }

    reset() {
        for (const heard of [this.song, this.moment]) heard.clear();
        this.at = this.since = 0;
        this.key = this.next = null;
    }
}

const NOTE_PITCH_CLASSES: Readonly<Record<string, number>> = {
    c: 0, 'c#': 1, db: 1,
    d: 2, 'd#': 3, eb: 3,
    e: 4, fb: 4, 'e#': 5,
    f: 5, 'f#': 6, gb: 6,
    g: 7, 'g#': 8, ab: 8,
    a: 9, 'a#': 10, bb: 10,
    b: 11, cb: 11, 'b#': 0,
};

function canonicalSongKey(pitchClass: number, isMinor: boolean): string {
    const pc = ((pitchClass % 12) + 12) % 12;
    return isMinor ? `${MINOR_ROOTS[pc]} minor` : `${MAJOR_ROOTS[pc]} major`;
}

/**
 * Synchronously estimates the musical key of a Strudel score string without opening an AudioContext
 * or waiting for real-time playback bars, so Bar 1 Beat 1 displays the true key from frame 0.
 */
export function detectScoreMusicalKey(source: string): string | null {
    const text = String(source ?? '').trim();
    if (!text || text === 'silence' || text === 's("~")') return null;

    // 1. Honor explicit .scale("Root:mode") declarations when present.
    const scaleMatch = text.match(/\.scale\(\s*["'`](?:<\s*)?([A-Ga-g](?:#|b)?)\d*:([A-Za-z_:-]+)/);
    if (scaleMatch) {
        const pc = NOTE_PITCH_CLASSES[scaleMatch[1].toLowerCase()];
        if (pc !== undefined) {
            const mode = scaleMatch[2].toLowerCase();
            const isMinor = /minor|dorian|phrygian|aeolian|locrian|bayati|hijaz|saba/.test(mode);
            return canonicalSongKey(pc, isMinor);
        }
    }

    // 2. Strip // DRUMS stem blocks so tuned percussion (e.g. sine kick note("c1*4")) never biases key detection.
    const lines = text.split(/\r?\n/);
    const nonDrumLines: string[] = [];
    let currentRole: 'drums' | 'other' = 'other';
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('//')) {
            if (/\b(?:drums?|perc(?:ussion)?|kick|beat|rhythm)\b/i.test(trimmed)) currentRole = 'drums';
            else if (/\b(?:bass(?:line)?|sub|melod(?:y|ies)|lead|chord|piano|rhodes|synth|guitar|arp|voice|vocal|choir|vox|fx|atmosphere|pad)\b/i.test(trimmed)) {
                currentRole = 'other';
            }
            continue;
        }
        if (currentRole !== 'drums') nonDrumLines.push(line);
    }
    const pitchedSource = nonDrumLines.join('\n');
    if (!pitchedSource.trim()) return null;

    const listener = new SongKeyListener();
    const noteCalls = pitchedSource.matchAll(/\bnote\(\s*(?:m\(\s*)?(["'`])([^"'`]+)\1/g);
    let totalEvents = 0;

    for (const call of noteCalls) {
        const literal = call[2];
        // Exclude relative interval shifts such as .add(note("0,7")) that lack note letters.
        if (!/[A-Ga-g]/.test(literal)) continue;
        // Split top-level `<bar0 bar1 ...>` alternation groups when present so home-bar emphasis lands on bar 0, 4, ...
        const inner = literal.trim().startsWith('<') && literal.trim().endsWith('>')
            ? literal.trim().slice(1, -1).trim()
            : literal.trim();
        const barChunks: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < inner.length; i++) {
            const ch = inner[i];
            if (ch === '[' || ch === '<' || ch === '{' || ch === '(') depth++;
            else if (ch === ']' || ch === '>' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
            else if (/\s/.test(ch) && depth === 0) {
                const slice = inner.slice(start, i).trim();
                if (slice) barChunks.push(slice);
                while (i + 1 < inner.length && /\s/.test(inner[i + 1])) i++;
                start = i + 1;
            }
        }
        const tail = inner.slice(start).trim();
        if (tail) barChunks.push(tail);
        const effectiveBars = literal.trim().startsWith('<') && barChunks.length > 1 ? barChunks : [literal];

        // Repeat over 2 cycles so short 2- or 4-bar progressions cross SongKeyListener's confidence threshold cleanly.
        for (let pass = 0; pass < 2; pass++) {
            effectiveBars.forEach((barText, barIdx) => {
                const barNum = pass * effectiveBars.length + barIdx;
                const tokens = [...barText.matchAll(/([A-Ga-g](?:#|b)?)(-?\d)(?:@(\d+(?:\.\d+)?))?/g)];
                tokens.forEach((tok, idx) => {
                    const pc = NOTE_PITCH_CLASSES[tok[1].toLowerCase()];
                    if (pc === undefined) return;
                    const octave = Number(tok[2]);
                    const midi = (octave + 1) * 12 + pc;
                    const weightUnits = tok[3] ? Number(tok[3]) : 1;
                    const duration = Math.min(1, Math.max(0.12, (weightUnits / Math.max(4, tokens.length)) * 1.2));
                    listener.add({
                        track: midi < 52 ? 'bass' : 'melody',
                        pitchClass: pc,
                        midi,
                        duration,
                        gain: 0.8,
                        cycle: barNum + idx / Math.max(1, tokens.length),
                    } as ScheduledHapEvent, barNum + idx / Math.max(1, tokens.length));
                    totalEvents++;
                });
            });
        }
    }

    return totalEvents >= 3 ? listener.read() : null;
}
