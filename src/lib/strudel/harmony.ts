import { isNote, noteToMidi, Pattern, register, stack } from '@strudel/core';
import * as tonal from '@strudel/tonal';
import { CHORD_SPELLINGS } from '../studio/strudelVocabulary';
import { TUNINGS } from '../studio/tunings';

for (const [symbol, spellings] of Object.entries(CHORD_SPELLINGS)) {
    for (const spelling of spellings.split(' ')) tonal.voicingAlias(symbol, spelling, [tonal.simple, tonal.complex]);
}

type Hap = { value: unknown; context: { scale?: unknown }; withValue(change: (value: unknown) => unknown): Hap; setContext(context: object): Hap };
type Sound = { n?: unknown; value?: unknown; note?: unknown };
type Notes = {
    withHap(change: (hap: Hap) => Hap): Notes;
    withHaps(change: (haps: Hap[]) => Hap[]): Notes;
    filterHaps(keep: (hap: Hap) => boolean): Notes;
};

/** "D4:bayati": the MIDI number of its root and its steps in semitones. Null for the scales of twelve equal steps. */
function tunedScale(name: unknown) {
    const [root, ...words] = (Array.isArray(name) ? name.flat(9).map(String) : String(name).split(/[:\s]+/));
    const cents = TUNINGS[words.join(':').toLowerCase()];
    return cents ? { root: noteToMidi(root), steps: cents.map(value => value / 100) } : null;
}
type Tuned = NonNullable<ReturnType<typeof tunedScale>>;

const pitchOf = ({ root, steps }: Tuned, degree: number) => {
    const octave = Math.floor(degree / steps.length);
    return Math.round(1e4 * (root + 12 * octave + steps[degree - octave * steps.length])) / 1e4;
};
/** The step of the scale closest to a note. Halfway between two, the higher one, as in Strudel's own scales. */
function degreeOf(tuned: Tuned, note: unknown) {
    if (typeof note !== 'number' && !isNote(note)) return null;
    const midi = typeof note === 'number' ? note : noteToMidi(note), first = Math.floor((midi - tuned.root) / 12) * tuned.steps.length;
    let best = first;
    for (let degree = first; degree <= first + tuned.steps.length; degree++) {
        if (Math.abs(pitchOf(tuned, degree) - midi) <= Math.abs(pitchOf(tuned, best) - midi) + 1e-6) best = degree;
    }
    return best;
}
const moved = (tuned: Tuned, note: unknown, steps: number) => { const degree = degreeOf(tuned, note); return degree === null ? null : pitchOf(tuned, degree + steps); };
/** A step may be raised or lowered by semitones: "2#" or "4b". */
function stepped(tuned: Tuned, step: unknown) {
    const [, degree, change = ''] = /^(-?[\d.]+)(#+|b+)?$/.exec(String(step)) ?? [];
    return degree === undefined ? null : pitchOf(tuned, Math.ceil(Number(degree))) + (change[0] === 'b' ? -change.length : change.length);
}
/** Gives every note the pitch it should have. A word that is no note is left out, so it doesn't stop the music. Drums stay as they are. */
const renote = (pattern: Notes, pitch: (sound: Sound, hap: Hap) => number | null) => pattern.withHaps(haps => haps.flatMap(hap => {
    const { value } = hap, sound = typeof value === 'object' && value !== null ? value as Sound : { value };
    if (sound.n === undefined && sound.value === undefined && sound.note === undefined) return [hap];
    const note = pitch(sound, hap);
    return note === null ? [] : [hap.withValue(() => sound === value ? { ...sound, note } : note)];
}));

const plainScale = Pattern.prototype.scale, plainTranspose = Pattern.prototype.scaleTranspose;
register('scale', (name: unknown, pattern: Notes) => {
    const tuned = tunedScale(name);
    if (!tuned) return plainScale.call(pattern, name);
    return renote(pattern, ({ n, value: step = n, note }) => step === undefined ? moved(tuned, note, 0) : stepped(tuned, step)).withHap(hap => hap.withValue(value => {
        if (typeof value !== 'object' || value === null) return value;
        // The step has become a note. Left in, it would also choose a recording.
        const sound = { ...value } as Sound;
        delete sound.n;
        delete sound.value;
        return sound;
    }).setContext({ ...hap.context, scale: name }));
}, true, true);
register(['scaleTranspose', 'scaleTrans', 'strans'], (steps: unknown, pattern: Notes) => stack(
    plainTranspose.call(pattern.filterHaps(hap => !tunedScale(hap.context.scale)), steps),
    renote(pattern.filterHaps(hap => Boolean(tunedScale(hap.context.scale))), ({ value, note = value }, hap) => moved(tunedScale(hap.context.scale)!, note, Number(steps))),
));

/** "C4 minor pentatonic": one scale. The studio reads every string as a pattern, where spaces separate steps. */
const SPACED_SCALE = /^\s*[a-g][#b]*\d?(?:\s+[a-z][\w#-]*)+\s*$/i;
const scale = Pattern.prototype.scale;
Pattern.prototype.scale = function (this: unknown, name: unknown) {
    return scale.call(this, typeof name === 'string' && SPACED_SCALE.test(name) ? name.trim().replace(/\s+/g, ':') : name);
};

export { tonal };
