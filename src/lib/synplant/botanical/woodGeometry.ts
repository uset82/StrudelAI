import { BufferAttribute, BufferGeometry, CatmullRomCurve3, Vector3 } from 'three';

export interface TaperedTubeOptions {
    /** Radius at the start of the curve. */
    radiusStart: number;
    /** Radius at the tip. */
    radiusEnd: number;
    /** Segments along the curve (default from the curve length). */
    tubularSegments?: number;
    radialSegments?: number;
    /** 0..1 value written to the `aTag` attribute (e.g. branch order). */
    tag?: number;
    /**
     * Parameterisation of `aAlong`:
     * - 'index' samples `getPoint(t)`, uniform per input point. It matches `visibleTwigPoints` /
     *   `twigProgress` exactly, so a growth shader reveals the same wood the hit layer tests against.
     * - 'arc' samples by arc length.
     * Default 'arc'.
     */
    parameterization?: 'index' | 'arc';
}

const scratchP = new Vector3();
const scratchN = new Vector3();

/**
 * Tapered tube along a Catmull-Rom curve through `points`. It works like THREE.TubeGeometry, but
 * the radius varies along the length.
 *
 * Attributes:
 * - position, normal, uv (u around, v along)
 * - `aAlong` (0..1 along the twig)
 * - `aCenter` (the centreline point; a reveal shader shrinks the tube towards it at the cut)
 * - `aTag`
 */
export function buildTaperedTube(points: ReadonlyArray<{ x: number; y: number; z: number }>, options: TaperedTubeOptions): BufferGeometry | null {
    if (points.length < 2) return null;
    const vectors = points.map(p => new Vector3(p.x, p.y, p.z));
    const curve = new CatmullRomCurve3(vectors, false, 'centripetal', 0.5);
    const length = curve.getLength();
    if (!(length > 0.01)) return null;
    const byIndex = options.parameterization === 'index';
    const tubular = Math.max(2, options.tubularSegments ?? Math.min(48, Math.ceil(length / 1.6)));
    const radial = Math.max(3, options.radialSegments ?? 6);
    const frames = curve.computeFrenetFrames(tubular, false);

    const ringSize = radial + 1;
    const vertexCount = (tubular + 1) * ringSize + 1; // + tip cap vertex
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const centers = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const along = new Float32Array(vertexCount);
    const tags = new Float32Array(vertexCount).fill(options.tag ?? 0);

    let v = 0;
    for (let i = 0; i <= tubular; i++) {
        const t = i / tubular;
        if (byIndex) curve.getPoint(t, scratchP);
        else curve.getPointAt(t, scratchP);
        // Ease the taper so twigs stay full near the base and thin out towards the tip.
        const radius = options.radiusStart + (options.radiusEnd - options.radiusStart) * Math.pow(t, 0.8);
        const N = frames.normals[i];
        const B = frames.binormals[i];
        for (let j = 0; j <= radial; j++) {
            const angle = (j / radial) * Math.PI * 2;
            const sin = Math.sin(angle);
            const cos = -Math.cos(angle);
            scratchN.set(cos * N.x + sin * B.x, cos * N.y + sin * B.y, cos * N.z + sin * B.z).normalize();
            positions[v * 3] = scratchP.x + radius * scratchN.x;
            positions[v * 3 + 1] = scratchP.y + radius * scratchN.y;
            positions[v * 3 + 2] = scratchP.z + radius * scratchN.z;
            normals[v * 3] = scratchN.x;
            normals[v * 3 + 1] = scratchN.y;
            normals[v * 3 + 2] = scratchN.z;
            centers[v * 3] = scratchP.x;
            centers[v * 3 + 1] = scratchP.y;
            centers[v * 3 + 2] = scratchP.z;
            uvs[v * 2] = j / radial;
            uvs[v * 2 + 1] = t;
            along[v] = t;
            v++;
        }
    }
    // A single tip vertex closes the tube.
    if (byIndex) curve.getPoint(1, scratchP);
    else curve.getPointAt(1, scratchP);
    const tangent = frames.tangents[tubular];
    positions[v * 3] = scratchP.x + tangent.x * options.radiusEnd;
    positions[v * 3 + 1] = scratchP.y + tangent.y * options.radiusEnd;
    positions[v * 3 + 2] = scratchP.z + tangent.z * options.radiusEnd;
    normals[v * 3] = tangent.x;
    normals[v * 3 + 1] = tangent.y;
    normals[v * 3 + 2] = tangent.z;
    centers[v * 3] = scratchP.x;
    centers[v * 3 + 1] = scratchP.y;
    centers[v * 3 + 2] = scratchP.z;
    uvs[v * 2] = 0.5;
    uvs[v * 2 + 1] = 1;
    along[v] = 1;
    const tip = v;

    const indices: number[] = [];
    for (let i = 0; i < tubular; i++) {
        for (let j = 0; j < radial; j++) {
            const a = i * ringSize + j;
            const b = (i + 1) * ringSize + j;
            const c = (i + 1) * ringSize + j + 1;
            const d = i * ringSize + j + 1;
            indices.push(a, b, d, b, c, d);
        }
    }
    const lastRing = tubular * ringSize;
    for (let j = 0; j < radial; j++) indices.push(lastRing + j, tip, lastRing + j + 1);

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
    geometry.setAttribute('aAlong', new BufferAttribute(along, 1));
    geometry.setAttribute('aCenter', new BufferAttribute(centers, 3));
    geometry.setAttribute('aTag', new BufferAttribute(tags, 1));
    geometry.setIndex(indices);
    return geometry;
}

/** Adds constant per-vertex attributes (e.g. aBranch, aBirth, aMaturity) to a tube before merging. */
export function addConstantAttributes(geometry: BufferGeometry, values: Record<string, number>): void {
    const count = geometry.getAttribute('position').count;
    for (const [name, value] of Object.entries(values)) {
        geometry.setAttribute(name, new BufferAttribute(new Float32Array(count).fill(value), 1));
    }
}
