"""Finish the Garden CAD profiles in metres and export worker-free glTF prototypes."""
import bpy
import json
import math
from mathutils import Matrix
from pathlib import Path

root = Path(__file__).resolve().parents[2]
spec = json.loads((root / "docs/design/garden-3d/parts.json").read_text())
parts = {part["name"]: part for part in spec["parts"]}
metres_per_unit = spec["units"]["metresPerUnit"]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.system = "METRIC"
brass = bpy.data.materials.new("Spun champagne brass")
brass.diffuse_color = (0.76, 0.49, 0.19, 1)
brass.use_nodes = True
surface = brass.node_tree.nodes.get("Principled BSDF")
surface.inputs["Base Color"].default_value = brass.diffuse_color
surface.inputs["Metallic"].default_value = 0.94
surface.inputs["Roughness"].default_value = 0.27


def turned_bezel(name, segments=224):
    # Revolve the same dimensioned FreeCAD profile with an even angular mesh.
    # STL tessellation mixes circumferential resolutions on adjoining faces and
    # bends the interpolated normals across the join.
    part = parts[name]
    profile = part["profile"]
    inner, outer = part["radius"]
    vertices = []
    faces = []
    for radius, height in profile:
        for segment in range(segments):
            theta = math.tau * segment / segments
            vertices.append(tuple(metres_per_unit * x for x in
                                  (radius * math.cos(theta), radius * math.sin(theta), height)))
    for row in range(len(profile)):
        next_row = (row + 1) % len(profile)
        for segment in range(segments):
            next_segment = (segment + 1) % segments
            faces.append((row * segments + segment, row * segments + next_segment,
                          next_row * segments + next_segment, next_row * segments + segment))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    mesh.materials.append(brass)
    uv = mesh.uv_layers.new(name="Turned surface")
    finish = mesh.color_attributes.new(name="Tool finish", type="BYTE_COLOR", domain="POINT")
    mesh.color_attributes.active_color = finish
    for row, (radius, height) in enumerate(profile):
        # The narrow score and inner seat retain their darker cut surfaces.
        shade = 0.54 if height < 0 else 0.76 + 0.24 * min(1, height / 2.85)
        if name == "Brass_Rim" and row == 11:
            shade = 0.40
        for segment in range(segments):
            finish.data[row * segments + segment].color = (shade, shade, shade, 1)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
        for loop_index in polygon.loop_indices:
            row, segment = divmod(mesh.loops[loop_index].vertex_index, segments)
            u = segment / segments
            if polygon.index % segments == segments - 1 and segment == 0:
                u = 1.0
            radius = profile[row][0]
            uv.data[loop_index].uv = (u, (radius - inner) / (outer - inner))
    return obj


def knob_cap():
    name = "Knob_Cap"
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
    return obj


objects = [turned_bezel("Brass_Rim"), turned_bezel("Inner_Brass_Ring"), knob_cap()]
for obj in objects:
    print(f"{obj.name}: {len(obj.data.vertices)} vertices")
bpy.ops.export_scene.gltf(filepath=str(root / "public/models/garden/garden-hardware.glb"),
                          export_format="GLB", export_yup=True, export_normals=True,
                          export_vertex_color="ACTIVE",
                          export_cameras=False, export_lights=False)
