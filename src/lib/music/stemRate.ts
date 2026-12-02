export type DrumRateEdit = 'faster' | 'slower';

const det = '(?:(?:all\\s+)?(?:the|my|our|this|these)\\s+)?';
const drumNoun = '(?:drums?|beats?|drum\\s+(?:loops?|patterns?|tracks?|beats?|parts?|grooves?)|rhythm|groove|percussion|hats?|hi-?hats?|bater[ií]a|ritmo)';
const drumSubject = `${det}${drumNoun}`;
const modifier = '(?:(?:go|play|sound)\\s+)?(?:(?:a\\s+(?:bit|little)|slightly|much|way|even|lot)\\s+)?';

const drumRateAfter = new RegExp(`^(?:make|turn|set|get)\\s+${drumSubject}\\s+${modifier}(faster|slower|quicker)$`, 'i');
const drumRateBefore = new RegExp(`^(speed\\s+up|slow\\s+down)\\s+${drumSubject}$`, 'i');
const drumRateDoubleHalf = new RegExp(`^(?:(double|2x|half|halve)(?:[-\\s]+time)?\\s+${drumSubject}|(?:make\\s+)?${drumSubject}\\s+(double|2x|half)[-\\s]+time)$`, 'i');
const drumRateShort = new RegExp(`^(?:${drumSubject}\\s+${modifier}(faster|slower|quicker)|(faster|slower|quicker)\\s+${drumSubject})$`, 'i');
const drumRateSpanish = /^(?:(?:haz|pon)\s+)?(?:(?:la|el|los|las|mi|mis)\s+)?(?:bater[ií]a|beats?|ritmo)\s+(?:m[aá]s\s+)?(r[aá]pid[oa]s?|lent[oa]s?)$/i;

/** A request to change a drum pattern's rate, separate from a session tempo command. */
export function parseDrumRateEdit(prompt: string): DrumRateEdit | null {
    const text = prompt.trim()
        .replace(/^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?/i, '')
        .replace(/\s*(?:[, ]\s*please)?[.!?]*$/i, '').toLowerCase();
    // Never intercept indefinite creation requests ("make a faster beat", "play fast punk drums").
    if (/^(?:make|create|play|generate|give\s+me|build)\s+(?:a|an|some)\b/i.test(text)) return null;

    const after = drumRateAfter.exec(text)?.[1];
    if (after) return after === 'slower' ? 'slower' : 'faster';

    const before = drumRateBefore.exec(text)?.[1];
    if (before) return before.startsWith('speed') ? 'faster' : 'slower';

    const dh = drumRateDoubleHalf.exec(text);
    const dhToken = dh?.[1] || dh?.[2];
    if (dhToken) return dhToken.startsWith('half') || dhToken === 'halve' ? 'slower' : 'faster';

    const short = drumRateShort.exec(text);
    const shortToken = short?.[1] || short?.[2];
    if (shortToken) return shortToken === 'slower' ? 'slower' : 'faster';

    const es = drumRateSpanish.exec(text)?.[1];
    if (es) return es.startsWith('lent') ? 'slower' : 'faster';

    return null;
}

export function changeDrumRate(source: string | null | undefined, edit: DrumRateEdit): string | null {
    const pattern = source?.trim().replace(/^expr:\s*/i, '').replace(/;+$/, '').trim();
    if (!pattern || /^(?:silence|null|(?:s|sound)\(\s*(["'])(?:~\s*)+\1\s*\))$/i.test(pattern)) return null;

    // Cleanly undo an opposite prior rate wrap (`stack(X).fast(2)` -> `X` on slower, and vice versa).
    const opposite = edit === 'faster' ? 'slow' : 'fast';
    const wrappedOpposite = new RegExp(`^stack\\(([\\s\\S]+)\\)\\.${opposite}\\(\\s*2\\s*\\)$`);
    const unwrapped = wrappedOpposite.exec(pattern)?.[1]?.trim();
    if (unwrapped) return unwrapped;

    return `stack(${pattern}).${edit === 'faster' ? 'fast' : 'slow'}(2)`;
}
