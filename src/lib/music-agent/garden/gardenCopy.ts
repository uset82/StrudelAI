import type { GrowBiasVector } from '@/lib/synplant/growVariations';
import type { GardenPatchControls } from '@/lib/synplant/gardenPatchControls';
import type {
    GardenInterpretRequest, GardenProviderError,
} from './gardenInterpretation';

/** Garden chat copy and patch-card naming. Plain text, no markup, no emoji. */

export const GARDEN_COPY = {
    fallbackLabel: 'Local interpreter — AI unavailable.',
    pending: 'Growing three branches…',
    ready: 'Audition A/B/C, then Apply.',
    apply: 'Apply',
    audition: 'Audition',
    clarify: 'Tell me which sound should change and what you want to hear.',
    notGarden: 'That asks for a whole track. Garden grows three variations of the current sound; open Studio chat for a full arrangement.',
    targetMismatch: 'That names a different sound. Select it in Garden, or ask for this sound instead.',
    error: 'I could not grow that. Try a shorter request about this sound.',
} as const;

const ROLE_LABELS: Record<GardenInterpretRequest['trackId'], string> = {
    drums: 'Drums',
    bass: 'Bass',
    melody: 'Melody',
    voice: 'Voice',
    fx: 'FX',
};

const SYNTH_LABELS: Record<string, string> = {
    sine: 'Sine',
    triangle: 'Triangle',
    sawtooth: 'Saw',
    saw: 'Saw',
    square: 'Square',
    pink: 'Pink',
    white: 'White',
    supersaw: 'Super Saw',
};

const ADJECTIVES = ['Warm Sub', 'Round', 'Clear', 'Bright', 'Punchy', 'Wide', 'Biting', 'Airy', 'Focused'] as const;

export function roleLabel(trackId: GardenInterpretRequest['trackId']): string {
    return ROLE_LABELS[trackId] ?? 'Sound';
}

export function synthLabel(synth: string): string {
    const key = (synth || '').trim().toLowerCase();
    return SYNTH_LABELS[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Square');
}

function primaryAdjective(bias: GrowBiasVector): string {
    if (bias.warmth >= 0.35) return 'Warm Sub';
    if (bias.punch >= 0.5) return 'Punchy';
    if (bias.bite >= 0.5) return 'Biting';
    if (bias.brightness >= 0.4) return 'Bright';
    if (bias.space >= 0.4) return 'Wide';
    if (bias.movement >= 0.4) return 'Detuned';
    return 'Round';
}

function adjectivesFor(bias: GrowBiasVector): [string, string, string] {
    const primary = primaryAdjective(bias);
    const ordered = [primary, ...ADJECTIVES.filter((value) => value !== primary)];
    return [ordered[0], ordered[1], ordered[2]];
}

/** <character> <role> <synth>, each label capped at 28 chars. */
export function buildPatchNames(
    request: Pick<GardenInterpretRequest, 'trackId' | 'timbre'>,
    bias: GrowBiasVector,
): [string, string, string] {
    const role = roleLabel(request.trackId);
    const synth = synthLabel(request.timbre.synth);
    const names = adjectivesFor(bias).map((adjective) => `${adjective} ${role} ${synth}`.slice(0, 28).trim());
    return [names[0], names[1], names[2]];
}

function traitPhrases(bias: GrowBiasVector): string[] {
    const phrases: string[] = [];
    if (bias.warmth >= 0.2) phrases.push('more sub weight');
    if (bias.punch >= 0.2) phrases.push('more punch');
    if (bias.bite >= 0.2) phrases.push('more bite');
    if (bias.brightness >= 0.2) phrases.push('a brighter top');
    if (bias.space >= 0.2) phrases.push('more space');
    if (bias.movement >= 0.2) phrases.push('more movement');
    return phrases;
}

function controlPhrases(controls: GardenPatchControls | undefined): string[] {
    if (!controls) return [];
    const phrases: string[] = [];
    if (controls.volumeDb !== undefined && controls.volumeDb < 0) phrases.push('a quieter output');
    if (controls.volumeDb !== undefined && controls.volumeDb > 0) phrases.push('a louder output');
    if (controls.releaseSeconds !== undefined && controls.releaseSeconds > 0.5) phrases.push('a longer tail');
    if (controls.releaseSeconds !== undefined && controls.releaseSeconds < 0.2) phrases.push('a shorter tail');
    if (controls.effect !== undefined && controls.effect > 0.2) phrases.push('wider space');
    if (controls.atonality !== undefined && controls.atonality > 0.2) phrases.push('more detune');
    if (controls.tuningCents !== undefined && controls.tuningCents !== 0) {
        const direction = controls.tuningCents > 0 ? 'up' : 'down';
        phrases.push(`${direction} ${Math.abs(Math.round(controls.tuningCents))} cents`);
    }
    return phrases;
}

export function variationReply(input: {
    trackId: GardenInterpretRequest['trackId'];
    bias: GrowBiasVector;
    controls?: GardenPatchControls;
}): string {
    const role = roleLabel(input.trackId).toLowerCase();
    const traits = [...traitPhrases(input.bias), ...controlPhrases(input.controls)];
    if (traits.length === 0) return `Grew three ${role} branches from this seed. Audition A/B/C, then Apply.`;
    const summary = traits.slice(0, 3).join(', ');
    return `Grew three ${role} branches with ${summary}. Audition A/B/C, then Apply.`.slice(0, 280);
}

export function localFallbackReply(input: {
    trackId: GardenInterpretRequest['trackId'];
    bias: GrowBiasVector;
    providerError?: GardenProviderError;
}): string {
    const base = variationReply({ trackId: input.trackId, bias: input.bias });
    return `${GARDEN_COPY.fallbackLabel} ${base}`.slice(0, 280);
}

export function clarifyReply(reason: 'target_mismatch' | 'no_change' | 'ambiguous' = 'no_change'): string {
    if (reason === 'target_mismatch') return GARDEN_COPY.targetMismatch;
    if (reason === 'ambiguous') return 'I can grow that, but which sound should change? Name drums, bass, melody, voice or FX.';
    return `${GARDEN_COPY.clarify} For example: “Give this bass more sub punch and make it warmer.”`;
}

export function notGardenReply(): string {
    return GARDEN_COPY.notGarden;
}

export function targetMismatchReply(requested: string, active: string): string {
    return `${GARDEN_COPY.targetMismatch} The plant is set to ${active}; this request names ${requested}.`.slice(0, 280);
}
