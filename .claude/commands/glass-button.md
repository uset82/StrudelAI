---
description: Make a StrudelAI optical-glass button - the real key in the interface (CSS), a Blender product render or GLB, or a filled image-generator prompt
argument-hint: "\"<label>\" [secondary|commit|alive] [css|render|glb|prompt] [--color #hex] [--background #hex] [--external]"
---

# /glass-button $ARGUMENTS

Make one optical-glass key with the shared **`strudel-optical-button`** skill. It is the only button style in this product: never invent a second one.

## 0. Load first

- `.agents/skills/strudel-optical-button/SKILL.md`: form, light, camera, roles and the §8 checklist.
- `.agents/skills/strudel-visual-style/SKILL.md`: palette and the zero-cold-blue rule.
- For anything that ships in the app, also load the four design skills every lane uses: `frontend-skill`, `webdesigner`, `fl-studio-daw-ui`, `transitions-dev`.

## 1. Read the arguments

| Argument | Meaning |
|---|---|
| **Label** (quoted) | In the app, it is the label the control already has; never rename a control to make it look better. With no label, ask for one and stop. |
| **Role** | `secondary` (default): tabs, chips, toggles, tools.<br>`commit`: the one action a panel exists for (Send, Apply, Plant, Grow).<br>`alive`: only while something is sounding, recording or growing.<br>The role picks the colour: brass only on commit, green only while alive. The Blender generator calls secondary `neutral`. |
| **Deliverable** | `css` (default when the label belongs to an existing control), `render` (default otherwise), `glb`, `prompt`. |
| `--color`, `--background` | A one-off colour instead of the role's. |
| `--external` | Allows the full spectrum. Only for images that never appear in the product. |

## 2. Make it

### css: the real key in the interface

1. Find the control: grep the label in `src/components`. Check `AGENTS.md` ownership, and edit only files your lane owns. Otherwise write the change up for the owner.
2. Before renaming any class, label or attribute, grep `tools/*.mjs` and `test_*.ts`. The browser suites select by those strings.
3. Apply `references/css-recipe.md` using `references/optical-button.css` (both in the skill folder), with `--g3d-*` tokens only.
4. Verify on the shared dev server `http://127.0.0.1:3163`:
   - 44 × 44 px minimum;
   - no hover lift, and a 1 px press travel;
   - a 2 px brass focus outline;
   - `prefers-reduced-motion` honoured;
   - no forbidden cold-blue computed colour.

   Save a screenshot to `scratch/glass-button/`.

### render or glb: product shot or R3F asset

```bash
BLENDER="C:/Program Files/Blender Foundation/Blender 4.5/blender.exe"
OUT=scratch/glass-button/<label-slug>-<role>
# 1. Preview (EEVEE, about 5 s). Grain and a black-mirror base are EEVEE artefacts.
"$BLENDER" -b -noaudio --python-exit-code 1 --python tools/blender/build_optical_button.py -- "$OUT" --role <neutral|commit|alive> --label "<label>"
# 2. Final (Cycles), only after the preview's form and framing pass. Run it in the background.
"$BLENDER" -b -noaudio --python-exit-code 1 --python tools/blender/build_optical_button.py -- "$OUT/final" --role <role> --label "<label>" --engine final --samples 192
# For a web asset, add: --glb "$OUT/optical-button.glb" --rings 18 --segments 96
```

- Read the `OPTICAL_BUTTON {json}` line it prints:
  - `measured.measuredCoverageX` is 0.68–0.76;
  - `measuredCentre` is about [0.5, 0.5];
  - `measuredRotationDeg` is about 14.
- Open the PNG and judge it against §8 of the skill. Write each defect as a measurable change.
- Change numbers in `tools/blender/parts/optical-button.parts.json`, never in the script, and only if your lane owns that file. Otherwise report the defect to the owner. After 3 fix rounds, stop and show the user.
- Check a GLB with `/blender-ship`.

### prompt: for an image generator

1. Fill the template in `references/prompt-templates.md`: `[BUTTON TEXT]`, `[BUTTON COLOR]`, `[BACKGROUND COLOR]`, `[SPECTRUM LIST]` and `[EDGE FRINGES]`.
2. Use the in-app (warm-only) spectrum unless `--external` was given.
3. Print the filled prompt in one `text` code block and nothing else.

## 3. Report

- What was made, and the file paths.
- For a render, the `OPTICAL_BUTTON` numbers.
- The §8 checklist, each item passed or failed.

Nothing counts as done until you have looked at it.
