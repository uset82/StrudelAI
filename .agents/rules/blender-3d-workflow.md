# Shared Blender 4.5 + AI 3D Engineering Rule (All Agents)

Whenever creating, modifying, rigging, lighting, or exporting any 3D asset in this repository, **Antigravity (`AG`)**, **Codex (`CX`)**, **Claude Code (`CL`)**, **ZCode (`ZC`)**, and **DeepSeek (`DS`)** MUST load `.agents/skills/blender-3d-workflow/SKILL.md` and follow this protocol:

1. **Decide Shape Source First:**
   - **Measurable with a ruler** (consoles, turntables, knobs, pads, housings, architecture, streets) -> **Agent + Blender Python code**.
   - **Must be sculpted** (characters, creatures, organic folds) -> **3D generator (`Tripo` / `Hunyuan3D`) -> Blender Python clean, decimate, rig & weight**.
   - **Look, mood & final shot approval** -> **User / Lead visual sign-off**.
2. **Numbers Before Geometry (`parts.json` / `orthographic-spec.json`):**
   - Establish flat orthographic dimensions (`metres`, real physical scale, base centre at `z = 0`, Blender Z-up -> glTF Y-up) and write/update the JSON spec before writing mesh code.
3. **One Modular Script + `anymachine` `0..1` Mechanical Pivots:**
   - Keep steps rerunnable under `tools/blender/*.py`. Every movable part (`Knob_*`, `Pad_*`, `Pitch_Fader`, `Tonearm`, `Platter`, hinges, botanical joints) must have its local origin on its true mechanical axis and map cleanly to a normalized `0..1` control range.
4. **Mandatory `768 px` EEVEE Render-and-Inspect Loop (Max 3 Rounds):**
   - Run `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/blender_inspect_and_render.py -- --input <asset.glb> --out-dir scratch/blender-qa` after every change.
   - Open and visually inspect `front.png`, `side.png`, `top.png`, and `three_quarter.png`, list concrete errors in `cm`/`mm` (`0 mm` floating gap tolerance), and iterate **at most 3 rounds per part** before stopping to show the user.
5. **StrudelAI WebGL Export Invariants:**
   - Export `.glb` with `export_yup=True`, `export_apply=False`, named nodes kept, packed textures (`img.pack()`, `<= 1024 px`), and **zero Draco / KTX2 / Meshopt** (no cold-load Web Workers). Verify with `test_*_glb_contract.ts`.
6. **Direction & Style Layer (`blender-3d-director`):**
   - Load `.agents/skills/blender-3d-director/SKILL.md` beside this rule. Use `tools/blender/style-presets/*.json` (`strudel-hardware` for in-app surfaces, `grow-subsoil` for Garden) and run `tools/blender/blender_studio.py report` for facts plus `node tools/blender/contact_sheet.mjs` for the one sheet you actually open every round.
