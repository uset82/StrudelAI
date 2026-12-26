import type { InstrumentType } from '@/types/sonic';

/** Everything the studio knows about one style: how to recognise it, how it works, and four or eight bars of it. */
export type GenreRecipe = {
    /** What people call it, in plain letters. The first is the name the studio shows. */
    names: readonly string[];
    /** Words that may also describe a mood or an instrument. They count only when no other style is named. */
    hints?: readonly string[];
    /** Prompts that contain one of the names and mean something else. */
    not?: RegExp;
    /** Musicians who stand for the style. They set the style only, never a copy of their songs. */
    artists?: readonly string[];
    bpm: number;
    /** Slowest and fastest tempo that still sounds like the style. */
    tempo: readonly [number, number];
    key: string;
    density: 'sparse' | 'balanced' | 'dense';
    /** One sentence for the musician. */
    thought: string;
    rhythm: string;
    bass: string;
    harmony: string;
    lead: string;
    sounds: readonly string[];
    form: string;
    avoid: readonly string[];
    /** The music itself. A role that is missing here doesn't belong to the style. */
    play: Partial<Record<InstrumentType, string>>;
};
