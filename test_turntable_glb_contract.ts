import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.cwd();
const GLB_PATH = resolve(REPO_ROOT, 'public/models/StrudelAI.glb');
const SPEC_PATH = resolve(REPO_ROOT, 'docs/design/turntable-3d/orthographic-spec.json');

interface GltfNode {
    name?: string;
    mesh?: number;
    translation?: [number, number, number];
}

interface GltfJson {
    asset?: { version?: string; generator?: string };
    nodes?: GltfNode[];
    meshes?: Array<{ name?: string }>;
    materials?: Array<{ name?: string; extensions?: Record<string, unknown> }>;
}

function parseGlbJson(filePath: string): { json: GltfJson; byteLength: number } {
    const buf = readFileSync(filePath);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'glTF', 'GLB header magic must be glTF');
    const version = buf.readUInt32LE(4);
    assert.equal(version, 2, 'GLB version must be glTF 2.0');
    const totalLength = buf.readUInt32LE(8);
    assert.equal(totalLength, buf.byteLength, 'GLB declared byteLength must match file size');

    const jsonChunkLength = buf.readUInt32LE(12);
    const jsonChunkType = buf.readUInt32LE(16);
    assert.equal(jsonChunkType, 0x4e4f534a, 'First GLB chunk must be JSON');
    const jsonText = buf.subarray(20, 20 + jsonChunkLength).toString('utf8').trim();
    return {
        json: JSON.parse(jsonText) as GltfJson,
        byteLength: buf.byteLength,
    };
}

test('public/models/StrudelAI.glb exists, is valid glTF 2.0, and fits the < 1.5 MB budget', () => {
    const stat = statSync(GLB_PATH);
    assert.ok(stat.size > 20_000, `Expected real 3D geometry > 20 KB, got ${stat.size} bytes`);
    assert.ok(stat.size < 1_500_000, `Expected GLB < 1.5 MB, got ${(stat.size / 1024).toFixed(1)} KB`);

    const { json } = parseGlbJson(GLB_PATH);
    assert.equal(json.asset?.version, '2.0');
    assert.ok((json.nodes?.length ?? 0) >= 21, 'GLB must contain at least 21 independent nodes');
});

test('StrudelAI.glb exposes all 21 required modular hardware nodes with meshes and local pivots', () => {
    const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
        requiredGltfNodes: string[];
        oledDisplay: { threejsCenter: [number, number, number] };
        turntable: { spindleBlenderXY: [number, number]; tonearmGimbalBlenderXYZ: [number, number, number] };
    };
    const { json } = parseGlbJson(GLB_PATH);
    const nodeMap = new Map<string, GltfNode>();
    for (const node of json.nodes ?? []) {
        if (node.name) nodeMap.set(node.name, node);
    }

    for (const requiredName of spec.requiredGltfNodes) {
        const node = nodeMap.get(requiredName);
        assert.ok(node, `Missing required glTF node "${requiredName}" in StrudelAI.glb`);
        assert.equal(typeof node.mesh, 'number', `Node "${requiredName}" must carry its own renderable mesh`);
    }

    // Verify OLED_Display pivot matches spec Three.js Y-up coordinate conversion (x, z, -y)
    const oled = nodeMap.get('OLED_Display');
    assert.ok(oled?.translation, 'OLED_Display must have an explicit local pivot translation');
    const [ox, oy, oz] = oled.translation;
    const [ex, ey, ez] = spec.oledDisplay.threejsCenter;
    assert.ok(Math.abs(ox - ex) < 0.002, `OLED_Display X pivot mismatch: ${ox} vs ${ex}`);
    assert.ok(Math.abs(oy - ey) < 0.002, `OLED_Display Y pivot mismatch: ${oy} vs ${ey}`);
    assert.ok(Math.abs(oz - ez) < 0.002, `OLED_Display Z pivot mismatch: ${oz} vs ${ez}`);

    // Verify Platter, Vinyl_Record, Center_Weight share the exact vertical spindle axis
    const platter = nodeMap.get('Platter')?.translation;
    const vinyl = nodeMap.get('Vinyl_Record')?.translation;
    const weight = nodeMap.get('Center_Weight')?.translation;
    assert.ok(platter && vinyl && weight, 'Turntable rotating parts must have spindle translations');
    assert.ok(Math.abs(platter[0] - vinyl[0]) < 0.001 && Math.abs(platter[2] - vinyl[2]) < 0.001, 'Platter & Vinyl must share spindle XZ');
    assert.ok(Math.abs(platter[0] - weight[0]) < 0.001 && Math.abs(platter[2] - weight[2]) < 0.001, 'Platter & Center_Weight must share spindle XZ');

    // Verify Tonearm pivot sits at the gimbal post (not world origin)
    const tonearm = nodeMap.get('Tonearm')?.translation;
    assert.ok(tonearm, 'Tonearm must have a local gimbal pivot translation');
    const [tbx, tby, tbz] = spec.turntable.tonearmGimbalBlenderXYZ;
    assert.ok(Math.abs(tonearm[0] - tbx) < 0.002, 'Tonearm gimbal X mismatch');
    assert.ok(Math.abs(tonearm[1] - tbz) < 0.002, 'Tonearm gimbal Y (Blender Z) mismatch');
    assert.ok(Math.abs(tonearm[2] - -tby) < 0.002, 'Tonearm gimbal Z (Blender -Y) mismatch');

    // Verify all 6 knobs and 5 pads have distinct non-zero spatial translations
    const dynamicNodes = [
        'Knob_Level', 'Knob_Filter', 'Knob_Resonance',
        'Knob_Delay', 'Knob_Reverb', 'Knob_Room',
        'Pitch_Fader',
        'Pad_Drums', 'Pad_Bass', 'Pad_Melody', 'Pad_Voice', 'Pad_FX',
    ];
    const coords = new Set<string>();
    for (const name of dynamicNodes) {
        const t = nodeMap.get(name)?.translation;
        assert.ok(t && (Math.abs(t[0]) > 0.001 || Math.abs(t[1]) > 0.001 || Math.abs(t[2]) > 0.001), `${name} must have local pivot offset`);
        const key = t.map(v => v.toFixed(3)).join(',');
        assert.ok(!coords.has(key), `Duplicate pivot coordinate ${key} on ${name}`);
        coords.add(key);
    }

    // Verify PBR materials exist (olive aluminum, CNC brass, vinyl clearcoat, emerald/amber LEDs)
    const matNames = new Set((json.materials ?? []).map(m => m.name));
    assert.ok(matNames.has('Mat_Chassis_Olive'), 'Missing anodized olive aluminum PBR material');
    assert.ok(matNames.has('Mat_Brass_CNC'), 'Missing CNC brushed brass PBR material');
    assert.ok(matNames.has('Mat_Vinyl_180g'), 'Missing clearcoat vinyl PBR material');
    assert.ok(matNames.has('Mat_LED_Emerald'), 'Missing emerald LED emissive material');
    assert.ok(matNames.has('Mat_LED_Amber'), 'Missing amber LED emissive material');
});
