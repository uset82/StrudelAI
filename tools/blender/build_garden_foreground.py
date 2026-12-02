"""Render the Garden's transparent, shallow-focus corner foliage in Blender."""
import bpy
import math
import random
import numpy as np
from pathlib import Path
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "public/garden"
OUT.mkdir(exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 12
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.render.image_settings.file_format = "WEBP"
scene.render.image_settings.color_mode = "RGBA"
scene.render.image_settings.quality = 90
scene.view_settings.view_transform = "AgX"
scene.world = bpy.data.worlds.new("Forest studio bounce")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.46, .47, .27, 1)
scene.world.node_tree.nodes["Background"].inputs[1].default_value = .25

def surface(name, color, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    node = mat.node_tree.nodes.get("Principled BSDF")
    node.inputs["Base Color"].default_value = (*color, 1)
    node.inputs["Roughness"].default_value = roughness
    return mat, node

# A botanical surface atlas: arched paired lateral veins, fine interstitial veins,
# olive mottling and a narrow, tapering midrib. Independent of camera resolution.
leaf, shader = surface("Ficus cuticle", (.14, .23, .035), .33)
shader.inputs["Coat Weight"].default_value = .23
shader.inputs["Coat Roughness"].default_value = .27
W, H = 256, 512
v, u = np.meshgrid(np.linspace(0, 1, H), np.linspace(-1, 1, W), indexing="ij")
a = np.abs(u)
angle = v - (.120 * a + .040 * a * a) * (1 - .30 * v)
spacing = np.abs((angle * 13 + .5) % 1 - .5)
veins = np.exp(-spacing**2 / .0024) * (1 - a**1.8) * .46
rib = np.exp(-(u / (.021 - v * .013)) ** 2)
noise = np.random.default_rng(121).normal(0, .02, (H, W))
mottled = np.sin(v * 35 + np.sin(u * 11)) * np.cos(u * 23 + v * 15)
value = (.55 + .18 * v + .12 * a + .10 * mottled + noise
         + .13 * np.cos(angle * 13 * math.tau) + veins)
pixels = np.ones((H, W, 4), dtype=np.float32)
for i, (base, highlight) in enumerate(((.15,.34),(.225,.38),(.032,.075))):
    pixels[:, :, i] = np.clip(value * base + rib * highlight, 0, 1)
atlas = bpy.data.images.new("Ficus venation", width=W, height=H, alpha=False, float_buffer=True)
atlas.pixels.foreach_set(pixels.ravel())
texture = leaf.node_tree.nodes.new("ShaderNodeTexImage")
texture.image = atlas
leaf.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
bump = leaf.node_tree.nodes.new("ShaderNodeBump")
bump.inputs["Strength"].default_value = .13
bump.inputs["Distance"].default_value = .016
leaf.node_tree.links.new(texture.outputs["Color"], bump.inputs["Height"])
leaf.node_tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
bark, _ = surface("Green petioles", (.068, .088, .019), .56)

def limb(points, radius, target):
    curve = bpy.data.curves.new("Stem", "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 8
    curve.bevel_depth, curve.bevel_resolution = radius, 2
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for i, (p, co) in enumerate(zip(spline.bezier_points, points)):
        p.co = co
        p.radius = 1 - .75 * i / (len(points) - 1)
        p.handle_left_type = p.handle_right_type = "AUTO"
    obj = bpy.data.objects.new("Twig", curve)
    target.objects.link(obj)
    curve.materials.append(bark)

def blade(start, direction, length, width, rng, target):
    side = Vector((-direction.y, direction.x, 0)).normalized()
    tilt, sweep, curl = rng.uniform(-.55,.55), rng.uniform(-.27,.27), rng.uniform(.14,.4)
    vertices, faces, coordinates = [], [], []
    rows, cols = 23, 11
    for i in range(rows):
        t = i / (rows - 1)
        w = (.012 + math.sin(math.pi * t**.89)**.89) * width
        spine = start + direction * (t * length) + side * (length * sweep * math.sin(t * math.pi))
        spine.z += length * (curl * math.sin(t * math.pi) - .28 * t**3)
        for j in range(cols):
            s = 2 * j / (cols - 1) - 1
            co = spine + side * (w * s)
            co.z += w * (tilt * s - .32 * abs(s)**.65 + .055 * math.sin(t * 19 + s) * s*s)
            vertices.append(co)
            coordinates.append((j / (cols - 1), t))
            if i and j:
                k = i * cols + j
                faces.append((k-cols-1, k-cols, k, k-1))
    mesh = bpy.data.meshes.new("Ficus blade")
    mesh.from_pydata(vertices, [], faces)
    uv = mesh.uv_layers.new()
    for face in mesh.polygons:
        face.use_smooth = True
        for loop in face.loop_indices:
            uv.data[loop].uv = coordinates[mesh.loops[loop].vertex_index]
    mesh.materials.append(leaf)
    target.objects.link(bpy.data.objects.new("Ficus leaf", mesh))

def branch(base, tip, spread, target, rng):
    b, e = Vector(base), Vector(tip)
    bend = Vector((rng.uniform(-.17,.17), .07, .10))
    def at(t):
        return b.lerp(e, t) + bend * math.sin(t * math.pi)
    limb([at(t) for t in (0,.33,.66,1)], .029, target)
    for i in range(9):
        t = .13 + .098 * i
        sign = 1 if i % 2 else -1
        d = Vector((sign * rng.uniform(.66,1), rng.uniform(.02,.66) + .28*t, rng.uniform(-.35,.20))).normalized()
        size = spread * (.56 + .65*(1-t)) * rng.uniform(.82,1.23)
        start = at(t)
        stalk = start + d * size * .12
        limb([start, stalk], .011, target)
        blade(stalk, d, size, size * rng.uniform(.145,.205), rng, target)

def light(name, pos, energy, size, tint):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.shape, data.size, data.color = energy, "DISK", size, tint
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = pos
    obj.rotation_euler = (-obj.location).to_track_quat("-Z","Y").to_euler()
light("Warm overhead softbox", (-2,3,4), 230, 2.2, (1,.96,.75))
light("Garden bounce", (3,0,2), 42, 3.5, (.77,1,.60))
cam = bpy.data.cameras.new("Corner portrait")
camera = bpy.data.objects.new("Camera", cam)
scene.collection.objects.link(camera)
camera.location = (0,0,8)
cam.type, cam.ortho_scale = "ORTHO", 4
scene.camera = camera
for name, dims, specs, seed in [
    ("left", (576,768), [((-1.65,-2.8,.12),(-1.36,.89,0),1.08),
                          ((-.57,-2.65,.35),(-1.22,.40,.37),1.10),
                          ((-1.35,-2.56,.50),(-.51,-1.08,.56),.9)], 833),
    ("right", (768,640), [((2.3,-2.2,0),(1.91,1.48,.22),1.5),
                           ((1.3,-2.15,.18),(1.55,.88,.12),1.35),
                           ((.85,-2.24,.34),(.27,-.46,.5),1.12),
                           ((2.0,-2.31,.45),(.8,-.22,.46),1.25)], 231)]:
    group = bpy.data.collections.new(name)
    scene.collection.children.link(group)
    rng = random.Random(seed)
    for b,e,spread in specs:
        branch(b,e,spread,group,rng)
    scene.render.resolution_x, scene.render.resolution_y = dims
    scene.render.resolution_percentage = 100
    scene.render.filepath = str(OUT / ("foliage-" + name + ".webp"))
    bpy.ops.render.render(write_still=True)
    group.hide_render = True
