import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getGardenPlantSkeleton, hitGardenPlantBranch, nearestGardenTwig, pointOnTwig, projectGardenPoint, twigProgress, visibleTwigPoints,
} from './src/lib/synplant/plantGeometry';

const seed = 'subsoil/Original';
const skeleton = getGardenPlantSkeleton(seed);

test('the selected patch owns twelve repeatable, distinct branching skeletons', () => {
    assert.equal(skeleton.length, 12);
    const other = getGardenPlantSkeleton('subsoil/B');
    assert.equal(getGardenPlantSkeleton(seed), skeleton);
    for (let branch = 0; branch < 12; branch++) {
        assert.notDeepEqual(skeleton[branch][0].points, other[branch][0].points);
        const twigs = skeleton[branch];
        assert.ok(twigs.some(t => t.order === 1 && twigProgress(t, 0.25) > 0.1), 'starter already forks');
        assert.ok(twigs.some(t => t.order === 2 && twigProgress(t, 0.5) > 0.2), 'half growth shows fine shoots');
        assert.ok(twigs.some(t => t.order === 3 && twigProgress(t, 1) === 1), 'maturity reveals a third generation');
    }
});

test('new growth extends existing wood continuously and stays inside the note ring', () => {
    for (const branch of skeleton) for (const twig of branch) {
        const early = visibleTwigPoints(twig, 0.25);
        const later = visibleTwigPoints(twig, 0.6);
        assert.deepEqual(later.slice(0, Math.max(0, early.length - 1)), early.slice(0, -1));
        for (const p of twig.points) {
            const projected = projectGardenPoint(p);
            assert.ok(Math.hypot(projected.x, projected.y) < 62.001);
            assert.ok(p.z > 0);
        }
    }
    const z = skeleton.flatMap(b => b.flatMap(t => t.points.map(p => p.z)));
    assert.ok(Math.max(...z) - Math.min(...z) > 12, 'limbs extend through depth');
});

test('branch picking follows the projected wood and rejects seed, empty glass and ring', () => {
    const radii = Array(12).fill(0);
    const b = 3;
    radii[b] = 1;
    const tip = projectGardenPoint(pointOnTwig(skeleton[b][0], 0.9));
    assert.equal(hitGardenPlantBranch(skeleton, radii, tip.x, tip.y, 1), b);
    assert.equal(hitGardenPlantBranch(skeleton, radii, 0, 0), null);
    assert.equal(hitGardenPlantBranch(skeleton, radii, -47, 1), null);
    assert.equal(hitGardenPlantBranch(skeleton, radii, 68, -2), null);
});

test('approach, hysteresis and exit are measured from visible wood rather than pitch sectors', () => {
    const radii = Array(12).fill(.25);
    const lengths = [...radii];
    const captured = { x: 0, y: 0 };
    // Find a point near but clearly outside a stem's direct hit corridor.
    let branch: number | null = null;
    for (let y = -53; y <= 53 && branch === null; y++) {
        for (let x = -53; x <= 53; x++) {
            const hit = nearestGardenTwig(skeleton, radii, x, y, 15);
            if (hit && hit.distance > 12 && hit.distance < 15) {
                branch = hit.branch; captured.x = x; captured.y = y; break;
            }
        }
    }
    assert.notEqual(branch, null);
    assert.equal(nearestGardenTwig(skeleton, radii, captured.x, captured.y, 12), null);
    assert.equal(nearestGardenTwig(skeleton, radii, captured.x, captured.y, 12, branch, 17)?.branch, branch);
    for (const [x,y] of [[0,0],[68,1],[-71,0]]) {
        assert.equal(nearestGardenTwig(skeleton, radii, x,y,12,branch,17), null);
    }
    assert.deepEqual(radii, lengths, 'proximity queries cannot mutate the patch');
});
