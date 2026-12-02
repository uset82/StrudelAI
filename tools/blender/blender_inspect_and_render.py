"""
Universal Blender 4.5 Assembly Inspector & Multi-View 768px Preview Renderer
Shared across Antigravity (AG), Codex (CX), Claude Code (CL), ZCode (ZC), and DeepSeek (DS).

Usage:
  "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/blender_inspect_and_render.py -- --input public/models/StrudelAI.glb --out-dir scratch/blender-qa [--explode 0.08] [--res 768]

What it checks & emits:
  1. Loads any .glb / .gltf / .blend file cleanly.
  2. Computes world-space bounding boxes, dimensions in cm & m, triangle counts, non-unit scale warnings,
     unpacked image warnings, and vertical floor clearance (nothing floating unintentionally!).
  3. Writes `assembly-report.json` + prints a human-readable table to stdout.
  4. Renders 4 fast EEVEE views (`front.png`, `side.png`, `top.png` orthographic + `three_quarter.png`
     3-point studio product shot) and optional `exploded.png` so the calling agent can visually inspect
     every angle and list concrete differences in cm/mm (max 3 fix rounds).
"""

import json
import math
import os
import sys
import bpy
from mathutils import Vector, Euler


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    opts = {
        "input": None,
        "out_dir": os.path.abspath("scratch/blender-qa"),
        "res": 768,
        "explode": 0.0,
        "bg_hex": "#0c1410",
    }
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--input" and i + 1 < len(argv):
            opts["input"] = os.path.abspath(argv[i + 1])
            i += 2
        elif arg == "--out-dir" and i + 1 < len(argv):
            opts["out_dir"] = os.path.abspath(argv[i + 1])
            i += 2
        elif arg == "--res" and i + 1 < len(argv):
            opts["res"] = int(argv[i + 1])
            i += 2
        elif arg == "--explode" and i + 1 < len(argv):
            opts["explode"] = float(argv[i + 1])
            i += 2
        elif arg == "--bg-hex" and i + 1 < len(argv):
            opts["bg_hex"] = argv[i + 1]
            i += 2
        else:
            i += 1
    if not opts["input"] or not os.path.exists(opts["input"]):
        raise SystemExit("Usage: blender -b --python tools/blender/blender_inspect_and_render.py -- --input <model.glb|.blend> [--out-dir <dir>]")
    return opts


def hex_to_linear_rgb(hex_str: str):
    clean = hex_str.lstrip("#")
    vals = [int(clean[j : j + 2], 16) / 255.0 for j in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals)


def load_target(path: str):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        if ext in (".glb", ".gltf"):
            bpy.ops.import_scene.gltf(filepath=path)
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=path)
        else:
            raise SystemExit(f"Unsupported 3D file extension: {ext}")


def world_bbox(obj: bpy.types.Object):
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(deps)
    mesh = eval_obj.to_mesh()
    if not mesh or len(mesh.vertices) == 0:
        eval_obj.to_mesh_clear()
        return None, None, 0
    mat = obj.matrix_world
    pts = [mat @ v.co for v in mesh.vertices]
    tris = sum(max(0, len(p.vertices) - 2) for p in mesh.polygons)
    eval_obj.to_mesh_clear()
    mins = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    maxs = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mins, maxs, tris


def inspect_scene(input_path: str):
    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    parts = []
    global_min = Vector((1e9, 1e9, 1e9))
    global_max = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    warnings = []

    for obj in sorted(mesh_objs, key=lambda o: o.name):
        mins, maxs, tris = world_bbox(obj)
        if mins is None:
            warnings.append(f"Empty mesh on object '{obj.name}'")
            continue
        total_tris += tris
        for axis in range(3):
            global_min[axis] = min(global_min[axis], mins[axis])
            global_max[axis] = max(global_max[axis], maxs[axis])

        size_m = maxs - mins
        scale = obj.scale
        if any(abs(s - 1.0) > 1e-3 for s in scale):
            warnings.append(f"Unapplied object scale on '{obj.name}': ({scale.x:.3f}, {scale.y:.3f}, {scale.z:.3f})")

        parts.append({
            "name": obj.name,
            "triangles": tris,
            "pivotMeters": [round(obj.location.x, 4), round(obj.location.y, 4), round(obj.location.z, 4)],
            "sizeCm": [round(size_m.x * 100, 2), round(size_m.y * 100, 2), round(size_m.z * 100, 2)],
            "minMeters": [round(mins.x, 4), round(mins.y, 4), round(mins.z, 4)],
            "maxMeters": [round(maxs.x, 4), round(maxs.y, 4), round(maxs.z, 4)],
        })

    for img in bpy.data.images:
        if img.source == "FILE" and img.packed_file is None and img.filepath:
            warnings.append(f"Unpacked external texture '{img.name}' ({img.filepath}) -> would render pink!")

    overall_m = (global_max - global_min) if parts else Vector((0, 0, 0))
    center_m = ((global_min + global_max) * 0.5) if parts else Vector((0, 0, 0))
    floor_gap_mm = round(global_min.z * 1000.0, 2) if parts else 0.0
    if abs(floor_gap_mm) > 2.5:
        warnings.append(f"Base min Z is {floor_gap_mm} mm from floor (z=0.0)")

    return {
        "input": input_path,
        "fileSizeKB": round(os.path.getsize(input_path) / 1024.0, 1),
        "meshObjectCount": len(parts),
        "totalTriangles": total_tris,
        "overallSizeCm": {
            "widthX": round(overall_m.x * 100, 2),
            "depthY": round(overall_m.y * 100, 2),
            "heightZ": round(overall_m.z * 100, 2),
        },
        "floorOffsetMm": floor_gap_mm,
        "warnings": warnings,
        "parts": parts,
        "_center": center_m,
        "_span": max(0.15, max(overall_m.x, overall_m.y, overall_m.z)),
    }


def setup_3point_studio(center: Vector, span: float, bg_hex: str):
    scene = bpy.context.scene
    engine_enum = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engine_enum else "CYCLES"
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 16

    world = bpy.data.worlds.new("QAStudioWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    r, g, b = hex_to_linear_rgb(bg_hex)
    bg.inputs["Color"].default_value = (r, g, b, 1.0)
    bg.inputs["Strength"].default_value = 0.75
    scene.world = world

    # Classic 3-point lighting from the course: Key (45 deg left), Fill (50% right), Rim (warm back)
    rig = [
        ("QA_Key_45", center + Vector((-span * 1.35, -span * 1.35, span * 1.45)), 65.0 * (span ** 2 + 0.3), "#fff4e2", span * 1.1),
        ("QA_Fill_Half", center + Vector((span * 1.45, -span * 1.05, span * 1.05)), 32.5 * (span ** 2 + 0.3), "#f2eee4", span * 1.2),
        ("QA_Rim_Back", center + Vector((0.0, span * 1.55, span * 1.30)), 48.0 * (span ** 2 + 0.3), "#ffe0ab", span * 1.0),
    ]
    for name, pos, energy, lhex, size in rig:
        ld = bpy.data.lights.new(name=name, type="AREA")
        ld.energy = energy
        ld.color = hex_to_linear_rgb(lhex)
        ld.size = size
        lo = bpy.data.objects.new(name=name, object_data=ld)
        lo.location = pos
        lo.rotation_euler = (center - pos).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)


def render_views(center: Vector, span: float, out_dir: str, res: int, explode_dist: float):
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("QA_Camera")
    cam_obj = bpy.data.objects.new("QA_Camera", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    scene.render.resolution_x = res
    scene.render.resolution_y = res

    ortho_views = [
        ("front.png", center + Vector((0.0, -span * 2.5, 0.0))),
        ("side.png", center + Vector((span * 2.5, 0.0, 0.0))),
        ("top.png", center + Vector((0.0, -0.001, span * 2.5))),
    ]
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = span * 1.28
    for fname, pos in ortho_views:
        cam_obj.location = pos
        up_axis = "Y"
        cam_obj.rotation_euler = (center - pos).to_track_quat("-Z", up_axis).to_euler()
        scene.render.filepath = os.path.join(out_dir, fname)
        bpy.ops.render.render(write_still=True)

    # 3/4 Product Shot (16:10 widescreen, 55mm lens)
    cam_data.type = "PERSP"
    cam_data.lens = 52.0
    scene.render.resolution_x = int(res * 1.4)
    scene.render.resolution_y = res
    cam_obj.location = center + Vector((span * 0.65, -span * 1.55, span * 0.95))
    cam_obj.rotation_euler = (center - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = os.path.join(out_dir, "three_quarter.png")
    bpy.ops.render.render(write_still=True)

    if explode_dist > 0.0:
        mesh_objs = [o for o in scene.objects if o.type == "MESH"]
        saved = [(o, o.location.copy()) for o in mesh_objs]
        for o in mesh_objs:
            offset = o.location - center
            if offset.length > 1e-4:
                o.location = o.location + offset.normalized() * explode_dist
            else:
                o.location.z += explode_dist * 0.5
        scene.render.filepath = os.path.join(out_dir, "exploded.png")
        bpy.ops.render.render(write_still=True)
        for o, loc in saved:
            o.location = loc


def main():
    opts = parse_args()
    load_target(opts["input"])
    report = inspect_scene(opts["input"])
    center = report.pop("_center")
    span = report.pop("_span")

    setup_3point_studio(center, span, opts["bg_hex"])
    render_views(center, span, opts["out_dir"], opts["res"], opts["explode"])

    report_path = os.path.join(opts["out_dir"], "assembly-report.json")
    with open(report_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)

    print(
        f"[Blender QA] {report['meshObjectCount']} parts | {report['totalTriangles']} tris | "
        f"{report['overallSizeCm']['widthX']}x{report['overallSizeCm']['depthY']}x{report['overallSizeCm']['heightZ']} cm | "
        f"{report['fileSizeKB']} KB | warnings={len(report['warnings'])}"
    )
    for w in report["warnings"]:
        print(f"  WARN: {w}")
    print(f"[Blender QA] Wrote {report_path} + front/side/top/three_quarter PNGs in {opts['out_dir']}")


if __name__ == "__main__":
    main()
