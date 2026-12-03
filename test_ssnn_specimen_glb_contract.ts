import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Vector3 } from 'three';

const asset = (name: string) => new URL(`./public/models/ssnn/${name}`, import.meta.url);

test('the SSNN specimen is a compact, self-contained GLB grounded in Three.js metres', async () => {
    const buffer = await readFile(asset('neural-specimen.glb'));
    assert.equal(buffer.toString('ascii', 0, 4), 'glTF');
    assert.equal(buffer.readUInt32LE(4), 2);
    assert.equal(buffer.readUInt32LE(8), buffer.length);
    assert.ok(buffer.length < 1.5 * 1024 * 1024);
    assert.equal(buffer.toString('ascii', 16, 20), 'JSON');
    const jsonEnd = 20 + buffer.readUInt32LE(12);
    const model = JSON.parse(buffer.toString('utf8', 20, jsonEnd));

    assert.equal(model.extensionsRequired?.length ?? 0, 0);
    assert.ok(model.buffers.length === 1 && model.buffers.every((entry: { uri?: string }) => !entry.uri));
    assert.ok(model.images.length >= 1 && model.images.every((entry: { bufferView?: number }) => entry.bufferView !== undefined));
    const node = model.nodes.find((entry: { name?: string }) => entry.name === 'NeuralSpecimen');
    assert.ok(node);
    const primitive = model.meshes[node.mesh].primitives[0];
    const bounds = model.accessors[primitive.attributes.POSITION];
    assert.ok(Math.abs(bounds.min[1]) < 0.0001, 'the base sits on the stage');
    assert.ok(bounds.max[1] > 0.16 && bounds.max[1] < 0.17, 'Y is the height');
    assert.ok(bounds.max[0] - bounds.min[0] > 0.34, 'the width is in metres');
    assert.ok(model.accessors[primitive.indices].count / 3 < 20_000);
});

test('every specimen marker projects to the same neuron in the still', async () => {
    const { points, uv, camera } = JSON.parse(await readFile(asset('neural-specimen-anchors.json'), 'utf8'));
    assert.equal(points.length, 32 * 30);
    assert.equal(uv.length, points.length);
    const position = new Vector3(...camera.position);
    const forward = new Vector3(...camera.target).sub(position).normalize();
    const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
    const up = new Vector3().crossVectors(right, forward);
    for (const [index, coordinates] of points.entries()) {
        const relative = new Vector3(...coordinates).sub(position);
        const [u, v] = uv[index];
        assert.ok(u > 0 && u < 1 && v > 0 && v < 1);
        assert.ok(Math.abs(relative.dot(right) / camera.width + 0.5 - u) < 0.00001);
        assert.ok(Math.abs(0.5 - relative.dot(up) / camera.height - v) < 0.00001);
    }
    const image = await readFile(asset('neural-specimen.webp'));
    assert.equal(image.toString('ascii', 8, 12), 'WEBP');
});
