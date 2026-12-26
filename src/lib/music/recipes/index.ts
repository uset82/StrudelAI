import { ELECTRONIC } from './electronic';
import { LATIN } from './latin';
import { ORCHESTRAL } from './orchestral';
import { ROOTS } from './roots';
import type { GenreRecipe } from './types';

export type { GenreRecipe } from './types';

const ALL = { ...ELECTRONIC, ...LATIN, ...ROOTS, ...ORCHESTRAL };
export type RecipeKey = keyof typeof ALL;
export const GENRE_RECIPES: Record<RecipeKey, GenreRecipe> = ALL;
export const RECIPE_KEYS = Object.keys(ALL) as RecipeKey[];

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, ' ').toLowerCase();
const pattern = (names: readonly string[] = []) => !names.length ? /(?!)/g : new RegExp(`(?<![a-z0-9])(?:${[...names].map(plain).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '\\s*(?:&|and|n)\\s*').replace(/ /g, '[\\s-]*')).join('|')})(?![a-z0-9])`, 'g');
const MATCHERS = RECIPE_KEYS.map(key => {
    const { names, artists, hints, not } = GENRE_RECIPES[key];
    return { key, names: pattern(names), artists: pattern(artists), hints: pattern(hints), not };
});

/**
 * The style that a prompt names, whose musicians it names, or that it only hints at.
 * The longest name wins: "electro swing" is swing, not electro.
 */
export function findRecipe(prompt: string): { key: RecipeKey; by: 'names' | 'artists' | 'hints' } | null {
    const text = plain(prompt);
    for (const by of ['names', 'artists', 'hints'] as const) {
        let best: { key: RecipeKey; length: number } | null = null;
        for (const matcher of MATCHERS) {
            if (matcher.not?.test(text)) continue;
            for (const [found] of text.matchAll(matcher[by])) {
                if (!best || found.length > best.length) best = { key: matcher.key, length: found.length };
            }
        }
        if (best) return { key: best.key, by };
    }
    return null;
}

/** What an AI has to know to write in this style, with the studio's own few bars as an example. */
export function recipeNotes(key: RecipeKey, withExample = true): string {
    const { names, bpm, tempo, key: tonic, rhythm, bass, harmony, lead, sounds, form, avoid, play } = GENRE_RECIPES[key];
    return [
        `${names[0]}: ${bpm} BPM (${tempo[0]} to ${tempo[1]}), for example in ${tonic}.`,
        `Rhythm: ${rhythm}`, `Bass: ${bass}`, `Harmony: ${harmony}`, `Lead: ${lead}`, `Sounds: ${sounds.join(', ')}.`, `Form: ${form}`,
        `Avoid: ${avoid.join('; ')}.`,
        ...withExample ? ['One way to play it, as a model of rhythm, register and sound. Write your own, never a copy:',
            ...Object.entries(play).map(([role, code]) => `${role}: ${code}`)] : [],
    ].join('\n');
}
