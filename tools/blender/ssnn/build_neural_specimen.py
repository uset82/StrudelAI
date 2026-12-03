"""Prepare the supplied SSNN specimen for the runtime and render its 2D cover."""

import argparse
import json
import math
import random
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


ROOT = Path(__file__).resolve().parents[3]
WIDTH = 0.348
CAMERA_POSITION = (0.01, -0.46, 0.174)
CAMERA_TARGET = (0.0, 0.0, 0.079)
CAMERA_WIDTH = 0.400
PREVIEW_SIZE = (1152, 768)
NUCLEUS = (0.0, -0.020, 0.078)

# Visible runs of branches and roots, traced in pixels from the hero camera.
# Each run holds one layer's neurons in order, from its origin to its tip.
LAYER_TRACKS = (
    ((558, 388), (513, 370), (446, 338), (381, 313)),
    ((381, 313), (335, 315), (284, 328), (234, 347)),
    ((284, 328), (261, 281), (250, 217)),
    ((384, 315), (379, 279), (360, 226), (345, 185)),
    ((443, 342), (413, 306), (379, 271), (325, 249)),
    ((238, 347), (217, 320), (171, 301), (128, 302)),
    ((237, 343), (213, 298), (195, 263)),
    ((257, 340), (227, 364), (183, 376)),
    ((531, 441), (463, 457), (400, 447), (352, 449)),
    ((352, 450), (300, 473), (240, 488), (179, 490)),
    ((181, 489), (147, 461), (120, 393)),
    ((285, 476), (260, 454), (230, 428)),
    ((345, 450), (326, 419), (282, 378)),
    ((444, 457), (408, 489), (381, 523), (353, 556)),
    ((496, 446), (465, 478), (433, 513), (403, 582)),
    ((548, 456), (509, 494), (471, 545), (432, 613)),
    ((571, 455), (554, 492), (528, 534), (490, 624)),
    ((592, 451), (592, 500), (621, 539), (642, 609)),
    ((610, 441), (644, 479), (688, 507), (726, 557), (754, 607)),
    ((614, 427), (661, 437), (725, 455), (780, 469)),
    ((780, 469), (849, 461), (910, 478), (972, 497)),
    ((841, 460), (875, 436), (910, 411), (932, 353)),
    ((921, 481), (957, 450), (1003, 409)),
    ((952, 489), (989, 479), (1025, 451)),
    ((603, 369), (627, 335), (653, 315), (691, 309)),
    ((689, 309), (726, 328), (774, 347), (812, 352)),
    ((811, 351), (848, 322), (875, 290), (887, 247)),
    ((710, 320), (735, 278), (768, 220)),
    ((755, 339), (781, 310), (803, 266)),
    ((615, 348), (636, 302), (648, 252), (627, 205), (590, 155)),
    ((635, 298), (606, 274), (568, 245), (535, 223)),
    ((643, 247), (638, 214), (651, 175)),
)


def parse_args():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source", type=Path, default=ROOT / "NEWCHANGES/Neural_Tree_8_Views/ARNONEURO.glb"
    )
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--heading", type=float, default=0, help="Blender Z rotation in degrees.")
    return parser.parse_args(args)


def srgb(value):
    rgb = (int(value[index:index + 2], 16) / 255 for index in (0, 2, 4))
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb)


def track(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def area(collection, name, position, colour, energy, size):
    data = bpy.data.lights.new(name, "AREA")
    data.color = srgb(colour)
    data.energy = energy
    data.size = size
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj.location = position
    track(obj, CAMERA_TARGET)


def move_to(obj, collection):
    for previous in list(obj.users_collection):
        previous.objects.unlink(obj)
    collection.objects.link(obj)


def collection(scene, name):
    result = bpy.data.collections.new(name)
    scene.collection.children.link(result)
    return result


def prepare_albedo(atlas, target):
    width, height = atlas.size
    factor = min(1, 832 / max(width, height))
    atlas.scale(max(1, round(width * factor)), max(1, round(height * factor)))
    width, height = atlas.size
    pixels = np.empty(len(atlas.pixels), dtype=np.float32)
    atlas.pixels.foreach_get(pixels)
    rgb = pixels.reshape(-1, 4)[:, :3]
    luma = (rgb @ np.array((0.21, 0.72, 0.07), dtype=np.float32))[:, np.newaxis]
    foliage = np.clip((rgb[:, 1] - 0.82 * rgb[:, 0]) * 7, 0, 1)
    amber = (1 - foliage) * np.clip((rgb[:, 0] - rgb[:, 2]) * 4, 0, 1)
    rgb[:] = np.clip(luma + (rgb - luma) * 1.28, 0, 1)
    rgb[:, 0] *= 1 - 0.30 * foliage
    rgb[:, 1] *= 1 + 0.20 * foliage + 0.16 * amber
    rgb[:, 2] *= 1 - 0.44 * foliage - 0.32 * amber
    np.clip(rgb, 0, 1, out=rgb)
    atlas.pixels.foreach_set(pixels)
    atlas.update()
    atlas.file_format = "JPEG"
    atlas.save(filepath=str(target), save_copy=True)
    image = bpy.data.images.load(str(target), check_existing=False)
    image.pack()

    # Use the original foliage and bark pigments to keep reflection broad on
    # leaves and moss while the golden wood gets a sharper highlight.
    roughness = 0.38 + foliage * (0.34 - luma[:, 0] * 0.19)
    roughness = roughness.reshape(height, width)[::2, ::2]
    rough_height, rough_width = roughness.shape
    surface_map = bpy.data.images.new("Specimen roughness", width=rough_width, height=rough_height)
    surface_map.colorspace_settings.name = "Non-Color"
    rough_pixels = np.ones((rough_height, rough_width, 4), dtype=np.float32)
    rough_pixels[:, :, :3] = roughness[:, :, np.newaxis]
    surface_map.pixels.foreach_set(rough_pixels.ravel())
    surface_map.update()
    surface_map.pack()
    return image, surface_map


def prepare_normal(normal, target):
    width, height = normal.size
    factor = min(1, 384 / max(width, height))
    normal.scale(max(1, round(width * factor)), max(1, round(height * factor)))
    normal.file_format = "JPEG"
    normal.save(filepath=str(target), save_copy=True)
    image = bpy.data.images.load(str(target), check_existing=False)
    image.colorspace_settings.name = "Non-Color"
    image.pack()
    return image


def prepare_specimen(source, heading, specimen, texture_folder):
    bpy.ops.import_scene.gltf(filepath=str(source))
    models = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if len(models) != 1:
        raise ValueError("The specimen source should contain one textured mesh.")
    obj = models[0]
    obj.name = "NeuralSpecimen"
    obj.data.name = "Botanical neuron"
    move_to(obj, specimen)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    obj.rotation_euler.z += math.radians(heading)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Keep the supplied sculpt and UV atlas. Set the physical scale in the mesh
    # and place the object origin at the center of the contact plane.
    bounds = [Vector(corner) for corner in obj.bound_box]
    lower = Vector(min(v[axis] for v in bounds) for axis in range(3))
    upper = Vector(max(v[axis] for v in bounds) for axis in range(3))
    scale = WIDTH / (upper.x - lower.x)
    origin = Vector(((lower.x + upper.x) / 2, (lower.y + upper.y) / 2, lower.z))
    for vertex in obj.data.vertices:
        vertex.co = (vertex.co - origin) * scale
    obj.data.update()

    # WebGL needs the leaves and gold texture at detail scale. Standard JPEG
    # colour/roughness textures avoid decoder workers and large WebP atlases.
    weld = obj.modifiers.new("Join sculpt seams", "WELD")
    weld.merge_threshold = 0.000004
    bpy.ops.object.modifier_apply(modifier=weld.name)
    modifier = obj.modifiers.new("Web level of detail", "DECIMATE")
    modifier.ratio = 0.39
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    texture_folder.mkdir(exist_ok=True)

    for material in obj.data.materials:
        material.name = "Specimen · bark, resin and foliage"
        nodes, links = material.node_tree.nodes, material.node_tree.links
        surface = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
        image_node = surface.inputs["Base Color"].links[0].from_node
        image_node.image, roughness_map = prepare_albedo(image_node.image, texture_folder / "specimen-albedo.jpg")
        # The supplied metalness map reads black in an unlit browser. Let the
        # diffuse colour carry the leaves and moss under the shared studio rig.
        for input_name in ("Metallic", "Roughness"):
            for link in list(surface.inputs[input_name].links):
                links.remove(link)
        roughness_node = nodes.new("ShaderNodeTexImage")
        roughness_node.image = roughness_map
        separate = nodes.new("ShaderNodeSeparateColor")
        links.new(roughness_node.outputs["Color"], separate.inputs["Color"])
        links.new(separate.outputs["Green"], surface.inputs["Roughness"])
        if surface.inputs["Normal"].is_linked:
            normal = surface.inputs["Normal"].links[0].from_node
            if normal.type == "NORMAL_MAP" and normal.inputs["Color"].is_linked:
                normal_image = normal.inputs["Color"].links[0].from_node
                normal_image.image = prepare_normal(normal_image.image, texture_folder / "specimen-normal.jpg")
                normal.inputs["Strength"].default_value = 0.40
        surface.inputs["Metallic"].default_value = 0.13
        surface.inputs["Roughness"].default_value = 0.38
        surface.inputs["Coat Weight"].default_value = 0.22
        surface.inputs["Coat Roughness"].default_value = 0.23
        texture = surface.inputs["Base Color"].links[0].from_socket
        links.new(texture, surface.inputs["Emission Color"])
        surface.inputs["Emission Strength"].default_value = 0.10
    for image in list(bpy.data.images):
        if image.users == 0:
            bpy.data.images.remove(image)
    return obj


def prepare_stage(scene):
    preset = json.loads((ROOT / "tools/blender/style-presets/grow-subsoil.json").read_text())
    colours = preset["palette"]
    stage = collection(scene, "Photo stage")
    studio = collection(scene, "Studio lights")
    cameras = collection(scene, "Cameras")
    world = bpy.data.worlds.new("Forest bounce")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (*srgb("1d3020"), 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.55
    scene.world = world

    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -0.0002))
    floor = bpy.context.object
    floor.name = "Forest sweep"
    move_to(floor, stage)
    material = bpy.data.materials.new("Forest sweep")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    surface = nodes["Principled BSDF"]
    position = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 11
    noise.inputs["Detail"].default_value = 1.0
    palette = nodes.new("ShaderNodeValToRGB")
    palette.color_ramp.elements[0].position = 0.21
    palette.color_ramp.elements[0].color = (*srgb("0f1f10"), 1)
    palette.color_ramp.elements[1].position = 0.83
    palette.color_ramp.elements[1].color = (*srgb("354d22"), 1)
    links.new(position.outputs["Object"], noise.inputs["Vector"])
    links.new(noise.outputs["Fac"], palette.inputs["Fac"])
    links.new(palette.outputs["Color"], surface.inputs["Base Color"])
    links.new(palette.outputs["Color"], surface.inputs["Emission Color"])
    surface.inputs["Emission Strength"].default_value = 0.12
    surface.inputs["Roughness"].default_value = 0.91
    floor.data.materials.append(material)

    area(studio, "Key · upper left", (-0.23, -0.30, 0.40), colours["key"][1:], 8.6, 0.35)
    area(studio, "Fill · right", (0.29, -0.18, 0.22), "e6f3cc", 2.0, 0.46)
    area(studio, "Rim · above and behind", (0.08, 0.20, 0.34), "f9cf74", 7.0, 0.20)

    data = bpy.data.cameras.new("Hero camera")
    camera = bpy.data.objects.new("Hero camera", data)
    cameras.objects.link(camera)
    camera.location = CAMERA_POSITION
    track(camera, CAMERA_TARGET)
    data.type = "ORTHO"
    data.ortho_scale = CAMERA_WIDTH
    data.clip_start = 0.01
    data.clip_end = 220
    scene.camera = camera

    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = 64
    scene.render.resolution_x, scene.render.resolution_y = PREVIEW_SIZE
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -0.2


def finish_poster_materials(obj, scene):
    """Keep the moss matte and bring out the atlas's resin veins in the still."""
    for material in obj.data.materials:
        nodes, links = material.node_tree.nodes, material.node_tree.links
        surface = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
        position = nodes.new("ShaderNodeNewGeometry")
        xyz_axis = nodes.new("ShaderNodeSeparateXYZ")
        links.new(position.outputs["Position"], xyz_axis.inputs["Vector"])
        # The base is a damp moss bed. Save the lacquer highlights for the
        # branches and resin above it.
        for socket, low, high in (("Roughness", 0.73, 0.38), ("Coat Weight", 0.04, 0.39)):
            transition = nodes.new("ShaderNodeMapRange")
            transition.interpolation_type = "SMOOTHSTEP"
            transition.inputs["From Min"].default_value = 0.016
            transition.inputs["From Max"].default_value = 0.047
            transition.inputs["To Min"].default_value = low
            transition.inputs["To Max"].default_value = high
            links.new(xyz_axis.outputs["Z"], transition.inputs["Value"])
            links.new(transition.outputs["Result"], surface.inputs[socket])

        distance = nodes.new("ShaderNodeVectorMath")
        distance.operation = "DISTANCE"
        distance.inputs[1].default_value = NUCLEUS
        links.new(position.outputs["Position"], distance.inputs[0])

        mask = nodes.new("ShaderNodeMapRange")
        mask.interpolation_type = "SMOOTHSTEP"
        mask.inputs["From Min"].default_value = 0.014
        mask.inputs["From Max"].default_value = 0.028
        mask.inputs["To Min"].default_value = 1.0
        mask.inputs["To Max"].default_value = 0.0
        links.new(distance.outputs["Value"], mask.inputs["Value"])

        vein = nodes.new("ShaderNodeMapRange")
        vein.interpolation_type = "SMOOTHSTEP"
        vein.inputs["From Min"].default_value = 0.19
        vein.inputs["From Max"].default_value = 0.63
        vein.inputs["To Min"].default_value = 0.12
        vein.inputs["To Max"].default_value = 1.85
        links.new(surface.inputs["Base Color"].links[0].from_socket, vein.inputs["Value"])

        emission = nodes.new("ShaderNodeMath")
        emission.operation = "MULTIPLY"
        links.new(mask.outputs["Result"], emission.inputs[0])
        links.new(vein.outputs["Result"], emission.inputs[1])
        for link in list(surface.inputs["Emission Color"].links):
            links.remove(link)
        surface.inputs["Emission Color"].default_value = (*srgb("ff9c10"), 1)
        links.new(emission.outputs[0], surface.inputs["Emission Strength"])

    scene.use_nodes = True
    nodes, links = scene.node_tree.nodes, scene.node_tree.links
    render = nodes.get("Render Layers")
    output = nodes.get("Composite")
    glow = nodes.new("CompositorNodeGlare")
    glow.glare_type = "FOG_GLOW"
    glow.quality = "HIGH"
    glow.inputs["Threshold"].default_value = 1.35
    glow.inputs["Strength"].default_value = 0.30
    glow.inputs["Size"].default_value = 0.28
    links.new(render.outputs["Image"], glow.inputs["Image"])
    links.new(glow.outputs["Image"], output.inputs["Image"])


def xyz(point):
    """Convert Blender Z-up vectors to glTF Y-up vectors."""
    return [round(point[0], 6), round(point[2], 6), round(-point[1], 6)]


def track_points(track, count, rng):
    vectors = [Vector(point) for point in track]
    segments = [
        (start, end, (end - start).length)
        for start, end in zip(vectors, vectors[1:])
    ]
    length = sum(segment[2] for segment in segments)
    for index in range(count):
        remaining = length * (index + 0.5) / count
        for start, end, span in segments:
            if remaining <= span:
                point = start.lerp(end, remaining / span)
                yield point + Vector((rng.uniform(-2, 2), rng.uniform(-2, 2)))
                break
            remaining -= span


def write_anchors(obj, scene, out):
    camera = scene.camera
    bpy.context.view_layer.update()
    mesh = BVHTree.FromObject(obj, bpy.context.evaluated_depsgraph_get())
    basis = camera.rotation_euler.to_matrix()
    right, up, forward = (basis @ Vector(axis) for axis in ((1, 0, 0), (0, 1, 0), (0, 0, -1)))
    height = CAMERA_WIDTH * PREVIEW_SIZE[1] / PREVIEW_SIZE[0]
    rng = random.Random(812457)
    points, images = [], []
    search = [(0, 0)] + [
        (r * math.cos(i * math.tau / 12), r * math.sin(i * math.tau / 12))
        for r in (2, 4, 7, 10, 14, 19, 24, 32) for i in range(12)
    ]
    for track_path in LAYER_TRACKS:
        for point in track_points(track_path, 30, rng):
            for dx, dy in search:
                uv = ((point.x + dx) / PREVIEW_SIZE[0], (point.y + dy) / PREVIEW_SIZE[1])
                ray = camera.location + right * ((uv[0] - 0.5) * CAMERA_WIDTH) + up * ((0.5 - uv[1]) * height)
                hit, _, _, _ = mesh.ray_cast(ray, forward)
                if hit is not None:
                    break
            if hit is None:
                raise ValueError(f"No mesh surface beneath neuron marker {point}.")
            points.append(xyz(hit - forward * 0.0014))
            images.append([round(value, 6) for value in uv])
    data = {
        "points": points,
        "uv": images,
        "camera": {"position": xyz(camera.location), "target": xyz(CAMERA_TARGET), "width": CAMERA_WIDTH, "height": height},
    }
    (out / "neural-specimen-anchors.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")


def main():
    args = parse_args()
    out = args.out_dir.resolve()
    out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    specimen = collection(scene, "Specimen")
    obj = prepare_specimen(args.source.resolve(), args.heading, specimen, out / "textures")

    bpy.ops.export_scene.gltf(
        filepath=str(out / "neural-specimen.glb"),
        export_yup=True,
        export_apply=False,
        export_format="GLB",
        export_image_format="AUTO",
        export_animations=False,
    )
    prepare_stage(scene)
    finish_poster_materials(obj, scene)
    write_anchors(obj, scene, out)
    bpy.ops.file.pack_all()
    scene.render.filepath = str(out / "hero.png")
    bpy.ops.wm.save_as_mainfile(filepath=str(out / "neural-specimen.blend"), compress=True)
    bpy.ops.render.render(write_still=True)
    obj.data.calc_loop_triangles()
    print(
        "STUDIO_JSON "
        + json.dumps({
            "objects": [o.name for o in scene.objects],
            "blender_size_m": list(obj.dimensions),
            "triangles": len(obj.data.loop_triangles),
            "glb_bytes": (out / "neural-specimen.glb").stat().st_size,
            "preview": "1152 × 768 EEVEE, 64 samples",
        })
    )


if __name__ == "__main__":
    main()
