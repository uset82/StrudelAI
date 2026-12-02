"""
Compress a high-poly Hunyuan3D / Tripo GLB (>150 MB, ~2M tris) into a clean,
UV-and-PBR-preserving GLB well under Hunyuan's 150 MB retopology/split limit.

Usage:
  blender -b -noaudio --python tools/blender/compress_hunyuan_glb.py -- \
    --input <raw.glb> --output <compressed_under_150mb.glb> [--ratio 0.12] [--max-tex 2048]
"""

import argparse
import os
import sys
import bpy


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="Decimate and pack a high-poly GLB under 150 MB.")
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--ratio", type=float, default=0.12, help="Decimate collapse ratio (default 0.12 -> ~240k tris).")
    p.add_argument("--max-tex", type=int, default=2048, help="Max texture dimension in pixels.")
    return p.parse_args(argv)


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.context.scene.unit_settings.scale_length = 1.0

    in_path = os.path.abspath(args.input)
    out_path = os.path.abspath(args.output)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    bpy.ops.import_scene.gltf(filepath=in_path)

    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    for idx, obj in enumerate(mesh_objs):
        if not obj.name or obj.name.startswith("Mesh") or obj.name.startswith("node"):
            obj.name = f"StrudelAI_Hunyuan_Mesh_{idx}" if idx else "StrudelAI_Hunyuan_Base"
        bpy.context.view_layer.objects.active = obj
        mod = obj.modifiers.new(name="Decimate_Under150MB", type="DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = args.ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)

    for img in bpy.data.images:
        w, h = img.size[0], img.size[1]
        if w > args.max_tex or h > args.max_tex:
            scale = args.max_tex / float(max(w, h))
            nw = max(64, int(round(w * scale)))
            nh = max(64, int(round(h * scale)))
            img.scale(nw, nh)
        img.pack()

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_image_format="JPEG",
        export_jpeg_quality=90,
        export_texcoords=True,
        export_normals=True,
    )

    in_mb = os.path.getsize(in_path) / (1024 * 1024)
    out_mb = os.path.getsize(out_path) / (1024 * 1024)
    tris = sum(len(o.data.polygons) for o in mesh_objs)
    print(f"[Hunyuan Compress] {in_mb:.2f} MB -> {out_mb:.2f} MB | {tris} tris | {out_path}")


if __name__ == "__main__":
    main()
