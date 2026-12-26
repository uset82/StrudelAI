import { parseExpressionAt, type CallExpression, type Expression, type SpreadElement } from 'acorn';
import { UNSAFE_CODE_PATTERN } from './codeSandbox';
import { parseGardenEventPatch, serializeGardenEventPatch, type GardenEventPatch } from './gardenEventPatch';
import { noSoundCalled } from './soundNames';
import {
    everyCycle, faster, inOneCycle, multiplyCycles, NOTATION_LIMITS, NotationError, ONE_NOTE, PLAIN_NUMBER, readNotation, settle,
    sharedCycles, SILENT, takingTurns, together, tooManyNotes, type Density, type StepCheck,
} from './strudelNotation';
import {
    ARITHMETIC, GROUPS, HARMONY_FUNCTIONS, isChordSymbol, isOwnSound, isPlayableSound, isScaleName, PATTERN_FUNCTIONS, refusalFor, SIGNALS,
    SIZED_SIGNALS, SOUND_CONTROLS, SOURCES, STUDIO_FUNCTION_NAMES, TIMED_GROUPS, VALUE_FUNCTIONS,
    type ArgSpec, type ControlSpec, type FunctionSpec, type NumberRange,
} from './strudelVocabulary';

/**
 * Checks Strudel code that an assistant wrote, by reading it. It is never run.
 *
 * The code is parsed as JavaScript, and every name, number and text pattern in it has to be one that
 * `strudelVocabulary.ts` knows. What comes out is a tree of plain data, and the studio builds the music from that tree.
 */
export const STUDIO_DRAFT_LIMITS = Object.freeze({
    sourceLength: 4096,
    literalLength: 512,
    depth: 7,
    nodes: 128,
    children: 8,
    cycleEvents: NOTATION_LIMITS.events,
    rhythmFactor: NOTATION_LIMITS.factor,
    /** gain, velocity and postgain multiply. */
    loudness: 3,
    /** Patterns that Strudel asks about each moment. Every function is one, and .sometimes(…) asks everything before it twice. */
    work: 512,
});

export type StudioNumber = { type: 'number'; value: number; code: string };
export type StudioText = { type: 'text'; text: string };
export type StudioCall = { name: string; args: StudioValue[] };
export type StudioStart =
    | { type: 'call'; name: string; args: StudioValue[] }
    /** A word without brackets: `silence`, `sine`. */
    | { type: 'name'; name: string }
    | StudioText
    /** The x of an enclosing `x => x.rev()`, counted from the outside. */
    | { type: 'input'; index: number; name: string };
export type StudioDraftPattern = {
    type: 'pattern';
    start: StudioStart;
    calls: Array<StudioCall | { name: 'withValue'; garden: GardenEventPatch }>;
};
/** One checked value. Strudel gets exactly this. */
export type StudioValue =
    | StudioNumber
    | StudioText
    | StudioDraftPattern
    | { type: 'change'; index: number; name: string; body: StudioDraftPattern }
    | { type: 'timed'; length: StudioNumber; item: StudioValue };

export type StudioDraftDiagnostic = { line: number; column: number; message: string };
/** What the music can reach. Worked out from the code, so these are upper limits. */
export interface StudioDraftReach {
    /** Uneven times such as fast(4/3) or late(1/8) can bunch notes, so that a bar has a few more than this. */
    notesPerBar: number;
    /** gain × velocity × postgain */
    loudness: number;
    /** After how many bars the notes start over. */
    bars: number;
    /** The names in s(…). */
    sounds: readonly string[];
}
export type StudioDraftValidation =
    | { ok: true; code: string; pattern: StudioDraftPattern; reach: StudioDraftReach }
    | { ok: false; diagnostics: StudioDraftDiagnostic[] };

export type StudioArgument<T> = number | T | ((pattern: T) => T) | readonly [number, T];
/** How a checked draft becomes a pattern. `strudelDraftRuntime.ts` does this with Strudel. */
export interface StudioDraftRuntime<T> {
    text: (mini: string) => T;
    /** `sine` and `silence`, or a call such as `s(...)` and `stack(...)`. */
    start: (name: string, args?: readonly StudioArgument<T>[]) => T;
    call: (pattern: T, name: string, args: readonly StudioArgument<T>[]) => T;
    garden: (pattern: T, patch: GardenEventPatch) => T;
}

class DraftError extends Error {
    constructor(message: string, readonly offset: number) {
        super(message);
    }
}
function fail(message: string, offset: number): never {
    throw new DraftError(message, offset);
}

// ---- What a pattern can reach ----

interface Reach extends Density {
    /** Something to play. If not: numbers, notes or words for a control. */
    sound: boolean;
    /** The numbers a value runs through. For a sound, those of its `n`. */
    low: number;
    high: number;
    whole: boolean;
    gain: number;
    velocity: number;
    postgain: number;
    /** Some notes have no gain yet. They play at 0.8, and .mul(gain(2)) gives them a gain of 2. */
    unset: boolean;
    /** The MIDI notes, where they are known. */
    pitch?: NumberRange;
    /** What every note is known to have, such as "note" or "chord". A rest has everything. */
    has: ReadonlySet<string> | undefined;
    /** What a later call still has to settle. */
    open: ReadonlyArray<{ until: ReadonlySet<string>; message: string; at: number }>;
    /** Inside a change: its notes start at other times than before, so they can add to those that stay. */
    moved: boolean;
    /** How many patterns Strudel asks about each moment. */
    work: number;
}
type Loudness = 'gain' | 'velocity' | 'postgain';
const LOUDNESS: readonly string[] = ['gain', 'velocity', 'postgain'] satisfies Loudness[];
const DEFAULT_GAIN = 0.8;
const loudnessOf = (reach: Reach) => reach.gain * reach.velocity * reach.postgain;

const value = (density: Density, low = Infinity, high = -Infinity, whole = true): Reach => ({
    ...density, sound: false, low, high, whole, gain: density.voices ? DEFAULT_GAIN : 0, velocity: 1, postgain: 1, unset: density.voices > 0,
    has: new Set(), open: [], moved: false, work: 1,
});
/** The numbers a calculation can give. */
function between(reach: Reach, [low, high]: NumberRange, whole: boolean): Reach {
    const mean = Math.max(-low, high) * reach.voices;
    return { ...reach, low, high, whole, mean, sum: mean * Math.max(1, reach.events) };
}
const number = (amount: number) => ({ ...between(value(ONE_NOTE), [amount, amount], Number.isInteger(amount)), work: 0 });
/** A signal has a value at any time and starts nothing by itself. */
const signal = (range: NumberRange) => between(value({ ...ONE_NOTE, events: 0, rate: 0 }), range, false);
const isMoving = (reach: Density) => reach.voices > 0 && reach.events === 0;

function merged(parts: readonly Reach[], density: Density): Reach {
    const most = (key: Loudness) => Math.max(...parts.map(part => part[key]));
    return {
        ...density,
        sound: parts.some(part => part.sound),
        low: Math.min(...parts.map(part => part.low)), high: Math.max(...parts.map(part => part.high)),
        whole: parts.every(part => part.whole),
        gain: most('gain'), velocity: most('velocity'), postgain: most('postgain'), unset: parts.some(part => part.unset),
        pitch: parts.every(part => part.pitch) ? [Math.min(...parts.map(part => part.pitch![0])), Math.max(...parts.map(part => part.pitch![1]))] : undefined,
        has: parts.map(part => part.has).reduce((all, has) => all && has ? new Set([...all].filter(name => has.has(name))) : all ?? has),
        open: parts.flatMap(part => part.open),
        moved: parts.some(part => part.moved),
        work: parts.reduce((sum, part) => sum + part.work, 0),
    };
}

/** Several values at once double the notes: `.add(note("0,7"))`. The pattern keeps its rhythm. */
const chorded = (reach: Reach, { voices }: Density): Reach => voices > 1
    ? { ...reach, events: reach.events * voices, rate: reach.rate * voices, voices: reach.voices * voices, mean: reach.mean * voices, sum: reach.sum * voices } : reach;
const alongside = (reach: Reach, arg: Density): Reach => ({ ...reach, cycles: sharedCycles(reach.cycles, arg.cycles) });
/** Patterns that play one after the other: Strudel only asks the one whose turn it is. */
const inTurn = (parts: readonly Reach[], density: Density): Reach => ({ ...merged(parts, density), work: Math.max(...parts.map(part => part.work)) });

/** Every result of a calculation that is straight-line in each of its numbers lies between its corners. */
function corners(ranges: ReadonlyArray<{ low: number; high: number }>, result: (...numbers: number[]) => number): NumberRange {
    const all = ranges.reduce<number[][]>((found, { low, high }) => found.flatMap(numbers => [[...numbers, low], [...numbers, high]]), [[]])
        .map(numbers => result(...numbers));
    return [Math.min(...all), Math.max(...all)];
}

// ---- What an argument may hold ----

interface Words {
    /** One step of a text pattern. */
    check: StepCheck;
    /** The same, while calls can still change the number: "0 7".add(60). */
    loose?: StepCheck;
    /** Where numbers have to end up. */
    range?: NumberRange;
    whole?: true;
    /** Signals only work here after .segment(8). */
    still?: true;
    /** What to write instead. */
    hint: string;
}

const within = (low: number, high: number, [min, max]: NumberRange) => low >= min - 1e-9 && high <= max + 1e-9;
const NOTE = /^([a-gA-G])([#bsf]{0,2})(-1|[0-8])?$/;
const SEMITONES: Readonly<Record<string, number>> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11, '#': 1, s: 1 };
function noteNumber(text: string): number | undefined {
    const [, letter, accidentals, octave = '3'] = NOTE.exec(text) ?? [];
    if (!letter) return undefined;
    return [...accidentals].reduce((sum, sign) => sum + (SEMITONES[sign] === 1 ? 1 : -1), SEMITONES[letter.toLowerCase()] + (Number(octave) + 1) * 12);
}
/** Any number or note. What it is for is checked after the calls that follow. */
const anyNumber: StepCheck = ([text, ...rest]) => {
    const amount = PLAIN_NUMBER.test(text) ? Number(text) : noteNumber(text);
    return !rest.length && amount !== undefined ? [amount, amount] : 'Use plain numbers or note names here.';
};

function numbersFor(name: string, range: NumberRange, whole?: true, still?: true): Words {
    const hint = `${name} takes ${whole ? 'whole numbers' : 'numbers'} from ${range[0]} to ${range[1]}.`;
    return {
        range, whole, still, hint, loose: anyNumber,
        check: ([text, ...rest]) => {
            const amount = Number(text);
            return !rest.length && PLAIN_NUMBER.test(text) && within(amount, amount, range) && (!whole || Number.isInteger(amount)) ? [amount, amount] : hint;
        },
    };
}
function oneOf(name: string, words: readonly string[]): Words {
    const hint = `${name} takes one of these words: ${words.join(', ')}.`;
    return { hint, check: ([text, ...rest]) => !rest.length && words.includes(text) || hint };
}

function wordsForControl(name: string, { range, whole, words, then = [] }: ControlSpec): Words {
    const numbers = range && numbersFor(name, range, whole);
    const choice = words && oneOf(name, words);
    const hint = numbers && choice ? `${numbers.hint.slice(0, -1)}, or one of these words: ${words.join(', ')}.` : (numbers ?? choice)!.hint;
    return {
        ...numbers, hint,
        check: ([first, ...rest]) => {
            if (rest.length > then.length) return then.length ? `${name} takes ${then.length + 1} values at most: ${[name, ...then].join(':')}.` : hint;
            for (const [i, text] of rest.entries()) {
                const checked = wordsForControl(then[i], SOUND_CONTROLS.get(then[i])!).check([text]);
                if (typeof checked === 'string') return checked;
            }
            const checked = numbers?.check([first]);
            return typeof checked === 'object' ? checked : choice?.check([first]) === true || hint;
        },
    };
}

const DEGREES: NumberRange = [-64, 64], SAMPLE_NUMBERS: NumberRange = [0, 31];
const soundWords: Words = {
    hint: 'Write sounds as text, such as s("bd ~ sd ~").',
    check: ([name, index = '0', extra]) => {
        if (extra !== undefined || !/^\d{1,2}$/.test(index) || Number(index) > SAMPLE_NUMBERS[1]) return 'Write a sound as its name, or as name:number with a number from 0 to 31.';
        return isOwnSound(name) || isPlayableSound(name, Number(index)) || (isPlayableSound(name) ? `“${name}” has no recording number ${index}.` : noSoundCalled(name));
    },
};
const noteWords: Words = {
    hint: 'Use a note name such as c#4 or eb3, or a MIDI number from 0 to 127.', range: [0, 127], loose: anyNumber,
    check: parts => {
        const amount = anyNumber(parts);
        return typeof amount === 'object' && within(amount[0], amount[1], [0, 127]) ? amount : noteWords.hint;
    },
};
const SOURCE_WORDS: Readonly<Record<string, Words>> = {
    s: soundWords, sound: soundWords, note: noteWords,
    n: numbersFor('n', DEGREES, true),
    freq: numbersFor('freq', [20, 20000]),
    chord: {
        hint: 'Write chords as text, such as chord("<C^7 Am7 Dm7 G7>").',
        check: ([text, ...rest]) => !rest.length && isChordSymbol(text) || `“${text}” is not a chord the studio knows. Write C, Am, Dm7, G7, F^7 or Bb.`,
    },
};
const degreeWords = numbersFor('A scale', DEGREES, true);
const scaleWords: Words = {
    hint: 'Write a scale as text, such as "C:minor" or "F#3:major:pentatonic".',
    check: parts => {
        const root = noteNumber(parts[0]);
        return root !== undefined && isScaleName(parts) ? [root, root] : `“${parts.join(':')}” is not a scale the studio knows. Write it like C:minor, D:dorian or F#3:major:pentatonic.`;
    },
};
const stepWords: Words = {
    hint: 'Write the steps as text, such as "x ~ x x" or "1 0 1 1".', still: true,
    check: ([text, ...rest]) => !rest.length && /^[xXt10]$/.test(text) || stepWords.hint,
};

function wordsForArgument(name: string, spec: Exclude<ArgSpec, { kind: 'change' }>): Words {
    switch (spec.kind) {
        case 'number': return numbersFor(name, spec.range, spec.whole, spec.moving ? undefined : true);
        case 'constant': return numbersFor(name, spec.range, undefined, true);
        case 'words': return oneOf(name, spec.words);
        case 'steps': return stepWords;
        case 'scale': return scaleWords;
        case 'chord': return SOURCE_WORDS.chord;
        case 'notes': return noteWords;
    }
}

/** What arithmetic can do to a sound: `.add(note(12))`, `.mul(gain(.5))`. */
const AMOUNTS: Readonly<Record<string, Readonly<Record<string, NumberRange>>>> = {
    add: { note: [-127, 127], n: DEGREES, speed: [-4, 4], pan: [-1, 1] },
    sub: { note: [-127, 127], n: DEGREES, speed: [-4, 4], pan: [-1, 1] },
    mul: { gain: [0, 2], velocity: [0, 2], postgain: [0, 2], speed: [-4, 4], n: [-8, 8] },
};
/** .add(note("<f1 db2>")): notes as amounts, to move steps such as note("0 7 12") to a key. */
const noteAmounts: Words = {
    hint: 'Use a note name such as f1, or a number of semitones from -127 to 127.', loose: anyNumber,
    check: parts => {
        const amount = anyNumber(parts);
        return typeof amount === 'object' && within(amount[0], amount[1], [-127, 127]) ? amount : noteAmounts.hint;
    },
};
/** Moved by semitones, notes can leave their scale, and Strudel plays nothing when it then has to find them there. */
const offScale = (has: ReadonlySet<string>) => [...has].filter(what => what !== 'scale');
const own = <T>(record: Readonly<Record<string, T>>, name: string): T | undefined =>
    Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined;

const functionsWith = (...growths: readonly string[]) => [...PATTERN_FUNCTIONS].filter(([, { growth = 'same' }]) => growths.includes(growth)).map(([name]) => name);
/** Their values say which moment of the pattern plays. */
const JUMPING = new Set(['early', 'late', 'pressBy', 'swing', 'swingBy', 'zoom', 'off', 'iter', 'iterBack', 'repeatCycles', 'shuffle',
    ...functionsWith('slower', 'squeezed', 'gathers', 'copies', 'inside', 'outside')]);
const NEW_RHYTHM = new Set(functionsWith('grid', 'steps'));
/** What brings notes from other moments. */
const MOVING = new Set([...JUMPING, ...functionsWith('faster', 'grid', 'steps', 'pick')]);
/** A chord symbol becomes at most five notes in Strudel's chord dictionaries. */
const CHORD_NOTES = 5;
const INPUT_NAMES = ['x', 'y', 'z'];
const known = new Set(STUDIO_FUNCTION_NAMES);
const isOneOf = (names: readonly string[], name: string) => names.includes(name);

// ---- Reading ----

type Argument = Expression | SpreadElement;
type Found = { pattern: StudioDraftPattern; reach: Reach };
/** The patterns that enclosing changes work on: x, then y, then z. */
type Scope = ReadonlyArray<{ name: string; reach: Reach }>;
/** `words` when the pattern is a value for a control, `amounts` for the right side of `.add(note(12))`, neither for a sound. */
interface Context { words?: Words; amounts?: Readonly<Record<string, NumberRange>>; scope: Scope; depth: number }

/** Strings, comments and brackets, before the JavaScript parser sees them. Returns where the draft begins. */
function checkCharacters(source: string): number {
    if (source.length > STUDIO_DRAFT_LIMITS.sourceLength) fail(`A Studio draft can contain at most ${STUDIO_DRAFT_LIMITS.sourceLength} characters.`, STUDIO_DRAFT_LIMITS.sourceLength);
    let depth = 0, first = -1;
    for (let i = 0; i < source.length; i++) {
        const char = source[i];
        if (source.startsWith('//', i)) {
            const end = source.indexOf('\n', i);
            i = end < 0 ? source.length : end;
        } else if (source.startsWith('/*', i)) {
            const end = source.indexOf('*/', i + 2);
            if (end < 0) fail('Unclosed comment.', i);
            i = end + 1;
        } else if (!/\s/.test(char)) {
            if (first < 0) {
                first = i;
                if (source.startsWith('expr:', i)) {
                    i += 4;
                    first = -1;
                    continue;
                }
            }
            if (char === '"' || char === "'") {
                const text = /^[^"'\\\r\n]*/.exec(source.slice(i + 1))![0];
                const end = i + 1 + text.length;
                if (text.length > STUDIO_DRAFT_LIMITS.literalLength) fail('Pattern text is too long.', i);
                if (end >= source.length || /[\r\n]/.test(source[end])) fail('Unclosed pattern string.', i);
                if (source[end] !== char) fail('Use plain, single-line mini-notation without escapes.', end);
                i = end;
            } else if (!/[!-~]/.test(char) || char === '`') fail(`“${char}” is not expected here.`, i);
            else if ('([{'.includes(char) && ++depth > 40) fail('Track groups are nested too deeply.', i);
            else if (')]}'.includes(char)) depth--;
        }
    }
    if (first < 0) fail('Enter one track expression, or use silence.', source.length);
    return first;
}

class DraftReader {
    private nodes = 0;
    /** The work of the values in the current call. */
    private values = 0;
    readonly sounds = new Set<string>();

    constructor(private readonly source: string) {}

    read(): Found {
        const begin = checkCharacters(this.source);
        let root: Expression;
        try {
            root = parseExpressionAt(this.source, begin, { ecmaVersion: 'latest' });
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            const at = (error as SyntaxError & { pos?: number }).pos ?? begin;
            return fail(at >= this.source.length ? 'The draft ends too early. Check its brackets.'
                : `“${this.source[at]}” is not expected here. Check the brackets and commas.`, at);
        }
        const rest = this.source.slice(root.end).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, comment => ' '.repeat(comment.length));
        const extra = /^\s*;?\s*/.exec(rest)![0].length;
        if (extra < rest.length || root.type === 'SequenceExpression') {
            fail('A Studio draft must contain just one track expression.', root.type === 'SequenceExpression' ? root.expressions[1].start : root.end + extra);
        }
        const found = this.chain(root, { scope: [], depth: 0 });
        const [open] = found.reach.open;
        if (open) fail(open.message, open.at);
        return found;
    }

    private count(at: number, amount = 1) {
        this.nodes += amount;
        if (this.nodes > STUDIO_DRAFT_LIMITS.nodes) fail('This draft has too many operations.', at);
    }

    /** 0.5, -12.14, 4/3 or 3/16: a number that stays the same. */
    private constant(node: Argument): StudioNumber | null {
        if (node.type === 'Literal' && typeof node.value === 'number') {
            if (!/^(?:(?:0|[1-9]\d*)(?:\.\d{1,4})?|\.\d{1,4})$/.test(node.raw ?? '')) fail('Use plain numbers with at most four decimal places.', node.start);
            return { type: 'number', value: node.value, code: String(node.value) };
        }
        if (node.type === 'UnaryExpression' && node.operator === '-') {
            const part = this.constant(node.argument);
            return part && { type: 'number', value: 0 - part.value, code: /[-+*/]/.test(part.code) ? `-(${part.code})` : `-${part.code}` };
        }
        if (node.type === 'BinaryExpression' && node.left.type !== 'PrivateIdentifier' && /^[-+*/]$/.test(node.operator)) {
            const left = this.constant(node.left), right = this.constant(node.right);
            if (!left || !right) return null;
            this.count(node.start);
            const [a, b] = [left, right].map(({ code }) => /[-+*/]/.test(code) ? `(${code})` : code);
            const result = node.operator === '+' ? left.value + right.value : node.operator === '-' ? left.value - right.value
                : node.operator === '*' ? left.value * right.value : left.value / right.value;
            if (!Number.isFinite(result)) fail('This calculation has no result.', node.start);
            return { type: 'number', value: result, code: `${a}${node.operator}${b}` };
        }
        return null;
    }

    /** "bd sd" or m("bd sd"), with the place of its first character. */
    private text(node: Argument): { text: string; at: number } | null {
        if (node.type === 'Literal' && typeof node.value === 'string') return { text: node.value, at: node.start + 1 };
        if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || !/^(?:m|mini)$/.test(node.callee.name)) return null;
        const [only] = node.arguments;
        if (node.arguments.length !== 1 || only.type !== 'Literal' || typeof only.value !== 'string') return fail('Write one text inside m("…").', node.start);
        return { text: only.value, at: only.start + 1 };
    }

    private notation({ text, at }: { text: string; at: number }, check: StepCheck): Reach {
        let whole = true;
        try {
            const read = readNotation(text, parts => {
                const checked = check(parts);
                if (check === soundWords.check) this.sounds.add(parts[0]);
                if (typeof checked === 'object' && !Number.isInteger(checked[0])) whole = false;
                return checked;
            });
            return value(read, read.low, read.high, whole);
        } catch (error) {
            if (error instanceof NotationError) return fail(error.message, at + error.offset);
            throw error;
        }
    }

    /** The value of a control or function: a number, a text pattern, or a signal such as sine.range(200, 800). */
    private argument(...read: Parameters<DraftReader['readArgument']>): { value: StudioValue; reach: Reach } {
        const found = this.readArgument(...read);
        this.values += found.reach.work;
        return found;
    }

    private readArgument(node: Argument, words: Words, scope: Scope, depth: number): { value: StudioValue; reach: Reach } {
        const constant = this.constant(node);
        if (constant) {
            if (!words.range || !within(constant.value, constant.value, words.range) || words.whole && !Number.isInteger(constant.value)) fail(words.hint, node.start);
            return { value: constant, reach: number(constant.value) };
        }
        const text = this.text(node);
        if (text) {
            // "C4 minor pentatonic" is one scale, although spaces separate steps in a text pattern.
            const scale = words === scaleWords && text.text.trim().split(/\s+/);
            const tidy = scale && scale.length > 1 && isScaleName(scale) ? { ...text, text: scale.join(':') } : text;
            return { value: { type: 'text', text: tidy.text }, reach: this.notation(tidy, words.check) };
        }
        const { pattern, reach } = this.chain(node, { words, scope, depth: depth + 1 });
        if (words.range && (!(reach.low <= reach.high) && reach.voices > 0 || !within(reach.low, reach.high, words.range) || words.whole && !reach.whole)) fail(words.hint, node.start);
        if (words.still && isMoving(reach)) fail(`${words.hint} A signal needs .segment(8) here.`, node.start);
        return { value: pattern, reach };
    }

    /** s("bd").fast(2).gain(.5): a start, and one call after the other. */
    private chain(node: Argument, context: Context): Found {
        if (context.depth > STUDIO_DRAFT_LIMITS.depth) fail('Track groups are nested too deeply.', node.start);
        const calls: Array<{ name: string; node: CallExpression; at: number }> = [];
        let head = node;
        while (head.type === 'CallExpression' && head.callee.type === 'MemberExpression') {
            const { object, property, computed } = head.callee;
            if (computed || property.type !== 'Identifier' || object.type === 'Super') return fail('Write each call as .name(…).', property.start);
            calls.unshift({ name: property.name, node: head, at: property.start });
            head = object;
        }
        if (head.type === 'MemberExpression') fail('Write each call with its brackets, such as .rev().', head.property.start);
        this.count(head.start);
        // The calls that follow can still move the numbers of the text into range.
        const words = context.words && (calls.length ? { ...context.words, check: context.words.loose ?? context.words.check, range: undefined, whole: undefined } : context.words);
        const start = this.start(head, calls, { ...context, words });
        let { reach } = start;
        const pattern: StudioDraftPattern = { type: 'pattern', start: start.start, calls: [] };
        for (const { name, node: call, at } of calls) {
            this.count(at);
            if (name === 'withValue' && reach.sound) {
                const edit = '.' + this.source.slice(at, call.end);
                const garden = parseGardenEventPatch(edit);
                if (!garden || garden.length !== edit.length) return fail('Use a recognized Garden sound edit.', at);
                pattern.calls.push({ name, garden: garden.patch });
                continue;
            }
            const next = this.apply(name, call.arguments, at, reach, context);
            pattern.calls.push({ name, args: next.args });
            reach = next.reach;
        }
        if (!context.words && !context.amounts && !reach.sound) fail('This makes no sound by itself. Start with s(…), note(…) or n(…).', head.start);
        return { pattern, reach };
    }

    private start(head: Argument, calls: ReadonlyArray<{ name: string; node: CallExpression }>, context: Context): { start: StudioStart; reach: Reach } {
        const { words, amounts, scope, depth } = context;
        /** m("0 2 4").scale("C:minor").note(): the calls tell what the words are for. */
        const converter = calls.find(call => !call.node.arguments.length && isOneOf(SOURCES, call.name))?.name;
        const isValue = Boolean(words || amounts || converter);
        const text = this.text(head);
        if (text) {
            const allowed = calls.some(call => call.name === 'scale') ? degreeWords : words ?? (converter ? SOURCE_WORDS[converter] : undefined);
            if (!allowed) return fail(amounts ? this.amountHint(amounts) : 'A text makes no sound by itself. Write s("…"), note("…") or n("…").', head.start);
            return { start: { type: 'text', text: text.text }, reach: this.notation(text, allowed.loose ?? allowed.check) };
        }
        if (head.type === 'Identifier') {
            const index = scope.map(({ name }) => name).lastIndexOf(head.name);
            if (index >= 0) return { start: { type: 'input', index, name: head.name }, reach: { ...scope[index].reach, moved: false } };
            const start = { type: 'name', name: head.name } as const;
            if (head.name === 'silence') return { start, reach: { ...value(SILENT), sound: !isValue, has: undefined } };
            const range = SIGNALS.get(head.name);
            if (range && isValue) return { start, reach: signal(range) };
            return fail(range ? `“${head.name}” is a signal. Use it inside a control, such as gain(${head.name}), or write s("${head.name}").`
                : known.has(head.name) ? `Write “${head.name}” with its brackets.` : refusalFor(head.name), head.start);
        }
        if (head.type !== 'CallExpression' || head.callee.type !== 'Identifier') {
            return fail(words ? words.hint : amounts ? this.amountHint(amounts) : 'Use s(), note(), n(), stack(), slowcat() or silence.', head.start);
        }
        const { name } = head.callee, args = head.arguments;
        const start = (values: StudioValue[], reach: Reach) => ({ start: { type: 'call', name: name === 'sound' ? 's' : name, args: values } as const, reach });
        if (isOneOf(GROUPS, name) || isOneOf(TIMED_GROUPS, name)) {
            if (amounts) fail(this.amountHint(amounts), head.start);
            const group = this.group(name, args, head.start, context);
            return start(group.args, group.reach);
        }
        if (amounts) {
            const range = own(amounts, name);
            if (!range) return fail(this.amountHint(amounts), head.start);
            const amount = this.argument(this.only(args, name, head.start), { ...numbersFor(name, range), ...(name === 'note' ? noteAmounts : {}) }, scope, depth);
            return start([amount.value], amount.reach);
        }
        if (isOneOf(SIZED_SIGNALS, name) && isValue) {
            const size = this.argument(this.only(args, name, head.start), numbersFor(name, [1, 128], true, true), scope, depth);
            const range = [0, size.reach.high - 1] as const;
            const steps = settle({ ...ONE_NOTE, events: size.reach.high * Math.max(1, size.reach.events), rate: size.reach.high, cycles: size.reach.cycles });
            return start([size.value], name === 'run' ? between(value(steps), range, true) : { ...signal(range), whole: true });
        }
        if (isOneOf(SOURCES, name) && !words) {
            const source = this.source_(name, this.only(args, name, head.start), scope, depth);
            return start([source.value], { ...source.reach, sound: true, low: source.numbers[0], high: source.numbers[1], pitch: source.pitch,
                has: new Set([name === 'sound' ? 's' : name]), open: source.open });
        }
        if (isOneOf(SOURCES, name)) return fail(`${words!.hint} ${name}(…) makes a sound.`, head.start);
        return fail(known.has(name) ? `Write “${name}” after a pattern, such as s("bd").${name}(…).` : refusalFor(name), head.start);
    }

    private only(args: readonly Argument[], name: string, at: number): Argument {
        if (args.length !== 1) return fail(`${name} takes one value.`, args[1]?.start ?? at);
        return args[0];
    }

    private amountHint(amounts: Readonly<Record<string, NumberRange>>): string {
        const name = Object.keys(AMOUNTS).find(key => AMOUNTS[key] === amounts)!;
        return `On a sound, say what to ${name}: .${name}(${name === 'mul' ? 'gain(0.5)' : 'note(12)'}). It works with ${Object.keys(amounts).join(', ')}.`;
    }

    /** The value of s, n, note, chord or freq, and what it leaves open. */
    private source_(name: string, node: Argument, scope: Scope, depth: number) {
        const { value: read, reach } = this.argument(node, SOURCE_WORDS[name], scope, depth);
        const open: Reach['open'][number][] = [];
        if (isMoving(reach)) open.push({ until: NEW_RHYTHM, at: node.start, message: 'A signal starts no notes by itself. Add .segment(8) after it.' });
        if (name === 'chord') open.push({ until: new Set(['voicing', 'rootNotes']), at: node.start, message: 'A chord symbol makes no sound by itself. Add .voicing() after chord(…).' });
        if (name === 'n') open.push(...this.sampleNumbers(reach, node.start));
        return { value: read, reach, open, numbers: name === 'n' ? [reach.low, reach.high] as const : [Infinity, -Infinity] as const,
            pitch: name === 'note' && reach.low <= reach.high ? [reach.low, reach.high] as const : undefined };
    }

    private sampleNumbers({ low, high }: { low: number; high: number }, at: number): Reach['open'] {
        return low > high || within(low, high, SAMPLE_NUMBERS) ? [] : [{
            until: new Set(['scale', 'voicing', 'n']), at,
            message: 'Without a scale, n picks a recording from 0 to 31. Add .scale("C:minor") to use it for notes.',
        }];
    }

    private group(name: string, items: readonly Argument[], at: number, context: Context): { args: StudioValue[]; reach: Reach } {
        const timed = isOneOf(TIMED_GROUPS, name);
        if (!items.length) fail(`${name} needs at least one pattern.`, at);
        if (items.length > STUDIO_DRAFT_LIMITS.children) fail('Use at most eight patterns per group.', items[STUDIO_DRAFT_LIMITS.children].start);
        const lengths: number[] = [];
        const parts = items.map(item => {
            if (!timed) return this.member(item, context);
            const [first, pattern] = item.type === 'ArrayExpression' && item.elements.length === 2 ? item.elements : [];
            const length = first && this.constant(first);
            if (!length || !pattern) return fail(`Write the parts of ${name} as [length, pattern], such as ${name}([4, a], [8, b]).`, item.start);
            const range = name === 'arrange' ? [1, 256] as const : [0.0625, 256] as const;
            if (!within(length.value, length.value, range) || name === 'arrange' && !Number.isInteger(length.value)) {
                fail(name === 'arrange' ? 'arrange counts whole bars, from 1 to 256.' : `A part of ${name} lasts from ${range[0]} to ${range[1]}.`, first.start);
            }
            if (pattern.type === 'Literal') fail(`Write a text inside ${name} as m("…").`, pattern.start);
            lengths.push(length.value);
            const part = this.member(pattern, context);
            return { value: { type: 'timed', length, item: part.value } as const, reach: part.reach };
        });
        const reaches = parts.map(part => part.reach);
        const density = name === 'stack' ? together(reaches)
            : name === 'arrange' ? takingTurns(reaches, lengths)
                : timed ? inOneCycle(reaches, lengths)
                    : name === 'slowcat' || name === 'cat' ? takingTurns(reaches)
                        : name === 'randcat' ? { ...takingTurns(reaches), cycles: together(reaches).cycles }
                            : inOneCycle(reaches);
        const reach = (name === 'stack' ? merged : inTurn)(reaches, density);
        if (reach.events > STUDIO_DRAFT_LIMITS.cycleEvents) fail(tooManyNotes(reach.events), at);
        return { args: parts.map(part => part.value), reach };
    }

    /** One pattern of a group. In a control it may also be a number or a text. */
    private member(node: Argument, { words, scope, depth }: Context): { value: StudioValue; reach: Reach } {
        if (words) return this.argument(node, words, scope, depth);
        const { pattern, reach } = this.chain(node, { scope, depth: depth + 1 });
        return { value: pattern, reach };
    }

    /** One call: what it takes, and what the pattern can reach afterwards. */
    private apply(name: string, args: readonly Argument[], at: number, before: Reach, context: Context): { args: StudioValue[]; reach: Reach } {
        const outside = this.values;
        this.values = 0;
        const read = this.readCall(name, args, at, before, context);
        const reach = { ...read.reach, work: read.reach.work + this.values + 1 }, loudness = loudnessOf(reach);
        this.values = outside;
        if (reach.events > STUDIO_DRAFT_LIMITS.cycleEvents) fail(tooManyNotes(reach.events), at);
        if (reach.work > STUDIO_DRAFT_LIMITS.work) {
            fail(`This takes the studio too long to work out. Leave out some of the functions that play the pattern several times, such as ${name}.`, at);
        }
        if (loudness > STUDIO_DRAFT_LIMITS.loudness + 1e-9) {
            fail(`gain, velocity and postgain multiply to ${Number(loudness.toFixed(2))} here. Keep them at ${STUDIO_DRAFT_LIMITS.loudness} or less together.`, at);
        }
        return { args: read.args, reach };
    }

    private readCall(name: string, args: readonly Argument[], at: number, reach: Reach, context: Context): { args: StudioValue[]; reach: Reach } {
        const { scope, depth } = context;
        const settled = { ...reach, open: reach.open.filter(({ until }) => !until.has(name)) };
        const pattern = PATTERN_FUNCTIONS.get(name) ?? HARMONY_FUNCTIONS.get(name);
        if (isOneOf(ARITHMETIC, name)) return this.arithmetic(name, this.only(args, name, at), reach, context, at);
        if (!reach.sound && reach.has) {
            if (isOneOf(SOURCES, name) && !args.length) {
                const source = name === 'sound' ? 's' : name;
                const numbers = name === 'n' ? { low: reach.low, high: reach.high } : { low: Infinity, high: -Infinity };
                if (source === 'note' && reach.low <= reach.high && !within(reach.low, reach.high, [0, 127])) fail(noteWords.hint, at);
                return { args: [], reach: { ...settled, ...numbers, sound: true, has: new Set([source]), open: name === 'n' ? this.sampleNumbers(reach, at) : [] } };
            }
            if (isOneOf(VALUE_FUNCTIONS, name)) return this.range(name, args, at, reach, context);
            if (!pattern || pattern.sounds || !['scale', 'transpose', 'trans', 'scaleTranspose', 'scaleTrans', 'strans'].includes(name) && !PATTERN_FUNCTIONS.has(name)) {
                return fail(SOUND_CONTROLS.has(name) || known.has(name) ? `“${name}” works on sounds. Put it after s(…), note(…) or n(…).` : refusalFor(name), at);
            }
            return this.transform(name, pattern, args, at, settled, context);
        }
        if (isOneOf(SOURCES, name)) {
            if (!args.length) fail(`.${name}() without a value turns numbers into ${name === 'note' ? 'notes' : 'a sound'}. This pattern makes a sound already, so leave it out.`, at);
            const source = this.source_(name, this.only(args, name, at), scope, depth);
            const joined = alongside(chorded(settled, source.reach), source.reach);
            return { args: [source.value], reach: {
                ...joined, has: joined.has && new Set([...(name === 'note' ? offScale(joined.has) : joined.has), name === 'sound' ? 's' : name]),
                ...(name === 'n' ? { low: source.numbers[0], high: source.numbers[1] } : name === 'note' ? { pitch: source.pitch } : {}),
                // The rhythm comes from the pattern, so a signal is fine here.
                open: [...joined.open, ...source.open.filter(({ until }) => until !== NEW_RHYTHM)],
            } };
        }
        const control = SOUND_CONTROLS.get(name);
        if (control) {
            const { value: read, reach: arg } = this.argument(this.only(args, name, at), wordsForControl(name, control), scope, depth);
            const next = chorded(settled, arg);
            return { args: [read], reach: LOUDNESS.includes(name) ? { ...next, [name]: arg.high, unset: next.unset && name !== 'gain' } : next };
        }
        if (pattern) return this.transform(name, pattern, args, at, settled, context);
        return fail(refusalFor(name), at);
    }

    /** "0 2".add("<0 7>") on values, .add(note(12)) on sounds. */
    private arithmetic(name: string, node: Argument, reach: Reach, { words, scope, depth }: Context, at: number): { args: StudioValue[]; reach: Reach } {
        if (reach.sound || !reach.has) {
            const amounts = own(AMOUNTS, name);
            if (!amounts) return fail(`Use mul on a sound, such as .mul(gain(0.5)).`, at);
            const { pattern, reach: arg } = this.chain(node, { amounts, scope, depth: depth + 1 });
            const target = pattern.start.type === 'call' ? pattern.start.name : '';
            let next = alongside(chorded(reach, arg), arg);
            if (target === 'n') {
                const [low, high] = corners([reach, arg], (a, b) => name === 'mul' ? a * b : name === 'add' ? a + b : a - b);
                next = { ...next, low, high, open: [...next.open.filter(({ until }) => !until.has('n')), ...this.sampleNumbers({ low, high }, node.start)] };
            } else if (target === 'gain') next = { ...next, gain: (next.unset ? Math.max(1, next.gain) : next.gain) * arg.high, unset: false };
            else if (LOUDNESS.includes(target)) next = { ...next, [target]: next[target as Loudness] * arg.high };
            if (target === 'note') {
                const had = !reach.has || reach.has.has('note');
                next = { ...next, has: next.has && new Set([...offScale(next.has), 'note']), pitch: this.moved(had ? reach.pitch : [0, 0], arg, name === 'add' || !had ? 1 : -1, had, node.start) };
            }
            return { args: [pattern], reach: next };
        }
        const { value: read, reach: arg } = this.argument(node, { check: anyNumber, loose: anyNumber, range: [-20000, 20000], hint: `${name} takes a number here, such as .${name}(12).` }, scope, depth);
        if (!(reach.low <= reach.high)) fail(words?.hint ?? 'Only numbers and notes can be calculated with.', at);
        if (name === 'div' && arg.low <= 0 && arg.high >= 0) fail('This can divide by zero.', node.start);
        const result = corners([reach, arg], (a, b) => name === 'add' ? a + b : name === 'sub' ? a - b : name === 'mul' ? a * b : a / b);
        return { args: [read], reach: between(alongside(chorded(reach, arg), arg), result, reach.whole && arg.whole && name !== 'div') };
    }

    /** Notes after they were moved by some semitones. */
    private moved(pitch: NumberRange | undefined, by: { low: number; high: number }, sign: 1 | -1, had: boolean, at: number): NumberRange | undefined {
        if (!pitch || !(by.low <= by.high)) return undefined;
        const [low, high] = corners([{ low: pitch[0], high: pitch[1] }, by], (note, semitones) => note + sign * semitones);
        if (!within(low, high, [0, 127])) {
            fail(had ? `This moves notes to ${low < 0 ? low : high}. MIDI notes go from 0 to 127.` : 'There is no note to move yet. Put note(…) or n(…).scale(…) before it.', at);
        }
        return [low, high];
    }

    /** sine.range(200, 800), saw.rangex(20, 2000), rand.mul(8).floor() */
    private range(name: string, args: readonly Argument[], at: number, reach: Reach, { scope, depth }: Context): { args: StudioValue[]; reach: Reach } {
        if (!(reach.low <= reach.high)) fail(`${name} works on numbers and signals, such as sine.range(200, 800).`, at);
        if (name === 'round' || name === 'floor' || name === 'ceil') {
            if (args.length) fail(`${name} takes no value.`, args[0].start);
            return { args: [], reach: between(reach, [Math[name](reach.low), Math[name](reach.high)], true) };
        }
        if (args.length !== 2) fail(`${name} takes two numbers, such as ${name}(200, 800).`, args[2]?.start ?? at);
        const limits: NumberRange = name === 'rangex' ? [0.0001, 20000] : [-20000, 20000];
        const ends = args.map(arg => this.argument(arg, { check: anyNumber, loose: anyNumber, range: limits,
            hint: name === 'rangex' ? 'rangex takes two numbers above 0.' : `${name} takes two numbers.` }, scope, depth));
        const [from, to] = ends.map(end => end.reach);
        const result = corners([from, to, reach], (a, b, x) => name === 'rangex' ? a * (b / a) ** x : a + (b - a) * (name === 'range2' ? (x + 1) / 2 : x));
        const next = ends.reduce((all, end) => alongside(chorded(all, end.reach), end.reach), reach);
        return { args: ends.map(end => end.value), reach: between(next, result, false) };
    }

    /** x => x.rev(), or its short forms `rev` and `fast(2)`. */
    private change(node: Argument, reach: Reach, context: Context): { value: StudioValue; reach: Reach } {
        const hint = 'Write a change as x => x.rev().';
        const index = context.scope.length;
        if (index >= INPUT_NAMES.length) fail('Changes inside changes can go three deep.', node.start);
        const inside = (name: string): Context => ({ ...context, scope: [...context.scope, { name, reach }], depth: context.depth + 1 });
        if (node.type === 'ArrowFunctionExpression') {
            const [input] = node.params;
            if (node.async || node.params.length !== 1 || input.type !== 'Identifier' || node.body.type === 'BlockStatement') return fail(hint, node.start);
            const name = input.name;
            if (known.has(name) || name.length > 12 || UNSAFE_CODE_PATTERN.test(name)) fail(`Use another name than “${name}” here. ${hint}`, input.start);
            const { pattern: body, reach: changed } = this.chain(node.body, inside(name));
            return { value: { type: 'change', index, name, body }, reach: changed };
        }
        const [name, args] = node.type === 'Identifier' ? [node.name, []]
            : node.type === 'CallExpression' && node.callee.type === 'Identifier' ? [node.callee.name, node.arguments] as const : [];
        if (!name || !args || !(PATTERN_FUNCTIONS.has(name) || HARMONY_FUNCTIONS.has(name) || isOneOf(ARITHMETIC, name))) {
            return fail(name && !known.has(name) ? refusalFor(name) : hint, node.start);
        }
        this.count(node.start);
        const applied = this.apply(name, args, node.start, { ...reach, moved: false }, inside(''));
        return {
            value: { type: 'change', index, name: INPUT_NAMES[index], body: {
                type: 'pattern', start: { type: 'input', index, name: INPUT_NAMES[index] }, calls: [{ name, args: applied.args }],
            } },
            reach: applied.reach,
        };
    }

    private transform(name: string, spec: FunctionSpec, args: readonly Argument[], at: number, reach: Reach, context: Context): { args: StudioValue[]; reach: Reach } {
        const { growth = 'same' } = spec;
        const has = (what: string) => !reach.has || reach.has.has(what);
        if (reach.sound) {
            if (name === 'scale' && !has('n') && !has('note')) fail('A scale needs notes. Start with n("0 2 4") or note("c e g").', at);
            if ((name === 'voicing' || name === 'rootNotes') && !has('chord')) fail(`${name} needs chords. Start with chord("<C Am F G>").`, at);
        }
        if (/^trans/.test(name) && reach.sound && !has('note')) fail(`${name} needs notes. Start with note("c e g") or n("0 2 4").scale("C:minor").`, at);
        if (/^(?:scaleTranspose|scaleTrans|strans)$/.test(name) && !has('scale')) fail(`${name} moves notes within a scale. Put .scale("C:minor") right before it.`, at);
        const wanted = spec.many ? Math.max(1, args.length) : spec.args.length;
        if (args.length !== wanted) {
            fail(wanted ? `${name} takes ${wanted === 1 ? 'one value' : `${wanted} values`}.` : `${name} takes no value.`, args[wanted]?.start ?? at);
        }
        if (args.length > STUDIO_DRAFT_LIMITS.children) fail('Use at most eight changes.', args[STUDIO_DRAFT_LIMITS.children].start);

        const values: StudioValue[] = [], numbers: Reach[] = [], changes: Argument[] = [];
        for (const [i, arg] of args.entries()) {
            const wants = spec.args[Math.min(i, spec.args.length - 1)];
            if (wants.kind === 'change') {
                changes.push(arg);
                continue;
            }
            if (wants.kind === 'constant' && !this.constant(arg)) fail(`${name} takes plain numbers.`, arg.start);
            const read = this.argument(arg, wordsForArgument(name, wants), context.scope, context.depth);
            values.push(read.value);
            numbers.push(read.reach);
        }
        const [first, second] = numbers;
        if (spec.window && first.low >= second.low) fail(`The end of ${name} has to come after its beginning.`, args[1].start);

        // A new rhythm comes from the last argument. The other arguments can be several at once, or take turns within the bar.
        const rhythm = growth === 'steps' || growth === 'pick' ? numbers[numbers.length - 1] : undefined;
        const amounts = numbers.filter(arg => arg !== rhythm);
        const several = amounts.reduce((all, arg) => all * Math.max(1, arg.voices), 1);
        const turns = amounts.reduce((all, arg) => all * Math.max(1, Math.ceil(arg.events / Math.max(1, arg.voices))), 1);
        const pace = spec.repeats === 'times' ? everyCycle(reach) : reach.rate;
        /** .early("0 .5") jumps to another place in the middle of the bar, and can find the same note there. */
        const jumps = turns > 1 && JUMPING.has(name);
        const found = jumps ? Math.min(reach.events * turns, Math.ceil(pace) + (turns - 1) * reach.voices) : reach.events;
        const turn = numbers.reduce((all, arg) => sharedCycles(all, arg.cycles), [1, 1] as Reach['cycles']);
        const before: Reach = { ...reach, ...settle({
            ...reach, events: found * several, rate: (jumps ? Math.max(pace, found) : pace) * several,
            voices: reach.voices * several, rhythms: reach.rhythms * several, cycles: sharedCycles(reach.cycles, turn),
        }) };
        const speeds = first ? [first.low, first.high] : [1];
        /** What starts over after these shares of its length. */
        const lasting = (length: Reach['cycles'], shares: readonly number[]) => shares.map(share => multiplyCycles(length, share)).reduce(sharedCycles);
        /** "<1 1 [1 1 2 4]>" is not 4 all the time: each number counts for as long as it lasts. */
        const shared = (events: number) => Math.min(events, (reach.rate * first.mean + first.sum) * several);
        const changed = (input: Reach) => {
            const results = changes.map(arg => this.change(arg, input, context));
            values.push(...results.map(result => result.value));
            return results.map(result => result.reach);
        };

        let next: Reach;
        switch (growth) {
            case 'same': next = before; break;
            case 'masked': next = { ...before, events: shared(before.events) }; break;
            case 'faster': {
                const quick = faster(before, speeds);
                // An uneven speed such as 4/3 can bunch notes. In a stack they rarely meet, so the average is the better guide.
                next = { ...before, ...quick, events: Math.min(shared(quick.events), before.events * Math.max(1, first.high)) };
                break;
            }
            case 'slower': next = { ...before, ...faster(before, speeds.map(speed => 1 / speed)) }; break;
            case 'times': next = { ...before, events: shared(before.events * first.high), rate: before.rate * first.high }; break;
            case 'copies':
                next = { ...before, events: before.events * first.high, rate: before.rate * first.high, voices: before.voices * first.high, rhythms: before.rhythms * first.high,
                    // Each copy is moved and made quieter.
                    work: (before.work + 2) * first.high };
                // Strudel gives the first copy a gain of 1, whatever it was before.
                next = { ...next, gain: 1, unset: false };
                break;
            case 'grid': {
                if (second && Math.max(first.high, -first.low) > second.low) fail(`${name} needs at least as many steps as hits.`, args[0].start);
                // euclid(-3, 8) plays the five steps that euclid(3, 8) leaves out.
                const hits = Math.max(first.high, second && first.low < 0 ? second.high : 0);
                next = { ...before, events: Math.ceil(hits) * turns * before.voices, rate: (second ?? first).high * before.voices, rhythms: 1 };
                if (!second) next = { ...next, cycles: sharedCycles(next.cycles, lasting([1, 1], speeds.map(speed => 1 / speed))) };
                break;
            }
            case 'steps':
            case 'pick': {
                const notes = growth === 'pick' ? before.rhythms : before.voices;
                next = { ...before, events: rhythm!.events * notes, rate: rhythm!.rate * notes, voices: Math.max(1, rhythm!.voices) * notes,
                    rhythms: growth === 'pick' ? notes : rhythm!.rhythms };
                break;
            }
            case 'gathers': {
                // linger(1/4), scramble(4), or two bars of ribbon(0, 2)
                const lengths = name === 'scramble' ? [1 / first.high] : second ? [second.low, second.high] : speeds;
                const room = numbers.every(arg => arg.whole) || !second ? before.events : 2 * before.events;
                const notes = Math.min(room, Math.ceil(before.rate * Math.min(1, lengths[0]) + before.voices - 1e-6) - 1);
                const passes = Math.ceil(1 / lengths[0] - 1e-6);
                // Strudel works out the whole pattern again for every pass of ribbon.
                next = { ...before, events: Math.max(0, notes) * passes, work: before.work * (second ? passes : 1) };
                next = { ...next, rate: everyCycle(next), cycles: name === 'scramble' ? next.cycles : lasting(second ? [1, 1] : reach.cycles, lengths) };
                break;
            }
            case 'squeezed': next = { ...before, rate: before.rate * Math.max(1, second ? 1 / (second.low - first.high) : first?.high ?? 2) }; break;
            case 'chords': {
                const notes = has('n') && reach.has ? 1 : CHORD_NOTES;
                next = { ...before, events: before.events * notes, rate: before.rate * notes, voices: before.voices * notes };
                break;
            }
            case 'joins': {
                const parts = [before, ...changed(before)];
                next = merged(parts, together(parts));
                break;
            }
            case 'layers': {
                const parts = changed(before);
                next = merged(parts, together(parts));
                break;
            }
            case 'sometimes':
            case 'swaps':
            case 'turns': {
                const results = changed(before), parts = [before, ...results];
                const both = together(parts), either = takingTurns(parts);
                const added = growth === 'sometimes' && results.some(part => part.moved);
                const within = growth === 'turns' || growth === 'swaps' && turns > 1;
                next = (growth === 'sometimes' ? merged : inTurn)(parts, added ? both : { ...either, events: within ? both.events : either.events, cycles: both.cycles });
                break;
            }
            case 'inside':
            case 'outside': {
                const speed = growth === 'inside' ? speeds.map(amount => 1 / amount) : speeds;
                const [result] = changed({ ...before, ...faster(before, speed) });
                next = { ...result, ...faster(result, speed.map(amount => 1 / amount)) };
                break;
            }
        }
        next = { ...next, ...settle(next), cycles: sharedCycles(next.cycles, turn), moved: next.moved || spec.repeats === 'times' || MOVING.has(name) };
        if (spec.repeats === 'times') next = { ...next, cycles: [next.cycles[0] * Math.round(first.high), next.cycles[1]] };
        else if (spec.repeats) next = { ...next, cycles: sharedCycles(next.cycles, [spec.repeats === 2 ? 2 : Math.round(first.high), 1]) };
        if (/^swing/.test(name)) next = { ...next, work: next.work * 2 };
        if (name === 'scale' || name === 'voicing' || name === 'rootNotes') {
            // Step numbers and chord symbols are notes from here on.
            const kept = [...next.has ?? []].filter(what => what !== 'n' && what !== 'chord');
            // Every scale has five notes or more in an octave.
            const [low, high] = name === 'scale' && reach.low <= reach.high && !has('note') ? [first.low + 12 * Math.floor(reach.low / 5), first.high + 12 * Math.ceil(reach.high / 5)] : [0, Infinity];
            const pitch = within(low, high, [0, 127]) ? [low, high] as const : undefined;
            next = { ...next, ...(reach.sound ? { pitch, low: Infinity, high: -Infinity } : { low: pitch?.[0] ?? 0, high: pitch?.[1] ?? 127 }), has: next.has && new Set([...kept, 'note', name]) };
        }
        if (name === 'transpose' || name === 'trans') {
            next = reach.sound ? { ...next, pitch: this.moved(reach.pitch, first, 1, true, args[0].start), has: next.has && new Set(offScale(next.has)) } : between(next, [reach.low + first.low, reach.high + first.high], reach.whole);
        }
        return { args: values, reach: next };
    }
}

// ---- Writing and building ----

/** The approved code. It always reads back to the same pattern. */
function write(read: StudioValue, inside = ''): string {
    switch (read.type) {
        case 'number': return read.code;
        case 'text': return inside === 'note' ? `m(${JSON.stringify(read.text)})` : JSON.stringify(read.text);
        case 'timed': return `[${read.length.code}, ${read.item.type === 'text' ? write(read.item, 'note') : write(read.item)}]`;
        case 'change': return `${read.name} => ${write(read.body)}`;
        case 'pattern': {
            const { start, calls } = read;
            const list = (name: string, args: readonly StudioValue[]) => `${name}(${args.map(arg => write(arg, name)).join(', ')})`;
            const head = start.type === 'call' ? list(start.name, start.args) : start.type === 'text' ? write(start, 'note')
                : start.name;
            return head + calls.map(call => 'garden' in call ? serializeGardenEventPatch(call.garden) : `.${list(call.name, call.args)}`).join('');
        }
    }
}

export function validateStrudelDraft(source: string): StudioDraftValidation {
    try {
        const reader = new DraftReader(source);
        const { pattern, reach } = reader.read();
        return { ok: true, code: write(pattern), pattern, reach: {
            notesPerBar: Math.ceil(reach.events), loudness: loudnessOf(reach), bars: reach.cycles[0] / reach.cycles[1], sounds: [...reader.sounds],
        } };
    } catch (error) {
        if (!(error instanceof DraftError)) throw error;
        const before = source.slice(0, error.offset);
        return { ok: false, diagnostics: [{
            message: error.message, line: before.split('\n').length, column: before.length - before.lastIndexOf('\n'),
        }] };
    }
}

/** Reads the source again at the trust boundary, then builds the pattern from the checked tree. The text itself is never run. */
export function interpretStrudelDraft<T>(source: string, runtime: StudioDraftRuntime<T>): T {
    const result = validateStrudelDraft(source);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    const pattern = (read: StudioDraftPattern, inputs: readonly T[]): T => {
        const { start } = read;
        const first = start.type === 'text' ? runtime.text(start.text)
            : start.type === 'input' ? inputs[start.index]
                : start.type === 'name' ? runtime.start(start.name)
                    : runtime.start(start.name, start.args.map(arg => build(arg, inputs)));
        return read.calls.reduce((all, call) => 'garden' in call ? runtime.garden(all, call.garden)
            : runtime.call(all, call.name, call.args.map(arg => build(arg, inputs))), first);
    };
    const build = (read: StudioValue, inputs: readonly T[]): StudioArgument<T> => {
        switch (read.type) {
            case 'number': return read.value;
            case 'text': return runtime.text(read.text);
            case 'pattern': return pattern(read, inputs);
            case 'change': return input => pattern(read.body, [...inputs.slice(0, read.index), input]);
            case 'timed': return [read.length.value, build(read.item, inputs) as T];
        }
    };
    return pattern(result.pattern, []);
}
