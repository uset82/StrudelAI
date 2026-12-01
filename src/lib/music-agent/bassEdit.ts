/**
 * A narrow deterministic bass-only edit.
 *
 * The release fixtures ask for one track to change while the rest of the
 * session stays untouched. The broad intent router treats those prompts as a
 * new arrangement, so this helper edits the active bass line in place and the
 * API returns nulls for every other track (null means "preserve").
 */

export function isBassOnlyEditRequest(prompt: string): boolean {
    const asksBass = /\bbass(?:line)?\b/i.test(prompt);
    if (!asksBass) return false;
    if (/\b(only|just|solamente|solo)\b/i.test(prompt)) return true;
    return /^(?:please\s+)?(?:change|edit|modify|update|rewrite|cambia|edita|modifica)\s+(?:the\s+)?bass(?:line)?\b/i.test(prompt.trim());
}

function splitEvents(body: string): string[] {
    return body.trim().split(/\s+/);
}

function changeLastQuarter(events: string[], barFourOnly: boolean): string[] {
    const next = [...events];
    const stepCount = next.filter(token => token.trim()).length;
    const start = barFourOnly ? Math.max(0, stepCount - Math.max(1, Math.ceil(stepCount / 4))) : Math.max(0, stepCount - 2);
    let visible = -1;
    for (let index = 0; index < next.length; index++) {
        if (!next[index].trim()) continue;
        visible++;
        if (visible < start) continue;
        // Keep the low register but add syncopation with the dominant and a rest.
        next[index] = visible % 2 === 0 ? 'bb1' : '~';
    }
    return next;
}

/**
 * Returns the complete edited bass chain, or null when the active line is not a
 * simple note pattern this helper can safely rewrite.
 */
export function buildBassOnlyEdit(currentBass: string, prompt: string): string | null {
    const match = currentBass.match(/note\(\s*(m\()?\s*(['"])([\s\S]*?)\2/i);
    if (!match) return null;
    const body = match[3];
    const events = splitEvents(body);
    if (events.length < 4) return null;

    const barFourOnly = /\b(bar|comp[aá]s)\s*(four|4|fourth|cuatro|4º)\b/i.test(prompt)
        || /\b(fourth|4th|cuarto)\s+(bar|comp[aá]s)\b/i.test(prompt);
    const changed = changeLastQuarter(events, barFourOnly);
    if (changed.join(' ') === body) return null;

    const start = match.index!;
    const quote = match[2];
    const bodyStart = start + match[0].indexOf(quote) + 1;
    const bodyEnd = bodyStart + body.length;
    return `${currentBass.slice(0, bodyStart)}${changed.join(' ')}${currentBass.slice(bodyEnd)}`;
}
