import { javascriptLanguage } from '@codemirror/lang-javascript';
import { STUDIO_SOUNDS } from '@/lib/audio/studioSoundCatalog';
import { EVERYDAY } from '@/lib/studio/soundNames';

export interface StrudelCompletion {
    label: string;
    detail: string;
    type: 'function' | 'method' | 'constant';
    template?: string;
}

const snippets: Record<string, string> = {
    s: 's("${bd ~ sd ~}")', note: 'note("${c3 eb3 g3}")', n: 'n("${0 2 4}")',
    stack: 'stack(\n  ${s("bd sd")},\n  ${note("c2 g2").s("sine")}\n)', slowcat: 'slowcat(${s("bd")}, ${s("sd")})',
};
const methods: Record<string, string> = {
    gain: '0.7', lpf: '1200', hpf: '160', resonance: '2', pan: '0.5', fast: '2', slow: '2',
    room: '0.3', roomsize: '2', delay: '0.25', delaytime: '0.375', delayfeedback: '0.3',
    attack: '0.01', decay: '0.2', sustain: '0.6', release: '0.3', speed: '1', crush: '8', s: '"sine"', scale: '"C:minor"',
};
const patterns: StrudelCompletion[] = Object.entries(snippets).map(([label, template]) => ({
    label, template, type: 'function', detail: 'Strudel pattern',
}));
const modifiers: StrudelCompletion[] = Object.entries(methods).map(([label, example]) => ({
    label, template: label + '(${' + example + '})', type: 'method', detail: 'Strudel modifier',
}));
const sounds: StrudelCompletion[] = Object.entries({
    ...Object.fromEntries(EVERYDAY.map(name => [name, 'Sound'])),
    bd: 'Kick', sd: 'Snare', hh: 'Closed hat', oh: 'Open hat', cp: 'Clap', rim: 'Rimshot',
    sine: 'Sine wave', triangle: 'Triangle wave', sawtooth: 'Sawtooth wave', square: 'Square wave', white: 'White noise',
    ...Object.fromEntries(Object.entries(STUDIO_SOUNDS).map(([id, sound]) => [id, sound.label])),
}).map(([label, detail]) => ({ label, detail, type: 'constant' }));
const notes: StrudelCompletion[] = Array.from({ length: 9 }, (_, octave) =>
    ['c', 'c#', 'db', 'd', 'd#', 'eb', 'e', 'f', 'f#', 'gb', 'g', 'g#', 'ab', 'a', 'a#', 'bb', 'b']
        .map(name => ({ label: name + octave, detail: 'Note', type: 'constant' as const })),
).flat();

/** Both editors use the same vocabulary. The textarea also needs the end of the word under the cursor. */
export function strudelCompletionRange(source: string, pos: number, explicit = false, voice?: string) {
    const before = source.slice(0, pos);
    const prefix = /[\w#]*$/.exec(before)![0];
    if (!prefix && !explicit && !before.endsWith('.')) return null;
    const token = javascriptLanguage.parser.parse(source).resolveInner(pos, -1);
    if (token.name.includes('Comment')) return null;
    let options = patterns;
    if (token.name === 'String' || token.name === 'TemplateString') {
        const caller = token.parent?.name === 'ArgList' ? token.parent.prevSibling : null;
        const name = caller && /[\w$]+$/.exec(source.slice(caller.from, caller.to))?.[0];
        if (name === 'note') options = notes;
        else if (name === 's' || name === 'sound') {
            options = voice ? [...sounds, { label: voice, type: 'constant', detail: 'Your voice take' }] : sounds;
        } else return null;
    } else if (/\.\w*$/.test(before)) options = modifiers;
    const from = pos - prefix.length;
    const to = pos + /^[\w#]*/.exec(source.slice(pos))![0].length;
    const matches = options.filter(option => option.label.toLowerCase().startsWith(prefix.toLowerCase()));
    return matches.length ? { from, to, options: matches } : null;
}

/** Insert the example and select its first editable field in a native textarea. */
export function expandStrudelCompletion(option: StrudelCompletion, after: string) {
    if (!option.template || /^\s*\(/.test(after)) {
        return { text: option.label, start: option.label.length, end: option.label.length };
    }
    let fieldStart = -1, fieldEnd = -1;
    const text = option.template.replace(/\$\{([^}]*)\}/g, (_, field: string, offset: number) => {
        if (fieldStart < 0) {
            fieldStart = offset;
            fieldEnd = offset + field.length;
        }
        return field;
    });
    return { text, start: fieldStart < 0 ? text.length : fieldStart, end: fieldEnd < 0 ? text.length : fieldEnd };
}
