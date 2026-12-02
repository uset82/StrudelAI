"""Optical interface button: build, light and render one key to the fixed product camera.

    blender -b --python tools/blender/build_optical_button.py -- <out_dir> [options]

    --role neutral|commit|alive   role preset (label + body colour), default neutral
    --label "Plant seed"          override the label
    --color "#b9823d"             override the body colour
    --background "#0c130f"        void colour; composited exactly, it never lights the key
    --engine preview|final        EEVEE preview (default) or Cycles with denoising
    --samples N                   render samples (default 32 preview / 192 final)
    --size 1024                   square render size in px
    --glb <path.glb>              also export ButtonBase / ButtonFace / ButtonLabel
    --save-blend <path.blend>     also save the scene
    --font <path.ttf|otf>         label typeface (default Segoe UI, then Arial, then Blender's)
    --rings N --segments M        face mesh density (default 40 x 192, about 18k triangles);
                                  use 18 x 96 for a web GLB, about 6k triangles

Prints one `OPTICAL_BUTTON {json}` line: camera numbers, measured framing, materials and
outputs. Every dimension comes from tools/blender/parts/optical-button.parts.json, so change a
ratio there, not here. The camera relationship is fixed on purpose: every role, label and
colour rendered with this script belongs to one visual family.
"""
import json
import math
import os
import struct
import sys
import zlib

import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

PARTS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "parts", "optical-button.parts.json")
FONT_CANDIDATES = ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf")

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default


out_dir = os.path.abspath(argv[0]) if argv and not argv[0].startswith("--") else None
if not out_dir:
    print("usage: blender -b --python build_optical_button.py -- <out_dir> [--role neutral|commit|alive]")
    sys.exit(2)
role = arg("--role", "neutral")
engine = arg("--engine", "preview")
samples = int(arg("--samples", "32" if engine == "preview" else "192"))
size_px = int(arg("--size", "1024"))
glb_path = arg("--glb")
blend_path = arg("--save-blend")
os.makedirs(out_dir, exist_ok=True)

with open(PARTS_PATH, "r", encoding="utf8") as handle:
    spec = json.load(handle)
optical = spec["optical"]
roles = optical["roles"]
if role not in roles:
    print(f"unknown role '{role}'; choose one of {sorted(roles)}")
    sys.exit(2)
label_text = arg("--label", roles[role]["label"])
color_hex = arg("--color", roles[role]["hex"])
background_hex = arg("--background", roles[role].get("backgroundHex") or optical["studio"]["backgroundHex"])

W = optical["widthMeters"]                               # outer width of the key
T = W * optical["thicknessRatio"]                        # base thickness: 5-7% of the width
HALF_IN = W * optical["innerWidthRatio"] / 2             # inner button is 80-84% of the base
R_OUT = W * optical["outerCornerRatio"]
R_IN = W * optical["innerCornerRatio"]                   # much broader than the outer corners
FILLET = W * optical["filletRatio"]                      # the pillow-like perimeter transition
RISE = W * optical["riseRatio"]
DOME = W * optical["domeRatio"]
BEVEL = W * optical["microBevelRatio"]
SKIRT = optical["skirtMeters"]
mat_cfg = optical["material"]
cam_cfg = optical["camera"]
studio = optical["studio"]


def hex_to_rgb(text):
    text = text.lstrip("#")
    return tuple(int(text[i:i + 2], 16) / 255 for i in (0, 2, 4))


def hex_to_linear(text):
    def channel(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return tuple(channel(c) for c in hex_to_rgb(text))


def clamp(value, low, high):
    return max(low, min(high, value))


# ---------------------------------------------------------------- geometry
def rounded_rect_boundary(angle, half, radius):
    """Where a ray from the centre at `angle` leaves a rounded rectangle (half size, corner radius)."""
    d = Vector((math.cos(angle), math.sin(angle)))
    p = d * (half / max(abs(d.x), abs(d.y)))             # sharp rectangle first
    inner = half - radius
    for _ in range(8):                                    # then push onto the corner arc
        c = Vector((clamp(p.x, -inner, inner), clamp(p.y, -inner, inner)))
        p = c + (p - c).normalized() * radius
    return p


def rounded_rect_sdf(x, y, half, radius):
    """Signed distance to a rounded rectangle; negative inside."""
    qx, qy = abs(x) - (half - radius), abs(y) - (half - radius)
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - radius


def build_base():
    """Outer base: a rounded slab whose outermost edge carries a tiny micro-bevel."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, T / 2))
    obj = bpy.context.active_object
    obj.name = "ButtonBase"
    obj.scale = (W, W, T)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    mesh = obj.data
    weight = mesh.attributes.get("bevel_weight_edge") or mesh.attributes.new("bevel_weight_edge", "FLOAT", "EDGE")
    for edge in mesh.edges:
        a, b = (mesh.vertices[i].co for i in edge.vertices)
        if abs(a.x - b.x) < 1e-9 and abs(a.y - b.y) < 1e-9:        # the four vertical edges
            weight.data[edge.index].value = 1.0
    corner = obj.modifiers.new("Corner", "BEVEL")
    corner.width, corner.segments, corner.limit_method = R_OUT, 24, "WEIGHT"
    micro = obj.modifiers.new("MicroBevel", "BEVEL")
    micro.width, micro.segments, micro.limit_method, micro.angle_limit = BEVEL, 4, "ANGLE", math.radians(40)
    for modifier in (corner, micro):
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def build_face(rings=40, segments=192):
    """Inner button: one continuous pillow whose height follows the distance to its own edge."""
    core_half, core_radius = HALF_IN - FILLET, max(R_IN - FILLET, 0.0)
    inradius = HALF_IN - R_IN                              # inscribed radius of the flat core
    boundary = [rounded_rect_boundary(math.tau * j / segments, HALF_IN, R_IN) for j in range(segments)]
    verts, zones = [], []
    # A skirt that dips into the base, with its own vertices so its steep wall never
    # bends the normals of the fillet foot. It is fully enclosed by the base solid.
    for p in boundary:
        q = p + p.normalized() * SKIRT
        verts.append((q.x, q.y, T - SKIRT))
        zones.append(0.0)
    ring_starts = []
    for k in range(rings):
        t = 1.0 if k == 0 else 1.0 - (k / rings) ** 1.6     # rings crowd toward the fillet
        ring_starts.append(len(verts))
        for p in boundary:
            x, y = p.x * t, p.y * t
            s = -rounded_rect_sdf(x, y, HALF_IN, R_IN)       # inward distance from the inner edge
            if s < FILLET:                                  # pillow fillet: tangent at both ends
                z = T + RISE * (1 - math.cos(math.pi * max(s, 0.0) / FILLET)) / 2
            else:                                           # calm face with a subtle convex dome
                rho = clamp(1 + rounded_rect_sdf(x, y, core_half, core_radius) / inradius, 0.0, 1.0)
                z = T + RISE + DOME * (1 - rho * rho) ** 2
            verts.append((x, y, z))
            zones.append(clamp(s / FILLET, 0.0, 1.0))        # 0 clear edge glass, 1 smoked body
    centre = len(verts)
    verts.append((0.0, 0.0, T + RISE + DOME))
    zones.append(1.0)

    faces = []
    n = segments
    foot = ring_starts[0]
    for j in range(n):                                      # skirt wall up to the fillet foot
        faces.append((j, (j + 1) % n, foot + (j + 1) % n, foot + j))
    for a, b in zip(ring_starts, ring_starts[1:]):
        for j in range(n):
            faces.append((a + j, a + (j + 1) % n, b + (j + 1) % n, b + j))
    last = ring_starts[-1]
    for j in range(n):                                      # fan into the centre vertex
        faces.append((last + j, last + (j + 1) % n, centre))

    mesh = bpy.data.meshes.new("ButtonFaceMesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    if sum(p.normal.z for p in mesh.polygons) < 0:          # normals must face up and outward
        mesh.flip_normals()
    for poly in mesh.polygons:
        poly.use_smooth = True
    attribute = mesh.color_attributes.new(name="zone", type="FLOAT_COLOR", domain="POINT")
    for i, zone in enumerate(zones):
        attribute.data[i].color = (zone, zone, zone, 1.0)
    mesh.color_attributes.active_color_index = 0
    obj = bpy.data.objects.new("ButtonFace", mesh)
    obj.location = (0, 0, 0)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def build_label(text, font_path):
    """The printed label: flat, regular weight, sitting a hair above the glass face."""
    curve = bpy.data.curves.new("ButtonLabelCurve", type="FONT")
    curve.body = text
    curve.size = W * optical["labelSizeRatio"]
    curve.align_x = curve.align_y = "CENTER"
    curve.resolution_u = 8
    for candidate in ([font_path] if font_path else []) + list(FONT_CANDIDATES):
        if candidate and os.path.exists(candidate):
            curve.font = bpy.data.fonts.load(candidate, check_existing=True)
            break
    obj = bpy.data.objects.new("ButtonLabel", curve)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    max_width = W * optical["innerWidthRatio"] * optical["labelMaxWidthRatio"]
    if obj.dimensions.x > max_width:                         # long labels shrink, never wrap
        obj.scale = (max_width / obj.dimensions.x,) * 3
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.active_object
    obj.name = "ButtonLabel"
    obj.location = (0, 0, T + RISE + DOME + optical["labelLiftMeters"])
    return obj


# ---------------------------------------------------------------- materials
def optical_material():
    """One shader for the whole key: the `zone` vertex colour blends clear edge glass into
    the smoked body. Blender 4.5 has no dispersion socket (5.0 adds one), so the edge is
    three glass shaders with slightly different IORs, one per RGB channel, added together."""
    mat = bpy.data.materials.new("Mat_OpticalGlass")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    for node in list(nodes):
        nodes.remove(node)
    output = nodes.new("ShaderNodeOutputMaterial")
    zone = nodes.new("ShaderNodeVertexColor")
    zone.layer_name = "zone"
    tint = hex_to_linear(color_hex)

    body = nodes.new("ShaderNodeBsdfPrincipled")
    # Deep smoked glass for every colour: the body keeps the hue of the button colour but is
    # normalised to one low luminance, so a light tint renders as deep as a dark one.
    luminance = sum(w * c for w, c in zip((0.2126, 0.7152, 0.0722), tint))
    scale = clamp(mat_cfg["bodyLuminance"] / max(luminance, 1e-6), mat_cfg["bodyScaleMin"], 1.0)
    body.inputs["Base Color"].default_value = tuple(c * scale for c in tint) + (1,)
    body.inputs["Roughness"].default_value = mat_cfg["bodyRoughness"]
    body.inputs["IOR"].default_value = 1.5
    body.inputs["Transmission Weight"].default_value = mat_cfg["bodyTransmission"]
    body.inputs["Specular IOR Level"].default_value = 0.2   # the coat carries the glass; the base stays matte
    body.inputs["Coat Weight"].default_value = 1.0
    body.inputs["Coat Roughness"].default_value = mat_cfg["coatRoughness"]

    added = None
    offset = mat_cfg["dispersionIorOffset"]
    lighten = mat_cfg["edgeLighten"]
    for index, channel in enumerate("RGB"):
        glass = nodes.new("ShaderNodeBsdfGlass")
        colour = [0.0, 0.0, 0.0]                             # the base reads a little clearer than the face
        colour[index] = tint[index] * (1 - lighten) + lighten
        glass.inputs["Color"].default_value = tuple(colour) + (1,)
        glass.inputs["Roughness"].default_value = mat_cfg["edgeRoughness"]
        glass.inputs["IOR"].default_value = mat_cfg["edgeIor"] + (index - 1) * offset
        if added is None:
            added = glass
        else:
            add = nodes.new("ShaderNodeAddShader")
            links.new(added.outputs[0], add.inputs[0])
            links.new(glass.outputs[0], add.inputs[1])
            added = add
    # Swap the edge for the body as the vertex colour leaves the perimeter.
    mix = nodes.new("ShaderNodeMixShader")
    links.new(zone.outputs["Color"], mix.inputs[0])
    links.new(added.outputs[0], mix.inputs[1])
    links.new(body.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], output.inputs["Surface"])
    for node in (body, mix):
        node.location = (-200, node.location.y)
    return mat


def print_material():
    mat = bpy.data.materials.new("Mat_BonePrint")
    mat.use_nodes = True
    bone = hex_to_linear(spec["parts"][2]["material"]["hex"])
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = bone + (1,)
    bsdf.inputs["Roughness"].default_value = spec["parts"][2]["material"]["roughness"]
    bsdf.inputs["Specular IOR Level"].default_value = 0.3
    return mat


# ---------------------------------------------------------------- studio
def add_gradient_card(name, light, target):
    """A soft sheen source: a white card whose emission fades radially, so its reflection
    on the flat face is a gradient rather than the hard edge of a flat emitter."""
    side = light["sizeMeters"][0]
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, 0, 0))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (side, light["sizeMeters"][1], 1)
    direction = Vector(light["direction"]).normalized()
    obj.location = target + direction * studio["distanceMeters"]
    obj.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
    obj.visible_camera = False
    mat = bpy.data.materials.new(f"{name}_emitter")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    for node in list(nodes):
        nodes.remove(node)
    output = nodes.new("ShaderNodeOutputMaterial")
    emission = nodes.new("ShaderNodeEmission")
    gradient = nodes.new("ShaderNodeTexGradient")
    gradient.gradient_type = "SPHERICAL"
    coordinates = nodes.new("ShaderNodeTexCoord")
    links.new(coordinates.outputs["Generated"], gradient.inputs["Vector"])
    links.new(gradient.outputs["Fac"], emission.inputs["Strength"])
    # Peak radiance ~1.8x the average of an equal-watt flat light.
    emission.inputs["Strength"].default_value = 1.0
    power = nodes.new("ShaderNodeMath")
    power.operation = "MULTIPLY"
    power.inputs[1].default_value = light["watts"] / (side * light["sizeMeters"][1] * math.pi) * 1.8
    links.new(gradient.outputs["Fac"], power.inputs[0])
    links.new(power.outputs[0], emission.inputs["Strength"])
    links.new(emission.outputs[0], output.inputs["Surface"])
    obj.data.materials.append(mat)
    return obj


def add_area_light(name, light, target, camera_direction):
    """A rectangular studio light aimed at the key from a fixed direction. Directions are
    written in the picture ("picture": what the frame shows) or in the key's own frame
    ("key": aligned with one of its sides, so it rotates with the key)."""
    data = bpy.data.lights.new(name, type="AREA")
    data.shape = "RECTANGLE"
    data.size, data.size_y = light["sizeMeters"]
    data.energy = light["watts"]
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    if light["direction"] == "camera":
        direction = camera_direction.copy()
    else:
        direction = Vector(light["direction"]).normalized()
        if light.get("frame") == "key":                        # the key is rolled in the frame
            direction.rotate(Matrix.Rotation(math.radians(cam_cfg["rollDeg"]), 3, "Z"))
    obj.location = target + direction * studio["distanceMeters"]
    obj.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()   # long side vertical
    obj.visible_glossy = light.get("glossy", True)            # a fill can light without being mirrored
    return obj


def look_rotation(forward, up_hint):
    """Camera rotation with an explicit up vector. The track-to helper aligns up with world
    Z, which is degenerate for a camera looking almost straight down at the key."""
    back = -forward
    up = (up_hint - up_hint.dot(back) * back).normalized()
    right = up.cross(back)
    return Matrix((right, up, back)).transposed().to_quaternion()


def place_camera(scene, target):
    """Product camera: 85-100 mm macro feel, a shallow tilt off perpendicular, straight in
    front. The key itself carries the fixed in-plane rotation, so the lights keep their
    positions in the picture and every render shares one camera relationship."""
    data = bpy.data.cameras.new("OpticalCamera")
    data.lens = cam_cfg["lensMm"]
    data.sensor_width = cam_cfg["sensorMm"]
    data.sensor_fit = "HORIZONTAL"
    data.clip_start = 0.01
    camera = bpy.data.objects.new("OpticalCamera", data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    tilt = math.radians(cam_cfg["tiltDeg"])
    direction = Vector((0.0, -math.sin(tilt), math.cos(tilt)))
    camera.rotation_euler = look_rotation(-direction, Vector((0, 1, 0))).to_euler()
    return camera, direction


def frame_camera(scene, camera, direction, target, points):
    """Set the distance so the key spans `coverage` of the frame, then centre its silhouette."""
    distance = W * 6
    extent, centre_x, centre_y = 1.0, 0.5, 0.5
    for _ in range(8):
        camera.location = target + direction * distance
        bpy.context.view_layer.update()
        xs, ys = zip(*(world_to_camera_view(scene, camera, p)[:2] for p in points))
        extent = max(xs) - min(xs)
        if abs(extent - cam_cfg["coverage"]) < 0.002:
            break
        distance *= extent / cam_cfg["coverage"]
    xs, ys = zip(*(world_to_camera_view(scene, camera, p)[:2] for p in points))
    centre_x, centre_y = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    camera.data.shift_x += centre_x - 0.5
    camera.data.shift_y += centre_y - 0.5
    bpy.context.view_layer.update()
    xs, ys = zip(*(world_to_camera_view(scene, camera, p)[:2] for p in points))
    shifted = ((max(xs) + min(xs)) / 2 - 0.5) ** 2 + ((max(ys) + min(ys)) / 2 - 0.5) ** 2
    if shifted > (centre_x - 0.5) ** 2 + (centre_y - 0.5) ** 2:     # shift sign is platform-stable but verified
        camera.data.shift_x -= 2 * (centre_x - 0.5)
        camera.data.shift_y -= 2 * (centre_y - 0.5)
        bpy.context.view_layer.update()
        xs, ys = zip(*(world_to_camera_view(scene, camera, p)[:2] for p in points))
    return {
        "distanceMeters": round(distance, 5),
        "bboxCoverageX": round(max(xs) - min(xs), 4),
        "bboxCoverageY": round(max(ys) - min(ys), 4),
        "bboxCentre": [round((max(xs) + min(xs)) / 2, 4), round((max(ys) + min(ys)) / 2, 4)],
        "lensMm": cam_cfg["lensMm"], "tiltDeg": cam_cfg["tiltDeg"], "rollDeg": cam_cfg["rollDeg"],
    }


# ---------------------------------------------------------------- render + composite
def enable_gpu():
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                preferences.compute_device_type = backend
            except TypeError:
                continue
            preferences.get_devices()
            if any(device.type == backend for device in preferences.devices):
                for device in preferences.devices:
                    device.use = device.type in (backend, "CPU")
                return backend
    except Exception:  # noqa: BLE001 - Cycles may be absent on minimal builds
        pass
    return None


def srgb_to_linear(value):
    return np.where(value <= 0.04045, value / 12.92, ((value + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(value):
    value = np.maximum(value, 0.0)
    return np.where(value <= 0.0031308, value * 12.92, 1.055 * value ** (1 / 2.4) - 0.055)


def write_png(path, rgb):
    """Minimal PNG writer so the void colour lands byte-exact, independent of colour management."""
    height, width = rgb.shape[:2]
    raw = b"".join(b"\x00" + row.tobytes() for row in rgb.astype(np.uint8).reshape(height, width * 3))
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    with open(path, "wb") as handle:
        handle.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def render_and_composite(scene, path):
    """Render the key on a transparent film, then alpha-over it onto the void colour in
    linear light. The void is a plate, never a world light: the studio stays black."""
    rgba_path = os.path.join(out_dir, "_rgba.png")
    scene.render.filepath = rgba_path
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(rgba_path)
    image.colorspace_settings.name = "Non-Color"             # read the stored display values untouched
    width, height = image.size
    buffer = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(buffer)
    pixels = buffer.reshape(height, width, 4)
    alpha = pixels[..., 3:4]
    linear = srgb_to_linear(np.clip(pixels[..., :3], 0, 1)) * alpha   # straight alpha -> premultiplied
    background = np.array(hex_to_linear(background_hex), dtype=np.float32)
    rgb = linear_to_srgb(linear + background * (1 - alpha))
    flipped = rgb[::-1]                                      # Blender stores rows bottom-up
    write_png(path, flipped * 255 + 0.5)
    mask = alpha[::-1, :, 0] > 0.5
    rows, cols = np.where(mask)
    coverage = (cols.max() - cols.min() + 1) / width
    centre = [(cols.min() + cols.max() + 1) / 2 / width, (rows.min() + rows.max() + 1) / 2 / height]
    # Rotation of the key in the picture: the edge from the left corner to the top corner.
    top, left = np.argmin(rows), np.argmin(cols)
    rotation = math.degrees(math.atan2(rows[left] - rows[top], cols[top] - cols[left]))
    bpy.data.images.remove(image)
    os.remove(rgba_path)
    return {"measuredCoverageX": round(coverage, 4), "measuredCentre": [round(c, 4) for c in centre],
            "measuredRotationDeg": round(rotation, 1)}


# ---------------------------------------------------------------- build
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
scene.unit_settings.scale_length = 1.0

base = build_base()
face = build_face(rings=int(arg("--rings", 40)), segments=int(arg("--segments", 192)))
label = build_label(label_text, arg("--font"))
face.parent = base
label.parent = face
glass = optical_material()
base.data.materials.append(glass)
face.data.materials.append(glass)
label.data.materials.append(print_material())
# The fixed in-plane rotation lives on the key, so the studio stays in picture space.
# It is reset before any export: the shipped nodes are axis-aligned.
base.rotation_euler = (0, 0, math.radians(cam_cfg["rollDeg"]))

world = bpy.data.worlds.new("BlackStudio")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0, 0, 0, 1)   # negative fill: nothing bounces
world.node_tree.nodes["Background"].inputs[1].default_value = 0.0
scene.world = world
target = Vector((0, 0, (T + RISE + DOME) / 2))
camera, direction = place_camera(scene, target)
for name, light in studio["lights"].items():
    if light.get("type") == "gradient":
        add_gradient_card(name, light, target)
    else:
        add_area_light(name, light, target, direction)

scene.render.resolution_x = scene.render.resolution_y = size_px     # framing depends on the aspect
scene.render.resolution_percentage = 100
bpy.context.view_layer.update()
# Frame the key as it stands in the picture, fixed rotation included.
corners = [base.matrix_world @ Vector((sx * W / 2, sy * W / 2, z)) for sx in (-1, 1) for sy in (-1, 1) for z in (0.0, T)]
corners += [base.matrix_world @ Vector((sx * HALF_IN, sy * HALF_IN, T + RISE)) for sx in (-1, 1) for sy in (-1, 1)]
framing = frame_camera(scene, camera, direction, target, corners)

scene.render.film_transparent = True
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.image_settings.color_depth = "8"
try:
    scene.view_settings.view_transform = studio["viewTransform"]
    scene.view_settings.look = "AgX - Medium High Contrast"
except TypeError:
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
device = None
if engine == "final":
    scene.render.engine = "CYCLES"
    device = enable_gpu()
    scene.cycles.device = "GPU" if device else "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
else:
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = samples
    if hasattr(scene, "eevee") and hasattr(scene.eevee, "use_raytracing"):
        scene.eevee.use_raytracing = True
    for mat in (glass,):
        for prop in ("use_raytrace_refraction", "use_screen_refraction"):
            if hasattr(mat, prop):
                setattr(mat, prop, True)

png_path = os.path.join(out_dir, f"optical-button-{role}.png")
measured = render_and_composite(scene, png_path)

outputs = {"png": png_path}
base.rotation_euler = (0, 0, 0)                             # shipped nodes are axis-aligned
if glb_path:
    bpy.ops.object.select_all(action="DESELECT")
    for obj in (base, face, label):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = base
    bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB", use_selection=True,
                              export_yup=True, export_apply=False, export_draco_mesh_compression_enable=False)
    outputs["glb"] = glb_path
if blend_path:
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    outputs["blend"] = blend_path

triangles = {obj.name: sum(len(p.vertices) - 2 for p in obj.data.polygons) for obj in (base, face, label)}
report = {
    "role": role, "label": label_text, "color": color_hex, "background": background_hex,
    "engine": scene.render.engine, "device": device, "samples": samples,
    "sizeMm": [round(v * 1000, 3) for v in (W, W, T + RISE + DOME)],
    "innerWidthRatio": optical["innerWidthRatio"], "thicknessRatio": optical["thicknessRatio"],
    "camera": framing, "measured": measured, "triangles": triangles,
    "objects": [obj.name for obj in bpy.data.objects], "outputs": outputs,
}
print("OBJECTS", [(obj.name, [round(v * 1000, 2) for v in obj.dimensions]) for obj in bpy.data.objects])
print("OPTICAL_BUTTON " + json.dumps(report))
