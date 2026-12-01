/** Garden space uses the radial control's 200-unit frame, with the seed at (0, 0). */
export type GardenPoint3 = { x: number; y: number; z: number };

export interface GardenTwig {
    branch: number;
    order: number;
    birth: number;
    maturity: number;
    width: number;
    hue: number;
    points: GardenPoint3[];
}

export type GardenPlantSkeleton = readonly (readonly GardenTwig[])[];
export const GARDEN_SEED_SIZE = 6.5;
const depthProjection = 0.27;

export function projectGardenPoint(p: GardenPoint3) {
    return { x: p.x, y: p.y - p.z * depthProjection };
}

function hash(key: string): number {
    let value = 2166136261;
    for (let i = 0; i < key.length; i++) value = Math.imul(value ^ key.charCodeAt(i), 16777619);
    return value >>> 0;
}

function randomFrom(key: string) {
    let state = hash(key);
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function pointOnTwig(twig: GardenTwig, t: number): GardenPoint3 {
    const index = clamp(t) * (twig.points.length - 1);
    const a = twig.points[Math.floor(index)];
    const b = twig.points[Math.min(twig.points.length - 1, Math.floor(index) + 1)];
    return { x: lerp(a.x, b.x, index % 1), y: lerp(a.y, b.y, index % 1), z: lerp(a.z, b.z, index % 1) };
}

function makeBranch(seed: string, branch: number): GardenTwig[] {
    const twigs: GardenTwig[] = [];
    const baseAngle = branch * Math.PI / 6 - Math.PI / 2;
    const baseRng = randomFrom(seed + '/' + branch);
    const rootAngle = baseAngle + (baseRng() - 0.5) * 0.55;
    const reach = 53 + baseRng() * 9;
    const seedZ = 4 + baseRng() * 2;
    const root = { x: Math.cos(rootAngle) * 3.8, y: Math.sin(rootAngle) * 3.8 + seedZ * depthProjection, z: seedZ };

    function makeTwig(path: string, start: GardenPoint3, angle: number, length: number,
        width: number, birth: number, maturity: number, order: number, handedness: number): GardenTwig {
        const rng = randomFrom(seed + '/' + branch + '/' + path);
        const curve = (rng() - 0.5) * (order === 0 ? 1.05 : 1.22);
        const wave = (0.12 + rng() * (order === 0 ? 0.28 : 0.51)) * handedness;
        const phase = rng() * 2;
        const lift = (rng() - 0.35) * (order === 0 ? 9 : length * 0.38);
        const arch = length * (0.06 + rng() * 0.15);
        const count = order === 0 ? 14 : order === 1 ? 8 : 4;
        const points = [start];
        for (let i = 1; i <= count; i++) {
            const t = i / count;
            const direction = angle + curve * t + wave * Math.sin(Math.PI * 1.6 * t + phase);
            const last = points[i - 1];
            const p = {
                x: last.x + Math.cos(direction) * length / count,
                y: last.y + Math.sin(direction) * length / count,
                z: Math.max(0.7, start.z + lift * t + arch * Math.sin(Math.PI * t)),
            };
            // Project the outermost tips inside the stationary note ring.
            const view = projectGardenPoint(p);
            const distance = Math.hypot(view.x, view.y);
            if (distance > 62) {
                p.x *= 62 / distance;
                p.y = view.y * 62 / distance + p.z * depthProjection;
            }
            points.push(p);
        }
        const twig = { branch, order, birth, maturity, width, hue: rng(), points };
        twigs.push(twig);
        return twig;
    }

    function fork(parent: GardenTwig, path: string, at: number, side: number, end: number, length: number, width: number) {
        const rng = randomFrom(seed + '/fork/' + branch + '/' + path);
        const start = pointOnTwig(parent, at);
        const next = pointOnTwig(parent, at + 0.035);
        const tangent = Math.atan2(next.y - start.y, next.x - start.x);
        const spread = side * (0.37 + 0.69 * rng());
        return makeTwig(path, start, tangent + spread, length, width,
            lerp(parent.birth, parent.maturity, at), end, parent.order + 1, side);
    }

    // A short, crooked sprout is already above the seed at zero. A branch's
    // existing wood never changes shape as later portions and new tips emerge.
    const trunk = makeTwig('stem', root, baseAngle + (baseRng() - 0.5) * 0.42,
        reach, 0.86 + baseRng() * 0.38, -0.24 - baseRng() * 0.07, 1, 0, baseRng() < 0.5 ? -1 : 1);
    const initialSide = baseRng() < 0.5 ? -1 : 1;
    for (let i = 0; i < 7; i++) {
        const side = i % 2 === 0 ? initialSide : -initialSide;
        const at = 0.14 + i * 0.112 + baseRng() * 0.045;
        const born = lerp(trunk.birth, 1, at);
        const end = Math.min(1, born + 0.34 + baseRng() * 0.13);
        const length = (9 + baseRng() * 8) * (1.09 - at * 0.48);
        const twig = fork(trunk, 'l' + i, at, side, end, length, trunk.width * (0.55 - at * 0.19));
        for (let j = 0; j < 3; j++) {
            const branchAt = 0.28 + j * 0.22 + baseRng() * 0.14;
            const sproutBirth = lerp(twig.birth, twig.maturity, branchAt);
            const sproutEnd = Math.min(1, sproutBirth + 0.16 + baseRng() * 0.12);
            const sprout = fork(twig, 'l' + i + 's' + j, branchAt, j % 2 ? side : -side,
                sproutEnd, length * (0.31 + baseRng() * 0.25), twig.width * 0.66);
            if (j === 1 || (j === 0 && i % 2 === 0)) {
                const tipAt = 0.47 + baseRng() * 0.16;
                const tipBirth = lerp(sprout.birth, sprout.maturity, tipAt);
                fork(sprout, 'l' + i + 's' + j + 't', tipAt, -side, Math.min(1, tipBirth + 0.16),
                    length * (0.11 + baseRng() * 0.10), sprout.width * 0.65);
            }
        }
    }
    return twigs;
}

const skeletons = new Map<string, GardenPlantSkeleton>();

/** Bounded cache also lets pointer picking reuse the exact displayed geometry. */
export function getGardenPlantSkeleton(seedKey: string): GardenPlantSkeleton {
    const cached = skeletons.get(seedKey);
    if (cached) return cached;
    const plant = Array.from({ length: 12 }, (_, i) => makeBranch(seedKey, i));
    if (skeletons.size >= 12) skeletons.delete(skeletons.keys().next().value!);
    skeletons.set(seedKey, plant);
    return plant;
}

export function twigProgress(twig: GardenTwig, growth: number): number {
    const g = clamp(growth);
    // Young shoots extend first. Later travel fills in the crown with finer
    // divisions. This keeps the starter patch recognizably branched at 25%.
    const age = 1.65 * g - 0.65 * g * g;
    return clamp((age - twig.birth) / Math.max(0.001, twig.maturity - twig.birth));
}

export function visibleTwigPoints(twig: GardenTwig, growth: number): GardenPoint3[] {
    const fraction = twigProgress(twig, growth);
    if (fraction <= 0) return [];
    if (fraction >= 1) return twig.points;
    const exact = (twig.points.length - 1) * fraction;
    const points = twig.points.slice(0, Math.floor(exact) + 1);
    if (exact % 1 > 1e-5) points.push(pointOnTwig(twig, fraction));
    return points;
}

export interface GardenTwigHit { branch: number; x: number; y: number; distance: number }

/** Nearest point on visible wood in the projected 200-unit space. The center seed and pitch ring belong to other controls. */
export function nearestGardenTwig(skeleton: GardenPlantSkeleton, radii: readonly number[],
    dx: number, dy: number, enter: number, latched: number | null = null, exit = enter): GardenTwigHit | null {
    if (Math.hypot(dx, dy) <= GARDEN_SEED_SIZE || Math.hypot(dx, dy) >= 65) return null;
    let nearest: GardenTwigHit | null = null;
    let prior: GardenTwigHit | null = null;
    for (const branch of skeleton) {
        let best: GardenTwigHit | null = null;
        for (const twig of branch) {
            const points = visibleTwigPoints(twig, radii[twig.branch] ?? 0);
            for (let i = 1; i < points.length; i++) {
                const a = projectGardenPoint(points[i - 1]), b = projectGardenPoint(points[i]);
                const x = b.x - a.x, y = b.y - a.y;
                const t = clamp(((dx - a.x) * x + (dy - a.y) * y) / (x * x + y * y || 1));
                const px = a.x + t * x, py = a.y + t * y;
                const distance = Math.max(0, Math.hypot(dx - px, dy - py) - twig.width * 0.45);
                if (distance <= exit && (!best || distance < best.distance)) best = { branch: twig.branch, x: px, y: py, distance };
            }
        }
        if (!best) continue;
        if (best.branch === latched) prior = best;
        if (best.distance <= enter && (!nearest || best.distance < nearest.distance)) nearest = best;
    }
    // Hold the nearest branch across adjacent fork tips without preventing a
    // deliberate move onto a different branch. All lengths are screen-scaled.
    if (prior && (!nearest || nearest.distance + enter * 0.18 >= prior.distance)) return prior;
    return nearest;
}

export function hitGardenPlantBranch(skeleton: GardenPlantSkeleton, radii: readonly number[],
    dx: number, dy: number, tolerance = 3): number | null {
    return nearestGardenTwig(skeleton, radii, dx, dy, tolerance)?.branch ?? null;
}
