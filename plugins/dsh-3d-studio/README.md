# Blender 3D studio (`@local/dsh-3d-studio`)

Four DeepSeek Harness tools around the repository's shared Blender 4.5 engine.
The engine is ordinary repo code, so Codex, Claude Code, ZCode and Antigravity
get the same behaviour from their shell without installing this plugin.

## Tools

| Tool | What it does | Output |
|---|---|---|
| `blender_run` | runs a repo `.py` script in `blender --background`, returns exit code + output tail + any `STUDIO_JSON` payload | stdout, `studio` facts |
| `blender_inspect` | `blender_studio.py report`: parts, cm sizes, triangles, floor offset, unapplied scale, unpacked textures, attachment gaps vs `parts.json`, four EEVEE views + one contact sheet; audits `.glb` export contract | `scratch/3d-qa/<asset>/studio-report.json`, `front|side|top|three_quarter.png`, `contact-sheet.png` |
| `blender_style` | applies a preset (world, sweep backdrop, 3-point rig, camera/lens, AgX grade) and renders a hero preview | `scratch/3d-qa/styled/<asset>-<preset>.blend` + `.png` |
| `blender_parts` | validates `parts.json`: fields, attachment graph, 0 mm gaps, cycles, normalized 0..1 controls, overlaps, declared size | errors + warnings |

Call `blender_style` with no `preset` to list the catalog. Presets live in
`tools/blender/style-presets/*.json` and are shared by every agent:
`strudel-hardware`, `grow-subsoil`, `studio-night`, `studio-paper`,
`nocturne-brass`, `oled-tech`, `clay-diorama`, `chrome-futurism`, `film-noir`,
`daylight-archviz`, `neon-dusk`.

## Install

- DSH: **Plugins** > **Add plugin** > this directory, or
  `plugin_manager` `action: install_bundle` with the absolute directory path.
- Any agent: run the engine directly.

```powershell
& "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background `
  --python tools/blender/blender_studio.py -- report `
  --input public/models/StrudelAI.glb --out-dir scratch/3d-qa/turntable `
  --res 768 --views front,side,top,three_quarter --parts parts.json

node tools/blender/contact_sheet.mjs --out scratch/3d-qa/turntable/contact-sheet.png `
  --cell 640 front=scratch/3d-qa/turntable/front.png side=scratch/3d-qa/turntable/side.png `
  top=scratch/3d-qa/turntable/top.png quarter=scratch/3d-qa/turntable/three_quarter.png

& "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background `
  --python tools/blender/blender_studio.py -- style `
  --input public/models/StrudelAI.glb `
  --preset-json tools/blender/style-presets/strudel-hardware.json `
  --save scratch/3d-qa/styled/turntable.blend --preview scratch/3d-qa/styled/turntable.png
```

## Config

Set on the `blender-3d-studio` row in `cordis.patch.yml`:

| Key | Default | Meaning |
|---|---|---|
| `blenderPath` | `C:\Program Files\Blender Foundation\Blender 4.5\blender.exe`, else `BLENDER_BIN`, else `blender` | Blender executable |
| `repoRoot` | two directories above the plugin | project root; relative tool paths resolve here |
| `outRoot` | `scratch/3d-qa` | QA render/report root |
| `presetsDir` | `tools/blender/style-presets` | style preset catalog |
| `timeoutMs` | `300000` | per-process default; `blender_run` uses at least 600 s |

## Limits

- The contact sheet tiles renders at 768 px for judgement, not final delivery.
- EEVEE previews are for iteration; render Cycles only after the look is approved.
- `blender_style` changes lighting, camera, grade and set — not object materials.
- The GLB audit reads the JSON chunk only: it checks extensions, texture
  packing, node names and budgets, not shader correctness.
- One Blender process per call; two heavy calls in parallel will compete for GPU/CPU.
