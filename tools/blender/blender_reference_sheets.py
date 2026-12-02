"""Render flat, measurable orthographic reference views of a .blend or .glb.

    blender -b --python tools/blender/blender_reference_sheets.py -- <input> <out_dir> [--name plate]

Writes front / side / top / three-quarter PNGs on a plain neutral background
with flat lighting and no perspective, plus a `views.json` with the pixel scale
(px per metre) and the object bounds. These are the views an agent needs before
writing parts.json: the same scale in every frame, nothing cropped.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if len(argv) < 2:
    print("usage: blender -b --python blender_reference_sheets.py -- <input> <out_dir> [--name label]")
    sys.exit(2)
source, out_dir = argv[0], argv[1]
label = argv[argv.index("--name") + 1] if "--name" in argv else os.path.splitext(os.path.basename(source))[0]
os.makedirs(out_dir, exist_ok=True)

# Fresh scene: no default cube, metric units, no world colour cast.
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.system = "METRIC"
bpy.context.scene.unit_settings.scale_length = 1.0

if source.lower().endswith(".blend"):
    bpy.ops.wm.open_mainfile(filepath=source)
elif source.lower().endswith(".glb"):
    bpy.ops.import_scene.gltf(filepath=source)
else:
    print(f"unsupported input: {source}")
    sys.exit(2)

meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
if not meshes:
    print("no mesh objects to frame")
    sys.exit(1)

# Bounds across every mesh, in world space.
lo = Vector((math.inf,) * 3)
hi = Vector((-math.inf,) * 3)
for obj in meshes:
    for corner in obj.bound_box:
        point = obj.matrix_world @ Vector(corner)
        lo = Vector(map(min, lo, point))
        hi = Vector(map(max, hi, point))
size = hi - lo
centre = (lo + hi) / 2
radius = max(size) / 2 or 0.5

# Neutral studio: flat white world, sun + fill so nothing is in shadow.
world = bpy.data.worlds.new("RefWorld")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 1.0
bpy.context.scene.world = world
for name, rotation in (("Key", (math.radians(50), 0, math.radians(30))), ("Fill", (math.radians(60), 0, math.radians(-120)))):
    light_data = bpy.data.lights.new(name, type="SUN")
    light_data.energy = 2.0 if name == "Key" else 1.0
    light_data.angle = math.radians(30)
    light = bpy.data.objects.new(name, light_data)
    light.rotation_euler = rotation
    bpy.context.scene.collection.objects.link(light)

camera_data = bpy.data.cameras.new("RefCam")
camera_data.type = "ORTHO"
camera_data.ortho_scale = radius * 2.3
camera = bpy.data.objects.new("RefCam", camera_data)
bpy.context.scene.collection.objects.link(camera)
bpy.context.scene.camera = camera

scene = bpy.context.scene
# EEVEE honours film_transparent (Workbench does not); the compositor paints the white plate.
scene.render.engine = "BLENDER_EEVEE_NEXT"
# Workbench renders against its own grey, so render transparent and composite
# onto a plain white plate: the only dependable way to get a white backdrop.
scene.render.film_transparent = True
# AgX tone-maps white to ~197; Standard keeps the plate and material colours exact
# so an agent can measure and sample hex values straight from the sheet.
scene.view_settings.view_transform = 'Standard'
scene.use_nodes = True
tree = scene.node_tree
for node in list(tree.nodes):
    tree.nodes.remove(node)
render_layers = tree.nodes.new("CompositorNodeRLayers")
alpha_over = tree.nodes.new("CompositorNodeAlphaOver")
plate = tree.nodes.new("CompositorNodeRGB")
plate.outputs[0].default_value = (1, 1, 1, 1)
composite = tree.nodes.new("CompositorNodeComposite")
tree.links.new(plate.outputs[0], alpha_over.inputs[1])
tree.links.new(render_layers.outputs["Image"], alpha_over.inputs[2])
tree.links.new(alpha_over.outputs[0], composite.inputs[0])
scene.render.resolution_x = scene.render.resolution_y = 1024
scene.render.image_settings.file_format = "PNG"

# view name -> (camera direction from the subject, "up" hint that is never parallel)
VIEWS = {
    "front": (Vector((0, -1, 0)), (0, 0, 1)),
    "side": (Vector((1, 0, 0)), (0, 0, 1)),
    "top": (Vector((0, 0, 1)), (0, 1, 0)),
    "three_quarter": (Vector((1, -1, 0.8)).normalized(), (0, 0, 1)),
}
written = {}
def projected_extent(direction, up_hint):
    """Largest half-extent of the bounding box seen along `direction` (world units)."""
    right = direction.cross(up_hint).normalized()
    up = right.cross(direction).normalized()
    corners = [Vector((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
    return max(max(abs((c - centre).dot(right)), abs((c - centre).dot(up))) for c in corners)

for name, (direction, up_hint) in VIEWS.items():
    camera_data.ortho_scale = projected_extent(direction, Vector(up_hint)) * 2.25
    camera.location = centre + direction * radius * 4
    if name == "top":
        camera.rotation_euler = (0, 0, 0)
    else:
        forward = (centre - camera.location).normalized()
        camera.rotation_euler = forward.to_track_quat("-Z", "Y").to_euler()
    path = os.path.join(out_dir, f"{label}-{name}.png")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    written[name] = os.path.basename(path)

meta = {
    "label": label,
    "source": os.path.basename(source),
    "views": written,
    "pixels_per_metre": {name: round(1024 / (projected_extent(d, Vector(u)) * 2.25), 2) for name, (d, u) in VIEWS.items()},
    "bounds_m": {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi], "size": [round(v, 4) for v in size]},
    "size_cm": [round(v * 100, 2) for v in size],
}
with open(os.path.join(out_dir, f"{label}-views.json"), "w", encoding="utf8") as handle:
    json.dump(meta, handle, indent=2)
print("REFERENCE_SHEETS " + json.dumps(meta))
