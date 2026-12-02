import { z } from 'zod';
import type { GrowBiasVector } from '@/lib/synplant/growVariations';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';

/** Shared request/response contract for the Garden interpretation step (G8). */

export const gardenInterpretRequestSchema = z.strictObject({
    prompt: z.string().trim().min(1).max(500),
    trackId: z.enum(['drums', 'bass', 'melody', 'voice', 'fx']),
    drumVoice: z.string().max(24).optional(),
    seed: z.string().max(80),
    timbre: z.strictObject({
        synth: z.string().max(24),
        cutoffHz: z.number(),
        resonance: z.number(),
        attack: z.number(),
        decay: z.number(),
    }),
    controls: z.strictObject({
        tuningCents: z.number().optional(),
        atonality: z.number().optional(),
        effect: z.number().optional(),
        releaseSeconds: z.number().optional(),
        volumeDb: z.number().optional(),
    }).optional(),
    bpm: z.number().min(40).max(240).optional(),
    musicalKey: z.string().max(24).optional(),
});
export type GardenInterpretRequest = z.infer<typeof gardenInterpretRequestSchema>;

export type GardenIntent = 'variation' | 'not_garden' | 'clarify';
export type GardenProviderError = 'no_key' | 'timeout' | 'invalid_output' | 'http_error' | 'rate_limited';

export interface GardenInterpretation {
    source: 'openrouter' | 'local';
    model?: string;
    intent: GardenIntent;
    reply: string;
    biasOverrides: Partial<GrowBiasVector>;
    controls?: GardenPatchControls;
    names: [string, string, string];
    providerError?: GardenProviderError;
}

export const GARDEN_BIAS_AXES = ['bite', 'brightness', 'warmth', 'punch', 'space', 'movement'] as const;
export type GardenBiasAxis = typeof GARDEN_BIAS_AXES[number];

const biasValue = z.number().min(-1).max(1);
const nameValue = z.string().max(28);
export const gardenBiasVectorSchema = z.strictObject({
    bite: biasValue,
    brightness: biasValue,
    warmth: biasValue,
    punch: biasValue,
    space: biasValue,
    movement: biasValue,
});
export const gardenPatchControlsSchema = z.strictObject({
    tuningCents: z.number().min(-600).max(600).optional(),
    atonality: z.number().min(0).max(1).optional(),
    effect: z.number().min(0).max(1).optional(),
    releaseSeconds: z.number().min(0.02).max(4).optional(),
    volumeDb: z.number().min(-60).max(3).optional(),
});
export const gardenInterpretationSchema = z.strictObject({
    source: z.enum(['openrouter', 'local']),
    model: z.string().max(80).optional(),
    intent: z.enum(['variation', 'not_garden', 'clarify']),
    reply: z.string().max(280),
    biasOverrides: gardenBiasVectorSchema,
    controls: gardenPatchControlsSchema.optional(),
    names: z.tuple([nameValue, nameValue, nameValue]),
    providerError: z.enum(['no_key', 'timeout', 'invalid_output', 'http_error', 'rate_limited']).optional(),
}) satisfies z.ZodType<GardenInterpretation>;

const finiteOr = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Strip markup, links, emoji and control characters; keep one line of plain text. */
export function sanitizeText(value: unknown, maxLength = 280): string {
    if (typeof value !== 'string') return '';
    const text = value
        .replace(/<[^>]*>/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[`*_~]/g, '')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/[\p{Extended_Pictographic}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    return text.slice(0, Math.max(1, maxLength)).trim();
}

export function sanitizeName(value: unknown, fallback: string): string {
    const clean = sanitizeText(value, 28);
    return clean || fallback.slice(0, 28);
}

export function clampBias(raw: Partial<Record<GardenBiasAxis, unknown>> | null | undefined): GrowBiasVector {
    const source = raw || {};
    return {
        bite: round3(clamp(finiteOr(source.bite, 0), -1, 1)),
        brightness: round3(clamp(finiteOr(source.brightness, 0), -1, 1)),
        warmth: round3(clamp(finiteOr(source.warmth, 0), -1, 1)),
        punch: round3(clamp(finiteOr(source.punch, 0), -1, 1)),
        space: round3(clamp(finiteOr(source.space, 0), -1, 1)),
        movement: round3(clamp(finiteOr(source.movement, 0), -1, 1)),
    };
}

export function clampControls(raw: Partial<Record<keyof GardenPatchControls, unknown>> | null | undefined): GardenPatchControls | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const next: GardenPatchControls = {};
    if (Number.isFinite(raw.tuningCents)) next.tuningCents = round3(clamp(Number(raw.tuningCents), -600, 600));
    if (Number.isFinite(raw.atonality)) next.atonality = round3(clamp(Number(raw.atonality), 0, 1));
    if (Number.isFinite(raw.effect)) next.effect = round3(clamp(Number(raw.effect), 0, 1));
    if (Number.isFinite(raw.releaseSeconds)) next.releaseSeconds = round3(clamp(Number(raw.releaseSeconds), 0.02, 4));
    // GardenPatchControls supports up to +6 dB, but the interpretation layer
    // never recommends a boost above +3 dB.
    if (Number.isFinite(raw.volumeDb)) next.volumeDb = round3(clamp(Number(raw.volumeDb), -60, 3));
    return Object.keys(next).length > 0 ? next : undefined;
}

export function clampNames(raw: unknown, fallbacks: [string, string, string]): [string, string, string] {
    const values = Array.isArray(raw) ? raw : [];
    return [
        sanitizeName(values[0], fallbacks[0]),
        sanitizeName(values[1], fallbacks[1]),
        sanitizeName(values[2], fallbacks[2]),
    ];
}
