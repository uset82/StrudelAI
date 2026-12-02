import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import {
    GARDEN_RING, GARDEN_SECTOR_COUNT, GARDEN_SECTOR_SPAN, sectorCenterAngle, sectorHalfWidth, sectorIndexAtAngle,
    skeletonToWorld, obliqueProject,
} from './src/lib/synplant/botanical/sectorGeometry';
import { createObliqueCamera } from './src/components/garden3d/scene/obliqueProjection';
import { getGardenPlantSkeleton, projectGardenPoint, visibleTwigPoints } from './src/lib/synplant/plantGeometry';
import { GARDEN_RING_INNER_RATIO, GARDEN_RING_OUTER_RATIO, GARDEN_VIEW, GARDEN_SEAM } from './src/components/homeGardenContracts';
import { layoutLeaves } from './src/lib/synplant/botanical/leafLayout';
import { buildPlantWood } from './src/lib/synplant/botanical/plantMeshes';
import { GARDEN_NOTE_RING } from './src/store/useGardenStore';

test('G3D-G1 · exactly twelve 30° sectors, C at 12 o\'clock, notes clockwise', () => {
    assert.equal(GARDEN_SECTOR_COUNT, 12);
    assert.deepEqual([...GARDEN_NOTE_RING], ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);
    assert.ok(Math.abs(GARDEN_SECTOR_SPAN - Math.PI / 6) < 1e-12);
    assert.ok(Math.abs(sectorCenterAngle(0) - Math.PI / 2) < 1e-12, 'C at the top');
    // Clockwise: C# sits 30° clockwise of C (to the right of 12 o'clock, so x > 0).
    assert.ok(Math.cos(sectorCenterAngle(1)) > 0 && Math.sin(sectorCenterAngle(1)) > 0);
    assert.ok(Math.abs(Math.cos(sectorCenterAngle(3)) - 1) < 1e-9, 'D# at 3 o\'clock');
    assert.ok(Math.abs(Math.sin(sectorCenterAngle(6)) + 1) < 1e-9, 'F# at 6 o\'clock');
    for (let i = 0; i < 12; i++) assert.equal(sectorIndexAtAngle(sectorCenterAngle(i)), i);
    // Every slot is 30°: visible face (2 × half width) + one seam.
    const seam = (GARDEN_SEAM * Math.PI) / 180;
    assert.ok(Math.abs(2 * sectorHalfWidth() + seam - Math.PI / 6) < 1e-12);
});

test('G3D-G2 · 3D sector radii equal the DOM hit layer radii', () => {
    assert.equal(GARDEN_RING.sectorInner, GARDEN_RING_INNER_RATIO * GARDEN_VIEW);
    assert.equal(GARDEN_RING.sectorOuter, GARDEN_RING_OUTER_RATIO * GARDEN_VIEW);
    assert.ok(GARDEN_RING.chamber < GARDEN_RING.sectorInner && GARDEN_RING.rim.inner > GARDEN_RING.sectorOuter);
});

test('G3D-G3 · the oblique camera reproduces projectGardenPoint within 0.01 units', () => {
    const camera = createObliqueCamera();
    camera.left = -150; camera.right = 150; camera.top = 150; camera.bottom = -150;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const skeleton = getGardenPlantSkeleton('bass:subsoil');
    let checked = 0;
    for (const branch of skeleton) {
        for (const twig of branch.slice(0, 3)) {
            for (const p of visibleTwigPoints(twig, 0.8)) {
                const world = skeletonToWorld(p);
                const ndc = new Vector3(world.x, world.y, world.z).project(camera);
                const screen = { x: ndc.x * 150, y: ndc.y * 150 }; // NDC → world units (frustum ±150)
                const svg = projectGardenPoint(p); // y down
                assert.ok(Math.abs(screen.x - svg.x) < 0.01, `x ${screen.x} vs ${svg.x}`);
                assert.ok(Math.abs(screen.y - -svg.y) < 0.01, `y ${screen.y} vs ${-svg.y}`);
                const helper = obliqueProject(world);
                assert.ok(Math.abs(helper.y - screen.y) < 0.01);
                checked++;
            }
        }
    }
    assert.ok(checked > 100, `checked ${checked} points`);
});

test('G3D-G4 · the plant is deterministic for the same seed and radii', () => {
    const radii = Array.from({ length: 12 }, (_, i) => 0.4 + i * 0.03);
    const a = layoutLeaves('bass:subsoil', { radii });
    const b = layoutLeaves('bass:subsoil', { radii: [...radii] });
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, layoutLeaves('bass:canopy', { radii }));
    const woodA = buildPlantWood('bass:subsoil', radii)!;
    const woodB = buildPlantWood('bass:subsoil', radii)!;
    const posA = woodA.getAttribute('position').array as Float32Array;
    const posB = woodB.getAttribute('position').array as Float32Array;
    assert.equal(posA.length, posB.length);
    assert.deepEqual(Array.from(posA.slice(0, 600)), Array.from(posB.slice(0, 600)));
    // More growth reveals more wood (monotonic), never different wood.
    const grown = buildPlantWood('bass:subsoil', radii.map(r => Math.min(1, r + 0.3)))!;
    assert.ok(grown.getAttribute('position').count > woodA.getAttribute('position').count);
});
