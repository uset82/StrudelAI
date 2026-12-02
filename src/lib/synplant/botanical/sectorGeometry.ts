import { GARDEN_RING_INNER_RATIO, GARDEN_RING_OUTER_RATIO, GARDEN_SEAM, GARDEN_VIEW, GARDEN_BRANCH_LABELS } from '@/components/homeGardenContracts';

/**
 * Ring geometry shared by the 3D instrument and its tests. All values are in the radial control's
 * 200-unit frame (centre at 0, 0). The sectors use exactly the DOM hit layer's radii, so the 3D
 * faces sit under the existing `[role=button][data-branch]` elements.
 */
export const GARDEN_RING = {
    /** Glass chamber radius (the plant is clamped to r ≤ 64). */
    chamber: 63.8,
    innerRing: { inner: 63.8, outer: 67.6 },
    sectorInner: GARDEN_RING_INNER_RATIO * GARDEN_VIEW, // 68
    sectorOuter: GARDEN_RING_OUTER_RATIO * GARDEN_VIEW, // 96
    /** Seam between neighbouring sectors, in degrees (same as the SVG ring). */
    seamDegrees: GARDEN_SEAM,
    rim: { inner: 96.3, outer: 102.4 },
} as const;

export const GARDEN_SECTOR_COUNT = GARDEN_BRANCH_LABELS.length; // 12
export const GARDEN_SECTOR_SPAN = (Math.PI * 2) / GARDEN_SECTOR_COUNT; // 30°

/**
 * Centre angle of sector `index`, in radians, using the math convention (y up, counter-clockwise
 * positive). C (index 0) sits at 12 o'clock, and the notes run clockwise.
 */
export function sectorCenterAngle(index: number): number {
    const i = ((Math.round(index) % GARDEN_SECTOR_COUNT) + GARDEN_SECTOR_COUNT) % GARDEN_SECTOR_COUNT;
    return Math.PI / 2 - i * GARDEN_SECTOR_SPAN;
}

/** Half of a sector's visible angular width (the 30° slot minus half a seam on each side). */
export function sectorHalfWidth(seamDegrees: number = GARDEN_RING.seamDegrees): number {
    return GARDEN_SECTOR_SPAN / 2 - ((seamDegrees * Math.PI) / 180) / 2;
}

/** Note index whose sector contains `angle` (radians, math convention). Inverse of sectorCenterAngle. */
export function sectorIndexAtAngle(angle: number): number {
    const fromTop = Math.PI / 2 - angle; // clockwise distance from 12 o'clock
    const turns = fromTop / GARDEN_SECTOR_SPAN;
    return ((Math.round(turns) % GARDEN_SECTOR_COUNT) + GARDEN_SECTOR_COUNT) % GARDEN_SECTOR_COUNT;
}

/** Polar → cartesian in the y-up world frame. */
export function polarPoint(radius: number, angle: number): { x: number; y: number } {
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/** Outline of one annular sector, centred on +Y (12 o'clock), as [x, y] points for a THREE.Shape. */
export function annularSectorOutline(inner: number, outer: number, halfWidth: number, segments = 24): Array<[number, number]> {
    const points: Array<[number, number]> = [];
    const start = Math.PI / 2 - halfWidth;
    const end = Math.PI / 2 + halfWidth;
    for (let s = 0; s <= segments; s++) {
        const a = start + ((end - start) * s) / segments;
        points.push([Math.cos(a) * outer, Math.sin(a) * outer]);
    }
    for (let s = segments; s >= 0; s--) {
        const a = start + ((end - start) * s) / segments;
        points.push([Math.cos(a) * inner, Math.sin(a) * inner]);
    }
    return points;
}

/**
 * Oblique "cabinet" shear used by both the SVG hit layer (`projectGardenPoint`: y_svg − 0.27·z) and
 * the 3D camera. In the y-up world frame, a point (x, y, z) appears at (x, y + 0.27·z).
 */
export const GARDEN_DEPTH_SHEAR = 0.27;

/** Garden skeleton point (y down) → 3D world point (y up). */
export function skeletonToWorld(p: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
    return { x: p.x, y: -p.y, z: p.z };
}

/** Screen-space (y up) position of a world point under the oblique camera. */
export function obliqueProject(p: { x: number; y: number; z: number }): { x: number; y: number } {
    return { x: p.x, y: p.y + GARDEN_DEPTH_SHEAR * p.z };
}
