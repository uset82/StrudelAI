/**
 * Deterministic chat helpers for Strudel pattern questions and broken snippets.
 * These keep "explain" and "fix this pattern" requests out of the music
 * generator, which otherwise invents a new arrangement.
 */

const SAMPLE_LABELS: Record<string, string> = {
    bd: 'bass drum',
    sd: 'snare',
    hh: 'closed hi-hat',
    oh: 'open hi-hat',
    cp: 'clap',
    rim: 'rimshot',
    cr: 'crash',
    rd: 'ride',
    lt: 'low tom',
    mt: 'mid tom',
    ht: 'high tom',
};

export function isPatternExplanationRequest(prompt: string): boolean {
    const asks = /\b(explain|describe|what\s+does|what\s+is|how\s+does|qu[eé]\s+hace|qu[eé]\s+significa|explica|describe)\b/i.test(prompt);
    if (!asks) return false;
    return /\b(pattern|code|strudel|snippet|loop|mini[- ]?notation)\b/i.test(prompt)
        || /\b(?:s|note|sound|sample|stack|n|m)\s*\(/i.test(prompt);
}

export function isInvalidPatternRepairRequest(prompt: string): boolean {
    return /\b(fix|repair|correct|invalid|broken|syntax\s+error|parse\s+error|arregla|corrige|inv[aá]lido)\b/i.test(prompt)
        && /\b(pattern|code|strudel|snippet|syntax)\b/i.test(prompt);
}

export function patternCodeFromPrompt(prompt: string, currentCode?: string | null): string {
    const codeInPrompt = prompt.match(/((?:s|sound|sample|note|n|m|stack)\s*\([\s\S]*)$/i)?.[1]?.trim();
    return codeInPrompt || (currentCode || '').trim();
}

function describeSounds(value: string): string[] {
    return value
        .split(/\s+/)
        .map(token => token.replace(/[~*\[\]<>]/g, '').trim())
        .filter(Boolean)
        .map(token => SAMPLE_LABELS[token.toLowerCase()] || token);
}

/** A short, factual description of the common Strudel constructs in a snippet. */
export function explainStrudelPattern(code: string): string {
    const cleaned = (code || '').trim();
    if (!cleaned) return 'There is no pattern loaded yet. Paste a Strudel expression and I will explain it.';

    const sentences: string[] = [];
    const sample = cleaned.match(/s\(\s*(['"])([\s\S]*?)\1\s*\)/i);
    if (sample) {
        const sounds = describeSounds(sample[2]);
        if (sounds.length === 1) sentences.push(`It triggers the ${sounds[0]} sample once per cycle.`);
        else if (sounds.length > 1) sentences.push(`It triggers ${sounds.slice(0, -1).join(', ')} and ${sounds.at(-1)} in sequence, one step per event.`);
    }

    const note = cleaned.match(/note\(\s*(?:m\()?\s*(['"])([\s\S]*?)\1/i);
    if (note && !sample) {
        const events = note[2].trim().split(/\s+/);
        const audible = events.filter(event => event !== '~' && event !== '-');
        sentences.push(audible.length
            ? `It plays ${audible.join(', ')}${events.includes('~') ? ', with rests between the notes' : ''}.`
            : 'It contains only rests, so it will be silent.');
    }

    const fast = cleaned.match(/\.fast\(\s*(\d+(?:\.\d+)?)\s*\)/i);
    if (fast) sentences.push(`\`fast(${fast[1]})\` speeds the whole figure up ${fast[1]}×, so it repeats more often per cycle.`);
    const slow = cleaned.match(/\.slow\(\s*(\d+(?:\.\d+)?)\s*\)/i);
    if (slow) sentences.push(`\`slow(${slow[1]})\` stretches the figure ${slow[1]}×, leaving more space between events.`);
    if (/stack\s*\(/i.test(cleaned)) sentences.push('`stack(...)` plays its layers at the same time, which is what makes the arrangement feel fuller.');
    const soundChain = cleaned.match(/\.s\(\s*(['"])([\s\S]*?)\1\s*\)/i);
    if (soundChain && !sample) sentences.push(`Each note is voiced with the \`${soundChain[2]}\` instrument.`);

    if (sentences.length === 0) sentences.push('It is a single Strudel expression; the notes and effects inside it are evaluated once per cycle.');
    return `This pattern: ${sentences.join(' ')}`;
}
