import { parse } from 'acorn';
import type { InstrumentType } from '@/types/sonic';
import { validateStrudelDraft, type StudioDraftDiagnostic } from './strudelDraft';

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

/**
 * Checks a whole score: every labelled stem by itself, or the one expression it consists of.
 * Lines and columns are those of the score.
 */
export function checkCodeScore(source: string): Array<{ trackId?: InstrumentType; diagnostics: StudioDraftDiagnostic[] }> {
    const parts = readCodeMixerStack(source)?.parts;
    if (!parts?.length) {
        const checked = validateStrudelDraft(source);
        return checked.ok ? [] : [{ diagnostics: checked.diagnostics }];
    }
    return parts.flatMap(({ stem, start, end }) => {
        const checked = validateStrudelDraft(source.slice(start, end));
        if (checked.ok) return [];
        const before = source.slice(0, start);
        const lines = before.split('\n').length - 1, columns = start - before.lastIndexOf('\n') - 1;
        return [{ trackId: stem, diagnostics: checked.diagnostics.map(({ line, column, message }) =>
            ({ line: line + lines, column: line === 1 ? column + columns : column, message })) }];
    });
}

/** Extract the five canonical track bodies from a labelled Code stack (F-007a). */
export function extractCodeMixerTracks(source: string): Record<InstrumentType, string> | null {
    const empty: Record<InstrumentType, string> = { drums: '', bass: '', melody: '', voice: '', fx: '' };
    const trimmed = source.trim();
    if (!trimmed || trimmed === 'silence') return empty;
    const stack = readCodeMixerStack(source);
    if (!stack || !stack.parts.length) return null;
    const seen = new Set<InstrumentType>();
    for (const part of stack.parts) {
        if (seen.has(part.stem)) return null;
        seen.add(part.stem);
        empty[part.stem] = source.slice(part.start, part.end);
    }
    return empty;
}

const stemsOf = new Map<string, readonly InstrumentType[]>();
/** The labelled tracks of a score. Remembered, because a set asks about the same scores for each of its moves. */
export function scoreStems(source: string): readonly InstrumentType[] {
    let stems = stemsOf.get(source);
    if (!stems) {
        stems = readCodeMixerStack(source)?.parts.map(part => part.stem) ?? [];
        if (stemsOf.size >= 64) stemsOf.clear();
        stemsOf.set(source, stems);
    }
    return stems;
}

export type ReplaceCodeSectionResult =
    | { ok: true; source: string; normalizedBody: string; before: string }
    | { ok: false; reason: string; diagnostics?: StudioDraftDiagnostic[] };

/**
 * Validate a Strudel draft body and splice it into the named labelled section
 * of a Code editor stack (F-007b). Never guesses on arbitrary unlabelled code.
 */
export function replaceCodeMixerSection(
    source: string,
    trackId: InstrumentType,
    body: string,
): ReplaceCodeSectionResult {
    const validated = validateStrudelDraft(body);
    if (!validated.ok) {
        return {
            ok: false,
            reason: validated.diagnostics[0]?.message ?? 'The draft did not pass Strudel validation.',
            diagnostics: validated.diagnostics,
        };
    }
    const normalizedBody = validated.code.trim().replace(/^expr:\s*/i, '').replace(/;\s*$/, '');
    const trimmed = source.trim();
    if (!trimmed || trimmed === 'silence') {
        return {
            ok: true,
            source: `stack(\n  // ${trackId.toUpperCase()}\n  ${normalizedBody}\n)`,
            normalizedBody,
            before: '',
        };
    }
    const stack = readCodeMixerStack(source);
    if (!stack || !stack.parts.length) {
        return {
            ok: false,
            reason: 'Use a stack() with labelled sections (// DRUMS, // BASS, // MELODY, // VOICE, // FX) to splice drafts into the editor.',
        };
    }
    const matches = stack.parts.filter(part => part.stem === trackId);
    if (matches.length > 1) {
        return { ok: false, reason: `Multiple ${trackId} sections exist in the stack; keep one section per stem.` };
    }
    if (matches.length === 1) {
        const part = matches[0];
        const before = source.slice(part.start, part.end);
        const next = source.slice(0, part.start) + normalizedBody + source.slice(part.end);
        return { ok: true, source: next, normalizedBody, before };
    }
    const insertion = `// ${trackId.toUpperCase()}\n  ${normalizedBody},\n  `;
    const next = source.slice(0, stack.firstHeader) + insertion + source.slice(stack.firstHeader);
    return { ok: true, source: next, normalizedBody, before: '' };
}

/** Splice multiple validated sections sequentially into a labelled stack. */
export function replaceCodeMixerSections(
    source: string,
    edits: ReadonlyArray<{ trackId: InstrumentType; body: string }>,
): { ok: true; source: string; sections: Array<{ trackId: InstrumentType; before: string; after: string }> }
    | { ok: false; reason: string; trackId?: InstrumentType; diagnostics?: StudioDraftDiagnostic[] } {
    let current = source;
    const sections: Array<{ trackId: InstrumentType; before: string; after: string }> = [];
    for (const edit of edits) {
        const res = replaceCodeMixerSection(current, edit.trackId, edit.body);
        if (!res.ok) return { ok: false, reason: res.reason, trackId: edit.trackId, diagnostics: res.diagnostics };
        current = res.source;
        sections.push({ trackId: edit.trackId, before: res.before, after: res.normalizedBody });
    }
    return { ok: true, source: current, sections };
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
