"""Machined rotary cap seated in a forest-anodised collar."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hardware_scene import build_still, lathe, material, radial_finish


def make_knob_cap(collection, parts):
    collar_spec = parts["Knob_Collar"]
    collar, _ = material(collar_spec)
    lathe(collection, collar_spec, [
        (0, 0), (0.0105, 0), (0.011, 0.0005), (0.011, 0.0008),
        (0.01064, 0.00132), (0.01016, 0.0015), (0.009, 0.0015), (0, 0.0015),
    ], collar, segments=192)

    cap_spec = parts["Knob_Cap"]
    brass, shader = material(cap_spec)
    shader.inputs["Coat Weight"].default_value = 0.15
    shader.inputs["Anisotropic"].default_value = 0.48
    radial_finish(brass, shader, period=0.00016, height=0.0000035, roughness=0.30, strength=0.36)
    lathe(collection, cap_spec, [
        (0, 0), (0.00856, 0), (0.00886, 0.00025),
        (0.009, 0.00058, True), (0.009, 0.00278, True), (0.00892, 0.00316),
        (0.00856, 0.00362), (0.00813, 0.00394), (0.00792, 0.004),
        (0.0075, 0.004), (0.0071, 0.00388), (0.00678, 0.00395),
        (0.0063, 0.00398), (0, 0.00398),
    ], brass, segments=384, knurl_depth=0.00025)


if __name__ == "__main__":
    build_still("knob-cap", __file__, make_knob_cap, key_width=0.71)
