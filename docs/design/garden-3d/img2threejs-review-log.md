# img2threejs review log — Garden 3D instrument (G2 look-dev)

- **Workflow:** `webdesigner:img2threejs` staged passes plus the `blender-3d-workflow` render-inspect loop (max 3 rounds per part).
- **Reference:** `assets/references/garden-target.webp`.
- **Renders:** `/garden-lab` at 1672×941, headless Edge with SwiftShader WebGL.
- **Numbers before geometry:** `parts.json`.

**PBR evidence.** `analyze_texture.py` was run on reference crops (`scratch/garden3d/img2threejs/crops/`). The palettes were kept and fed the materials. The finish labels were discarded as unreliable at crop sizes this small.

| Crop | Palette |
|---|---|
| Selected sector | `#966e30` `#98661e` `#b48b4c` `#cc9f57` |
| Knob cap | `#c59b53` `#c79f58` `#cda663` `#d3aa62` |
| Olive sector | `#2c3b23` `#314028` `#20311c` |
| Knob skirt | `#221c0a` `#15170c` |
| Seed | `#ad7d33` `#e7c482` `#663f08` |
| Chamber | `#4a670e` `#1b2f02` |
| Moss | `#37361f` `#203013` `#424e35` |

## Pass reviews

| Pass | Focus | Draw calls / tris | Fidelity (agent vision) | Decision | Evidence |
|---|---|---|---|---|---|
| 1 | Blockout + structure: ring, sectors, housing, knobs, plant skeleton, full mock | 68 / 92k | 0.62. Layout ≈ 0.85; instrument geometry ≈ 0.8; materials 0.4 (dull brass, "propeller" knob reflections, brown C♯); plant 0.45 (tiny pod, moss "peas") | refine-code | `checkpoint/pass1-lab-1672x941*.png` |
| 2 | Materials + lighting: broad warm Lightformer env, brass envMap 1.45, amber selected sector, bigger leaves, r 9 seed pod, golden roots | 68 / 93k | 0.70. Knobs now read as satin brass with arcs; C♯ glows amber; plant fuller; rim still dim; moss still pebbly | refine-code | `checkpoint/pass2-lab-1672x941*.png` |
| 3 | Rim bezel profile + env 2.1, moss mound, glass arc, deeper leaves | 68 / 125k | 0.73. Moss and glass improved; rim visible but dimmer than the reference; plant style still bushy | **stop: show the user (3-round cap)** | `checkpoint/pass3-*`, `compare-instrument.png`, `compare-full-1672x941.png`, `diff-full-1672x941.png` |

### Critical features (identity-defining)

| Feature | Score | Note |
|---|---|---|
| Circular brass-rimmed instrument with 12 sectors, C at the top, clockwise | 0.85 | Geometry exact; rim brilliance low |
| Selected sector in brass | 0.8 | — |
| Five brass knobs with green arcs and readouts | 0.85 | — |
| Glass botanical chamber with a living plant around a golden seed | 0.6 | Style gap: bush vs. illustrative large leaves + tendrils |
| Roots and moss at the bottom | 0.65 | — |

**Proposed pass 4, after the user's checkpoint review:**
- Brighter, thicker bezel and inner ring with a specular sweep.
- Convex-lens glass.
- Ovate large-leaf generator plus spiral tendrils.
- Onion-shaped ribbed bulb.
- Darker beveled sectors.
