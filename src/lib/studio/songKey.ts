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
