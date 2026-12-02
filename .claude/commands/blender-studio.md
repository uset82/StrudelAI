---
description: Run a Blender 3D studio session - scene, model, animate, product, render or fix, with preview inspection and at most 3 fix rounds
argument-hint: "<scene|model|animate|product|render|fix> <subject> [reference] [style preset]"
---

# /blender-studio $ARGUMENTS

## 0. Load first

- `.agents/skills/blender-3d-studio/SKILL.md`: the session contract (environment, pipeline, execution protocol, deliverables).
- `.agents/skills/blender-3d-studio/references/command-modes.md`: the recipe for the mode below.
- `.agents/skills/blender-3d-workflow/SKILL.md`: geometry rules and export invariants.
- `.agents/skills/blender-3d-director/SKILL.md`: look, tool loop and delivery.
- For anything that appears in the app, also load `strudel-visual-style`.

## 1. Route the mode

The first argument is the mode. If it is missing, infer it from the request and say which one you chose.

| Mode | The ask |
|---|---|
| `scene` | a place, set, street, interior, landscape, diorama |
| `model` | one editable asset, prop, product, machine |
| `animate` | motion is the deliverable, or the asset needs a rig |
| `product` | the shot sells an object |
| `render` | the scene exists and needs lighting, camera and final frames |
| `fix` | a `.blend` exists and something is wrong |

## 2. Check the environment once

```bash
BLENDER="C:/Program Files/Blender Foundation/Blender 4.5/blender.exe"
"$BLENDER" --version
"$BLENDER" -b -noaudio --python tools/blender/blender_doctor.py
```

State Blender version, OS, GPU and the engine choice in one line. Ask before installing anything.

## 3. Fill the defaults, do not stall

Ask only for what is missing (subject, style, format, duration). Otherwise use the mode defaults from `command-modes.md` and continue:

- EEVEE previews at 768 px, Cycles final only after approval.
- `scratch/3d-studio/<slug>/` for new work; never overwrite an existing scene.
- Look: `strudel-hardware` for app surfaces, `studio-night` for external work, `daylight-archviz` for streets.

## 4. Build, preview, inspect, fix

1. Write the complete `build_scene.py` (or one script per part) with a fixed seed and a final scene report.
2. Run `"$BLENDER" -b -noaudio --python-exit-code 1 --python build_scene.py`.
3. Render a 768 px preview; inspect facts and the contact sheet:

```bash
"$BLENDER" -b -noaudio --python tools/blender/blender_studio.py -- report \
  --input <asset.blend|.glb> --out-dir scratch/3d-qa/<slug> --res 768
node tools/blender/contact_sheet.mjs --out scratch/3d-qa/<slug>/contact-sheet.png --cell 640 \
  front=scratch/3d-qa/<slug>/front.png side=scratch/3d-qa/<slug>/side.png \
  top=scratch/3d-qa/<slug>/top.png quarter=scratch/3d-qa/<slug>/three_quarter.png
```

4. List defects in `cm`/`mm`, fix the largest cause, repeat. Stop at 3 rounds.

## 5. Report

Deliver the `.blend`, the script, the preview(s) and a short note: what was rebuilt how, what is approximate, what remains unverified. Never call a preview a final; never claim a render or test passed if it did not run.
