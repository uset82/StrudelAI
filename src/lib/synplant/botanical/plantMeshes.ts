import { BufferAttribute, BufferGeometry, Color, Euler, Matrix4, Quaternion, Shape, ShapeGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getGardenPlantSkeleton, pointOnTwig, visibleTwigPoints } from '../plantGeometry';
import { addConstantAttributes, buildTaperedTube } from './woodGeometry';
import { seededRandom, type LeafPlacement } from './leafLayout';
import { GARDEN_RING, skeletonToWorld } from './sectorGeometry';

const BARK = new Color('#8a6a3a');
const STEM = new Color('#69932c');
const SHOOT = new Color('#b6c94c');
const ROOT = new Color('#c79952');
const ROOT_TIP = new Color('#9c7535');
const TENDRIL = new Color('#9fd468');

const smooth = (a: number, b: number, t: number) => {
    const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
    return x * x * (3 - 2 * x);
};

function paint(geometry: BufferGeometry, colorAt: (along: number) => Color): void {
    const along = geometry.getAttribute('aAlong');
    const colors = new Float32Array(along.count * 3);
    for (let i = 0; i < along.count; i++) {
        const c = colorAt(along.getX(i));
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
    }
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
}

function woodColor(order: number, scratch: Color) {
    return (along: number) => order === 0
        ? scratch.copy(BARK).lerp(STEM, smooth(0.04, 0.5, along)).lerp(SHOOT, smooth(0.75, 1, along) * 0.5)
        : scratch.copy(STEM).lerp(SHOOT, 0.25 + 0.6 * along);
}

function tubeFor(points: ReadonlyArray<{ x: number; y: number; z: number }>, width: number, order: number) {
    const trunk = order === 0;
    return buildTaperedTube(points, {
        radiusStart: width * (trunk ? 0.95 : 0.7),
        radiusEnd: width * (trunk ? 0.3 : 0.2),
        radialSegments: trunk ? 7 : order === 1 ? 5 : 4,
        tag: order / 3,
        parameterization: 'index',
    });
}

/**
 * All the wood a seed can grow, built once per seed. Each vertex carries aBranch, aBirth,
 * aMaturity and aAlong (index-parameterised), so the growth-reveal shader reproduces
 * `visibleTwigPoints` for any per-branch growth. Growth then becomes a uniform update.
 */
export function buildPlantWoodFull(seedKey: string): BufferGeometry | null {
    const skeleton = getGardenPlantSkeleton(seedKey);
    const parts: BufferGeometry[] = [];
    const scratch = new Color();
    skeleton.forEach((twigs, branch) => {
        for (const twig of twigs) {
            const geometry = tubeFor(twig.points.map(skeletonToWorld), twig.width, twig.order);
            if (!geometry) continue;
            paint(geometry, woodColor(twig.order, scratch));
            addConstantAttributes(geometry, { aBranch: branch, aBirth: twig.birth, aMaturity: twig.maturity });
            parts.push(geometry);
        }
    });
    if (!parts.length) return null;
    const merged = mergeGeometries(parts, false);
    parts.forEach(part => part.dispose());
    return merged;
}

/**
 * Wood of all 12 pitch branches at fixed growth, merged into one geometry. Used by tests and static
 * renders; it follows `visibleTwigPoints` exactly.
 */
export function buildPlantWood(seedKey: string, radii: readonly number[]): BufferGeometry | null {
    const skeleton = getGardenPlantSkeleton(seedKey);
    const parts: BufferGeometry[] = [];
    const scratch = new Color();
    skeleton.forEach((twigs, branch) => {
        const growth = radii[branch] ?? 0;
        for (const twig of twigs) {
            const points = visibleTwigPoints(twig, growth).map(skeletonToWorld);
            if (points.length < 2) continue;
            const geometry = tubeFor(points, twig.width, twig.order);
            if (!geometry) continue;
            paint(geometry, woodColor(twig.order, scratch));
            parts.push(geometry);
        }
    });
    if (!parts.length) return null;
    const merged = mergeGeometries(parts, false);
    parts.forEach(part => part.dispose());
    return merged;
}

/**
 * Spiral tendrils that curl from the tips of the primary stems (resonance → curl). Each carries its
 * trunk's reveal attributes plus an aAlong window, so it unfurls only once the stem is nearly grown.
 */
export function buildTendrilsFull(seedKey: string, curl = 0.5): BufferGeometry | null {
    const skeleton = getGardenPlantSkeleton(seedKey);
    const parts: BufferGeometry[] = [];
    const scratch = new Color();
    skeleton.forEach((twigs, branch) => {
        const random = seededRandom(`${seedKey}/tendril/${branch}`);
        // Coiled apical shoots prefer the canopy; lower trunks carry the roots.
        if (random() > 0.86) return;
        const trunk = twigs.find(twig => twig.order === 0);
        if (!trunk) return;
        const anchorAt = 0.40 + random() * 0.16;
        const base = skeletonToWorld(pointOnTwig(trunk, anchorAt));
        if (base.y < -10) return;
        const ahead = skeletonToWorld(pointOnTwig(trunk, anchorAt + 0.04));
        const heading = Math.atan2(ahead.y - base.y, ahead.x - base.x) + (random() < 0.5 ? -1 : 1) * (0.45 + random() * 0.65);
        const spin = random() < 0.5 ? -1 : 1;
        const reach = 5.5 + random() * 5.5;
        const curlRadius = 2.4 + curl * 2.3;
        const turns = 1.05 + curl * 0.62;
        const points: Array<{ x: number; y: number; z: number }> = [];
        for (let s = 0; s <= 35; s++) {
            const t = s / 35;
            let forward = reach * Math.min(1, t / 0.37);
            let lateral = 0;
            if (t > 0.37) {
                const f = (t - 0.37) / 0.63;
                const angle = turns * f * Math.PI * 2;
                const radius = curlRadius * (1 - f * 0.83);
                forward += Math.sin(angle) * radius;
                lateral = spin * (curlRadius - Math.cos(angle) * radius);
            }
            const p = {
                x: base.x + Math.cos(heading) * forward - Math.sin(heading) * lateral,
                y: base.y + Math.sin(heading) * forward + Math.cos(heading) * lateral,
                z: base.z + 0.3 + t * 2,
            };
            const distance = Math.hypot(p.x, p.y);
            if (distance > GARDEN_RING.chamber - 3) {
                const k = (GARDEN_RING.chamber - 3) / distance;
                p.x *= k;
                p.y *= k;
            }
            points.push(p);
        }
        const geometry = buildTaperedTube(points, { radiusStart: 0.43, radiusEnd: 0.09, radialSegments: 4, parameterization: 'index' });
        if (!geometry) return;
        paint(geometry, along => scratch.copy(STEM).lerp(TENDRIL, along));
        // Reveal with the trunk: aAlong is remapped into [anchorAt, anchorAt + 0.25].
        const along = geometry.getAttribute('aAlong');
        for (let i = 0; i < along.count; i++) along.setX(i, Math.min(1, anchorAt + along.getX(i) * 0.25));
        addConstantAttributes(geometry, { aBranch: branch, aBirth: trunk.birth, aMaturity: trunk.maturity });
        parts.push(geometry);
    });
    if (!parts.length) return null;
    const merged = mergeGeometries(parts, false);
    parts.forEach(part => part.dispose());
    return merged;
}

/** Seeded roots that spread down from the seed into the moss (sub weight → depth). */
export function buildPlantRoots(seedKey: string, depth = 0.85): BufferGeometry | null {
    const random = seededRandom(`${seedKey}/roots`);
    const parts: BufferGeometry[] = [];
    const scratch = new Color();
    const limit = GARDEN_RING.chamber - 4;
    const grow = (start: Vector3, direction: number, length: number, radius: number, steps: number, fork: boolean) => {
        const points = [start.clone()];
        let angle = direction;
        for (let s = 1; s <= steps; s++) {
            angle += (random() - 0.5) * 0.55;
            const last = points[s - 1];
            const p = new Vector3(last.x + Math.cos(angle) * length / steps, last.y + Math.sin(angle) * length / steps, Math.max(0.6, start.z - s * 0.22));
            const distance = Math.hypot(p.x, p.y);
            if (distance > limit) p.multiplyScalar(limit / distance).setZ(Math.max(0.6, start.z - s * 0.22));
            points.push(p);
        }
        const geometry = buildTaperedTube(points, { radiusStart: radius, radiusEnd: 0.06, radialSegments: 4 });
        if (geometry) {
            paint(geometry, along => scratch.copy(ROOT).lerp(ROOT_TIP, along));
            parts.push(geometry);
        }
        if (fork) {
            for (const at of [0.35, 0.6]) {
                const index = Math.round(at * steps);
                const side = random() < 0.5 ? -1 : 1;
                grow(points[index], angle + side * (0.5 + random() * 0.5), length * (0.37 + random() * 0.25), radius * 0.44, 6, false);
            }
        }
    };
    const count = 11;
    for (let r = 0; r < count; r++) {
        const direction = -Math.PI / 2 + ((r / (count - 1)) - 0.5) * 2.5 + (random() - 0.5) * 0.25;
        const start = new Vector3(Math.cos(direction) * 6, Math.sin(direction) * 6 - 1.5, 5.2);
        grow(start, direction, (30 + random() * 24) * depth, 0.82, 16, true);
    }
    if (!parts.length) return null;
    const merged = mergeGeometries(parts, false);
    parts.forEach(part => part.dispose());
    return merged;
}

/**
 * Unit leaf blade along +X (base at the origin, tip at x = 1), with a midrib fold and an arch.
 * Shapes: 0 ovate (broad, drip tip), 1 lanceolate, 2 serrated. UVs run along the blade (u) and
 * across it (v).
 */
export function buildLeafGeometry(shapeKind: 0 | 1 | 2 = 0): BufferGeometry {
    const width = shapeKind === 0 ? 0.34 : shapeKind === 1 ? 0.2 : 0.24;
    const steps = 22;
    const half = (x: number) => {
        // Ovate: widest about a third of the way out, tapering to a drip tip.
        const body = shapeKind === 0
            ? Math.pow(Math.sin(Math.PI * Math.min(1, x)), 0.75) * (1 - 0.45 * x) * (1 + 0.25 * Math.exp(-((x - 0.3) ** 2) / 0.03))
            : Math.pow(Math.sin(Math.PI * Math.min(1, x * 1.02)), 0.85) * (1 - 0.3 * x);
        let w = width * body;
        if (shapeKind === 2) w *= 1 + 0.12 * Math.abs(Math.sin(x * Math.PI * 7));
        return w;
    };
    const shape = new Shape();
    shape.moveTo(0, 0);
    for (let i = 1; i <= steps; i++) shape.lineTo(i / steps, half(i / steps));
    for (let i = steps - 1; i >= 1; i--) shape.lineTo(i / steps, -half(i / steps));
    shape.closePath();
    const geometry = new ShapeGeometry(shape, 2);
    const position = geometry.getAttribute('position');
    const uv = new Float32Array(position.count * 2);
    for (let i = 0; i < position.count; i++) {
        const x = position.getX(i);
        const y = position.getY(i);
        position.setZ(i, 0.12 * Math.sin(Math.PI * x) - 0.5 * Math.abs(y) - 0.05 * x * x);
        uv[i * 2] = x;
        uv[i * 2 + 1] = 0.5 + y / (2 * width);
    }
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    return geometry;
}

const LEAF_LIGHT = new Color('#edf29f');
const LEAF_DEEP = new Color('#839855');

export interface LeafInstanceData {
    matrices: Float32Array;
    colors: Float32Array;
    /** Per-instance reveal attributes: branch, along, birth, maturity. */
    reveal: Float32Array;
}

/** Instance matrices, colours and reveal attributes for leaf placements. */
export function leafInstanceData(leaves: readonly LeafPlacement[]): LeafInstanceData {
    const matrices = new Float32Array(leaves.length * 16);
    const colors = new Float32Array(leaves.length * 3);
    const reveal = new Float32Array(leaves.length * 4);
    const matrix = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3();
    const rotation = new Quaternion();
    const euler = new Euler(0, 0, 0, 'ZXY');
    const color = new Color();
    leaves.forEach((leaf, i) => {
        position.set(leaf.x, leaf.y, leaf.z);
        euler.set(leaf.tilt, 0, leaf.angle, 'ZXY');
        rotation.setFromEuler(euler);
        scale.setScalar(leaf.length);
        matrix.compose(position, rotation, scale);
        matrix.toArray(matrices, i * 16);
        color.copy(LEAF_DEEP).lerp(LEAF_LIGHT, 0.25 + leaf.shade * 0.75);
        colors[i * 3] = color.r;
        colors[i * 3 + 1] = color.g;
        colors[i * 3 + 2] = color.b;
        reveal[i * 4] = leaf.branch;
        reveal[i * 4 + 1] = leaf.along;
        reveal[i * 4 + 2] = leaf.birth;
        reveal[i * 4 + 3] = leaf.maturity;
    });
    return { matrices, colors, reveal };
}

export interface MossClump { x: number; y: number; z: number; scale: number; tone: number }

/** Peat-moss clumps hugging the lower chamber wall (effect / space → amount). */
export function layoutMoss(seedKey: string, amount = 1): MossClump[] {
    const random = seededRandom(`${seedKey}/moss`);
    const clumps: MossClump[] = [];
    const count = Math.round(580 * amount);
    for (let i = 0; i < count; i++) {
        // A mossy mound hugging the lower wall: dense at the bottom, thinning up the sides.
        const spread = Math.pow(random(), 1.4);
        const angle = -Math.PI / 2 + (random() < 0.5 ? -1 : 1) * spread * Math.PI * 0.36;
        const radius = GARDEN_RING.chamber - 1.5 - Math.pow(random(), 2.2) * (14 - spread * 8);
        clumps.push({
            x: Math.cos(angle) * radius,
            y: Math.sin(angle) * radius,
            z: random() * 2.2 - 1.2,
            scale: 0.8 + random() * 1.4 * (1 - spread * 0.5),
            tone: random(),
        });
    }
    return clumps;
}

/** An overlapping spray of leafy gametophytes. Each tuft instances the same 22 triangles. */
export function buildMossTuft(): BufferGeometry {
    const vertices: number[] = [];
    for (let stem = 0; stem < 2; stem++) {
        const x = stem ? -0.26 : 0.26;
        const sway = stem ? -0.36 : 0.29;
        for (let level = 0; level < 5; level++) {
            const y = level * 0.20;
            const centre = x + sway * y * y;
            const width = 0.35 * (1.12 - level * 0.15);
            for (const side of [-1, 1]) {
                vertices.push(centre, y, 0, centre + side * width, y + 0.18, 0.04,
                    centre + side * width * 1.1, y + 0.45, 0.13);
            }
        }
        vertices.push(x, 0, 0, x + sway + 0.04, 1.17, 0.10, x + sway - 0.08, 0.97, 0);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    geometry.computeVertexNormals();
    return geometry;
}
