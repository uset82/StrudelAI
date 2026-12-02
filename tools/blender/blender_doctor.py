"""Blender environment check for coding agents (run headless).

    blender -b --python tools/blender/blender_doctor.py

Prints one JSON object so an agent can decide a route without guessing:
Blender version, render engines, GPU/Cycles availability, add-on presence
(blender-mcp, 3D-Print Toolbox, glTF/FBX exporters), and the export settings
this repository depends on. Exit code 1 when a required capability is missing.
"""
import json
import platform
import sys

import bpy


def engine_available(identifier):
    """Cycles registers lazily; assigning the engine forces registration, so probe by setting it."""
    scene = bpy.context.scene
    previous = scene.render.engine
    try:
        scene.render.engine = identifier
        return scene.render.engine == identifier
    except TypeError:
        return False
    finally:
        scene.render.engine = previous


def addon_enabled(module):
    return module in {addon.module for addon in bpy.context.preferences.addons}


def cycles_devices():
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                preferences.compute_device_type = backend
            except TypeError:
                continue
            preferences.get_devices()
            found = [device.name for device in preferences.devices if device.type == backend]
            if found:
                return {"backend": backend, "devices": found}
    except Exception:  # noqa: BLE001 - Cycles may be absent on minimal builds
        pass
    return None


report = {
    "blender": bpy.app.version_string,
    "python": platform.python_version(),
    "platform": platform.platform(),
    "background": bpy.app.background,
    "engines": {
        "eevee_next": engine_available("BLENDER_EEVEE_NEXT"),
        "cycles": engine_available("CYCLES"),
        "workbench": engine_available("BLENDER_WORKBENCH"),
    },
    "cycles_gpu": cycles_devices(),
    "addons": {
        "io_scene_gltf2": addon_enabled("io_scene_gltf2"),
        "io_scene_fbx": addon_enabled("io_scene_fbx"),
        "print3d_toolbox": addon_enabled("print3d_toolbox"),
        "blender_mcp": addon_enabled("blender_mcp") or addon_enabled("addon"),
    },
    "units": {"system": bpy.context.scene.unit_settings.system, "scale_length": bpy.context.scene.unit_settings.scale_length},
    "scene_objects": [obj.name for obj in bpy.data.objects],
}

required = ["engines.eevee_next", "addons.io_scene_gltf2"]
missing = [key for key in required if not dict(
    [("engines.eevee_next", report["engines"]["eevee_next"]), ("addons.io_scene_gltf2", report["addons"]["io_scene_gltf2"])]
)[key]]

report["route_2_headless"] = "ok"
report["route_1_mcp"] = "installed" if report["addons"]["blender_mcp"] else "not installed (optional)"
report["missing_required"] = missing
print("BLENDER_DOCTOR " + json.dumps(report))
sys.exit(1 if missing else 0)
