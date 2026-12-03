"""
StrudelAI Living Arrangement Studio — Deterministic Blender 4.5 Hardware & Botanical Asset Builder
Follows `.agents/agents/blender-3d.md`, `.agents/skills/blender-3d-workflow/SKILL.md`,
`.agents/skills/blender-3d-director/SKILL.md`, and `docs/design/arrange-3d/parts.json`.

Generates:
  1. `public/models/arrange/arrange-hardware.glb` (< 1 MB, zero Draco/KTX2/Meshopt, packed PBR textures)
  2. `public/models/arrange/knob-brass.webp` (256x256 RGBA top-down CNC spun-brass knob cap)
  3. `public/models/arrange/fader-cap-brass.webp` (192x256 RGBA sculpted concave CNC brass fader cap)
  4. `public/garden/arrange-sprout-corner.webp` (512x512 RGBA warm rim-lit botanical sprout on peat moss)
  5. `public/garden/arrange-vine-top.webp` (512x160 RGBA hanging botanical vine accent)
"""

import json
import math
import os
import random
import sys
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
PARTS_PATH = os.path.join(REPO_ROOT, "docs", "design", "arrange-3d", "parts.json")
OUT_GLB = os.path.join(REPO_ROOT, "public", "models", "arrange", "arrange-hardware.glb")
OUT_KNOB_IMG = os.path.join(REPO_ROOT, "public", "models", "arrange", "knob-brass.webp")
OUT_FADER_IMG = os.path.join(REPO_ROOT, "public", "models", "arrange", "fader-cap-brass.webp")
OUT_SPROUT_IMG = os.path.join(REPO_ROOT, "public", "garden", "arrange-sprout-corner.webp")
OUT_VINE_IMG = os.path.join(REPO_ROOT, "public", "garden", "arrange-vine-top.webp")

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_SPROUT_IMG), exist_ok=True)

with open(PARTS_PATH, "r", encoding="utf8") as f:
    PARTS_SPEC = json.load(f)


def hex_to_linear(hex_str: str, alpha: float = 1.0):
    clean = hex_str.lstrip("#")
    vals = [int(clean[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple((c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in vals) + (alpha,)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"


def make_radial_brass_texture(size: int = 256) -> bpy.types.Image:
    """Anisotropic radial brushed CNC brass texture (warm 18k brass, zero cold hues)."""
    img = bpy.data.images.new("Tex_Spun_Brass", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    half = size * 0.5
    for y in range(size):
        for x in range(size):
            dx = (x + 0.5 - half) / half
            dy = (y + 0.5 - half) / half
            r = math.hypot(dx, dy)
            ang = math.atan2(dy, dx)
            sheen = 0.5 + 0.5 * math.cos(2.0 * (ang + 0.72))
            rings = 0.5 + 0.5 * math.sin(r * 130.0 + math.sin(ang * 9.0) * 0.25)
            micro = 0.5 + 0.5 * math.sin(r * 290.0)
            v = 0.66 + 0.22 * (sheen ** 1.8) + 0.08 * rings + 0.04 * micro
            idx = (y * size + x) * 4
            pixels[idx + 0] = min(1.0, 0.92 * v + 0.04)
            pixels[idx + 1] = min(1.0, 0.67 * v + 0.02)
            pixels[idx + 2] = min(1.0, 0.29 * v)
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def make_linear_brass_texture(size: int = 256) -> bpy.types.Image:
    """Horizontal brushed CNC brass texture for studio fader cap."""
    img = bpy.data.images.new("Tex_Linear_Brass", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        grain = 0.84 + 0.12 * math.sin(y * 1.9 + math.cos(y * 0.37) * 2.1) + 0.04 * math.sin(y * 7.3)
        for x in range(size):
            micro = 0.96 + 0.04 * math.sin(x * 0.18 + y * 1.7)
            v = grain * micro
            idx = (y * size + x) * 4
            pixels[idx + 0] = min(1.0, 0.90 * v)
            pixels[idx + 1] = min(1.0, 0.65 * v)
            pixels[idx + 2] = min(1.0, 0.27 * v)
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def make_olive_aluminum_texture(size: int = 128) -> bpy.types.Image:
    img = bpy.data.images.new("Tex_Olive_Anodized", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        row = 0.92 + 0.08 * math.sin(y * 2.3 + math.cos(y * 0.5) * 1.7)
        for x in range(size):
            v = row * (0.97 + 0.03 * math.sin(x * 0.3 + y * 2.1))
            idx = (y * size + x) * 4
            pixels[idx + 0] = 0.115 * v
            pixels[idx + 1] = 0.165 * v
            pixels[idx + 2] = 0.125 * v
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def make_leaf_vein_texture(size: int = 256) -> bpy.types.Image:
    """Botanical chlorophyll leaf albedo with glowing midrib and feathered lateral veins."""
    img = bpy.data.images.new("Tex_Leaf_Veins", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        v = y / max(1, size - 1)  # 0 at base, 1 at tip
        for x in range(size):
            u = (x / max(1, size - 1)) * 2.0 - 1.0  # -1..1 across leaf blade
            au = abs(u)
            midrib = math.exp(-((au / (0.045 * (1.0 - 0.55 * v) + 0.008)) ** 2))
            vein_phase = math.sin((v * 14.0 - au * 7.2) * math.pi)
            lateral = max(0.0, vein_phase) ** 8 * math.exp(-au * 1.3) * (1.0 - 0.3 * v)
            vein = min(1.0, midrib * 0.85 + lateral * 0.48)
            tip_glow = 0.20 * (v ** 1.4) + 0.12 * (1.0 - au)
            r = min(1.0, 0.17 + 0.36 * tip_glow + 0.36 * vein)
            g = min(1.0, 0.36 + 0.40 * tip_glow + 0.34 * vein)
            b = min(1.0, 0.09 + 0.10 * tip_glow + 0.12 * vein)
            idx = (y * size + x) * 4
            pixels[idx + 0] = r
            pixels[idx + 1] = g
            pixels[idx + 2] = b
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def build_materials():
    tex_spun = make_radial_brass_texture(256)
    tex_lin = make_linear_brass_texture(256)
    tex_olive = make_olive_aluminum_texture(128)
    tex_leaf = make_leaf_vein_texture(256)

    mats = {}

    def new_bsdf(name, color_hex, metallic, roughness, coat=0.0, tex=None, subsurf=0.0, emission_hex=None, emission_strength=0.0):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        bsdf.inputs["Base Color"].default_value = hex_to_linear(color_hex)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = coat
        if subsurf > 0 and "Subsurface Weight" in bsdf.inputs:
            bsdf.inputs["Subsurface Weight"].default_value = subsurf
            if "Subsurface Scale" in bsdf.inputs:
                bsdf.inputs["Subsurface Scale"].default_value = 0.008
        if emission_hex and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = hex_to_linear(emission_hex)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        if tex is not None:
            tex_node = nt.nodes.new("ShaderNodeTexImage")
            tex_node.image = tex
            nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
        mats[name] = mat
        return mat

    new_bsdf("Mat_Olive_Aluminum", "#16201a", 0.46, 0.44, coat=0.06, tex=tex_olive)
    new_bsdf("Mat_Subsoil_Recess", "#090f0c", 0.18, 0.68)
    new_bsdf("Mat_Knurl_Dark", "#0d1410", 0.42, 0.44)
    new_bsdf("Mat_CNC_Brass", "#c48832", 0.96, 0.30, coat=0.14, tex=tex_spun)
    new_bsdf("Mat_Fader_Brass", "#c48832", 0.96, 0.28, coat=0.16, tex=tex_lin)
    new_bsdf("Mat_Ivory_Index", "#e6dec8", 0.0, 0.35, emission_hex="#f3dfc0", emission_strength=0.15)
    new_bsdf("Mat_Peat_Moss", "#152b0e", 0.0, 0.92, subsurf=0.04)
    new_bsdf("Mat_Stem_Wood", "#2f4d1a", 0.0, 0.56, subsurf=0.08)
    new_bsdf("Mat_Botanical_Leaf", "#3d8c24", 0.0, 0.48, coat=0.05, tex=tex_leaf, subsurf=0.22, emission_hex="#6cc944", emission_strength=0.05)
    return mats


def finalize_mesh(bm, name, location=(0.0, 0.0, 0.0), material=None, smooth=True):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    bpy.context.scene.collection.objects.link(obj)
    if material is not None:
        obj.data.materials.append(material)
    return obj


def assign_planar_uv(bm, scale_x=1.0, scale_y=1.0):
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            loop[uv_layer].uv = (co.x / scale_x + 0.5, co.y / scale_y + 0.5)


def build_console_plinth(mats):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(0.16, 0.14, 0.012), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0.0, 0.0, 0.006), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.0018, segments=3, affect="EDGES")
    assign_planar_uv(bm, 0.16, 0.14)
    return finalize_mesh(bm, "Arrange_Console_Plinth", (0.0, 0.0, 0.0), mats["Mat_Olive_Aluminum"], smooth=True)


def build_knob_assembly(mats, parent):
    pivot = (-0.042, 0.032, 0.012)

    # Dark knurled skirt base sitting flush on z = 0.012
    bm_skirt = bmesh.new()
    teeth = 36
    r_outer = 0.0132
    r_inner = 0.0123
    h_skirt = 0.006
    ring_bot = []
    ring_top = []
    for i in range(teeth * 2):
        ang = (i / (teeth * 2)) * math.tau
        rad = r_outer if i % 2 == 0 else r_inner
        ring_bot.append(bm_skirt.verts.new((math.cos(ang) * rad, math.sin(ang) * rad, 0.0)))
        ring_top.append(bm_skirt.verts.new((math.cos(ang) * (rad * 0.97), math.sin(ang) * (rad * 0.97), h_skirt)))
    for i in range(teeth * 2):
        ni = (i + 1) % (teeth * 2)
        bm_skirt.faces.new((ring_bot[i], ring_bot[ni], ring_top[ni], ring_top[i]))
    bm_skirt.faces.new(ring_top)
    bm_skirt.faces.new(list(reversed(ring_bot)))
    skirt = finalize_mesh(bm_skirt, "Knob_Arrange_Skirt", pivot, mats["Mat_Knurl_Dark"], smooth=False)
    skirt.parent = parent
    skirt.matrix_parent_inverse = parent.matrix_world.inverted()

    # Spun CNC brass rotary cap pivoted directly on Z axis (0..1 -> -135..+135 deg)
    bm_cap = bmesh.new()
    segs = 64
    profile = [
        (0.0114, 0.000),
        (0.0114, 0.0085),
        (0.0109, 0.0108),
        (0.0098, 0.0120),
        (0.0086, 0.0123),
        (0.0005, 0.0126),
    ]
    rings = []
    for rad, z in profile:
        ring = []
        for s in range(segs):
            ang = (s / segs) * math.tau
            ring.append(bm_cap.verts.new((math.cos(ang) * rad, math.sin(ang) * rad, z)))
        rings.append(ring)
    for r_idx in range(len(rings) - 1):
        r0, r1 = rings[r_idx], rings[r_idx + 1]
        for s in range(segs):
            ns = (s + 1) % segs
            bm_cap.faces.new((r0[s], r0[ns], r1[ns], r1[s]))
    bm_cap.faces.new(rings[-1])
    bm_cap.faces.new(list(reversed(rings[0])))
    assign_planar_uv(bm_cap, 0.023, 0.023)
    cap = finalize_mesh(bm_cap, "Knob_Arrange_Brass", (0.0, 0.0, 0.004), mats["Mat_CNC_Brass"], smooth=True)
    cap.data.materials.append(mats["Mat_Ivory_Index"])
    cap.parent = skirt

    # Engraved 12-o'clock pointer bar merged into Knob_Arrange_Brass with ivory slot material
    bm_ptr = bmesh.new()
    bmesh.ops.create_cube(bm_ptr, size=1.0)
    bmesh.ops.scale(bm_ptr, vec=(0.0014, 0.0068, 0.0012), verts=bm_ptr.verts)
    bmesh.ops.translate(bm_ptr, vec=(0.0, 0.0062, 0.0124), verts=bm_ptr.verts)
    bmesh.ops.bevel(bm_ptr, geom=list(bm_ptr.edges), offset=0.00025, segments=2, affect="EDGES")
    bmesh.ops.recalc_face_normals(bm_ptr, faces=bm_ptr.faces)
    ptr_mesh = bpy.data.meshes.new("Knob_Pointer_Temp")
    bm_ptr.to_mesh(ptr_mesh)
    bm_ptr.free()
    for poly in ptr_mesh.polygons:
        poly.material_index = 1
        poly.use_smooth = True

    # Join pointer cleanly into cap mesh so Knob_Arrange_Brass is 1 single named pivot node
    bm_merge = bmesh.new()
    bm_merge.from_mesh(cap.data)
    bm_merge.from_mesh(ptr_mesh)
    bm_merge.to_mesh(cap.data)
    bm_merge.free()
    bpy.data.meshes.remove(ptr_mesh)

    return skirt, cap


def build_fader_assembly(mats, parent):
    bezel_loc = (0.036, 0.0, 0.012)
    bm_bezel = bmesh.new()
    bmesh.ops.create_cube(bm_bezel, size=1.0)
    bmesh.ops.scale(bm_bezel, vec=(0.028, 0.088, 0.004), verts=bm_bezel.verts)
    bmesh.ops.translate(bm_bezel, vec=(0.0, 0.0, 0.002), verts=bm_bezel.verts)
    bmesh.ops.bevel(bm_bezel, geom=list(bm_bezel.edges), offset=0.0008, segments=2, affect="EDGES")
    bezel = finalize_mesh(bm_bezel, "Fader_Slot_Bezel", bezel_loc, mats["Mat_Subsoil_Recess"], smooth=True)
    bezel.parent = parent
    bezel.matrix_parent_inverse = parent.matrix_world.inverted()

    # Concave sculpted brushed-brass studio console fader cap
    bm_cap = bmesh.new()
    width = 0.022
    length = 0.034
    steps_y = 24
    half_w = width * 0.5
    half_l = length * 0.5
    top_left = []
    top_right = []
    bot_left = []
    bot_right = []
    for i in range(steps_y + 1):
        t = (i / steps_y) * 2.0 - 1.0  # -1..1
        y = t * half_l
        # Concave finger saddle profile with crisp stepped ends
        saddle = 0.0126 - 0.0036 * math.cos(t * math.pi * 0.5) ** 1.6
        # Subtle machined grip grooves near ends
        groove = -0.00025 * math.sin(abs(t) * 26.0) if 0.25 < abs(t) < 0.85 else 0.0
        z_top = saddle + groove
        w_taper = half_w * (0.94 + 0.06 * (1.0 - abs(t) * 0.6))
        top_left.append(bm_cap.verts.new((-w_taper, y, z_top)))
        top_right.append(bm_cap.verts.new((w_taper, y, z_top)))
        bot_left.append(bm_cap.verts.new((-half_w, y * 1.04, 0.0)))
        bot_right.append(bm_cap.verts.new((half_w, y * 1.04, 0.0)))
    for i in range(steps_y):
        bm_cap.faces.new((top_left[i], top_right[i], top_right[i + 1], top_left[i + 1]))
        bm_cap.faces.new((bot_left[i], bot_left[i + 1], top_left[i + 1], top_left[i]))
        bm_cap.faces.new((top_right[i], top_right[i + 1], bot_right[i + 1], bot_right[i]))
        bm_cap.faces.new((bot_left[i + 1], bot_left[i], bot_right[i], bot_right[i + 1]))
    bm_cap.faces.new((bot_left[0], top_left[0], top_right[0], bot_right[0]))
    bm_cap.faces.new((bot_right[-1], top_right[-1], top_left[-1], bot_left[-1]))
    bmesh.ops.bevel(bm_cap, geom=[e for e in bm_cap.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.65], offset=0.0006, segments=2, affect="EDGES")
    assign_planar_uv(bm_cap, width, length)

    fader_cap = finalize_mesh(bm_cap, "Fader_Cap_Brass", (0.0, 0.0, 0.003), mats["Mat_Fader_Brass"], smooth=True)
    fader_cap.data.materials.append(mats["Mat_Ivory_Index"])
    fader_cap.parent = bezel

    # Center ivory calibration line recessed across the saddle midpoint
    bm_line = bmesh.new()
    bmesh.ops.create_cube(bm_line, size=1.0)
    bmesh.ops.scale(bm_line, vec=(width * 0.88, 0.0018, 0.0010), verts=bm_line.verts)
    bmesh.ops.translate(bm_line, vec=(0.0, 0.0, 0.0093), verts=bm_line.verts)
    bmesh.ops.recalc_face_normals(bm_line, faces=bm_line.faces)
    line_mesh = bpy.data.meshes.new("Fader_Line_Temp")
    bm_line.to_mesh(line_mesh)
    bm_line.free()
    for poly in line_mesh.polygons:
        poly.material_index = 1
        poly.use_smooth = True
    bm_merge = bmesh.new()
    bm_merge.from_mesh(fader_cap.data)
    bm_merge.from_mesh(line_mesh)
    bm_merge.to_mesh(fader_cap.data)
    bm_merge.free()
    bpy.data.meshes.remove(line_mesh)

    return bezel, fader_cap


def add_leaf_to_bmesh(bm, origin: Vector, direction: Vector, up_hint: Vector, length: float, width: float, curl: float = 0.22):
    """Build a botanically curved lanceolate leaf with midrib crease and planar 0..1 UVs."""
    fwd = direction.normalized()
    right = fwd.cross(up_hint)
    if right.length < 1e-4:
        right = fwd.cross(Vector((0.0, 1.0, 0.0)))
    right.normalize()
    up = right.cross(fwd).normalized()

    uv_layer = bm.loops.layers.uv.verify()
    rows = 8
    cols = 5  # left edge, mid-left, midrib, mid-right, right edge
    grid = []
    for r in range(rows + 1):
        v = r / rows
        # Lanceolate botanical profile
        w_profile = math.sin(v * math.pi) ** 0.78 * (1.0 - 0.12 * v)
        arc_drop = -curl * (v ** 1.85) * length
        row_verts = []
        for c in range(cols):
            u = (c / (cols - 1)) * 2.0 - 1.0  # -1..1
            # Gentle V-fold along midrib
            v_fold = abs(u) * 0.14 * width * w_profile
            pos = (
                origin
                + fwd * (v * length)
                + right * (u * 0.5 * width * w_profile)
                + up * (arc_drop + v_fold)
            )
            row_verts.append((bm.verts.new(pos), (u * 0.5 + 0.5, v)))
        grid.append(row_verts)

    for r in range(rows):
        for c in range(cols - 1):
            v00, uv00 = grid[r][c]
            v10, uv10 = grid[r][c + 1]
            v11, uv11 = grid[r + 1][c + 1]
            v01, uv01 = grid[r + 1][c]
            face = bm.faces.new((v00, v10, v11, v01))
            face.material_index = 1
            for loop, uv in zip(face.loops, (uv00, uv10, uv11, uv01)):
                loop[uv_layer].uv = uv


def add_stem_to_bmesh(bm, points, radius_base: float, radius_tip: float, segs: int = 8):
    rings = []
    for idx, pt in enumerate(points):
        t = idx / max(1, len(points) - 1)
        rad = radius_base * (1.0 - t) + radius_tip * t
        tangent = (points[min(idx + 1, len(points) - 1)] - points[max(idx - 1, 0)]).normalized()
        ref = Vector((1.0, 0.0, 0.0)) if abs(tangent.x) < 0.8 else Vector((0.0, 1.0, 0.0))
        u_ax = tangent.cross(ref).normalized()
        v_ax = tangent.cross(u_ax).normalized()
        ring = []
        for s in range(segs):
            ang = (s / segs) * math.tau
            ring.append(bm.verts.new(pt + (u_ax * math.cos(ang) + v_ax * math.sin(ang)) * rad))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[ns], r1[ns], r1[s]))
            f.material_index = 0


def build_botanical_sprout(mats, parent):
    rng = random.Random(4201)
    moss_loc = (-0.042, -0.032, 0.012)

    # Organic peat moss mound sitting flush on plinth
    bm_moss = bmesh.new()
    bmesh.ops.create_icosphere(bm_moss, subdivisions=3, radius=0.024)
    for v in bm_moss.verts:
        if v.co.z < 0:
            v.co.z = 0.0
        else:
            bump = 1.0 + 0.18 * math.sin(v.co.x * 160.0 + v.co.y * 130.0) * math.cos(v.co.y * 110.0)
            v.co.x *= 1.15 * bump
            v.co.y *= 0.92 * bump
            v.co.z *= 0.44 * bump
    moss = finalize_mesh(bm_moss, "Botanical_Moss_Bed", moss_loc, mats["Mat_Peat_Moss"], smooth=True)
    moss.parent = parent
    moss.matrix_parent_inverse = parent.matrix_world.inverted()

    # Sprout stems + layered veined leaves (matches bottom-left sunlit botanical corner)
    bm_sprout = bmesh.new()
    bm_sprout.loops.layers.uv.verify()

    stems = [
        (Vector((0.0, 0.0, 0.0)), Vector((0.006, 0.003, 0.050)), 0.0020, 0.0007),
        (Vector((-0.009, -0.002, 0.0)), Vector((-0.017, 0.004, 0.039)), 0.0015, 0.0005),
        (Vector((0.008, -0.003, 0.0)), Vector((0.020, -0.001, 0.031)), 0.0014, 0.0005),
        (Vector((-0.003, 0.006, 0.0)), Vector((0.001, 0.012, 0.041)), 0.0014, 0.0005),
    ]
    for p0, p_end, r0, r1 in stems:
        pts = []
        for i in range(7):
            t = i / 6.0
            curve = Vector((math.sin(t * math.pi) * 0.0035 * (1 if p_end.x >= 0 else -1), math.sin(t * 2.2) * 0.0018, 0.0))
            pts.append(p0.lerp(p_end, t) + curve)
        add_stem_to_bmesh(bm_sprout, pts, r0, r1, segs=7)

        # Attach lush paired broad veined leaves oriented slightly toward camera for silhouette depth
        for node_idx, scale in ((1, 0.95), (2, 1.15), (4, 1.25), (5, 1.05), (6, 0.85)):
            base = pts[node_idx]
            for side in (-1.0, 1.0):
                if node_idx == 6 and side < 0:
                    continue
                ang_z = math.atan2(p_end.y, p_end.x) + side * (0.88 + rng.uniform(-0.22, 0.22))
                elev = 0.22 + 0.22 * (node_idx / 6.0)
                ldir = Vector((math.cos(ang_z), math.sin(ang_z) - 0.22, elev)).normalized()
                add_leaf_to_bmesh(
                    bm_sprout,
                    base,
                    ldir,
                    Vector((0.0, -0.35, 1.0)).normalized(),
                    length=0.027 * scale,
                    width=0.0165 * scale,
                    curl=0.30,
                )

    sprout = finalize_mesh(bm_sprout, "Botanical_Sprout_Vignette", (0.0, 0.0, 0.006), mats["Mat_Stem_Wood"], smooth=True)
    sprout.data.materials.append(mats["Mat_Botanical_Leaf"])
    sprout.parent = moss
    return moss, sprout


def build_vine_tendril(mats):
    """Top-right hanging botanical vine accent (rendered to alpha WebP, not included in GLB)."""
    bm = bmesh.new()
    bm.loops.layers.uv.verify()
    pts = [
        Vector((0.075, 0.0, 0.024)),
        Vector((0.048, 0.002, 0.016)),
        Vector((0.016, -0.001, 0.008)),
        Vector((-0.018, 0.001, 0.004)),
        Vector((-0.052, 0.0, 0.010)),
        Vector((-0.078, -0.002, 0.020)),
    ]
    add_stem_to_bmesh(bm, pts, 0.0013, 0.0005, segs=7)
    leaf_specs = [
        (pts[1], Vector((-0.6, -0.25, -0.65)), 0.022, 0.011),
        (pts[1], Vector((0.3, -0.15, -0.85)), 0.018, 0.009),
        (pts[2], Vector((-0.75, -0.1, -0.55)), 0.024, 0.012),
        (pts[3], Vector((0.45, -0.2, -0.75)), 0.020, 0.010),
        (pts[3], Vector((-0.85, 0.1, -0.35)), 0.019, 0.009),
        (pts[4], Vector((-0.8, -0.1, -0.45)), 0.016, 0.008),
    ]
    for origin, d, ln, wd in leaf_specs:
        add_leaf_to_bmesh(bm, origin, d, Vector((0.0, -1.0, 0.2)), ln, wd, curl=0.22)
    vine = finalize_mesh(bm, "Botanical_Vine_Tendril_RenderOnly", (0.0, 0.0, 0.0), mats["Mat_Stem_Wood"], smooth=True)
    vine.data.materials.append(mats["Mat_Botanical_Leaf"])
    return vine


def setup_studio_lighting():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = hex_to_linear("#0c140e")
        bg.inputs["Strength"].default_value = 0.18

    def add_area(name, loc, rot_deg, energy, size, color_hex):
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = hex_to_linear(color_hex)[:3]
        lobj = bpy.data.objects.new(name, ldata)
        lobj.location = Vector(loc)
        lobj.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ")
        scene.collection.objects.link(lobj)
        return lobj

    # Controlled dark-studio 3-point warm lighting (preserves rich satin brass & chlorophyll veins)
    add_area("Key_Softbox", (-0.22, 0.16, 0.30), (34, -36, -15), 4.6, 0.26, "#ffebd0")
    add_area("Fill_Soft", (0.24, -0.12, 0.22), (-22, 38, 10), 1.6, 0.32, "#cfe0c2")
    add_area("Rim_Brass", (0.04, 0.24, 0.18), (64, 4, 180), 5.2, 0.18, "#f5bd66")


def configure_cycles_render(width: int, height: int, samples: int = 48):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "OPTIX"
        prefs.get_devices()
        has_gpu = False
        for dev in prefs.devices:
            if dev.type in ("OPTIX", "CUDA"):
                dev.use = True
                has_gpu = True
        scene.cycles.device = "GPU" if has_gpu else "CPU"
    except Exception:
        scene.cycles.device = "CPU"
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.quality = 92
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100


def render_isolated(objs_to_show, cam_loc, cam_target, ortho_scale, width, height, out_path, samples=48):
    scene = bpy.context.scene
    configure_cycles_render(width, height, samples=samples)
    show_set = set(objs_to_show)
    saved_vis = {}
    for obj in bpy.data.objects:
        if obj.type == "MESH":
            saved_vis[obj] = obj.hide_render
            obj.hide_render = obj not in show_set

    cam_data = bpy.data.cameras.new("RenderCam")
    cam_data.type = "ORTHO" if ortho_scale else "PERSP"
    if ortho_scale:
        cam_data.ortho_scale = ortho_scale
    else:
        cam_data.lens = 68.0
    cam_obj = bpy.data.objects.new("RenderCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = Vector(cam_loc)
    direction = Vector(cam_target) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)

    bpy.data.objects.remove(cam_obj, do_unlink=True)
    bpy.data.cameras.remove(cam_data)
    for obj, was_hidden in saved_vis.items():
        obj.hide_render = was_hidden


def main():
    clear_scene()
    mats = build_materials()
    plinth = build_console_plinth(mats)
    skirt, knob = build_knob_assembly(mats, plinth)
    bezel, fader_cap = build_fader_assembly(mats, plinth)
    moss, sprout = build_botanical_sprout(mats, plinth)
    vine = build_vine_tendril(mats)
    setup_studio_lighting()

    bpy.context.view_layer.update()

    # 1. Render alpha-transparent studio hardware & botanical assets
    knob_world = skirt.matrix_world.translation
    render_isolated(
        [skirt, knob],
        (knob_world.x, knob_world.y - 0.002, knob_world.z + 0.12),
        (knob_world.x, knob_world.y, knob_world.z + 0.008),
        ortho_scale=0.030,
        width=256,
        height=256,
        out_path=OUT_KNOB_IMG,
        samples=40,
    )

    fader_world = bezel.matrix_world.translation
    render_isolated(
        [fader_cap],
        (fader_world.x, fader_world.y - 0.006, fader_world.z + 0.14),
        (fader_world.x, fader_world.y, fader_world.z + 0.008),
        ortho_scale=0.044,
        width=192,
        height=256,
        out_path=OUT_FADER_IMG,
        samples=40,
    )

    sprout_world = moss.matrix_world.translation
    render_isolated(
        [moss, sprout],
        (sprout_world.x - 0.014, sprout_world.y - 0.165, sprout_world.z + 0.056),
        (sprout_world.x, sprout_world.y, sprout_world.z + 0.028),
        ortho_scale=None,
        width=512,
        height=512,
        out_path=OUT_SPROUT_IMG,
        samples=48,
    )

    render_isolated(
        [vine],
        (0.0, -0.18, 0.005),
        (0.0, 0.0, 0.006),
        ortho_scale=0.165,
        width=512,
        height=160,
        out_path=OUT_VINE_IMG,
        samples=40,
    )

    # Remove render-only vine before exporting the compact hardware GLB
    bpy.data.objects.remove(vine, do_unlink=True)

    # Remove lights before GLB export so GLB stays pure geometry + PBR materials
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj, do_unlink=True)

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_draco_mesh_compression_enable=False,
    )

    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    total_tris = sum(len(o.data.polygons) for o in mesh_objs)
    summary = {
        "glb": OUT_GLB,
        "glbBytes": os.path.getsize(OUT_GLB),
        "nodes": [o.name for o in mesh_objs],
        "polygons": total_tris,
        "renders": {
            "knob": os.path.getsize(OUT_KNOB_IMG),
            "faderCap": os.path.getsize(OUT_FADER_IMG),
            "sprout": os.path.getsize(OUT_SPROUT_IMG),
            "vine": os.path.getsize(OUT_VINE_IMG),
        },
    }
    print("ARRANGE_ASSETS_JSON " + json.dumps(summary))


if __name__ == "__main__":
    main()
