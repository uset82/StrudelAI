import { parse } from 'acorn';
import type { InstrumentType } from '@/types/sonic';

export const CODE_STEMS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
export const CODE_ORBITS: Record<InstrumentType, number> = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 };
const labels: Record<string, InstrumentType> = {
    drums: 'drums', bass: 'bass', melody: 'melody', voice: 'voice', vocals: 'voice', fx: 'fx', atmosphere: 'fx',
};

/** Exact ranges of labelled top-level stack arguments. Never guess at the role of arbitrary JavaScript. */
export function readCodeMixerStack(source: string) {
    if (!source.includes('//') || /\.\s*orbit\s*\(/.test(source)) return null;
    try {
        const { body } = parse(source, { ecmaVersion: 'latest' });
        if (body.length !== 1 || body[0].type !== 'ExpressionStatement') return null;
        const stack = body[0].expression;
        if (stack.type !== 'CallExpression' || stack.callee.type !== 'Identifier' || stack.callee.name !== 'stack') return null;
        const parts: Array<{ stem: InstrumentType; start: number; end: number }> = [];
        let cursor = stack.callee.end;
        let firstHeader = -1;
        for (const arg of stack.arguments) {
            const prefix = source.slice(cursor, arg.start);
            const header = prefix.match(/\/\/\s*(?:\d+\s*[.:-]\s*)?(drums|bass|melody|voice|vocals|fx|atmosphere)\s*\r?\n\s*\(*\s*$/i);
            if (!header || !(arg.type === 'CallExpression' || (arg.type === 'Identifier' && arg.name === 'silence'))) return null;
            if (!parts.length) firstHeader = cursor + header.index!;
            parts.push({ stem: labels[header[1].toLowerCase()], start: arg.start, end: arg.end });
            cursor = arg.end;
        }
        return { parts, firstHeader };
    } catch {
        return null;
    }
}

/** Only the playback copy gets orbit assignments. Ambiguous programs keep all authored routing. */
export function routeCodeMixerSource(source: string) {
    const stack = readCodeMixerStack(source);
    if (!stack) return { code: source, stems: [] as InstrumentType[] };
    let code = source;
    for (const { start, end, stem } of stack.parts.slice().reverse()) {
        code = code.slice(0, start) + '(' + code.slice(start, end) + ').orbit(' + CODE_ORBITS[stem] + ')' + code.slice(end);
    }
    return { code, stems: [...new Set(stack.parts.map(part => part.stem))] };
}
