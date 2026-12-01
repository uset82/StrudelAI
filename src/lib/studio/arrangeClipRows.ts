/** Pure row model for the Arrange clip preview. No React, no DOM. */

/**
 * Drum roles get their own staff rows so a denser kick/snare/hat pattern is
 * unmistakable at a glance; `fill` catches toms and rolls, `other` everything
 * else (claps, perc, rim). Rows run top to bottom like a drum staff.
 */
export const DRUM_VOICE_ROWS = { fill: 4, hat: 9, other: 14, snare: 19, kick: 24 } as const;
export type DrumVoice = keyof typeof DRUM_VOICE_ROWS;

// Role words are matched as whole underscore-separated segments so banked
// tokens (`aether_rock_kick:2`, `RolandTR909_BD`) classify like bare ones.
const SEGMENT = (words: string) => new RegExp(`(^|_)(?:${words})($|_)`, 'i');
const VOICE_PATTERNS: Array<[DrumVoice, RegExp]> = [
    ['kick', SEGMENT('bd|kick|sub|bassdrum')],
    ['snare', SEGMENT('sd|sn|snare|cp|clap|rim|rs')],
    ['hat', SEGMENT('hh|oh|hat|cht|sh|shaker|ride|crash|cym')],
    ['fill', SEGMENT('tom|lt|mt|ht|floortom|roll|fill|perc')],
];

/** The sample token (`bd:2` → `bd`) decides the row, not the index. */
export function drumVoiceOf(sound: string | undefined | null): DrumVoice {
    const token = (sound ?? '').split(':')[0]?.trim() ?? '';
    if (!token) return 'other';
    for (const [voice, pattern] of VOICE_PATTERNS) if (pattern.test(token)) return voice;
    return 'other';
}

/**
 * Row for one drum event. A recognised sample always wins. When the clip uses
 * a synth instead of kit samples (the built-in drum genomes do), the MIDI
 * register carries the role: below A2 is the kick, below F4 the snare, above
 * it the hats — the same split a listener hears.
 */
export function drumVoiceFor(sound: string | undefined | null, pitch?: number): DrumVoice {
    const bySample = drumVoiceOf(sound);
    if (bySample !== 'other') return bySample;
    if (pitch === undefined) return 'other';
    if (pitch < 45) return 'kick';
    if (pitch < 65) return 'snare';
    return 'hat';
}

export type TickMark = { begin: number; voice: DrumVoice };

/**
 * One path for every drum onset, grouped by voice row. The stroke never joins
 * two rows, so each voice reads as its own rhythm line.
 */
export function drumTickPath(marks: readonly TickMark[], barWidth: number): string {
    return marks.map(({ begin, voice }) => {
        const x = begin * barWidth;
        return `M${(x + 1).toFixed(2)} ${DRUM_VOICE_ROWS[voice]}v-3`;
    }).join(' ');
}

/** Counts per voice, for captions and tests. */
export function countVoices(marks: readonly TickMark[]): Record<DrumVoice, number> {
    const counts: Record<DrumVoice, number> = { fill: 0, hat: 0, other: 0, snare: 0, kick: 0 };
    for (const mark of marks) counts[mark.voice] += 1;
    return counts;
}
