import type { NumberRange } from './strudelVocabulary';

/**
 * Reads Strudel's text patterns, such as "bd(3,8) [hh hh]*2 <sd cp>", without playing them.
 *
 * It accepts what Strudel's own parser accepts (`@strudel/mini`, krill.pegjs) and works out how many notes can start in
 * one cycle, so a draft can be refused before it floods the audio engine.
 */

/** A number of cycles as a reduced fraction: "<a b c>*2" starts over after 3/2. */
export type Cycles = readonly [numerator: number, denominator: number];

const divisor = (a: number, b: number): number => b ? divisor(b, a % b) : a;
const ONE_CYCLE: Cycles = [1, 1];

export function multiplyCycles([a, b]: Cycles, factor: number): Cycles {
    // Written factors have at most four decimals. The rest are fractions such as 4/3.
    let top = Math.round(factor * 10_000), bottom = 10_000;
    for (let d = 1; d <= 64; d++) {
        if (Math.abs(factor * d - Math.round(factor * d)) < 1e-9) { top = Math.round(factor * d); bottom = d; break; }
    }
    const shared = divisor(a * top, b * bottom) || 1;
    return [a * top / shared, b * bottom / shared];
}

/** The cycles after which both patterns have come round. */
export function sharedCycles([a, b]: Cycles, [c, d]: Cycles): Cycles {
    const top = a / divisor(a, c) * c, bottom = divisor(b, d);
    const shared = divisor(top, bottom) || 1;
    return [top / shared, bottom / shared];
}

/** How busy a pattern can get. All numbers are upper limits. */
export interface Density {
    /** Notes that start in one cycle. */
    events: number;
    /** The same at its densest moment: "bd ~ ~ ~" starts one note per cycle, at the pace of four. */
    rate: number;
    /** Notes at the same time, and how many different rhythms those follow. */
    voices: number;
    rhythms: number;
    /** For a pattern of numbers: their average over the busiest cycle, and their sum. "<1 [1 3]>" has an average of 2. */
    mean: number;
    sum: number;
    /** When the pattern starts over. */
    cycles: Cycles;
}

export const SILENT: Density = { events: 0, rate: 0, voices: 0, rhythms: 0, mean: 0, sum: 0, cycles: ONE_CYCLE };
export const ONE_NOTE: Density = { events: 1, rate: 1, voices: 1, rhythms: 1, mean: 1, sum: 1, cycles: ONE_CYCLE };

type Count = Exclude<keyof Density, 'cycles'>;
const most = (parts: readonly Density[], key: Count) => parts.reduce((all, part) => Math.max(all, part[key]), 0);
const total = (parts: readonly Density[], key: Count) => parts.reduce((all, part) => all + part[key], 0);
const allCycles = (parts: readonly Density[]) => parts.reduce((all, part) => sharedCycles(all, part.cycles), ONE_CYCLE);

/** Notes never start faster than the pace of the densest moment, apart from those that start together. */
export const settle = (part: Density): Density => {
    const voices = part.voices || 1;
    return { ...part, events: Math.min(part.events, Math.ceil(part.rate / voices - 1e-6) * voices) };
};

/** A slow pattern starts no note in some of its cycles. Where cycles are rearranged, those that do can follow each other. */
export const everyCycle = (part: Density): number => Math.max(part.rate, part.events);

/** At the same time: "a, b" and stack(a, b). */
export const together = (parts: readonly Density[]): Density => ({
    events: total(parts, 'events'), rate: total(parts, 'rate'),
    voices: total(parts, 'voices'), rhythms: total(parts, 'rhythms'),
    mean: total(parts, 'mean'), sum: total(parts, 'sum'), cycles: allCycles(parts),
});

/** Each for some whole cycles: "<a b>", slowcat(a, b) and arrange([4, a], [8, b]). A part goes on where it left off. */
export function takingTurns(parts: readonly Density[], lengths: readonly number[] = parts.map(() => 1)): Density {
    const passes = parts.reduce((all, { cycles: [length] }, i) => {
        const own = length / divisor(length, lengths[i]);
        return all / divisor(all, own) * own;
    }, 1);
    return {
        events: most(parts, 'events'), rate: parts.length === 1 ? parts[0].rate : Math.max(0, ...parts.map(everyCycle)),
        voices: most(parts, 'voices'), rhythms: most(parts, 'rhythms'), mean: most(parts, 'mean'), sum: most(parts, 'sum'),
        cycles: [lengths.reduce((sum, length) => sum + length, 0) * passes, 1],
    };
}

/** Squeezed into one cycle: "a b@3", fastcat(a, b) and timeCat([1, a], [3, b]). */
export function inOneCycle(parts: readonly Density[], weights: readonly number[] = parts.map(() => 1)): Density {
    const whole = weights.reduce((sum, weight) => sum + weight, 0);
    return {
        events: total(parts, 'events'), rate: Math.max(0, ...parts.map((part, i) => (parts.length === 1 ? part.rate : everyCycle(part)) * whole / weights[i])),
        voices: most(parts, 'voices'), rhythms: most(parts, 'rhythms'),
        mean: parts.reduce((all, part, i) => all + part.mean * weights[i] / whole, 0), sum: total(parts, 'sum'), cycles: allCycles(parts),
    };
}

/** Sped up by one of these factors at a time, or slowed down below 1. Notes may be bunched, so half a cycle can hold all of them. */
export function faster(part: Density, factors: readonly number[]): Density {
    const factor = Math.max(...factors), whole = Math.floor(factor + 1e-9), passes = Math.ceil(factor - 1e-9);
    const extra = settle({ ...part, rate: part.rate * Math.max(0, factor - whole) }).events;
    return settle({
        ...part, events: part.events * whole + extra, rate: part.rate * factor,
        mean: part.mean * passes / factor, sum: part.sum * passes,
        cycles: factors.map(value => multiplyCycles(part.cycles, 1 / value)).reduce(sharedCycles),
    });
}

/**
 * Checks one step, split at its colons: "bd:3" arrives as ["bd", "3"].
 * Returns the numbers it stands for, `true` when it has none, or a sentence that says what to write instead.
 */
export type StepCheck = (parts: readonly string[]) => NumberRange | true | string;

export interface Notation extends Density {
    /** The smallest and largest number in the text; Infinity and -Infinity when it has none. */
    low: number;
    high: number;
}
/** The numbers of an operator such as "*<2 3>". */
type Factor = Notation & { values: readonly number[] };

export const NOTATION_LIMITS = Object.freeze({ depth: 5, factor: 64, events: 128 });

export const tooManyNotes = (events: number) =>
    `This plays up to ${Math.ceil(events)} notes in one bar. A track can have ${NOTATION_LIMITS.events}.`;

/** Plain numbers only. Strudel would also read "1e3" and "0x10" as numbers. */
export const PLAIN_NUMBER = /^-?(?:\d+(?:\.\d{1,4})?|\.\d{1,4})$/;

export class NotationError extends Error {
    constructor(message: string, readonly offset: number) {
        super(message);
    }
}

/** A step of the text, with where it stands. "[bd sd]:<0 1>" stands for four words: bd:0, bd:1, sd:0 and sd:1. */
type Word = { parts: string[]; start: number; end: number };
type Step = Density & { copies: number; weight: number };
type Row = { steps: Step[]; weight: number; rhythm: string };

const factorCheck: StepCheck = ([text, ...rest]) => {
    const value = Number(text);
    return !rest.length && PLAIN_NUMBER.test(text) && value > 0 && value <= NOTATION_LIMITS.factor ? [value, value]
        : `A repeat or time factor must be a number above 0 and up to ${NOTATION_LIMITS.factor}.`;
};
const euclidCheck: StepCheck = ([text, ...rest]) => {
    const value = Number(text);
    return !rest.length && /^-?\d{1,2}$/.test(text) && Math.abs(value) <= NOTATION_LIMITS.factor ? [value, value]
        : `A Euclidean rhythm takes whole numbers up to ${NOTATION_LIMITS.factor}, such as bd(3,8).`;
};

export function readNotation(text: string, check: StepCheck): Notation {
    let i = 0;
    let words: Word[] = [];
    const fail = (message: string, at = i): never => { throw new NotationError(message, at); };
    const unexpected = (at = i) => fail(at < text.length ? `“${text[at]}” is not expected here.` : 'The pattern ends too early.', at);
    const blank = () => { while (text[i] === ' ' || text[i] === '\t') i++; };
    /** Also in between: "1 .. 9999(3,8)" ends with three notes, after working through thousands. */
    const limited = <T extends Density>(part: T, at: number): T => part.events > NOTATION_LIMITS.events ? fail(tooManyNotes(part.events), at) : part;
    /** "_" and "." alone hold a step and mark a beat; "_a" and ".5" are ordinary steps. */
    const alone = (char: string) => text[i] === char && !/[\w~#^.-]/.test(text[i + 1] ?? '');

    function valuesOf(found: readonly Word[], checkWord: StepCheck): NumberRange {
        let low = Infinity, high = -Infinity;
        for (const { parts, start } of found) {
            const result = checkWord(parts);
            if (typeof result === 'string') fail(result, start);
            else if (result !== true) {
                low = Math.min(low, result[0]);
                high = Math.max(high, result[1]);
            }
        }
        return [low, high];
    }

    /** Everything up to the closing bracket. Commas stack rows, bars pick one, and single dots split a row into beats. */
    function rows(depth: number, close: string, separators: string): { rows: Row[]; separator: string } {
        if (depth > NOTATION_LIMITS.depth) fail('Mini-notation groups are nested too deeply.');
        const found: Row[] = [];
        let separator = '';
        for (;;) {
            const steps: Step[] = [];
            const start = i, before = words.length;
            blank();
            while (i < text.length && text[i] !== close && text[i] !== ',' && text[i] !== '|' && !alone('.')) steps.push(readStep(depth));
            if (!steps.length) fail(found.length ? 'Expected a pattern after the separator.' : 'Use ~ for a rest rather than an empty pattern.');
            // "[c3 e3, g3 b3]" is one rhythm of two-note chords: the rows are equal apart from their words.
            let rhythm = '', cursor = start;
            for (const word of words.slice(before)) {
                if (word.start < cursor) continue;
                rhythm += text.slice(cursor, word.start) + 'x';
                cursor = word.end;
            }
            rhythm = (rhythm + text.slice(cursor, i)).replace(/\s+/g, ' ').trim();
            found.push({ steps, weight: steps.reduce((sum, step) => sum + step.weight, 0), rhythm });
            if (i >= text.length || text[i] === close) break;
            if (!separators.includes(text[i]) || separator && separator !== text[i]) {
                fail(separator ? 'Use one kind of separator per group: commas, bars or dots.' : `“${text[i]}” does not work inside ${close === '>' ? '< >' : '{ }'}.`);
            }
            separator = text[i++];
        }
        if (close && text[i++] !== close) fail(`Expected “${close}” in mini-notation.`, i - 1);
        return { rows: found, separator };
    }

    const oneRow = ({ steps }: Row) => inOneCycle(
        steps.map(step => ({ ...step, events: step.events * step.copies, rate: step.rate * step.copies, sum: step.sum * step.copies })),
        steps.map(step => step.weight));

    function stacked(parts: Density[], found: Row[]): Density {
        const rhythms = new Map(found.map((row, at) => [row.rhythm, parts[at].rhythms]));
        return { ...together(parts), rhythms: [...rhythms.values()].reduce((sum, count) => sum + count, 0) };
    }

    /** [a b], or the whole text. */
    function sequence(depth: number, close: string): Density {
        const { rows: found, separator } = rows(depth, close, ',|.');
        const parts = found.map(oneRow);
        return separator === ',' ? stacked(parts, found)
            : separator === '|' ? { ...takingTurns(parts), cycles: allCycles(parts) }
                : inOneCycle(parts);
    }

    /** <a b>: one step per cycle. */
    function alternation(depth: number): Density {
        const found = rows(depth, '>', ',').rows;
        return stacked(found.map(row => {
            const lengths = row.steps.map(step => step.weight / step.copies);
            const turns = takingTurns(row.steps.map((step, at) => faster(step, [1 / lengths[at]])));
            const cycles = multiplyCycles(allCycles(row.steps), row.weight);
            // A step of one and a half cycles moves the others off the bar line, where they can meet.
            return lengths.every(Number.isInteger) ? { ...turns, cycles } : settle({ ...turns, cycles, events: total(row.steps, 'events') });
        }), found);
    }

    /** {a b c}%4: four steps per cycle. */
    function polymeter(depth: number): Density {
        const found = rows(depth, '}', ',').rows;
        let paces: readonly number[] = [found[0].weight], cycles = ONE_CYCLE;
        if (text[i] === '%') {
            i++;
            ({ values: paces, cycles } = numbers(depth, factorCheck));
        }
        const all = stacked(found.map(row => faster(oneRow(row), paces.map(pace => pace / row.weight))), found);
        return { ...all, cycles: sharedCycles(all.cycles, cycles) };
    }

    /** One word, or a group in brackets. */
    function amount(depth: number): Density {
        blank();
        const start = i, head = text[i];
        if (head === '[' || head === '<' || head === '{') {
            i++;
            return limited(head === '[' ? sequence(depth + 1, ']') : head === '<' ? alternation(depth + 1) : polymeter(depth + 1), start);
        }
        const word = /^[\w~#^.-]+/.exec(text.slice(i))?.[0];
        if (!word) return unexpected();
        i += word.length;
        if (word === '~' || word === '-') return SILENT;
        words.push({ parts: [word], start, end: i });
        const size = PLAIN_NUMBER.test(word) ? Math.abs(Number(word)) : 1;
        return { ...ONE_NOTE, mean: size, sum: size };
    }

    /** The numbers of an operator. They are not steps of the pattern itself. */
    function numbers(depth: number, checkWord: StepCheck, read: (depth: number) => Density = amount): Factor {
        const outer = words, start = i;
        words = [];
        const part = read(depth);
        const [low, high] = valuesOf(words, checkWord);
        if (low > high) fail('Expected a number.', start);
        const values = [...new Set(words.map(({ parts }) => Number(parts[0])))];
        words = outer;
        return { ...part, low, high, values };
    }

    /** The number after "!", "@" and "?". It has to stop at a blank or a bracket: Strudel reads "?-0" and "!2e3" as numbers too. */
    function plainNumber(): string {
        const number = /^(?:(?:0|[1-9]\d*)(?:\.\d+)?)?/.exec(text.slice(i))![0];
        i += number.length;
        if (/[\w.-]/.test(text[i] ?? '')) unexpected();
        return number;
    }

    /** A step with everything that belongs to it: *2 /2 !3 @2 ? (3,8) :1 or a range such as "0 .. 7". */
    function readStep(depth: number): Step {
        const first = words.length;
        let part = amount(depth), copies = 1, weight = 1;
        // Strudel allows a blank after "a*2", but only "!" and "@" may follow one after "a!2", "a?" and "a(3,8)".
        let closed = false;
        for (;;) {
            const end = i;
            blank();
            const at = i, char = text[i];
            if (closed && at > end && char !== '!' && char !== '@' && !alone('_')) break;
            if (char === '*' || char === '/') {
                i++;
                const factor = numbers(depth, factorCheck);
                // Every new factor within the cycle can show the same bunch of notes again.
                part = { ...part, events: part.events * Math.max(1, factor.events) };
                part = faster(part, char === '*' ? factor.values : factor.values.map(value => 1 / value));
                part = { ...part, cycles: sharedCycles(part.cycles, factor.cycles) };
                closed = false;
            } else if (char === '!' || char === '@') {
                i++;
                const value = Number(plainNumber() || 2);
                if (value > NOTATION_LIMITS.factor || (char === '!' ? value < 1 || !Number.isInteger(value) : value <= 0)) {
                    fail(`Expected ${char === '!' ? 'a whole number' : 'a number'} up to ${NOTATION_LIMITS.factor} after “${char}”.`, at);
                }
                if (char === '!') weight = copies += value - 1;
                else weight += value - 1;
                closed = true;
            } else if (alone('_')) {
                i++;
                weight++;
                closed = true;
            } else if (char === '?') {
                i++;
                if (Number(plainNumber()) > 1) fail('A chance after “?” goes from 0 to 1.', at);
                closed = true;
            } else if (char === '(') {
                const euclid: Factor[] = [];
                do {
                    i++;
                    euclid.push(numbers(depth, euclidCheck, readStep));
                } while (text[i] === ',' && euclid.length < 3);
                const [pulses, steps] = euclid;
                if (!steps || text[i++] !== ')') fail('Write a Euclidean rhythm as bd(3,8) or bd(3,8,2).', at);
                if (steps.low < 1 || Math.max(-pulses.low, pulses.high) > steps.low) fail('A Euclidean rhythm needs at least as many steps as hits.', at);
                // A negative number means all the other steps: bd(-3,8) has five hits.
                const hits = Math.max(pulses.high, pulses.low < 0 ? steps.high : 0);
                part = settle({
                    events: hits * part.voices * Math.max(1, pulses.events, steps.events), rate: steps.high * part.voices,
                    voices: part.voices, rhythms: 1, mean: part.sum, sum: part.sum * hits, cycles: euclid.reduce((all, { cycles }) => sharedCycles(all, cycles), part.cycles),
                });
                closed = true;
            } else if (char === ':') {
                i++;
                const middle = words.length;
                const tail = amount(depth);
                const left = words.slice(first, middle), right = words.splice(middle);
                if (left.length * right.length > 512) fail('This stands for too many different sounds.', at);
                if (right.some(({ parts }) => parts.length > 1)) fail('Write one value after each colon, such as bd:3.', at);
                words.splice(first, Infinity, ...left.flatMap(word => right.map(({ parts }) => ({ ...word, parts: [...word.parts, ...parts] }))));
                part = { ...part, events: part.events * Math.max(1, tail.voices), rate: part.rate * Math.max(1, tail.voices),
                    voices: part.voices * Math.max(1, tail.voices), cycles: sharedCycles(part.cycles, tail.cycles) };
                closed = false;
            } else if (text.startsWith('..', i)) {
                i += 2;
                const until = amount(depth);
                const ends = words.slice(first);
                if (!ends.length || ends.some(({ parts }) => parts.length > 1 || !PLAIN_NUMBER.test(parts[0]))) fail('A range needs two numbers, such as 0 .. 7.', at);
                const [low, high] = valuesOf(ends, ([word]) => [Number(word), Number(word)]);
                const count = (Math.floor(high - low) + 1) * Math.max(1, until.events), size = Math.max(-low, high);
                part = { ...faster(part, [count]), mean: size * part.voices, sum: size * part.events * count, cycles: sharedCycles(part.cycles, until.cycles) };
                closed = false;
            } else break;
            limited(part, at);
        }
        return { ...part, copies, weight };
    }

    const density = limited(sequence(0, ''), 0);
    if (i < text.length) unexpected();
    const [low, high] = valuesOf(words, check);
    return { ...density, low, high };
}
