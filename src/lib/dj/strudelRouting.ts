import * as superdough from 'superdough';

// Reserved in tools/patch-superdough.mjs. Unleased DJ orbits never use studio output.
export const DJ_STRUDEL_ORBITS = { A: 71, B: 72 } as const;

type DjOrbitAdapter = {
    acquireStudioDjOrbits?: (deckA: AudioNode, deckB: AudioNode) => () => void;
};

const adapter: DjOrbitAdapter = superdough;

/** Connect the two private Strudel orbits to the DJ's post-DSP deck buses. */
export function acquireDjStrudelRouting(destinations: { A: AudioNode; B: AudioNode }): () => void {
    if (!adapter.acquireStudioDjOrbits) throw new Error('DJ Strudel routing unavailable. Reinstall studio dependencies.');
    return adapter.acquireStudioDjOrbits(destinations.A, destinations.B);
}
