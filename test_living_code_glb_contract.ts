import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { resolve } from 'node:path';

const root = process.cwd();
const glbPath = resolve(root, 'public/models/code/living_code_tree.glb');
const specPath = resolve(root, 'docs/design/code-3d/living-code-dimensions.json');

type GlbJson = {
    nodes: Array<{ name?: string; mesh?: number; translation?: number[] }>;
    meshes: Array<{ name?: string; primitives: Array<{ attributes: { POSITION?: number }; indices?: number }> }>;
    accessors: Array<{ count: number; min?: number[]; max?: number[] }>;
    materials: Array<{ name?: string; pbrMetallicRoughness?: unknown }>;
    buffers?: Array<{ uri?: string; byteLength: number }>;
    images?: Array<{ uri?: string; bufferView?: number }>;
    extensionsRequired?: string[];
};

function readGlb(buffer: Buffer): GlbJson {
    assert.equal(buffer.toString('ascii', 0, 4), 'glTF', 'GLB magic header');
    assert.equal(buffer.readUInt32LE(4), 2, 'glTF version 2');
    assert.equal(buffer.readUInt32LE(8), buffer.length, 'GLB declared byte length matches file');
    const jsonLength = buffer.readUInt32LE(12);
    assert.equal(buffer.toString('ascii', 16, 20), 'JSON', 'JSON chunk marker');
    return JSON.parse(buffer.toString('utf8', 20, 20 + jsonLength).trim()) as GlbJson;
}

test('Living Code botanical tree GLB satisfies geometry, node, texture, and zero-worker contracts', async () => {
    const [glbBytes, specRaw] = await Promise.all([readFile(glbPath), readFile(specPath, 'utf8')]);
    const spec = JSON.parse(specRaw) as {
        budgets: { maxGlbBytes: number; maxTriangles: number };
        requiredNodes: string[];
    };

    const glb = readGlb(glbBytes);
    const nodeNames = glb.nodes.map(node => node.name ?? '');

    for (const required of spec.requiredNodes) {
        assert.ok(nodeNames.includes(required), `Missing required Living Code GLB node: ${required}`);
    }

    assert.ok(glb.buffers?.length === 1 && glb.buffers.every(b => !b.uri), 'GLB must embed all binary buffers');
    assert.ok((glb.images?.length ?? 0) >= 4, 'Expected packed procedural bark/moss/leaf PNG textures');
    assert.ok(glb.images?.every(img => !img.uri && img.bufferView !== undefined), 'All textures must be embedded in GLB');
    assert.equal(glb.extensionsRequired?.length ?? 0, 0, 'GLB must require zero browser Worker extensions (no Draco/KTX2/Meshopt)');
    assert.ok(glbBytes.length < spec.budgets.maxGlbBytes, `GLB exceeds budget: ${glbBytes.length} >= ${spec.budgets.maxGlbBytes}`);

    // Verify triangle budget and valid Y-up extent
    let totalTriangles = 0;
    let maxY = -Infinity;
    for (const node of glb.nodes) {
        if (node.mesh === undefined) continue;
        const mesh = glb.meshes[node.mesh];
        const ty = node.translation?.[1] ?? 0;
        for (const prim of mesh.primitives) {
            if (prim.indices !== undefined) {
                totalTriangles += Math.floor(glb.accessors[prim.indices].count / 3);
            }
            if (prim.attributes.POSITION !== undefined) {
                const acc = glb.accessors[prim.attributes.POSITION];
                if (acc.max && Number.isFinite(acc.max[1])) {
                    maxY = Math.max(maxY, acc.max[1] + ty);
                }
            }
        }
    }
    assert.ok(totalTriangles > 2000 && totalTriangles <= spec.budgets.maxTriangles, `Unexpected triangle count: ${totalTriangles}`);
    assert.ok(maxY > 0.45 && maxY < 0.78, `Expected Y-up canopy height between 0.45m and 0.78m, got ${maxY.toFixed(3)}m`);

    // Verify independent foliage materials for per-stem audio glow
    for (const stem of ['Drums', 'Bass', 'Melody', 'Fx']) {
        assert.ok(
            glb.materials.some(m => m.name === `Mat_Foliage_${stem}`),
            `Missing independent foliage material Mat_Foliage_${stem}`,
        );
    }
    assert.ok(glb.materials.some(m => m.name === 'Mat_Seed_Core_Gold'), 'Missing glowing seed core material');
});
