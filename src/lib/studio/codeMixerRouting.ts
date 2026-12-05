import { parse } from 'acorn';
import type { InstrumentType } from '@/types/sonic';

export const CODE_STEMS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
export const CODE_ORBITS: Record<InstrumentType, number> = { drums: 96, bass: 97, melody: 98, voice: 99, fx: 100 };
const labels: Record<string, InstrumentType> = {
    drums: 'drums', bass: 'bass', melody: 'melody', voice: 'voice', vocals: 'voice', fx: 'fx', atmosphere: 'fx',
};

/** Only the playback copy gets orbit assignments. Ambiguous programs keep all authored routing. */
export function routeCodeMixerSource(source: string) {
    const original = { code: source, stems: [] as InstrumentType[] };
    if (!source.includes('//') || /\.\s*orbit\s*\(/.test(source)) return original;
    try {
        const { body } = parse(source, { ecmaVersion: 'latest' });
        if (body.length !== 1 || body[0].type !== 'ExpressionStatement') return original;
        const stack = body[0].expression;
        if (stack.type !== 'CallExpression' || stack.callee.type !== 'Identifier' || stack.callee.name !== 'stack') return original;
        const stems = new Set<InstrumentType>();
        let cursor = stack.callee.end;
        let code = '';
        let copied = 0;
        for (const arg of stack.arguments) {
            const prefix = source.slice(cursor, arg.start);
            const header = prefix.match(/\/\/\s*(?:\d+\s*[.:-]\s*)?(drums|bass|melody|voice|vocals|fx|atmosphere)\s*\r?\n\s*\(*\s*$/i);
            if (!header || arg.type !== 'CallExpression') return original;
            const stem = labels[header[1].toLowerCase()];
            stems.add(stem);
            code += source.slice(copied, arg.start) + '(' + source.slice(arg.start, arg.end) + ').orbit(' + CODE_ORBITS[stem] + ')';
            cursor = copied = arg.end;
        }
        return { code: code + source.slice(copied), stems: [...stems] };
    } catch {
        return original;
    }
}
