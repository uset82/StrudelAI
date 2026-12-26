import { javascriptLanguage } from '@codemirror/lang-javascript';
import { snippetCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { strudelCompletionRange, type StrudelCompletion } from '@/lib/strudel/editorCompletions';
import { HOME_VOICE_SAMPLE, useHomeVoiceSession } from '@/lib/studio/homeVoiceSession';
import { STUDIO_FUNCTION_NAMES, isOwnSound, isPlayableSound } from '@/lib/studio/strudelVocabulary';

const ALLOWED_FUNCTIONS = new Set<string>(STUDIO_FUNCTION_NAMES);
const NOTE_LITERAL = /^[a-g][#b]?[0-8]$/i;

function isAllowedCompletion(option: StrudelCompletion, voiceSample?: string): boolean {
    if (option.type === 'function' || option.type === 'method') {
        return ALLOWED_FUNCTIONS.has(option.label);
    }
    if (option.detail === 'Note') {
        return NOTE_LITERAL.test(option.label);
    }
    if (voiceSample && option.label === voiceSample) {
        return true;
    }
    return isPlayableSound(option.label) || isOwnSound(option.label);
}

export function strudelCompletions(context: CompletionContext) {
    const voiceSample = useHomeVoiceSession.getState().take ? HOME_VOICE_SAMPLE : undefined;
    const range = strudelCompletionRange(context.state.doc.toString(), context.pos, context.explicit, voiceSample);
    if (!range) return null;
    const filtered = range.options.filter(option => isAllowedCompletion(option, voiceSample));
    if (!filtered.length) return null;
    const hasArguments = /^\s*\(/.test(context.state.sliceDoc(range.to));
    const options = filtered.map(option => option.template && !hasArguments ? snippetCompletion(option.template, option) : option);
    return { from: range.from, to: range.to, options };
}

export interface StrudelIssue {
    from: number;
    to: number;
    message: string;
    fix?: { label: string; replacement: string };
}

const typos: Record<string, string> = { gian: 'gain', gaim: 'gain', dealy: 'delay', relase: 'release', rooom: 'room', lpff: 'lpf' };
const unsupported = new Set(['bank', 'slider', 'analyze', '_pianoroll', 'setcpm', 'cpm']);

/** Inspect syntax nodes so comments and quoted sample names never trigger method fixes. */
export function inspectStrudel(source: string): StrudelIssue[] {
    const issues: StrudelIssue[] = [];
    let missingParens = 0;
    const tree = javascriptLanguage.parser.parse(source);
    tree.iterate({ enter(node) {
        const { from, to } = node;
        const name = source.slice(from, to);
        if (node.type.isError) {
            if (from === source.length && node.node.parent?.name === 'ArgList') {
                missingParens++;
            } else if (!issues.some(issue => issue.from === from) && !(missingParens && from === source.length)) {
                issues.push({ from, to, message: 'Check the syntax at this position.' });
            }
        }
        if (node.name === 'PropertyName' && Object.hasOwn(typos, name)) {
            issues.push({ from, to, message: 'Unknown method .' + name, fix: { label: 'Use .' + typos[name], replacement: typos[name] } });
        } else if (['PropertyName', 'VariableName'].includes(node.name) && unsupported.has(name)) {
            issues.push({ from, to, message: name + ' is unsupported in the workstation.' });
        }
        if (node.name !== 'String' || node.node.parent?.name !== 'ArgList') return;
        const caller = node.node.parent.prevSibling;
        if (!caller || !/^(?:s|sound|note|n)$/.test(source.slice(caller.from, caller.to))) return;
        const closing: string[] = [];
        const pairs: Record<string, string> = { '[': ']', '<': '>', '{': '}' };
        for (let i = 1; i < name.length - 1; i++) {
            const char = name[i];
            if (char === '\\') { i++; continue; }
            if (pairs[char]) closing.push(pairs[char]);
            if (']>}'.includes(char) && closing.pop() !== char) {
                issues.push({ from: from + i, to: from + i + 1, message: 'Mismatched group in mini-notation.' });
                return;
            }
        }
        if (closing.length && name.at(-1) === name[0]) {
            const replacement = closing.reverse().join('');
            issues.push({ from: to - 1, to: to - 1, message: 'Unclosed mini-notation group.', fix: { label: 'Insert ' + replacement, replacement } });
        }
    } });
    if (missingParens) {
        const replacement = ')'.repeat(missingParens);
        issues.push({ from: source.length, to: source.length, message: 'Unclosed function call.', fix: { label: 'Insert ' + replacement, replacement } });
    }
    return issues;
}
