import manifest from './studioSamples.json';

export const STUDIO_SOUNDS = {
    aether_rock_kick: { label: 'Recorded kick', role: 'drums', variants: 4 },
    aether_rock_snare: { label: 'Recorded snare', role: 'drums', variants: 4 },
    aether_rock_hat: { label: 'Recorded closed hi-hat', role: 'drums', variants: 4 },
    aether_rock_bass: { label: 'Recorded electric bass', role: 'bass', variants: 2, range: ['e1', 'c3'] },
    aether_rock_guitar: { label: 'Recorded electric guitar', role: 'melody', variants: 2, range: ['e2', 'e4'] },
} as const;

export type StudioSoundId = keyof typeof STUDIO_SOUNDS;

export const STUDIO_SAMPLE_BASE_URL = manifest.baseUrl;
export const STUDIO_SAMPLE_MANIFEST = manifest;

export function isStudioSoundId(value: string): value is StudioSoundId {
    return Object.prototype.hasOwnProperty.call(STUDIO_SOUNDS, value);
}

export function studioSoundIdsInCode(code: string): StudioSoundId[] {
    const names: string[] = code.toLowerCase().match(/\baether_rock_[a-z0-9_]+\b/g) || [];
    return [...new Set(names.filter(isStudioSoundId))];
}

export const STUDIO_SOUND_DEMOS: Record<StudioSoundId, string> = {
    aether_rock_kick: 's("aether_rock_kick:2 ~ aether_rock_kick:0 ~").gain(0.7)',
    aether_rock_snare: 's("~ aether_rock_snare:2 ~ aether_rock_snare:3").gain(0.6)',
    aether_rock_hat: 's("aether_rock_hat:0 aether_rock_hat:3 aether_rock_hat:1 aether_rock_hat:2").gain(0.35)',
    aether_rock_bass: 'note("e1 ~ a1 b1").s("aether_rock_bass").n("1 0").release(0.1).gain(0.75)',
    aether_rock_guitar: 'note("e2 a2 ~ b2").s("aether_rock_guitar").n("1 0").release(0.09).gain(0.7)',
};
