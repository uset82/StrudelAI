import { parseExpressionAt, type CallExpression, type Expression } from 'acorn';
import { parseCodeStemSections } from './codeStemSections';

export interface StrudelHygieneOptions {
    /** Repair off-by-one 4/4 step grids (7 -> 8, 15 -> 16, 31 -> 32). Defaults to true. */
    repairGrid?: boolean;
    meter?: '4/4' | '3/4';
}

const SURFACE_REPAIRS: ReadonlyArray<readonly [pattern: RegExp, replacement: string]> = [
    [/\bset(?:cpm|cps)\s*\([^()]*\)\s*;?/gi, ''],
    [/\.(?:bank|slider|_pianoroll|analyze|cpm)\s*\([^()]*\)/gi, ''],
    [/\.reverb(?=\s*\()/g, '.room'],
    [/\.(?:volume|amp)(?=\s*\()/g, '.gain'],
    [/\.lowpass(?=\s*\()/g, '.lpf'],
    [/\.highpass(?=\s*\()/g, '.hpf'],
    [/\.bandpass(?=\s*\()/g, '.bpf'],
];

/** Convert LilyPond pitch names (bes3, ees4, fis4, aes2, as2) inside a mini-notation string to Strudel #/b names. */
export function normalizeLilyPondNotes(mini: string): string {
    return mini
        .replace(/\bees(-1|[0-8])?\b/gi, (_, oct = '') => `eb${oct}`)
        .replace(/\bas(-1|[0-8])?\b/gi, (_, oct = '') => `ab${oct}`)
        .replace(/\b([a-df-g])es(-1|[0-8])?\b/gi, (_, letter: string, oct = '') => `${letter}b${oct}`)
        .replace(/\b([a-g])is(-1|[0-8])?\b/gi, (_, letter: string, oct = '') => `${letter}#${oct}`);
}

export function normalizeStrudelSurface(raw: string): string {
    let text = raw.trim();
    if (text.startsWith('```')) {
        text = text.replace(/^```(?:javascript|js|ts|strudel)?\s*/i, '').replace(/\s*```$/, '').trim();
    }
    text = text.replace(/^expr:\s*/i, '').replace(/;+\s*$/, '').trim();
    for (const [pattern, replacement] of SURFACE_REPAIRS) {
        text = text.replace(pattern, replacement);
    }
    // Normalize LilyPond accidentals only inside note(...) mini-notation strings.
    text = text.replace(
        /(\bnote\(\s*(?:m\(\s*)?)(['"])((?:\\.|(?!\2)[^\\])*)\2/g,
        (_, prefix: string, quote: string, body: string) => `${prefix}${quote}${normalizeLilyPondNotes(body)}${quote}`,
    );
    return text.replace(/;+\s*$/, '').trim();
}

/** Count top-level mini-notation steps, respecting [...], <...>, (...), {...} groups and @/! weights. */
export function countMiniNotationSteps(body: string): number {
    const polymeter = /^\s*\{[^]*\}%(\d+)\s*$/.exec(body);
    if (polymeter) return Number(polymeter[1]);
    let depth = 0;
    let token = '';
    let count = 0;
    for (const ch of `${body} `) {
        if ('[<({'.includes(ch)) depth++;
        else if (']>)}'.includes(ch)) depth = Math.max(0, depth - 1);
        if (depth > 0 || !/\s/.test(ch)) {
            token += ch;
            continue;
        }
        if (token) {
            const weight = /[@!](\d+(?:\.\d+)?)$/.exec(token)?.[1];
            count += weight ? Number(weight) : 1;
        }
        token = '';
    }
    return count;
}

function hasTopLevelComma(body: string): boolean {
    let depth = 0;
    for (const ch of body) {
        if ('[<({'.includes(ch)) depth++;
        else if (']>)}'.includes(ch)) depth = Math.max(0, depth - 1);
        else if (ch === ',' && depth === 0) return true;
    }
    return false;
}

function isTopLevelAlternation(body: string): boolean {
    const trimmed = body.trim();
    if (!trimmed.startsWith('<') || !trimmed.endsWith('>')) return false;
    let depth = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '<') depth++;
        else if (ch === '>') {
            depth--;
            if (depth === 0 && i < trimmed.length - 1) return false;
        }
    }
    return true;
}

function hasOddCycleFactor(code: string): boolean {
    for (const match of code.matchAll(/\.(?:slow|fast)\(\s*(\d+(?:\.\d+)?)\s*\)/g)) {
        const factor = Number(match[1]);
        if (!Number.isFinite(factor) || factor <= 0) continue;
        // Power-of-two factors (0.5, 1, 2, 4, 8, 16) belong to binary 4/4 phrasing; odd factors (3, 5, 6, 7) are intentional meters.
        const log2 = Math.log2(factor);
        if (Math.abs(log2 - Math.round(log2)) > 1e-6) return true;
    }
    return false;
}

function padOffByOneBinaryGrid(body: string): string {
    if (!body.trim() || hasTopLevelComma(body) || /^\s*\{/.test(body)) return body;
    if (isTopLevelAlternation(body)) {
        // Repair bracketed sub-bars inside <[bar1] [bar2]> when one bar is 7, 15, or 31 steps.
        return body.replace(/\[([^\][<>]+)\]/g, (full, inner: string) => {
            if (hasTopLevelComma(inner)) return full;
            const steps = countMiniNotationSteps(inner);
            if (steps === 7 || steps === 15 || steps === 31) return `[${inner.trim()} ~]`;
            return full;
        });
    }
    const steps = countMiniNotationSteps(body);
    if (steps === 7 || steps === 15 || steps === 31) {
        return `${body.trim()} ~`;
    }
    return body;
}

export function repairOffByOneGridSteps(code: string, meter: '4/4' | '3/4' = '4/4'): string {
    if (meter !== '4/4' || hasOddCycleFactor(code)) return code;
    return code.replace(
        /(\b(?:s|sound|note|n)\(\s*(?:m\(\s*)?)(['"])((?:\\.|(?!\2)[^\\])*)\2/g,
        (_, prefix: string, quote: string, body: string) => `${prefix}${quote}${padOffByOneBinaryGrid(body)}${quote}`,
    );
}

function parseFullExpression(code: string): Expression | null {
    const trimmed = code.trim();
    if (!trimmed) return null;
    try {
        const expr = parseExpressionAt(trimmed, 0, { ecmaVersion: 2022 });
        if (trimmed.slice(expr.end).trim() !== '') return null;
        return expr;
    } catch {
        return null;
    }
}

function isBareStackCall(node: Expression): boolean {
    return (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'stack' &&
        node.arguments.every(arg => arg.type !== 'SpreadElement')
    );
}

function isSilentMiniBody(body: string): boolean {
    const stripped = body.replace(/[\s~[\]<>()|,]/g, '').replace(/[@!*\/]\d+(?:\.\d+)?/g, '');
    return stripped.length === 0;
}

function hasOuterZeroGain(node: Expression, code: string): boolean {
    let cursor: Expression = node;
    while (cursor.type === 'CallExpression' && cursor.callee.type === 'MemberExpression') {
        const prop = code.slice(cursor.callee.property.start, cursor.callee.property.end);
        if ((prop === 'gain' || prop === 'postgain' || prop === 'velocity') && cursor.arguments.length === 1) {
            const argText = code.slice(cursor.arguments[0].start, cursor.arguments[0].end).trim();
            if (/^0(?:\.0*)?$/.test(argText)) return true;
        }
        if (cursor.callee.object.type === 'Super') break;
        cursor = cursor.callee.object;
    }
    return false;
}

/** True when a single leaf layer produces zero audible output (silence, outer .gain(0), or all-rest prefix source). */
export function isDeadStrudelLayer(code: string): boolean {
    const trimmed = code.trim();
    if (!trimmed || trimmed === 'silence') return true;
    const expr = parseFullExpression(trimmed);
    if (expr) {
        if (hasOuterZeroGain(expr, trimmed)) return true;
        if (
            expr.type === 'CallExpression' &&
            expr.callee.type === 'Identifier' &&
            ['stack', 'slowcat', 'fastcat', 'cat', 'sequence', 'seq', 'arrange'].includes(expr.callee.name)
        ) {
            return false;
        }
    } else if (/\.(?:gain|postgain|velocity)\(\s*0(?:\.0*)?\s*\)\s*$/.test(trimmed)) {
        return true;
    }
    const prefixSources = [...trimmed.matchAll(/(?<!\.)\b(?:s|sound|note|n)\(\s*(?:m\(\s*)?(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)?\s*\)/g)];
    if (prefixSources.length > 0 && prefixSources.every(match => isSilentMiniBody(match[2]))) {
        return true;
    }
    return false;
}

function canonicalLayerKey(code: string): { exact: string; withoutGain: string; gainValue: number } {
    const singleQuoted = code
        .replace(/\bnote\(\s*m\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)\s*\)/g, 'note("$2")')
        .replace(/'((?:\\.|[^'\\])*)'/g, (_, inner: string) => `"${inner.replace(/"/g, '\\"')}"`)
        .replace(/\s+/g, '');
    let gainValue = 0.8;
    const gainMatch = /\.gain\((\d*\.?\d+)\)/.exec(singleQuoted);
    if (gainMatch) gainValue = Number(gainMatch[1]);
    const withoutGain = singleQuoted.replace(/\.gain\(\d*\.?\d+\)/g, '');
    return { exact: singleQuoted, withoutGain, gainValue };
}

function cleanAstNode(source: string, node: Expression): string {
    if (node.type === 'CallExpression' && isBareStackCall(node)) {
        let structuralChange = false;
        const rawChildren: string[] = [];
        for (const arg of node.arguments) {
            const origArg = source.slice(arg.start, arg.end).trim();
            const cleanedChild = cleanAstExpression(origArg);
            if (cleanedChild !== origArg) structuralChange = true;
            const parsedChild = parseFullExpression(cleanedChild);
            if (parsedChild && parsedChild.type === 'CallExpression' && isBareStackCall(parsedChild)) {
                structuralChange = true;
                for (const nestedArg of parsedChild.arguments) {
                    rawChildren.push(cleanedChild.slice(nestedArg.start, nestedArg.end).trim());
                }
            } else {
                rawChildren.push(cleanedChild.trim());
            }
        }

        const liveChildren = rawChildren.filter(child => !isDeadStrudelLayer(child));
        if (liveChildren.length !== rawChildren.length) structuralChange = true;
        if (liveChildren.length === 0) return 'silence';

        // Deduplicate exact and phase-identical (same notes/sound/modifiers differing only by numeric .gain) layers.
        const deduped: Array<{ code: string; key: ReturnType<typeof canonicalLayerKey> }> = [];
        for (const child of liveChildren) {
            const key = canonicalLayerKey(child);
            const existingIdx = deduped.findIndex(
                item => item.key.exact === key.exact || item.key.withoutGain === key.withoutGain,
            );
            if (existingIdx === -1) {
                deduped.push({ code: child, key });
            } else {
                structuralChange = true;
                if (key.gainValue > deduped[existingIdx].key.gainValue) {
                    deduped[existingIdx] = { code: child, key };
                }
            }
        }

        if (deduped.length === 0) return 'silence';
        if (deduped.length === 1) return deduped[0].code;
        if (!structuralChange) return source.slice(node.start, node.end).trim();

        const items = deduped.map(d => d.code);
        const totalLen = items.reduce((sum, item) => sum + item.length, 0);
        const multiline = items.some(item => item.includes('\n')) || totalLen > 96;
        return multiline ? `stack(\n  ${items.join(',\n  ')}\n)` : `stack(${items.join(', ')})`;
    }

    if (node.type === 'CallExpression') {
        const callNode: CallExpression = node;
        const memberObj =
            callNode.callee.type === 'MemberExpression' && callNode.callee.object.type !== 'Super'
                ? callNode.callee.object
                : null;
        const origObjectText = memberObj ? source.slice(memberObj.start, memberObj.end).trim() : '';
        const cleanedObjectText = memberObj ? cleanAstNode(source, memberObj) : '';
        let changed = Boolean(memberObj && cleanedObjectText !== origObjectText);
        const cleanedArgs = callNode.arguments.map(arg => {
            const orig = source.slice(arg.start, arg.end).trim();
            if (arg.type === 'SpreadElement') return orig;
            const next = cleanAstExpression(orig);
            if (next !== orig) changed = true;
            return next;
        });
        if (!changed) return source.slice(callNode.start, callNode.end).trim();
        const calleeText =
            callNode.callee.type === 'MemberExpression' && memberObj
                ? `${cleanedObjectText}.${source.slice(callNode.callee.property.start, callNode.callee.property.end)}`
                : source.slice(callNode.callee.start, callNode.callee.end);
        return `${calleeText}(${cleanedArgs.join(', ')})`;
    }

    return source.slice(node.start, node.end).trim();
}

function cleanAstExpression(code: string): string {
    const trimmed = code.trim();
    if (!trimmed || isDeadStrudelLayer(trimmed)) return 'silence';
    const expr = parseFullExpression(trimmed);
    if (!expr) return trimmed;
    const cleaned = cleanAstNode(trimmed, expr);
    return isDeadStrudelLayer(cleaned) ? 'silence' : cleaned;
}

/** Clean a single Strudel stem expression (flattening nested stacks, pruning dead .gain(0)/rest layers, repairing off-by-one 4/4 step grids). */
export function cleanStrudelStem(code: string, options: StrudelHygieneOptions = {}): string {
    const trimmed = code.trim();
    if (!trimmed || trimmed === 'silence') return 'silence';
    let next = normalizeStrudelSurface(trimmed);
    if (!next || next === 'silence') return 'silence';
    if (options.repairGrid !== false) {
        next = repairOffByOneGridSteps(next, options.meter ?? '4/4');
    }
    return cleanAstExpression(next);
}

/** Extract flat top-level layers from a stem (unwrapping any bare top-level stack(...)). */
export function extractTopLevelStackItems(code: string): string[] {
    const cleaned = cleanStrudelStem(code, { repairGrid: false });
    if (!cleaned || cleaned === 'silence') return [];
    const expr = parseFullExpression(cleaned);
    if (expr && expr.type === 'CallExpression' && isBareStackCall(expr)) {
        return expr.arguments.map(arg => cleaned.slice(arg.start, arg.end).trim()).filter(Boolean);
    }
    return [cleaned];
}

/** Clean a full multi-stem editor score while preserving stem comment headers, or clean a single stem expression directly. */
export function cleanStrudelScore(source: string, options: StrudelHygieneOptions = {}): string {
    const trimmed = source.trim();
    if (!trimmed) return source;
    const sections = parseCodeStemSections(source);
    const hasCommentHeaders = source.split('\n').some(line => line.trim().startsWith('//'));
    if (!sections.length || !hasCommentHeaders) {
        return cleanStrudelStem(source, options);
    }

    const lines = source.split('\n');
    // Process sections bottom-up so line replacements never invalidate earlier line indices.
    for (let idx = sections.length - 1; idx >= 0; idx--) {
        const section = sections[idx];
        if (section.bodyStartLine > section.endLine) continue;
        const rawSlice = lines.slice(section.bodyStartLine, section.endLine + 1).join('\n');
        const indent = /^(\s*)/.exec(lines[section.bodyStartLine] ?? '')?.[1] ?? '  ';
        const hasTrailingComma = /,\s*$/.test(rawSlice.trim());
        const bodyExpr = rawSlice.trim().replace(/,\s*$/, '');
        if (!bodyExpr) continue;
        const cleaned = cleanStrudelStem(bodyExpr, options);
        const indented = cleaned
            .split('\n')
            .map((line, i) => (i === 0 ? `${indent}${line}` : `${indent}${line}`))
            .join('\n') + (hasTrailingComma ? ',' : '');
        lines.splice(section.bodyStartLine, section.endLine - section.bodyStartLine + 1, ...indented.split('\n'));
    }
    return lines.join('\n');
}
