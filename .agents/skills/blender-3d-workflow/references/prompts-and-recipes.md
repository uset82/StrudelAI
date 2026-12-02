# Blender + Coding Agents — Canonical Prompt & Recipe Library

Use these prompts verbatim or adapted to the target asset when driving subagents (`blender-3d`, `threejs`, `visual-qa`), Codex, Claude Code, ZCode, or Antigravity.

---

## 1. Orthographic Reference Generation & `parts.json` Spec

### 1A. Flat Orthographic Views (for Image Generators)
> Orthographic front view of `[OBJECT]`, exactly front-on, no perspective. Plain white background, flat light, no shadows, no reflections. Same scale as the side and top views. Nothing cut off at the edges.

*(Repeat for `side view` and `top view`.)*

### 1B. Numbers Before Geometry (`parts.json`)
> Read `front.png`, `side.png` and `top.png` (and reference `[ANCHOR_DIMENSION]`). Before modelling anything, write `parts.json`: every part of `[OBJECT]` with its size in cm and metres, its pivot position from the base centre (`z = 0`), its hex colour and PBR material (`metallic`, `roughness`), which parent part it attaches to (`0 mm` gap), and any `0..1` mechanical motion range. Show me the list and wait for approval if ambiguous.

---

## 2. Hard-Surface Part-by-Part Loop & `anymachine` Mechanical Rigs

### 2A. Single Part Builder (Max 3 Rounds)
> Build part `"[PART_NAME]"` from `parts.json` in a standalone Blender 4.5 Python script. Use clean primitives and modifiers: bevel hard edges so light catches chamfers, mirror what is symmetric, array what repeats. Recalculate normals. No downloaded meshes. Render a `768 px` EEVEE preview next to the reference from the same camera angle and list every dimensional or material difference in cm/mm. Fix and rerender, max 3 rounds.

### 2B. Full Assembly Verification (Numbers + Multi-View Renders)
> Run `tools/blender/blender_inspect_and_render.py` on the assembled model against `parts.json`. Print every part's bounding box, the gap to the part it attaches to (must be `0.0 mm`, nothing floating), any unintended overlaps, non-unit scales, total triangle count, and file size. Render orthographic `front`, `side`, `top`, and `3/4` studio views and inspect all four images.

### 2C. Exploded View Shot
> Make a deterministic exploded view (`--explode 0.08`): move every part outward along its assembly axis in assembly order with even gaps, keeping the studio camera fixed. Render `1280×720` EEVEE preview first.

### 2D. `apekshik/anymachine` 0–1 Normalized Mechanical Rig Contract
> Expose every movable part (`Knob_*`, `Pitch_Fader`, `Pad_*`, `Tonearm`, `Platter`, hinges, or botanical joints) with its local origin centered on the true mechanical pivot and a normalized `u ∈ [0, 1]` parameter mapped linearly to `[minRad, maxRad]` or `[minMeters, maxMeters]`, verified at `u = 0`, `u = 0.5`, and `u = 1.0` with zero mesh tearing or off-axis wobble.

---

## 3. Procedural Architecture, Props & Botanical Generators

### 3A. Parameterized Asset Generator
> Write `generator.py`: one pure function per asset archetype with `seed`, `width`, `depth`, `height`, and palette/material parameters. Place sub-features by deterministic rules. Generate 10 variants from seeds `1..10`, line them up on `z = 0`, render a `1280×720` row preview, and inspect it.

---

## 4. Characters & Sculpted Hero Assets (Generator -> Blender Clean & Rig)

### 4A. Turnaround Sheet Prompt
> Character turnaround sheet: front, side, back. Orthographic, identical height, A-pose with arms away from body, legs apart, empty hands. Light grey background, flat even light, no shadows.

### 4B. Import, Clean & Decimate
> Import `raw_model.glb` in Blender 4.5. Orient `-Y` forward, place feet at `z = 0`, scale to `[HEIGHT_M]` m, apply transforms (`scale = 1,1,1`). Merge duplicate vertices (`0.0001 m`), recalculate outside normals, report holes and loose islands, and create a web/game LOD under `[TRI_BUDGET]` triangles preserving UVs and packed textures. Render front and back views.

### 4C. Grid Joint Detection & Stretch Test
> Place armature joints using front and side orthographic renders on a `5 cm` grid (`hips`, `spine`, `neck`, `head`, `shoulder.L/R`, `elbow.L/R`, `wrist.L/R`, `knee.L/R`, `ankle.L/R`), bind weights by body region, and render 3 pose tests (arms raised, walking stride, head turned `45°`) to check for cloth/joint stretching.

---

## 5. Studio Materials, 3-Point Lighting & Product Shot

### 5A. Procedural PBR + 3-Point Product Shot
> Assign every part a procedural Principled BSDF material (anodized aluminum, radial spun gold, matte elastomer, smoked glass) with subtle roughness variation and packed procedural maps where needed. Set up a 3-point studio shot: seamless dark background (`#0c1410` for StrudelAI Grow), large soft `45°` key light, half-strength opposite fill light, warm rim backlight, `50–85 mm` camera. Render an EEVEE preview first, inspect for specular clipping or harsh wall shadows, and adjust one light at a time.

### 5B. 360° Turntable Showcase Video
> Rotate the assembly `360°` around `Z` over `240` frames at `30 fps` with smooth Bezier ease-in/out and fixed camera. Render an EEVEE preview strip first; render Cycles GPU + denoiser only after approval.

---

## 6. Animation & Shot Lists

### 6A. Reverse-Exploded Assembly Animation
> Start from the exploded view and animate each part sliding into place in reverse assembly order: `12` frames per part, cubic ease-out with `3%` subtle mechanical settle, slow camera push-in. Render EEVEE preview first.

### 6B. Multi-Shot Sequence
> Write a numbered shot list (`shotId`, camera XYZ + focal length, subject motion, frame range) and wait for approval. Then write one `.py` script per shot, render EEVEE previews, inspect, and render Cycles finals only after sign-off.

---

## 7. Export & Round-Trip Verification

### 7A. StrudelAI WebGL / R3F GLB Export
> Export `public/models/[NAME].glb` with `export_yup=True`, `export_apply=False` (keeping local mechanical pivots), one named node per interactive component, packed textures `<= 1024 px`, and **zero Draco/KTX2/Meshopt compression** (preserving `0` cold-load Web Workers). Run `node --import tsx --test test_[name]_glb_contract.ts` and print exact KB size and triangle count.
