import type { DjTransitionIntent } from '../dj/transition';

const phrase = /^(?:please\s+)?(?:plan|prepare|preview|schedule)\s+(?:(?:a|an|the)\s+)?(?:(4|8|16|four|eight|sixteen)(?:[ -]?bars?)?\s+)?(?:dj\s+)?(?:transition|crossfade)(?:\s+from\s+(?:deck\s+)?([ab])(?:\s+to\s+(?:deck\s+)?([ab]))?)?[.!]?$/i;
const namedBars = { four: 4, eight: 8, sixteen: 16 } as const;

export function parseDjChatProposal(message: string): Pick<DjTransitionIntent, 'bars' | 'from'> | null {
    const match = phrase.exec(message.trim());
    if (!match) return null;
    const term = match[1]?.toLowerCase();
    const bars = term ? namedBars[term as keyof typeof namedBars] ?? Number(term) : 8;
    if (bars !== 4 && bars !== 8 && bars !== 16) return null;
    const from = match[2]?.toUpperCase() === 'B' ? 'B' : 'A';
    if (match[3]?.toUpperCase() === from) return null;
    return { from, bars };
}
