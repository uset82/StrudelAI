# Blender recipe: build and render the optical key

`tools/blender/build_optical_button.py` builds one key from `tools/blender/parts/optical-button.parts.json`, lights it, frames it with the fixed camera and renders it. It is deterministic: the same inputs give the same picture, which is what makes a set of keys one family.

## 1. Commands

```powershell
$blender = "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"

# Preview, EEVEE, a few seconds
& $blender -b -noaudio --python-exit-code 1 --python tools/blender/build_optical_button.py -- scratch/optical-button --role neutral

# Final, Cycles on the GPU, 1024 px
& $blender -b -noaudio --python-exit-code 1 --python tools/blender/build_optical_button.py -- scratch/optical-button --role commit --engine final --samples 192

# The whole family: run it once per role with the same options
foreach ($role in "neutral", "commit", "alive") { & $blender -b -noaudio --python tools/blender/build_optical_button.py -- scratch/optical-button/family --role $role --engine final }

# A GLB for R3F and the scene file
& $blender -b -noaudio --python tools/blender/build_optical_button.py -- scratch/optical-button --glb scratch/optical-button/optical-button.glb --rings 18 --segments 96 --save-blend scratch/optical-button/optical-button.blend
```

| Option | Meaning |
|---|---|
| `--role neutral\|commit\|alive` | label and body colour from the parts file |
| `--label`, `--color`, `--background` | override the role, for a one-off key |
| `--engine preview\|final` | EEVEE or Cycles (default preview) |
| `--samples N`, `--size N` | render samples and square size (default 32 / 192, 1024) |
| `--glb`, `--save-blend` | also export |
| `--font` | label typeface; default Segoe UI, then Arial, then Blender's |
| `--rings`, `--segments` | face mesh density; 40 x 192 for renders (18k triangles), 18 x 96 for the web (6k) |

Verify the environment first with `tools/blender/blender_doctor.py` (see `blender-3d-workflow`).

## 2. Change numbers in the parts file, not in the script

`optical-button.parts.json` follows the shared `parts.schema.json` (validate it with the `blender_parts` one-liner in `blender-3d-director/references/qa-and-ship.md`), plus one `optical` section:

- **Ratios** of the key width: thickness 6%, inner face 82%, outer corner 7%, inner corner 22%, fillet 14%, rise 2.8%, dome 0.4%, micro-bevel 1.5%.
- **`camera`**: 90 mm lens, 17° tilt, 12° roll on the key (it measures 14° in the picture), 72% frame coverage.
- **`studio.lights`**: softbox, strip, fill, veil. Each has a size, a direction and a power.
- **`material`**: body luminance, roughness, coat, edge glass, dispersion.
- **`roles`**: label and colour for neutral, commit and alive.

The anchor is a 3.6 cm transport key, so the GLB is at real scale.

## 3. How the script builds the key

**Base.** A slab 36 x 36 x 2.16 mm. The four vertical edges are beveled with a 2.5 mm radius (24 segments); every remaining right angle gets a 0.54 mm micro-bevel (4 segments). Everything is smooth-shaded.

**Face.** One mesh whose height follows the distance to its own edge, so the pillow is exact rather than approximated by a bevel modifier:

- Rings are scaled copies of the inner rounded rectangle (82% of the width, 22% corner radius), crowded toward the rim.
- Across the 5 mm fillet the height follows `(1 - cos) / 2`, which leaves the base tangentially and arrives at the face tangentially: no crease in the reflections.
- The flat core carries a dome of `(1 - rho^2)^2` times 0.14 mm, which also ends with zero slope.
- A 0.3 mm skirt dips into the base with its own vertices, so the hidden wall does not bend the normals at the fillet foot.

**Label.** A text object, centred, 9.3% of the key width in size, shrunk if it would exceed 62% of the face width, converted to a mesh and lifted 0.04 mm above the face. It is flat: no extrusion, no glow.

**Material.** One shader for both parts, driven by a `zone` vertex colour that runs from 0 at the rim to 1 on the face:

- Body (zone 1): a dark polymer under a glass coat. Its colour is the button colour normalised to one low luminance (`bodyLuminance`). This is the important rule: without it a light tint such as amber renders as a pastel keycap while olive renders deep.
- Edge (zone 0): clear glass tinted with the button colour. Blender 4.5 has no dispersion setting on any shader (5.0 adds one), so the edge is three glass shaders with IORs of 1.508, 1.52 and 1.532, one per RGB channel, added together. The fringes appear where light bends through the bevel and the walls.

## 4. How the light is placed

Directions are written for the picture, not for the key, because the key is rotated 12° in the frame.

| Light | Size | Direction | Power | Frames |
|---|---|---|---|---|
| `softbox` | 30 x 20 cm | upper left, `[-0.50, 0.42, 0.76]` | 20 W | picture |
| `strip` | 2 x 36 cm, vertical | right and slightly behind the key, `[0.78, 0.28, 0.32]` | 8 W | key (it rotates with the key so the band runs along one side) |
| `fill` | 30 x 30 cm | along the camera | 0.5 W, `glossy: false` | camera |
| `veil` | 50 x 50 cm, radial gradient | upper left, `[-0.55, 0.50, 0.67]` | 0.8 W | picture |

The world is black: negative fill is the absence of a world, not a dark grey one.

Two placements carry most of the look. The softbox has to sit where the fillet normals on the upper-left bisect the view and the light, about 50° up and 50° to the left, or the broad highlight lands on the wrong side. The strip has to be long and vertical on the right-rear, because a camera looking almost straight down only mirrors a side light along a fillet if the light is behind the plane of that side.

The fill is excluded from glossy rays. A frontal fill that is mirrored by the flat face comes straight back to the camera and turns the smoked glass into a flat veil.

## 5. Camera and framing

The camera looks down the Y axis, tilted 17°, with its up vector built explicitly. (The track-to helper aligns "up" with world Z, which is undefined for a camera looking almost straight down; it produced a 31° rotation before this was replaced.)

Framing is solved, not eyeballed: the eight corners of the rotated base and the four corners of the face are projected, the distance is iterated until they span 72% of the width, then the lens shift centres them. Measured on the rendered silhouette, the key fills 69.7% (the corners are rounded), its centre is within 0.6% of the canvas centre and its upper edge rises at 14°.

## 6. The background is composited, not lit

The key is rendered on a transparent film with AgX tone mapping. The script then alpha-overs it onto the background colour in linear light with numpy and writes the PNG itself, so `#0c130f` in the file is `#0c130f` on disk. A world colour would light the key; a compositor plate would be tone-mapped to a different value.

## 7. Read the report

Every run prints one line, `OPTICAL_BUTTON {json}`. Check these fields against the spec:

| Field | Want |
|---|---|
| `measured.measuredCoverageX` | 0.68 to 0.76 |
| `measured.measuredCentre` | both close to 0.5 |
| `measured.measuredRotationDeg` | about 14 |
| `camera.tiltDeg`, `camera.lensMm` | 17, 90 |
| `sizeMm` | `[36, 36, 3.312]` |
| `triangles` | about 18k for a render; about 6k with `--rings 18 --segments 96` |

Then open the PNG. Numbers cannot tell a deep face from a pastel one.

## 8. Export

`--glb` writes three axis-aligned nodes with the rotation removed: `ButtonBase` (root), `ButtonFace` (child, press travel 0 to 1 mm on Z, as `mechanicalControl01` in the parts file) and `ButtonLabel`. `export_yup=True`, `export_apply=False`, no Draco, KTX2 or Meshopt. At 18 x 96 the export is 163 KB, 6.3k triangles, and passes the GLB audit with no forbidden extensions; it uses `KHR_materials_clearcoat` and `KHR_materials_specular`, which three.js reads through `MeshPhysicalMaterial`. Run that audit again after any change before loading the file in R3F.

## 9. Known limits

- The fringes are subtle. Raise `dispersionIorOffset` to 0.03 for a visible effect, and only for external work if it introduces cool colours.
- The outer base reads as dark glass; its tint is most visible along the bevel where the strip lands. On a pure black background it would disappear, which is why the void colour is subsoil and not black.
- EEVEE previews approximate the refraction and the mesh-light veil; judge materials on a Cycles render.
