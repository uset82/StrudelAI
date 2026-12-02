"""Product turntable: 360 degrees over N frames, fixed camera, smooth start/stop.

    blender -b <scene.blend> --python tools/blender/blender_turntable.py -- <out_dir> [--frames 240] [--fps 30] [--engine preview|final] [--mp4 out.mp4]

EEVEE preview by default (seconds per frame); `--engine final` renders Cycles.
The rotation eases in and out so the loop reads as a product shot rather than a
spinning top. `--mp4` muxes the PNG sequence through ffmpeg when it is on PATH.
"""
import math
import os
import shutil
import subprocess
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
def arg(name, default):
    return argv[argv.index(name) + 1] if name in argv else default

out_dir = argv[0] if argv else None
if not out_dir:
    print("usage: blender -b scene.blend --python blender_turntable.py -- <out_dir> [--frames N] [--fps N] [--engine preview|final]")
    sys.exit(2)
frames = int(arg("--frames", "240"))
fps = int(arg("--fps", "30"))
engine = arg("--engine", "preview")
mp4 = arg("--mp4", None)

# Rotate every mesh around a shared empty placed at the scene's base centre,
# so the camera never moves and pivots inside the model are untouched.
meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
if not meshes:
    print("no meshes")
    sys.exit(1)
from mathutils import Vector
lo, hi = Vector((math.inf,) * 3), Vector((-math.inf,) * 3)
for obj in meshes:
    for corner in obj.bound_box:
        p = obj.matrix_world @ Vector(corner)
        lo, hi = Vector(map(min, lo, p)), Vector(map(max, hi, p))
pivot = bpy.data.objects.new("TurntablePivot", None)
pivot.location = ((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z)
bpy.context.scene.collection.objects.link(pivot)
for obj in meshes:
    if obj.parent is None:
        obj.parent = pivot
        obj.matrix_parent_inverse = pivot.matrix_world.inverted()

# Ease in/out on the first and last 15% of the cycle, linear in between.
def eased(t):
    ramp = 0.15
    if t < ramp:
        return (1 - math.cos(math.pi * t / ramp)) / 2 * ramp
    if t > 1 - ramp:
        return 1 - (1 - math.cos(math.pi * (1 - t) / ramp)) / 2 * ramp
    return t

scene = bpy.context.scene
scene.frame_start, scene.frame_end = 1, frames
scene.render.fps = fps
pivot.rotation_euler = (0, 0, 0)
pivot.keyframe_insert("rotation_euler", frame=1)
pivot.rotation_euler = (0, 0, math.tau)
pivot.keyframe_insert("rotation_euler", frame=frames + 1)
for fcurve in pivot.animation_data.action.fcurves:
    for key in fcurve.keyframe_points:
        key.interpolation = "BEZIER"
        key.easing = "EASE_IN_OUT"

scene.render.engine = "BLENDER_EEVEE_NEXT" if engine != "final" else "CYCLES"
if engine == "final":
    scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.image_settings.file_format = "PNG"
os.makedirs(out_dir, exist_ok=True)
scene.render.filepath = os.path.join(out_dir, "frame_")
bpy.ops.render.render(animation=True)

if mp4:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        print("ffmpeg not found on PATH; PNG sequence kept")
    else:
        subprocess.run([ffmpeg, "-y", "-framerate", str(fps), "-i", os.path.join(out_dir, "frame_%04d.png"),
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4], check=False)
        print(f"TURNTABLE_MP4 {mp4}")
print(f"TURNTABLE_DONE frames={frames} fps={fps} engine={scene.render.engine}")
