# Prompt library

Copy-paste prompts for each gate. Replace `[VARIABLES]`. Keep the tool names as written for DeepSeek Harness; other agents run the shell equivalent from `SKILL.md`.

A prompt is a brief, not a wish. Name the deliverable, the numbers, the look and the stopping rule.

## 1. Reference and spec

**Orthographic views** (any image tool, or real photos shot straight on):

```text
Orthographic front view of [OBJECT], exactly front-on, no perspective. Plain white background,
flat light, no shadows, no reflections. Same scale as the side and top views. Nothing cut off
at the edges.
```

Repeat for `side` and `top`. Then:

```text
Read front.png, side.png and top.png plus the anchor [REAL DIMENSION, e.g. 12-inch LP = 30.48 cm].
Before modelling anything, write parts.json: every part of the [OBJECT] with its size in metres,
its pivot position from the base centre at z = 0, the part it attaches to, its hex colour and
PBR values (metallic, roughness) and any 0..1 mechanical range with axis and units.
Use the parts.schema.json shape from .agents/skills/blender-3d-workflow/references/parts.schema.json.
Do not model yet.
```

**Validate before geometry**:

```text
Validate parts.json with blender_parts. Report every error and warning in mm, state which ones
change the build, and fix the spec before writing geometry. If a dimension is unknown, ask me
for the real measurement instead of guessing.
```

## 2. Hard-surface build

**One part per round**:

```text
Build part "[PART_NAME]" from parts.json in its own Blender 4.5 Python script under tools/blender/.
Use primitives and modifiers: bevel the hard edges, mirror what is symmetric, array what repeats.
Recalculate normals, keep metres, origin at the base centre, pivot on the true mechanical axis.
No downloaded meshes. Then run blender_inspect at 768 px with front, side, top, three_quarter.
Compare with [REFERENCE] from the same angle and list every difference in cm or mm. Fix and
rerender, maximum 3 rounds.
```

**Assembly check** (numbers and eyes):

```text
Load all parts. For every part print its bounding box, the gap to the part it attaches to
(must be 0.0 mm, nothing floating), any unintended overlaps, unapplied scale, total triangles
and the size against parts.json. Render front, side, top and 3/4; open the contact sheet and
list what is wrong in cm/mm.
```

Run `blender_inspect` with `parts: "parts.json"` for this pass.

**Exploded view**:

```text
Make a deterministic exploded view: move every part outward along the axis it was assembled on,
in assembly order, with even gaps. Keep the camera fixed. Render it and open the image.
```

## 3. Generators and characters

**Buildings as a generator, not ten models**:

```text
Write tools/blender/build_buildings.py: one function per building type (house, shop, tower) with
width, depth, floors, roof type and palette as parameters. Windows and doors placed by rule,
flat procedural colours, 0 mm ground gaps. Build 10 variants from seeds 1..10, line them up on
z = 0, render a 1280x720 row with daylight-archviz and open it.
```

**Street**:

```text
Write tools/blender/build_street.py: a 200 m street with pavements, kerbs, lamp posts every 25 m,
parked cars and trees. Place buildings from build_buildings.py on both sides with different seeds,
no two neighbours the same. Add sun and sky, render at eye height 1.6 m with a 24 mm lens.
```

**Character turnaround**:

```text
Character turnaround sheet: front, side, back. Orthographic, identical height, A-pose with arms
away from the body, legs apart, empty hands. Light grey background, flat even light, no shadows.
```

**Import and clean**:

```text
Import model.glb. Face forward, feet on z = 0, height [1.80] m, apply transforms. Merge duplicate
vertices, recalculate normals, list holes and loose parts. Make a copy at [20000] triangles that
keeps UVs and packed textures. Render front and back and open both.
```

**Rig test**:

```text
Find joints on the front and side renders on a 5 cm grid: hips, spine, neck, head, shoulders,
elbows, wrists, knees, ankles. Build an armature with standard bone names and bind the mesh.
Pose test: arms up, a stride, head turned 45 degrees. Render each pose and name where the mesh
stretches, in cm.
```

## 4. Look

**Choose and apply**:

```text
List the style presets. Choose the one that fits [CONTEXT: in-app product / Garden / external
product / macro detail] and explain the choice in one line. Apply it to [ASSET] with a preview,
then inspect the preview for composition, light direction and material readability.
```

**Hero shot**:

```text
Set up a studio product shot with [PRESET]: seamless [BACKGROUND], one large soft key at 45
degrees left, half-strength fill on the right, warm rim behind. Camera [85] mm at [15] degrees
elevation, slight depth of field on the hero part. Render EEVEE, open it, and list what is wrong
in cm/mm before any Cycles render.
```

**One-variable revision**:

```text
The render is close but [flat / tight / cold / clipped on the brass]. Change exactly one value:
[goal → value from art-direction.md §3]. Rerender only the hero view and show me the pair.
```

**Harsh critique**:

```text
Act as a product art director. Look at contact-sheet.png and the reference. List the five most
consequential defects, ranked, each as a measurement or a concrete change (light, camera,
material, geometry). No compliments. Recommend one fix for this round.
```

**Stop rule**:

```text
If this is the third round on this part, stop and show me the best render with the remaining
defects listed. Do not start a fourth round without new information.
```

## 5. Motion

**Turntable**:

```text
Turntable: rotate the object 360 degrees over 240 frames at 30 fps, smooth start and stop,
camera fixed. Render an EEVEE preview first. If I approve it, render the final in Cycles.
```

**Assembly animation**:

```text
Animate the assembly: start from the exploded view, bring parts in one at a time in reverse
assembly order, 12 frames per part, ease out, a small mechanical settle on the last frame.
Slow camera push-in over the whole clip. EEVEE preview first.
```

**Shot list**:

```text
Write a shot list for a [30]-second film about [STORY]: for each shot the camera position and
lens, what moves, and the length in frames. Wait for my OK. Then build one shot per script,
render each as an EEVEE preview and show me.
```

Validate motion with `animation-quality-gate` before any final render or export.

## 6. Delivery

**Web (StrudelAI / three.js)**:

```text
Export a GLB with export_yup=True, export_apply=False, one node per interactive part with names
kept, packed textures at 1024 px, and no Draco/KTX2/Meshopt. Then run blender_inspect on the
exported file, report triangles, file size and contract warnings, and confirm the node list.
```

**Unity / Unreal**:

```text
Export FBX with mesh, armature and all animations at scale 1.0, Add Leaf Bones off. Import it
back into an empty scene, play every animation, and print bone count, triangle count and height.
```

**Roblox**:

```text
Keep each mesh under 20,000 triangles, apply transforms, export FBX, then reimport and verify
world dimensions because the importer can rescale the file. Report per-mesh triangles and size.
```

**3D print**:

```text
Prepare [OBJECT] for printing: one closed manifold mesh, no holes, no internal faces, walls at
least 2 mm, flat base. Run the 3D-Print Toolbox checks and fix what fails. Export STL in
millimetres, reopen it and report the dimensions.
```

## 7. When it breaks

```text
Parts float or overlap: rebuild parts.json from flat views and run blender_parts, then
blender_inspect with parts.json. Report the exact gap in mm.
```

```text
The script says done but nothing is in the scene: print the object list and every bounding box
at the end, then rerun. Do not add geometry until the report is non-empty.
```

```text
The asset is black or inside-out: check camera position against scene bounds, then recalculate
normals. Report both results before changing materials.
```

```text
The exported size is wrong: apply transforms, keep pivots, re-export, re-import into an empty
scene and measure. Report old and new dimensions in cm.
```
