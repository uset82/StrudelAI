# QA and shipping

Proof is part of the work. A built asset is a claim; a rendered contact sheet, a measured report and a reopened export are evidence.

## 1. The loop contract

| Round | Action | Gate to pass |
|---|---|---|
| 0 | reference + `parts.json` + `blender_parts` | spec valid, 0 mm gaps, real metres |
| 1 | first build + `blender_inspect` | nothing missing, floor contact, size within 5 mm |
| 2 | fix the largest defect | attachment gaps, silhouette |
| 3 | fix the next defect | material/light readability |
| stop | show the best render + remaining defects | user sign-off |

Maximum 3 fix rounds per part. A fourth round needs new information: a measurement, a reference view, or a user decision.

Render at 768 px with `front, side, top, three_quarter`. Add `explode` for assemblies and `parts` for gap/size checks. Open `contact-sheet.png` every round; do not describe a render you did not open.

### Spec dialects

`blender_parts` accepts both formats in use:

- **Canonical** `parts.schema.json`: metres, `version`, `anchorReference`, `shapeSource`, `sizeMeters`, `pivotBlenderXYZ`, `attachesTo`.
- **Design-doc** dialect (Garden and UI specs): `units.metresPerUnit`, `parent`, `gap_mm`, `shape`/`radius`/`z`, `rig.range01`.

Without the DSH tool, run the same validator from a shell:

```powershell
node -e "import('./plugins/dsh-3d-studio/lib/spec.js').then(m => { const fs = require('node:fs'); console.log(JSON.stringify(m.validatePartsSpec(JSON.parse(fs.readFileSync(process.argv[1], 'utf8'))), null, 2)) })" parts.json
```

## 2. Reading the contact sheet

Quadrants are reading order: top-left `front`, top-right `side`, bottom-left `top`, bottom-right `three_quarter`.

| View | Answers |
|---|---|
| front | width, symmetry, control layout, left/right balance |
| side | depth, silhouette, lid/arm travel, floor contact |
| top | footprint, spacing, alignment, repeated parts |
| three-quarter | the actual product read: materials, light, proportions |

Look for, in this order: missing parts, floating parts, wrong proportions, intersecting parts, unapplied scale, flipped normals, unpacked textures, flat or clipped light.

## 3. Acceptance checklists

**Hard-surface / instrument**

- [ ] every part in `parts.json` exists with its exact node name
- [ ] attachment gaps ≤ 2.5 mm; nothing floats
- [ ] total size within 5 mm of spec on each axis
- [ ] floor offset 0 ± 2.5 mm
- [ ] bevels visible in the three-quarter view; no razor edges
- [ ] knob/fader/lid pivots turn about the true axis at 0, 0.5 and 1.0
- [ ] no z-fighting or coplanar faces on the chassis
- [ ] materials: no sterile flat colour, roughness varied 0.02–0.06

**Character / organic**

- [ ] feet on `z = 0`, height exactly the requested metres
- [ ] scale applied, no non-uniform object scale
- [ ] no holes, no loose islands, normals outward
- [ ] joints on the 5 cm grid, standard bone names
- [ ] 3-pose stretch test rendered (arms up, stride, head turn)
- [ ] clothes follow without candy-wrapper twisting
- [ ] textures packed, UVs preserved after decimation
- [ ] LOD copy under the triangle budget keeps the silhouette

**Environment / street**

- [ ] deterministic seeds reproduced in a second run
- [ ] ground contact everywhere, no prop hovering
- [ ] repeated props arrayed, not hand-placed copies
- [ ] camera at eye height, 24 mm, horizon believable
- [ ] daylight preset: shadow direction consistent across the frame
- [ ] no texture stretching on long props (code them, do not generate them)

**Animation**

- [ ] frame range and fps documented
- [ ] first and last frame match for a loop
- [ ] no flicker or popping at part boundaries
- [ ] camera move motivated, no drift
- [ ] preview approved before any Cycles final
- [ ] `animation-quality-gate` passed

**Product shot**

- [ ] preset applied and named in the report
- [ ] subject dominance target met
- [ ] one light direction, one specular moment per surface
- [ ] no clipped whites, no crushed blacks
- [ ] background sweep covers the horizon
- [ ] the version in the app uses `strudel-hardware` or `grow-subsoil`

## 4. Export contracts

**GLB for StrudelAI (R3F)**

Settings: `export_yup=True`, `export_apply=False` (keeps local pivots), named nodes, `image.pack()` before export, textures ≤ 1024 px, no Draco / KTX2 / Meshopt (their decoders load Workers, which breaks the zero-cold-Worker rule).

Audit after export:

```powershell
& "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background `
  --python tools/blender/blender_studio.py -- report `
  --input public/models/StrudelAI.glb --out-dir scratch/3d-qa/export --views none

node -e "import('./plugins/dsh-3d-studio/lib/glb.js').then(m => console.log(JSON.stringify(m.auditGlb(process.argv[1]), null, 2)))" public/models/StrudelAI.glb
```

Budgets:

| Asset | Max size | Max triangles | Notes |
|---|---|---|---|
| `StrudelAI.glb` turntable | 1.5 MB | 60k | 21 named nodes, pivots preserved |
| Garden botanical | 1.0 MB | 250k high / 120k low | no drei text, no environment preset |
| general web | 1.5 MB | 100k | 1024 px textures |
| draw calls (Garden) | — | — | ≤ 90 |

Run the repo contract test as well: `npx tsx --test test_turntable_glb_contract.ts` or `test_garden_glb_contract.ts`.

**FBX for Unity / Unreal**: mesh + armature + all animations, `Scale = 1.0`, Add Leaf Bones off. Re-import into an empty scene, play every animation, print bone count, triangle count and height.

**FBX for Roblox**: < 20,000 triangles per mesh, transforms applied, re-import and verify world size (the importer can rescale).

**STL for printing**: one closed manifold, no holes, no internal faces, walls ≥ 2 mm, flat base, millimetres. Run 3D-Print Toolbox checks; reopen and report dimensions.

## 5. Report template

Post this with every delivery. It is short, and it prevents "looks done" claims.

```text
Asset:        [name and target format]
Source:       tools/blender/[script].py + parts.json
Renders:      scratch/3d-qa/[asset]/contact-sheet.png (+ hero)
Numbers:      [W x D x H] cm | [n] triangles | [n] nodes | [n] materials | [size] KB
Checks:       blender_parts [valid/warnings] | GLB contract [pass/fail] | repo test [pass/fail]
Known gaps:   [what is still wrong, in cm/mm, or "none observed"]
Not verified: [anything you could not test]
```

## 6. Failure table

| Symptom | Likely cause | Fix |
|---|---|---|
| parts float / overlap | modelled from perspective art | flat views + `parts.json`, `blender_parts`, `blender_inspect --parts` |
| nothing in the scene | build script saved before adding objects, or crashed silently | print object list + bounds at end; check exit code |
| black render | camera inside geometry or no lights | compare camera to bounds; rebuild rig |
| pink materials | unpacked external images | `image.pack()`, re-export |
| weird shading | flipped normals or n-gons | `recalc_face_normals`, triangulate problem faces |
| boolean holes | solver/order | `EXACT`, apply cut, clean, bevel last |
| wrong size after export | unapplied transform or `export_apply=True` with pivots | apply scale to mesh, keep object transforms, re-import and measure |
| size blows past budget | subdivision or 2k textures | decimate, 1024 px, re-pack |
| GLB loads but is dark in three.js | material values for EEVEE, no environment | check roughness/metallic, add lights in the scene |
| clipped white on brass | roughness < 0.10 + near-white albedo | satin brass `#c3a06a`, roughness 0.25–0.32, strip lights |
| clothes stretch on rig | uniform weights | body-region weights, 3-pose test |
| MCP unresponsive | two clients connected | close duplicates, press Connect, or use Route 2 |

## 7. Handoff between agents

- Renders and reports go under `scratch/3d-qa/<your-agent>/<asset>/`; never overwrite another agent's QA folder.
- Share the `.py`, `parts.json`, the contact sheet and the numbers. A render without its script cannot be reproduced.
- Do not reset, checkout or stash another agent's work to make a render reproducible.
- If you change a shared asset (`public/models/*.glb`), run the owning contract test and say so in the handoff.
- Escalate taste decisions to the user; escalate measurements to the reference, not to a guess.
