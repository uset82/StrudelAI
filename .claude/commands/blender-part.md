---
description: Build or fix one 3D part in Blender - decide the route, numbers before geometry, one part per script, render, inspect, at most 3 fix rounds
argument-hint: "<asset>/<part> [parts.json] [reference image]"
---

# /blender-part $ARGUMENTS

## 0. Load first

- `.agents/skills/blender-3d-workflow/SKILL.md`: geometry rules, plus the "When it breaks" table.
- `.agents/skills/blender-3d-director/SKILL.md`: look, tool loop and delivery.
- For anything that appears in the app, also load `strudel-visual-style`. Its looks are `tools/blender/style-presets/strudel-hardware.json` and `grow-subsoil.json`.
- Once per session, check the install:

```bash
BLENDER="C:/Program Files/Blender Foundation/Blender 4.5/blender.exe"
"$BLENDER" -b -noaudio --python tools/blender/blender_doctor.py
```

## 1. Decide where the shape comes from (the One Rule)

| The shape is | It is made by |
|---|---|
| Measurable with a ruler: housings, knobs, keys, rails, buildings | Blender Python, with this command |
| Sculpted or organic: characters, creatures, cloth, food | A 3D generator (Tripo, Hunyuan3D), then cleaned, scaled and rigged in Blender. Stop and tell the user: this command does not sculpt. |
| A matter of taste: which look, which proportion | The user. Ask. |

## 2. Numbers before geometry

- Find the part in the asset's `parts.json`, or write it there first. The schema is `.agents/skills/blender-3d-workflow/references/parts.schema.json`. Each part needs:
  - its size in metres at real scale;
  - its origin at the base centre (z = 0), with Z up;
  - its parent and a 0 mm attachment gap;
  - a pivot for anything that moves, as a 0–1 parameter in the anymachine style.
- Work from flat views. If there is no front, side or top reference, render one with `tools/blender/blender_reference_sheets.py` or ask for it. Never model from a perspective photo alone.

## 3. Build exactly one part

- Write one script per part, `tools/blender/build_<asset>_<part>.py`. It must be rerunnable and deterministic, and keep no state from a viewport. Create or edit only files your lane owns (`AGENTS.md`).
- After the build, list the scene objects and their dimensions. A run that reports "done" with nothing in the scene is the most common failure.

## 4. Render, look, list (every round)

```bash
QA=scratch/3d-qa/<asset>/<part>
"$BLENDER" -b -noaudio --python tools/blender/blender_studio.py -- report --input <asset.blend|.glb> --out-dir "$QA" --parts <parts.json> --res 768
node tools/blender/contact_sheet.mjs --out "$QA/contact.png" --cell 640 front="$QA/front.png" side="$QA/side.png" top="$QA/top.png" quarter="$QA/three_quarter.png"
```

1. Open `contact.png` and `studio-report.json`.
2. Write every defect as a number, for example "the knob sits 3 mm above the panel" or "the bevel is 1.2 mm; spec 0.5 mm".
3. Check the "When it breaks" table: floating parts, black faces, pink textures, boolean holes, wrong size after export.

## 5. Fix: at most 3 rounds

Fix only what the list says, then repeat step 4. After round 3, stop and show the user the contact sheet and the defects that remain.

## 6. Assembly

Once the part passes, run the report on the whole asset with `--explode 0.08`. Check that nothing floats and nothing overlaps.

## Which Claude

| Model | Use it for |
|---|---|
| Opus 5.5 | almost everything (the default) |
| Fable 5.2 | long jobs, whole scenes, leading a team of Opus agents |
| Sonnet 5.5 | simple parts and variants |

When you hand variants to subagents, give them `model: "sonnet"`. A whole-scene lead uses `fable`.
