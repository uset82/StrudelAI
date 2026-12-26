import { noteToMidi } from '@strudel/core';

/** One recording of a pitched pack instrument: the MIDI note it really plays, how loud to play it and how far in its sound starts. */
export type Take = { url: string; pitch: number; gain: number; begin: number };
type Value = { note?: unknown; freq?: unknown };

/** Read the measured table: the recordings of every instrument, by the note in their file names. */
export function readTuning(table: string): Map<string, Map<string, Omit<Take, 'url'>>> {
    return new Map(table.trim().split('\n').map(line => {
        const [name, ...takes] = line.split(' ');
        return [name, new Map(takes.map(take => {
            const [note, numbers] = take.split('='), [pitch, level, begin = 0] = numbers.split('/').map(Number);
            return [note, { pitch, gain: 10 ** (level / 20), begin }];
        }))];
    }));
}

/** The usable recordings of a bank from low to high. Null when it was never measured, so it plays the usual way. */
export function takesOf(bank: string[] | Record<string, string[]>, measured?: Map<string, Omit<Take, 'url'>>): Take[] | null {
    if (!measured || Array.isArray(bank)) return null;
    const takes = [...measured].flatMap(([note, take]) => bank[note]?.length ? [{ url: bank[note][0], ...take }] : []);
    return takes.length ? takes : null;
}

/** The recording closest to the written note, and how many semitones to shift it. Without a note: C3, or the nearest end of the range. */
export function takeFor(takes: readonly Take[], { note, freq }: Value): Take & { shift: number } {
    const midi = typeof freq === 'number' ? 69 + 12 * Math.log2(freq / 440)
        : typeof note === 'number' ? note
        : typeof note === 'string' ? (Number.isNaN(Number(note)) ? noteToMidi(note) : Number(note))
        : Math.min(Math.max(48, takes[0].pitch), takes[takes.length - 1].pitch);
    const take = takes.reduce((best, next) => Math.abs(next.pitch - midi) < Math.abs(best.pitch - midi) ? next : best);
    return { ...take, shift: midi - take.pitch };
}
