"""
StrudelAI v4 Luxury Unibody Console, Front Fascia & Backlit Silicone Pads Generator (Blender 4.5+)
Follows `.agents/skills/blender-3d-workflow/SKILL.md` & `docs/design/turntable-3d/parts.json`.

Key industrial & playable features:
  - True smooth XY circular corner fillets on Chassis (15mm), OLED bridge (14mm), Pads (8.5mm), and Module Bays (5mm).
  - Detailed Front Fascia: recessed anodized bay with 18k gold trim, 1/4" & 1/8" studio PHONES jacks with hex nuts,
    monitor level mini-pot, emerald pilot jewel, CNC louver vents, and front fascia Allen bolts.
  - Detailed Turntable Deck: quartz strobe illuminator tower with emerald prism, pop-up warm stylus target lamp,
    recessed 45-RPM brushed-gold adapter puck, and tactile deck START/STOP bezel.
  - Subsurface-backlit silicone pad textures (`Tex_Pad_Emerald`, `Tex_Pad_Amber`) radiating lush translucent color
    across each pad face, plus `Tex_Spun_Gold` and `Tex_Anodized_Olive` packed directly into `StrudelAI.glb`.
"""

import argparse
import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Matrix, Vector, Euler


SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
SPEC_PATH = os.path.join(REPO_ROOT, "docs", "design", "turntable-3d", "orthographic-spec.json")
OUTPUT_GLB = os.path.join(REPO_ROOT, "public", "models", "StrudelAI.glb")


def parse_build_args():
    """Read options after Blender's `--` separator without consuming Blender flags."""
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build and validate the StrudelAI turntable workstation asset.")
    parser.add_argument("--output-glb", default=OUTPUT_GLB, help="Destination for the self-contained GLB.")
    parser.add_argument("--render-preview", help="Render a full-size PNG before export (e.g. 1920x1080 Cycles).")
    parser.add_argument("--draft-preview", help="Optional EEVEE blockout PNG rendered before the final preview.")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--samples", type=int, default=48)
    parser.add_argument("--engine", choices=("CYCLES", "BLENDER_EEVEE_NEXT"), default="CYCLES")
    parser.add_argument("--render-only", action="store_true", help="Build and render the scene without exporting a GLB.")
    return parser.parse_args(argv)


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0):
    clean = hex_str.lstrip("#")
    r = int(clean[0:2], 16) / 255.0
    g = int(clean[2:4], 16) / 255.0
    b = int(clean[4:6], 16) / 255.0

    def srgb_to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b), alpha)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def ensure_collection(name: str, parent=None):
    col = bpy.data.collections.new(name)
    if parent is None:
        bpy.context.scene.collection.children.link(col)
    else:
        parent.children.link(col)
    return col


def create_radial_brushed_gold_image(size: int = 128) -> bpy.types.Image:
    """Procedural radial spun-gold texture (anisotropic warm 18k champagne-gold)."""
    img = bpy.data.images.new("Tex_Spun_Gold", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    half = size * 0.5
    for y in range(size):
        for x in range(size):
            dx = (x + 0.5 - half) / half
            dy = (y + 0.5 - half) / half
            r = math.sqrt(dx * dx + dy * dy)
            ang = math.atan2(dy, dx)
            sheen = 0.5 + 0.5 * math.cos(2.0 * (ang + 0.65))
            rings = 0.5 + 0.5 * math.sin(r * 95.0 + math.sin(ang * 7.0) * 0.35)
            v = 0.72 + 0.21 * (sheen ** 2.1) + 0.07 * rings
            idx = (y * size + x) * 4
            pixels[idx + 0] = min(1.0, 0.89 * v + 0.05)
            pixels[idx + 1] = min(1.0, 0.66 * v + 0.03)
            pixels[idx + 2] = min(1.0, 0.31 * v)
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def create_brushed_olive_image(size: int = 128) -> bpy.types.Image:
    """Procedural horizontal brushed dark forest-olive anodized aluminum texture."""
    img = bpy.data.images.new("Tex_Anodized_Olive", width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        row_grain = 0.91 + 0.09 * math.sin(y * 1.9 + math.cos(y * 0.37) * 2.1)
        for x in range(size):
            micro = 0.96 + 0.04 * math.sin(x * 0.25 + y * 3.1)
            g_val = row_grain * micro
            idx = (y * size + x) * 4
            pixels[idx + 0] = 0.096 * g_val
            pixels[idx + 1] = 0.144 * g_val
            pixels[idx + 2] = 0.114 * g_val
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def create_backlit_pad_image(name: str, is_emerald: bool, size: int = 96) -> bpy.types.Image:
    """Rich high-contrast subsurface silicone pad: deep translucent core -> vivid neon edge & front bloom!"""
    img = bpy.data.images.new(name, width=size, height=size, alpha=False)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        v = y / max(1, size - 1)
        for x in range(size):
            u = x / max(1, size - 1)
            dx = abs(u - 0.5) * 2.0
            dy = abs(v - 0.5) * 2.0
            edge = max(dx, dy) ** 3.2
            front_glow = (1.0 - v) ** 2.1
            glow = min(1.0, 0.08 + 0.52 * front_glow + 0.45 * edge)
            idx = (y * size + x) * 4
            if is_emerald:
                pixels[idx + 0] = 0.04 + 0.16 * glow
                pixels[idx + 1] = 0.11 + 0.58 * glow
                pixels[idx + 2] = 0.06 + 0.14 * glow
            else:
                pixels[idx + 0] = 0.12 + 0.64 * glow
                pixels[idx + 1] = 0.07 + 0.36 * glow
                pixels[idx + 2] = 0.03 + 0.08 * glow
            pixels[idx + 3] = 1.0
    img.pixels.foreach_set(pixels)
    img.pack()
    return img


def make_pbr_material(
    name: str,
    hex_color: str,
    metallic: float = 0.0,
    roughness: float = 0.5,
    clearcoat: float = 0.0,
    clearcoat_roughness: float = 0.15,
    emission_hex: str | None = None,
    emission_strength: float = 0.0,
    specular_ior: float = 0.50,
    base_image: bpy.types.Image | None = None,
    emissive_from_base_image: bool = False,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(hex_color)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular_ior
    if clearcoat > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = clearcoat_roughness
    if emission_hex and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = hex_to_linear_rgba(emission_hex)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if base_image is not None:
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = base_image
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
        if emissive_from_base_image and emission_strength > 0.0:
            nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def create_materials():
    spun_gold_img = create_radial_brushed_gold_image(128)
    olive_img = create_brushed_olive_image(128)
    pad_em_img = create_backlit_pad_image("Tex_Pad_Emerald_Subsurface", is_emerald=True, size=96)
    pad_am_img = create_backlit_pad_image("Tex_Pad_Amber_Subsurface", is_emerald=False, size=96)

    return {
        "chassis": make_pbr_material(
            "Mat_Chassis_Olive",
            "#18241d",
            metallic=0.42,
            roughness=0.39,
            clearcoat=0.10,
            specular_ior=0.50,
            base_image=olive_img,
        ),
        "chassis_dark": make_pbr_material(
            "Mat_Chassis_Recess", "#0a110d", metallic=0.25, roughness=0.56
        ),
        "module_bay": make_pbr_material(
            "Mat_Module_Bay", "#111b15", metallic=0.30, roughness=0.45
        ),
        # Internally backlit translucent silicone pads (driven dynamically per-stem in R3F too!)
        "pad_emerald_cap": make_pbr_material(
            "Mat_Pad_Cap_Emerald",
            "#1b4726",
            metallic=0.08,
            roughness=0.34,
            clearcoat=0.28,
            clearcoat_roughness=0.20,
            emission_hex="#4be336",
            emission_strength=0.72,
            base_image=pad_em_img,
            emissive_from_base_image=True,
        ),
        "pad_amber_cap": make_pbr_material(
            "Mat_Pad_Cap_Amber",
            "#473014",
            metallic=0.10,
            roughness=0.34,
            clearcoat=0.28,
            clearcoat_roughness=0.20,
            emission_hex="#f5a433",
            emission_strength=0.68,
            base_image=pad_am_img,
            emissive_from_base_image=True,
        ),
        "brass": make_pbr_material(
            "Mat_Brass_CNC",
            "#d89d46",
            metallic=0.86,
            roughness=0.28,
            specular_ior=0.55,
            base_image=spun_gold_img,
        ),
        "champagne_rim": make_pbr_material(
            "Mat_Champagne_Rim",
            "#d89d46",
            metallic=0.82,
            roughness=0.34,
            specular_ior=0.56,
        ),
        "brass_dark": make_pbr_material(
            "Mat_Brass_Aged", "#7a5422", metallic=0.80, roughness=0.40
        ),
        "vinyl": make_pbr_material(
            "Mat_Vinyl_180g", "#070a08", metallic=0.08, roughness=0.36, clearcoat=0.35, clearcoat_roughness=0.26
        ),
        "vinyl_groove": make_pbr_material(
            "Mat_Vinyl_Groove", "#0f1512", metallic=0.14, roughness=0.30, clearcoat=0.35, clearcoat_roughness=0.24
        ),
        "oled_glass": make_pbr_material(
            "Mat_OLED_Glass", "#020604", metallic=0.0, roughness=0.42, clearcoat=0.0,
            emission_hex="#010201", emission_strength=0.18
        ),
        "led_emerald": make_pbr_material(
            "Mat_LED_Emerald",
            "#64eb46",
            metallic=0.0,
            roughness=0.18,
            emission_hex="#5ef03e",
            emission_strength=4.2,
        ),
        "led_emerald_soft": make_pbr_material(
            "Mat_LED_Emerald_Collar",
            "#5ad83e",
            metallic=0.0,
            roughness=0.22,
            emission_hex="#5ef03e",
            emission_strength=2.7,
        ),
        "led_amber": make_pbr_material(
            "Mat_LED_Amber",
            "#f5ad42",
            metallic=0.0,
            roughness=0.18,
            emission_hex="#ffad36",
            emission_strength=3.9,
        ),
        "rubber": make_pbr_material(
            "Mat_Rubber_Foot", "#080c0a", metallic=0.0, roughness=0.92
        ),
        "knob_grip": make_pbr_material(
            "Mat_Knob_Grip", "#0f1612", metallic=0.22, roughness=0.55
        ),
        "pointer_ivory": make_pbr_material(
            "Mat_Pointer_Ivory",
            "#fff4dc",
            metallic=0.1,
            roughness=0.22,
            emission_hex="#ffe7b8",
            emission_strength=1.2,
        ),
    }


def merge_bmesh(dst: bmesh.types.BMesh, src: bmesh.types.BMesh):
    vert_map = {}
    for v in src.verts:
        vert_map[v] = dst.verts.new(v.co)
    for f in src.faces:
        try:
            nf = dst.faces.new([vert_map[v] for v in f.verts])
            nf.material_index = f.material_index
            nf.smooth = f.smooth
        except ValueError:
            pass


def rounded_rect_points(width: float, depth: float, corner_r: float, corner_segs: int = 5):
    """Generate 2D (x, y) counter-clockwise rounded rectangle outline."""
    r = min(corner_r, width * 0.45, depth * 0.45)
    hx = width * 0.5 - r
    hy = depth * 0.5 - r
    corners = [
        (hx, hy, 0.0),
        (-hx, hy, math.pi * 0.5),
        (-hx, -hy, math.pi),
        (hx, -hy, math.pi * 1.5),
    ]
    pts = []
    for cx, cy, a0 in corners:
        for s in range(corner_segs + 1):
            ang = a0 + (s / corner_segs) * (math.pi * 0.5)
            pts.append((cx + math.cos(ang) * r, cy + math.sin(ang) * r))
    return pts


def add_rounded_prism(
    bm,
    width: float,
    depth: float,
    height: float,
    corner_r: float = 0.010,
    chamfer: float = 0.002,
    corner_segs: int = 5,
    center=(0, 0, 0),
    rot_euler=(0, 0, 0),
    mat_idx: int = 0,
    top_mat_idx: int | None = None,
):
    """True CNC-filleted rounded rectangular prism with smooth curved corners + top/bottom bevel."""
    tmp = bmesh.new()
    ch = min(chamfer, height * 0.35, width * 0.15, depth * 0.15)
    pts_outer = rounded_rect_points(width, depth, corner_r, corner_segs)
    pts_inner = rounded_rect_points(max(0.002, width - 2 * ch), max(0.002, depth - 2 * ch), max(0.001, corner_r - ch), corner_segs)
    hz = height * 0.5

    rings = [
        [tmp.verts.new((x, y, -hz)) for (x, y) in pts_inner],
        [tmp.verts.new((x, y, -hz + ch)) for (x, y) in pts_outer],
        [tmp.verts.new((x, y, hz - ch)) for (x, y) in pts_outer],
        [tmp.verts.new((x, y, hz)) for (x, y) in pts_inner],
    ]
    n = len(pts_outer)
    for r_idx in range(3):
        r0, r1 = rings[r_idx], rings[r_idx + 1]
        for i in range(n):
            ni = (i + 1) % n
            f = tmp.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
            f.material_index = mat_idx
            f.smooth = True

    f_bot = tmp.faces.new(list(reversed(rings[0])))
    f_bot.material_index = mat_idx
    f_bot.smooth = False

    f_top = tmp.faces.new(rings[3])
    f_top.material_index = top_mat_idx if top_mat_idx is not None else mat_idx
    f_top.smooth = False

    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    merge_bmesh(bm, tmp)
    tmp.free()


def add_rounded_frame(
    bm,
    width: float,
    depth: float,
    rail_w: float,
    thickness: float,
    corner_r: float = 0.010,
    corner_segs: int = 5,
    center=(0, 0, 0),
    rot_euler=(0, 0, 0),
    mat_idx: int = 0,
):
    """Continuous CNC-filleted rounded picture-frame border (no sharp boxy corners!)."""
    tmp = bmesh.new()
    pts_out = rounded_rect_points(width, depth, corner_r, corner_segs)
    pts_in = rounded_rect_points(width - 2 * rail_w, depth - 2 * rail_w, max(0.0015, corner_r - rail_w), corner_segs)
    hz = thickness * 0.5
    n = len(pts_out)

    bo = [tmp.verts.new((x, y, -hz)) for (x, y) in pts_out]
    bi = [tmp.verts.new((x, y, -hz)) for (x, y) in pts_in]
    to = [tmp.verts.new((x, y, hz)) for (x, y) in pts_out]
    ti = [tmp.verts.new((x, y, hz)) for (x, y) in pts_in]

    for i in range(n):
        ni = (i + 1) % n
        faces = [
            tmp.faces.new((ti[i], to[i], to[ni], ti[ni])),
            tmp.faces.new((bo[i], bo[ni], to[ni], to[i])),
            tmp.faces.new((bi[ni], bo[ni], bo[i], bi[i])),
            tmp.faces.new((bi[i], ti[i], ti[ni], bi[ni])),
        ]
        for idx_f, f in enumerate(faces):
            f.material_index = mat_idx
            f.smooth = idx_f in (1, 3)

    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    merge_bmesh(bm, tmp)
    tmp.free()


def add_beveled_box_clean(
    bm, size, center=(0, 0, 0), rot_euler=(0, 0, 0), mat_idx=0, bevel_width=0.003, bevel_segs=2
):
    tmp = bmesh.new()
    sx, sy, sz = size
    bmesh.ops.create_cube(tmp, size=1.0, matrix=Matrix.Diagonal((sx, sy, sz, 1.0)))
    if bevel_width > 0.0:
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=bevel_width,
            segments=bevel_segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    for f in tmp.faces:
        f.material_index = mat_idx
        f.smooth = bevel_width > 0.0 and bevel_segs >= 2
    merge_bmesh(bm, tmp)
    tmp.free()


def add_cylinder(
    bm,
    radius1,
    radius2,
    depth,
    segments=48,
    center=(0, 0, 0),
    rot_euler=(0, 0, 0),
    mat_idx=0,
    cap_ends=True,
    smooth=True,
):
    mat = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=radius1,
        radius2=radius2,
        depth=depth,
        matrix=mat,
    )
    verts = ret["verts"]
    faces = list({f for v in verts for f in v.link_faces})
    for f in faces:
        f.material_index = mat_idx
        f.smooth = smooth
    return verts


def add_ring_annulus(bm, r_inner, r_outer, z_bottom, z_top, segments=48, center=(0, 0, 0), rot_euler=(0, 0, 0), mat_idx=0, arc_frac=1.0, start_ang=0.0):
    tmp = bmesh.new()
    closed = arc_frac >= 0.999
    count = segments if closed else segments + 1
    v_bi, v_bo, v_ti, v_to = [], [], [], []
    for i in range(count):
        t = (i / segments) * arc_frac
        a = start_ang + t * math.tau
        ca, sa = math.cos(a), math.sin(a)
        v_bi.append(tmp.verts.new((ca * r_inner, sa * r_inner, z_bottom)))
        v_bo.append(tmp.verts.new((ca * r_outer, sa * r_outer, z_bottom)))
        v_ti.append(tmp.verts.new((ca * r_inner, sa * r_inner, z_top)))
        v_to.append(tmp.verts.new((ca * r_outer, sa * r_outer, z_top)))
    for i in range(segments):
        ni = (i + 1) % segments if closed else i + 1
        faces = [
            tmp.faces.new((v_ti[i], v_to[i], v_to[ni], v_ti[ni])),
            tmp.faces.new((v_bo[i], v_bo[ni], v_to[ni], v_to[i])),
            tmp.faces.new((v_bi[ni], v_bo[ni], v_bo[i], v_bi[i])),
            tmp.faces.new((v_bi[i], v_ti[i], v_ti[ni], v_bi[ni])),
        ]
        for f in faces:
            f.material_index = mat_idx
            f.smooth = True
    if not closed:
        tmp.faces.new((v_bi[0], v_bo[0], v_to[0], v_ti[0])).material_index = mat_idx
        tmp.faces.new((v_ti[-1], v_to[-1], v_bo[-1], v_bi[-1])).material_index = mat_idx
    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    merge_bmesh(bm, tmp)
    tmp.free()


def add_side_wedge_cheek(bm, x_center, thickness, profile_yz, mat_idx=0):
    tmp = bmesh.new()
    hx = thickness * 0.5
    left_verts = [tmp.verts.new((x_center - hx, y, z)) for (y, z) in profile_yz]
    right_verts = [tmp.verts.new((x_center + hx, y, z)) for (y, z) in profile_yz]
    f_left = tmp.faces.new(list(reversed(left_verts)))
    f_right = tmp.faces.new(right_verts)
    f_left.material_index = mat_idx
    f_right.material_index = mat_idx
    n = len(profile_yz)
    for i in range(n):
        ni = (i + 1) % n
        side_f = tmp.faces.new((left_verts[i], left_verts[ni], right_verts[ni], right_verts[i]))
        side_f.material_index = mat_idx
        side_f.smooth = False
    merge_bmesh(bm, tmp)
    tmp.free()


def add_allen_bolt(bm, center=(0, 0, 0), rot_euler=(0, 0, 0), outer_mat=2, socket_mat=3, scale=1.0):
    tmp = bmesh.new()
    add_cylinder(tmp, 0.0058 * scale, 0.0050 * scale, 0.0030 * scale, segments=20, center=(0, 0, 0.0015 * scale), mat_idx=outer_mat)
    add_cylinder(tmp, 0.0026 * scale, 0.0026 * scale, 0.0014 * scale, segments=6, center=(0, 0, 0.0028 * scale), mat_idx=socket_mat, smooth=False)
    xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    merge_bmesh(bm, tmp)
    tmp.free()


def assign_uvs(mesh: bpy.types.Mesh, mode: str = "box", pad_size=(0.112, 0.064)):
    uv_layer = mesh.uv_layers.active or mesh.uv_layers.new(name="UVMap")
    pw, pd = pad_size
    for poly in mesh.polygons:
        n = poly.normal
        for loop_idx in poly.loop_indices:
            v = mesh.vertices[mesh.loops[loop_idx].vertex_index].co
            if mode == "radial":
                r_max = 0.036
                uv_layer.data[loop_idx].uv = (0.5 + (v.x / (2.0 * r_max)), 0.5 + (v.y / (2.0 * r_max)))
            elif mode == "pad":
                u = min(1.0, max(0.0, (v.x / pw) + 0.5))
                vv = min(1.0, max(0.0, (v.y / pd) + 0.5))
                uv_layer.data[loop_idx].uv = (u, vv)
            else:
                if abs(n.z) >= abs(n.x) and abs(n.z) >= abs(n.y):
                    uv_layer.data[loop_idx].uv = (v.x * 2.2 + 0.5, v.y * 2.2 + 0.5)
                elif abs(n.y) >= abs(n.x):
                    uv_layer.data[loop_idx].uv = (v.x * 2.2 + 0.5, v.z * 2.2 + 0.5)
                else:
                    uv_layer.data[loop_idx].uv = (v.y * 2.2 + 0.5, v.z * 2.2 + 0.5)


def finalize_mesh_object(name: str, bm: bmesh.types.BMesh, materials: list, location=(0, 0, 0), collection=None, uv_mode: str | None = "box"):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    for mat in materials:
        mesh.materials.append(mat)

    if uv_mode is not None:
        assign_uvs(mesh, mode=uv_mode)

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    if collection is not None:
        collection.objects.link(obj)
    else:
        bpy.context.scene.collection.objects.link(obj)

    for poly in mesh.polygons:
        if len(poly.vertices) == 4 and poly.area > 0.005:
            poly.use_smooth = False

    return obj


def build_chassis(mats, spec, col):
    bm = bmesh.new()
    # 0=chassis, 1=chassis_dark, 2=brass, 3=brass_dark, 4=champagne_rim, 5=module_bay, 6=led_emerald_soft, 7=led_amber
    mat_list = [
        mats["chassis"],
        mats["chassis_dark"],
        mats["brass"],
        mats["brass_dark"],
        mats["champagne_rim"],
        mats["module_bay"],
        mats["led_emerald_soft"],
        mats["led_amber"],
    ]

    deck_z = spec["overallDimensions"]["deckTopZ"]  # 0.086 m

    # 1. Smoothly Filleted Unibody Base Plinth + Main Body (16mm circular corner radius!)
    add_rounded_prism(bm, 0.682, 0.412, 0.012, corner_r=0.015, chamfer=0.0025, corner_segs=6, center=(0.0, 0.002, 0.034), mat_idx=1)
    add_rounded_prism(bm, 0.700, 0.426, 0.048, corner_r=0.017, chamfer=0.0045, corner_segs=6, center=(0.0, 0.002, 0.062), mat_idx=0)

    # 2. Continuous Unibody Sloped Side Cheeks
    cheek_profile = [
        (-0.204, 0.038),
        (0.256, 0.038),
        (0.256, 0.266),
        (0.232, 0.286),
        (0.084, deck_z + 0.001),
        (-0.204, deck_z + 0.001),
    ]
    for sx in (-1.0, 1.0):
        add_side_wedge_cheek(bm, x_center=sx * 0.343, thickness=0.012, profile_yz=cheek_profile, mat_idx=0)

    # 3. Rounded Warm 18k Gold Perimeter Frame + Waist Bridge Bar
    add_rounded_frame(
        bm, width=0.692, depth=0.294, rail_w=0.0046, thickness=0.0030, corner_r=0.014, corner_segs=6, center=(0.0, -0.062, deck_z + 0.0004), mat_idx=4
    )
    add_beveled_box_clean(bm, (0.692, 0.011, 0.0055), center=(0.0, 0.084, deck_z + 0.0022), mat_idx=0, bevel_width=0.0015, bevel_segs=2)
    add_beveled_box_clean(bm, (0.686, 0.0038, 0.0034), center=(0.0, 0.080, deck_z + 0.0032), mat_idx=4, bevel_width=0.0006, bevel_segs=1)

    # 4. DETAILED FRONT FASCIA PANEL (facing user at y = -0.211, z = 0.061)
    # Continuous lower-front 18k gold inlay lip + recessed front I/O studio bay
    add_beveled_box_clean(bm, (0.668, 0.0038, 0.0030), center=(0.0, -0.2115, 0.040), mat_idx=4, bevel_width=0.0006, bevel_segs=1)
    add_beveled_box_clean(bm, (0.540, 0.006, 0.024), center=(0.0, -0.210, 0.061), mat_idx=1, bevel_width=0.0015, bevel_segs=1)
    add_rounded_frame(
        bm, width=0.544, depth=0.026, rail_w=0.0020, thickness=0.0026, corner_r=0.004, corner_segs=4,
        center=(0.0, -0.2118, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=2
    )
    # Front-left: Power pilot emerald jewel + 4 CNC ventilation slots + Allen bolt
    add_allen_bolt(bm, center=(-0.302, -0.211, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), outer_mat=2, socket_mat=3, scale=0.90)
    add_cylinder(bm, 0.0055, 0.0050, 0.0035, segments=20, center=(-0.242, -0.212, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=2)
    add_cylinder(bm, 0.0030, 0.0028, 0.0042, segments=16, center=(-0.242, -0.2128, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=6)
    for slot_i in range(4):
        sz_off = 0.054 + slot_i * 0.0046
        add_beveled_box_clean(bm, (0.044, 0.0035, 0.0018), center=(-0.195, -0.212, sz_off), mat_idx=3, bevel_width=0.0002, bevel_segs=1)
    # Front-center: Brushed 18k gold nameplate bar + Cue Curve micro-switch
    add_beveled_box_clean(bm, (0.092, 0.0028, 0.011), center=(0.0, -0.2122, 0.061), mat_idx=2, bevel_width=0.0008, bevel_segs=1)
    add_beveled_box_clean(bm, (0.084, 0.0030, 0.007), center=(0.0, -0.2128, 0.061), mat_idx=1, bevel_width=0.0004, bevel_segs=1)
    # Front-right: Studio 1/4" PHONES jack + 1/8" AUX jack + Cue Level mini rotary knob + Allen bolt!
    add_cylinder(bm, 0.0076, 0.0072, 0.0045, segments=6, center=(0.188, -0.2125, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=4, smooth=False)
    add_cylinder(bm, 0.0042, 0.0042, 0.0060, segments=20, center=(0.188, -0.2132, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=1)
    add_cylinder(bm, 0.0052, 0.0050, 0.0042, segments=20, center=(0.216, -0.2125, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=2)
    add_cylinder(bm, 0.0026, 0.0026, 0.0055, segments=16, center=(0.216, -0.2132, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=1)
    # Mini Cue Level front rotary pot
    add_cylinder(bm, 0.0065, 0.0060, 0.0075, segments=24, center=(0.244, -0.2145, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), mat_idx=2)
    add_allen_bolt(bm, center=(0.302, -0.211, 0.061), rot_euler=(math.pi * 0.5, 0.0, 0.0), outer_mat=2, socket_mat=3, scale=0.90)

    # Seam line separating upper turntable/knob deck from front 5-pad performance bay
    add_beveled_box_clean(bm, (0.674, 0.0028, 0.0018), center=(0.0, -0.114, deck_z + 0.0004), mat_idx=1, bevel_width=0.0003, bevel_segs=1)
    add_beveled_box_clean(bm, (0.672, 0.0015, 0.0016), center=(0.0, -0.1125, deck_z + 0.0006), mat_idx=2, bevel_width=0.0002, bevel_segs=1)

    # 5. 6 Rounded Control Module Bays (5mm corner fillet!) + 270-deg Glowing Emerald Collars
    for knob in spec["knobs"]:
        kx, ky, kz = knob["blenderXYZ"]
        lx, ly, _ = knob["ledCenterBlenderXYZ"]
        card_cx = (kx + lx) * 0.5 + 0.004
        add_rounded_prism(bm, 0.144, 0.055, 0.0024, corner_r=0.0055, chamfer=0.0006, corner_segs=4, center=(card_cx, ky, deck_z + 0.0002), mat_idx=5)
        add_rounded_frame(
            bm, width=0.146, depth=0.056, rail_w=0.0016, thickness=0.0015, corner_r=0.0055, corner_segs=4, center=(card_cx, ky, deck_z + 0.0007), mat_idx=3
        )
        add_cylinder(bm, 0.0255, 0.0245, 0.0026, segments=36, center=(kx, ky, deck_z + 0.0004), mat_idx=1)
        add_ring_annulus(
            bm, 0.0216, 0.0244, deck_z + 0.0005, deck_z + 0.0024, segments=32, center=(kx, ky, 0.0), mat_idx=6, arc_frac=0.75, start_ang=-math.pi * 0.25
        )
        add_beveled_box_clean(bm, (0.045, 0.0095, 0.0025), center=(lx, ly, deck_z + 0.0006), mat_idx=1, bevel_width=0.0006, bevel_segs=1)

    # 6. Center Platter Recessed Well + Technics-Style Turntable Deck Details (0.0mm overlap with waist & pads!)
    cx, cy = spec["turntable"]["spindleBlenderXY"]
    platter_well_r = spec["turntable"]["platterRadius"] + 0.008
    add_cylinder(bm, platter_well_r, platter_well_r - 0.002, 0.004, segments=56, center=(cx, cy, deck_z), mat_idx=1)
    add_ring_annulus(bm, platter_well_r - 0.0045, platter_well_r + 0.0005, deck_z - 0.0002, deck_z + 0.0028, segments=56, center=(cx, cy, 0.0), mat_idx=2)

    # 6a. Quartz Strobe Illuminator Prism Tower (7 o'clock of platter)
    add_beveled_box_clean(bm, (0.014, 0.018, 0.011), center=(cx - 0.098, cy - 0.058, deck_z + 0.0055), rot_euler=(0, 0, -0.55), mat_idx=2, bevel_width=0.0014, bevel_segs=2)
    add_beveled_box_clean(bm, (0.004, 0.012, 0.0055), center=(cx - 0.092, cy - 0.054, deck_z + 0.0065), rot_euler=(0, 0, -0.55), mat_idx=6, bevel_width=0.0005, bevel_segs=1)

    # 6b. Recessed 45-RPM Brushed Gold Adapter Puck (10 o'clock of platter)
    add_cylinder(bm, 0.0165, 0.0160, 0.0032, segments=32, center=(cx - 0.096, cy + 0.060, deck_z + 0.0016), mat_idx=2)
    add_ring_annulus(bm, 0.0040, 0.0110, deck_z + 0.0030, deck_z + 0.0046, segments=28, center=(cx - 0.096, cy + 0.060, 0.0), mat_idx=4)

    # 6c. Pop-Up Warm Stylus Target Lamp Cylinder (5 o'clock near vinyl rim)
    add_cylinder(bm, 0.0070, 0.0065, 0.012, segments=24, center=(cx + 0.092, cy - 0.066, deck_z + 0.0060), mat_idx=2)
    add_beveled_box_clean(bm, (0.0042, 0.0065, 0.0048), center=(cx + 0.087, cy - 0.062, deck_z + 0.0090), rot_euler=(0, 0, 0.65), mat_idx=7, bevel_width=0.0005, bevel_segs=1)

    # 7. Precision Pitch Fader Slot + 9 Calibration Ticks
    px, py, _ = spec["pitchFader"]["blenderXYZ"]
    add_rounded_prism(bm, 0.024, 0.088, 0.0036, corner_r=0.003, chamfer=0.0006, corner_segs=3, center=(px, py, deck_z + 0.0003), mat_idx=1)
    add_beveled_box_clean(bm, (0.0055, 0.074, 0.0046), center=(px, py, deck_z + 0.0006), mat_idx=1, bevel_width=0.0004, bevel_segs=1)
    for i in range(-4, 5):
        ty = py + i * 0.0084
        tick_w = 0.0082 if i == 0 else 0.0052
        add_beveled_box_clean(bm, (tick_w, 0.0013, 0.0016), center=(px - 0.018, ty, deck_z + 0.0014), mat_idx=4 if i == 0 else 2, bevel_width=0.0002, bevel_segs=1)

    # 8. 5 Rounded Switch Wells (9.5mm fillet!) for Plush Silicone Performance Pads
    for pad in spec["performancePads"]:
        pdx, pdy, pdz = pad["blenderXYZ"]
        add_rounded_prism(bm, 0.120, 0.072, 0.0055, corner_r=0.0095, chamfer=0.0012, corner_segs=5, center=(pdx, pdy, pdz - 0.0012), mat_idx=1)
        add_rounded_frame(
            bm, width=0.122, depth=0.074, rail_w=0.0020, thickness=0.0018, corner_r=0.0095, corner_segs=5, center=(pdx, pdy, pdz + 0.0005), mat_idx=3
        )

    # 9. Tonearm Gimbal Stepped Plinth + Anti-Skate Dial + Rest Cradle
    tx, ty, tz = spec["turntable"]["tonearmGimbalBlenderXYZ"]
    add_cylinder(bm, 0.032, 0.030, 0.006, segments=48, center=(tx, ty, tz - 0.001), mat_idx=1)
    add_ring_annulus(bm, 0.0285, 0.0328, tz - 0.002, tz + 0.0024, segments=48, center=(tx, ty, 0.0), mat_idx=2)
    add_cylinder(bm, 0.0068, 0.0060, 0.0065, segments=20, center=(tx + 0.025, ty - 0.016, tz + 0.0032), mat_idx=4)
    # Armrest post + curved cradle
    add_cylinder(bm, 0.0032, 0.0028, 0.017, segments=16, center=(tx - 0.010, ty - 0.090, tz + 0.008), mat_idx=2)
    add_beveled_box_clean(bm, (0.010, 0.005, 0.004), center=(tx - 0.010, ty - 0.090, tz + 0.017), mat_idx=4, bevel_width=0.0006, bevel_segs=1)

    # 10. 6 Machined Warm-Gold Allen Bolts on Deck
    deck_bolts = [
        (-0.328, 0.084, deck_z + 0.0042), (0.328, 0.084, deck_z + 0.0042),
        (-0.328, -0.114, deck_z + 0.0008), (0.328, -0.114, deck_z + 0.0008),
        (-0.328, -0.194, deck_z + 0.0008), (0.328, -0.194, deck_z + 0.0008),
    ]
    for bx, by, bz in deck_bolts:
        add_allen_bolt(bm, center=(bx, by, bz), outer_mat=2, socket_mat=3, scale=1.05)

    return finalize_mesh_object("Chassis", bm, mat_list, location=(0, 0, 0), collection=col, uv_mode="box")


def build_brass_feet(mats, col):
    bm = bmesh.new()
    mat_list = [mats["brass"], mats["brass_dark"], mats["rubber"], mats["champagne_rim"]]
    positions = [
        (-0.296, 0.172),
        (0.296, 0.172),
        (-0.296, -0.172),
        (0.296, -0.172),
    ]
    foot_r = 0.036
    flute_count = 32
    for fx, fy in positions:
        add_cylinder(bm, foot_r - 0.002, foot_r - 0.001, 0.003, segments=32, center=(fx, fy, 0.0015), mat_idx=2)
        add_cylinder(bm, foot_r - 0.001, foot_r + 0.0008, 0.003, segments=32, center=(fx, fy, 0.0045), mat_idx=3)
        add_cylinder(bm, foot_r, foot_r, 0.022, segments=36, center=(fx, fy, 0.017), mat_idx=0)
        for k in range(flute_count):
            ang = (k / flute_count) * math.tau
            kx = fx + math.cos(ang) * (foot_r + 0.0004)
            ky = fy + math.sin(ang) * (foot_r + 0.0004)
            add_beveled_box_clean(
                bm,
                (0.0015, 0.0019, 0.020),
                center=(kx, ky, 0.017),
                rot_euler=(0, 0, ang),
                mat_idx=3 if k % 2 == 0 else 1,
                bevel_width=0.0,
                bevel_segs=1,
            )
        add_cylinder(bm, foot_r - 0.003, foot_r - 0.002, 0.005, segments=32, center=(fx, fy, 0.030), mat_idx=1)

    return finalize_mesh_object("Brass_Feet", bm, mat_list, location=(0, 0, 0), collection=col, uv_mode="box")


def build_oled_assembly(mats, spec, col):
    tilt_rad = math.radians(spec["oledDisplay"]["tiltFromVerticalDeg"])
    cx, cy, cz = spec["oledDisplay"]["blenderCenter"]
    disp_w = spec["oledDisplay"]["width"]
    disp_h = spec["oledDisplay"]["height"]
    rot_x = -tilt_rad

    bm_frame = bmesh.new()
    mat_list = [mats["chassis"], mats["chassis_dark"], mats["brass"], mats["brass_dark"], mats["champagne_rim"]]

    outer_w = 0.696
    outer_h = disp_h + 0.048
    shell_depth = 0.044
    normal_back = Vector((0.0, math.cos(tilt_rad), -math.sin(tilt_rad)))
    top_dir = Vector((0.0, math.sin(tilt_rad), math.cos(tilt_rad)))

    # Filleted Rounded Unibody Console Bridge Housing (14mm rounded outer corners!)
    shell_center = Vector((cx, cy, cz)) + normal_back * (shell_depth * 0.5 + 0.003)
    add_rounded_prism(
        bm_frame,
        outer_w,
        outer_h,
        shell_depth,
        corner_r=0.015,
        chamfer=0.005,
        corner_segs=6,
        center=shell_center,
        rot_euler=(math.pi * 0.5 + rot_x, 0.0, 0.0),
        mat_idx=0,
    )
    add_beveled_box_clean(
        bm_frame,
        (outer_w - 0.012, 0.058, 0.136),
        center=(0.0, 0.225, 0.110),
        mat_idx=0,
        bevel_width=0.006,
        bevel_segs=2,
    )

    # Rounded Outer Warm-Gold Frame around Angled OLED Bridge
    add_rounded_frame(
        bm_frame,
        width=outer_w - 0.008,
        depth=outer_h - 0.008,
        rail_w=0.0050,
        thickness=0.0038,
        corner_r=0.013,
        corner_segs=6,
        center=Vector((cx, cy, cz)) + normal_back * 0.001,
        rot_euler=(math.pi * 0.5 + rot_x, 0.0, 0.0),
        mat_idx=4,
    )

    # Rounded Inner Dark Bezel + Fine Warm-Gold Lip around OLED Glass
    add_rounded_prism(
        bm_frame,
        disp_w + 0.016,
        disp_h + 0.014,
        0.007,
        corner_r=0.007,
        chamfer=0.0015,
        corner_segs=5,
        center=Vector((cx, cy, cz)) + normal_back * 0.0032,
        rot_euler=(math.pi * 0.5 + rot_x, 0.0, 0.0),
        mat_idx=1,
    )
    add_rounded_frame(
        bm_frame,
        width=disp_w + 0.007,
        depth=disp_h + 0.007,
        rail_w=0.0022,
        thickness=0.0024,
        corner_r=0.006,
        corner_segs=5,
        center=Vector((cx, cy, cz)) + normal_back * 0.0008,
        rot_euler=(math.pi * 0.5 + rot_x, 0.0, 0.0),
        mat_idx=2,
    )

    bolt_x = outer_w * 0.5 - 0.020
    bolt_h = outer_h * 0.5 - 0.015
    for sx in (-1, 1):
        for sh in (-1, 1):
            bpos = Vector((cx + sx * bolt_x, cy, cz)) + top_dir * (sh * bolt_h) - normal_back * 0.0014
            add_allen_bolt(
                bm_frame,
                center=bpos,
                rot_euler=(math.pi * 0.5 + rot_x, 0.0, 0.0),
                outer_mat=2,
                socket_mat=3,
                scale=1.08,
            )

    oled_frame = finalize_mesh_object("OLED_Frame", bm_frame, mat_list, location=(0, 0, 0), collection=col, uv_mode="box")

    bm_disp = bmesh.new()
    hw = disp_w * 0.5
    hh = disp_h * 0.5
    rot_m = Euler((rot_x, 0.0, 0.0), "XYZ").to_matrix()
    local_corners = [
        rot_m @ Vector((-hw, 0.0, -hh)),
        rot_m @ Vector((hw, 0.0, -hh)),
        rot_m @ Vector((hw, 0.0, hh)),
        rot_m @ Vector((-hw, 0.0, hh)),
    ]
    verts = [bm_disp.verts.new(c) for c in local_corners]
    face = bm_disp.faces.new(verts)
    face.material_index = 0
    face.smooth = False
    uv_layer = bm_disp.loops.layers.uv.new("UVMap")
    for loop, uv in zip(face.loops, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]):
        loop[uv_layer].uv = uv

    oled_display = finalize_mesh_object(
        "OLED_Display", bm_disp, [mats["oled_glass"]], location=(cx, cy, cz), collection=col, uv_mode=None
    )
    return oled_frame, oled_display


def build_turntable_assembly(mats, spec, col):
    cx, cy = spec["turntable"]["spindleBlenderXY"]
    platter_r = spec["turntable"]["platterRadius"]
    vinyl_r = spec["turntable"]["vinylRadius"]
    weight_r = spec["turntable"]["centerWeightRadius"]
    deck_z = spec["overallDimensions"]["deckTopZ"]

    # 1. Platter — Multi-bevel 18k Gold Lip + Angled Dark Strobe Skirt + Gold Inner Mat Collar
    bm_platter = bmesh.new()
    add_cylinder(bm_platter, platter_r + 0.0048, platter_r + 0.0016, 0.0055, segments=64, center=(0, 0, 0.0028), mat_idx=0)
    add_cylinder(bm_platter, platter_r + 0.0016, platter_r - 0.0075, 0.0105, segments=64, center=(0, 0, 0.0102), mat_idx=1)
    add_ring_annulus(bm_platter, vinyl_r - 0.001, platter_r - 0.0068, 0.0142, 0.0162, segments=64, mat_idx=3)
    platter = finalize_mesh_object(
        "Platter",
        bm_platter,
        [mats["brass"], mats["chassis_dark"], mats["brass_dark"], mats["champagne_rim"]],
        location=(cx, cy, deck_z + 0.0015),
        collection=col,
        uv_mode="box",
    )

    # 2. Strobe_LED_Ring — 2 staggered concentric rows of 64 quartz strobe dots
    bm_strobe = bmesh.new()
    rows = [
        (platter_r - 0.0005, 0.0080, 0.0015, 0.0),
        (platter_r - 0.0040, 0.0120, 0.0016, 0.5),
    ]
    dot_count = 64
    for row_r, row_z, dot_r, phase in rows:
        for i in range(dot_count):
            ang = ((i + phase) / dot_count) * math.tau
            dx = math.cos(ang) * row_r
            dy = math.sin(ang) * row_r
            add_cylinder(
                bm_strobe,
                dot_r,
                dot_r * 0.88,
                0.0018,
                segments=6,
                center=(dx, dy, row_z),
                rot_euler=(0.0, math.pi * 0.36, ang),
                mat_idx=0,
            )
    strobe = finalize_mesh_object(
        "Strobe_LED_Ring", bm_strobe, [mats["led_emerald"]], location=(cx, cy, deck_z + 0.0015), collection=col, uv_mode=None
    )

    # 3. Vinyl_Record — Deep Obsidian 180g LP with 12 micro-groove bands + Gold Center Label Ring
    bm_vinyl = bmesh.new()
    add_cylinder(bm_vinyl, vinyl_r, vinyl_r, 0.0034, segments=64, center=(0, 0, 0.0017), mat_idx=0)
    for g in range(12):
        r_outer = 0.033 + g * 0.0043
        r_inner = r_outer - 0.0015
        segs = 56
        z_base = 0.00342
        z_top = 0.00378
        ring_in, ring_out = [], []
        for s in range(segs):
            a = (s / segs) * math.tau
            ca, sa = math.cos(a), math.sin(a)
            ring_in.append(bm_vinyl.verts.new((ca * r_inner, sa * r_inner, z_top)))
            ring_out.append(bm_vinyl.verts.new((ca * r_outer, sa * r_outer, z_base)))
        for s in range(segs):
            ns = (s + 1) % segs
            f = bm_vinyl.faces.new((ring_in[s], ring_out[s], ring_out[ns], ring_in[ns]))
            f.material_index = 1 if g % 2 == 0 else 0
            f.smooth = True

    add_ring_annulus(bm_vinyl, 0.0325, 0.0352, 0.0034, 0.0039, segments=48, mat_idx=2)
    add_beveled_box_clean(bm_vinyl, (0.013, 0.0018, 0.0008), center=(0.041, 0.0, 0.0037), mat_idx=2, bevel_width=0.0002, bevel_segs=1)
    vinyl = finalize_mesh_object(
        "Vinyl_Record",
        bm_vinyl,
        [mats["vinyl"], mats["vinyl_groove"], mats["brass"]],
        location=(cx, cy, deck_z + 0.0165),
        collection=col,
        uv_mode=None,
    )

    # 4. Center_Weight — Lathe-turned Spun 18k Gold Stabilizer Puck + Spindle Pin
    bm_weight = bmesh.new()
    add_cylinder(bm_weight, weight_r, weight_r - 0.0012, 0.0070, segments=64, center=(0, 0, 0.0035), mat_idx=0)
    add_ring_annulus(bm_weight, weight_r - 0.0035, weight_r - 0.0010, 0.0068, 0.0082, segments=64, mat_idx=2)
    add_cylinder(bm_weight, weight_r - 0.0035, weight_r - 0.0075, 0.0028, segments=64, center=(0, 0, 0.0085), mat_idx=0)
    add_cylinder(bm_weight, 0.0062, 0.0062, 0.0030, segments=28, center=(0, 0, 0.0105), mat_idx=1)
    add_cylinder(bm_weight, 0.0038, 0.0032, 0.014, segments=28, center=(0, 0, 0.0170), mat_idx=2)
    weight = finalize_mesh_object(
        "Center_Weight",
        bm_weight,
        [mats["brass"], mats["brass_dark"], mats["champagne_rim"]],
        location=(cx, cy, deck_z + 0.0198),
        collection=col,
        uv_mode="radial",
    )

    # 5. Tonearm — Gimbal + Cue Lever + Graduated Counterweight + S-Arm + Slotted Headshell + Diamond Stylus Tip
    tx, ty, tz = spec["turntable"]["tonearmGimbalBlenderXYZ"]
    bm_arm = bmesh.new()
    # 0=brass, 1=brass_dark, 2=chassis_dark, 3=champagne_rim, 4=led_emerald
    add_cylinder(bm_arm, 0.0165, 0.0145, 0.022, segments=36, center=(0, 0, 0.011), mat_idx=0)
    add_ring_annulus(bm_arm, 0.0155, 0.0202, 0.019, 0.024, segments=36, mat_idx=3)
    add_cylinder(bm_arm, 0.0135, 0.0135, 0.018, segments=32, center=(0, 0, 0.028), rot_euler=(0.0, math.pi * 0.5, 0.0), mat_idx=3)
    add_cylinder(bm_arm, 0.009, 0.009, 0.022, segments=24, center=(0, 0, 0.028), rot_euler=(0.0, math.pi * 0.5, 0.0), mat_idx=1)

    # Cueing lever + rear counterweight with tracking-force dial ring
    add_cylinder(bm_arm, 0.0014, 0.0014, 0.022, segments=12, center=(0.017, -0.012, 0.019), rot_euler=(0.35, 0.45, -0.4), mat_idx=3)
    add_cylinder(bm_arm, 0.0040, 0.0040, 0.042, segments=20, center=(0.004, 0.022, 0.028), rot_euler=(math.pi * 0.5, 0.0, -0.10), mat_idx=1)
    add_cylinder(bm_arm, 0.0142, 0.0142, 0.022, segments=36, center=(0.006, 0.036, 0.028), rot_euler=(math.pi * 0.5, 0.0, -0.10), mat_idx=0)
    add_cylinder(bm_arm, 0.0150, 0.0150, 0.0042, segments=36, center=(0.005, 0.026, 0.028), rot_euler=(math.pi * 0.5, 0.0, -0.10), mat_idx=3)

    pts = [
        Vector((0.000, 0.000, 0.028)),
        Vector((0.004, -0.018, 0.0275)),
        Vector((0.006, -0.038, 0.0265)),
        Vector((0.005, -0.058, 0.025)),
        Vector((0.000, -0.078, 0.0235)),
        Vector((-0.007, -0.097, 0.0218)),
        Vector((-0.014, -0.114, 0.0205)),
    ]
    for i in range(len(pts) - 1):
        p0, p1 = pts[i], pts[i + 1]
        seg = p1 - p0
        mid = (p0 + p1) * 0.5
        quat = Vector((0, 0, 1)).rotation_difference(seg.normalized())
        add_cylinder(bm_arm, 0.0041, 0.0037, seg.length + 0.0024, segments=20, center=mid, rot_euler=quat.to_euler(), mat_idx=0)

    # SME locking collar + Slotted Warm-Gold Headshell + Cartridge + Glowing Stylus Tip
    add_cylinder(bm_arm, 0.0054, 0.0052, 0.0065, segments=20, center=(-0.015, -0.116, 0.0205), rot_euler=(math.pi * 0.5, 0.0, -0.36), mat_idx=3)
    add_rounded_prism(
        bm_arm, 0.016, 0.032, 0.0068, corner_r=0.003, chamfer=0.001, corner_segs=4,
        center=(-0.021, -0.127, 0.0205), rot_euler=(0.0, 0.0, -0.36), mat_idx=0
    )
    add_beveled_box_clean(
        bm_arm, (0.0022, 0.016, 0.002), center=(-0.024, -0.126, 0.0238), rot_euler=(0.0, 0.0, -0.36), mat_idx=1, bevel_width=0.0003, bevel_segs=1
    )
    add_beveled_box_clean(
        bm_arm, (0.0022, 0.016, 0.002), center=(-0.018, -0.128, 0.0238), rot_euler=(0.0, 0.0, -0.36), mat_idx=1, bevel_width=0.0003, bevel_segs=1
    )
    add_beveled_box_clean(
        bm_arm, (0.011, 0.020, 0.0075), center=(-0.021, -0.127, 0.0145), rot_euler=(0.0, 0.0, -0.36), mat_idx=2, bevel_width=0.0008, bevel_segs=1
    )
    add_cylinder(bm_arm, 0.0018, 0.0010, 0.0035, segments=12, center=(-0.024, -0.135, 0.0115), mat_idx=4)
    add_beveled_box_clean(
        bm_arm, (0.014, 0.0025, 0.0025), center=(-0.009, -0.122, 0.022), rot_euler=(0.0, 0.0, -0.22), mat_idx=3, bevel_width=0.0004, bevel_segs=1
    )

    tonearm = finalize_mesh_object(
        "Tonearm",
        bm_arm,
        [mats["brass"], mats["brass_dark"], mats["chassis_dark"], mats["champagne_rim"], mats["led_emerald"]],
        location=(tx, ty, tz),
        collection=col,
        uv_mode="box",
    )
    return platter, strobe, vinyl, weight, tonearm


def build_rotary_encoders(mats, spec, col):
    knobs = []
    for k in spec["knobs"]:
        name = k["nodeName"]
        kx, ky, kz = k["blenderXYZ"]
        bm = bmesh.new()
        # 0=knob_grip (dark matte), 1=brass (spun warm gold), 2=brass_dark, 3=pointer_ivory, 4=champagne_rim
        add_cylinder(bm, 0.0210, 0.0186, 0.0195, segments=36, center=(0, 0, 0.0098), mat_idx=0)
        for r in range(22):
            ang = (r / 22.0) * math.tau
            add_beveled_box_clean(
                bm,
                (0.0012, 0.0016, 0.0165),
                center=(math.cos(ang) * 0.0196, math.sin(ang) * 0.0196, 0.0095),
                rot_euler=(0, 0, ang),
                mat_idx=0,
                bevel_width=0.0,
                bevel_segs=1,
            )
        # Warm Spun-Gold Top Cap + Subtle Chamfer Lip + Crisp Pointer Notch
        add_cylinder(bm, 0.0185, 0.0176, 0.0046, segments=40, center=(0, 0, 0.0218), mat_idx=1)
        add_ring_annulus(bm, 0.0168, 0.0183, 0.0234, 0.0244, segments=40, mat_idx=4)
        add_beveled_box_clean(bm, (0.0024, 0.0112, 0.0020), center=(0.0, -0.0086, 0.0244), mat_idx=3, bevel_width=0.0003, bevel_segs=1)

        obj = finalize_mesh_object(
            name,
            bm,
            [mats["knob_grip"], mats["brass"], mats["brass_dark"], mats["pointer_ivory"], mats["champagne_rim"]],
            location=(kx, ky, kz),
            collection=col,
            uv_mode="radial",
        )
        knobs.append(obj)
    return knobs


def build_pitch_fader(mats, spec, col):
    px, py, pz = spec["pitchFader"]["blenderXYZ"]
    bm = bmesh.new()
    add_beveled_box_clean(bm, (0.0038, 0.006, 0.008), center=(0, 0, 0.0), mat_idx=2, bevel_width=0.0004, bevel_segs=1)
    add_rounded_prism(bm, 0.023, 0.015, 0.0108, corner_r=0.003, chamfer=0.0015, corner_segs=4, center=(0, 0, 0.0072), mat_idx=0)
    add_beveled_box_clean(bm, (0.0232, 0.0024, 0.0022), center=(0, 0, 0.0125), mat_idx=1, bevel_width=0.0002, bevel_segs=1)
    return finalize_mesh_object(
        "Pitch_Fader",
        bm,
        [mats["brass"], mats["chassis_dark"], mats["brass_dark"], mats["champagne_rim"]],
        location=(px, py, pz),
        collection=col,
        uv_mode="box",
    )


def build_performance_pads(mats, spec, col):
    """Smoothly filleted (8.5mm corner radius) subsurface-backlit silicone MPC pads."""
    pads = []
    for p in spec["performancePads"]:
        name = p["nodeName"]
        px, py, pz = p["blenderXYZ"]
        is_emerald = p["accent"] == "emerald"
        led_mat = mats["led_emerald"] if is_emerald else mats["led_amber"]
        cap_mat = mats["pad_emerald_cap"] if is_emerald else mats["pad_amber_cap"]
        rim_mat = mats["led_emerald_soft"] if is_emerald else mats["champagne_rim"]

        bm = bmesh.new()
        # 0=cap_mat (subsurface backlit!), 1=led_mat (neon skirt!), 2=rim_mat (top rounded border!)
        add_rounded_prism(bm, 0.116, 0.068, 0.0072, corner_r=0.0088, chamfer=0.0018, corner_segs=5, center=(0, 0, 0.0036), mat_idx=1)
        add_rounded_prism(bm, 0.111, 0.063, 0.0112, corner_r=0.0082, chamfer=0.0024, corner_segs=5, center=(0, 0, 0.0104), mat_idx=0)
        add_rounded_frame(
            bm, width=0.107, depth=0.059, rail_w=0.0018, thickness=0.0012, corner_r=0.0076, corner_segs=5, center=(0, 0, 0.0160), mat_idx=2
        )

        obj = finalize_mesh_object(
            name, bm, [cap_mat, led_mat, rim_mat], location=(px, py, pz), collection=col, uv_mode="pad"
        )
        pads.append(obj)
    return pads


def add_validation_area_light(collection, name, position, target, power_watts, size_m, color_hex):
    data = bpy.data.lights.new(name=name, type="AREA")
    data.energy = power_watts
    data.shape = "DISK"
    data.size = size_m
    data.color = hex_to_linear_rgba(color_hex)[:3]
    light = bpy.data.objects.new(name, data)
    collection.objects.link(light)
    light.location = Vector(position)
    light.rotation_euler = (Vector(target) - light.location).to_track_quat("-Z", "Y").to_euler()
    return light


def setup_validation_render(spec, args):
    """Add a studio stage and camera for a repeatable, full-relief material check."""
    cfg = spec.get("validationRender", {})
    scene = bpy.context.scene
    stage = ensure_collection("Validation_Stage")

    ground_z = float(cfg.get("groundZ", -0.004))
    ground_size = float(cfg.get("groundSize", 20.0))
    half = ground_size * 0.5
    ground_mesh = bpy.data.meshes.new("Validation_Ground_Mesh")
    ground_mesh.from_pydata(
        [(-half, -half, ground_z), (half, -half, ground_z), (half, half, ground_z), (-half, half, ground_z)],
        [],
        [(0, 1, 2, 3)],
    )
    ground_mesh.update()
    ground = bpy.data.objects.new("Validation_Ground", ground_mesh)
    stage.objects.link(ground)
    ground_mat = bpy.data.materials.new("Validation_Matte_Olive_Backdrop")
    ground_mat.diffuse_color = hex_to_linear_rgba(cfg.get("groundColor", "#0b100d"))
    ground_mat.use_nodes = True
    ground_bsdf = ground_mat.node_tree.nodes.get("Principled BSDF")
    ground_bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(cfg.get("groundColor", "#0b100d"))
    ground_bsdf.inputs["Roughness"].default_value = 0.88
    ground.data.materials.append(ground_mat)

    camera_cfg = cfg.get("camera", {})
    camera_data = bpy.data.cameras.new("Validation_Orthographic_Camera")
    camera = bpy.data.objects.new("Validation_Orthographic_Camera", camera_data)
    stage.objects.link(camera)
    camera.location = Vector(camera_cfg.get("position", [0.66, -1.68, 1.20]))
    target = Vector(camera_cfg.get("target", [0.0, 0.025, 0.135]))
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera_data.type = camera_cfg.get("type", "ORTHO")
    camera_data.ortho_scale = float(camera_cfg.get("orthoScale", 1.06))
    camera_data.lens = float(camera_cfg.get("lensMm", 50.0))
    camera_data.clip_start = 0.01
    camera_data.clip_end = 100.0
    scene.camera = camera

    for light_cfg in cfg.get("lights", []):
        add_validation_area_light(
            stage,
            light_cfg["name"],
            light_cfg["position"],
            light_cfg["target"],
            float(light_cfg["powerWatts"]),
            float(light_cfg["sizeMeters"]),
            light_cfg["color"],
        )

    world = bpy.data.worlds.new("StrudelAI_Validation_World") if scene.world is None else scene.world
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value = hex_to_linear_rgba(cfg.get("worldColor", "#152019"))
    background.inputs["Strength"].default_value = float(cfg.get("worldStrength", 0.30))

    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    return scene


def render_validation_preview(spec, args):
    if not args.render_preview and not args.draft_preview:
        return

    scene = setup_validation_render(spec, args)
    if args.draft_preview:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        scene.render.resolution_x = max(480, args.width // 2)
        scene.render.resolution_y = max(270, args.height // 2)
        if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = 48
        draft_path = os.path.abspath(args.draft_preview)
        os.makedirs(os.path.dirname(draft_path), exist_ok=True)
        scene.render.filepath = draft_path
        print(f"[validation] Rendering EEVEE blockout: {draft_path}")
        bpy.ops.render.render(write_still=True)

    if args.render_preview:
        scene.render.engine = args.engine
        scene.render.resolution_x = args.width
        scene.render.resolution_y = args.height
        if args.engine == "CYCLES":
            scene.cycles.samples = args.samples
            scene.cycles.use_denoising = True
        elif hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = args.samples
        preview_path = os.path.abspath(args.render_preview)
        os.makedirs(os.path.dirname(preview_path), exist_ok=True)
        scene.render.filepath = preview_path
        print(f"[validation] Rendering {args.engine} preview: {preview_path}")
        bpy.ops.render.render(write_still=True)


def main():
    args = parse_build_args()
    with open(SPEC_PATH, "r", encoding="utf-8") as fh:
        spec = json.load(fh)

    clear_scene()
    mats = create_materials()

    root_col = ensure_collection("StrudelAI_Workstation")
    turntable_col = ensure_collection("Turntable", root_col)
    encoders_col = ensure_collection("Rotary_Encoders", root_col)
    pads_col = ensure_collection("Performance_Pads", root_col)

    build_chassis(mats, spec, root_col)
    build_brass_feet(mats, root_col)
    build_oled_assembly(mats, spec, root_col)
    build_turntable_assembly(mats, spec, turntable_col)
    build_rotary_encoders(mats, spec, encoders_col)
    build_pitch_fader(mats, spec, root_col)
    build_performance_pads(mats, spec, pads_col)

    # Render before export so materials, silhouette, proportions, relief and shadows
    # can be inspected from the same Blender scene that produces the browser model.
    render_validation_preview(spec, args)

    if args.render_only:
        print("[validation] Render-only requested; the browser GLB was not changed.")
        return

    present_names = {obj.name for obj in bpy.data.objects}
    missing = [name for name in spec["requiredGltfNodes"] if name not in present_names]
    if missing:
        raise RuntimeError(f"Missing required GLB objects: {missing}")

    output_glb = os.path.abspath(args.output_glb)
    os.makedirs(os.path.dirname(output_glb), exist_ok=True)

    # Render helpers stay out of the browser asset; only the contract nodes export.
    bpy.ops.object.select_all(action="DESELECT")
    model_objects = [bpy.data.objects[name] for name in spec["requiredGltfNodes"]]
    for obj in model_objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = bpy.data.objects["Chassis"]

    bpy.ops.export_scene.gltf(
        filepath=output_glb,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_extras=True,
        use_selection=True,
    )

    size_kb = os.path.getsize(output_glb) / 1024.0
    print(f"[StrudelAI v4 Blender Export] Wrote {output_glb} ({size_kb:.1f} KB, {len(model_objects)} contract nodes)")


if __name__ == "__main__":
    main()
