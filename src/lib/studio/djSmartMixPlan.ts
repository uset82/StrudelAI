import { z } from 'zod';
import { studioDjTransitionInput } from './transitionPlan';

const deck = z.enum(['A', 'B']);
const knob = z.number().min(0).max(1);
export const djMixStyleSchema = z.enum(['bass_swap', 'filter_sweep', 'echo_out', 'smooth_blend']);

const mixerFields = {
    deck,
    low: knob.optional(), mid: knob.optional(), high: knob.optional(),
    killLow: z.boolean().optional(), killMid: z.boolean().optional(), killHigh: z.boolean().optional(),
    filter: knob.optional(), fader: knob.optional(),
    crossfader: z.number().min(-1).max(1).describe('Hardware position: -1 is A, 0 is center, +1 is B').optional(),
    echo: knob.optional(), reverb: knob.optional(), flanger: knob.optional(), roll: z.boolean().optional(),
};
function hasMixerChange(fields: Record<string, unknown>) {
    return Object.entries(fields).some(([key, value]) => key !== 'deck' && key !== 'type' && value !== undefined);
}
export const djMixerEqFxInputSchema = z.strictObject(mixerFields).refine(hasMixerChange, 'Choose at least one mixer parameter.');
export const djMixerEqFxSchema = z.strictObject({ type: z.literal('dj_mixer_eq_fx'), ...mixerFields })
    .refine(hasMixerChange, 'Choose at least one mixer parameter.');
export const djSmartTransitionInputSchema = studioDjTransitionInput.extend({ style: djMixStyleSchema });
export const djSmartTransitionSchema = djSmartTransitionInputSchema.extend({ type: z.literal('dj_smart_transition') });
export const djListenPreviewSchema = z.strictObject({
    type: z.literal('dj_listen_preview'), target: z.enum(['A', 'B', 'transition']), bars: z.literal([2, 4, 8]),
    style: djMixStyleSchema, from: deck.optional(),
});
export const djDeckControlSchema = z.strictObject({
    type: z.literal('dj_deck_control'), deck,
    command: z.enum(['play', 'pause', 'sync', 'spinback', 'seek', 'hotcue', 'loop']),
    value: z.number().nonnegative().optional(),
}).superRefine(({ command, value }, ctx) => {
    const valid = command === 'seek' ? value !== undefined
        : command === 'hotcue' ? value !== undefined && [1, 2, 3, 4].includes(value)
        : command === 'loop' ? value !== undefined && [1, 2, 4, 8, 16, 32].includes(value)
        : value === undefined;
    if (!valid) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Use seconds for seek, cue slots 1–4, or a loop of 1, 2, 4, 8, 16 or 32 beats.' });
});
export const djSmartActionSchema = z.discriminatedUnion('type', [
    djMixerEqFxSchema, djDeckControlSchema, djSmartTransitionSchema, djListenPreviewSchema,
]);
export type DjMixerEqFx = z.infer<typeof djMixerEqFxSchema>;
export type DjDeckControl = z.infer<typeof djDeckControlSchema>;
export type DjSmartTransition = z.infer<typeof djSmartTransitionSchema>;
export type DjListenPreview = z.infer<typeof djListenPreviewSchema>;
export type DjSmartAction = z.infer<typeof djSmartActionSchema>;

export function transitionPreview(action: DjSmartTransition): DjListenPreview {
    return { type: 'dj_listen_preview', target: 'transition', from: action.from, bars: action.bars === 16 ? 8 : action.bars, style: action.style };
}
