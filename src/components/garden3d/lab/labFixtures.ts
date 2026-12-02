import { mutateGenome, seededGenome, summarizeGenome, type TrackGenome } from '@/lib/synplant/genome';
import { renderGenomeWaveform } from '@/lib/synplant/botanical/waveform';
import { botanicalTraits } from '@/lib/synplant/botanical/botanicalGenome';

/**
 * Fixture data for the dev-only /garden-lab mock. Rows and waveforms come from the real genome
 * functions (seededGenome, mutateGenome, summarizeGenome) and the computed waveform renderer.
 * Only the chat copy and the reference knob values are taken from the reference image.
 */
export const LAB_SEED = 'subsoil';
export const LAB_PARENT: TrackGenome = seededGenome('bass', LAB_SEED, 'wild');
export const LAB_PLANT_SEED = `bass:${LAB_SEED}`;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function shortPattern(genome: TrackGenome): string {
    return genome.notes.replace(/[<>[\]~]/g, ' ').replace(/\*\d+/g, '').split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
}

export const LAB_FOREST: TrackGenome[] = Array.from({ length: 9 }, (_, i) => mutateGenome(LAB_PARENT, 'chaos', `lab-forest-${i}`));

export const LAB_LIBRARY_ROWS = LAB_FOREST.slice(0, 5).map((genome, index) => {
    const summary = summarizeGenome(genome);
    return {
        key: `row-${index}`,
        name: sentence(`${summary.vibe} ${genome.synth}`),
        pattern: shortPattern(genome),
        waveform: renderGenomeWaveform(genome, { points: 64 }),
        selected: index === 0,
    };
});

export const LAB_PARENT_SUMMARY = summarizeGenome(LAB_PARENT);
export const LAB_PARENT_WAVEFORM = renderGenomeWaveform(LAB_PARENT, { points: 64 });

/** "Warm Sub Square" in the reference: a warmer, darker square variant of the parent. */
export const LAB_CARD_GENOME: TrackGenome = { ...LAB_PARENT, synth: 'square', lpf: Math.min(0.85, LAB_PARENT.lpf + 0.25), spice: 0.22 };
export const LAB_CARD_WAVEFORM = renderGenomeWaveform(LAB_CARD_GENOME, { points: 80 });

/** Reference state of the five tone controls (the GardenPatchControls ranges). */
export const LAB_KNOBS = [
    { id: 'tuningCents', label: 'Tuning', value: '+333 ct', value01: (333 + 600) / 1200 },
    { id: 'atonality', label: 'Atonality', value: '49%', value01: 0.49 },
    { id: 'releaseSeconds', label: 'Release', value: '3.12 s', value01: (3.12 - 0.02) / 3.98 },
    { id: 'effect', label: 'Effect', value: '45%', value01: 0.45 },
    { id: 'volumeDb', label: 'Volume', value: '0 dB', value01: 60 / 66 },
] as const;

/** Lab growth: a lush but still deterministic look-dev state. */
export const LAB_RADII = [0.78, 0.72, 0.8, 0.74, 0.77, 0.7, 0.75, 0.71, 0.79, 0.73, 0.8, 0.76];

/** Botanical DNA of the parent patch with the reference tone controls applied. */
export const LAB_TRAITS = botanicalTraits(LAB_PARENT, { tuningCents: 333, atonality: 0.49, releaseSeconds: 3.12, effect: 0.45, volumeDb: 0 });
