"""Geometry and a small EEVEE product rig for the DJ hardware stills."""

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector


def srgb(hex_colour):
    value = hex_colour.lstrip("#")
    channels = [int(value[index:index + 2], 16) / 255 for index in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels)


def material(spec):
    settings = spec["material"]
    result = bpy.data.materials.new(settings["name"])
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    result.diffuse_color = (*srgb(settings["hex"]), 1)
    shader.inputs["Base Color"].default_value = result.diffuse_color
    shader.inputs["Metallic"].default_value = settings["metallic"]
    shader.inputs["Roughness"].default_value = settings["roughness"]
    return result, shader


def math_node(tree, operation, left, right=None, label=""):
    node = tree.nodes.new("ShaderNodeMath")
    node.operation = operation
    node.label = label
    for index, value in enumerate((left, right)):
        if isinstance(value, (int, float)):
            node.inputs[index].default_value = value
        elif value is not None:
            tree.links.new(value, node.inputs[index])
    return node.outputs[0]


def radial_finish(surface, shader, *, period, height, roughness, strength):
    """Use object-space radius for abrasions cut around the part's mechanical axis."""
    tree = surface.node_tree
    coordinates = tree.nodes.new("ShaderNodeTexCoord")
    radial_plane = tree.nodes.new("ShaderNodeVectorMath")
    radial_plane.operation = "MULTIPLY"
    radial_plane.inputs[1].default_value = (1, 1, 0)
    tree.links.new(coordinates.outputs["Object"], radial_plane.inputs[0])
    radius = tree.nodes.new("ShaderNodeVectorMath")
    radius.operation = "LENGTH"
    tree.links.new(radial_plane.outputs["Vector"], radius.inputs[0])

    angle = math_node(tree, "MULTIPLY", radius.outputs["Value"], math.tau / period)
    rings = math_node(tree, "COSINE", angle, label="Machined groove cross section")
    bump = tree.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = height
    bump.inputs["Strength"].default_value = strength
    tree.links.new(rings, bump.inputs["Height"])
    tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])

    drift_angle = math_node(tree, "MULTIPLY", radius.outputs["Value"], math.tau / (period * 9))
    drift = math_node(tree, "SINE", drift_angle, label="Roughness variation between bands")
    varied = math_node(tree, "ADD", math_node(tree, "MULTIPLY", drift, 0.022), roughness)
    tree.links.new(varied, shader.inputs["Roughness"])


def lathe(collection, spec, profile, surface, *, segments=160, knurl_depth=0.0,
          inlay=None, inlay_bands=()):
    """Revolve a bottom-to-top profile. Coordinates use metres relative to the pivot."""
    vertices = []
    rings = []
    for entry in profile:
        radius, height = entry[:2]
        knurled = len(entry) > 2 and entry[2]
        count = segments if radius else 1
        ring = []
        for i in range(count):
            angle = math.tau * i / segments
            local_radius = radius
            if knurled:
                local_radius -= knurl_depth * (1 - math.cos(angle * 48)) / 2
            ring.append(len(vertices))
            vertices.append((local_radius * math.cos(angle), local_radius * math.sin(angle), height))
        rings.append(ring)

    faces = []
    for lower, upper in zip(rings, rings[1:]):
        for i in range(segments):
            following = (i + 1) % segments
            if len(lower) == 1:
                faces.append((lower[0], upper[following], upper[i]))
            elif len(upper) == 1:
                faces.append((lower[i], lower[following], upper[0]))
            else:
                faces.append((lower[i], lower[following], upper[following], upper[i]))

    mesh = bpy.data.meshes.new(spec["name"])
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(surface)
    if inlay:
        mesh.materials.append(inlay)
        for face in mesh.polygons:
            face.material_index = int(face.index // segments in inlay_bands)
    edit_mesh = bmesh.new()
    edit_mesh.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(edit_mesh, faces=list(edit_mesh.faces))
    edit_mesh.to_mesh(mesh)
    edit_mesh.free()
    mesh.update()

    obj = bpy.data.objects.new(spec["name"], mesh)
    collection.objects.link(obj)
    obj.location = spec["pivotBlenderXYZ"]
    for face in mesh.polygons:
        face.use_smooth = True
    control = spec.get("mechanicalControl01")
    if control:
        obj["controlMinRadians"], obj["controlMaxRadians"] = control["range"]
    return obj


def area_light(collection, name, span, location, target, power, colour, width, depth):
    light = bpy.data.lights.new(name, "AREA")
    light.energy = power * span ** 2
    light.color = srgb(colour)
    light.shape = "RECTANGLE"
    light.size = width * span
    light.size_y = depth * span
    obj = bpy.data.objects.new(name, light)
    collection.objects.link(obj)
    obj.location = Vector(location) * span
    direction = Vector(target) * span - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def build_still(name, script_file, create_meshes, key_width):
    arguments = argparse.ArgumentParser()
    arguments.add_argument("--out-dir", type=Path, required=True)
    opts = arguments.parse_args(sys.argv[sys.argv.index("--") + 1:])
    output = opts.out_dir.resolve()
    output.mkdir(parents=True, exist_ok=False)
    source_dir = Path(script_file).resolve().parent
    spec = json.loads((source_dir / f"{name}.parts.json").read_text(encoding="utf-8"))
    preset = json.loads((source_dir.parent / "style-presets/strudel-hardware.json").read_text(encoding="utf-8"))
    span = spec["overallSizeCm"]["width"] / 100

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = name
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    collections = {}
    for key in ("Hardware", "Lights", "Cameras"):
        collection = bpy.data.collections.new(key)
        scene.collection.children.link(collection)
        collections[key] = collection
    create_meshes(collections["Hardware"], {part["name"]: part for part in spec["parts"]})

    palette = preset["palette"]
    world = bpy.data.worlds.new("Subsoil studio")
    scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value = (*srgb(palette["background"]), 1)
    background.inputs["Strength"].default_value = preset["world"]["strength"]
    area_light(collections["Lights"], "Upper-left key", span,
               (-0.23, 0.35, 0.86), (0, 0.12, 0), 13, palette["key"], key_width, 0.78)
    area_light(collections["Lights"], "Low right fill", span,
               (0.67, -0.55, 0.37), (0, 0, 0), 5, palette["fill"], 0.77, 0.55)
    area_light(collections["Lights"], "Warm edge", span,
               (0.05, 0.93, 0.29), (0, 0.16, 0), 4, palette["rim"], 0.82, 0.28)

    camera = bpy.data.cameras.new("Top orthographic")
    camera.type = "ORTHO"
    camera.ortho_scale = span / 0.955
    camera.clip_start = span / 100
    camera_obj = bpy.data.objects.new("Top orthographic", camera)
    collections["Cameras"].objects.link(camera_obj)
    camera_obj.location = (0, 0, span * 3)
    scene.camera = camera_obj

    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = 64
    scene.render.resolution_x = 768
    scene.render.resolution_y = 768
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = preset["render"]["viewTransform"]
    scene.view_settings.look = preset["render"]["look"]
    scene.view_settings.exposure = preset["render"]["exposure"]
    scene.render.filepath = "//top.png"
    scene["designPreset"] = preset["id"]
    scene["sizeAnchor"] = spec["anchorReference"]
    bpy.ops.wm.save_as_mainfile(filepath=str(output / f"{name}.blend"), compress=True)
    bpy.ops.render.render(write_still=True)

    parts = []
    for obj in collections["Hardware"].objects:
        obj.data.calc_loop_triangles()
        parts.append({
            "name": obj.name,
            "dimensionsMeters": [round(value, 6) for value in obj.dimensions],
            "triangles": len(obj.data.loop_triangles),
        })
    print("STUDIO_JSON " + json.dumps({"asset": name, "parts": parts, "output": str(output)}))
