export type DrumRateEdit = 'faster' | 'slower';

const drumSubject = '(?:(?:the|my|our|this|these)\\s+)?(?:drums?|drum\\s+(?:loop|pattern|track|beat|part))';
const drumRateAfter = new RegExp(`^make\\s+${drumSubject}\\s+(faster|slower)$`, 'i');
const drumRateBefore = new RegExp(`^(speed\\s+up|slow\\s+down)\\s+${drumSubject}$`, 'i');

/** A request to change a drum pattern's rate, separate from a session tempo command. */
export function parseDrumRateEdit(prompt: string): DrumRateEdit | null {
    const text = prompt.trim()
        .replace(/^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?/i, '')
        .replace(/\s*(?:[, ]\s*please)?[.!?]*$/i, '').toLowerCase();
    const after = drumRateAfter.exec(text)?.[1];
    if (after === 'faster' || after === 'slower') return after;
    const before = drumRateBefore.exec(text)?.[1];
    return before ? (before.startsWith('speed') ? 'faster' : 'slower') : null;
}

export function changeDrumRate(source: string | null | undefined, edit: DrumRateEdit): string | null {
    const pattern = source?.trim().replace(/^expr:\s*/i, '').replace(/;+$/, '').trim();
    if (!pattern || /^(?:silence|null|(?:s|sound)\(\s*(["'])(?:~\s*)+\1\s*\))$/i.test(pattern)) return null;
    return `stack(${pattern}).${edit === 'faster' ? 'fast' : 'slow'}(2)`;
}
