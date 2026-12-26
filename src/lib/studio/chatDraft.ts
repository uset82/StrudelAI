import type { StudioTrack } from './commands';
import { validateStrudelDraft } from './strudelDraft';

export function parseStudioChat(prompt: string):
    | { type: 'open'; trackId: StudioTrack; source?: string }
    | { type: 'last_bass_bar' }
    | null {
    const open = prompt.match(/^(?:(?:show|open|edit)\s+(?:me\s+)?(?:the\s+)?)(drums|bass|melody|voice|fx)\s+(?:code|draft)[.!?]?$/i);
    if (open) return { type: 'open', trackId: open[1].toLowerCase() as StudioTrack };
    const draft = prompt.match(/^draft\s+(drums|bass|melody|voice|fx)\s*:\s*([\s\S]+)$/i);
    if (draft) return { type: 'open', trackId: draft[1].toLowerCase() as StudioTrack, source: draft[2] };
    if (/^(?:then\s+)?(?:change|vary|edit)\s+(?:(?:only|just)\s+)?(?:the\s+)?last\s+bass\s+bar[.!?]?$/i.test(prompt)) return { type: 'last_bass_bar' };
    return null;
}

/** Create a four-bar phrase from a single-bar bass loop, with a pickup in bar four. */
export function proposeLastBassBar(source: string): string | null {
    const checked = validateStrudelDraft(source);
    if (!checked.ok) return null;
    const { start, calls } = checked.pattern;
    const [phrase] = start.type === 'call' && start.name === 'note' ? start.args : [];
    if (phrase?.type !== 'text') return null;
    const notes = phrase.text.trim().split(/\s+/);
    if (!notes.length || notes.length > 16 || !notes.every((note) => /^(?:~|[a-gA-G][#bsf]?[0-8]?)$/.test(note))) return null;
    // One bar that repeats: a pattern that changes from bar to bar has its own last bar.
    if (checked.reach.bars !== 1 || calls.some(({ name }) => name === 'fast' || name === 'slow')) return null;
    const anchor = notes.find((note) => note !== '~');
    if (!anchor || notes.length < 2) return null;
    notes[notes.length - 1] = notes.at(-1) === '~' ? anchor : '~';
    const edited = checked.code.replace(`note(m(${JSON.stringify(phrase.text)}))`, `note(m(${JSON.stringify(notes.join(' '))}))`);
    const fourBars = `slowcat(\n  ${checked.code},\n  ${checked.code},\n  ${checked.code},\n  ${edited}\n)`;
    return validateStrudelDraft(fourBars).ok ? fourBars : null;
}
