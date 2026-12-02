"""Turned platter, grooved vinyl and blank centre label for the live DJ decks."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hardware_scene import build_still, lathe, material, radial_finish


def make_platter(collection, parts):
    rim_spec = parts["Platter_Rim"]
    rim, _ = material(rim_spec)
    brass, brass_shader = material({"material": rim_spec["inlayMaterial"]})
    radial_finish(brass, brass_shader, period=0.00072, height=0.000018, roughness=0.34, strength=0.36)
    lathe(collection, rim_spec, [
        (0, 0), (0.0637, 0), (0.0651, 0.0003), (0.066, 0.00135),
        (0.066, 0.0021), (0.0659, 0.00330), (0.06525, 0.00445),
        (0.0647, 0.0049), (0.0636, 0.0049), (0.06295, 0.00465),
        (0.0623, 0.0042), (0.0601, 0.0042), (0.05955, 0.00448),
        (0.0589, 0.00448), (0.0583, 0.0041), (0.055, 0.0041), (0, 0.0041),
    ], rim, segments=256, inlay=brass, inlay_bands={5, 6, 7, 12})

    vinyl_spec = parts["Vinyl_Record"]
    vinyl, vinyl_shader = material(vinyl_spec)
    vinyl_shader.inputs["Specular IOR Level"].default_value = 0.48
    vinyl_shader.inputs["Coat Weight"].default_value = 0.16
    vinyl_shader.inputs["Coat Roughness"].default_value = 0.34
    radial_finish(vinyl, vinyl_shader, period=0.00061, height=0.000063, roughness=0.26, strength=0.55)
    lathe(collection, vinyl_spec, [
        (0, 0), (0.0561, 0), (0.0565, 0.0003), (0.0565, 0.0006),
        (0.0561, 0.0012), (0.0555, 0.0015), (0.0546, 0.0015),
        (0.051, 0.00140), (0.0504, 0.00127), (0.049, 0.00127),
        (0.0433, 0.00126), (0.0429, 0.00112), (0.0424, 0.00125),
        (0.0363, 0.00123), (0.0359, 0.00109), (0.0354, 0.00122),
        (0.030, 0.00125), (0.029, 0.0015), (0, 0.0015),
    ], vinyl, segments=256)

    label_spec = parts["Centre_Label"]
    label, _ = material(label_spec)
    lathe(collection, label_spec, [
        (0, 0), (0.0288, 0), (0.029, 0.00008),
        (0.02895, 0.00024), (0.0287, 0.0003), (0.0278, 0.0003), (0, 0.0003),
    ], label, segments=192)


if __name__ == "__main__":
    build_still("platter", __file__, make_platter, key_width=0.22)
