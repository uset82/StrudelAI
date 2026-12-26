import { javascriptLanguage } from '@codemirror/lang-javascript';
import type { SyntaxNode } from '@lezer/common';
import { hasStemPattern, printWorkstationScore, readWorkstationScore } from '@/lib/audio/workstationScore';
import type { InstrumentType } from '@/types/sonic';

const FLAT_LOWER = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'] as const;
const FLAT_UPPER = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const SHARP_LOWER = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'] as const;
const SHARP_UPPER = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const ROOT_SEMITONE: Record<string, number> = {
    c: 0, 'b#': 0,
    'c#': 1, db: 1,
    d: 2,
    'd#': 3, eb: 3,
    e: 4, fb: 4,
    f: 5, 'e#': 5,
    'f#': 6, gb: 6,
    g: 7,
    'g#': 8, ab: 8,
    a: 9,
    'a#': 10, bb: 10,
    b: 11, cb: 11,
};

const UNPITCHED_DRUM_SOUND = /^(?:bd|sd|sn|cp|hh|oh|rd|rim|crash|cr|cymbal|ride|tom|mt|lt|ht|cb|cowbell|clave|perc|shaker|sh|tb|tamb|kick|snare|clap|hat|hihat|pink|white|brown|crackle|RolandTR(?:808|909)_|aether_rock_(?:kick|snare|hat|ride|crash)|break_)/i;

export function rootSemitoneOfKey(keyName: string): number {
    const token = /^([a-gA-G][#b]?)(?=\s|:|$)/.exec(keyName.trim())?.[1]?.toLowerCase() ?? 'c';
    return ROOT_SEMITONE[token] ?? 0;
}

function choosePitchSpelling(toKey: string): { lower: readonly string[]; upper: readonly string[] } {
    const match = /^([a-gA-G][#b]?)(?:[\s:]+(.+))?$/.exec(toKey.trim());
    const rootRaw = match?.[1] ?? 'C';
    const quality = (match?.[2] ?? 'minor').trim().toLowerCase();
    if (rootRaw.includes('#')) return { lower: SHARP_LOWER, upper: SHARP_UPPER };
    if (rootRaw.includes('b')) return { lower: FLAT_LOWER, upper: FLAT_UPPER };
    const upperRoot = rootRaw.toUpperCase();
    if (upperRoot === 'B' || upperRoot === 'E') return { lower: SHARP_LOWER, upper: SHARP_UPPER };
    if ((upperRoot === 'G' || upperRoot === 'D' || upperRoot === 'A') && /^(?:major|ionian|lydian|mixolydian)\b/.test(quality)) {
        return { lower: SHARP_LOWER, upper: SHARP_UPPER };
    }
    return { lower: FLAT_LOWER, upper: FLAT_UPPER };
}

/** Extract the score's current scale/mode type (e.g. "minor", "dorian", "major") so every key button preserves it. */
export function extractScoreScaleType(currentMusicalKey: string, code = ''): string {
    const keyMatch = /^([a-gA-G][#b]?)(?:[\s:]+(.+))?$/.exec(currentMusicalKey.trim());
    if (keyMatch?.[2]?.trim()) {
        return keyMatch[2].trim();
    }
    const scaleInCode = /\.scale\(\s*(["'])(?:<[^>]*?\b)?[A-Ga-g][#b]?[0-8]?:([A-Za-z0-9_:#-]+?)(?:![0-9]+)?(?:\s|>|\1)/.exec(code);
    if (scaleInCode?.[2]) {
        return scaleInCode[2].replace(/:/g, ' ');
    }
    return 'minor';
}

/** Build the target key label for a Garden rosette petal while preserving the score's scale type. */
export function resolveOledGardenKey(petalNote: string, currentMusicalKey: string, code = ''): string {
    const scaleType = extractScoreScaleType(currentMusicalKey, code);
    return `${petalNote} ${scaleType}`;
}

interface TextEdit {
    from: number;
    to: number;
    insert: string;
}

function unquoteLiteral(source: string, node: SyntaxNode): { quote: string; body: string; innerFrom: number; innerTo: number } | null {
    if (node.name !== 'String') return null;
    const raw = source.slice(node.from, node.to);
    if (raw.length < 2) return null;
    const quote = raw[0];
    if ((quote !== '"' && quote !== "'") || raw.at(-1) !== quote) return null;
    return {
        quote,
        body: raw.slice(1, -1),
        innerFrom: node.from + 1,
        innerTo: node.to - 1,
    };
}

function extractStringArg(source: string, argList: SyntaxNode | null): ReturnType<typeof unquoteLiteral> {
    if (!argList) return null;
    const exprArgs: SyntaxNode[] = [];
    for (let child = argList.firstChild; child; child = child.nextSibling) {
        if (['(', ')', ',', 'LineComment', 'BlockComment'].includes(child.name)) continue;
        exprArgs.push(child);
    }
    if (exprArgs.length !== 1) return null;
    const arg = exprArgs[0];
    if (arg.name === 'String') return unquoteLiteral(source, arg);
    // Support note(m("...")) wrapper
    if (arg.name === 'CallExpression' && arg.firstChild?.name === 'VariableName') {
        const wrapperName = source.slice(arg.firstChild.from, arg.firstChild.to);
        if (wrapperName === 'm') {
            return extractStringArg(source, arg.getChild('ArgList'));
        }
    }
    return null;
}

function transposeNoteMiniNotation(
    body: string,
    delta: number,
    spelling: { lower: readonly string[]; upper: readonly string[] },
): { ok: true; text: string; movedCount: number } | { ok: false; reason: string } {
    let out = '';
    let i = 0;
    let movedCount = 0;

    while (i < body.length) {
        const ch = body[i];
        // Whitespace & mini-notation structural delimiters / rests
        if (/[\s[\]<>{},|~-]/.test(ch)) {
            out += ch;
            i += 1;
            continue;
        }
        // Euclidean rhythm group e.g. (3,8) or (5,8,1)
        if (ch === '(') {
            const close = body.indexOf(')', i + 1);
            if (close < 0) return { ok: false, reason: 'Unclosed group in note() pattern.' };
            out += body.slice(i, close + 1);
            i = close + 1;
            continue;
        }
        // Mini-notation rhythm/weight/chance modifiers e.g. *2, /2, !4, @2, ?0.5, :0.5, *<2 4>
        if ('@*/!?:'.includes(ch)) {
            out += ch;
            i += 1;
            if (body[i] === '<') {
                const close = body.indexOf('>', i + 1);
                if (close < 0) return { ok: false, reason: 'Unclosed angle group in note() modifier.' };
                out += body.slice(i, close + 1);
                i = close + 1;
                continue;
            }
            const numMatch = /^[+-]?\d+(?:\.\d+)?/.exec(body.slice(i));
            if (numMatch) {
                out += numMatch[0];
                i += numMatch[0].length;
            }
            continue;
        }
        // Named pitch token e.g. c2, eb3, f#4, bb1, or octave-less c, eb, g
        const pitchMatch = /^([a-gA-G][#b]?)(-?\d)?(?![A-Za-z0-9_#b])/.exec(body.slice(i));
        if (pitchMatch) {
            const [token, pitchRaw, octRaw] = pitchMatch;
            const pc = ROOT_SEMITONE[pitchRaw.toLowerCase()];
            if (pc === undefined) {
                return { ok: false, reason: `Unrecognized pitch "${token}" in note().` };
            }
            const names = pitchRaw[0] === pitchRaw[0].toUpperCase() ? spelling.upper : spelling.lower;
            if (octRaw !== undefined) {
                const midi = Math.max(12, Math.min(108, (Number(octRaw) + 1) * 12 + pc + delta));
                const nextPc = ((midi % 12) + 12) % 12;
                const nextOct = Math.floor(midi / 12) - 1;
                out += `${names[nextPc]}${nextOct}`;
            } else {
                const midi = Math.max(12, Math.min(108, (3 + 1) * 12 + pc + delta));
                const nextPc = ((midi % 12) + 12) % 12;
                const nextOct = Math.floor(midi / 12) - 1;
                out += nextOct === 3 ? names[nextPc] : `${names[nextPc]}${nextOct}`;
            }
            movedCount += 1;
            i += token.length;
            continue;
        }

        return {
            ok: false,
            reason: 'Score uses numeric MIDI or custom expressions in note() that cannot be transposed by key.',
        };
    }

    return { ok: true, text: out, movedCount };
}

function transposeScaleMiniNotation(
    body: string,
    delta: number,
    spelling: { lower: readonly string[]; upper: readonly string[] },
): { ok: true; text: string; movedCount: number } | { ok: false; reason: string } {
    let movedCount = 0;
    const replaced = body.replace(
        /(?<![A-Za-z0-9_#b])([A-Ga-g][#b]?)([0-8]?)(:[A-Za-z0-9_:#-]+)/g,
        (full, rootRaw: string, octRaw: string, suffix: string) => {
            const pc = ROOT_SEMITONE[rootRaw.toLowerCase()];
            if (pc === undefined) return full;
            const names = rootRaw[0] === rootRaw[0].toUpperCase() ? spelling.upper : spelling.lower;
            movedCount += 1;
            if (octRaw) {
                const midi = Math.max(12, Math.min(108, (Number(octRaw) + 1) * 12 + pc + delta));
                const nextPc = ((midi % 12) + 12) % 12;
                const nextOct = Math.floor(midi / 12) - 1;
                return `${names[nextPc]}${nextOct}${suffix}`;
            }
            const nextPc = ((pc + delta) % 12 + 12) % 12;
            return `${names[nextPc]}${suffix}`;
        },
    );
    if (movedCount === 0) {
        return { ok: false, reason: 'Scale expression has no movable root note.' };
    }
    return { ok: true, text: replaced, movedCount };
}

function transposeChordMiniNotation(
    body: string,
    delta: number,
    spelling: { lower: readonly string[]; upper: readonly string[] },
): { ok: true; text: string; movedCount: number } | { ok: false; reason: string } {
    let out = '';
    let i = 0;
    let movedCount = 0;

    while (i < body.length) {
        const ch = body[i];
        if (/[\s[\]<>{},|~]/.test(ch)) {
            out += ch;
            i += 1;
            continue;
        }
        if (ch === '(') {
            const close = body.indexOf(')', i + 1);
            if (close < 0) return { ok: false, reason: 'Unclosed group in chord() pattern.' };
            out += body.slice(i, close + 1);
            i = close + 1;
            continue;
        }
        if ('@*!?:'.includes(ch)) {
            out += ch;
            i += 1;
            const numMatch = /^[+-]?\d+(?:\.\d+)?/.exec(body.slice(i));
            if (numMatch) {
                out += numMatch[0];
                i += numMatch[0].length;
            }
            continue;
        }
        // Slash inside mini-notation can be either slow modifier `/2` or slash bass `/G`
        if (ch === '/') {
            const numMatch = /^\/(\d+(?:\.\d+)?)/.exec(body.slice(i));
            if (numMatch) {
                out += numMatch[0];
                i += numMatch[0].length;
                continue;
            }
        }
        const chordMatch = /^([A-G][#b]?)([^/\s[\]<>{},|@*!?:()]*)(?:\/([A-G][#b]?))?/.exec(body.slice(i));
        if (chordMatch) {
            const [full, rootRaw, quality, bassRaw] = chordMatch;
            const pc = ROOT_SEMITONE[rootRaw.toLowerCase()];
            if (pc === undefined) {
                return { ok: false, reason: `Unrecognized chord root "${rootRaw}".` };
            }
            const nextRoot = spelling.upper[((pc + delta) % 12 + 12) % 12];
            let nextBass = '';
            if (bassRaw) {
                const bassPc = ROOT_SEMITONE[bassRaw.toLowerCase()];
                if (bassPc === undefined) {
                    return { ok: false, reason: `Unrecognized slash bass "${bassRaw}".` };
                }
                nextBass = `/${spelling.upper[((bassPc + delta) % 12 + 12) % 12]}`;
            }
            out += `${nextRoot}${quality}${nextBass}`;
            movedCount += 1;
            i += full.length;
            continue;
        }

        return { ok: false, reason: 'Score contains a chord() token that cannot be transposed.' };
    }

    if (movedCount === 0) {
        return { ok: false, reason: 'chord() pattern has no chord roots to transpose.' };
    }
    return { ok: true, text: out, movedCount };
}

function calleeNameOf(source: string, callNode: SyntaxNode): string | null {
    const callee = callNode.firstChild;
    if (!callee) return null;
    if (callee.name === 'VariableName') return source.slice(callee.from, callee.to);
    if (callee.name === 'MemberExpression') {
        const prop = callee.lastChild;
        if (prop?.name === 'PropertyName') return source.slice(prop.from, prop.to);
    }
    return null;
}

function isInsideRelativeArithmetic(source: string, callNode: SyntaxNode): boolean {
    const argList = callNode.parent;
    const outerCall = argList?.parent;
    if (argList?.name !== 'ArgList' || outerCall?.name !== 'CallExpression') return false;
    const outerName = calleeNameOf(source, outerCall);
    return outerName === 'add' || outerName === 'sub';
}

function transposeTonalRegion(
    regionSource: string,
    delta: number,
    spelling: { lower: readonly string[]; upper: readonly string[] },
    roleHint?: InstrumentType | 'custom',
): { ok: true; code: string; moved: boolean } | { ok: false; reason: string } {
    if (!hasStemPattern(regionSource)) {
        return { ok: true, code: regionSource, moved: false };
    }

    const tree = javascriptLanguage.parser.parse(regionSource);
    const edits: TextEdit[] = [];
    let hasNote = false;
    let hasScale = false;
    let hasChord = false;
    let hasN = false;
    const soundLiterals: string[] = [];
    let failureReason: string | null = null;

    tree.iterate({
        enter(nodeRef) {
            if (failureReason) return false;
            if (nodeRef.name !== 'CallExpression') return;
            const call = nodeRef.node;
            const name = calleeNameOf(regionSource, call);
            if (!name) return;
            const argList = call.getChild('ArgList');

            if (name === 'freq') {
                failureReason = 'Score uses raw freq() values in Hz that cannot be transposed.';
                return false;
            }

            if (name === 's' || name === 'sound') {
                const str = extractStringArg(regionSource, argList);
                if (str) soundLiterals.push(str.body);
                return;
            }

            if (name === 'n') {
                hasN = true;
                return;
            }

            if (name === 'note') {
                if (isInsideRelativeArithmetic(regionSource, call)) {
                    // Relative interval e.g. .add(note(12)) stays untouched.
                    return false;
                }
                const str = extractStringArg(regionSource, argList);
                if (!str) {
                    failureReason = 'Score uses computed or numeric note() values that cannot be transposed.';
                    return false;
                }
                const shifted = transposeNoteMiniNotation(str.body, delta, spelling);
                if (!shifted.ok) {
                    failureReason = shifted.reason;
                    return false;
                }
                if (shifted.movedCount > 0) {
                    hasNote = true;
                    edits.push({ from: str.innerFrom, to: str.innerTo, insert: shifted.text });
                }
                return false;
            }

            if (name === 'scale') {
                const str = extractStringArg(regionSource, argList);
                if (!str) {
                    failureReason = 'Score uses a computed .scale() value that cannot be transposed.';
                    return false;
                }
                const shifted = transposeScaleMiniNotation(str.body, delta, spelling);
                if (!shifted.ok) {
                    failureReason = shifted.reason;
                    return false;
                }
                hasScale = true;
                edits.push({ from: str.innerFrom, to: str.innerTo, insert: shifted.text });
                return false;
            }

            if (name === 'chord') {
                const str = extractStringArg(regionSource, argList);
                if (!str) {
                    failureReason = 'Score uses a computed chord() value that cannot be transposed.';
                    return false;
                }
                const shifted = transposeChordMiniNotation(str.body, delta, spelling);
                if (!shifted.ok) {
                    failureReason = shifted.reason;
                    return false;
                }
                hasChord = true;
                edits.push({ from: str.innerFrom, to: str.innerTo, insert: shifted.text });
                return false;
            }
        },
    });

    if (failureReason) {
        return { ok: false, reason: failureReason };
    }

    // Detect unscaled `n("0 2 4")` on a tonal stem (where n() plays C-major degrees without .scale() or chord()).
    if (hasN && !hasScale && !hasChord && !hasNote) {
        const allDrumSamples = soundLiterals.length > 0 && soundLiterals.every((lit) => {
            const tokens = lit.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
            return tokens.length > 0 && tokens.every((tok) => UNPITCHED_DRUM_SOUND.test(tok));
        });
        if (!allDrumSamples || roleHint === 'bass' || roleHint === 'melody') {
            return {
                ok: false,
                reason: 'Score uses n() notes without .scale(), so its key cannot be moved safely.',
            };
        }
    }

    if (edits.length === 0) {
        return { ok: true, code: regionSource, moved: false };
    }

    edits.sort((a, b) => b.from - a.from);
    let updated = regionSource;
    for (const edit of edits) {
        updated = updated.slice(0, edit.from) + edit.insert + updated.slice(edit.to);
    }
    return { ok: true, code: updated, moved: updated !== regionSource };
}

/** Pure helper: safely apply a synth timbre seed to the targeted melodic/bass stem without touching drums. */
export function applyOledGardenTimbreSeed(
    code: string,
    synth: string,
    selectedStem: InstrumentType | null,
): string {
    const score = readWorkstationScore(code);
    const tonalCandidates: InstrumentType[] = ['melody', 'bass', 'voice', 'fx'];
    const targetStem =
        (selectedStem && selectedStem !== 'drums' && hasStemPattern(score.tracks[selectedStem]) ? selectedStem : null) ??
        tonalCandidates.find((role) => hasStemPattern(score.tracks[role])) ??
        null;

    if (targetStem) {
        const current = score.tracks[targetStem];
        const updated = /\.s\(\s*["'][^"']+["']\s*\)/.test(current)
            ? current.replace(/\.s\(\s*(["'])[^"']+\1\s*\)/, `.s("${synth}")`)
            : `(${current}).s("${synth}")`;
        return printWorkstationScore({ ...score.tracks, [targetStem]: updated }, score.customCode);
    }

    if (/\.s\(\s*["'][^"']+["']\s*\)/.test(code)) {
        return code.replace(/\.s\(\s*(["'])[^"']+\1\s*\)/, `.s("${synth}")`);
    }
    return `${code}\n// seed: ${synth}`;
}

export type OledTransposeResult =
    | { ok: true; code: string; moved: boolean }
    | { ok: false; code: string; reason: string };

/**
 * Transpose tonal stems (`note(...)`, `.scale(...)`, `chord(...)`) between root keys while never
 * touching `drums`. If any tonal stem contains an expression that cannot be safely moved, leaves
 * the entire score untouched and returns `{ ok: false, reason }` so the display can say why.
 */
export function tryTransposeOledScoreToKey(code: string, fromKey: string, toKey: string): OledTransposeResult {
    let delta = rootSemitoneOfKey(toKey) - rootSemitoneOfKey(fromKey);
    if (delta > 6) delta -= 12;
    if (delta < -6) delta += 12;
    if (delta === 0) {
        return { ok: true, code, moved: false };
    }

    const spelling = choosePitchSpelling(toKey);
    const score = readWorkstationScore(code);
    const hasUnpackedTracks = (['drums', 'bass', 'melody', 'voice', 'fx'] as const).some((stem) =>
        hasStemPattern(score.tracks[stem]),
    );

    if (hasUnpackedTracks) {
        const tonalRoles: InstrumentType[] = ['bass', 'melody', 'voice', 'fx'];
        const nextTracks = { ...score.tracks };
        let anyMoved = false;

        for (const role of tonalRoles) {
            if (!hasStemPattern(nextTracks[role])) continue;
            const res = transposeTonalRegion(nextTracks[role], delta, spelling, role);
            if (!res.ok) return { ok: false, code, reason: res.reason };
            nextTracks[role] = res.code;
            if (res.moved) anyMoved = true;
        }

        let nextCustom = score.customCode;
        if (hasStemPattern(nextCustom)) {
            const customRes = transposeTonalRegion(nextCustom, delta, spelling, 'custom');
            if (!customRes.ok) return { ok: false, code, reason: customRes.reason };
            nextCustom = customRes.code;
            if (customRes.moved) anyMoved = true;
        }

        if (!anyMoved) {
            return { ok: false, code, reason: 'No pitched notes, scales, or chords in this score to transpose.' };
        }
        return { ok: true, code: printWorkstationScore(nextTracks, nextCustom), moved: true };
    }

    // Handle multi-statement / `$: ...` scores and freeform Strudel expressions in place,
    // skipping any statement preceded by a `// drums` role comment.
    const topTree = javascriptLanguage.parser.parse(code);
    const statementEdits: TextEdit[] = [];
    let pendingRole: string | null = null;
    let anyStatementMoved = false;

    for (let child = topTree.topNode.firstChild; child; child = child.nextSibling) {
        if (child.name === 'LineComment') {
            const text = code.slice(child.from, child.to);
            const roleMatch = /^\/\/\s*(?:\d+\.\s*)?(drums|bass|melody|voice|fx)\b/i.exec(text.trim());
            if (roleMatch) pendingRole = roleMatch[1].toLowerCase();
            continue;
        }
        if (child.name === 'BlockComment') continue;

        const role = pendingRole;
        pendingRole = null;
        if (role === 'drums') continue;

        // For `$: expr`, transpose only the body after `$:` so label syntax stays intact.
        let targetFrom = child.from;
        const targetTo = child.to;
        if (child.name === 'LabeledStatement') {
            const colonIdx = code.indexOf(':', child.from);
            if (colonIdx >= 0 && colonIdx + 1 < child.to) {
                targetFrom = colonIdx + 1;
            }
        }
        const slice = code.slice(targetFrom, targetTo);
        const roleHint = (role === 'bass' || role === 'melody' || role === 'voice' || role === 'fx') ? role : 'custom';
        const res = transposeTonalRegion(slice, delta, spelling, roleHint);
        if (!res.ok) return { ok: false, code, reason: res.reason };
        if (res.moved) {
            anyStatementMoved = true;
            statementEdits.push({ from: targetFrom, to: targetTo, insert: res.code });
        }
    }

    if (!anyStatementMoved) {
        return { ok: false, code, reason: 'No pitched notes, scales, or chords in this score to transpose.' };
    }

    statementEdits.sort((a, b) => b.from - a.from);
    let out = code;
    for (const edit of statementEdits) {
        out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to);
    }
    return { ok: true, code: out, moved: out !== code };
}

/** Pure string-returning helper: transposes tonal stems or returns `code` unchanged when unmovable. */
export function transposeOledScoreToKey(code: string, fromKey: string, toKey: string): string {
    return tryTransposeOledScoreToKey(code, fromKey, toKey).code;
}
