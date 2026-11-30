import { z } from 'zod';
import { voicePresets } from '../voice-synthesizer/presets';
import type { VoiceEffectSettings, VoicePreset, VoiceStyle } from '../voice-synthesizer/types';

const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// Use the same preset catalog as the browser, but do not read user clips or state.
const voiceStyle = z.enum(voicePresets.map(({ id }) => id));
const effectInputs = z.strictObject({
    pitch: z.number().min(-12).max(12),         // semitones
    speed: z.number().min(0.5).max(2),          // playback rate
    lowCut: z.number().min(40).max(1000),       // Hz
    highCut: z.number().min(2000).max(16000),    // Hz
    distortion: z.number().min(0).max(1),
    reverb: z.number().min(0).max(0.9),
    delay: z.number().min(0).max(0.8),
    gain: z.number().min(0).max(1.5),
});
const effectsSchema = effectInputs.refine(({ lowCut, highCut }) => lowCut < highCut, 'Low cut must be below high cut.');
const ambience = z.strictObject({
    type: z.enum(['none', 'rain', 'wind', 'thunder', 'cave', 'space_ambience', 'electronic_hum', 'relay_clicks',
        'robotic_servo', 'glitch_particles', 'alarm', 'siren', 'fire', 'forest']),
    volume: z.number().min(0).max(0.4),
});
export type StudioVoiceAmbience = z.infer<typeof ambience>;
export const voicePresetInputSchema = z.strictObject({
    presetId: voiceStyle, baseRevision: revision, ambience: ambience.optional(),
    overrides: effectInputs.extend({ chorus: z.number().min(0).max(1), bitcrusher: z.number().min(0).max(1) }).partial().optional(),
});
export const voicePresetPlanSchema = voicePresetInputSchema.extend({ version: z.literal(1) });
export type StudioVoicePresetPlan = z.infer<typeof voicePresetPlanSchema>;

/** Allowlisted values only; no text, assets, ambience, or devices. */
export const voiceSnapshotSchema = z.strictObject({ revision, presetId: voiceStyle, effects: effectsSchema });
export type StudioVoiceSnapshot = z.infer<typeof voiceSnapshotSchema>;

function projectEffects(effects: VoiceEffectSettings) {
    const { pitch, speed, lowCut, highCut, distortion, reverb, delay, gain } = effects;
    return { pitch, speed, lowCut, highCut, distortion, reverb, delay, gain };
}

export function getVoiceSnapshot(presetId: VoiceStyle, effects: VoiceEffectSettings, revision: number): StudioVoiceSnapshot | undefined {
    const checked = voiceSnapshotSchema.safeParse({ revision, presetId, effects: projectEffects(effects) });
    return checked.success ? checked.data : undefined;
}

export function listStudioVoicePresets() {
    return voicePresets.map(({ id, label }) => ({ id, label }));
}

type PresetResult = { ok: true; plan: StudioVoicePresetPlan; preset: VoicePreset } | { ok: false; message: string };

/** Pure preset review. No microphone, speech provider, clip, transport, or ambience access. */
export function buildStudioVoicePreset(raw: unknown): PresetResult {
    const checked = voicePresetPlanSchema.safeParse(raw);
    if (!checked.success) return { ok: false, message: 'Use a version 1 Voice preset plan with a known preset, a revision, and bounded effects.' };
    const plan = checked.data;
    const factory = voicePresets.find(({ id }) => id === plan.presetId);
    if (!factory) return { ok: false, message: 'That Voice preset is unavailable.' };
    const { id, label, description } = factory;
    const effects = { ...factory.effects, ...plan.overrides };
    if (!effectsSchema.safeParse(projectEffects(effects)).success) {
        return { ok: false, message: 'The Voice preset effects are out of range or have crossed EQ cutoffs.' };
    }
    return { ok: true, plan, preset: { id, label, description, effects } };
}
