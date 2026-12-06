import type { InstrumentType } from '@/types/sonic';

export interface CodeStemSection {
    track: InstrumentType;
    label: string;
    headerLine: number;
    bodyStartLine: number;
    endLine: number;
}

export interface VibeCoderSyntaxReport {
    valid: boolean;
    message: string;
    activePatterns: number;
    repair?: string;
}

const HEADER_RULES: Array<{ pattern: RegExp; track: InstrumentType; label: string }> = [
    { pattern: /\b(?:drums?|perc(?:ussion)?|kick|beat|rhythm)\b/i, track: 'drums', label: 'Drums' },
    { pattern: /\b(?:bass(?:line)?|sub)\b/i, track: 'bass', label: 'Bass' },
    { pattern: /\b(?:melod(?:y|ies)|lead|chord|piano|rhodes|synth|guitar|arp)\b/i, track: 'melody', label: 'Melody' },
    { pattern: /\b(?:voice|vocal|choir|vox)\b/i, track: 'voice', label: 'Voice' },
    { pattern: /\b(?:fx|atmosphere|atmos|pad|ambient|texture|noise|reverb)\b/i, track: 'fx', label: 'FX' },
];

/**
 * Parses stem sections in a Strudel stack buffer (e.g. `// 01 -- DRUMS`, `// 2. Bass`)
 * to power pulsing gutter activity LEDs, branch-to-code navigation, and the inline AI draft frame.
 */
export function parseCodeStemSections(source: string): CodeStemSection[] {
    const lines = source.split('\n');
    const rawHeaders: Array<{ line: number; track: InstrumentType; label: string }> = [];

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (!trimmed.startsWith('//')) continue;
        for (const rule of HEADER_RULES) {
            if (rule.pattern.test(trimmed)) {
                const prev = rawHeaders.at(-1);
                if (prev && prev.track === rule.track && i - prev.line <= 2) {
                    // Merge adjacent duplicate comment headers for the same stem
                    break;
                }
                rawHeaders.push({ line: i, track: rule.track, label: rule.label });
                break;
            }
        }
    }

    if (rawHeaders.length === 0) {
        // Fallback heuristic when a user pastes comment-free Strudel code
        const inferred: CodeStemSection[] = [];
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (/\bs\s*\(\s*["'`][^"'`]*(?:bd|sd|hh|cp|oh|cr|tr909|909|808)/i.test(line) && !inferred.some(s => s.track === 'drums')) {
                inferred.push({ track: 'drums', label: 'Drums', headerLine: i, bodyStartLine: i, endLine: Math.min(lines.length - 1, i + 2) });
            } else if (/\bnote\s*\(\s*["'`][^"'`]*[a-g][#b]?[12]\b/i.test(line) && !inferred.some(s => s.track === 'bass')) {
                inferred.push({ track: 'bass', label: 'Bass', headerLine: i, bodyStartLine: i, endLine: Math.min(lines.length - 1, i + 3) });
            } else if (/\bnote\s*\(\s*["'`][^"'`]*[a-g][#b]?[3-6]\b/i.test(line) && !inferred.some(s => s.track === 'melody')) {
                inferred.push({ track: 'melody', label: 'Melody', headerLine: i, bodyStartLine: i, endLine: Math.min(lines.length - 1, i + 3) });
            } else if (/\bs\s*\(\s*["'`](?:pink|brown|white|noise|wind|pad)/i.test(line) && !inferred.some(s => s.track === 'fx')) {
                inferred.push({ track: 'fx', label: 'FX', headerLine: i, bodyStartLine: i, endLine: Math.min(lines.length - 1, i + 2) });
            }
        }
        return inferred;
    }

    const sections: CodeStemSection[] = [];
    for (let idx = 0; idx < rawHeaders.length; idx++) {
        const current = rawHeaders[idx];
        const nextHeaderLine = idx + 1 < rawHeaders.length ? rawHeaders[idx + 1].line : lines.length;

        // Locate first non-empty code line after one or more comment header lines
        let bodyStart = current.line + 1;
        while (bodyStart < nextHeaderLine && (!lines[bodyStart].trim() || lines[bodyStart].trim().startsWith('//'))) {
            bodyStart++;
        }
        if (bodyStart >= nextHeaderLine) bodyStart = current.line;

        // Trim trailing blank lines or closing outer stack ')'
        let end = nextHeaderLine - 1;
        while (end > bodyStart) {
            const t = lines[end].trim();
            if (!t || (idx === rawHeaders.length - 1 && t === ')')) {
                end--;
            } else {
                break;
            }
        }

        sections.push({
            track: current.track,
            label: current.label,
            headerLine: current.line,
            bodyStartLine: bodyStart,
            endLine: Math.max(bodyStart, end),
        });
    }

    return sections;
}

/**
 * Lightweight deterministic client-side syntax check matching StrudelAI's validation rules.
 * Runs synchronously without spawning Workers or creating an AudioContext.
 */
export function validateVibeCoderSyntax(source: string): VibeCoderSyntaxReport {
    const trimmed = source.trim();
    if (!trimmed) {
        return { valid: false, message: 'Buffer empty', activePatterns: 0 };
    }

    const sections = parseCodeStemSections(source);
    const activePatterns = Math.max(
        sections.length,
        (source.match(/\b(?:s|sound|note|n)\s*\(/g) ?? []).length > 0 ? 1 : 0,
    );

    const stack: string[] = [];
    const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    let quote: string | null = null;
    let inLineComment = false;
    let inBlockComment = false;
    const unsupportedHelper = /\.bank\s*\(|\.slider\s*\(|\banalyze\s*\(/iy;
    let hasUnsupportedHelper = false;

    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        const next = trimmed[i + 1];

        if (inBlockComment) {
            if (ch === '*' && next === '/') { inBlockComment = false; i++; }
            continue;
        }
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (quote) {
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i++;
            continue;
        }
        if (ch === '/' && next === '/') {
            inLineComment = true;
            i++;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === '.' || ch === 'a' || ch === 'A') {
            unsupportedHelper.lastIndex = i;
            if (unsupportedHelper.test(trimmed)) hasUnsupportedHelper = true;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            stack.push(ch);
        } else if (ch === ')' || ch === ']' || ch === '}') {
            if (stack.pop() !== pairs[ch]) {
                return { valid: false, message: `Unmatched '${ch}'`, activePatterns };
            }
        }
    }

    if (inBlockComment) return { valid: false, message: 'Unclosed block comment', activePatterns };
    if (quote) {
        return { valid: false, message: 'Unterminated string literal', activePatterns };
    }
    if (stack.length > 0) {
        const closing: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
        const suffix = stack.slice().reverse().map(open => closing[open]).join('');
        const repair = source + (inLineComment ? '\n' : '') + suffix;
        return { valid: false, message: `Unclosed '${stack[stack.length - 1]}'`, activePatterns, repair };
    }
    if (hasUnsupportedHelper) {
        return { valid: false, message: 'Unsupported Strudel helper', activePatterns };
    }

    return { valid: true, message: 'Syntax valid', activePatterns };
}
