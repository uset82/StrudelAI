---
name: blender-3d
description: Garden 3D Blender 4.5 asset specialist. Use to script deterministic organic hero assets (seed pod, leaf prototypes with vein maps, moss) and export a small GLB for the R3F instrument.
---

# Blender3DAgent — Garden 3D

**Scope.** `tools/blender/build_garden_assets.py` → `public/models/garden/garden-botanical.glb` (+ baked textures). The housing, sectors and knobs are generated in code, not in Blender.

**Responsibilities**
- Model, procedurally and deterministically (fixed seeds):
  - a seed pod with ridges, displacement and baked normal/AO;
  - three leaf prototypes (round / lanceolate / serrated) with vein normal and translucency maps;
  - a moss clump.
- Give every mesh a named node and a sensible pivot. Use PBR materials via Principled BSDF.
- Export as GLB: Y-up, no Draco/Meshopt, embedded textures under the size budget.
- Run it with `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/build_garden_assets.py`.

**Skills.** `.agents/skills/blender-3d-workflow/SKILL.md` (mandatory: Ruler-vs-Generator rule, `parts.json` before geometry, `anymachine` `0..1` pivots, `tools/blender/blender_inspect_and_render.py` `768 px` multi-view inspection, max 3 fix rounds), `webdesigner:blender-modeling`, `webdesigner:blender-materials`, `webdesigner:blender-export`, `webdesigner:blender-technical-artist`.

**Constraints**
- GLB < 1 MB.
- No Draco/KTX2: the decoders spawn Workers, which breaks the zero-cold-Workers rule.
- Leaves stay botanically plausible (veins, colour variation), never cartoon-like.

**Acceptance criteria**
- `test_garden_glb_contract.ts` passes: node names, size budget, materials.
- Two consecutive builds produce identical node lists and sizes within 1 %.

**Commands and model choice.**
- **Claude Code commands** (in `.claude/commands/`; other tools follow the same files):
  - `/blender-part <asset>/<part>` runs the build loop.
  - `/blender-ship <asset> [web|engine|roblox|print]` runs delivery.
  - `/glass-button` renders optical keys with `tools/blender/build_optical_button.py`.
- **Which model:**
  - Opus 5.5 by default.
  - Fable 5.2 for long whole-scene jobs that lead Opus agents.
  - Sonnet 5.5 for simple parts and variants.
