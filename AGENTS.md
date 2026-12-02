# AGENTS.md

## Project Overview

- This repo is a Next.js/TypeScript Strudel music assistant called Aether Sonic.
- The main generation path is `/api/agent`, shared with the socket runtime through `src/lib/music-agent`.
- Strudel output must be valid, track-separated, genre-aware music that users can actually listen to.

## API Contract

- Keep `/api/agent` request fields stable: `prompt`, `currentCode`, `currentState`, `frequencyData`.
- Keep the normal music response shape stable: `type: "update_tracks"`, `thought`, `bpm`, `tracks`.
- Track keys are always `drums`, `bass`, `melody`, `voice`, and `fx`.
- Add debug or trace metadata only behind a server-side flag. Do not expose it in normal responses.
- Preserve existing `chat`, `code`, `musicgen`, and direct Strudel handling unless the user explicitly asks to change those flows.

## Music Generation Rules

- Route prompt-to-Strudel work through `src/lib/music-agent` whenever possible.
- Treat training data as reference grounding, not as an exact-copy output library.
- Use `MusicBrief`, theory planning, sound design, validation, quality review, and refinement stages for behavior changes.
- Genre output must include recognizable traits: realistic role separation, tempo range, drum feel, bass role, harmony, lead or riff behavior, effects, and density.
- Avoid robotic loops, random note runs, fake genre claims, over-dense mixes, unsupported Strudel helpers, and muddy gain stacking.
- Use realistic drum sample tokens where possible. Use synth fallback only when samples are unavailable or the style calls for it.

## Validation And Tests

- For music-agent, validation, or API generation changes, run:
  - `npm run test:music-quality`
  - `npm run lint`
  - `npm run build`
- Add or update tests for new genre traits, contextual edits, repair behavior, sanitizer behavior, and regression prompts.
- If a generated example sounds subjectively bad during manual listening, record it as a negative example before changing generator behavior.

## Security

- Never print, copy, or document `.env.local` values, API keys, OpenRouter headers containing secrets, or generated secret logs.
- Do not add secrets to tests, docs, training data, `taskplan.md`, or console output.
- Treat provider failures as recoverable where possible and fall back to deterministic local generation.

## Useful Repo Skills

- Use `$strudel-music-generation` for prompt-to-Strudel behavior, genre traits, theory planning, and sound design.
- Use `$strudel-validation` for syntax, sanitizer, role validation, repair loops, and invalid-output regressions.
- Use `$music-quality-evaluation` for baseline prompts, negative examples, listening checklists, and quality tests.
- Use `$openrouter-agent-api` for OpenRouter Agent SDK loops, model fallback, cost caps, timeouts, and API response stability.

## StrudelCodeAudioValidationAgent

- Source: `src/agents/StrudelCodeAudioValidationAgent/`
- Entry point: `import { validateStrudelCode } from '@/agents/StrudelCodeAudioValidationAgent'`
- Integration: Runs inside `buildValidatedTrackPayload()` in `/api/agent/route.ts` — after the existing `validateGeneratedTracks()` check.

### What it validates

Each generated track goes through a 7-step pipeline:

1. **parseStrudelCode** — extracts notes, sounds, bank, n() indexes, scale, BPM, FX from raw code.
2. **validateMusicalSyntax** — checks supported functions, balanced delimiters, unsupported helpers (.bank, setcpm, .slider, analyze, cpm), mini-notation balance, vowel values.
3. **validateNotesAgainstScale** — checks that all notes in note() patterns belong to the target key/scale.
4. **validateInstrumentIntent** — checks that s() aliases match the instrument the user requested (e.g. "kick" → bd, not sd).
5. **validateSampleMap** — checks sample tokens and bank names against the known sample registry; warns on out-of-range n() indexes.
6. **renderPreviewAndAnalyze** — audio stub (Phase 9A) or real Meyda + pitchfinder analysis (Phase 9B, set ENABLE_AUDIO_VALIDATION=true).
7. **compareExpectedVsDetectedAudio** — compares expected vs detected notes/drum profiles.

### Behavior on rejection

- If a `suggestedPatch` is available, it is applied to the track and logged.
- If no patch is available, the original code is kept and the error is logged.
- Agent errors never throw — they are caught and logged so the music pipeline is never broken.

### Tests

- `test_agent_validator.ts` — 63 tests, run with `npx tsx test_agent_validator.ts`
- Covers all 7 skills, the full pipeline, and regression cases.

### When to modify

- When adding new unsupported Strudel methods → add to `UNSUPPORTED_PATTERNS` in `validateMusicalSyntax.ts`.
- When adding new sample banks → add to `SAMPLE_BANKS` in `validateSampleMap.ts`.
- When adding new instruments → add to `INSTRUMENT_REGISTRY` in `instrumentRegistry.ts`.
- For Phase 9B audio capture → implement `captureStrudelAudio()` in `renderPreviewAndAnalyze.ts`.

## Interactive 3D Musical Instrument & Workstation Architecture

- Vision & Rules: See `mainidea.md`, `skills.md`, `rules.md`, and `taskplan.md` (`P1.01–P9.53`).
- Design Tokens: Consume `GROW` / `growThemeVars()` from `src/lib/studio/growThemeTokens.ts`. Zero cold-blue hexes on Home, OLED, Garden, or `StudioChatDock`.
- Shared Workstation Store: `src/store/useWorkstationStore.ts` (Zustand v5) synchronizes 3D GLB hardware controls, the embedded CodeMirror OLED monitor, and the real Strudel + Web Audio engine (`src/lib/audio/workstationMasterBus.ts` + `src/lib/audio/studioMeter.ts`).
- Modular 3D Model: `public/models/StrudelAI.glb` (generated deterministically by `tools/blender/build_strudel_turntable.py` using Blender 4.5) must expose all 21 independently named, pivot-centered nodes (`Chassis`, `OLED_Frame`, `OLED_Display`, `Platter`, `Vinyl_Record`, `Strobe_LED_Ring`, `Center_Weight`, `Tonearm`, `Knob_Level`, `Knob_Filter`, `Knob_Resonance`, `Knob_Delay`, `Knob_Reverb`, `Knob_Room`, `Pitch_Fader`, `Pad_Drums`, `Pad_Bass`, `Pad_Melody`, `Pad_Voice`, `Pad_FX`, `Brass_Feet`) verified by `test_turntable_glb_contract.ts`.

### Multi-Agent File Ownership (Preserve Peer Edits — Never Reset/Checkout/Stash)

- **Antigravity (`AG`):** `mainidea.md`, `skills.md`, `rules.md`, `taskplan.md`, `AGENTS.md`, `docs/STUDIO_3D_WORKSTATION_AGENT_PROMPTS.md`, `docs/design/turntable-3d/*`, `tools/blender/*`, `public/models/StrudelAI.glb`, `src/store/useWorkstationStore.ts`, `src/components/turntable3d/*`, `src/lib/audio/workstationMasterBus.ts`, `src/components/SonicInterface.tsx` (Home 3D workstation mounting), `test_turntable_glb_contract.ts`, `tools/test-3d-workstation-browser.mjs`.
- **ZCode (`ZC`):** `src/components/oled/*`, `src/components/HomeWorkstationChrome.*`, `src/components/HomeRequestPanel.*`, `src/components/StudioChatDock.*`, `src/components/ArrangeChatCard.module.css`, `src/components/SynplantGarden.tsx` (visual polish), `src/components/workstation.css` (Home/Chat/Grow variables), `test_zcode_3d_oled_and_grow_ui.ts`.
- **DeepSeek (`DS`):** `src/lib/studio/strudelShowcase.ts`, `src/lib/dj/djQuickPrompts.ts`, `src/lib/music-agent/*`, `src/lib/music/*`, `src/app/api/agent/route.ts`, `test_3d_workstation_agent.ts`.


## Garden 3D Botanical Synthesizer (lead: Claude · lanes: Codex, ZCode, DeepSeek)

- **Goal:** Garden → Grow (`#studio=garden`) becomes a photoreal, playable React Three Fiber botanical synthesizer matching `assets/references/garden-target.webp`. The studio chrome (top bar, project browser, Strudel chat) is restyled app-wide to the same design. Everything stays wired to the real audio engine and the AI chat.
- **Where things are:**
  - Plan and checkboxes: `taskplan.md` → "Garden 3D Botanical Synthesizer (G1–G10)".
  - Lane prompts: `docs/GARDEN_3D_AGENT_PROMPTS.md`.
  - Role cards: `.agents/agents/*.md` (mirrored as Claude subagents in `.claude/agents/`).
  - Design spec: `docs/design/garden-3d/` (from G2).
- **Base:** production's Garden (`origin/main` e5739b3) is synced into this worktree as uncommitted changes, reversible via `scratch/garden3d/origin-main-e5739b3.patch`. Build on `GardenToneControls` / `gardenPatchControls` (Tuning ±600 ct, Atonality, Effect, Release 0.02–4 s, Volume −60…+6 dB) and `GrowChangeRequest.biasOverrides`.
- **Architecture:**
  - The DOM drives interaction, layout and tests.
  - R3F draws the instrument underneath, through an orthographic camera whose oblique shear equals `projectGardenPoint` (x, y − 0.27z). 3D wood therefore lands on the SVG hit geometry.
  - DOM boxes (`#garden-radial-control`, `[data-tone-control]`) position the 3D ring and knobs.
- **Shared dev server:** the long-running `next dev` of this worktree at `http://127.0.0.1:3163`. Only one `next dev` per worktree is possible because of `.next/dev/lock`. Do not start another, and do not run `next build` without asking Claude.

### Garden 3D file ownership (one writer per file; overrides the Garden lines above for this project)

- **Claude (`CL`):**
  - `src/components/SynplantGarden.tsx` (sole writer).
  - The Studio-shell and Garden-wiring sections of `src/components/SonicInterface.tsx`. Antigravity keeps the Home `StudioPresentation` section.
  - `GardenRadialControl.*`, `GardenToneControls.*`, `GardenPlantScene.tsx`, `GardenComparisonBar.*`, `GardenVariationSelector.*`.
  - `src/components/garden3d/{GardenInstrument3D.tsx,scene/**,materials/**,panels/types.ts}`, `src/components/studioChromeTypes.ts`.
  - `src/lib/synplant/**`, and `src/lib/studio/garden*.ts` except `gardenInterpretClient.ts`.
  - `src/lib/studio/gardenDesignTokens.ts`, `src/styles/garden3d-tokens.css`, `src/store/useGardenStore.ts`.
  - `src/app/garden-lab/**`, `tools/blender/build_garden_assets.py`, `public/models/garden/**`.
  - `test_garden_3d_*.ts`, `test_garden_glb_contract.ts`.
  - `docs/design/garden-3d/**` except `ai-garden-interpretation.md`.
  - `assets/references/**`, `CLAUDE.md`, `.claude/agents/**`, `.agents/agents/**`, `docs/GARDEN_3D_AGENT_PROMPTS.md`.
  - `package.json` (only to add `playwright-core`).
  - Append-only Garden 3D sections in `AGENTS.md`, `mainidea.md`, `skills.md`, `rules.md`, `taskplan.md`.
- **ZCode (`ZC`):**
  - New `src/components/StudioTopBar.*`, `StudioLedMeters.*`, `StudioSettingsPopover.*`.
  - `src/components/MainFrontUI.tsx` (ProjectBrowser), `src/components/StudioChatDock.*`.
  - `src/components/garden3d/panels/**` except `types.ts`.
  - `src/components/workstation.css` (`.wb-*` shell rules), `src/components/instruments.css` (Garden section).
  - `test_zcode_garden3d_ui.ts`, `docs/design/studio-ui/verification/garden-3d/zcode/**`.
- **Codex (`CX`):**
  - `tools/garden3d-browser.mjs`, `tools/test-garden-3d-{visual,browser,perf}.mjs`.
  - `src/lib/strudel/scheduledHaps.ts`. In `src/lib/strudel/engine.ts`, only the additive `subscribeScheduledHaps()` export and its call.
  - `test_engine_hap_listener.ts`, `docs/design/studio-ui/verification/garden-3d/codex/**`.
- **DeepSeek (`DS`):**
  - `src/lib/music-agent/garden/**`, `src/app/api/garden/interpret/route.ts`, `src/lib/studio/gardenInterpretClient.ts`.
  - `test_garden_interpreter.ts`, `docs/design/garden-3d/ai-garden-interpretation.md`, `docs/design/studio-ui/verification/garden-3d/deepseek/**`.

**Mandatory for every lane:**
- The four design skills: `frontend-skill`, `webdesigner`, `fl-studio-daw-ui`, `transitions-dev`.
- For any 3D modeling, PBR materials, rigging, lighting, or GLB work: load `.agents/skills/blender-3d-workflow/SKILL.md` and `.agents/rules/blender-3d-workflow.md`.
- The role cards named in the lane's prompt.
- A visual QA pass at 1672×941, 1920×1080, 1440×900, 1280×720 and 390×844.
- Handoffs go to `docs/design/studio-ui/verification/garden-3d/<agent>/handoff.md`.

## Blender 4.5 + AI 3D Workflow (Mandatory for Antigravity, Codex, Claude, ZCode, DeepSeek)

- **Skill & Prompt Library:** `.agents/skills/blender-3d-workflow/SKILL.md` + `references/prompts-and-recipes.md` + `references/parts.schema.json`.
- **Blender Binary (Windows):** `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/<script>.py` (Route 2 headless for builds/CI; Route 1 `blender-mcp` for live viewport debugging — only one MCP client connected at a time).
- **The One Rule:** Ruler-measurable shapes -> Blender Python code; sculpted organic shapes -> 3D generator (`Tripo`/`Hunyuan3D`) + Blender clean/rig; art direction/taste -> User.
- **Numbers Before Geometry:** Author/update `parts.json` or `orthographic-spec.json` (metres, real physical scale, origin at base centre `z = 0`, Blender Z-up -> glTF Y-up, `0.0 mm` attachment gaps, `apekshik/anymachine` `0..1` normalized mechanical pivots) before writing mesh geometry.
- **Render, Inspect & Fix Loop (Max 3 Rounds):** After every Blender change, run:
  `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/blender_inspect_and_render.py -- --input <model.glb> --out-dir scratch/blender-qa [--explode 0.08]`
  Open the `768 px` EEVEE `front.png`, `side.png`, `top.png`, and `three_quarter.png` renders, list what is wrong in `cm`/`mm`, fix in at most 3 rounds per part, and verify `.glb` exports (`img.pack()`, no Draco/KTX2/Meshopt Workers) with `test_*_glb_contract.ts`.
