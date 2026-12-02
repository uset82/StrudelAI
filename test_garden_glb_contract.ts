import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import { resolve } from 'node:path';

const root = process.cwd();
const instrumentPath = resolve(root, 'public/models/garden/garden-botanical.glb');
const plantPath = resolve(root, 'public/models/garden/garden-plant.glb');
const renderPath = resolve(root, 'docs/design/studio-ui/verification/garden-3d/codex/blender/garden-relief-1920x1080.png');

function readGlb(buffer: Buffer) {
    assert.equal(buffer.toString('ascii', 0, 4), 'glTF', 'GLB magic');
    assert.equal(buffer.readUInt32LE(4), 2, 'GLB v2');
    assert.equal(buffer.readUInt32LE(8), buffer.length, 'GLB declared length matches file');
    const jsonLength = buffer.readUInt32LE(12);
    assert.equal(buffer.toString('ascii', 16, 20), 'JSON', 'JSON chunk type');
    return JSON.parse(buffer.toString('utf8', 20, 20 + jsonLength).trim()) as {
        nodes: Array<{ name?: string; mesh?: number }>;
        meshes: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
        accessors: Array<{ min?: number[]; max?: number[] }>;
        materials: Array<{ name?: string; pbrMetallicRoughness?: unknown }>;
        buffers?: Array<{ uri?: string; byteLength: number }>;
        images?: Array<{ uri?: string; bufferView?: number }>;
        extensionsRequired?: string[];
    };
}

test('Live Garden bundles expose their CAD and botanical prototypes under 1 MB', async () => {
    const [hardwareBytes, specimenBytes, dimensions] = await Promise.all([
        readFile(resolve(root, 'public/models/garden/garden-hardware.glb')),
        readFile(resolve(root, 'public/models/garden/garden-specimen.glb')),
        readFile(resolve(root, 'docs/design/garden-3d/parts.json'), 'utf8'),
    ]);
    const hardware = readGlb(hardwareBytes);
    const specimen = readGlb(specimenBytes);
    assert.deepEqual(hardware.nodes.map(node => node.name).sort(), ['Brass_Rim', 'Inner_Brass_Ring', 'Knob_Cap']);
    const { parts, units } = JSON.parse(dimensions) as {
        parts: Array<{ name: string; radius?: [number, number]; z?: [number, number] }>;
        units: { metresPerUnit: number };
    };
    for (const name of ['Brass_Rim', 'Inner_Brass_Ring']) {
        const mesh = hardware.nodes.find(node => node.name === name)?.mesh;
        assert.ok(typeof mesh === 'number', name);
        const { attributes } = hardware.meshes[mesh].primitives[0];
        for (const attribute of ['NORMAL', 'TEXCOORD_0', 'COLOR_0']) {
            assert.equal(typeof attributes[attribute], 'number', `${name} is missing ${attribute}`);
        }
        const { min, max } = hardware.accessors[attributes.POSITION];
        const profile = parts.find(part => part.name === name);
        assert.ok(min && max && profile?.radius && profile.z);
        const scale = units.metresPerUnit;
        assert.ok(Math.abs(max[0] - profile.radius[1] * scale) < 0.00001, `${name} outside radius differs from CAD`);
        assert.ok(Math.abs(max[1] - min[1] - (profile.z[1] - profile.z[0]) * scale) < 0.00001, `${name} axial relief differs from CAD`);
    }
    assert.deepEqual(specimen.nodes.map(node => node.name).sort(), ['Leaf_Lanceolate', 'Leaf_Ovate', 'Leaf_Serrated', 'Seed_Pod']);
    assert.ok(specimen.images?.length === 2 && specimen.images.every(image => !image.uri && image.bufferView !== undefined));
    for (const glb of [hardware, specimen]) {
        assert.ok(glb.buffers?.length === 1 && glb.buffers.every(buffer => !buffer.uri));
        assert.equal(glb.extensionsRequired?.length ?? 0, 0, 'Browser loading must use the built-in glTF decoder');
    }
    assert.ok(hardwareBytes.length + specimenBytes.length < 1_000_000);
});

test('Garden Blender export has relief controls, a botanical plant, and a validated Cycles render', async () => {
    const [instrumentBytes, plantBytes, previewBytes] = await Promise.all([
        readFile(instrumentPath), readFile(plantPath), readFile(renderPath),
    ]);
    const instrument = readGlb(instrumentBytes);
    const plant = readGlb(plantBytes);
    const nodeNames = instrument.nodes.map(node => node.name ?? '');
    const plantNames = plant.nodes.map(node => node.name ?? '');

    for (const role of ['Tuning', 'Atonality', 'Effect', 'Release', 'Volume']) {
        assert.ok(nodeNames.some(name => name.includes(`GardenKnob_${role}`)), `missing raised ${role} control`);
    }
    for (const pitch of ['C', 'CSharp', 'D', 'DSharp', 'E', 'F', 'FSharp', 'G', 'GSharp', 'A', 'ASharp', 'B']) {
        assert.ok(nodeNames.some(name => name.includes(`GardenSector_${pitch}`)), `missing raised ${pitch} pitch sector`);
    }
    assert.ok(nodeNames.includes('GardenGlass_RecessedDome'), 'missing domed chamber glass');
    assert.ok(nodeNames.includes('GardenPlant_SeedPod'), 'missing modeled seed');
    assert.ok(nodeNames.includes('GardenPlant_Roots'), 'missing modeled roots');
    assert.ok(instrument.materials.some(material => /brushed brass/i.test(material.name ?? '')), 'missing PBR brass');
    assert.ok(instrument.materials.some(material => /olive anodized/i.test(material.name ?? '')), 'missing anodized housing');
    assert.ok(Array.from({ length: 12 }, (_, index) => plantNames.some(name => name.includes(`GardenBranch_${String(index).padStart(2, '0')}`))).every(Boolean), 'plant GLB must retain all twelve branch groups');
    assert.ok(Array.from({ length: 12 }, (_, index) => plantNames.some(name => name.includes(`GardenSector_${['C', 'CSharp', 'D', 'DSharp', 'E', 'F', 'FSharp', 'G', 'GSharp', 'A', 'ASharp', 'B'][index]}`))).every(Boolean), 'plant GLB must include all twelve raised, selectable sectors');
    assert.ok(plantNames.some(name => name.includes('GardenRing_InnerMachinedLip')), 'plant GLB must include the raised brass inner ring');
    assert.equal(plantNames.some(name => name.includes('GardenKnob_')), false, 'plant GLB must not duplicate the interactive DOM tone knobs');
    assert.ok(plant.buffers?.every(buffer => !buffer.uri), 'plant buffers must be embedded in GLB');
    assert.ok(instrumentBytes.length < 12 * 1024 * 1024, 'instrument asset under 12 MiB');
    assert.ok(plantBytes.length < 8 * 1024 * 1024, 'plant asset under 8 MiB');

    assert.equal(previewBytes.toString('ascii', 1, 4), 'PNG', 'render output is PNG');
    assert.equal(previewBytes.readUInt32BE(16), 1920, 'Cycles render width');
    assert.equal(previewBytes.readUInt32BE(20), 1080, 'Cycles render height');
    const [instrumentInfo, plantInfo, renderInfo] = await Promise.all([
        stat(instrumentPath), stat(plantPath), stat(renderPath),
    ]);
    assert.ok(instrumentInfo.size > 100_000 && plantInfo.size > 10_000 && renderInfo.size > 100_000);
});
