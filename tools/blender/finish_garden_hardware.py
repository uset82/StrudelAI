"""Finish the FreeCAD Garden profiles in metres and export worker-free glTF prototypes."""
import bpy
import math
from mathutils import Matrix
from pathlib import Path

root = Path(__file__).resolve().parents[2]
bpy.ops.wm.read_factory_settings(use_empty=True)
brass = bpy.data.materials.new("Spun champagne brass")
brass.diffuse_color = (0.70, 0.39, 0.105, 1)
brass.use_nodes = True
surface = brass.node_tree.nodes.get("Principled BSDF")
surface.inputs["Base Color"].default_value = brass.diffuse_color
surface.inputs["Metallic"].default_value = 0.96
surface.inputs["Roughness"].default_value = 0.28

for name in ("Brass_Rim", "Inner_Brass_Ring", "Knob_Cap"):
    bpy.ops.wm.stl_import(filepath=str(root / "scratch/garden-reference/hardware" / (name + ".stl")))
    obj = bpy.context.selected_objects[0]
    obj.name = obj.data.name = name
    obj.data.transform(Matrix.Scale(.001, 4) @ obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)
    obj.data.materials.append(brass)
    radius = max(math.hypot(v.co.x, v.co.y) for v in obj.data.vertices)
    tex = obj.data.uv_layers.new(name="Lathe surface")
    for face in obj.data.polygons:
        face.use_smooth = True
        for index in face.loop_indices:
            co = obj.data.vertices[obj.data.loops[index].vertex_index].co
            tex.data[index].uv = (.5 + .5 * co.x / radius, .5 + .5 * co.y / radius)
bpy.ops.export_scene.gltf(filepath=str(root / "public/models/garden/garden-hardware.glb"),
                          export_format="GLB", export_yup=True, export_normals=True,
                          export_cameras=False, export_lights=False)
