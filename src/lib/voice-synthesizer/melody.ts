import { validateStrudelDraft } from '../studio/strudelDraft';

export type MelodyNote = { startTimeSeconds: number; durationSeconds: number; pitchMidi: number; amplitude: number };
export const melodyInstruments = { 'Electric guitar': 'aether_rock_guitar', Piano: 'piano', Triangle: 'triangle', Sawtooth: 'sawtooth' } as const;
export type MelodyInstrument = keyof typeof melodyInstruments;
export const melodyPhraseBars = 4;
export const melodyRate = 22050;

/** Quantize the strongest detected voice onto a sixteenth-note grid. A held pitch receives a weight, a silent step a rest. */
export function writeMelodyPattern(notes: MelodyNote[], bpm: number, duration: number, instrument: MelodyInstrument) {
    if (!Number.isFinite(bpm) || bpm < 30 || bpm > 400 || !Number.isFinite(duration) || duration <= 0) throw Error('Invalid phrase timing.');
    const step = 15 / bpm;
    const bars = Math.min(melodyPhraseBars, Math.max(1, Math.ceil(duration / (16 * step) - 1e-5)));
    const grid: Array<MelodyNote | undefined> = Array(bars * 16);
    for (const note of notes) {
        if (!Number.isInteger(note.pitchMidi) || note.pitchMidi < 12 || note.pitchMidi > 119 || !Number.isFinite(note.amplitude) || note.durationSeconds < .045) continue;
        const first = Math.max(0, Math.round(note.startTimeSeconds / step));
        const stop = Math.min(grid.length, Math.max(first + 1, Math.round((note.startTimeSeconds + note.durationSeconds) / step)));
        for (let i = first; i < stop; i++) if (!grid[i] || grid[i]!.amplitude < note.amplitude) grid[i] = note;
    }
    if (!grid.some(Boolean)) throw Error('No pitched notes detected. Select a clearer sung phrase or try the other detector.');
    const phrases: string[] = [];
    for (let base = 0; base < grid.length; base += 16) {
        const notes: string[] = [];
        for (let i = base; i < base + 16;) {
            const start = i++;
            while (i < base + 16 && grid[i] === grid[start]) i++;
            const token = grid[start]?.pitchMidi ?? '~';
            notes.push(String(token) + (i - start > 1 ? '@' + (i - start) : ''));
        }
        phrases.push('note("' + notes.join(' ') + '")');
    }
    const code = (bars === 1 ? phrases[0] : 'slowcat(' + phrases.join(', ') + ')') + '.s("' + melodyInstruments[instrument] + '").gain(0.7)';
    const checked = validateStrudelDraft(code);
    if (!checked.ok) throw Error(checked.diagnostics[0].message);
    return { code: checked.code, bars };
}
