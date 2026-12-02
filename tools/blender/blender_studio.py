"""
Blender Studio engine for coding agents (AG / CL / CX / ZC / DS).

One deterministic, rerunnable entry point for the "build -> render -> inspect ->
fix" loop and for cinematic art direction on any asset.

This file is deliberately self-contained: it imports only `bpy`, `bmesh` and the
standard library, so it runs with the stock Blender 4.5 binary in background
mode. It is shared by every agent in the repository:

  "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" \
      --background --python tools/blender/blender_studio.py -- <subcommand> [options]

Subcommands
-----------
report   Inspect a .blend / .glb / .gltf / .fbx, write JSON facts (parts, sizes in
         cm, triangle counts, floor offset, unapplied scale, unpacked textures,
         attachment gaps against parts.json), and optionally render the four QA
         views (front, side, top, three-quarter) used by the visual loop.

style    Apply an art-direction preset (40+ light/camera/grade/material values)
         to a scene: world, seamless sweep backdrop, three-point rig, camera,
         render engine, colour management. Saves a styled .blend and renders a
         hero preview. Presets live in tools/blender/style-presets/*.json.

doctor   Print Blender version, engines and required exporters as JSON.

Output contract (stable, parsed by the DSH plugin and by shell agents):
  - JSON facts go to `<out-dir>/studio-report.json`.
  - stdout ends with `STUDIO_JSON {"report": "<path>", ...}` on one line.
  - Renders go to `<out-dir>/<view>.png`.
"""

import json
import math
import os
import sys

import bpy
import bmesh
from mathutils import Vector

DEFAULT_OUT_DIR = os.path.abspath("scratch/3d-qa")
DEFAULT_TOLERANCE_MM = 2.5


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def split_argv():
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def parse_args(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        raise SystemExit(0)
    command = argv[0]
    opts = {
        "command": command,
        "input": None,
        "out_dir": DEFAULT_OUT_DIR,
        "res": 768,
        "views": "front,side,top,three_quarter",
        "explode": 0.0,
        "parts": None,
        "preset_json": None,
        "presets_dir": None,
        "preset": None,
        "bg_hex": "#101312",
        "save": None,
        "preview": None,
        "transparent": False,
        "tolerance_mm": DEFAULT_TOLERANCE_MM,
    }
    i = 1
    while i < len(argv):
        arg = argv[i]
        if arg in ("-h", "--help"):
            print(__doc__)
            raise SystemExit(0)
        if i + 1 < len(argv):
            value = argv[i + 1]
            if arg in ("--input", "-i"):
                opts["input"] = os.path.abspath(value)
            elif arg == "--out-dir":
                opts["out_dir"] = os.path.abspath(value)
            elif arg == "--res":
                opts["res"] = int(value)
            elif arg == "--views":
                opts["views"] = value
            elif arg == "--explode":
                opts["explode"] = float(value)
            elif arg == "--parts":
                opts["parts"] = os.path.abspath(value)
            elif arg == "--preset-json":
                opts["preset_json"] = os.path.abspath(value)
            elif arg == "--presets-dir":
                opts["presets_dir"] = os.path.abspath(value)
            elif arg == "--preset":
                opts["preset"] = value
            elif arg == "--bg-hex":
                opts["bg_hex"] = value
            elif arg == "--save":
                opts["save"] = os.path.abspath(value)
            elif arg == "--preview":
                opts["preview"] = os.path.abspath(value)
            elif arg == "--tolerance-mm":
                opts["tolerance_mm"] = float(value)
            elif arg == "--transparent":
                opts["transparent"] = True
                i += 1
                continue
            else:
                i += 1
                continue
            i += 2
            continue
        i += 1
    return opts


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #

def hex_to_linear(hex_str):
    clean = (hex_str or "#808080").lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    values = [int(clean[j:j + 2], 16) / 255.0 for j in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in values)


def hex_to_rgba(hex_str):
    r, g, b = hex_to_linear(hex_str)
    return (r, g, b, 1.0)


def load_json(path, fallback=None):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return fallback


def load_target(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path)
        return
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext in (".obj",):
        bpy.ops.wm.obj_import(filepath=path)
    elif ext in (".stl",):
        bpy.ops.wm.stl_import(filepath=path)
    else:
        raise SystemExit(f"Unsupported 3D file extension: {ext}")


def world_bbox(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    try:
        mesh = evaluated.to_mesh()
    except RuntimeError:
        return None, None, 0, 0
    if mesh is None or len(mesh.vertices) == 0:
        evaluated.to_mesh_clear()
        return None, None, 0, 0
    matrix = obj.matrix_world
    points = [matrix @ vertex.co for vertex in mesh.vertices]
    triangles = sum(max(0, len(poly.vertices) - 2) for poly in mesh.polygons)
    vertices = len(mesh.vertices)
    evaluated.to_mesh_clear()
    low = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    high = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return low, high, triangles, vertices


def box_gap_mm(a_low, a_high, b_low, b_high):
    """Axis-aligned minimum gap between two boxes in millimetres (0 when touching/overlapping)."""
    total = 0.0
    for axis in range(3):
        gap = max(0.0, a_low[axis] - b_high[axis], b_low[axis] - a_high[axis])
        total += gap * gap
    return round(math.sqrt(total) * 1000.0, 2)


def scene_mesh_objects():
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]


def scene_bounds(objects):
    low = Vector((1e9, 1e9, 1e9))
    high = Vector((-1e9, -1e9, -1e9))
    for obj in objects:
        obj_low, obj_high, _tris, _verts = world_bbox(obj)
        if obj_low is None:
            continue
        for axis in range(3):
            low[axis] = min(low[axis], obj_low[axis])
            high[axis] = max(high[axis], obj_high[axis])
    if low.x > high.x:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    return low, high


def clear_objects(prefixes):
    for obj in list(bpy.context.scene.objects):
        if any(obj.name.startswith(prefix) for prefix in prefixes):
            bpy.data.objects.remove(obj, do_unlink=True)


def ensure_collection(name):
    collection = bpy.data.collections.get(name)
    if collection is None:
        collection = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(collection)
    return collection


def move_to_collection(obj, collection):
    for existing in list(obj.users_collection):
        existing.objects.unlink(obj)
    collection.objects.link(obj)


# --------------------------------------------------------------------------- #
# Scene facts
# --------------------------------------------------------------------------- #

def inspect_scene(input_path, parts_spec, tolerance_mm):
    objects = scene_mesh_objects()
    parts = []
    warnings = []
    total_tris = 0
    total_verts = 0
    material_names = set()

    for obj in sorted(objects, key=lambda item: item.name):
        low, high, triangles, vertices = world_bbox(obj)
        if low is None:
            warnings.append(f"Empty mesh on object '{obj.name}'")
            continue
        total_tris += triangles
        total_verts += vertices
        size = high - low
        if any(abs(component - 1.0) > 1e-3 for component in obj.scale):
            warnings.append(
                "Unapplied object scale on '%s': (%.3f, %.3f, %.3f)" % (obj.name, obj.scale.x, obj.scale.y, obj.scale.z)
            )
        for material in obj.data.materials:
            if material is not None:
                material_names.add(material.name)
        parts.append({
            "name": obj.name,
            "triangles": triangles,
            "vertices": vertices,
            "sizeCm": [round(size.x * 100.0, 2), round(size.y * 100.0, 2), round(size.z * 100.0, 2)],
            "pivot": [round(obj.matrix_world.translation.x, 4), round(obj.matrix_world.translation.y, 4),
                      round(obj.matrix_world.translation.z, 4)],
            "minMeters": [round(low.x, 4), round(low.y, 4), round(low.z, 4)],
            "maxMeters": [round(high.x, 4), round(high.y, 4), round(high.z, 4)],
            "materials": [material.name for material in obj.data.materials if material is not None],
            "parent": obj.parent.name if obj.parent is not None else None,
        })

    for image in bpy.data.images:
        if image.source == "FILE" and image.packed_file is None and image.filepath:
            warnings.append(f"Unpacked external texture '{image.name}' ({image.filepath}) -> renders pink in export")

    low, high = scene_bounds(objects)
    overall = high - low
    floor_offset_mm = round(low.z * 1000.0, 2) if parts else 0.0
    if abs(floor_offset_mm) > tolerance_mm:
        warnings.append(f"Base is {floor_offset_mm} mm from floor z=0 (expected 0 +/- {tolerance_mm} mm)")

    materials = len(bpy.data.materials)
    images = len(bpy.data.images)
    armatures = [obj.name for obj in bpy.context.scene.objects if obj.type == "ARMATURE"]
    actions = [action.name for action in bpy.data.actions]
    report = {
        "input": input_path,
        "blenderVersion": bpy.app.version_string,
        "fileSizeKB": round(os.path.getsize(input_path) / 1024.0, 1),
        "scene": {
            "units": bpy.context.scene.unit_settings.system,
            "scaleLength": round(bpy.context.scene.unit_settings.scale_length, 4),
            "frameStart": bpy.context.scene.frame_start,
            "frameEnd": bpy.context.scene.frame_end,
            "fps": bpy.context.scene.render.fps,
            "cameras": len([obj for obj in bpy.context.scene.objects if obj.type == "CAMERA"]),
            "lights": len([obj for obj in bpy.context.scene.objects if obj.type == "LIGHT"]),
            "armatures": armatures,
            "actions": actions,
        },
        "totals": {
            "meshObjects": len(parts),
            "triangles": total_tris,
            "vertices": total_verts,
            "materials": materials,
            "images": images,
            "unpackedImages": sum(
                1 for image in bpy.data.images
                if image.source == "FILE" and image.packed_file is None and image.filepath
            ),
        },
        "sizeCm": {
            "widthX": round(overall.x * 100.0, 2),
            "depthY": round(overall.y * 100.0, 2),
            "heightZ": round(overall.z * 100.0, 2),
        },
        "floorOffsetMm": floor_offset_mm,
        "warnings": warnings,
        "parts": parts,
    }
    if parts_spec is not None:
        report["specCheck"] = check_against_spec(parts, parts_spec, report, tolerance_mm, warnings)
    return report


def check_against_spec(parts, spec, report, tolerance_mm, warnings):
    by_name = {part["name"]: part for part in parts}
    spec_parts = spec.get("parts") or []
    spec_names = {entry.get("name"): entry for entry in spec_parts if isinstance(entry, dict)}
    missing = sorted(name for name in spec_names if name not in by_name)
    extra = sorted(name for name in by_name if name not in spec_names)
    issues = []
    attachment_gaps = []

    def part_box(part):
        return (
            Vector(part["minMeters"]),
            Vector(part["maxMeters"]),
        )

    for name, entry in spec_names.items():
        actual = by_name.get(name)
        if actual is None:
            continue
        expected_size = entry.get("sizeMeters") or [0, 0, 0]
        expected_cm = [round(float(value) * 100.0, 2) for value in expected_size]
        delta = [round((actual["sizeCm"][axis] - expected_cm[axis]), 2) for axis in range(3)]
        if any(abs(value) > tolerance_mm / 10.0 for value in delta):
            issues.append({"part": name, "kind": "size", "deltaCm": delta, "expectedCm": expected_cm, "actualCm": actual["sizeCm"]})
        expected_pivot = entry.get("pivotBlenderXYZ") or [0, 0, 0]
        pivot_delta_mm = [round((actual["pivot"][axis] - float(expected_pivot[axis])) * 1000.0, 2) for axis in range(3)]
        if any(abs(value) > tolerance_mm for value in pivot_delta_mm):
            issues.append({"part": name, "kind": "pivot", "deltaMm": pivot_delta_mm})

    parent_map = {}
    for name, entry in spec_names.items():
        parent = entry.get("attachesTo")
        if parent in (None, "", "floor"):
            gap = round(abs(by_name[name]["minMeters"][2]) * 1000.0, 2) if name in by_name else None
            if gap is not None:
                attachment_gaps.append({"part": name, "attachesTo": "floor", "gapMm": gap})
            continue
        if parent not in by_name or name not in by_name:
            continue
        parent_map[name] = parent
        low_a, high_a = part_box(by_name[name])
        low_b, high_b = part_box(by_name[parent])
        gap = box_gap_mm(low_a, high_a, low_b, high_b)
        attachment_gaps.append({"part": name, "attachesTo": parent, "gapMm": gap})
        if gap > tolerance_mm:
            issues.append({"part": name, "kind": "attachment-gap", "attachesTo": parent, "gapMm": gap})

    attached = set(parent_map) | {name for name, entry in spec_names.items()
                                 if entry.get("attachesTo") in (None, "", "floor")}
    floaters = []
    for name, part in by_name.items():
        if name in attached or name in parent_map:
            continue
        if abs(part["minMeters"][2]) * 1000.0 <= tolerance_mm:
            continue
        nearest = None
        for other_name, other in by_name.items():
            if other_name == name:
                continue
            gap = box_gap_mm(Vector(part["minMeters"]), Vector(part["maxMeters"]),
                             Vector(other["minMeters"]), Vector(other["maxMeters"]))
            nearest = gap if nearest is None else min(nearest, gap)
        if nearest is not None and nearest > tolerance_mm:
            floaters.append({"part": name, "nearestPartGapMm": nearest})
            warnings.append(f"'{name}' floats {nearest} mm from the nearest part and is not attached in the spec")

    expected_overall = spec.get("overallSizeCm") or {}
    overall_delta = {}
    for axis, key in (("x", "widthX"), ("y", "depthY"), ("z", "heightZ")):
        if key in expected_overall:
            overall_delta[axis] = round(report["sizeCm"][key] - float(expected_overall[key]), 2)

    return {
        "spec": spec.get("anchorReference") or spec.get("version") or "parts",
        "missingParts": missing,
        "extraParts": extra,
        "issues": issues[:40],
        "attachmentGaps": attachment_gaps[:80],
        "floaters": floaters[:20],
        "overallDeltaCm": overall_delta,
    }


# --------------------------------------------------------------------------- #
# Render + studio rig
# --------------------------------------------------------------------------- #

DEFAULT_PRESET = {
    "id": "studio-default",
    "palette": {"background": "#101312", "key": "#fff2dd", "fill": "#dfe6dd", "rim": "#ffcf8f"},
    "world": {"hex": "#101312", "strength": 0.65},
    "backdrop": "sweep",
    "lights": [
        {"role": "key", "hex": "#fff2dd", "watts": 110, "sizeScale": 1.15, "azimuth": -45, "elevation": 52, "distance": 2.0},
        {"role": "fill", "hex": "#dfe6dd", "watts": 42, "sizeScale": 1.25, "azimuth": 52, "elevation": 26, "distance": 2.1},
        {"role": "rim", "hex": "#ffcf8f", "watts": 65, "sizeScale": 0.7, "azimuth": 172, "elevation": 38, "distance": 2.3},
    ],
    "camera": {"type": "PERSP", "lens": 85, "azimuth": 34, "elevation": 15, "distanceScale": 2.7, "fstop": 4.0},
    "render": {"engine": "BLENDER_EEVEE_NEXT", "samples": 48, "viewTransform": "AgX",
               "look": "AgX - Medium High Contrast", "exposure": 0.15},
}


def resolve_preset(opts):
    if opts.get("preset_json"):
        preset = load_json(opts["preset_json"])
        if preset:
            return preset
    preset_id = opts.get("preset")
    presets_dir = opts.get("presets_dir")
    if preset_id and presets_dir:
        preset = load_json(os.path.join(presets_dir, f"{preset_id}.json"))
        if preset:
            return preset
        raise SystemExit(f"Unknown preset '{preset_id}' in {presets_dir}")
    return DEFAULT_PRESET


def configure_color_management(scene, render_cfg, transparent):
    view_transform = render_cfg.get("viewTransform", "AgX")
    try:
        scene.view_settings.view_transform = view_transform
    except TypeError:
        pass
    look = render_cfg.get("look")
    if look:
        try:
            scene.view_settings.look = look
        except TypeError:
            pass
    scene.view_settings.exposure = float(render_cfg.get("exposure", 0.0))
    scene.view_settings.gamma = 1.0
    scene.render.film_transparent = bool(transparent)


def configure_engine(scene, render_cfg, samples_override=None):
    engine = render_cfg.get("engine", "BLENDER_EEVEE_NEXT")
    available = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}
    if engine not in available:
        engine = "CYCLES" if "CYCLES" in available else "BLENDER_EEVEE_NEXT"
    scene.render.engine = engine
    samples = samples_override or int(render_cfg.get("samples", 48))
    if engine == "CYCLES":
        scene.cycles.samples = max(8, samples)
        scene.cycles.use_denoising = True
        try:
            scene.cycles.device = "GPU"
        except TypeError:
            pass
    else:
        try:
            scene.eevee.taa_render_samples = max(8, samples)
        except AttributeError:
            pass
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = False


def build_world(scene, preset):
    world_cfg = preset.get("world") or {}
    world = bpy.data.worlds.get("STYLE_World") or bpy.data.worlds.new("STYLE_World")
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background is None:
        background = world.node_tree.nodes.new("ShaderNodeBackground")
    background.inputs["Color"].default_value = hex_to_rgba(world_cfg.get("hex", "#101312"))
    background.inputs["Strength"].default_value = float(world_cfg.get("strength", 0.65))
    scene.world = world


def build_sweep_backdrop(preset, span, floor_z):
    scene = bpy.context.scene
    collection = ensure_collection("STYLE_Set")
    backdrop_mode = preset.get("backdrop", "sweep")
    if backdrop_mode in (None, "none"):
        return
    background_hex = (preset.get("palette") or {}).get("background", "#101312")
    if backdrop_mode == "floor":
        half = max(span * 8.0, 2.0)
        mesh = bpy.data.meshes.new("STYLE_Floor")
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=half)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("STYLE_Floor", mesh)
        obj.location = (0.0, 0.0, floor_z)
        collection.objects.link(obj)
    else:
        mesh = bpy.data.meshes.new("STYLE_Sweep")
        bm = bmesh.new()
        radius = max(span * 1.1, 0.25)
        half_width = max(span * 7.0, 2.0)
        back = -max(span * 5.0, 2.0)
        top = max(span * 4.0, 1.5)
        profile = [(back, floor_z), (0.0, floor_z)]
        steps = 12
        for index in range(1, steps + 1):
            angle = (math.pi / 2.0) * index / steps
            profile.append((radius * math.sin(angle), floor_z + radius * (1.0 - math.cos(angle))))
        profile.append((radius, floor_z + top))
        left = [bm.verts.new((-half_width, y, z)) for (y, z) in profile]
        right = [bm.verts.new((half_width, y, z)) for (y, z) in profile]
        for index in range(len(profile) - 1):
            bm.faces.new((left[index], right[index], right[index + 1], left[index + 1]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("STYLE_Sweep", mesh)
        collection.objects.link(obj)

    material = bpy.data.materials.get("STYLE_Backdrop") or bpy.data.materials.new("STYLE_Backdrop")
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled is not None:
        principled.inputs["Base Color"].default_value = hex_to_rgba(background_hex)
        principled.inputs["Roughness"].default_value = 0.82
        principled.inputs["Metallic"].default_value = 0.0
        try:
            principled.inputs["Specular IOR Level"].default_value = 0.25
        except KeyError:
            pass
    obj.data.materials.append(material)


def aim(obj, target):
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def build_lights(preset, center, span):
    collection = ensure_collection("STYLE_Lights")
    base_energy = max(0.25 + span * span, 0.35)
    lights = preset.get("lights") or DEFAULT_PRESET["lights"]
    for entry in lights:
        role = entry.get("role", "light")
        light_data = bpy.data.lights.new(name=f"STYLE_{role.title()}", type=entry.get("type", "AREA"))
        light_data.energy = float(entry.get("watts", 100.0)) * base_energy
        light_data.color = hex_to_linear(entry.get("hex", "#fff2dd"))
        light_data.size = max(float(entry.get("sizeScale", 1.0)) * max(span * 1.2, 0.18), 0.05)
        if hasattr(light_data, "shape"):
            light_data.shape = "DISK"
        obj = bpy.data.objects.new(f"STYLE_{role.title()}", light_data)
        azimuth = math.radians(float(entry.get("azimuth", -45.0)))
        elevation = math.radians(float(entry.get("elevation", 45.0)))
        distance = max(span * float(entry.get("distance", 2.0)), 0.4)
        offset = Vector((
            math.sin(azimuth) * math.cos(elevation),
            -math.cos(azimuth) * math.cos(elevation),
            math.sin(elevation),
        )) * distance
        obj.location = Vector(center) + offset
        collection.objects.link(obj)
        aim(obj, center)


def build_camera(preset, center, span):
    camera_cfg = preset.get("camera") or DEFAULT_PRESET["camera"]
    collection = ensure_collection("STYLE_Cameras")
    camera_data = bpy.data.cameras.new("STYLE_Camera")
    camera_data.type = camera_cfg.get("type", "PERSP")
    camera_data.lens = float(camera_cfg.get("lens", 85))
    camera_data.sensor_width = 36.0
    if camera_data.type == "ORTHO":
        camera_data.ortho_scale = span * float(camera_cfg.get("distanceScale", 1.3)) * 1.2
    azimuth = math.radians(float(camera_cfg.get("azimuth", 34.0)))
    elevation = math.radians(float(camera_cfg.get("elevation", 15.0)))
    distance = max(span * float(camera_cfg.get("distanceScale", 2.7)), 0.4)
    offset = Vector((
        math.sin(azimuth) * math.cos(elevation),
        -math.cos(azimuth) * math.cos(elevation),
        math.sin(elevation),
    )) * distance
    camera = bpy.data.objects.new("STYLE_Camera", camera_data)
    camera.location = Vector(center) + offset
    collection.objects.link(camera)
    aim(camera, center)
    fstop = float(camera_cfg.get("fstop", 0.0))
    if 0.0 < fstop < 16.0 and camera_data.type == "PERSP":
        camera_data.dof.use_dof = True
        camera_data.dof.focus_distance = distance
        camera_data.dof.aperture_fstop = fstop
    bpy.context.scene.camera = camera
    return camera


def setup_studio(preset, center, span, floor_z, replace_lights=True):
    scene = bpy.context.scene
    if replace_lights:
        clear_objects(("STYLE_",))
        for obj in list(scene.objects):
            if obj.type == "LIGHT":
                bpy.data.objects.remove(obj, do_unlink=True)
    build_world(scene, preset)
    build_sweep_backdrop(preset, span, floor_z)
    build_lights(preset, center, span)
    build_camera(preset, center, span)
    configure_engine(scene, preset.get("render") or {})
    configure_color_management(scene, preset.get("render") or {}, False)


def render_view(path, camera, resolution, ortho=False):
    scene = bpy.context.scene
    scene.render.resolution_x = resolution[0]
    scene.render.resolution_y = resolution[1]
    scene.render.resolution_percentage = 100
    scene.camera = camera
    if ortho:
        camera.data.type = "ORTHO"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def qa_preset(preset):
    """Neutral, silhouette-first look for measurement views; the hero keeps the art direction."""
    qa = json.loads(json.dumps(preset))
    qa["id"] = str(preset.get("id", "studio")) + "-qa"
    qa["backdrop"] = "none"
    qa["world"] = {"hex": "#3a403c", "strength": 0.95}
    qa["palette"] = {**(preset.get("palette") or {}), "background": "#3a403c", "key": "#ffffff", "fill": "#f2f5ef", "rim": "#ffffff"}
    qa["lights"] = [
        {"role": "key", "hex": "#ffffff", "watts": 72, "sizeScale": 1.3, "azimuth": -40, "elevation": 55, "distance": 2.2},
        {"role": "fill", "hex": "#f2f5ef", "watts": 34, "sizeScale": 1.4, "azimuth": 62, "elevation": 24, "distance": 2.4},
        {"role": "rim", "hex": "#ffffff", "watts": 30, "sizeScale": 0.8, "azimuth": 165, "elevation": 45, "distance": 2.6},
    ]
    qa["render"] = {**(preset.get("render") or {}), "exposure": 0.0}
    return qa


def render_qa_views(out_dir, res, views, explode_distance, preset):
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    objects = scene_mesh_objects()
    low, high = scene_bounds(objects)
    center = (low + high) * 0.5
    span = max(0.15, max(high.x - low.x, high.y - low.y, high.z - low.z))
    setup_studio(qa_preset(preset), center, span, low.z, replace_lights=True)

    camera = scene.camera
    distance = span * 3.0
    view_specs = {
        "front": Vector((0.0, -distance, 0.0)),
        "side": Vector((distance, 0.0, 0.0)),
        "top": Vector((0.0, -0.001 * distance, distance)),
        "back": Vector((0.0, distance, 0.0)),
    }
    paths = {}
    wanted = [name.strip() for name in views.split(",") if name.strip()]
    if "none" in wanted:
        return {}

    for name in wanted:
        if name == "three_quarter":
            continue
        offset = view_specs.get(name)
        if offset is None:
            continue
        camera.location = center + offset
        aim(camera, center)
        camera.data.type = "ORTHO"
        camera.data.ortho_scale = span * 1.32
        path = os.path.join(out_dir, f"{name}.png")
        render_view(path, camera, (res, res), ortho=True)
        paths[name] = path

    if explode_distance > 0.0:
        saved = [(obj, obj.location.copy()) for obj in objects]
        for obj in objects:
            offset = obj.location - center
            if offset.length > 1e-4:
                obj.location = obj.location + offset.normalized() * explode_distance
            else:
                obj.location.z += explode_distance * 0.5
        camera.location = center + Vector((span * 0.9, -span * 2.0, span * 1.0))
        aim(camera, center)
        camera.data.type = "PERSP"
        path = os.path.join(out_dir, "exploded.png")
        render_view(path, camera, (int(res * 1.4), res), ortho=False)
        paths["exploded"] = path
        for obj, location in saved:
            obj.location = location

    if "three_quarter" in wanted or "hero" in wanted:
        setup_studio(preset, center, span, low.z, replace_lights=True)
        camera = scene.camera
        hero = preset.get("camera") or {}
        camera.data.type = "PERSP"
        camera.data.lens = float(hero.get("lens", 85))
        azimuth = math.radians(float(hero.get("azimuth", 34.0)))
        elevation = math.radians(float(hero.get("elevation", 15.0)))
        hero_distance = max(span * float(hero.get("distanceScale", 2.7)), 0.4)
        camera.location = center + Vector((
            math.sin(azimuth) * math.cos(elevation),
            -math.cos(azimuth) * math.cos(elevation),
            math.sin(elevation),
        )) * hero_distance
        aim(camera, center)
        path = os.path.join(out_dir, "three_quarter.png")
        render_view(path, camera, (int(res * 1.4), res), ortho=False)
        paths["three_quarter"] = path

    return paths


# --------------------------------------------------------------------------- #
# Subcommands
# --------------------------------------------------------------------------- #

def command_report(opts):
    if not opts["input"] or not os.path.exists(opts["input"]):
        raise SystemExit("report requires --input <model.glb|.blend|.fbx>")
    load_target(opts["input"])
    parts_spec = load_json(opts["parts"]) if opts.get("parts") else None
    report = inspect_scene(opts["input"], parts_spec, opts["tolerance_mm"])

    preset = resolve_preset(opts)
    views = render_qa_views(opts["out_dir"], opts["res"], opts["views"], opts["explode"], preset)
    report["renders"] = {
        "outDir": opts["out_dir"],
        "resolution": opts["res"],
        "paths": views,
        "style": preset.get("id", "studio-default"),
    }

    os.makedirs(opts["out_dir"], exist_ok=True)
    report_path = os.path.join(opts["out_dir"], "studio-report.json")
    with open(report_path, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)

    print(
        "[studio] %d parts | %d tris | %.1f x %.1f x %.1f cm | floor %s mm | %d warnings"
        % (
            report["totals"]["meshObjects"],
            report["totals"]["triangles"],
            report["sizeCm"]["widthX"],
            report["sizeCm"]["depthY"],
            report["sizeCm"]["heightZ"],
            report["floorOffsetMm"],
            len(report["warnings"]),
        )
    )
    for warning in report["warnings"][:12]:
        print("  WARN: " + warning)
    print("STUDIO_JSON " + json.dumps({"report": report_path, "renders": views, "warnings": len(report["warnings"])}))


def command_style(opts):
    if not opts["input"] or not os.path.exists(opts["input"]):
        raise SystemExit("style requires --input <model.glb|.blend|.fbx>")
    preset = resolve_preset(opts)
    load_target(opts["input"])
    objects = scene_mesh_objects()
    if not objects:
        raise SystemExit("style: the loaded scene has no mesh objects")
    low, high = scene_bounds(objects)
    center = (low + high) * 0.5
    span = max(0.15, max(high.x - low.x, high.y - low.y, high.z - low.z))
    setup_studio(preset, center, span, low.z, replace_lights=True)

    if opts["save"]:
        directory = os.path.dirname(opts["save"])
        if directory:
            os.makedirs(directory, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=opts["save"])

    preview_path = None
    if opts["preview"]:
        render_cfg = preset.get("render") or {}
        width, height = 1600, 1000
        resolution = render_cfg.get("res")
        if isinstance(resolution, list) and len(resolution) == 2:
            width, height = int(resolution[0]), int(resolution[1])
        os.makedirs(os.path.dirname(opts["preview"]) or ".", exist_ok=True)
        render_view(opts["preview"], bpy.context.scene.camera, (width, height), ortho=False)
        preview_path = opts["preview"]

    payload = {
        "preset": preset.get("id", "custom"),
        "label": preset.get("label", ""),
        "input": opts["input"],
        "saved": opts["save"],
        "preview": preview_path,
        "lights": [entry.get("role") for entry in (preset.get("lights") or [])],
        "camera": preset.get("camera"),
        "render": preset.get("render"),
    }
    print("[studio] styled with %s" % payload["preset"])
    print("STUDIO_JSON " + json.dumps(payload))


def command_doctor(_opts):
    engines = {}
    for identifier in ("BLENDER_EEVEE_NEXT", "CYCLES", "BLENDER_WORKBENCH"):
        try:
            bpy.context.scene.render.engine = identifier
            engines[identifier] = True
        except TypeError:
            engines[identifier] = False
    payload = {
        "blenderVersion": bpy.app.version_string,
        "background": bpy.app.background,
        "engines": engines,
        "units": bpy.context.scene.unit_settings.system,
        "scaleLength": bpy.context.scene.unit_settings.scale_length,
    }
    print("STUDIO_JSON " + json.dumps(payload))


def main():
    opts = parse_args(split_argv())
    if opts["command"] == "report":
        command_report(opts)
    elif opts["command"] == "style":
        command_style(opts)
    elif opts["command"] == "doctor":
        command_doctor(opts)
    else:
        raise SystemExit(f"Unknown subcommand '{opts['command']}' (report|style|doctor)")


if __name__ == "__main__":
    main()
