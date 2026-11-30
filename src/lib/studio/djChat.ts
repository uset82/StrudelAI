import type { DjTransitionIntent } from '../dj/transition';
import type { StudioDjSetPlan } from './djSetPlan';

export const DEFAULT_DJ_SET: StudioDjSetPlan = {
    version: 1, decks: { A: 'dj-demo-extended', B: 'dj-demo-drama' }, transition: { from: 'A', bars: 8 },
};
export type DjLocalAction = { type: 'grids' | 'preview' | 'perform' | 'stop' | 'export' }
    | { type: 'edit' | 'deck'; json: string }
    | { type: 'play' | 'cue'; deck: 'A' | 'B' }
    | { type: 'grid'; deck: 'A' | 'B'; downbeatSec: number };
export type DjLocalActions = import('./browser-dj-session').DjBrowserPort & {
    run(action: DjLocalAction): string;
    isAudioUnlocked(): boolean;
    play(deck: 'A' | 'B', allowUnlock: boolean): boolean;
    perform(intent: DjTransitionIntent): boolean;
    stop(): void;
};

/** Explicit local chat verbs only. Remote clients do not dispatch chat strings. */
export function parseDjLocalAction(command: string): DjLocalAction | null {
    if (/^edit(?:\s|$)/i.test(command.trim())) return { type: 'edit', json: command.trim().slice(4).trim() };
    if (/^deck(?:\s|$)/i.test(command.trim())) return { type: 'deck', json: command.trim().slice(4).trim() };
    const text = command.trim().toLowerCase();
    const grid = /^grid ([ab]) (\d+(?:\.\d+)?)$/.exec(text);
    if (grid) return { type: 'grid', deck: grid[1].toUpperCase() as 'A' | 'B', downbeatSec: Number(grid[2]) };
    const match = /^(play|cue) (?:deck )?([ab])(?: at cue 1)?$/.exec(text);
    if (match) return { type: match[1] as 'play' | 'cue', deck: match[2].toUpperCase() as 'A' | 'B' };
    if (/^(?:see |show )?grids$/.test(text)) return { type: 'grids' };
    if (/^preview(?: 8[ -]bars?)?$/.test(text)) return { type: 'preview' };
    if (/^perform(?: next phrase)?$/.test(text)) return { type: 'perform' };
    if (text === 'stop' || text === 'export') return { type: text };
    return null;
}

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
