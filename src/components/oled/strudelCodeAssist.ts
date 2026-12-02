import { javascriptLanguage } from '@codemirror/lang-javascript';
import { snippetCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { STUDIO_SOUNDS } from '@/lib/audio/studioSoundCatalog';
import { HOME_VOICE_SAMPLE, useHomeVoiceSession } from '@/lib/studio/homeVoiceSession';

const snippets: Record<string, string> = {
    s: 's("${bd ~ sd ~}")', note: 'note("${c3 eb3 g3}")', n: 'n("${0 2 4}")',
    stack: 'stack(\n  ${s("bd sd")},\n  ${note("c2 g2").s("sine")}\n)', slowcat: 'slowcat(${s("bd")}, ${s("sd")})',
};
const methods: Record<string, string> = {
    gain: '0.7', lpf: '1200', hpf: '160', resonance: '2', pan: '0.5', fast: '2', slow: '2',
    room: '0.3', roomsize: '2', delay: '0.25', delaytime: '0.375', delayfeedback: '0.3',
    attack: '0.01', release: '0.3', speed: '1', crush: '8', s: '"sine"', scale: '"C:minor"',
};
const patterns = Object.entries(snippets).map(([label, template]) => snippetCompletion(template, { label, type: 'function', detail: 'Strudel pattern' }));
const modifiers = Object.entries(methods).map(([label, example]) => snippetCompletion(
    label + '(${' + example + '})', { label, type: 'method', detail: 'Strudel modifier' },
));
const sounds: Completion[] = [
    ...Object.entries({ bd: 'Kick', sd: 'Snare', hh: 'Closed hat', oh: 'Open hat', cp: 'Clap', rim: 'Rimshot',
        sine: 'Sine wave', triangle: 'Triangle wave', sawtooth: 'Sawtooth wave', square: 'Square wave', white: 'White noise' })
        .map(([label, detail]) => ({ label, detail, type: 'constant' })),
    ...Object.entries(STUDIO_SOUNDS).map(([label, sound]) => ({ label, detail: sound.label, type: 'constant' })),
];
const notes = [1, 2, 3, 4, 5].flatMap(octave => ['c', 'd', 'eb', 'e', 'f', 'g', 'ab', 'a', 'bb', 'b']
    .map(note => ({ label: note + octave, type: 'constant', detail: 'Note' })));

export function strudelCompletions(context: CompletionContext) {
    const before = context.state.sliceDoc(context.state.doc.lineAt(context.pos).from, context.pos);
    const word = context.matchBefore(/[\w#]*$/);
    if (!word || (!word.text && !context.explicit && !before.endsWith('.'))) return null;
    const literal = /\b(s|sound|note)\s*\(\s*(["'])(?:(?!\2).)*$/.exec(before);
    const voice = useHomeVoiceSession.getState().take
        ? [{ label: HOME_VOICE_SAMPLE, detail: 'Your voice take', type: 'constant' }]
        : [];
    const options = literal ? (literal[1] === 'note' ? notes : [...sounds, ...voice])
        : /\.\w*$/.test(before) ? modifiers : patterns;
    return { from: word.from, options, validFor: /^[\w#]*$/ };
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
