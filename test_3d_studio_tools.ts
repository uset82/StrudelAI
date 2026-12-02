import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { auditGlb } from './plugins/dsh-3d-studio/lib/glb.js';
import { listPresets } from './plugins/dsh-3d-studio/lib/blender.js';
import { validatePartsSpec } from './plugins/dsh-3d-studio/lib/spec.js';

const REPO_ROOT = process.cwd();
const GLB_PATH = resolve(REPO_ROOT, 'public/models/StrudelAI.glb');
const PRESETS_DIR = resolve(REPO_ROOT, 'tools/blender/style-presets');

function baseSpec(overrides: Record<string, unknown> = {}) {
    return {
        version: '1.0.0',
        units: 'm',
        anchorReference: '12-inch LP = 0.3048 m',
        overallSizeCm: { width: 70, depth: 48.7, height: 13 },
        parts: [
            {
                name: 'Chassis',
                shapeSource: 'code',
                sizeMeters: [0.7, 0.487, 0.1],
                pivotBlenderXYZ: [0, 0, 0.05],
                attachesTo: 'floor',
                material: { name: 'forest aluminium', hex: '#1d2922', metallic: 0.45, roughness: 0.44 },
            },
            {
                name: 'Platter',
                shapeSource: 'code',
                sizeMeters: [0.3, 0.3, 0.03],
                pivotBlenderXYZ: [0, 0, 0.115],
                attachesTo: 'Chassis',
                material: { name: 'CNC brass', hex: '#e3ad5f', metallic: 1, roughness: 0.3 },
                mechanicalControl01: { kind: 'rotary_rad', axis: 'Z', range: [0, 6.283] },
            },
        ],
        ...overrides,
    };
}

test('GLB audit passes the StrudelAI export contract', () => {
    const audit = auditGlb(GLB_PATH, { maxTriangles: 60000, maxSizeKB: 1536 });
    assert.equal(audit.ok, true, `contract failed: ${audit.warnings.join('; ')}`);
    assert.ok(audit.triangles > 10000 && audit.triangles < 60000, `unexpected triangle count ${audit.triangles}`);
    assert.ok(audit.nodes >= 21, `expected >= 21 nodes, got ${audit.nodes}`);
    assert.equal(audit.forbiddenExtensions.length, 0, 'no Draco/KTX2/Meshopt in shipped GLBs');
    assert.equal(audit.images.external.length, 0, 'textures must be packed');
    assert.ok(audit.sizeKB < 1536, `GLB is ${audit.sizeKB} KB`);
    assert.ok(audit.nodeNames.includes('Chassis'), 'named nodes must survive export');
});

test('parts spec accepts a valid mechanical spec and reports its controls', () => {
    const result = validatePartsSpec(baseSpec());
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.equal(result.summary?.parts, 2);
    assert.equal(result.summary?.floorAttached, 1);
    assert.equal(result.summary?.mechanicalControls, 1);
});

test('parts spec rejects unknown parents, duplicate names and attachment cycles', () => {
    const unknown = validatePartsSpec(baseSpec({
        parts: [{ ...baseSpec().parts[0], attachesTo: 'Ghost' }],
    }));
    assert.equal(unknown.ok, false, 'an unknown parent invalidates the spec');
    assert.ok(unknown.errors.some((error: string) => error.includes('not a part')), unknown.errors.join('; '));

    const duplicate = validatePartsSpec(baseSpec({
        parts: [baseSpec().parts[0], { ...baseSpec().parts[1], name: 'Chassis' }],
    }));
    assert.ok(duplicate.errors.some((error: string) => error.includes('duplicate')), duplicate.errors.join('; '));

    const cycle = validatePartsSpec(baseSpec({
        parts: [
            { ...baseSpec().parts[0], attachesTo: 'Platter' },
            { ...baseSpec().parts[1], attachesTo: 'Chassis' },
        ],
    }));
    assert.ok(cycle.errors.some((error: string) => error.includes('cycle')), cycle.errors.join('; '));
});

test('parts spec warns about a floating part that no spec edge attaches', () => {
    const floating = validatePartsSpec(baseSpec({
        parts: [
            baseSpec().parts[0],
            { ...baseSpec().parts[1], attachesTo: null, pivotBlenderXYZ: [0, 0, 0.3] },
        ],
    }));
    assert.equal(floating.ok, true);
    assert.ok(floating.warnings.some((warning: string) => warning.includes('floats')), floating.warnings.join('; '));
});

test('parts spec accepts the design-doc dialect used by the Garden spec', () => {
    const design = {
        $comment: 'Numbers before geometry. Scene units are the radial frame.',
        units: { scene: 'garden-unit', metresPerUnit: 0.0015, frame: 200 },
        reference: { image: 'assets/references/garden-target.webp', size: [1672, 941] },
        parts: [
            { name: 'Instrument_Backplate', shape: 'disc', radius: 104, z: [-7, -6], parent: null, material: { hex: '#141c16', metalness: 0.4, roughness: 0.5 } },
            { name: 'Brass_Rim', shape: 'lathe bezel', radius: [96.4, 101.6], z: [-3.5, 2.4], parent: 'Instrument_Backplate', gap_mm: 0, material: { hex: '#d89d46', metalness: 1, roughness: 0.28 } },
            { name: 'Seed_Pod', shape: 'ridged sphere', radius: 7.2, centre: [0, 0, 5], parent: 'Brass_Rim', material: { hex: '#ad7d33' }, rig: { param: 'pulse', range01: [0, 1] } },
        ],
    };
    const result = validatePartsSpec(design);
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.equal(result.summary?.parts, 3);
    assert.equal(result.summary?.floorAttached, 1);
    assert.equal(result.summary?.mechanicalControls, 1);
    assert.match(String(result.summary?.units), /garden-unit/);
    assert.equal(result.summary?.anchorReference, 'assets/references/garden-target.webp');

    const broken = validatePartsSpec({
        ...design,
        parts: [...design.parts, { name: 'Lid', shape: 'disc', parent: 'Ghost', gap_mm: 4, material: { hex: '#ffffff' } }],
    });
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some((error: string) => error.includes('Ghost')), broken.errors.join('; '));
    assert.ok(broken.errors.some((error: string) => error.includes('gap_mm')), broken.errors.join('; '));
});

test('style catalog ships 11 complete presets with a repo-safe Strudel look', () => {
    const presets = listPresets(PRESETS_DIR).filter((preset) => preset !== null);
    assert.equal(presets.length, 11, `expected 11 presets, got ${presets.length}`);
    const hardware = presets.find((preset) => preset.id === 'strudel-hardware');
    assert.ok(hardware, 'strudel-hardware preset is required for in-app product surfaces');
    assert.equal(hardware.repoSafe, true);
    assert.equal(hardware.palette.background, '#0c130f');
    assert.equal((hardware.camera as { lens?: number }).lens, 65);
    for (const preset of presets) {
        assert.ok(preset.id && preset.label && preset.intent, `preset ${preset.id} needs id/label/intent`);
        assert.ok(preset.palette.background, `preset ${preset.id} needs a background colour`);
        assert.equal((preset.materials as unknown[]).length > 0, true, `preset ${preset.id} needs material recipes`);
    }
});
