import { z } from 'zod';
import { DJ_TRANSITION_BARS, DJ_TRANSITION_BEATS_PER_BAR, type DjTransitionIntent } from '../dj/transition';

export const studioDjTransitionInput = z.strictObject({
    from: z.enum(['A', 'B']),
    bars: z.literal(DJ_TRANSITION_BARS),
});

const REQUIREMENTS = [
    'playing_deck_on_each_side',
    'review_grids_and_starting_fader',
    'explicit_browser_confirm',
] as const;

export type StudioDjTransitionPlan = DjTransitionIntent & {
    to: DjTransitionIntent['from'];
    beatsPerBar: typeof DJ_TRANSITION_BEATS_PER_BAR;
    start: 'next_bar';
    curve: 'equal_power';
    confirmationRequired: true;
    requirements: typeof REQUIREMENTS;
    playback: 'not_performed';
};

/** A portable proposal only; it cannot read the transport or schedule audio. */
export function planStudioDjTransition({ from, bars }: z.infer<typeof studioDjTransitionInput>): StudioDjTransitionPlan {
    return {
        version: 1, from, to: from === 'A' ? 'B' : 'A', bars,
        beatsPerBar: DJ_TRANSITION_BEATS_PER_BAR, start: 'next_bar', curve: 'equal_power',
        confirmationRequired: true, requirements: [...REQUIREMENTS],
        playback: 'not_performed',
    };
}
