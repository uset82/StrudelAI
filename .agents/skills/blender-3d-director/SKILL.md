---
name: blender-3d-director
description: Directs 3D work in StrudelAI end to end - what to build in code versus a generator, which look to commit to, the build/render/inspect loop with the blender_* tools, animation gates, and verified GLB/FBX/STL delivery. Complements blender-3d-workflow with art direction and review standards. Pair with strudel-visual-style for product surfaces.
---

# Blender 3D Director (`blender-3d-director`)

This is the taste-and-gates layer above `blender-3d-workflow`. Load both when the task is to make a 3D asset, a render, an animation or an exported model. The workflow skill owns geometry rules (units, `parts.json`, `anymachine` pivots, export settings). This skill owns **what to make, what it should feel like, and how to prove it is right**.

`strudel-visual-style` owns the product palette and material system. For anything that appears inside Home, Studio, Garden or OLED, read it before choosing a look.

## 0. Route the request before opening Blender

| The ask | Route | First action |
|---|---|---|
| "make a console / case / knob / phone / street" | Agent + Blender Python | flat views, then `parts.json` |
| "make a face / creature / cloth / organic prop" | 3D generator, then Blender clean/rig | turnaround sheet, then import |
| "make it look like this" | Art direction | pick a preset, name the reference frame |
| "make it move" | Animation | shot list before any keyframe |
| "export it for the site / a game / printing" | Delivery | run the export contract check first |

If the request is ambiguous between two rows, say which two and which one you are taking. Do not start geometry from a perspective-only reference.

## 1. The five gates

1. **Intent.** Deliverable (still, loop, film, GLB, FBX, STL), audience, platform and size budget. Write one line each before modelling.
2. **Shape source.** Ruler-measurable → code. Sculpted → generator. Taste → the user. Mixed scenes are normal: generated hero, coded set.
3. **Numbers.** `parts.json` (or `orthographic-spec.json`) validated with `blender_parts` before the first mesh. 0 mm gaps, real metres, origin at base centre.
4. **Look.** One preset, one hero angle, three reference images. Commit in writing; do not re-litigate the look mid-build.
5. **Proof.** Build → render → inspect the contact sheet → fix, at most 3 rounds per part. Then ship with a contract check and a reopened export.

Skipping gate 3 costs a rebuild. Skipping gate 5 ships a model nobody looked at from the side.

## 2. The loop, with tools

DeepSeek Harness exposes four typed tools; every other agent runs the same engine as shell commands.

| Tool | Purpose | Shell equivalent (Codex / Claude / ZCode / Antigravity) |
|---|---|---|
| `blender_run` | headless build script, returns exit code + `STUDIO_JSON` | `blender -b -noaudio --python-exit-code 1 --python <script.py> -- <args>` |
| `blender_inspect` | facts + 4 EEVEE views + contact sheet + GLB audit | `node tools/blender/contact_sheet.mjs` after `blender_studio.py report` |
| `blender_style` | apply a look, save `.blend`, hero preview | `blender_studio.py style --preset-json tools/blender/style-presets/<id>.json` |
| `blender_parts` | validate `parts.json` (both dialects) | `node` one-liner in [references/qa-and-ship.md](references/qa-and-ship.md) |

The loop is always the same:

1. `blender_run` — build one part or one scene change. Keep the step in its own `.py` under `tools/blender/`.
2. `blender_inspect` — at 768 px with `front, side, top, three_quarter`; add `explode` for assemblies, `parts` for gap/size checks.
3. **Open the contact sheet image.** Quadrants are reading order: top-left `front`, top-right `side`, bottom-left `top`, bottom-right `three_quarter`.
4. List at most three defects, each in `cm`/`mm` ("left pad sits 4 mm proud", "tonearm misses the gimbal by 7 mm"). Rank by consequence, not by ease.
5. Fix the cause, not the render. Re-run the same two calls. Stop at 3 rounds per part and show the user what is still wrong.

Do not accept a part from stdout alone, and do not describe a render you did not open.

## 3. Commit to a look

The catalog lives in `tools/blender/style-presets/*.json` and is shared by every agent. `blender_style` with no preset lists it.

| Preset | Use it for | Not for |
|---|---|---|
| `strudel-hardware` | every product surface inside the app: subsoil, forest aluminium, brass, chlorophyll | mood experiments |
| `grow-subsoil` | Garden botanical instrument, leaf and soil assets | synthetic hardware |
| `studio-night` | default product shot for external work | bright catalog pages |
| `studio-paper` | light hardware, packaging, e-commerce | dark scenes |
| `nocturne-brass` | macro mechanism reveals, exploded stills | full-console framing |
| `oled-tech` | screens, firmware, the Studio workstation | daylight scenes |
| `clay-diorama` | concepts, cutaways, playful explainers | metal studies |
| `chrome-futurism` | speculative hardware, automotive | Home / Garden / OLED chrome |
| `film-noir` | mood stills, title frames | product truth |
| `daylight-archviz` | streets, buildings, interiors | night scenes |
| `neon-dusk` | music visuals and key art | product surfaces in the app |

Rules that keep renders from looking generated:

- **One light direction.** Key upper-left, fill opposite at half, rim behind. Never mix.
- **One specular moment per surface.** Brass gets the rim; glass gets the sheen; nothing else glints.
- **Two hues plus neutral.** A third saturated colour means the palette failed.
- **Subject dominance 55–70%** of the frame for a hero; 85–100% for a detail.
- **Lens by purpose**: 24 mm environment, 35 mm context, 50 mm human-scale, 85 mm product, 100 mm macro. Do not correct a bad angle with a longer lens.
- **Change one variable per round**: "key bigger and closer", "rim warmer", "camera 10° lower". Never re-set the whole rig after one bad frame.

Full recipes: [references/art-direction.md](references/art-direction.md).

## 4. Build contract

- Metres, `METRIC`, `scale_length = 1.0`, Z-up, origin at base centre `z = 0`.
- Every movable part has its local origin on the true mechanical axis and a normalized `0..1` control range (`anymachine`).
- One part per script; deterministic seeds; no downloaded meshes for hard-surface work.
- Bevel hard edges, mirror symmetry, array repeats, recalculate normals.
- Print the object list and bounds at the end of every build script; a silent script is a failed build.
- Keep `parts.json` next to the build script and update it when dimensions change, not after.

## 5. Animation

Animation is direction, not just keyframes: say what moves, when, how fast, and what the camera does.

- Product loop: 240 frames at 30 fps, full 360°, ease-in/out, fixed camera, EEVEE preview first.
- Assembly: start exploded, bring parts home in reverse order, 12 frames per part, ease-out with a small settle.
- Short film: shot list first (camera, lens, motion, frame range), approve it, one script per shot, EEVEE previews, Cycles finals only after sign-off.
- Validate motion with `animation-quality-gate` before exporting: silhouette, flicker, framing, contact.

Shot-list and motion prompts: [references/prompt-library.md](references/prompt-library.md).

## 6. Ship

| Target | Format | Contract |
|---|---|---|
| StrudelAI web (R3F) | GLB | `export_yup=True`, `export_apply=False`, one named node per interactive part, packed textures ≤ 1024 px, zero Draco/KTX2/Meshopt, turntable < 1.5 MB / Garden < 1.0 MB |
| Generic web | GLB | modifiers applied, ≤ 100k tris, 1024 px textures, print raw and compressed size |
| Unity / Unreal | FBX | mesh + armature + animations, scale 1, no leaf bones; re-import and count bones, tris, height |
| Roblox | FBX | < 20k tris per mesh; verify world size after import |
| 3D print | STL | one closed manifold, ≥ 2 mm walls, flat base, millimetres |

Run `blender_inspect` on the exported `.glb` (it audits the binary contract) and reopen FBX/STL in an empty scene before calling it delivered. Details and checklists: [references/qa-and-ship.md](references/qa-and-ship.md).

## 7. When it breaks

| Symptom | Cause | Fix |
|---|---|---|
| Parts float or overlap | built from perspective art | flat views + `parts.json`, `blender_parts`, then `blender_inspect --parts` |
| "Done" but nothing in the scene | script never reported | print `[o.name for o in bpy.data.objects]` before saving |
| Later parts forget earlier ones | one giant prompt | one part per script, one contact sheet per round |
| Black or inside-out faces | flipped normals | `bmesh.ops.recalc_face_normals` |
| Pink textures | unpacked images | `image.pack()` before save/export |
| Black render | camera inside geometry, no lights | check camera vs bounds, rebuild the 3-point rig |
| Boolean holes | solver/wrong order | `EXACT`, apply the cut, clean, bevel last |
| Wrong scale after export | unapplied transform | apply scale, keep pivots, re-import and measure |
| Cloth stretches on the rig | uniform weights | weights by body region, 3-pose test |
| Blender MCP silent | two clients connected | close duplicates, press Connect, or use Route 2 |

If a render looks cheap, fix the light before the material. If it looks empty, fix the camera before the model.

## 8. References

| File | Read it for |
|---|---|
| [references/art-direction.md](references/art-direction.md) | full preset recipes, composition, light and material values, grade, style review |
| [references/prompt-library.md](references/prompt-library.md) | copy-paste prompts for every gate, including critique and one-variable revisions |
| [references/qa-and-ship.md](references/qa-and-ship.md) | QA checklists, export contract commands, budgets, handoff notes |
| `.agents/skills/blender-3d-workflow/SKILL.md` | mandatory geometry, route, rig and export rules |
| `.agents/skills/strudel-visual-style/SKILL.md` | product palette, materials and the no-cold-blue rule |
