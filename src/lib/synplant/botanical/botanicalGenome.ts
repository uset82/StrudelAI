import { genomeCutoffHz, resolveTimbreGenes, type TrackGenome } from '../genome';
import type { GardenPatchControls } from '../gardenPatchControls';

/**
 * Botanical DNA: a pure, deterministic mapping from the sound genome and tone controls to plant
 * traits. The wood itself never changes shape; it is the shared hit-test skeleton. Traits only shape
 * leaves, roots, tendrils, moss and glow. Documented in docs/design/garden-3d/botanical-genome.md.
 */
export interface BotanicalTraits {
    /** 0 ovate (sine / square), 1 lanceolate (triangle / pink), 2 serrated (sawtooth). Follows the oscillator. */
    leafShape: 0 | 1 | 2;
    /** 0.55..1. A brighter filter means more leaves (harmonic exploration). */
    leafDensity: number;
    /** 1.6..2.5 leaf scale. Darker, warmer sounds grow broader leaves. */
    leafSize: number;
    /** 0.6..1.0. Sub and fundamental weight give deeper roots (bass is always deep). */
    rootDepth: number;
    /** 0.3..1.3 moss amount, from effect / space. */
    moss: number;
    /** 0..1 tendril curl, from filter resonance. */
    tendrilCurl: number;
    /** 0..1 chamber glow, from effect. */
    glow: number;
    /** 0..1 leaf asymmetry, from atonality. */
    asymmetry: number;
    /** 0..1 leaf droop, from release. */
    droop: number;
    /** 0..1 filter brightness, used for leaf tint. */
    brightness: number;
}

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

export function botanicalTraits(genome: TrackGenome, controls: GardenPatchControls = genome.controls ?? {}): BotanicalTraits {
    const timbre = resolveTimbreGenes(genome);
    const brightness = clamp(Math.log(genomeCutoffHz(genome) / 240) / Math.log(36));
    const shape: 0 | 1 | 2 = genome.synth === 'sawtooth' ? 2 : genome.synth === 'triangle' || genome.synth === 'pink' ? 1 : 0;
    const effect = clamp(controls.effect ?? genome.room ?? 0);
    const release = controls.releaseSeconds ?? timbre.decay;
    return {
        leafShape: shape,
        leafDensity: 0.55 + 0.45 * brightness,
        leafSize: 1.6 + 0.9 * (1 - brightness),
        rootDepth: genome.trackId === 'bass' || genome.trackId === 'drums' ? 1 : 0.6 + 0.4 * (1 - brightness),
        moss: clamp(0.4 + effect * 0.9, 0.3, 1.3),
        tendrilCurl: clamp(timbre.resonance / 14),
        glow: effect,
        asymmetry: clamp(controls.atonality ?? genome.spice ?? 0),
        droop: clamp((release - 0.02) / 3.98),
        brightness,
    };
}
