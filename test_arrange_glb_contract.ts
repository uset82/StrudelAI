import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const GLB_PATH = new URL('./public/models/arrange/arrange-hardware.glb', import.meta.url);
const PARTS_PATH = new URL('./docs/design/arrange-3d/parts.json', import.meta.url);
const RENDER_PATHS = [
    new URL('./public/models/arrange/knob-brass.webp', import.meta.url),
    new URL('./public/models/arrange/fader-cap-brass.webp', import.meta.url),
    new URL('./public/garden/arrange-sprout-corner.webp', import.meta.url),
    new URL('./public/garden/arrange-vine-top.webp', import.meta.url),
];

function parseGlbJson(buf: Buffer) {
    assert.equal(buf.toString('ascii', 0, 4), 'glTF', 'valid glTF magic header');
    assert.equal(buf.readUInt32LE(4), 2, 'glTF version 2');
    const jsonLen = buf.readUInt32LE(12);
    assert.equal(buf.toString('ascii', 16, 20), 'JSON', 'first chunk must be JSON');
    return JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)) as {
        nodes?: Array<{ name?: string }>;
        extensionsUsed?: string[];
        extensionsRequired?: string[];
        materials?: Array<{ name?: string }>;
        images?: Array<{ bufferView?: number; uri?: string }>;
    };
}

test('arrange-hardware.glb satisfies node names, size budget (<1 MB), packed textures, and zero Draco/KTX2/Meshopt', () => {
    assert.ok(existsSync(GLB_PATH), 'arrange-hardware.glb must exist');
    const size = statSync(GLB_PATH).size;
    assert.ok(size > 10_000 && size < 1_000_000, `arrange-hardware.glb size ${size} must be between 10 KB and 1 MB`);

    const parts = JSON.parse(readFileSync(PARTS_PATH, 'utf8')) as { parts: Array<{ name: string }> };
    const gltf = parseGlbJson(readFileSync(GLB_PATH));
    const nodeNames = new Set((gltf.nodes ?? []).map((n) => n.name));

    for (const part of parts.parts) {
        assert.ok(nodeNames.has(part.name), `missing required GLB node "${part.name}"`);
    }

    const forbiddenExts = ['KHR_draco_mesh_compression', 'KHR_texture_basisu', 'EXT_meshopt_compression'];
    for (const ext of [...(gltf.extensionsUsed ?? []), ...(gltf.extensionsRequired ?? [])]) {
        assert.equal(forbiddenExts.includes(ext), false, `forbidden Worker-spawning extension: ${ext}`);
    }

    for (const image of gltf.images ?? []) {
        assert.equal(image.uri, undefined, 'all GLB textures must be packed in bufferView, not external URIs');
        assert.equal(typeof image.bufferView, 'number');
    }
});

test('all Blender-rendered studio alpha WebP assets exist and are non-empty', () => {
    for (const renderUrl of RENDER_PATHS) {
        assert.ok(existsSync(renderUrl), `missing render: ${renderUrl.pathname}`);
        const size = statSync(renderUrl).size;
        assert.ok(size > 1_000 && size < 500_000, `render ${renderUrl.pathname} size ${size} out of expected range`);
    }
});
