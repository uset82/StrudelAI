import { isInstrument } from "../audio/instrumentCatalog";
import { isStudioSoundId, STUDIO_SOUNDS } from "../audio/studioSoundCatalog";
import { resolveGitHubDrumSample } from "../audio/githubDrumCatalog";
import { parseGardenEventPatch, serializeGardenEventPatch, type GardenEventPatch } from "./gardenEventPatch";

/** Deliberately small track-only grammar for untrusted Studio drafts. */
export const STUDIO_DRAFT_LIMITS = Object.freeze({
    sourceLength: 4096,
    literalLength: 512,
    depth: 5,
    nodes: 64,
    children: 8,
    cycleEvents: 128,
    rhythmFactor: 16,
});

const METHODS = Object.freeze({
    gain: [0, 1.5], pan: [-1, 1], fast: [0.0625, 16], slow: [0.0625, 16],
    lpf: [20, 20000], hpf: [20, 20000], resonance: [0, 24], lpq: [0, 24],
    att: [0, 4], attack: [0, 4], decay: [0, 4], sustain: [0, 1],
    rel: [0, 4], release: [0, 4], clip: [0.01, 4], speed: [0.25, 4],
    fm: [0, 16], fmh: [0.125, 16], fmdecay: [0, 4], fmsustain: [0, 1],
    room: [0, 1], roomsize: [0, 8], delay: [0, 1], delaytime: [0.01, 2],
    delayfeedback: [0, 0.85], distort: [0, 1], crush: [1, 16],
    penv: [-48, 48], pdec: [0, 2], patt: [0, 2],
    lpenv: [-4, 4], lpdecay: [0, 2],
} as const);

export const STUDIO_DRAFT_METHOD_NAMES = Object.keys(METHODS);

type NumberMethod = keyof typeof METHODS;
type SignalMethod = "gain" | "lpf" | "hpf";
export type StudioSineRange = { from: number; to: number; slow: number };
export type StudioDraftMethod = NumberMethod | "s" | "n" | "vowel";
type Modifier =
    | { name: "withValue"; garden: GardenEventPatch }
    | { name: StudioDraftMethod; value: number | string }
    | { name: SignalMethod; signal: StudioSineRange };
type Leaf = {
    name: "s" | "note" | "n";
    value: string | number;
    modifiers: Modifier[];
};
type Group = { name: "stack" | "slowcat"; patterns: StudioDraftPattern[]; modifiers: Modifier[] };
export type StudioDraftPattern = Leaf | Group;
export type StudioDraftDiagnostic = { line: number; column: number; message: string };
export type StudioDraftValidation =
    | { ok: true; code: string; pattern: StudioDraftPattern }
    | { ok: false; diagnostics: StudioDraftDiagnostic[] };

export interface StudioDraftRuntime<T> {
    sound: (mini: string) => T;
    note: (mini: string | number) => T;
    index: (mini: string | number) => T;
    stack: (patterns: T[]) => T;
    slowcat: (patterns: T[]) => T;
    method: (pattern: T, name: StudioDraftMethod, value: string | number) => T;
    sineRange: (pattern: T, name: SignalMethod, signal: StudioSineRange) => T;
    gardenEvent?: (pattern: T, patch: GardenEventPatch) => T;
}

const BUILT_IN_SOUNDS = /^(?:bd|sd|sn|cp|hh|oh|rd|rim|crash|cr|cymbal|ride|tom|cb|cowbell|clave|perc|shaker|tamb|kick|snare|clap|hat|hihat|RolandTR(?:808|909)_(?:bd|sd|cp|hh|oh|rd|rim|cb|perc)|sine|square|triangle|sawtooth|supersaw|pink|white)$/i;
const NUMBER_TOKEN = /^-?(?:\d+(?:\.\d+)?|\.\d+)/;
const MINI_ATOM = /^[a-zA-Z0-9_~#:-]+/;

class ParseFailure extends Error {
    constructor(message: string, readonly offset: number) {
        super(message);
    }
}

type MiniKind = "s" | "note" | "n";

function checkAtom(atom: string, kind: MiniKind): boolean {
    if (atom === "~") return true;
    if (kind === "note") return /^[a-gA-G](?:[#bsf])?(?:-1|[0-8])?$/.test(atom) || /^\d{1,3}$/.test(atom) && Number(atom) <= 127;
    if (kind === "n") return /^\d{1,2}$/.test(atom) && Number(atom) <= 31;
    const [sound, index, extra] = atom.split(":");
    if (extra !== undefined || index !== undefined && (!/^\d{1,2}$/.test(index) || Number(index) > 31)) return false;
    if (isStudioSoundId(sound)) return index === undefined || Number(index) < STUDIO_SOUNDS[sound].variants;
    if (resolveGitHubDrumSample(sound) !== null) return true;
    return isInstrument(sound) || BUILT_IN_SOUNDS.test(sound);
}

/** Accept only notes, sample aliases, rests, groups and bounded scalar rhythms. */
function miniCost(text: string, kind: MiniKind, offset: number): number {
    let i = 0;
    const fail = (message: string, at = i): never => { throw new ParseFailure(message, offset + at); };
    const spaces = () => { while (/\s/.test(text[i] ?? "")) i++; };
    const sequence = (depth: number, end?: "]" | ">"): number => {
        if (depth > STUDIO_DRAFT_LIMITS.depth) fail("Mini-notation groups are nested too deeply.");
        let events = 0;
        let terms = 0;
        spaces();
        while (i < text.length && text[i] !== end) {
            const at = i;
            const head = text[i];
            let term = 1;
            if (head === "[" || head === "<") {
                i++;
                const close = head === "[" ? "]" : ">";
                term = sequence(depth + 1, close);
                if (text[i] !== close) fail(`Expected “${close}” in mini-notation.`);
                i++;
            } else {
                const atom = text.slice(i).match(MINI_ATOM)?.[0];
                if (!atom || !checkAtom(atom, kind)) {
                    return fail(kind === "s" ? "Use a supported sound or sample alias." : kind === "note" ? "Use a note name or MIDI note 0–127." : "Use a sample index 0–31.");
                }
                i += atom.length;
            }
            // Multiple postfix operators are rejected. This keeps the meaning of
            // the budget simple and prevents chained multipliers hiding density.
            const op = text[i];
            if (op === "*" || op === "/" || op === "!") {
                i++;
                const factor = text.slice(i).match(/^\d+/)?.[0];
                const value = factor === undefined && op === "!" ? 2 : Number(factor);
                if (!Number.isInteger(value) || value < 1 || value > STUDIO_DRAFT_LIMITS.rhythmFactor) {
                    fail(`A mini-notation repeat or time factor must be an integer from 1 to ${STUDIO_DRAFT_LIMITS.rhythmFactor}.`);
                }
                i += factor?.length ?? 0;
                if (op !== "/") term *= value;
            }
            events += term;
            terms++;
            if (events > STUDIO_DRAFT_LIMITS.cycleEvents) fail("Too many mini-notation events in one cycle.", at);
            if (i >= text.length || text[i] === end) break;
            if (text[i] !== "," && !/\s/.test(text[i])) fail("Expected a space or group boundary.");
            spaces();
            if (text[i] === ",") {
                if (end !== "]") fail("Use square brackets for simultaneous mini-notation layers.");
                i++;
                spaces();
                if (i >= text.length || text[i] === end) fail("Expected a pattern after the comma.");
            }
        }
        if (terms === 0) fail("Use ~ for a rest rather than an empty pattern.");
        return events;
    };
    return sequence(0);
}

class DraftParser {
    private offset = 0;
    private nodes = 0;

    constructor(private readonly source: string) {}

    private fail(message: string, offset = this.offset): never {
        throw new ParseFailure(message, offset);
    }

    private skip() {
        while (this.offset < this.source.length) {
            if (/\s/.test(this.source[this.offset])) {
                this.offset++;
            } else if (this.source.startsWith("//", this.offset)) {
                const newline = this.source.indexOf("\n", this.offset + 2);
                this.offset = newline < 0 ? this.source.length : newline + 1;
            } else if (this.source.startsWith("/*", this.offset)) {
                const closing = this.source.indexOf("*/", this.offset + 2);
                if (closing < 0) this.fail("Unclosed comment.");
                this.offset = closing + 2;
            } else {
                break;
            }
        }
    }

    private take(text: string): boolean {
        this.skip();
        if (!this.source.startsWith(text, this.offset)) return false;
        this.offset += text.length;
        return true;
    }

    private expect(text: string) {
        if (!this.take(text)) this.fail(`Expected “${text}”.`);
    }

    private identifier(): string {
        this.skip();
        const id = this.source.slice(this.offset).match(/^[a-z][a-z0-9]*/)?.[0];
        if (!id) return this.fail("Expected a Strudel function or method.");
        this.offset += id.length;
        return id;
    }

    private tick() {
        if (++this.nodes > STUDIO_DRAFT_LIMITS.nodes) this.fail("This draft has too many operations.");
    }

    private string(): { value: string; start: number } {
        this.skip();
        const quote = this.source[this.offset];
        if (quote !== '"' && quote !== "'") return this.fail("Expected a quoted pattern.");
        const start = ++this.offset;
        while (this.offset < this.source.length && this.source[this.offset] !== quote) {
            if (this.source[this.offset] === "\\" || /[\r\n]/.test(this.source[this.offset])) {
                return this.fail("Use plain, single-line mini-notation without escapes.");
            }
            if (this.offset - start >= STUDIO_DRAFT_LIMITS.literalLength) return this.fail("Pattern text is too long.");
            this.offset++;
        }
        if (this.offset >= this.source.length) return this.fail("Unclosed pattern string.", start - 1);
        return { value: this.source.slice(start, this.offset++), start };
    }

    private number(min: number, max: number, int = false): number {
        this.skip();
        const raw = this.source.slice(this.offset).match(NUMBER_TOKEN)?.[0];
        const value = Number(raw);
        if (!Number.isFinite(value) || value < min || value > max || int && !Number.isInteger(value)) {
            return this.fail(`Expected ${int ? "an integer" : "a number"} from ${min} to ${max}.`);
        }
        if (!raw) return this.fail("Expected a number.");
        if ((raw.split(".")[1]?.length ?? 0) > 4) return this.fail("Use at most four decimal places.");
        this.offset += raw.length;
        return value;
    }

    private mini(kind: MiniKind, wrapped = false): { value: string | number; events: number } {
        this.skip();
        const useWrapper = wrapped && /^m\s*\(/.test(this.source.slice(this.offset));
        if (useWrapper) {
            this.identifier();
            this.expect("(");
        }
        const next = this.source[this.offset];
        if (useWrapper || kind === "s" || next === '"' || next === "'") {
            const { value, start } = this.string();
            const events = miniCost(value, kind, start);
            if (useWrapper) this.expect(")");
            return { value, events };
        }
        return { value: this.number(0, kind === "n" ? 31 : 127, true), events: 1 };
    }

    /** A fixed control signal samples the host track's events without adding any. */
    private sineRange(min: number, max: number): StudioSineRange {
        this.tick();
        this.expect(".");
        this.expect("range");
        this.tick();
        this.expect("(");
        const from = this.number(min, max);
        this.expect(",");
        const to = this.number(min, max);
        this.expect(")");
        this.expect(".");
        this.expect("slow");
        this.tick();
        this.expect("(");
        const slow = this.number(...METHODS.slow);
        this.expect(")");
        return { from, to, slow };
    }

    private pattern(depth: number): { pattern: StudioDraftPattern; events: number } {
        if (depth > STUDIO_DRAFT_LIMITS.depth) this.fail("Track groups are nested too deeply.");
        this.tick();
        this.skip();
        const at = this.offset;
        const input = this.identifier();
        const name = input === "sound" ? "s" : input;
        const modifiers: Modifier[] = [];
        let pattern: StudioDraftPattern;
        let events = 1;
        if (name === "silence") {
            pattern = { name: "s", value: "~", modifiers };
        } else if (name === "s" || name === "note" || name === "n") {
            this.expect("(");
            const mini = this.mini(name, true);
            this.expect(")");
            pattern = { name, value: mini.value, modifiers };
            events = mini.events;
        } else if (name === "stack" || name === "slowcat") {
            this.expect("(");
            const patterns: StudioDraftPattern[] = [];
            events = 0;
            do {
                if (patterns.length >= STUDIO_DRAFT_LIMITS.children) this.fail("Use at most eight patterns per group.");
                const child = this.pattern(depth + 1);
                patterns.push(child.pattern);
                events = name === "stack" ? events + child.events : Math.max(events, child.events);
            } while (this.take(","));
            this.expect(")");
            pattern = { name, patterns, modifiers };
        } else {
            return this.fail("Use s(), note(), n(), stack(), slowcat() or silence.", at);
        }
        if (events > STUDIO_DRAFT_LIMITS.cycleEvents) this.fail("This track exceeds the event budget per cycle.", at);
        while (this.take(".")) {
            this.tick();
            this.skip();
            const methodAt = this.offset;
            if (this.source.startsWith("withValue(", methodAt)) {
                const generated = parseGardenEventPatch("." + this.source.slice(methodAt));
                if (!generated) this.fail("Use a recognized Garden sound edit.", methodAt);
                this.offset += generated.length - 1;
                modifiers.push({ name: "withValue", garden: generated.patch });
                continue;
            }
            const method = this.identifier();
            if (method === "s" || method === "n") {
                this.expect("(");
                const mini = this.mini(method, true);
                this.expect(")");
                events *= mini.events;
                modifiers.push({ name: method, value: mini.value });
            } else if (method === "vowel") {
                this.expect("(");
                const { value, start } = this.string();
                if (!/^[aeiou]$/.test(value)) this.fail("Use one vowel: a, e, i, o or u.", start);
                this.expect(")");
                modifiers.push({ name: method, value });
            } else if (Object.prototype.hasOwnProperty.call(METHODS, method)) {
                const numeric = method as NumberMethod;
                this.expect("(");
                const [min, max] = METHODS[numeric];
                if ((numeric === "gain" || numeric === "lpf" || numeric === "hpf") && this.take("sine")) {
                    modifiers.push({ name: numeric, signal: this.sineRange(min, max) });
                } else {
                    const value = this.number(min, max);
                    if (numeric === "fast") events *= Math.ceil(Math.max(1, value));
                    if (numeric === "slow") events *= Math.ceil(Math.max(1, 1 / value));
                    modifiers.push({ name: numeric, value });
                }
                this.expect(")");
            } else {
                this.fail("This method isn’t available in Studio drafts.", methodAt);
            }
            if (events > STUDIO_DRAFT_LIMITS.cycleEvents) this.fail("This track exceeds the event budget per cycle.", methodAt);
        }
        return { pattern, events };
    }

    parse(): StudioDraftPattern {
        this.take("expr:");
        this.skip();
        if (this.offset === this.source.length) this.fail("Enter one track expression, or use silence.");
        const { pattern } = this.pattern(0);
        this.take(";");
        this.skip();
        if (this.offset !== this.source.length) this.fail("A Studio draft must contain just one track expression.");
        return pattern;
    }
}

function serialize(pattern: StudioDraftPattern): string {
    const arg = "patterns" in pattern
        ? pattern.patterns.map(serialize).join(", ")
        : pattern.name === "note" && typeof pattern.value === "string"
            ? `m(${JSON.stringify(pattern.value)})`
            : JSON.stringify(pattern.value);
    const modifiers = pattern.modifiers.map(modifier => {
        if ("garden" in modifier) return serializeGardenEventPatch(modifier.garden);
        const argument = "signal" in modifier
            ? `sine.range(${modifier.signal.from}, ${modifier.signal.to}).slow(${modifier.signal.slow})`
            : JSON.stringify(modifier.value);
        return `.${modifier.name}(${argument})`;
    });
    return `${pattern.name}(${arg})${modifiers.join("")}`;
}

export function validateStrudelDraft(source: string): StudioDraftValidation {
    try {
        if (source.length > STUDIO_DRAFT_LIMITS.sourceLength) {
            throw new ParseFailure("A Studio draft can contain at most 4096 characters.", STUDIO_DRAFT_LIMITS.sourceLength);
        }
        const pattern = new DraftParser(source).parse();
        return { ok: true, code: serialize(pattern), pattern };
    } catch (error) {
        if (!(error instanceof ParseFailure)) throw error;
        const before = source.slice(0, error.offset);
        const line = before.split("\n").length;
        const column = error.offset - before.lastIndexOf("\n");
        return { ok: false, diagnostics: [{ message: error.message, line, column }] };
    }
}

/** Reparse at the trust boundary. Never execute serialized source as JavaScript. */
export function interpretStrudelDraft<T>(source: string, runtime: StudioDraftRuntime<T>): T {
    const result = validateStrudelDraft(source);
    if (!result.ok) throw new Error(result.diagnostics[0].message);
    function build(ast: StudioDraftPattern): T {
        let value: T;
        if ("patterns" in ast) {
            const children = ast.patterns.map(build);
            value = ast.name === "stack" ? runtime.stack(children) : runtime.slowcat(children);
        } else if (ast.name === "s") {
            value = runtime.sound(String(ast.value));
        } else if (ast.name === "note") {
            value = runtime.note(ast.value);
        } else {
            value = runtime.index(ast.value);
        }
        for (const modifier of ast.modifiers) {
            if ("garden" in modifier) {
                if (!runtime.gardenEvent) throw new Error("Garden event controls are unavailable in this runtime.");
                value = runtime.gardenEvent(value, modifier.garden);
                continue;
            }
            value = "signal" in modifier
                ? runtime.sineRange(value, modifier.name, modifier.signal)
                : runtime.method(value, modifier.name, modifier.value);
        }
        return value;
    }
    return build(result.pattern);
}
