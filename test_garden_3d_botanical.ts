import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { botanicalTraits } from './src/lib/synplant/botanical/botanicalGenome';
import { layoutLeaves } from './src/lib/synplant/botanical/leafLayout';
import { buildPlantWoodFull } from './src/lib/synplant/botanical/plantMeshes';
import { seededGenome, type TrackGenome } from './src/lib/synplant/genome';
import { getGardenPlantSkeleton, twigProgress } from './src/lib/synplant/plantGeometry';

const base = (): TrackGenome => ({ ...seededGenome('bass', 'subsoil', 'wild'), synth: 'square', lpf: 0.5, spice: 0.3, room: 0.2 });

test('G3D-B1 · botanical traits are deterministic and follow the documented directions', () => {
    const g = base();
    assert.deepEqual(botanicalTraits(g), botanicalTraits({ ...g }));
    const bright = botanicalTraits({ ...g, lpf: 0.05 });
    const dark = botanicalTraits({ ...g, lpf: 0.95 });
    assert.ok(bright.leafDensity > dark.leafDensity, 'brighter filter → more leaves');
    assert.ok(dark.leafSize > bright.leafSize, 'darker, warmer sound → broader leaves');
    assert.equal(botanicalTraits({ ...g, synth: 'sawtooth' }).leafShape, 2);
    assert.equal(botanicalTraits({ ...g, synth: 'triangle' }).leafShape, 1);
    assert.equal(botanicalTraits({ ...g, synth: 'sine' }).leafShape, 0);
    assert.ok(botanicalTraits(g, { effect: 0.9 }).moss > botanicalTraits(g, { effect: 0.1 }).moss, 'effect → moss');
    assert.ok(botanicalTraits(g, { releaseSeconds: 3.5 }).droop > botanicalTraits(g, { releaseSeconds: 0.1 }).droop, 'release → droop');
    assert.equal(botanicalTraits(g, { atonality: 0.7 }).asymmetry, 0.7);
    assert.equal(botanicalTraits(g).rootDepth, 1, 'bass roots are deep');
    assert.ok(botanicalTraits({ ...g, trackId: 'melody', lpf: 0.05 }).rootDepth < 1);
    assert.ok(botanicalTraits({ ...g, resonance: 12 }).tendrilCurl > botanicalTraits({ ...g, resonance: 1 }).tendrilCurl, 'resonance → curl');
});

test('G3D-B2 · the reveal shader uses exactly twigProgress, so the 3D wood equals the hit geometry', () => {
    const shader = readFileSync('src/components/garden3d/materials/growthReveal.ts', 'utf8');
    assert.match(shader, /float age = 1\.65 \* g - 0\.65 \* g \* g;/);
    assert.match(shader, /clamp\(\(age - birth\) \/ max\(0\.001, maturity - birth\), 0\.0, 1\.0\)/);
    const source = readFileSync('src/lib/synplant/plantGeometry.ts', 'utf8');
    assert.match(source, /const age = 1\.65 \* g - 0\.65 \* g \* g;/);
    // The JS mirror of the GLSL formula reproduces twigProgress for every twig and growth.
    const glslProgress = (g: number, birth: number, maturity: number) => {
        const age = 1.65 * g - 0.65 * g * g;
        return Math.max(0, Math.min(1, (age - birth) / Math.max(0.001, maturity - birth)));
    };
    for (const twig of getGardenPlantSkeleton('bass:subsoil').flat().slice(0, 60)) {
        for (const g of [0, 0.1, 0.25, 0.5, 0.75, 1]) assert.ok(Math.abs(glslProgress(g, twig.birth, twig.maturity) - twigProgress(twig, g)) < 1e-12);
    }
});

test('G3D-B3 · full wood carries reveal attributes; leaves record their attachment for the shader', () => {
    const wood = buildPlantWoodFull('bass:subsoil')!;
    for (const name of ['aAlong', 'aBranch', 'aBirth', 'aMaturity', 'aCenter', 'color']) assert.ok(wood.getAttribute(name), `missing ${name}`);
    const branches = new Set(Array.from(wood.getAttribute('aBranch').array as Float32Array));
    assert.equal(branches.size, 12);
    const leaves = layoutLeaves('bass:subsoil', { density: 1 });
    assert.ok(leaves.length > 40, `only ${leaves.length} leaves`);
    for (const leaf of leaves) {
        assert.ok(leaf.along >= 0 && leaf.along <= 1 && leaf.maturity > leaf.birth);
        assert.ok(Math.hypot(leaf.x, leaf.y) < 70, 'leaves stay inside the chamber');
    }
    // A grown subset (with radii) is a subset of the full layout's attachment points.
    const grown = layoutLeaves('bass:subsoil', { density: 1, radii: Array(12).fill(1) });
    assert.equal(grown.length, leaves.length);
});
