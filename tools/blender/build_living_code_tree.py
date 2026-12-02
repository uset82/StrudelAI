"""Deterministic Blender 4.5 generator for VibeCoder's 3D Living Code botanical tree.

Reads physical dimensions from docs/design/code-3d/living-code-dimensions.json,
bakes packed procedural PBR bark/moss/leaf-vein PNG textures (img.pack()), builds
13 independently named, pivot-centered organic mesh nodes, and exports an uncompressed
Y-up glTF 2.0 binary (< 1 MB, zero Worker-dependent compression extensions) to:
    public/models/code/living_code_tree.glb

Usage (Windows):
    "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" --background --python tools/blender/build_living_code_tree.py
"""

import json
import math
import random
import struct
import tempfile
import zlib
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, Matrix
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SPEC_PATH = ROOT / "docs/design/code-3d/living-code-dimensions.json"
SPEC = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
DEST = ROOT / "public/models/code/living_code_tree.glb"
DEST.parent.mkdir(parents=True, exist_ok=True)
TAU = 2.0 * math.pi


def write_png(path: Path, rgb: np.ndarray) -> None:
    height, width = rgb.shape[:2]

    def chunk(kind: bytes, payload: bytes) -> bytes:
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    scanlines = b"".join(b"\x00" + row.tobytes() for row in rgb)
    data = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(scanlines, 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(data)


def load_packed_image(path: Path, name: str, colorspace: str = "sRGB") -> bpy.types.Image:
    img = bpy.data.images.load(str(path))
    img.name = name
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def bake_procedural_textures(tmp_dir: Path) -> dict[str, bpy.types.Image]:
    n = int(SPEC["textureSize"])
    rng = np.random.default_rng(int(SPEC["seed"]))

    # 1. Lush backlit chlorophyll leaf albedo + veined normal relief
    v, u = np.mgrid[-1.0:1.0:complex(n), 0.0:1.0:complex(n)]
    t = np.abs(v)
    vein = np.zeros_like(t)
    mesh = np.zeros_like(t)
    for idx, origin in enumerate(np.linspace(-0.14, 0.94, 9)):
        base = origin + np.where(v > 0, 0.015, 0.0) + 0.008 * math.sin(idx * 2.1)
        span = 0.16 + 0.03 * np.sin(idx + v)
        mid = base + span * (0.52 * t + 0.48 * t * t)
        vein = np.maximum(vein, np.exp(-((u - mid) / (0.0064 - 0.0028 * t)) ** 2) * (1.0 - t * 0.56))
        for junc in (0.30, 0.55, 0.74):
            f = np.maximum(0.0, t - junc)
            child = mid + f * 0.125 + 0.011 * np.sin(f * 6.5)
            mesh = np.maximum(mesh, np.exp(-((u - child) / 0.0032) ** 2) * (t > junc) * (1.0 - t * 0.50))

    midrib = np.exp(-(v / (0.040 - u * 0.022)) ** 2)
    border = np.exp(-((t - 0.985) / 0.022) ** 2)
    cell = (np.sin(u * 138.0 + t * 21.0) * np.sin(t * 98.0 - u * 35.0) + 1.0) * 0.5
    var = 0.44 + 0.24 * np.sin(u * 16.0 + v * 5.0) + 0.14 * np.sin(u * 9.0 - v * 15.0) + 0.08 * cell
    light = np.clip(0.14 + var * 0.28 + vein * 0.36 + midrib * 0.68 + mesh * 0.14 + border * 0.16, 0.0, 1.0)

    # Rich emerald-forest base rising to luminous chartreuse-chlorophyll veins
    dark_leaf = np.array([18.0, 52.0, 10.0])
    mid_leaf = np.array([76.0, 146.0, 26.0])
    hi_leaf = np.array([196.0, 236.0, 86.0])
    t_lo = np.clip(light * 1.5, 0.0, 1.0)[..., None]
    t_hi = np.clip((light - 0.55) / 0.45, 0.0, 1.0)[..., None]
    leaf_rgb = (dark_leaf * (1.0 - t_lo) + mid_leaf * t_lo) * (1.0 - t_hi) + hi_leaf * t_hi
    leaf_rgb += rng.normal(0.0, 1.2, (n, n, 1))

    leaf_relief = midrib * 0.65 + vein * 0.48 + mesh * 0.18 + cell * 0.03
    dv, du = np.gradient(leaf_relief)
    leaf_nrm = np.dstack((-du * 1.50, dv * 0.92, np.ones_like(u)))
    leaf_nrm /= np.linalg.norm(leaf_nrm, axis=2)[..., None]

    # 2. Deep gnarled walnut-olive bark with warm golden-umber crevices
    y_b, x_b = np.mgrid[0.0:1.0:complex(n), 0.0:1.0:complex(n)]
    warp = 0.042 * np.sin(y_b * TAU * 3.0 + np.sin(x_b * TAU * 4.0))
    ridge1 = 0.5 + 0.5 * np.sin((x_b + warp) * TAU * 15.0 + 0.7 * np.sin(y_b * TAU * 5.0))
    ridge2 = 0.5 + 0.5 * np.sin((x_b - warp * 0.7) * TAU * 31.0 + 1.3 * np.cos(y_b * TAU * 8.0))
    grain = 0.5 + 0.5 * np.sin(x_b * TAU * 62.0 + y_b * TAU * 6.0)
    bark_h = np.clip(0.55 * ridge1 + 0.30 * ridge2 + 0.15 * grain, 0.0, 1.0)
    bark_dark = np.array([26.0, 22.0, 13.0])
    bark_hi = np.array([98.0, 74.0, 38.0])
    bark_rgb = bark_dark + (bark_hi - bark_dark) * bark_h[..., None] + rng.normal(0.0, 1.5, (n, n, 1))
    dy_b, dx_b = np.gradient(bark_h)
    bark_nrm = np.dstack((-dx_b * 2.0, -dy_b * 0.95, np.ones_like(x_b)))
    bark_nrm /= np.linalg.norm(bark_nrm, axis=2)[..., None]

    # 3. Velvety deep-emerald cushion moss + dark subsoil cliff base
    v_m, u_m = np.mgrid[0.0:1.0:complex(n), 0.0:1.0:complex(n)]
    tuft = (
        0.45 * (0.5 + 0.5 * np.sin(u_m * TAU * 18.0 + np.sin(v_m * TAU * 9.0)))
        + 0.35 * (0.5 + 0.5 * np.cos(v_m * TAU * 22.0 - u_m * TAU * 11.0))
        + 0.20 * (0.5 + 0.5 * np.sin((u_m + v_m) * TAU * 41.0))
    )
    moss_mask = np.clip((v_m - 0.38) / 0.22 + (tuft - 0.5) * 0.24, 0.0, 1.0)
    loam = np.array([18.0, 20.0, 14.0]) + tuft[..., None] * np.array([22.0, 20.0, 14.0])
    moss = np.array([24.0, 52.0, 14.0]) + tuft[..., None] * np.array([76.0, 128.0, 28.0])
    moss_rgb = loam * (1.0 - moss_mask[..., None]) + moss * moss_mask[..., None] + rng.normal(0.0, 1.4, (n, n, 1))

    textures: dict[str, bpy.types.Image] = {}
    specs = [
        ("Leaf_Veins", leaf_rgb, "sRGB"),
        ("Leaf_Relief", (leaf_nrm * 0.5 + 0.5) * 255.0, "Non-Color"),
        ("Bark_Albedo", bark_rgb, "sRGB"),
        ("Bark_Normal", (bark_nrm * 0.5 + 0.5) * 255.0, "Non-Color"),
        ("Moss_Subsoil", moss_rgb, "sRGB"),
    ]
    for name, arr, cs in specs:
        p = tmp_dir / f"{name}.png"
        write_png(p, np.uint8(np.clip(arr, 0, 255)))
        textures[name] = load_packed_image(p, name, cs)
    return textures


def make_material(
    name: str,
    base_color: tuple[float, float, float],
    roughness: float,
    metallic: float = 0.0,
    emission: tuple[float, float, float] = (0.0, 0.0, 0.0),
    emission_strength: float = 0.0,
    albedo_img: bpy.types.Image | None = None,
    normal_img: bpy.types.Image | None = None,
    normal_strength: float = 0.85,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    mat.diffuse_color = (*base_color, 1.0)
    tree = mat.node_tree
    bsdf = tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    if albedo_img is not None:
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = albedo_img
        if base_color != (1.0, 1.0, 1.0):
            mix = tree.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 0.45
            mix.inputs["B"].default_value = (*base_color, 1.0)
            tree.links.new(tex.outputs["Color"], mix.inputs["A"])
            tree.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    if normal_img is not None:
        ntex = tree.nodes.new("ShaderNodeTexImage")
        ntex.image = normal_img
        nmap = tree.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        tree.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        tree.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def create_mesh_object(name: str, bm: bmesh.types.BMesh, mat: bpy.types.Material, origin: Vector | None = None) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if origin is not None:
        for v in mesh.vertices:
            v.co -= origin
        obj.location = origin
    return obj


def add_tapered_tube(
    bm: bmesh.types.BMesh,
    uv_layer,
    points: list[Vector],
    radii: list[float],
    sides: int = 8,
    cap_start: bool = True,
    cap_end: bool = True,
    twist: float = 0.0,
) -> None:
    rings = []
    n_pts = len(points)
    prev_up = Vector((0.0, 0.0, 1.0))

    for i, (pt, rad) in enumerate(zip(points, radii)):
        if i == 0:
            tangent = (points[1] - points[0]).normalized()
        elif i == n_pts - 1:
            tangent = (points[-1] - points[-2]).normalized()
        else:
            tangent = (points[i + 1] - points[i - 1]).normalized()

        ref = Vector((1.0, 0.0, 0.0)) if abs(tangent.dot(prev_up)) > 0.92 else prev_up
        side = tangent.cross(ref).normalized()
        up = side.cross(tangent).normalized()
        prev_up = up

        ring = []
        v_coord = i / max(1, n_pts - 1)
        for s in range(sides):
            ang = s * TAU / sides + twist * v_coord
            radial = side * math.cos(ang) + up * math.sin(ang)
            flute = 1.0 + (0.09 * math.sin(ang * 5.0 + v_coord * 4.5) if i < n_pts // 2 else 0.0)
            v = bm.verts.new(pt + radial * (rad * flute))
            ring.append((v, s / sides, v_coord))
        rings.append(ring)

    for i in range(n_pts - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(sides):
            s_next = (s + 1) % sides
            v00, u0, y0 = r0[s]
            v01, u1, _ = r0[s_next]
            v11, _, y1 = r1[s_next]
            v10, _, _ = r1[s]
            u_hi = 1.0 if s_next == 0 else u1
            try:
                face = bm.faces.new((v00, v01, v11, v10))
                for loop, uv in zip(face.loops, ((u0, y0), (u_hi, y0), (u_hi, y1), (u0, y1))):
                    loop[uv_layer].uv = uv
            except ValueError:
                pass

    if cap_start and len(rings[0]) >= 3:
        center = bm.verts.new(points[0])
        for s in range(sides):
            s_next = (s + 1) % sides
            try:
                f = bm.faces.new((rings[0][s_next][0], rings[0][s][0], center))
                for loop in f.loops:
                    loop[uv_layer].uv = (0.5, 0.0)
            except ValueError:
                pass

    if cap_end and len(rings[-1]) >= 3:
        center = bm.verts.new(points[-1])
        for s in range(sides):
            s_next = (s + 1) % sides
            try:
                f = bm.faces.new((rings[-1][s][0], rings[-1][s_next][0], center))
                for loop in f.loops:
                    loop[uv_layer].uv = (0.5, 1.0)
            except ValueError:
                pass


def cubic_bezier(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
    mt = 1.0 - t
    return (mt ** 3) * p0 + 3.0 * (mt ** 2) * t * p1 + 3.0 * mt * (t ** 2) * p2 + (t ** 3) * p3


def add_curved_leaf(
    bm: bmesh.types.BMesh,
    uv_layer,
    pos: Vector,
    direction: Vector,
    up_hint: Vector,
    length: float,
    width_ratio: float = 0.38,
    curl: float = 0.16,
) -> None:
    fwd = direction.normalized()
    if abs(fwd.dot(up_hint)) > 0.94:
        up_hint = Vector((1.0, 0.0, 0.0))
    right = fwd.cross(up_hint).normalized()
    up = right.cross(fwd).normalized()

    # Lean 4x2 organic cupped blade (16 tris per leaf -> dense 240-leaf canopy under 1 MB)
    rows, cols = 4, 2
    grid = []
    for i in range(rows + 1):
        u = i / rows
        wf = max(0.025, math.sin(math.pi * u) ** 0.68) * (1.15 - 0.30 * u)
        row_verts = []
        for j in range(cols + 1):
            v = (j / cols) * 2.0 - 1.0
            local_x = u * length
            local_y = v * length * width_ratio * wf
            local_z = (
                length * (0.15 * math.sin(math.pi * u) - curl * u * u)
                + length * width_ratio * wf * (0.14 * abs(v) - 0.04)
            )
            world = pos + fwd * local_x + right * local_y + up * local_z
            row_verts.append((bm.verts.new(world), u, (v + 1.0) * 0.5))
        grid.append(row_verts)

    for i in range(rows):
        for j in range(cols):
            v00, u00, w00 = grid[i][j]
            v10, u10, w10 = grid[i + 1][j]
            v11, u11, w11 = grid[i + 1][j + 1]
            v01, u01, w01 = grid[i][j + 1]
            try:
                face = bm.faces.new((v00, v10, v11, v01))
                for loop, uv in zip(face.loops, ((u00, w00), (u10, w10), (u11, w11), (u01, w01))):
                    loop[uv_layer].uv = uv
            except ValueError:
                pass


def build_moss_island(mat: bpy.types.Material) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    rad = float(SPEC["overall"]["islandRadius"])
    top_h = float(SPEC["overall"]["islandTopHeight"]) * 1.12
    rings_v, segs_u = 16, 32

    grid = []
    for iv in range(rings_v + 1):
        tv = iv / rings_v
        ring = []
        for iu in range(segs_u):
            ang = iu * TAU / segs_u
            n1 = 0.06 * math.sin(ang * 3.0 + tv * 5.0) + 0.035 * math.cos(ang * 5.0 - tv * 7.0)
            n2 = 0.022 * math.sin(ang * 8.0 + tv * 12.0)
            if tv < 0.44:
                f = tv / 0.44
                r = rad * (math.sin(f * math.pi * 0.5) ** 0.70) * (1.0 + n1 * 1.15 + n2)
                z = f * (top_h * 0.48) + n2 * 0.022 * f
            else:
                f = (tv - 0.44) / 0.56
                r = rad * math.cos(f * math.pi * 0.5) * (1.0 + n1 * (1.0 - f * 0.72) + n2 * (1.0 - f))
                z = top_h * (0.48 + 0.52 * (math.sin(f * math.pi * 0.5) ** 0.82)) + 0.008 * math.sin(ang * 4.0) * (1.0 - f)
            if iv == 0:
                r, z = 0.0, 0.0
            elif iv == rings_v:
                r, z = 0.0, top_h
            ring.append((bm.verts.new(Vector((r * math.cos(ang), r * math.sin(ang), z))), iu / segs_u, tv))
        grid.append(ring)

    for iv in range(rings_v):
        for iu in range(segs_u):
            iu_next = (iu + 1) % segs_u
            v00, u0, t0 = grid[iv][iu]
            v01, u1, _ = grid[iv][iu_next]
            v11, _, t1 = grid[iv + 1][iu_next]
            v10, _, _ = grid[iv + 1][iu]
            u_hi = 1.0 if iu_next == 0 else u1
            try:
                if iv == 0:
                    f = bm.faces.new((v00, v11, v10))
                    for lp, uv in zip(f.loops, ((u0, t0), (u_hi, t1), (u0, t1))):
                        lp[uv_layer].uv = uv
                elif iv == rings_v - 1:
                    f = bm.faces.new((v00, v01, v10))
                    for lp, uv in zip(f.loops, ((u0, t0), (u_hi, t0), (u0, t1))):
                        lp[uv_layer].uv = uv
                else:
                    f = bm.faces.new((v00, v01, v11, v10))
                    for lp, uv in zip(f.loops, ((u0, t0), (u_hi, t0), (u_hi, t1), (u0, t1))):
                        lp[uv_layer].uv = uv
            except ValueError:
                pass

    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    return create_mesh_object("Moss_Island", bm, mat, origin=Vector((0.0, 0.0, 0.0)))


def build_fern_cluster(mat: bpy.types.Material, rng: random.Random) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    rad = float(SPEC["overall"]["islandRadius"])
    top_h = float(SPEC["overall"]["islandTopHeight"]) * 1.12

    for i in range(22):
        ang = i * TAU / 22.0 + rng.uniform(-0.14, 0.14)
        dist = rad * rng.uniform(0.46, 0.86)
        base_z = top_h * (0.48 + 0.44 * max(0.0, 1.0 - (dist / rad) ** 2))
        origin = Vector((dist * math.cos(ang), dist * math.sin(ang), base_z - 0.006))
        outward = Vector((math.cos(ang), math.sin(ang), rng.uniform(0.82, 1.45))).normalized()
        frond_len = rng.uniform(0.062, 0.125)
        add_curved_leaf(bm, uv_layer, origin, outward, Vector((0.0, 0.0, 1.0)), frond_len, width_ratio=0.17, curl=0.32)
        for k in range(3):
            frac = 0.24 + k * 0.23
            pinna_pos = origin + outward * (frond_len * frac)
            side_vec = outward.cross(Vector((0.0, 0.0, 1.0))).normalized()
            for side_sign in (-1.0, 1.0):
                p_dir = (outward * 0.68 + side_vec * (side_sign * 0.78) + Vector((0.0, 0.0, 0.22))).normalized()
                add_curved_leaf(
                    bm, uv_layer, pinna_pos, p_dir, Vector((0.0, 0.0, 1.0)),
                    frond_len * (0.40 - k * 0.06), width_ratio=0.24, curl=0.18,
                )

    return create_mesh_object("Fern_Cluster", bm, mat, origin=Vector((0.0, 0.0, top_h * 0.74)))


def build_seed_core(mat: bpy.types.Material) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    cz = float(SPEC["seedCore"]["centerZ"]) + 0.022
    r = float(SPEC["seedCore"]["radius"]) * 1.18

    bmesh.ops.create_uvsphere(bm, u_segments=22, v_segments=14, radius=r)
    for v in bm.verts:
        t = (v.co.z / r) if r > 0 else 0.0
        rib = 1.0 + 0.04 * math.cos(math.atan2(v.co.y, v.co.x) * 8.0 + t * 2.0)
        v.co.x *= 0.96 * rib
        v.co.y *= 0.96 * rib
        v.co.z = v.co.z * 1.06 + cz

    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            u = (math.atan2(co.y, co.x) / TAU) % 1.0
            v_uv = (co.z - (cz - r)) / max(0.001, 2.0 * r)
            loop[uv_layer].uv = (u, max(0.0, min(1.0, v_uv)))

    return create_mesh_object("Seed_Core", bm, mat, origin=Vector((0.0, 0.0, cz)))


def build_root_tendrils(mat: bpy.types.Material, rng: random.Random) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    cz = float(SPEC["seedCore"]["centerZ"]) + 0.022
    top_h = float(SPEC["overall"]["islandTopHeight"]) * 1.12
    rad = float(SPEC["overall"]["islandRadius"])

    # 13 sinuous gnarled roots framing a clear front (-Y) window around the glowing golden Seed_Core
    angles = [
        -1.15, -0.78, -0.40, 0.05, 0.45, 0.88, 1.32,
        1.78, 2.22, 2.68, 3.12, 3.58, 4.02,
    ]
    for i, base_ang in enumerate(angles):
        ang = base_ang + rng.uniform(-0.07, 0.07)
        c, s = math.cos(ang), math.sin(ang)
        # Arch outward around the Seed_Core sphere so the orb shines between the clasping roots
        swirl = 0.22 if i % 2 == 0 else -0.22
        c1, s1 = math.cos(ang + swirl), math.sin(ang + swirl)
        p0 = Vector((0.024 * c, 0.024 * s, cz + 0.068))
        p1 = Vector((0.074 * c1, 0.074 * s1, cz + 0.014))
        reach = rad * rng.uniform(0.68, 0.94)
        c2, s2 = math.cos(ang - swirl * 0.55), math.sin(ang - swirl * 0.55)
        p2 = Vector((reach * 0.65 * c2, reach * 0.65 * s2, top_h * 0.94))
        p3 = Vector((reach * c, reach * s, top_h * rng.uniform(0.46, 0.64)))

        pts = [cubic_bezier(p0, p1, p2, p3, k / 10.0) for k in range(11)]
        rads = [0.0115 * ((1.0 - k / 10.0) ** 0.72) + 0.0020 for k in range(11)]
        add_tapered_tube(bm, uv_layer, pts, rads, sides=7, cap_start=True, cap_end=True, twist=1.5)

        if i % 2 == 0:
            fork_ang = ang + (0.36 if i % 4 == 0 else -0.36)
            fc, fs = math.cos(fork_ang), math.sin(fork_ang)
            f0 = pts[5]
            f1 = f0 + Vector((0.042 * fc, 0.042 * fs, 0.004))
            f2 = Vector((reach * 0.84 * fc, reach * 0.84 * fs, top_h * 0.68))
            f3 = Vector((reach * 0.96 * fc, reach * 0.96 * fs, top_h * 0.44))
            fpts = [cubic_bezier(f0, f1, f2, f3, k / 6.0) for k in range(7)]
            frads = [0.0062 * ((1.0 - k / 6.0) ** 0.75) + 0.0015 for k in range(7)]
            add_tapered_tube(bm, uv_layer, fpts, frads, sides=6, cap_start=True, cap_end=True)

    return create_mesh_object("Root_Tendrils", bm, mat, origin=Vector((0.0, 0.0, cz)))


def build_trunk_base(mat: bpy.types.Material) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    base_z = float(SPEC["trunk"]["baseZ"]) + 0.072
    fork_z = float(SPEC["trunk"]["forkZ"]) + 0.025
    r0 = float(SPEC["trunk"]["baseRadius"]) * 0.94
    r1 = float(SPEC["trunk"]["forkRadius"]) * 0.92

    # Sculpted gnarled S-curve trunk rising from above the glowing Seed_Core to a natural Y-fork
    p0 = Vector((0.0, 0.0, base_z))
    p1 = Vector((-0.015, 0.010, base_z + 0.036))
    p2 = Vector((0.012, -0.008, fork_z - 0.024))
    p3 = Vector((0.0, 0.0, fork_z + 0.008))
    pts = [cubic_bezier(p0, p1, p2, p3, k / 10.0) for k in range(11)]
    rads = [r0 * (1.0 - k / 10.0) + r1 * (k / 10.0) for k in range(11)]
    add_tapered_tube(bm, uv_layer, pts, rads, sides=10, cap_start=True, cap_end=True, twist=1.1)

    return create_mesh_object("Trunk_Base", bm, mat, origin=Vector((0.0, 0.0, base_z)))


def build_branch_and_foliage(
    stem_id: str,
    cfg: dict,
    bark_mat: bpy.types.Material,
    foliage_mat: bpy.types.Material,
    rng: random.Random,
) -> tuple[bpy.types.Object, bpy.types.Object]:
    bm_wood = bmesh.new()
    uv_wood = bm_wood.loops.layers.uv.new("UVMap")
    bm_leaf = bmesh.new()
    uv_leaf = bm_leaf.loops.layers.uv.new("UVMap")

    # 3D volumetric branch geometry with real front/back depth (Y) and crown arch
    branch_layout = {
        "drums": {
            "start": Vector((-0.006, 0.002, 0.270)),
            "p1": Vector((-0.068, 0.032, 0.365)),
            "p2": Vector((-0.145, 0.055, 0.460)),
            "end": Vector((-0.205, 0.042, 0.515)),
            "twigs": [
                (4, Vector((0.36, -0.45, 0.92)), 0.145),   # inner crown arch filling top-center-left
                (5, Vector((-0.72, -0.58, 0.58)), 0.125),  # front-left depth bough
                (7, Vector((-0.65, 0.65, 0.52)), 0.115),   # back-left depth bough
                (8, Vector((-0.25, -0.20, 0.92)), 0.095),  # high crest shoot
            ],
        },
        "bass": {
            "start": Vector((0.006, -0.002, 0.272)),
            "p1": Vector((0.072, -0.028, 0.370)),
            "p2": Vector((0.150, -0.048, 0.468)),
            "end": Vector((0.212, -0.032, 0.528)),
            "twigs": [
                (4, Vector((-0.34, 0.42, 0.94)), 0.155),   # inner crown arch filling top-center-right
                (5, Vector((0.70, 0.62, 0.56)), 0.130),    # back-right depth bough
                (7, Vector((0.68, -0.60, 0.54)), 0.120),   # front-right depth bough
                (8, Vector((0.22, 0.18, 0.92)), 0.100),    # high crest shoot
            ],
        },
        "melody": {
            "start": Vector((-0.010, -0.006, 0.242)),
            "p1": Vector((-0.088, -0.052, 0.295)),
            "p2": Vector((-0.178, -0.082, 0.335)),
            "end": Vector((-0.242, -0.068, 0.365)),
            "twigs": [
                (4, Vector((-0.62, 0.62, 0.54)), 0.118),   # back-left spread
                (6, Vector((-0.55, -0.68, 0.52)), 0.108),  # front-left spread
                (8, Vector((-0.42, 0.15, 0.86)), 0.092),   # upward mid-left spray
            ],
        },
        "fx": {
            "start": Vector((0.010, 0.006, 0.246)),
            "p1": Vector((0.088, 0.050, 0.300)),
            "p2": Vector((0.178, 0.078, 0.340)),
            "end": Vector((0.244, 0.062, 0.372)),
            "twigs": [
                (4, Vector((0.62, -0.64, 0.54)), 0.118),   # front-right spread
                (6, Vector((0.55, 0.66, 0.52)), 0.108),    # back-right spread
                (8, Vector((0.42, -0.15, 0.86)), 0.092),   # upward mid-right spray
            ],
        },
    }[stem_id]

    start = branch_layout["start"]
    r0 = float(cfg["baseRadius"])
    r1 = float(cfg["tipRadius"])
    main_pts = [cubic_bezier(start, branch_layout["p1"], branch_layout["p2"], branch_layout["end"], k / 10.0) for k in range(11)]
    main_rads = [r0 * ((1.0 - k / 10.0) ** 0.72) + r1 * (k / 10.0) for k in range(11)]
    add_tapered_tube(bm_wood, uv_wood, main_pts, main_rads, sides=8, cap_start=True, cap_end=True, twist=1.0)

    twig_anchors: list[tuple[Vector, Vector]] = []
    for k in range(5, 11):
        tangent = (main_pts[min(10, k + 1)] - main_pts[max(0, k - 1)]).normalized()
        twig_anchors.append((main_pts[k], tangent))

    for anchor_idx, raw_dir, length in branch_layout["twigs"]:
        t_start = main_pts[anchor_idx]
        t_dir = raw_dir.normalized()
        t_end = t_start + t_dir * length
        tp1 = t_start + t_dir * (length * 0.42) + Vector((0.0, 0.0, 0.024))
        tp2 = t_start + t_dir * (length * 0.78) + Vector((0.0, 0.0, 0.014))
        t_pts = [cubic_bezier(t_start, tp1, tp2, t_end, k / 6.0) for k in range(7)]
        tr0 = main_rads[anchor_idx] * 0.68
        t_rads = [tr0 * ((1.0 - k / 6.0) ** 0.74) + 0.0018 for k in range(7)]
        add_tapered_tube(bm_wood, uv_wood, t_pts, t_rads, sides=6, cap_start=True, cap_end=True)
        for k in (2, 4, 5, 6):
            tang = (t_pts[min(6, k + 1)] - t_pts[max(0, k - 1)]).normalized()
            twig_anchors.append((t_pts[k], tang))

    # Dense lush overlapping leaf rosette clusters (54..62 leaves per branch)
    leaf_count = int(cfg["leafCount"]) * 2
    for i in range(leaf_count):
        anchor_pos, anchor_dir = twig_anchors[i % len(twig_anchors)]
        az = rng.uniform(0.0, TAU)
        el = rng.uniform(-0.20, 0.74)
        radial = Vector((math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el)))
        leaf_dir = (anchor_dir * 0.35 + radial * 0.90).normalized()
        jitter = radial * rng.uniform(0.003, 0.018)
        leaf_len = rng.uniform(0.042, 0.076)
        add_curved_leaf(
            bm_leaf,
            uv_leaf,
            anchor_pos + jitter,
            leaf_dir,
            Vector((0.0, 0.0, 1.0)),
            length=leaf_len,
            width_ratio=rng.uniform(0.36, 0.46),
            curl=rng.uniform(0.10, 0.24),
        )

    wood_obj = create_mesh_object(cfg["node"], bm_wood, bark_mat, origin=start)
    foliage_obj = create_mesh_object(cfg["foliageNode"], bm_leaf, foliage_mat, origin=start)
    return wood_obj, foliage_obj


def build_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rng = random.Random(int(SPEC["seed"]))

    with tempfile.TemporaryDirectory() as tmp:
        tex = bake_procedural_textures(Path(tmp))

        mat_moss = make_material(
            "Mat_Moss_Island",
            base_color=(1.0, 1.0, 1.0),
            roughness=0.90,
            metallic=0.0,
            albedo_img=tex["Moss_Subsoil"],
        )
        mat_fern = make_material(
            "Mat_Fern_Cluster",
            base_color=(0.72, 0.96, 0.46),
            roughness=0.48,
            metallic=0.0,
            emission=(0.24, 0.48, 0.10),
            emission_strength=0.16,
            albedo_img=tex["Leaf_Veins"],
            normal_img=tex["Leaf_Relief"],
            normal_strength=0.68,
        )
        mat_bark = make_material(
            "Mat_Bark_Wood",
            base_color=(0.88, 0.78, 0.62),
            roughness=0.72,
            metallic=0.05,
            albedo_img=tex["Bark_Albedo"],
            normal_img=tex["Bark_Normal"],
            normal_strength=1.10,
        )
        mat_roots = make_material(
            "Mat_Root_Tendrils",
            base_color=(0.74, 0.58, 0.36),
            roughness=0.66,
            metallic=0.08,
            emission=(0.82, 0.52, 0.12),
            emission_strength=0.18,
            albedo_img=tex["Bark_Albedo"],
            normal_img=tex["Bark_Normal"],
            normal_strength=1.05,
        )
        mat_core = make_material(
            "Mat_Seed_Core_Gold",
            base_color=(1.0, 0.80, 0.32),
            roughness=0.18,
            metallic=0.30,
            emission=(1.0, 0.74, 0.24),
            emission_strength=3.2,
        )

        build_moss_island(mat_moss)
        build_fern_cluster(mat_fern, rng)
        build_seed_core(mat_core)
        build_root_tendrils(mat_roots, rng)
        build_trunk_base(mat_bark)

        stem_tints = {
            "drums": ((0.88, 1.0, 0.62), (0.38, 0.86, 0.22)),
            "bass": ((1.0, 0.94, 0.52), (0.82, 0.68, 0.18)),
            "melody": ((0.82, 1.0, 0.58), (0.40, 0.88, 0.26)),
            "fx": ((0.88, 0.98, 0.58), (0.56, 0.84, 0.24)),
        }
        for stem_id, cfg in SPEC["branches"].items():
            tint, emis = stem_tints[stem_id]
            mat_leaf = make_material(
                f"Mat_Foliage_{stem_id.capitalize()}",
                base_color=tint,
                roughness=0.38,
                metallic=0.0,
                emission=emis,
                emission_strength=0.22,
                albedo_img=tex["Leaf_Veins"],
                normal_img=tex["Leaf_Relief"],
                normal_strength=0.82,
            )
            build_branch_and_foliage(stem_id, cfg, mat_bark, mat_leaf, rng)

        total_tris = sum(
            sum(len(p.vertices) - 2 for p in obj.data.polygons)
            for obj in bpy.data.objects
            if obj.type == "MESH"
        )
        print(f"[LivingCodeTree] Built {len(bpy.data.objects)} mesh nodes, {total_tris} triangles.")

        bpy.ops.export_scene.gltf(
            filepath=str(DEST),
            export_format="GLB",
            export_yup=True,
            export_image_format="AUTO",
            export_animations=False,
            export_cameras=False,
            export_lights=False,
            export_apply=True,
        )

    size_bytes = DEST.stat().st_size
    print(f"[LivingCodeTree] Exported {DEST} ({size_bytes:,} bytes / {size_bytes / 1024:.1f} KB)")


if __name__ == "__main__":
    build_scene()
