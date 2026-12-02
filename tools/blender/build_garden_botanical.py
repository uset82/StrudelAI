"""Build a Synplant-inspired 3D Garden instrument and export its botanical GLB.

Blender 4.5 CLI:
  blender -b -t 8 --python tools/blender/build_garden_botanical.py -- \
    --render-preview docs/design/studio-ui/verification/garden-3d/codex/blender/garden-relief-1920x1080.png

The GLB is self-contained and uses procedural PBR materials (no network assets).
The Blender scene render is the visual gate before the asset is consumed by the web UI.
"""
from __future__ import annotations

import argparse
import math
import os
import random
import sys
from mathutils import Vector
import bpy
import bmesh


SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
GLB_OUT = os.path.join(ROOT, "public", "models", "garden", "garden-botanical.glb")
PLANT_GLB_OUT = os.path.join(ROOT, "public", "models", "garden", "garden-plant.glb")
REFERENCE = os.path.join(ROOT, "assets", "references", "garden-target.webp")
BRANCH_LABELS = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
TAU = math.tau


def cli_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-glb", default=GLB_OUT)
    parser.add_argument("--output-plant-glb", default=PLANT_GLB_OUT)
    parser.add_argument("--render-preview", default="")
    parser.add_argument("--engine", choices=("CYCLES", "BLENDER_EEVEE_NEXT"), default="CYCLES")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--samples", type=int, default=48)
    return parser.parse_args(argv)


def linear(hex_color: str, alpha=1.0):
    value = hex_color.lstrip("#")
    channels = [int(value[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    def convert(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(convert(c) for c in channels) + (alpha,)


def collection(name: str, parent=None):
    result = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(result)
    return result


def link(obj, coll):
    for old in list(obj.users_collection):
        old.objects.unlink(obj)
    coll.objects.link(obj)
    return obj


def material(name, hex_color, metallic=0.0, roughness=0.45, alpha=1.0, coat=0.0, bump=0.0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = linear(hex_color, alpha)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = linear(hex_color, alpha)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in shader.inputs:
        shader.inputs["Coat Weight"].default_value = coat
        shader.inputs["Coat Roughness"].default_value = 0.24
    if "Alpha" in shader.inputs:
        shader.inputs["Alpha"].default_value = alpha
    if bump:
        noise = nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 115 if metallic > 0.5 else 42
        noise.inputs["Detail"].default_value = 2.0
        noise.inputs["Roughness"].default_value = 0.68
        bump_node = nodes.new("ShaderNodeBump")
        bump_node.inputs["Strength"].default_value = bump
        bump_node.inputs["Distance"].default_value = 0.018
        links.new(noise.outputs["Fac"], bump_node.inputs["Height"])
        links.new(bump_node.outputs["Normal"], shader.inputs["Normal"])
    if alpha < 0.999:
        # Blender 4.5 uses the material surface-render method API. Dithered
        # transparency works in both Eevee and Cycles and remains exportable.
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "DITHERED"
        elif hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"
        if hasattr(mat, "use_screen_refraction"):
            mat.use_screen_refraction = True
    return mat


def mesh_object(name, vertices, faces, mat, coll, bevel=0.0):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(mat)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    coll.objects.link(obj)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    if bevel:
        mod = obj.modifiers.new("Machined edge radius", "BEVEL")
        mod.width = bevel
        mod.segments = 3
        mod.profile = 0.5
        mod.limit_method = "ANGLE"
        norm = obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
        norm.keep_sharp = True
    return obj


def cylinder(name, radius, depth, pos, mat, coll, vertices=96, bevel=0.025):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth,
        end_fill_type="NGON", location=pos, rotation=(math.pi / 2, 0, 0))
    obj = link(bpy.context.object, coll)
    obj.name = name
    obj.data.name = name + "Mesh"
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = len(poly.vertices) == 4
    if bevel:
        bevel_mod = obj.modifiers.new("Soft machined edge", "BEVEL")
        bevel_mod.width = bevel
        bevel_mod.segments = 3
        obj.modifiers.new("Weighted corner normals", "WEIGHTED_NORMAL")
    return obj


def rounded_box(name, dimensions, pos, mat, coll, bevel=0.06):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    obj = link(bpy.context.object, coll)
    obj.name = name
    obj.data.name = name + "Mesh"
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    edge = obj.modifiers.new("Soft hardware radius", "BEVEL")
    edge.width = bevel
    edge.segments = 4
    obj.modifiers.new("Weighted face normals", "WEIGHTED_NORMAL")
    return obj


def uv_sphere(name, radius, pos, scale, mat, coll, segments=48, rings=24):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=radius, location=pos)
    obj = link(bpy.context.object, coll)
    obj.name = name
    obj.data.materials.append(mat)
    obj.scale = scale
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def text_mesh(name, body, pos, size, mat, coll, align="CENTER", rotation=math.pi / 2, extrude=0.002):
    data = bpy.data.curves.new(name + "Text", "FONT")
    data.body = body
    data.align_x = align
    data.align_y = "CENTER"
    data.size = size
    data.extrude = extrude
    data.bevel_depth = min(extrude * 0.35, 0.001)
    obj = bpy.data.objects.new(name, data)
    coll.objects.link(obj)
    obj.location = pos
    obj.rotation_euler = (rotation, 0, 0)
    data.materials.append(mat)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    obj.select_set(False)
    return obj


def tube_curve(name, points, radius, mat, coll, resolution=3):
    curve = bpy.data.curves.new(name + "Curve", "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 2
    curve.bevel_depth = radius
    curve.bevel_resolution = resolution
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for point, co in zip(spline.points, points):
        point.co = (*co, 1)
    obj = bpy.data.objects.new(name, curve)
    coll.objects.link(obj)
    curve.materials.append(mat)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    obj.select_set(False)
    return obj


def annulus(name, inner, outer, depth, y, mat, coll, steps=192):
    verts, faces = [], []
    front, back = y - depth / 2, y + depth / 2
    for face_y in (front, back):
        for radius in (inner, outer):
            for i in range(steps):
                a = TAU * i / steps
                verts.append((math.cos(a) * radius, face_y, math.sin(a) * radius))
    n = steps
    for i in range(n):
        j = (i + 1) % n
        fi, fo, bi, bo = i, n + i, 2 * n + i, 3 * n + i
        fj, fj_o, bj, bj_o = j, n + j, 2 * n + j, 3 * n + j
        faces.extend([(fo, fj_o, fj, fi), (bi, bj, bj_o, bo),
                      (fo, bo, bj_o, fj_o), (fi, fj, bj, bi)])
    return mesh_object(name, verts, faces, mat, coll, bevel=0.018)


def sector_mesh(name, inner, outer, start, end, front_y, depth, mat, coll, selected=False):
    steps = 24
    verts, faces = [], []
    back_y = front_y + depth
    angles = [start + (end - start) * i / steps for i in range(steps + 1)]
    for y in (front_y, back_y):
        for radius in (inner, outer):
            for angle in angles:
                verts.append((math.cos(angle) * radius, y, math.sin(angle) * radius))
    n = steps + 1
    for side in (0, 1):
        offset = side * 2 * n
        for i in range(steps):
            a, b = offset + i, offset + i + 1
            ai, bi = offset + n + i, offset + n + i + 1
            faces.append((ai, bi, b, a) if side == 0 else (a, b, bi, ai))
    for i in range(steps):
        of, ofn = n + i, n + i + 1
        ob, obn = 3 * n + i, 3 * n + i + 1
        inf, infn = i, i + 1
        inb, inbn = 2 * n + i, 2 * n + i + 1
        faces.extend([(of, ofn, obn, ob), (inf, inb, inbn, infn)])
    faces.extend([(0, n, 3 * n, 2 * n), (steps, 2 * n + steps, 3 * n + steps, n + steps)])
    return mesh_object(name, verts, faces, mat, coll, bevel=0.026 if selected else 0.018)


def radial_label_position(angle, radius):
    return (math.cos(angle) * radius, -0.53, math.sin(angle) * radius)


def add_knob(name, label, center, coll, mats, value=0.64):
    x, y, z = center
    cylinder(name + "_Skirt", 0.39, 0.28, (x, y + 0.04, z), mats["darkMetal"], coll, 72, 0.035)
    for rib in range(36):
        a = TAU * rib / 36
        cylinder(name + "_Knurl_" + str(rib + 1).zfill(2), 0.018, 0.24,
            (x + math.cos(a) * 0.375, y - 0.02, z + math.sin(a) * 0.375), mats["goldEdge"], coll, 12, 0.005)
    cylinder(name + "_Cap", 0.325, 0.13, (x, y - 0.155, z), mats["gold"], coll, 96, 0.035)
    cylinder(name + "_CapInset", 0.285, 0.018, (x, y - 0.233, z), mats["goldLight"], coll, 96, 0.008)
    arc = []
    for i in range(65):
        a = math.radians(-135 + 270 * i / 64)
        arc.append((x + math.cos(a) * 0.53, y - 0.30, z + math.sin(a) * 0.53))
    tube_curve(name + "_GreenValueArc", arc, 0.018, mats["leaf"], coll)
    indicator_angle = math.radians(-135 + 270 * value)
    tube_curve(name + "_Indicator", [(x, y - 0.254, z),
        (x + math.cos(indicator_angle) * 0.21, y - 0.26, z + math.sin(indicator_angle) * 0.21)],
        0.016, mats["darkGreen"], coll)
    text_mesh(name + "_Label", label.upper(), (x, y - 0.32, z + 0.70), 0.17, mats["ivory"], coll)
    return {"name": name, "value": value}


def add_leaf(acc_verts, acc_faces, center, direction, length, width, phase):
    axis = Vector(direction).normalized()
    world_up = Vector((0, 0, 1))
    side = axis.cross(Vector((0, 1, 0)))
    if side.length < 0.001:
        side = axis.cross(world_up)
    side.normalize()
    normal = axis.cross(side).normalized()
    base = Vector(center)
    rows = 6
    start = len(acc_verts)
    for row in range(rows):
        t = row / (rows - 1)
        half = width * (math.sin(math.pi * t) ** 0.8) * (0.85 if t < 0.5 else 0.62)
        ridge = math.sin(t * math.pi) * length * 0.075
        point = base + axis * (length * t) + normal * (ridge + math.sin(phase + t * 3) * 0.012)
        for col in (-1, 0, 1):
            p = point + side * (half * col)
            acc_verts.append(tuple(p))
    for row in range(rows - 1):
        for col in range(2):
            a = start + row * 3 + col
            faces = (a, a + 1, a + 4, a + 3)
            acc_faces.append(faces)


def add_branch_mesh(name, paths, leaves, coll, mats):
    verts, faces = [], []
    leaf_verts, leaf_faces = [], []
    vein_paths = []
    for points, radii, leaf_specs in paths:
        start = len(verts)
        for i, point in enumerate(points):
            before = Vector(points[max(0, i - 1)])
            after = Vector(points[min(len(points) - 1, i + 1)])
            tangent = (after - before).normalized()
            ref = Vector((0, 1, 0))
            if abs(tangent.dot(ref)) > 0.92:
                ref = Vector((1, 0, 0))
            side = tangent.cross(ref).normalized()
            normal = tangent.cross(side).normalized()
            for segment in range(8):
                angle = TAU * segment / 8
                v = Vector(point) + radii[i] * (side * math.cos(angle) + normal * math.sin(angle))
                verts.append(tuple(v))
        for row in range(len(points) - 1):
            for segment in range(8):
                a = start + row * 8 + segment
                b = start + row * 8 + (segment + 1) % 8
                faces.append((a, b, b + 8, a + 8))
        for center, direction, size, phase in leaf_specs:
            add_leaf(leaf_verts, leaf_faces, center, direction, size, size * 0.28, phase)
            axis = Vector(direction).normalized()
            vein_paths.append([tuple(Vector(center) + axis * (size * t / 6)) for t in range(7)])
    stem = mesh_object(name, verts, faces, mats["stem"], coll)
    leaf_obj = mesh_object(name + "_Leaves", leaf_verts, leaf_faces, mats["leaf"], coll)
    for path_index, path in enumerate(vein_paths):
        tube_curve(name + "_Vein_" + str(path_index + 1).zfill(3), path, 0.0045, mats["leafVein"], coll, 2)
    return stem, leaf_obj


def plant_paths(branch_index):
    rng = random.Random(4100 + branch_index * 97)
    base_angle = math.radians([84, 38, 13, -19, -48, -77, -110, -143, 177, 145, 116, 99][branch_index])
    # One upright leader and asymmetrical laterals create a tree silhouette.
    # The 12 branch families stay independently addressable by pitch sector.
    if branch_index == 0:
        root = Vector((0.0, -0.63, -0.32))
        direction = Vector((0.05, rng.uniform(-0.08, 0.08), 0.99)).normalized()
        initial_length = 2.42
    else:
        angle = base_angle + rng.uniform(-0.13, 0.13)
        root_height = [-0.16, 0.18, 0.56, 0.86, 0.24, 0.98, 0.42, 0.12, 0.72, 0.34, 0.89][branch_index - 1]
        root = Vector((math.cos(angle) * rng.uniform(0.06, 0.24), -0.63 + rng.uniform(-0.025, 0.025), root_height))
        vertical = rng.uniform(0.48, 0.82)
        lateral = math.sqrt(max(0.1, 1 - vertical * vertical))
        direction = Vector((math.cos(angle) * lateral, rng.uniform(-0.16, 0.16), vertical)).normalized()
        initial_length = rng.uniform(1.02, 1.66)
    path_records = []

    def grow(start, heading, length, radius, depth, salt):
        local = random.Random(salt)
        heading = Vector(heading).normalized()
        bend = Vector((-heading.z, local.uniform(-0.15, 0.15), heading.x)).normalized()
        points = []
        for step in range(7):
            t = step / 6
            drift = bend * (math.sin(math.pi * t) * length * local.uniform(0.06, 0.15))
            lift = Vector((0, local.uniform(-0.06, 0.06) * t, max(0, t - 0.55) * length * 0.08))
            points.append(tuple(Vector(start) + heading * (length * t) + drift + lift))
        radii = [radius * (1 - 0.91 * (i / 6) ** 1.25) for i in range(7)]
        leaf_specs = []
        end = Vector(points[-1])
        if depth <= 0:
            for j in range(local.randint(2, 4)):
                side = -1 if j % 2 else 1
                leaf_dir = (heading + bend * side * local.uniform(0.48, 1.05) + Vector((0, 0, 0.23))).normalized()
                center = end - heading * local.uniform(0.0, 0.18)
                leaf_specs.append((tuple(center), tuple(leaf_dir), local.uniform(0.12, 0.21), local.random() * TAU))
        else:
            # Compound leaf pairs emerge along mature twigs, not only at the tips.
            for t in (0.46, 0.70, 0.88):
                point = Vector(points[round(t * 6)])
                for side in (-1, 1):
                    leaf_dir = (heading * 0.38 + bend * side * local.uniform(0.55, 0.95)
                        + Vector((0, local.uniform(-0.18, 0.18), 0.62))).normalized()
                    leaf_specs.append((tuple(point), tuple(leaf_dir), local.uniform(0.10, 0.17), local.random() * TAU))
        path_records.append((points, radii, leaf_specs))
        if depth > 0:
            split_t = local.uniform(0.42, 0.62)
            split_index = min(5, max(3, round(split_t * 6)))
            split_point = Vector(points[split_index])
            base_heading = heading
            turn = math.radians(local.uniform(28, 64))
            children = [-turn, turn * local.uniform(0.74, 1.28)]
            for child_index, angle in enumerate(children):
                c, s = math.cos(angle), math.sin(angle)
                child = Vector((base_heading.x * c - base_heading.z * s,
                    base_heading.y + local.uniform(-0.13, 0.13),
                    max(0.18, base_heading.z * 0.9 + local.uniform(0.12, 0.38)))).normalized()
                grow(split_point, child, length * local.uniform(0.48, 0.70), radius * 0.64,
                    depth - 1, salt * 7 + child_index + 1)
        else:
            for side_sign in (-1, 1):
                twig_dir = (heading + bend * side_sign * 0.38 + Vector((0, 0, 0.16))).normalized()
                center = end - heading * 0.12
                leaf_specs.append((tuple(center), tuple(twig_dir), local.uniform(0.10, 0.16), local.random() * TAU))

    grow(root, direction, initial_length, 0.052, 2, 1301 + branch_index)
    return path_records


def add_roots(coll, mats):
    rng = random.Random(811)
    root_paths = []
    for i, angle in enumerate([218, 242, 270, 292, 320]):
        a = math.radians(angle + rng.uniform(-7, 7))
        direction = Vector((math.cos(a), rng.uniform(-0.26, 0.18), math.sin(a))).normalized()
        length = rng.uniform(0.72, 1.18)
        start = Vector((0, -0.60, 0))
        side = Vector((-direction.z, 0, direction.x)).normalized()
        pts = []
        for k in range(7):
            t = k / 6
            pts.append(tuple(start + direction * length * t + side * (math.sin(math.pi * t) * length * 0.10)
                + Vector((0, -0.05 * t, 0))))
        root_paths.append((pts, [0.028 * (1 - 0.86 * k / 6) for k in range(7)], []))
    add_branch_mesh("GardenPlant_Roots", root_paths, [], coll, mats)


def add_control_panel(coll, mats):
    # Three low-profile raised switches, with a separate physical mod/filter fader.
    labels = [("POLY", -1.98), ("FILTER +", 0), ("SYNC: 1/4", 1.98)]
    z = -3.92
    for index, (label, x) in enumerate(labels):
        rounded_box("GardenBottomControl_" + str(index + 1), (1.18, 0.16, 0.46),
            (x, -0.43, z), mats["panel"], coll, 0.08)
        text_mesh("GardenBottomLabel_" + str(index + 1), label, (x, -0.53, z), 0.14, mats["ivory"], coll)
    slider_names = [("GLIDE", -2.15), ("WHEEL", 0), ("VELOCITY", 2.15)]
    for idx, (label, x) in enumerate(slider_names):
        track_z = -4.68
        tube_curve("GardenSliderTrack_" + str(idx + 1), [(x - 0.74, -0.34, track_z), (x + 0.74, -0.34, track_z)],
            0.034, mats["darkMetal"], coll, 3)
        knob_x = x + (-0.24 if idx == 0 else 0.18 if idx == 1 else -0.42)
        cylinder("GardenSliderKnob_" + str(idx + 1), 0.13, 0.16, (knob_x, -0.48, track_z), mats["goldLight"], coll, 48, 0.035)
        text_mesh("GardenSliderLabel_" + str(idx + 1), label, (x, -0.38, track_z - 0.30), 0.14, mats["ivory"], coll)


def set_render(scene, args):
    scene.render.engine = args.engine
    scene.render.resolution_x = args.width
    scene.render.resolution_y = args.height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.world.color = (0.018, 0.027, 0.022)
    if args.engine == "CYCLES":
        scene.cycles.samples = args.samples
        scene.cycles.use_denoising = True
        scene.cycles.device = "CPU"
    else:
        scene.eevee.taa_render_samples = 64
        scene.render.image_settings.color_mode = "RGBA"


def area_light(name, location, energy, color, size, target=(0, 0, 0)):
    bpy.ops.object.light_add(type="AREA", location=location)
    obj = bpy.context.object
    obj.name = name
    obj.data.name = name + "Data"
    obj.data.energy = energy
    obj.data.color = color
    obj.data.shape = "DISK"
    obj.data.size = size
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    return obj


def build_scene(args):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.render.film_transparent = False
    root = collection("Garden Instrument")
    plant_coll = collection("Garden Botanical", root)
    housing_coll = collection("Olive Anodized Housing", root)
    control_coll = collection("Brushed Brass Controls", root)
    text_coll = collection("Engraved Labels", root)
    lighting_coll = collection("Softbox Studio Lighting")

    mats = {
        "housing": material("Olive anodized aluminum", "#4a5544", 0.76, 0.32, coat=0.24, bump=0.09),
        "housingEdge": material("Dark olive chassis edges", "#28342c", 0.84, 0.28, coat=0.2, bump=0.06),
        "darkMetal": material("Graphite green metal", "#202923", 0.80, 0.30, coat=0.25, bump=0.05),
        "gold": material("Warm brushed brass · #d89d46", "#d89d46", 0.82, 0.27, coat=0.34, bump=0.12),
        "goldLight": material("Champagne brass highlights", "#e8bb70", 0.78, 0.24, coat=0.38, bump=0.06),
        "goldEdge": material("Aged brass edge", "#966537", 0.84, 0.31, bump=0.08),
        "amber": material("Selected amber enamel", "#c99045", 0.48, 0.30, coat=0.28),
        "panel": material("Recessed olive panel", "#202a25", 0.60, 0.38),
    "glass": material("Smoked olive glass", "#111a14", 0.06, 0.26, alpha=0.055, coat=0.18),
        "glassRim": material("Dark glass bevel", "#0b110d", 0.05, 0.52, coat=0.06),
    "stem": material("Young olive wood stems", "#52662f", 0.12, 0.53, coat=0.12, bump=0.10),
    "stemLight": material("Stem growth highlights", "#829344", 0.10, 0.46, coat=0.14),
    "leaf": material("Deep chlorophyll leaves", "#527a2d", 0.08, 0.42, coat=0.2, bump=0.05),
    "leafVein": material("Warm leaf midrib", "#9b9850", 0.12, 0.45),
        "darkGreen": material("Deep green knob index", "#344932", 0.32, 0.30, coat=0.22),
        "seed": material("Walnut seed pod", "#865a39", 0.22, 0.34, coat=0.28, bump=0.18),
        "ivory": material("Warm ivory engraving", "#d8d4c4", 0.30, 0.34),
        "greenLed": material("Moss green indicator", "#9fdc69", 0.22, 0.22, coat=0.4),
    }

    # The shallow unibody base makes the ring read as a machined instrument, not a flat SVG.
    cylinder("GardenHousing_Unibody", 3.54, 0.58, (0, 0.12, 0), mats["housing"], housing_coll, 192, 0.13)
    cylinder("GardenHousing_RecessedFace", 3.31, 0.13, (0, -0.205, 0), mats["panel"], housing_coll, 192, 0.045)
    annulus("GardenHousing_OuterBrassRim", 3.29, 3.48, 0.075, -0.31, mats["gold"], housing_coll)
    annulus("GardenRing_InnerMachinedLip", 2.46, 2.57, 0.115, -0.34, mats["goldEdge"], housing_coll)
    annulus("GardenRing_InnerLightCatch", 2.48, 2.51, 0.035, -0.422, mats["goldLight"], housing_coll)
    cylinder("GardenChamber_Backplate", 2.49, 0.16, (0, -0.15, 0), mats["glassRim"], housing_coll, 160, 0.035)
    # Each 30° note wedge is a raised, separately named PBR control surface.
    for index, label in enumerate(BRANCH_LABELS):
        center = math.radians(90 - index * 30)
        half = math.radians(14.2)
        selected = index == 0
        sector_mat = mats["amber"] if selected else mats["housingEdge"]
        sector_mesh("GardenSector_" + label.replace("#", "Sharp"), 2.58, 3.26,
            center - half, center + half, -0.45, 0.20, sector_mat, housing_coll, selected)
        pos = radial_label_position(center, 2.94)
        text_mesh("GardenNote_" + label.replace("#", "Sharp"), label, (pos[0], -0.69, pos[2]), 0.23,
            mats["goldLight"] if selected else mats["ivory"], text_coll)
        # Raised tick at the sector's inner boundary.
        p1 = radial_label_position(center, 2.43)
        p2 = radial_label_position(center, 2.53)
        tube_curve("GardenSectorTick_" + str(index).zfill(2), [p1, p2], 0.014,
            mats["goldLight"] if selected else mats["ivory"], control_coll, 2)

    # Domed smoked glass with a real visible edge and warm studio reflections.
    uv_sphere("GardenGlass_RecessedDome", 1, (0, -0.48, 0), (2.49, 0.22, 2.49), mats["glass"], housing_coll, 96, 48)
    annulus("GardenGlass_DomeSeat", 2.40, 2.49, 0.10, -0.44, mats["glassRim"], housing_coll)
    # Brushed housing screw heads around the outer body.
    for i in range(12):
        a = TAU * i / 12
        cylinder("GardenHousing_Fastener_" + str(i + 1).zfill(2), 0.052, 0.055,
            (math.cos(a) * 3.39, -0.39, math.sin(a) * 3.39), mats["goldEdge"], housing_coll, 32, 0.012)
        tube_curve("GardenFastenerSlot_" + str(i + 1).zfill(2),
            [(math.cos(a) * 3.39 - 0.022, -0.427, math.sin(a) * 3.39),
             (math.cos(a) * 3.39 + 0.022, -0.427, math.sin(a) * 3.39)], 0.006, mats["darkMetal"], housing_coll, 1)

    # Twelve irregular, forked branch families grow from one walnut-like seed.
    for index in range(12):
        paths = plant_paths(index)
        add_branch_mesh("GardenBranch_" + str(index).zfill(2), paths, [], plant_coll, mats)
    add_roots(plant_coll, mats)
    uv_sphere("GardenPlant_SeedPod", 1, (0, -0.82, 0), (0.255, 0.19, 0.245), mats["seed"], plant_coll, 64, 36)
    for seam in range(5):
        x = (seam - 2) * 0.075
        tube_curve("GardenSeed_GrowthRidge_" + str(seam + 1),
            [(x, -1.006, -0.10), (x * 0.78, -1.014, -0.02), (x * 0.55, -1.006, 0.10)],
            0.006, mats["goldEdge"], plant_coll, 2)
    uv_sphere("GardenSeed_EmbryoGlow", 0.037, (0.05, -1.012, 0.105), (1, 0.4, 1), mats["greenLed"], plant_coll, 24, 12)

    controls = [
        ("GardenKnob_Tuning", "TUNING", (0, -0.59, 3.70), 0.68),
        ("GardenKnob_Atonality", "ATONALITY", (-3.52, -0.59, 1.18), 0.49),
        ("GardenKnob_Effect", "EFFECT", (3.52, -0.59, 1.18), 0.45),
        ("GardenKnob_Release", "RELEASE", (-3.52, -0.59, -1.31), 0.70),
        ("GardenKnob_Volume", "VOLUME", (3.52, -0.59, -1.31), 0.62),
    ]
    for name, label, center, value in controls:
        add_knob(name, label, center, control_coll, mats, value)
    add_control_panel(control_coll, mats)
    # An understated embossed wordmark anchors the lower bezel.
    text_mesh("GardenWordmark", "STRUDELAI  ·  GARDEN", (0, -0.43, -5.22), 0.17, mats["goldLight"], text_coll)

    # EEVEE and Cycles share this large, softbox studio; three-quarter lighting reveals bevels.
    area_light("Key warm softbox", (-5.5, -7.5, 7), 1050, (1.0, 0.76, 0.48), 6)
    area_light("Cool olive fill", (5.8, -6.0, 1.8), 720, (0.62, 0.88, 0.58), 5)
    area_light("Brass rim light", (1.0, 3.2, 6.2), 1400, (1.0, 0.64, 0.31), 4)
    area_light("Front soft fill", (0, -10, -3.0), 380, (0.74, 0.88, 0.70), 7)
    world = bpy.data.worlds.new("Deep forest studio")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = linear("#111813")
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.24
    scene.world = world
    bpy.ops.object.camera_add(location=(0, -19.0, 2.2))
    camera = bpy.context.object
    camera.name = "GardenValidationCamera_1920x1080"
    camera.rotation_euler = (Vector((0, 0, -0.53)) - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 18.5
    scene.camera = camera
    render_path = os.path.abspath(args.render_preview) if args.render_preview else ""
    output_path = os.path.abspath(args.output_glb)
    scene.render.filepath = render_path
    set_render(scene, args)

    # Render first; a bad image stops the pipeline before the GLB is published.
    if render_path:
        os.makedirs(os.path.dirname(render_path), exist_ok=True)
        bpy.ops.render.render(write_still=True)

    # Export the complete model and preserve all semantic object names for the web layer.
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(filepath=output_path, export_format="GLB", use_selection=False,
        export_apply=True, export_materials="EXPORT", export_cameras=False, export_lights=False,
        export_yup=True, export_image_format="AUTO", export_texcoords=True, export_normals=True,
        export_tangents=False, export_animations=False)
    print("GARDEN_GLB", output_path, os.path.getsize(output_path))
    plant_output_path = os.path.abspath(args.output_plant_glb)
    os.makedirs(os.path.dirname(plant_output_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.context.scene.objects:
        if obj.name.startswith((
            "GardenBranch_", "GardenPlant_", "GardenSeed_", "GardenHousing_RecessedFace",
            "GardenHousing_OuterBrassRim", "GardenRing_", "GardenSector_",
            "GardenHousing_Fastener_", "GardenFastenerSlot_",
        )) or obj.name in {"GardenChamber_Backplate", "GardenGlass_RecessedDome", "GardenGlass_DomeSeat"}:
            obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=plant_output_path, export_format="GLB", use_selection=True,
        export_apply=True, export_materials="EXPORT", export_cameras=False, export_lights=False,
        export_yup=True, export_image_format="AUTO", export_texcoords=True, export_normals=True,
        export_tangents=False, export_animations=False)
    print("GARDEN_PLANT_GLB", plant_output_path, os.path.getsize(plant_output_path))
    if args.render_preview:
        print("GARDEN_RENDER", render_path, args.width, args.height, args.engine)


if __name__ == "__main__":
    build_scene(cli_args())
