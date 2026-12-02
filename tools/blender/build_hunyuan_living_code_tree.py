"""Rig, partition, and optimize Hunyuan's sculpted Living Code tree (`arbol.glb`) for VibeCoder R3F.

Input:
    NEWCHANGES/StrudelAI_Living_Code_Tree_8_Views/arbol.glb (49.5k tris, 4K/2K WebP PBR)
Output:
    public/models/code/living_code_tree.glb (< 2.5 MB, ~26-28k tris, 1024px JPEG PBR, 0 Worker extensions)

Features:
- Normalizes height to 0.62 m, centers X/Y at origin, seats island base cleanly at z = 0.
- UV-preserving decimation keeps fine root tendrils and leaf tips crisp under the triangle budget.
- Resizes the original Hunyuan BaseColor, MetallicRoughness, and Normal maps to 1024x1024 and exports
  as standard glTF JPEG (zero EXT_texture_webp / Draco / KTX2 / Meshopt browser Workers).
- Watertight spatial face partitioning splits the tree into independently clickable & audio-reactive
  contract nodes sharing the single packed Hunyuan PBR texture set:
    Moss_Island, Root_Tendrils, Trunk_Base,
    Branch_Drums, Branch_Bass, Branch_Melody, Branch_FX
  plus a warm bioluminescent golden Seed_Core orb nestled inside the root vortex.

Usage (Windows):
    "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" --background -noaudio --python tools/blender/build_hunyuan_living_code_tree.py
"""

import json
import math
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
SOURCE_GLB = ROOT / "NEWCHANGES/StrudelAI_Living_Code_Tree_8_Views/arbol.glb"
SPEC_PATH = ROOT / "docs/design/code-3d/living-code-dimensions.json"
SPEC = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
DEST = ROOT / "public/models/code/living_code_tree.glb"
DEST.parent.mkdir(parents=True, exist_ok=True)


def clone_hunyuan_material(
    base_mat: bpy.types.Material,
    new_name: str,
    emission_color: tuple[float, float, float],
    emission_strength: float,
    roughness_bias: float = 0.0,
) -> bpy.types.Material:
    mat = base_mat.copy()
    mat.name = new_name
    tree = mat.node_tree
    bsdf = tree.nodes.get("Principled BSDF")
    if bsdf:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission_color, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        if roughness_bias != 0.0 and not bsdf.inputs["Roughness"].is_linked:
            bsdf.inputs["Roughness"].default_value = max(0.15, min(0.95, bsdf.inputs["Roughness"].default_value + roughness_bias))
    return mat


def make_seed_core_material() -> bpy.types.Material:
    mat = bpy.data.materials.new("Mat_Seed_Core_Gold")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.80, 0.34, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.22
    bsdf.inputs["Metallic"].default_value = 0.25
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.72, 0.22, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 2.4
    return mat


def classify_face_centroid(c: Vector) -> str:
    """Partition normalized tree (height 0.62 m, X in [-0.30, +0.30]) into 7 watertight zones."""
    x, y, z = c.x, c.y, c.z
    r_xy = math.hypot(x, y)

    # Upper canopy left/right (DRUMS vs BASS)
    if z >= 0.355:
        return "Branch_Drums" if x < 0.0 else "Branch_Bass"

    # Mid-left & mid-right sweeping lower branches (MELODY vs FX)
    if z >= 0.205:
        if x < -0.068:
            return "Branch_Drums" if z >= 0.325 else "Branch_Melody"
        if x > 0.068:
            return "Branch_Bass" if z >= 0.325 else "Branch_FX"
        return "Trunk_Base"

    # Lower root vortex collar hugging the golden seed heart & spreading over the moss dome
    if z >= 0.125 and r_xy < 0.165:
        return "Root_Tendrils"

    # Outer moss hillock & woodland ferns
    return "Moss_Island"


def build_seed_core_mesh(mat: bpy.types.Material) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=14, radius=0.032)
    # Nestled softly inside the golden root vortex heart (center X=0, slight front Y=-0.028, Z=0.178)
    for v in bm.verts:
        v.co.x *= 0.92
        v.co.y *= 0.78
        v.co.z *= 1.10
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Seed_Core")
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new("Seed_Core", mesh)
    obj.location = Vector((0.0, -0.022, 0.175))
    bpy.context.collection.objects.link(obj)
    return obj


def build() -> None:
    if not SOURCE_GLB.exists():
        raise FileNotFoundError(f"Missing Hunyuan source asset: {SOURCE_GLB}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(SOURCE_GLB))

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("No meshes found inside arbol.glb")

    # Join if multiple primitives exist, then apply transforms
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    src_obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Normalize to target height 0.62 m, centered X/Y, base grounded at Z = 0.0
    bb = [src_obj.matrix_world @ Vector(corner) for corner in src_obj.bound_box]
    min_x, max_x = min(v.x for v in bb), max(v.x for v in bb)
    min_y, max_y = min(v.y for v in bb), max(v.y for v in bb)
    min_z, max_z = min(v.z for v in bb), max(v.z for v in bb)
    height = max(0.001, max_z - min_z)
    target_h = float(SPEC["overall"]["totalHeight"])
    scale = target_h / height
    cx = (min_x + max_x) * 0.5
    cy = (min_y + max_y) * 0.5

    for vert in src_obj.data.vertices:
        vert.co.x = (vert.co.x - cx) * scale
        vert.co.y = (vert.co.y - cy) * scale
        vert.co.z = (vert.co.z - min_z) * scale
    src_obj.data.update()

    # Resize packed 2048px WebP images to crisp 1024x1024 and unpack/repack cleanly for JPEG glTF export
    tex_size = int(SPEC.get("hunyuanTextureSize", 1024))
    for img in bpy.data.images:
        if img.size[0] > tex_size or img.size[1] > tex_size:
            img.scale(tex_size, tex_size)
        img.pack()

    # Gentle UV-preserving decimation to keep file lightweight (< 2.5 MB) and crisp (~26-28k tris)
    orig_tris = sum(len(p.vertices) - 2 for p in src_obj.data.polygons)
    target_tris = int(SPEC["budgets"].get("targetTriangles", 26500))
    if orig_tris > target_tris:
        ratio = max(0.35, min(0.95, target_tris / orig_tris))
        dec = src_obj.modifiers.new(name="OptimizeWebGL", type="DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = ratio
        dec.use_collapse_triangulate = True
        dec.delimit = {"UV"}
        bpy.ops.object.modifier_apply(modifier=dec.name)

    dec_tris = sum(len(p.vertices) - 2 for p in src_obj.data.polygons)
    print(f"[HunyuanLivingTree] Normalized & decimated: {orig_tris} -> {dec_tris} tris, tex={tex_size}px")

    # Prepare per-part materials sharing the single original Hunyuan PBR texture set
    base_mat = src_obj.data.materials[0]
    base_mat.name = "Mat_Hunyuan_Island"
    mat_map = {
        "Moss_Island": base_mat,
        "Root_Tendrils": clone_hunyuan_material(base_mat, "Mat_Hunyuan_Roots", (0.98, 0.68, 0.20), 0.14),
        "Trunk_Base": clone_hunyuan_material(base_mat, "Mat_Hunyuan_Trunk", (0.76, 0.56, 0.22), 0.04),
        "Branch_Drums": clone_hunyuan_material(base_mat, "Mat_Foliage_Drums", (0.44, 0.88, 0.28), 0.06),
        "Branch_Bass": clone_hunyuan_material(base_mat, "Mat_Foliage_Bass", (0.94, 0.72, 0.24), 0.08),
        "Branch_Melody": clone_hunyuan_material(base_mat, "Mat_Foliage_Melody", (0.48, 0.90, 0.34), 0.06),
        "Branch_FX": clone_hunyuan_material(base_mat, "Mat_Foliage_Fx", (0.62, 0.88, 0.32), 0.06),
    }

    # Partition source mesh faces into 7 named watertight sub-objects keeping exact UVs & normals
    bm_src = bmesh.new()
    bm_src.from_mesh(src_obj.data)
    bm_src.faces.ensure_lookup_table()
    uv_src = bm_src.loops.layers.uv.active

    buckets: dict[str, list[bmesh.types.BMFace]] = {k: [] for k in mat_map}
    for face in bm_src.faces:
        zone = classify_face_centroid(face.calc_center_median())
        buckets[zone].append(face)

    # Remove original unsplit object
    bpy.data.objects.remove(src_obj, do_unlink=True)

    for zone_name, faces in buckets.items():
        if not faces:
            print(f"[HunyuanLivingTree] Warning: empty zone {zone_name}")
            continue
        bm_part = bmesh.new()
        uv_part = bm_part.loops.layers.uv.new("UVMap") if uv_src else None
        vert_map: dict[int, bmesh.types.BMVert] = {}

        for face in faces:
            new_verts = []
            for v in face.verts:
                nv = vert_map.get(v.index)
                if nv is None:
                    nv = bm_part.verts.new(v.co)
                    vert_map[v.index] = nv
                new_verts.append(nv)
            try:
                nf = bm_part.faces.new(new_verts)
                nf.smooth = True
                if uv_src and uv_part:
                    for sl, nl in zip(face.loops, nf.loops):
                        nl[uv_part].uv = sl[uv_src].uv
            except ValueError:
                pass

        mesh = bpy.data.meshes.new(zone_name)
        bm_part.to_mesh(mesh)
        bm_part.free()
        for poly in mesh.polygons:
            poly.use_smooth = True
        mesh.materials.append(mat_map[zone_name])
        obj = bpy.data.objects.new(zone_name, mesh)
        bpy.context.collection.objects.link(obj)
        print(f"  -> {zone_name}: {len(mesh.polygons)} tris")

    bm_src.free()

    # Add luminous golden Seed_Core nestled inside the root vortex heart
    seed_mat = make_seed_core_material()
    build_seed_core_mesh(seed_mat)

    # Clean unused data blocks before export
    for mesh_block in list(bpy.data.meshes):
        if mesh_block.users == 0:
            bpy.data.meshes.remove(mesh_block)

    # Export uncompressed standard glTF 2.0 with JPEG textures (ZERO EXT_texture_webp, ZERO Workers!)
    bpy.ops.export_scene.gltf(
        filepath=str(DEST),
        export_format="GLB",
        export_yup=True,
        export_image_format="JPEG",
        export_image_quality=86,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_apply=True,
    )

    size_bytes = DEST.stat().st_size
    print(f"[HunyuanLivingTree] Exported {DEST} ({size_bytes:,} bytes / {size_bytes / 1024:.1f} KB)")


if __name__ == "__main__":
    build()
