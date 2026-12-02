import { javascriptLanguage } from '@codemirror/lang-javascript';
import type { InstrumentType } from '@/types/sonic';

export const SCORE_STEMS = ['drums', 'bass', 'melody', 'voice', 'fx'] as const;
export type StemPatterns = Record<InstrumentType, string>;

export function silentTracks(): StemPatterns {
    return { drums: 'silence', bass: 'silence', melody: 'silence', voice: 'silence', fx: 'silence' };
}

export function hasStemPattern(source?: string): boolean {
    const trimmed = source?.trim();
    return Boolean(trimmed && !/^(?:silence|s\(\s*(["'])~\1\s*\))\s*;?$/i.test(trimmed));
}

export function printWorkstationScore(tracks: Partial<StemPatterns>, customCode = ''): string {
    const sections = SCORE_STEMS.filter(stem => hasStemPattern(tracks[stem])).map(stem =>
        `  // ${stem}\n  ${tracks[stem]!.trim().replace(/^expr:\s*/, '').replace(/;+$/, '')}`);
    if (hasStemPattern(customCode)) {
        if (!sections.length) return customCode;
        sections.unshift(`  // Custom code\n  ${customCode.trim().replace(/;+$/, '')}`);
    }
    return sections.length ? `stack(\n${sections.join(',\n')}\n)` : 'silence';
}

/** Only unpack a complete, role-labelled stack. Arbitrary user patterns stay intact. */
export function readWorkstationScore(source: string): { tracks: StemPatterns; customCode: string } {
    const direct = { tracks: silentTracks(), customCode: source };
    const tree = javascriptLanguage.parser.parse(source);
    const top = tree.topNode;
    const statements = top.getChildren('ExpressionStatement');
    const call = statements[0]?.firstChild;
    if (statements.length !== 1 || call?.name !== 'CallExpression'
        || call.firstChild?.name !== 'VariableName'
        || source.slice(call.firstChild.from, call.firstChild.to) !== 'stack') return direct;
    for (let node = top.firstChild; node; node = node.nextSibling) {
        if (!['LineComment', 'BlockComment', 'ExpressionStatement'].includes(node.name)) return direct;
    }
    const args = call.getChild('ArgList');
    if (!args || args.lastChild?.name !== ')') return direct;
    const tracks = silentTracks();
    let customCode = '';
    const assigned = new Set<string>();
    let role: InstrumentType | 'custom code' | null = null;
    for (let node = args.firstChild; node; node = node.nextSibling) {
        if (['(', ')', ','].includes(node.name)) continue;
        const value = source.slice(node.from, node.to);
        if (node.name === 'LineComment') {
            const label = value.match(/^\/\/\s*(?:\d+\.\s*)?(drums|bass|melody|voice|fx|custom code)\s*$/i);
            if (label) role = label[1].toLowerCase() as InstrumentType | 'custom code';
            continue;
        }
        if (node.name === 'BlockComment') continue;
        if (!role || assigned.has(role)) return direct;
        assigned.add(role);
        if (role === 'custom code') customCode = value;
        else tracks[role] = value;
        role = null;
    }
    return assigned.size && !role ? { tracks, customCode } : direct;
}
