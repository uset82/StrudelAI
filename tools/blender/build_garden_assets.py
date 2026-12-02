"""Bake the Garden's instanced leaf blades, vein atlas and ribbed seed into one uncompressed GLB.

Blender 4.5: blender -b --python tools/blender/build_garden_assets.py
Shared blade UV runs along the midrib (u) and from the lower to upper margin (v).
"""
import json
import math
import random
import struct
import tempfile
import zlib
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SPEC = json.loads((ROOT / 'docs/design/garden-3d/specimen-dimensions.json').read_text())
DEST = ROOT / 'public/models/garden/garden-specimen.glb'
TAU = 2 * math.pi


def png(path, rgb):
    height, width = rgb.shape[:2]
    def chunk(kind, payload):
        return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload))
    scanlines = b''.join(b'\x00' + row.tobytes() for row in rgb)
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(scanlines, 9)) + chunk(b'IEND', b''))


def bake_maps(directory):
    n = SPEC['textureSize']
    v, u = np.mgrid[-1:1:complex(n), 0:1:complex(n)]
    t = abs(v)
    # Opposite, slightly staggered veins curve distally and fork towards the toothed margin.
    vein = np.zeros_like(t)
    mesh = np.zeros_like(t)
    for index, origin in enumerate(np.linspace(-0.16, 0.96, 9)):
        base = origin + np.where(v > 0, 0.016, 0) + 0.008 * math.sin(index * 2.3)
        span = 0.155 + 0.03 * np.sin(index + v)
        mid = base + span * (0.53 * t + 0.47 * t * t)
        vein = np.maximum(vein, np.exp(-((u - mid) / (0.0057 - 0.0027 * t))**2) * (1 - t * 0.63))
        for junction in (0.28, 0.52, 0.72):
            f = np.maximum(0, t - junction)
            child = mid + f * 0.12 + 0.012 * np.sin(f * 6.8)
            mesh = np.maximum(mesh, np.exp(-((u - child) / 0.0028)**2) * (t > junction) * (1 - t * 0.55))
    rng = np.random.default_rng(3027)
    midrib = np.exp(-(v / (0.037 - u * 0.023))**2)
    border = np.exp(-((t - 0.987) / 0.019)**2)
    cell = (np.sin(u * 154 + t * 23) * np.sin(t * 110 - u * 37) + 1) * 0.5
    variance = 0.5 + 0.22 * np.sin(u * 22 + v * 4) + 0.15 * np.sin(u * 11 - v * 17) + 0.1 * cell
    light = 0.22 + variance * 0.30 + vein * 0.31 + midrib * 0.63 + mesh * 0.13 + border * 0.20
    dark = np.array([44, 68, 13])
    yellow = np.array([202, 223, 102])
    color = dark + (yellow - dark) * light[..., None] + rng.normal(0, 1.6, (n,n,1))
    relief = midrib * 0.63 + vein * 0.44 + mesh * 0.17 + cell * 0.025
    dv, du = np.gradient(relief)
    normal = np.dstack((-du * 1.45, dv * 0.85, np.ones_like(u)))
    normal /= np.linalg.norm(normal, axis=2)[..., None]
    files = []
    for name, data in [('Leaf_Veins', color), ('Leaf_Relief', (normal * 0.5 + 0.5) * 255)]:
        path = directory / (name + '.png')
        png(path, np.uint8(np.clip(data, 0, 255)))
        image = bpy.data.images.load(str(path))
        image.name = name
        image.pack()
        files.append(image)
    return files


def material(name, color, roughness, metal=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*color, 1)
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Metallic'].default_value = metal
    return mat, bsdf


def object_from_mesh(name, verts, faces, uv, mat):
    mesh = bpy.data.meshes.new(name)
    # glTF +Y up, +Z facing the camera; Blender is Z-up.
    mesh.from_pydata([(x, -z, y) for x,y,z in verts], [], faces)
    layer = mesh.uv_layers.new(name='Surface')
    for polygon in mesh.polygons:
        polygon.use_smooth = True
        for loop in polygon.loop_indices:
            layer.data[loop].uv = uv[mesh.loops[loop].vertex_index]
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def leaf(index, mat):
    length = SPEC['leafLength']
    width = SPEC['halfWidthPerLength'][index]
    rows, cols = 16, 4
    verts, faces, uv = [], [], []
    for i in range(rows+1):
        u = i / rows
        width_factor = max(0.017, math.sin(math.pi * u)**(0.68 if index == 0 else 0.84)) * (1.14 - 0.35*u)
        if index == 2:
            width_factor *= 1 + (0.085 if i % 2 else -0.045)
        for j in range(cols+1):
            v = j / cols * 2 - 1
            y = v * width * width_factor + 0.055 * math.sin(math.pi * u) * u
            z = (0.11 * math.sin(math.pi * u) - 0.058*u*u + width_factor * (0.074 * abs(v)**1.5
                 - 0.038 * math.sin(abs(v)*math.pi) + 0.04 * v * math.sin(u * 5.1)))
            verts.append((u*length, y*length, z*length))
            uv.append((u, (v+1)/2))
            if i and j:
                k = len(verts)-1
                faces.append((k-cols-2, k-1, k, k-cols-1))
    obj = object_from_mesh(SPEC['profiles'][index], verts, faces, uv, mat)
    obj.location.z = 0.016 * (index-1)


def seed(mat):
    radius = SPEC['seedRadius']
    height = SPEC['seedHeight']
    verts, faces, uv, colors = [], [], [], []
    sides, rows = 112, 28
    randomizer = random.Random(23)
    phase = [randomizer.uniform(-0.13,0.13) for _ in range(18)]
    for row in range(rows+1):
        t = row / rows
        # Dry seed coat pulls into a narrow neck at the apex; lower haunches stay rounded.
        belly = math.sin(math.pi*t)**0.70 * (1.24 - 0.48*t) * (1 - 0.56*t**4)
        for i in range(sides):
            angle = i*TAU/sides
            a = angle + 0.18*t + 0.038*math.sin(3*angle+t*5)
            rib = (0.5 + 0.5*math.cos(14*a + 0.21*math.sin(3*a)))**0.52
            fibre = 0.5 + 0.5*math.cos(39*a - 0.9*math.sin(t*5 + phase[i%18]))
            r = radius * max(0.007, belly) * (0.87 + 0.13*rib + 0.019*fibre)
            verts.append((r*math.cos(angle), (t-0.48)*height, r*math.sin(angle)))
            uv.append((i/sides, t))
            light = 0.27 + 0.56*rib + fibre * 0.15
            colors.append((0.30 + 0.48*light, 0.12 + 0.35*light, 0.028 + 0.106*light, 1))
            if row:
                a0 = (row-1)*sides + i
                b0 = (row-1)*sides + (i+1)%sides
                faces.append((a0, a0+sides, b0+sides, b0))
    obj = object_from_mesh('Seed_Pod', verts, faces, uv, mat)
    obj.location.x = -0.021
    color = obj.data.color_attributes.new(name='SeedCoat', type='BYTE_COLOR', domain='POINT')
    for value, entry in zip(colors, color.data):
        entry.color = value


bpy.ops.wm.read_factory_settings(use_empty=True)
with tempfile.TemporaryDirectory() as tmp:
    color, normal = bake_maps(Path(tmp))
    mat, shader = material('Waxy_Leaf', (0.35,0.5,0.07), 0.35)
    tree = mat.node_tree
    for image, is_normal in [(color, False), (normal, True)]:
        node = tree.nodes.new('ShaderNodeTexImage')
        node.image = image
        if is_normal:
            image.colorspace_settings.name = 'Non-Color'
            convert = tree.nodes.new('ShaderNodeNormalMap')
            tree.links.new(node.outputs['Color'], convert.inputs['Color'])
            tree.links.new(convert.outputs['Normal'], shader.inputs['Normal'])
        else:
            tree.links.new(node.outputs['Color'], shader.inputs['Base Color'])
    for i in range(3):
        leaf(i, mat)
    bronze, seed_shader = material('Bronze_Seed_Coat', (0.48,0.24,0.07), 0.38, 0.40)
    tint = bronze.node_tree.nodes.new('ShaderNodeVertexColor')
    tint.layer_name = 'SeedCoat'
    bronze.node_tree.links.new(tint.outputs['Color'], seed_shader.inputs['Base Color'])
    seed(bronze)
    bpy.ops.export_scene.gltf(filepath=str(DEST), export_format='GLB', export_yup=True,
                              export_vertex_color='MATERIAL', export_image_format='AUTO',
                              export_animations=False, export_cameras=False, export_lights=False)
    print('Garden specimen:', DEST.stat().st_size, 'bytes')
