# StrudelAI Skills & Capability Index (`skills.md`)

All agents working on StrudelAI (`Antigravity`, `ZCode`, `DeepSeek`) must load and follow the relevant skill files under `.agents/skills/` before modifying code in their domain.

## 1. Frontend, Hardware DAW UI & 3D Design Skills

| Skill | Location | When Required |
|---|---|---|
| **Frontend Design Craft** | `.agents/skills/frontend-skill/SKILL.md` | Hero hierarchy, scannable product copy, restrained composition, responsive desktop/mobile framing, zero generic SaaS clutter. |
| **WebDesigner Studio System** | `.agents/skills/webdesigner/SKILL.md` + `uset82/webdesigner` MCP (`wd_intake_project`, `wd_add_artifact`) | Dark-mode elevation system, brushed aluminum + CNC brass tactile surfaces, tabular-nums monospace telemetry, smooth shadows, ThreeUI / Toolcraft / UISkills governance. |
| **FL Studio / DAW Hardware UI** | `.agents/skills/fl-studio-daw-ui/SKILL.md` | GPU-composited `transform: scaleY(...)` / `scaleX(...)` audio meters (never animate CSS `height`), zero decorative hover jumps, zero `BorderBeam`/`ThinkingOrb`, strict DAW ergonomics. |
| **Transitions & Tactile Motion** | `.agents/skills/transitions-dev/SKILL.md` | `--ease-snappy`, `--ease-spring`, tactile `:active` press states (`scale(0.985)`), mandatory `prefers-reduced-motion: reduce` fallback. |
| **Blender 4.5 + AI 3D Workflow** | `.agents/skills/blender-3d-workflow/SKILL.md` + `tools/blender/blender_inspect_and_render.py` | **Mandatory for ALL agents (`AG`, `CX`, `CL`, `ZC`, `DS`)** doing 3D modeling, PBR materials, rigging, lighting, animation, or GLB export: Ruler-vs-Generator decision rule, `parts.json` before geometry, `anymachine` `0..1` mechanical pivots, `768 px` EEVEE multi-view render inspection, max 3 fix rounds. |
| **Blender 3D Director & Style** | `.agents/skills/blender-3d-director/SKILL.md` + `tools/blender/style-presets/*.json` + `tools/blender/blender_studio.py` | Art direction for any 3D render (`strudel-hardware`, `grow-subsoil`, studio/noir/clay/archviz), the `blender_run → blender_inspect → contact sheet → fix` loop (max 3 rounds), animation gates, GLB/FBX/STL contract proof, and the QA/handoff checklists. |
| **Blender 3D Studio (session contract)** | `.agents/skills/blender-3d-studio/SKILL.md` + `references/command-modes.md` + `.claude/commands/blender-studio.md` | Any "build / rig / animate / render / fix a Blender scene" request: mode routing (`scene`, `model`, `animate`, `product`, `render`, `fix`), environment check, `build_scene.py`, preview-inspect-fix loop, deliverables, and the portable prompt for IDEs that cannot load skills. |

## 2. Music Generation, Validation & Audio QA Skills

| Skill | Location | When Required |
|---|---|---|
| **Strudel Music Generation** | `.agents/skills/strudel-music-generation/SKILL.md` | `MusicBrief`, theory planning, genre traits, 5-stem role separation, realistic multi-velocity drum tokens (`aether_rock_*`, `RolandTR808_*`, `RolandTR909_*`), anti-robotic phrasing. |
| **Strudel Validation & Security** | `.agents/skills/strudel-validation/SKILL.md` | `StrudelCodeAudioValidationAgent`, syntax/delimiter/scale/sample-map verification, unsupported method blocking, JS sandbox isolation, auto-repair loops. |
| **Music Quality Evaluation** | `.agents/skills/music-quality-evaluation/SKILL.md` | Baseline prompts, negative examples, genre acceptance notes, listening checklists, regression coverage. |
| **OpenRouter Agent API** | `.agents/skills/openrouter-agent-api/SKILL.md` | OpenRouter Agent SDK loops, model fallback, timeout/cost caps, immediate single-call deterministic fallback on quota/429. |
| **Audio Listening & Metering QA** | `.agents/skills/audio-listening/SKILL.md` | Rendering local `.wav` captures, spectrograms, waveforms, EBU R128 loudness (`LUFS` / `truePeak < -1.0 dBFS`), and objective listening verification. |

## 3. 3D Hardware & Real-Time Audio Engineering Practices (`Antigravity`)

- **Blender 4.5 Procedural Pipeline (`tools/blender/build_strudel_turntable.py`):**
  - Export `public/models/StrudelAI.glb` with **21 independent named meshes** (`Chassis`, `OLED_Frame`, `OLED_Display`, `Platter`, `Vinyl_Record`, `Strobe_LED_Ring`, `Center_Weight`, `Tonearm`, `Knob_Level`, `Knob_Filter`, `Knob_Resonance`, `Knob_Delay`, `Knob_Reverb`, `Knob_Room`, `Pitch_Fader`, `Pad_Drums`, `Pad_Bass`, `Pad_Melody`, `Pad_Voice`, `Pad_FX`, `Brass_Feet`).
  - Place each dynamic mesh's local origin on its mechanical pivot axis (knobs around local Y, tonearm at gimbal post, platter/vinyl/center-weight at spindle center).
  - Verify scene graph via `test_turntable_glb_contract.ts` and keep binary size `< 1.5 MB`.
- **React Three Fiber v9 + Drei v10 (`src/components/turntable3d/*`):**
  - Load dynamically with `ssr: false` and provide a graceful non-WebGL fallback.
  - Embed ZCode's live `<TurntableOledScreen />` inside `<Html transform occlude>` aligned directly to `OLED_Display`.
  - Keep `useFrame` allocations at zero (reuse vectors/colors) and pause heavy updates cleanly under `prefers-reduced-motion`.
- **Web Audio Master DSP (`src/lib/audio/workstationMasterBus.ts`):**
  - Attach lazily only after an explicit user audio gesture (`getStudioMasterOutput()`).
  - Use `AudioParam.setTargetAtTime(..., ctx.currentTime, 0.015)` for zipper-free `LEVEL`, `FILTER`, and `RESONANCE` modulation plus a protective master soft-limiter (`truePeak < -1.0 dBFS`) and `MediaStreamAudioDestinationNode` + `MediaRecorder` capture.

## 4. Garden 3D Botanical Synthesizer — required skills and agents

- **Every lane (Claude, Codex, ZCode, DeepSeek)** loads the four design skills from §1 before writing code. Lane skills are listed in `docs/GARDEN_3D_AGENT_PROMPTS.md`.
- **Specialist role cards** live in `.agents/agents/` (tool-agnostic) and `.claude/agents/` (Claude Code subagents): `lead-architect`, `figma-design`, `frontend-design`, `blender-3d`, `threejs`, `botanical-geometry`, `audio-engineering`, `visual-qa`, `testing`. Each lane prompt names the cards that agent must adopt or run.
- **Plugin skills used by the lead:**
  - `webdesigner:img2threejs` (image → procedural Three.js reconstruction).
  - `frontend-design`, `webdesigner:frontend-skill`, `webdesigner:ui-skills` and `webdesigner:shadow-plugin`.
  - `webdesigner:blender-modeling`, `-materials` and `-export`.
  - `design:design-system`, `design:design-handoff`, `design:design-critique` and `design:accessibility-review`.
- **3D practices specific to Garden:**
  - Orthographic camera with the `projectGardenPoint` shear.
  - No drei `<Text>`, no Draco/KTX2/Meshopt, no `Environment preset`; `useGLTF(url, false, false)`.
  - Mount the canvas only while the Garden pane is visible.
  - `frameloop` runs on demand when idle.
  - Measure renderer.info budgets: ≤ 90 draw calls; ≤ 250k triangles on High, ≤ 120k on Low.
