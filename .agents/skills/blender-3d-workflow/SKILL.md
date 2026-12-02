---
name: blender-3d-workflow
description: End-to-end AI + Blender 4.5 3D engineering workflow for Antigravity, Codex, Claude Code, ZCode, and DeepSeek. Covers Route 1 (Blender MCP live viewport) and Route 2 (headless blender -b Python scripts), the Ruler-vs-Generator decision rule, orthographic measurement + parts.json before geometry, part-by-part hard-surface modeling, apekshik/anymachine 0-1 mechanical parameter rigs, procedural generators, character rigging, 3-point studio lighting (EEVEE preview -> Cycles final), animation shot lists, Web GLB / FBX / STL export, and max-3-round visual render inspection.
---

# Blender 4.5 + Coding Agents 3D Workflow (`blender-3d-workflow`)

Mandatory operational playbook for **Antigravity (`AG`)**, **Codex (`CX`)**, **Claude Code (`CL`)**, **ZCode (`ZC`)**, and **DeepSeek (`DS`)** whenever creating, editing, lighting, rigging, animating, or exporting 3D assets in this repository.

---

## Quick Start (verify, then route)

- **Verify first, every session:** `blender -b --python tools/blender/blender_doctor.py` prints one `BLENDER_DOCTOR` JSON line (engines, GPU, add-ons, route availability) and exits non-zero if a required capability is missing. Field table: `references/setup-and-tooling.md`.
- **Measurable references:** `blender -b --python tools/blender/blender_reference_sheets.py -- <model.glb> <out_dir> --name label` renders front / side / top / three-quarter orthographic views on a true white plate with `Standard` colour management and writes `views.json` with pixels-per-metre and bounds in cm. Measure parts on these sheets before writing `parts.json`.
- **Turntable:** `blender -b <scene.blend> --python tools/blender/blender_turntable.py -- <out_dir> --frames 240 --fps 30 [--engine final] [--mp4 out.mp4]` rotates the whole model about its base centre with a fixed camera and eased start/stop.
- **Routing card:** section 4 of `references/setup-and-tooling.md` maps a request to one of the seven workflows in one read. Art direction with no named object is a **stop and ask**, not a guess.

---
## 0. Workspace Blender Setup (Configure Once, Use Everywhere)

- **Windows Blender 4.5 Binary (Route 2 — Headless Background Default):**
  ```powershell
  & "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/<script>.py
  ```
  *(On macOS: `/Applications/Blender.app/Contents/MacOS/Blender`; on Linux: `blender`.)*
- **Route 1 — Interactive Blender MCP (Live Viewport Debugging):**
  - Add-on: `https://github.com/ahujasid/blender-mcp` (`Edit > Preferences > Add-ons > Install from Disk > addon.py`, press `N` -> `BlenderMCP` -> `Connect`).
  - CLI registration: `claude mcp add blender uvx blender-mcp`
  - Sanity check: list scene objects before editing; save `.blend` before live Python execution. Only **one** agent session can hold the live Blender MCP socket at a time — use **Route 2 (`blender -b`)** for automated builds, multi-agent runs, and CI verification.
- **Scene Conventions (Non-Negotiable):**
  - **Units:** Metres (`METRIC`, `scale_length = 1.0`), real-world physical dimensions.
  - **Axes:** Blender uses **Z-up** (`+X` right, `+Y` back, `+Z` up). Origin at **base centre** (`z = 0` on the floor/desk). glTF/GLB export (`export_yup=True`) converts `(x, y, z)` -> Three.js `(x, z, -y)`.
  - **Modular Scripts:** Keep every build or part step in deterministic `.py` scripts under `tools/blender/` so any change can be re-run cleanly from scratch.
  - **Mandatory Visual Render Loop:** After **every** geometry, material, or camera change, render at least a **`768 px` EEVEE preview** (using `--render-preview` or `tools/blender/blender_inspect_and_render.py`), **open and inspect the rendered PNG**, list concrete discrepancies in `cm`/`mm`, and fix in **at most 3 rounds per part** before stopping to show the user.

---

## 1. The One Rule: Code vs. 3D Generator vs. Human Judgment

Before writing a single line of Python, classify every shape:

```text
Could you measure it with a ruler?
  ├─ YES ──▶ AGENT + BLENDER PYTHON CODE
  │          (turntables, synths, consoles, knobs, pads, enclosures, furniture, cars, buildings, streets)
  └─ NO  ──▶ Would you have to sculpt it?
               ├─ YES ──▶ 3D GENERATOR (Tripo / Hunyuan3D) -> BLENDER PYTHON CLEAN, RIG & ANIMATE
               │          (faces, creatures, organic cloth folds, sculpted figurines)
               └─ NO  ──▶ HUMAN / LEAD DESIGN CALL
                          (art direction, mood, lighting temperature, final approval)
```

- Never sculpt organic characters from raw `bmesh` primitives (they look like toy robots).
- Never feed long rectilinear hard-surface hardware or buildings to image-to-3D generators (they return lumpy, square-warped meshes without clean mechanical pivots).
- Combine both when needed (e.g., procedural deterministic wood/hardware in code + displaced/baked organic hero meshes).

---

## 2. Numbers Before Geometry (`parts.json` / `orthographic-spec.json`)

Perspective AI concept art hides depth and warps proportions. Never guess coordinates from perspective art alone:

1. **Obtain or establish flat orthographic views** (`front`, `side`, `top` — plain background, flat light, zero perspective, matching scale).
2. **Anchor to a known physical dimension** (e.g., 12-inch vinyl LP = `30.48 cm` diameter, standard rack unit = `48.26 cm`, credit card = `85.6 × 54 mm`, studio console width = `70.0 cm`).
3. **Write `parts.json` (or `orthographic-spec.json`) BEFORE modeling** — see [parts.schema.json](references/parts.schema.json):
   - Every part's name, size in `cm`/`m`, local pivot position from base centre, parent part it attaches to (`gap = 0.0 mm`, nothing floating!), PBR material + hex + roughness, and optional `0..1` mechanical rig parameter (`anymachine` convention).

---

## 3. The 7 Production Workflows

Detailed copy-pasteable prompts for all 7 workflows live in [prompts-and-recipes.md](references/prompts-and-recipes.md).

### Workflow 1 & 2 — Hard-Surface Objects (Part-by-Part + Assembly Check + `anymachine` Rigs)
- **One part per script/iteration** for complex assemblies so context never fills with stale screenshots.
- Use clean primitives + modifiers (`bevel` hard edges so specular highlights catch every chamfer, `mirror` symmetry, `array` repeats). Recalculate normals (`bmesh.ops.recalc_face_normals`).
- **Mechanical Rigging (`apekshik/anymachine` pattern):**
  - Every moving control (rotary knob, linear fader, spring pad, hinged lid, tonearm gimbal, robotic joint) must have its **local origin placed directly on its physical pivot axis** and map cleanly to a normalized **`0..1` parameter** (with explicit min/max radians or metres in `parts.json`).
- **Assembly Check by Numbers + Eyes:**
  Run `tools/blender/blender_inspect_and_render.py` to print part bounds, attachment gaps (`0 mm` tolerance — zero floating parts, zero unintended intersections), triangle count, and render **Front, Side, Top, and 3/4** views (`+ optional --explode` exploded view).

### Workflow 3 — Procedural Generators (Buildings, Forests, Botanical Variants, Streets)
- Never hand-model 10 copies. Write parameterized Python generator functions (`seed`, `width`, `depth`, `variant`) with deterministic seeds so 10–1,000 non-repeating variants can be generated, lined up, and rendered in one pass.

### Workflow 4 — Characters & Organic Assets (Generator -> Clean -> Rig -> Body-Part Weights)
1. Generate orthographic A-pose turnaround (`front`, `side`, `back`, arms away from body, empty hands, flat light).
2. Generate base mesh (`Tripo` / `Hunyuan3D`) -> import `.glb` into Blender -> face forward, feet at `z = 0`, real height in metres, apply transforms, merge duplicate vertices, recalculate normals, decimate web/game copy while preserving UVs/textures.
3. Place armature joints on a `5 cm` grid from front/side renders, bind weights by body part, and run a **3-pose stretch test** (arms up, stride, head turn) before animating.

### Workflow 5 — Procedural Materials, 3-Point Studio Lighting & Product Shots
- **Materials:** Prefer procedural Principled BSDF materials or compact packed procedural textures (`img.pack()`) with subtle roughness variation (`0.22–0.56`) so nothing looks like sterile CG plastic or clips to jagged `#ffffff` white.
- **Classic 3-Point Studio Product Setup:**
  - Seamless dark backdrop (in StrudelAI Home/Garden: Grow forest-subsoil `#0c1410`, **zero cold blue**).
  - **Key Light:** Large soft area light at `45°` left.
  - **Fill Light:** Half-strength (`50%`) soft area light on the opposite side.
  - **Rim Light:** Warm backlight separating edges and chamfers from the backdrop.
  - **Camera:** `35–85 mm` lens depending on full-console vs hero macro framing.
- **Adjust lighting one variable at a time** ("key light larger and closer", "rim light warmer") rather than scrapping the rig.
- **Render Engine Rule:**
  - **`BLENDER_EEVEE_NEXT` (`sec/frame`):** Use for every iterative `768 px` / `1280×720` check and animation preview.
  - **`CYCLES` GPU + Denoising (`min/frame`):** Use only after the EEVEE preview is approved.

### Workflow 6 — Animation, Turntable Loops & Short Films
- **Product Turntable:** 360° rotation over `240` frames at `30 fps`, Bezier ease-in/out, fixed camera -> EEVEE preview first -> Cycles final.
- **Exploded Assembly Animation:** Start from exploded view along assembly axes -> bring parts home in reverse order (`12` frames/part, ease-out + subtle overshoot).
- **Short Films:** Write a frame-accurate **Shot List** first (camera position, focal length, subject motion, frame count) -> get approval -> 1 script per shot -> EEVEE previews -> Cycles final.

### Workflow 7 — Target Export Matrix & StrudelAI WebGL Constraints

| Target | Format | Mandatory Post-Export Checks |
| :--- | :--- | :--- |
| **StrudelAI Web (Three.js / R3F)** | **`.glb`** | `export_yup=True`, `export_apply=False` (preserve local pivots!), 1 named node per interactive part, packed textures `<= 1024 px`, **NO Draco / NO KTX2 / NO Meshopt** in StrudelAI (decoders spawn Web Workers and violate the `0` cold-load Worker rule!), verify with `test_*_glb_contract.ts` (`< 1.5 MB` Turntable, `< 1.0 MB` Garden). |
| **Generic Web** | **`.glb`** | Modifiers applied, `< 100k` tris, `1024 px` textures, print raw vs compressed file sizes. |
| **Unity / Unreal Engine 5** | **`.fbx`** | Mesh + armature + animations, `Scale = 1.0`, `Add Leaf Bones = Off`; re-import into empty scene to verify bone count, tri count, and height. |
| **Roblox** | **`.fbx`** | `< 20,000` triangles per mesh; re-verify world dimensions after import. |
| **3D Printing** | **`.stl`** | Single manifold closed mesh, zero holes, zero internal faces, wall thickness `>= 2.0 mm`, flat base, exported in `mm`. |

---

## 4. "When It Breaks" — Fast Diagnostic Table

| Symptom | Root Cause & Immediate Fix |
| :--- | :--- |
| **Parts float in mid-air or intersect** | Modeled from perspective art without numbers -> build/fix `parts.json` from flat orthographic views and run `blender_inspect_and_render.py` gap check. |
| **Agent says "done" but scene/mesh is missing** | Always print `[obj.name for obj in bpy.data.objects]` + bounding boxes at the end of every script. |
| **Context bloats / forgets early parts** | Build 1 part per script; render `768 px` previews; max 3 fix rounds per part. |
| **Black faces or weird inside-out shading** | Flipped normals -> run `bmesh.ops.recalc_face_normals(bm, faces=bm.faces)`. |
| **Pink/magenta materials in render or GLB** | Unpacked external image -> call `image.pack()` before saving `.blend` or exporting `.glb`. |
| **Pure white jagged edges on gold/metal in WebGL** | Mirror roughness (`< 0.10`) + near-white albedo (`#f7efe0`) + overhead mirror softbox -> use warm satin metal (`#d89d46`, `roughness = 0.25..0.32`), spun-metal texture, and off-axis strip lights. |
| **Solid black render** | Camera inside mesh or missing lights -> check camera world XYZ vs scene bounding box and add 3-point area lights. |
| **Boolean leaves holes / bad shading** | Use `EXACT` solver, apply cut first, clean vertices, then bevel last. |
| **Wrong size or broken pivots after export** | Keep `export_apply=False` for pivoted child parts while baking scale into mesh vertices (`bmesh.ops.transform`), never leaving unapplied object `scale != (1,1,1)`. |
| **Blender MCP stops responding** | Close duplicate client sessions (only 1 MCP client allowed) and click `Connect` in Blender's `N` panel, or switch to Route 2 (`blender -b`). |
