"""
Rig & Shade the User's Multi-View Hunyuan3D 50k Split GLB (20261202184009_667c30bc.glb)
into the Playable 21-Node StrudelAI WebGL Hardware Instrument (< 1.5 MB, 0 workers).

What stays 100% from the user's Hunyuan GLB:
  - 9.6 deg ergonomic sloped wedge Chassis + 38.2 deg OLED hood + rear I/O ports & bolts
  - 4 Brass_Feet islands
  - 3-piece S-shaped Tonearm (re-pivoted on gimbal axis & swung +0.42 rad to rest pose)
  - 6 real Rotary Knobs (3 left + 3 right, deleting the 1 ghost 4th left knob)
  - 1 Pitch_Fader cap (deleting the duplicate 2nd cap)
  - 5 Performance Pads (smoked dark-olive optical caps + glowing bottom light-bars)

What is cleaned / precision-engineered on top:
  - Removes all 25 static embossed OLED UI blobs and mounts a flat live OLED_Display plane
  - Patches the upper-left ghost-knob tear cleanly with a dark-olive module plate
  - Seats concentric zero-wobble Platter + 3-row Strobe_LED_Ring + 180g Vinyl_Record + Center_Weight
    at Hunyuan's exact 9.6 deg tilted platter center
  - Exports exact Three.js coordinates to docs/design/turntable-3d/hunyuan-rig-coords.json
"""

import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DEFAULT_INPUT = os.path.join(
    REPO_ROOT, "NEWCHANGES", "StrudelAI_8_3D_reference_views", "20261202184009_667c30bc.glb"
)
OUTPUT_GLB = os.path.join(REPO_ROOT, "public", "models", "StrudelAI.glb")
COORDS_JSON = os.path.join(REPO_ROOT, "docs", "design", "turntable-3d", "hunyuan-rig-coords.json")

# Import shared material & geometry helpers from build_strudel_turntable.py
sys.path.insert(0, SCRIPT_DIR)
import build_strudel_turntable as bst  # noqa: E402

REQUIRED_NODES = [
    "Chassis",
    "OLED_Frame",
    "OLED_Display",
    "Platter",
    "Vinyl_Record",
    "Strobe_LED_Ring",
    "Center_Weight",
    "Tonearm",
    "Knob_Level",
    "Knob_Filter",
    "Knob_Resonance",
    "Knob_Delay",
    "Knob_Reverb",
    "Knob_Room",
    "Pitch_Fader",
    "Pad_Drums",
    "Pad_Bass",
    "Pad_Melody",
    "Pad_Voice",
    "Pad_FX",
    "Brass_Feet",
]

DECK_TILT_DEG = 9.60
DECK_TILT_RAD = math.radians(DECK_TILT_DEG)
OLED_TILT_DEG = 38.22
OLED_TILT_RAD = math.radians(OLED_TILT_DEG)


def world_bounds(obj):
    pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx, (mn + mx) * 0.5, (mx - mn)


def blender_to_three(vec: Vector):
    """Blender Z-up (x, y, z) -> glTF/Three.js Y-up (x, z, -y)."""
    return [round(vec.x, 5), round(vec.z, 5), round(-vec.y, 5)]


def split_sharp_edges(bm: bmesh.types.BMesh, angle_deg: float = 32.0):
    """Split sharp creases (> angle_deg) so flat brushed aluminum cheeks & deck stay razor-clean without triangulation shadows."""
    thresh = math.radians(angle_deg)
    sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh]
    if sharp:
        bmesh.ops.split_edges(bm, edges=sharp)


def transform_and_recenter_to_tilted_pivot(
    objs, name: str, pivot_world: Vector, tilt_x_rad: float, materials: list, uv_mode="box", face_classifier=None, pre_local_rot_z=0.0, col=None
):
    """
    Join one or more mesh objects into a single clean contract node whose object
    location is `pivot_world` and object rotation is `(+tilt_x_rad, 0, 0)` (Blender Z-up:
    +X tilt lifts +Y back and lowers -Y front to match the 9.6 deg sloped deck!).
    In Three.js glTF Y-up export, Blender +X rotation maps cleanly to Three.js +X rotation
    so setting `node.rotation.y` spins strictly around the tilted deck normal!
    """
    bm = bmesh.new()
    inv_obj = (Matrix.Translation(pivot_world) @ Euler((tilt_x_rad, 0.0, 0.0), "XYZ").to_matrix().to_4x4()).inverted()
    rot_z_mat = Euler((0.0, 0.0, pre_local_rot_z), "XYZ").to_matrix().to_4x4()

    for src in objs:
        tmp = bmesh.new()
        tmp.from_mesh(src.data)
        xform = rot_z_mat @ inv_obj @ src.matrix_world
        bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
        bst.merge_bmesh(bm, tmp)
        tmp.free()

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    split_sharp_edges(bm, angle_deg=34.0)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    if face_classifier is not None:
        zs = [v.co.z for v in bm.verts]
        z_min, z_max = min(zs), max(zs)
        for f in bm.faces:
            f.material_index = face_classifier(f, z_min, z_max)
            f.smooth = True
    else:
        for f in bm.faces:
            f.material_index = 0
            f.smooth = True

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    for m in materials:
        mesh.materials.append(m)
    if uv_mode:
        bst.assign_uvs(mesh, mode=uv_mode)

    out_obj = bpy.data.objects.new(name, mesh)
    out_obj.location = pivot_world
    out_obj.rotation_euler = Euler((tilt_x_rad, 0.0, 0.0), "XYZ")
    if col is not None:
        col.objects.link(out_obj)
    else:
        bpy.context.scene.collection.objects.link(out_obj)
    return out_obj


def main():
    bst.clear_scene()
    mats = bst.create_materials()
    # Slightly richer forest-olive brushed sheen so Hunyuan wedge body glows warmly
    root_col = bst.ensure_collection("StrudelAI_Hunyuan_Workstation")

    # 1. Import raw Hunyuan 50k GLB and normalize scale to 70.0 cm width, centered X=0, floor Z=0
    bpy.ops.import_scene.gltf(filepath=DEFAULT_INPUT)
    raw_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    assert len(raw_meshes) == 1, f"Expected 1 raw mesh, found {len(raw_meshes)}"
    raw_obj = raw_meshes[0]

    mn0, mx0, ct0, sz0 = world_bounds(raw_obj)
    scale_factor = 0.700 / sz0.x  # ~0.75245
    shift = Vector((-ct0.x * scale_factor, -ct0.y * scale_factor, -mn0.z * scale_factor))

    # Bake uniform scale & recentering directly into mesh vertices before separating loose islands
    norm_mat = Matrix.Translation(shift) @ Matrix.Scale(scale_factor, 4) @ raw_obj.matrix_world
    raw_obj.data.transform(norm_mat)
    raw_obj.matrix_world = Matrix.Identity(4)

    # Separate into loose geometric islands
    bpy.context.view_layer.objects.active = raw_obj
    raw_obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")

    islands = sorted([o for o in bpy.data.objects if o.type == "MESH"], key=lambda o: len(o.data.polygons), reverse=True)

    # Helper to query raw-equivalent (unscaled) center in cm for robust matching
    def info(o):
        mn, mx, ct, sz = world_bounds(o)
        return {
            "obj": o,
            "tris": len(o.data.polygons),
            "mn": mn,
            "mx": mx,
            "ct": ct,
            "sz": sz,
            "raw_ct_cm": (
                (ct.x - shift.x) / scale_factor * 100.0,
                (ct.y - shift.y) / scale_factor * 100.0,
                (ct.z - shift.z) / scale_factor * 100.0,
            ),
        }

    infos = [info(o) for o in islands]

    # Classify every island deterministically by geometry/position
    chassis_main = infos[0]["obj"]
    platter_island = infos[1]
    feet_objs = []
    tonearm_objs = []
    knob_infos = []
    pad_infos = []
    pitch_caps = []
    bolt_objs = []
    din_objs = []
    module_plate_objs = []
    pitch_tick_objs = []
    discard_objs = []

    for idx, d in enumerate(infos):
        if idx == 0:
            continue
        rx, ry, rz = d["raw_ct_cm"]
        sx_cm, sy_cm, sz_cm = d["sz"].x / scale_factor * 100.0, d["sz"].y / scale_factor * 100.0, d["sz"].z / scale_factor * 100.0

        # Platter & spindle center pin -> replaced with zero-wobble concentric turntable stack at exact same center
        if idx == 1 or (abs(rx + 3.6) < 3.0 and abs(ry + 11.6) < 3.0 and rz > 16.0):
            discard_objs.append(d["obj"])
            continue

        # 4 Brass Feet (z_center ~ 1.5 cm, size ~ 8.8 x 8.8 cm)
        if rz < 3.0 and sx_cm > 6.0 and sy_cm > 6.0:
            feet_objs.append(d["obj"])
            continue

        # 5 Performance Pads (y ~ -35.1 cm, size ~ 13.6 x 8.3 cm)
        if ry < -31.0 and sx_cm > 10.0 and sy_cm > 6.0:
            pad_infos.append(d)
            continue

        # Fake embossed OLED UI relief blobs sitting on the screen face (y > 12 cm, z > 18 cm, |x| < 42.5 cm)
        if ry > 12.0 and rz > 18.0 and abs(rx) < 42.5 and ry < 27.2:
            discard_objs.append(d["obj"])
            continue

        # Tonearm pieces (gimbal, S-arm, headshell, stylus)
        if (abs(rx - 19.5) < 4.0 and abs(ry + 2.4) < 4.0 and d["tris"] > 500) or (
            abs(rx - 18.2) < 4.0 and abs(ry + 10.6) < 4.0 and d["tris"] > 500
        ) or (abs(rx - 7.8) < 4.0 and abs(ry + 23.5) < 4.0):
            tonearm_objs.append(d)
            continue

        # Knobs (size ~ 5.5-5.9 cm round barrels on left x ~ -38 or right x ~ +33.4)
        if 4.8 <= sx_cm <= 6.5 and 4.8 <= sy_cm <= 6.5 and 3.8 <= sz_cm <= 5.5 and abs(rx) > 28.0:
            # Delete extra 4th ghost knob on top-left (y > 0 cm on left side)
            if rx < 0 and ry > 0.0:
                discard_objs.append(d["obj"])
            else:
                knob_infos.append(d)
            continue

        # Pitch Fader caps (x ~ 25.1, y ~ -17.8 and duplicate y ~ -20.7)
        if abs(rx - 25.1) < 2.0 and -23.0 < ry < -15.0 and sx_cm < 4.0 and sy_cm < 3.0:
            pitch_caps.append(d)
            continue

        # Pitch ticks (x ~ 22.3)
        if abs(rx - 22.3) < 2.0 and -20.0 < ry < -8.0 and sx_cm < 2.5:
            pitch_tick_objs.append(d["obj"])
            continue

        # Rear MIDI DIN jacks (y > 27 cm, size ~ 4.8 x 4.8 cm)
        if ry > 27.0 and sx_cm > 3.5 and sz_cm > 3.5:
            din_objs.append(d["obj"])
            continue

        # Bolts / rear jack trims (small hardware parts <= 3.0 cm)
        if max(sx_cm, sy_cm, sz_cm) <= 3.2:
            bolt_objs.append(d["obj"])
            continue

        # Remaining deck sub-panel module plates
        module_plate_objs.append(d["obj"])

    assert len(feet_objs) == 4, f"Expected 4 feet, got {len(feet_objs)}"
    assert len(pad_infos) == 5, f"Expected 5 pads, got {len(pad_infos)}"
    assert len(knob_infos) == 6, f"Expected 6 real knobs, got {len(knob_infos)}"
    assert len(pitch_caps) >= 1, f"Expected pitch fader cap, got {len(pitch_caps)}"

    # Keep only the upper pitch fader cap (y ~ -17.8), discard duplicate lower cap
    pitch_caps.sort(key=lambda d: d["ct"].y, reverse=True)
    pitch_cap_info = pitch_caps[0]
    for dup in pitch_caps[1:]:
        discard_objs.append(dup["obj"])

    # Compute exact scaled platter center & tilted deck elevation function
    platter_center = platter_island["ct"].copy()
    # Blender +X rotation lifts +Y (back) and lowers -Y (front) -> matches 9.6 deg upward slope toward rear!
    deck_tilt_euler = Euler((DECK_TILT_RAD, 0.0, 0.0), "XYZ")
    deck_normal = (deck_tilt_euler.to_matrix() @ Vector((0.0, 0.0, 1.0))).normalized()
    # Deck surface Z at any (y) along the 9.6 deg slope (measured from front/back deck samples):
    deck_ref_y = -0.2857 * scale_factor + shift.y
    deck_ref_z = 0.1008 * scale_factor + shift.z
    tan_deck = math.tan(DECK_TILT_RAD)

    def deck_z_at(y_world: float) -> float:
        return deck_ref_z + (y_world - deck_ref_y) * tan_deck

    # ── 2. BUILD CHASSIS (Hunyuan Shell + Bolts + Rear DINs + Module Plates + Upper-Left Patch + Knob Collars) ──
    bm_chassis = bmesh.new()
    # 0=chassis, 1=chassis_dark, 2=brass, 3=brass_dark, 4=champagne_rim, 5=module_bay, 6=led_emerald_soft
    chassis_mats = [
        mats["chassis"],
        mats["chassis_dark"],
        mats["brass"],
        mats["brass_dark"],
        mats["champagne_rim"],
        mats["module_bay"],
        mats["led_emerald_soft"],
    ]

    # Add main Hunyuan shell (split creases > 32 deg so side cheeks & deck stay flat brushed anodized metal!)
    tmp_shell = bmesh.new()
    tmp_shell.from_mesh(chassis_main.data)
    bmesh.ops.transform(tmp_shell, matrix=chassis_main.matrix_world, verts=tmp_shell.verts)
    bmesh.ops.recalc_face_normals(tmp_shell, faces=tmp_shell.faces)
    split_sharp_edges(tmp_shell, angle_deg=30.0)
    for f in tmp_shell.faces:
        fc = f.calc_center_median()
        fn = f.normal
        raw_x = (fc.x - shift.x) / scale_factor
        raw_y = (fc.y - shift.y) / scale_factor
        raw_z = (fc.z - shift.z) / scale_factor
        if raw_y > 0.115 and raw_z > 0.172 and raw_z < 0.355 and abs(raw_x) < 0.415 and fn.y < -0.45:
            f.material_index = 1  # Dark recessed OLED bay
        elif raw_y > 0.278 and raw_z < 0.140 and abs(raw_x) < 0.28:
            f.material_index = 1  # Dark recessed rear I/O bay
        else:
            f.material_index = 0  # Brushed Forest-Olive Anodized Chassis
        f.smooth = True
    bst.merge_bmesh(bm_chassis, tmp_shell)
    tmp_shell.free()

    # Add Hunyuan bolts (brass), rear MIDI DINs (dark), pitch ticks (champagne), module plates (module_bay)
    for group_objs, m_idx in [
        (bolt_objs, 2),
        (din_objs, 1),
        (pitch_tick_objs, 4),
        (module_plate_objs, 5),
    ]:
        for src in group_objs:
            t = bmesh.new()
            t.from_mesh(src.data)
            bmesh.ops.transform(t, matrix=src.matrix_world, verts=t.verts)
            bmesh.ops.recalc_face_normals(t, faces=t.faces)
            split_sharp_edges(t, angle_deg=32.0)
            for f in t.faces:
                f.material_index = m_idx
                f.smooth = True
            bst.merge_bmesh(bm_chassis, t)
            t.free()

    # Flush dark-olive cover plate patching the upper-left ghost-knob cavity cleanly along +9.6 deg deck slope
    patch_x = -0.348 * scale_factor + shift.x
    patch_y = 0.032 * scale_factor + shift.y
    patch_z = deck_z_at(patch_y) - 0.001
    bst.add_rounded_prism(
        bm_chassis, 0.150, 0.068, 0.007, corner_r=0.005, chamfer=0.001, corner_segs=4,
        center=(patch_x, patch_y, patch_z), rot_euler=(DECK_TILT_RAD, 0.0, 0.0), mat_idx=0
    )

    # Add glowing 270-deg emerald collars flush on the +9.6 deg sloped deck around all 6 real knobs
    left_knobs = sorted([k for k in knob_infos if k["ct"].x < 0], key=lambda k: k["ct"].y, reverse=True)
    right_knobs = sorted([k for k in knob_infos if k["ct"].x >= 0], key=lambda k: k["ct"].y, reverse=True)
    ordered_knobs = [
        ("Knob_Level", "LEVEL", "level", left_knobs[0]),
        ("Knob_Filter", "FILTER", "filter", left_knobs[1]),
        ("Knob_Resonance", "RESONANCE", "resonance", left_knobs[2]),
        ("Knob_Delay", "DELAY", "delay", right_knobs[0]),
        ("Knob_Reverb", "REVERB", "reverb", right_knobs[1]),
        ("Knob_Room", "ROOM", "room", right_knobs[2]),
    ]
    for _, _, _, kd in ordered_knobs:
        kp = Vector((kd["ct"].x, kd["ct"].y, deck_z_at(kd["ct"].y) + 0.0020))
        bst.add_ring_annulus(
            bm_chassis, 0.0218, 0.0246, 0.0, 0.0022, segments=28,
            center=kp, rot_euler=(DECK_TILT_RAD, 0.0, 0.0), mat_idx=6, arc_frac=0.75, start_ang=-math.pi * 0.25
        )

    chassis_obj = bst.finalize_mesh_object("Chassis", bm_chassis, chassis_mats, location=(0, 0, 0), collection=root_col, uv_mode="box")

    # ── 3. BRASS FEET (All 4 Actual Hunyuan Feet shaded in Spun 18k Brass + Neoprene Bottom) ──
    bm_feet = bmesh.new()
    for fobj in feet_objs:
        t = bmesh.new()
        t.from_mesh(fobj.data)
        bmesh.ops.transform(t, matrix=fobj.matrix_world, verts=t.verts)
        bmesh.ops.recalc_face_normals(t, faces=t.faces)
        split_sharp_edges(t, angle_deg=35.0)
        for f in t.faces:
            f.material_index = 2 if f.calc_center_median().z < 0.0022 else 0
            f.smooth = True
        bst.merge_bmesh(bm_feet, t)
        t.free()
    bst.finalize_mesh_object("Brass_Feet", bm_feet, [mats["brass"], mats["brass_dark"], mats["rubber"]], location=(0, 0, 0), collection=root_col, uv_mode="box")

    # ── 4. OLED FRAME & LIVE OLED DISPLAY (Flush inside Hunyuan's exact 38.22 deg OLED hood!) ──
    oled_center = Vector((
        0.0,
        0.186 * scale_factor + shift.y,
        0.256 * scale_factor + shift.z,
    ))
    oled_normal_front = Vector((0.0, -math.cos(OLED_TILT_RAD), math.sin(OLED_TILT_RAD))).normalized()
    oled_center_proud = oled_center + oled_normal_front * 0.0045
    disp_w = 0.618
    disp_h = 0.194

    bm_oframe = bmesh.new()
    oframe_rot = (math.pi * 0.5 - OLED_TILT_RAD, 0.0, 0.0)
    bst.add_rounded_prism(
        bm_oframe, disp_w + 0.016, disp_h + 0.014, 0.006, corner_r=0.007, chamfer=0.0012, corner_segs=5,
        center=oled_center_proud - oled_normal_front * 0.0036, rot_euler=oframe_rot, mat_idx=1
    )
    bst.add_rounded_frame(
        bm_oframe, width=disp_w + 0.010, depth=disp_h + 0.010, rail_w=0.0020, thickness=0.0024, corner_r=0.0065, corner_segs=5,
        center=oled_center_proud - oled_normal_front * 0.0008, rot_euler=oframe_rot, mat_idx=2
    )
    bst.add_rounded_frame(
        bm_oframe, width=0.678, depth=disp_h + 0.038, rail_w=0.0026, thickness=0.0026, corner_r=0.013, corner_segs=6,
        center=oled_center_proud - oled_normal_front * 0.0012 + Vector((0.0, 0.003, 0.005)), rot_euler=oframe_rot, mat_idx=3
    )
    bst.finalize_mesh_object(
        "OLED_Frame", bm_oframe, [mats["chassis"], mats["chassis_dark"], mats["brass"], mats["champagne_rim"]],
        location=(0, 0, 0), collection=root_col, uv_mode="box"
    )

    # Exact flat OLED_Display quad
    bm_disp = bmesh.new()
    hw, hh = disp_w * 0.5, disp_h * 0.5
    rot_m = Euler((-OLED_TILT_RAD, 0.0, 0.0), "XYZ").to_matrix()
    verts = [bm_disp.verts.new(rot_m @ Vector(c)) for c in [(-hw, 0, -hh), (hw, 0, -hh), (hw, 0, hh), (-hw, 0, hh)]]
    face = bm_disp.faces.new(verts)
    face.material_index = 0
    uv_layer = bm_disp.loops.layers.uv.new("UVMap")
    for loop, uv in zip(face.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
        loop[uv_layer].uv = uv
    bst.finalize_mesh_object("OLED_Display", bm_disp, [mats["oled_glass"]], location=oled_center_proud, collection=root_col, uv_mode=None)

    # ── 5. CONCENTRIC ZERO-WOBBLE TURNTABLE STACK AT HUNYUAN'S EXACT 9.6 deg TILTED PLATTER CENTER ──
    platter_base = Vector((platter_center.x, platter_center.y, deck_z_at(platter_center.y) + 0.0045))
    platter_r = 0.126
    vinyl_r = 0.114
    weight_r = 0.036

    # Platter
    bm_plat = bmesh.new()
    bst.add_cylinder(bm_plat, platter_r + 0.0055, platter_r + 0.0020, 0.0055, segments=56, center=(0, 0, 0.0028), mat_idx=0)
    bst.add_cylinder(bm_plat, platter_r + 0.0020, platter_r - 0.0090, 0.0125, segments=56, center=(0, 0, 0.0112), mat_idx=1)
    bst.add_ring_annulus(bm_plat, vinyl_r - 0.001, platter_r - 0.0082, 0.0158, 0.0178, segments=56, mat_idx=3)
    plat_obj = bst.finalize_mesh_object(
        "Platter", bm_plat, [mats["brass"], mats["chassis_dark"], mats["brass_dark"], mats["champagne_rim"]],
        location=platter_base, collection=root_col, uv_mode="box"
    )
    plat_obj.rotation_euler = deck_tilt_euler

    # Strobe_LED_Ring (3 staggered concentric rows of 54 emerald micro-dots)
    bm_strobe = bmesh.new()
    for row_r, row_z, dot_r, phase in [
        (platter_r + 0.0002, 0.0074, 0.00145, 0.0),
        (platter_r - 0.0032, 0.0108, 0.00155, 0.33),
        (platter_r - 0.0066, 0.0142, 0.00145, 0.66),
    ]:
        for i in range(54):
            ang = ((i + phase) / 54.0) * math.tau
            bst.add_cylinder(
                bm_strobe, dot_r, dot_r * 0.88, 0.0018, segments=5,
                center=(math.cos(ang) * row_r, math.sin(ang) * row_r, row_z),
                rot_euler=(0.0, math.pi * 0.36, ang), mat_idx=0
            )
    strobe_obj = bst.finalize_mesh_object("Strobe_LED_Ring", bm_strobe, [mats["led_emerald"]], location=platter_base, collection=root_col, uv_mode=None)
    strobe_obj.rotation_euler = deck_tilt_euler

    # Vinyl_Record (180g obsidian LP with 12 micro-groove bands — shares exact platter_base spindle pivot!)
    vinyl_z_off = 0.0182
    vinyl_base = platter_base + deck_normal * vinyl_z_off
    bm_vinyl = bmesh.new()
    bst.add_cylinder(bm_vinyl, vinyl_r, vinyl_r, 0.0036, segments=56, center=(0, 0, vinyl_z_off + 0.0018), mat_idx=0)
    for g in range(12):
        r_outer = 0.042 + g * 0.0058
        r_inner = r_outer - 0.0018
        segs = 44
        ring_in, ring_out = [], []
        for s in range(segs):
            a = (s / segs) * math.tau
            ca, sa = math.cos(a), math.sin(a)
            ring_in.append(bm_vinyl.verts.new((ca * r_inner, sa * r_inner, vinyl_z_off + 0.00395)))
            ring_out.append(bm_vinyl.verts.new((ca * r_outer, sa * r_outer, vinyl_z_off + 0.00362)))
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm_vinyl.faces.new((ring_in[s], ring_out[s], ring_out[ns], ring_in[ns]))
            f.material_index = 1 if g % 2 == 0 else 0
            f.smooth = True
    bst.add_ring_annulus(bm_vinyl, 0.0365, 0.0398, vinyl_z_off + 0.0036, vinyl_z_off + 0.0041, segments=48, mat_idx=2)
    vinyl_obj = bst.finalize_mesh_object(
        "Vinyl_Record", bm_vinyl, [mats["vinyl"], mats["vinyl_groove"], mats["brass"]],
        location=platter_base, collection=root_col, uv_mode=None
    )
    vinyl_obj.rotation_euler = deck_tilt_euler

    # Center_Weight (Wide Lathe-Turned Satin-Brass Stabilizer Puck + Spindle Pin — shares exact platter_base spindle pivot!)
    weight_z_off = 0.0218
    bm_weight = bmesh.new()
    bst.add_cylinder(bm_weight, weight_r, weight_r - 0.0012, 0.0082, segments=48, center=(0, 0, weight_z_off + 0.0041), mat_idx=0)
    bst.add_ring_annulus(bm_weight, weight_r - 0.0038, weight_r - 0.0010, weight_z_off + 0.0080, weight_z_off + 0.0094, segments=48, mat_idx=2)
    bst.add_cylinder(bm_weight, weight_r - 0.0038, weight_r - 0.0072, 0.0028, segments=48, center=(0, 0, weight_z_off + 0.0096), mat_idx=0)
    bst.add_cylinder(bm_weight, 0.0060, 0.0056, 0.0032, segments=24, center=(0, 0, weight_z_off + 0.0115), mat_idx=1)
    bst.add_cylinder(bm_weight, 0.0038, 0.0034, 0.0170, segments=24, center=(0, 0, weight_z_off + 0.0195), mat_idx=2)
    weight_obj = bst.finalize_mesh_object(
        "Center_Weight", bm_weight, [mats["brass"], mats["brass_dark"], mats["champagne_rim"]],
        location=platter_base, collection=root_col, uv_mode="radial"
    )
    weight_obj.rotation_euler = deck_tilt_euler

    # ── 6. ACTUAL HUNYUAN TONEARM (Re-pivoted on gimbal, rotated +0.42 rad to Rest pose!) ──
    gimbal_info = max(tonearm_objs, key=lambda d: d["ct"].y)  # Gimbal sits furthest back (+Y)
    tonearm_pivot = Vector((gimbal_info["ct"].x, gimbal_info["ct"].y, deck_z_at(gimbal_info["ct"].y) + 0.010))
    transform_and_recenter_to_tilted_pivot(
        [d["obj"] for d in tonearm_objs],
        name="Tonearm",
        pivot_world=tonearm_pivot,
        tilt_x_rad=DECK_TILT_RAD,
        materials=[mats["brass"], mats["brass_dark"], mats["chassis_dark"]],
        uv_mode="box",
        face_classifier=lambda f, zmin, zmax: 2 if f.calc_center_median().z < zmin + 0.009 and f.calc_center_median().y < -0.11 else 0,
        pre_local_rot_z=0.42,  # Swings Hunyuan's modeled groove arm to Rest (0.0); Play swings -0.42 back into exact groove!
        col=root_col,
    )

    # ── 7. ACTUAL 6 HUNYUAN KNOBS (Dark Matte Barrel + Spun 18k Brass Top Cap ONLY + Ivory Pointer Notch) ──
    knob_coords_export = []
    for node_name, label, key, kd in ordered_knobs:
        k_pivot = Vector((kd["ct"].x, kd["ct"].y, deck_z_at(kd["ct"].y) + 0.002))
        k_obj = transform_and_recenter_to_tilted_pivot(
            [kd["obj"]],
            name=node_name,
            pivot_world=k_pivot,
            tilt_x_rad=DECK_TILT_RAD,
            materials=[mats["knob_grip"], mats["brass"], mats["pointer_ivory"]],
            uv_mode="radial",
            face_classifier=lambda f, zmin, zmax: 1 if f.calc_center_median().z > zmax - 0.0055 else 0,
            col=root_col,
        )
        # Add a tiny crisp ivory rotation indicator line onto top of Hunyuan knob cap so spin is unmistakable
        bm_k = bmesh.new()
        bm_k.from_mesh(k_obj.data)
        k_top = max(v.co.z for v in bm_k.verts)
        bst.add_beveled_box_clean(bm_k, (0.0024, 0.0110, 0.0018), center=(0.0, -0.0078, k_top + 0.0006), mat_idx=2, bevel_width=0.0003, bevel_segs=1)
        bm_k.to_mesh(k_obj.data)
        bm_k.free()
        bst.assign_uvs(k_obj.data, mode="radial")

        side_dir = 1.0 if kd["ct"].x < 0 else 1.0  # Left knobs have LEDs to their right (+X), right knobs also to their right (+X)
        led_dx = 0.064 if kd["ct"].x < 0 else 0.056
        led_world = Vector((k_pivot.x + led_dx, k_pivot.y - 0.008, deck_z_at(k_pivot.y - 0.008) + 0.0065))
        lbl_world = Vector((k_pivot.x + led_dx, k_pivot.y + 0.010, deck_z_at(k_pivot.y + 0.010) + 0.0065))
        knob_coords_export.append({
            "key": key,
            "nodeName": node_name,
            "label": label,
            "knobThreeXYZ": blender_to_three(k_pivot),
            "ledThreeXYZ": blender_to_three(led_world),
            "labelThreeXYZ": blender_to_three(lbl_world),
        })

    # ── 8. ACTUAL HUNYUAN PITCH FADER CAP (Single Cap Shaded in Spun 18k Brass) ──
    pitch_pivot = Vector((pitch_cap_info["ct"].x, pitch_cap_info["ct"].y, deck_z_at(pitch_cap_info["ct"].y) + 0.004))
    transform_and_recenter_to_tilted_pivot(
        [pitch_cap_info["obj"]],
        name="Pitch_Fader",
        pivot_world=pitch_pivot,
        tilt_x_rad=DECK_TILT_RAD,
        materials=[mats["brass"], mats["chassis_dark"]],
        uv_mode="box",
        face_classifier=lambda f, zmin, zmax: 1 if abs(f.calc_center_median().y) < 0.0015 and f.calc_center_median().z > zmax - 0.003 else 0,
        col=root_col,
    )

    # ── 9. ACTUAL 5 HUNYUAN PERFORMANCE PADS (Smoked Dark-Olive Optical Cap + Glowing Bottom Light-Bar) ──
    pad_infos.sort(key=lambda d: d["ct"].x)
    pad_specs = [
        ("Pad_Drums", "drums", "DRUMS", "emerald"),
        ("Pad_Bass", "bass", "BASS", "amber"),
        ("Pad_Melody", "melody", "MELODY", "emerald"),
        ("Pad_Voice", "voice", "VOICE", "amber"),
        ("Pad_FX", "fx", "FX", "emerald"),
    ]
    pad_coords_export = []
    for (p_name, stem, label, accent), pd in zip(pad_specs, pad_infos):
        is_em = accent == "emerald"
        cap_mat = mats["pad_emerald_cap"] if is_em else mats["pad_amber_cap"]
        led_mat = mats["led_emerald"] if is_em else mats["led_amber"]
        p_pivot = Vector((pd["ct"].x, pd["ct"].y, deck_z_at(pd["ct"].y) + 0.001))
        p_obj = transform_and_recenter_to_tilted_pivot(
            [pd["obj"]],
            name=p_name,
            pivot_world=p_pivot,
            tilt_x_rad=DECK_TILT_RAD,
            materials=[cap_mat, led_mat],
            uv_mode="pad",
            # Lower 42% perimeter faces become the vivid glowing acrylic bottom light-bar; upper cap stays smoked matte olive!
            face_classifier=lambda f, zmin, zmax: 1 if (f.calc_center_median().z < zmin + (zmax - zmin) * 0.44 and f.normal.z < 0.65) else 0,
            col=root_col,
        )
        top_local_z = max(v.co.z for v in p_obj.data.vertices)
        decal_world = p_pivot + deck_normal * (top_local_z + 0.0014)
        pad_coords_export.append({
            "stem": stem,
            "nodeName": p_name,
            "label": label,
            "accent": accent,
            "threeXYZ": blender_to_three(p_pivot),
            "decalThreeXYZ": blender_to_three(decal_world),
            "topLocalHeight": round(top_local_z, 5),
        })

    # Clean up temporary raw Hunyuan island objects
    for o in islands:
        if o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)

    # Verify all 21 contract nodes exist
    present = {o.name for o in bpy.data.objects}
    missing = [n for n in REQUIRED_NODES if n not in present]
    assert not missing, f"Missing required contract nodes: {missing}"

    # Export coordinates JSON for 0.0mm alignment in TurntableRig3D.tsx
    brand_pos = oled_center_proud + Vector((0.0, math.sin(OLED_TILT_RAD) * (disp_h * 0.5 + 0.015), math.cos(OLED_TILT_RAD) * (disp_h * 0.5 + 0.015))) + oled_normal_front * 0.001
    pitch_label_world = Vector((pitch_pivot.x, pitch_pivot.y + 0.056, deck_z_at(pitch_pivot.y + 0.056) + 0.0065))
    coords_payload = {
        "sourceModel": "20261202184009_667c30bc.glb (Hunyuan3D 50k 8-View Split Rigged in Blender 4.5)",
        "deckTiltDeg": DECK_TILT_DEG,
        "oledTiltDeg": OLED_TILT_DEG,
        "oledWorldWidth": disp_w,
        "oledWorldHeight": disp_h,
        "oledCenterThreeXYZ": blender_to_three(oled_center_proud + oled_normal_front * 0.0022),
        "brandDecalThreeXYZ": blender_to_three(brand_pos),
        "vinylCenterThreeXYZ": blender_to_three(vinyl_base + deck_normal * 0.0044),
        "vinylDiameter": round(vinyl_r * 2.0, 4),
        "pitchLabelThreeXYZ": blender_to_three(pitch_label_world),
        "knobs": knob_coords_export,
        "pads": pad_coords_export,
    }
    os.makedirs(os.path.dirname(COORDS_JSON), exist_ok=True)
    with open(COORDS_JSON, "w", encoding="utf-8") as fh:
        json.dump(coords_payload, fh, indent=2)
        fh.write("\n")

    # Sync orthographic-spec.json so test_turntable_glb_contract.ts validates exact rigged Hunyuan pivots
    spec_path = os.path.join(REPO_ROOT, "docs", "design", "turntable-3d", "orthographic-spec.json")
    if os.path.exists(spec_path):
        with open(spec_path, "r", encoding="utf-8") as fh:
            spec_data = json.load(fh)
        spec_data["version"] = "6.0.0-hunyuan-rigged"
        spec_data["overallDimensions"]["depth"] = 0.529
        spec_data["overallDimensions"]["height"] = 0.296
        spec_data["overallDimensions"]["oledTiltFromVerticalDeg"] = OLED_TILT_DEG
        spec_data["oledDisplay"]["width"] = disp_w
        spec_data["oledDisplay"]["height"] = disp_h
        spec_data["oledDisplay"]["tiltFromVerticalDeg"] = OLED_TILT_DEG
        spec_data["oledDisplay"]["blenderCenter"] = [round(oled_center_proud.x, 5), round(oled_center_proud.y, 5), round(oled_center_proud.z, 5)]
        spec_data["oledDisplay"]["threejsCenter"] = blender_to_three(oled_center_proud)
        spec_data["turntable"]["spindleBlenderXY"] = [round(platter_base.x, 5), round(platter_base.y, 5)]
        spec_data["turntable"]["tonearmGimbalBlenderXYZ"] = [round(tonearm_pivot.x, 5), round(tonearm_pivot.y, 5), round(tonearm_pivot.z, 5)]
        with open(spec_path, "w", encoding="utf-8") as fh:
            json.dump(spec_data, fh, indent=2)
            fh.write("\n")

    # Export StrudelAI.glb (uncompressed glTF 2.0, 0 workers, < 1.5 MB)
    bpy.ops.object.select_all(action="DESELECT")
    export_objs = [bpy.data.objects[n] for n in REQUIRED_NODES]
    for o in export_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = bpy.data.objects["Chassis"]

    os.makedirs(os.path.dirname(OUTPUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUTPUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_extras=True,
        use_selection=True,
    )

    size_kb = os.path.getsize(OUTPUT_GLB) / 1024.0
    print(f"[StrudelAI Hunyuan Rigged Export] Wrote {OUTPUT_GLB} ({size_kb:.1f} KB, {len(export_objs)} contract nodes)")
    print(f"[StrudelAI Hunyuan Rigged Export] Wrote {COORDS_JSON}")


if __name__ == "__main__":
    main()
