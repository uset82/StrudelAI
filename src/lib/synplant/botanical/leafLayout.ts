import { getGardenPlantSkeleton, pointOnTwig, twigProgress, type GardenTwig } from '../plantGeometry';
import { skeletonToWorld } from './sectorGeometry';

/** Deterministic PRNG (same FNV-1a + LCG family as plantGeometry), so plants are reproducible. */
export function seededRandom(key: string): () => number {
    let state = 2166136261;
    for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 16777619);
    state >>>= 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

export interface LeafPlacement {
    branch: number;
    /** World position of the leaf base (y up). */
    x: number; y: number; z: number;
    /** In-plane direction of the leaf blade, in radians (math convention). */
    angle: number;
    /** Tilt out of the image plane, in radians. */
    tilt: number;
    /** Leaf length in world units. */
    length: number;
    /** 0..1 shade variation (instance colour). */
    shade: number;
    /** Leaf shape family: 0 ovate, 1 lanceolate, 2 serrated. */
    shape: 0 | 1 | 2;
    /** Attachment point along its twig (0..1, index-parameterised like visibleTwigPoints). */
    along: number;
    /** The twig's birth and maturity, so a shader can reveal the leaf exactly when the wood reaches it. */
    birth: number;
    maturity: number;
}

export interface LeafLayoutOptions {
    /** Per-branch growth (0..1), indexed by pitch class. Omit for every potential leaf (shader-revealed). */
    radii?: readonly number[];
    /** 0..1 leaf density (botanical genome). */
    density?: number;
    /** Size multiplier (botanical genome). */
    size?: number;
    /** Dominant shape family (from the oscillator). */
    shape?: 0 | 1 | 2;
    /** 0..1 angular asymmetry (from atonality). */
    asymmetry?: number;
    /** 0..1 droop: leaves tilt down and away with longer release. */
    droop?: number;
}

function tangentAngle(twig: GardenTwig, t: number): number {
    const a = skeletonToWorld(pointOnTwig(twig, Math.max(0, t - 0.03)));
    const b = skeletonToWorld(pointOnTwig(twig, Math.min(1, t + 0.03)));
    return Math.atan2(b.y - a.y, b.x - a.x);
}

/**
 * Leaves along the Garden skeleton, styled after the reference: a few broad leaves on the primary
 * stems, single leaves at lateral tips, and only small buds on finer twigs.
 * - With `radii`, only already-grown leaves are returned (`twigProgress`).
 * - Without `radii`, every potential leaf is returned together with its twig's birth/maturity, for
 *   the growth-reveal shader.
 * Deterministic for the same seed and options.
 */
export function layoutLeaves(seedKey: string, options: LeafLayoutOptions = {}): LeafPlacement[] {
    const skeleton = getGardenPlantSkeleton(seedKey);
    const density = Math.max(0.2, Math.min(1.4, options.density ?? 0.85));
    const size = options.size ?? 1;
    const asymmetry = Math.max(0, Math.min(1, options.asymmetry ?? 0.3));
    const droop = Math.max(0, Math.min(1, options.droop ?? 0.3));
    const leaves: LeafPlacement[] = [];
    skeleton.forEach((twigs, branch) => {
        const growth = options.radii ? options.radii[branch] ?? 0 : 1;
        twigs.forEach((twig, twigIndex) => {
            const visible = options.radii ? twigProgress(twig, growth) : 1;
            if (visible <= 0.05) return;
            const rng = seededRandom(`${seedKey}/leaf/${branch}/${twigIndex}`);
            const slots = twig.order === 0 ? [0.3, 0.5, 0.68, 0.84, 1] : twig.order === 1 ? [0.6, 1] : twig.order === 2 ? [1] : [];
            slots.forEach((slot, slotIndex) => {
                if (slot > visible + 0.02) return;
                const keep = twig.order === 0 ? 0.95 : twig.order === 1 ? 0.8 : 0.45;
                if (rng() > density * keep) return;
                const at = Math.min(visible, slot);
                const p = skeletonToWorld(pointOnTwig(twig, at));
                // The lower hemisphere shows hanging roots through the glass. Sparse small
                // basal leaves keep a played low branch visible without covering the root fan.
                if (p.y < -9 && rng() > (twig.order === 0 ? 0.42 : 0.10)) return;
                const side = (slotIndex + twigIndex) % 2 === 0 ? 1 : -1;
                const spread = (0.55 + rng() * 0.45 + asymmetry * (rng() - 0.5) * 0.8) * side;
                const tip = slot >= 0.99;
                // Leaves droop towards the floor (−y) as release grows; less on the upper side.
                const outward = tangentAngle(twig, at) + (tip ? (rng() - 0.5) * 0.4 : spread);
                const drooped = outward + droop * 0.3 * Math.sin(-Math.PI / 2 - outward);
                const scale = (twig.order === 0 ? 8.2 : twig.order === 1 ? 6.6 : 3.6) * (p.y < -9 ? 0.57 : 1);
                leaves.push({
                    branch,
                    x: p.x, y: p.y, z: p.z + 0.4,
                    angle: drooped,
                    tilt: (rng() - 0.5) * 0.8 - droop * 0.25,
                    // Limit long blades at the rim along their actual direction of growth.
                    length: Math.min(size * scale * (0.8 + rng() * 0.4) * (tip && twig.order > 0 ? 0.9 : 1),
                        Math.max(1, 63 - Math.hypot(p.x, p.y))),
                    shade: rng(),
                    shape: options.shape ?? 0,
                    along: at,
                    birth: twig.birth,
                    maturity: twig.maturity,
                });
            });
        });
    });
    return leaves;
}
