/**
 * How many beats a bar has. In Strudel one cycle is one bar, and the tempo counts quarter notes. So the studio has to
 * know how many quarters fit into a bar to play a waltz or a 7/8 groove at its real tempo.
 */
export const METERS = ['4/4', '3/4', '5/4', '6/8', '7/8', '9/8', '12/8'] as const;
/** The line at the top of the code that sets it: `// METER 7/8`. */
const LINE = /^[ \t]*\/\/[ \t]*METER\b[^\S\r\n]*([^\r\n]*?)[ \t]*(?:\r?\n|$)/im;

/** The meter a piece of code asks for. Without the line it is 4/4. Null when the line doesn't name a bar the studio can count. */
export function meterOf(code: string): string | null {
    const line = LINE.exec(code);
    if (!line) return '4/4';
    const [, beats, unit] = /^(\d{1,2})[ \t]*\/[ \t]*(4|8|16)\b/.exec(line[1]) ?? [], quarters = Number(beats) * 4 / Number(unit);
    return quarters >= 1 && quarters <= 8 ? `${Number(beats)}/${unit}` : null;
}

/** The same code in another meter. 4/4 needs no line. */
export function withMeter(code: string, meter: string) {
    const rest = code.replace(LINE, '');
    return meter === '4/4' ? rest : `// METER ${meter}\n${rest}`;
}

/** Quarter notes in one bar: 3 in 3/4 and in 6/8, 3.5 in 7/8. */
export function quartersIn(meter: string) {
    const [beats, unit] = meter.split('/').map(Number);
    return beats * 4 / unit;
}

/** The studio plays one meter at a time, as it plays one tempo. Everything but Code is in 4/4. */
let quarters = 4;
export const barBeats = () => quarters;
export const setBarBeats = (count: number) => { quarters = count; };
