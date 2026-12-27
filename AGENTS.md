# AGENTS.md

## Project Overview

- This repo is a Next.js/TypeScript Strudel music assistant called Aether Sonic.
- The main generation path is `/api/agent`, shared with the socket runtime through `src/lib/music-agent`.
- Strudel output must be valid, track-separated, genre-aware music that users can actually listen to.

## One Folder (user rule, 26 December 2026)

- `D:\Proyectos\StrudelAI-main\StrudelAI-main` is the only StrudelAI folder on this computer. Every agent works there.
- Never create a worktree, clone or copy, in any place and for any reason, tests included.
- One agent at a time. The folder is free when it is on `main`, has no changes except the untracked handoff zip, and nobody has an open `task_claim` for it in `../.delegator`.
- Claim the folder, then make a branch from the newest `origin/main`.
- When you finish: commit, push the branch, open the pull request, stop your dev server, switch back to `main`, and report that the folder is free.
- Never run `git reset --hard`, `git clean` or `git stash`, and never switch branches while another agent holds the folder.
- Test output goes to `scratch/`. Delete large output when the task is done.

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
- For changes to takes, the mixer, the tempo, sounds or the hosted AI tools, run every browser test, not only the one that fits the change: `npm run test:browser -- http://127.0.0.1:<port>`. They are hidden and muted, take about six minutes, and need a server with `AETHER_HOSTED_PAIRING=1`.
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

### Multi-Agent File Ownership (Preserve Peer Edits — Never Reset/Clean/Stash)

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

## Blender 3D Director (Skill + Shared Tools, for every agent)

- **Skill:** `.agents/skills/blender-3d-director/SKILL.md` with `references/art-direction.md`, `references/prompt-library.md`, `references/qa-and-ship.md`. Load it beside `blender-3d-workflow` for any 3D task: it owns art direction, the build → contact-sheet → fix loop, animation gates and delivery proof.
- **Style catalog:** `tools/blender/style-presets/*.json` (11 presets). In-app product surfaces use `strudel-hardware` (Home / Studio / OLED) or `grow-subsoil` (Garden); `strudel-visual-style` owns the palette and the zero-cold-blue rule.
- **Shared engine (no plugin needed):**
  - `blender -b -noaudio --python tools/blender/blender_studio.py -- report --input <asset> --out-dir scratch/3d-qa/<asset> [--parts parts.json] [--res 768] [--views front,side,top,three_quarter|none] [--explode 0.08]`
  - `blender -b -noaudio --python tools/blender/blender_studio.py -- style --input <asset> --preset-json tools/blender/style-presets/strudel-hardware.json --save <out.blend> --preview <out.png>`
  - `node tools/blender/contact_sheet.mjs --out <contact.png> --cell 640 front=<front.png> side=<side.png> top=<top.png> quarter=<three_quarter.png>`
  - `node -e "import('./plugins/dsh-3d-studio/lib/glb.js').then(m => console.log(JSON.stringify(m.auditGlb(process.argv[1]), null, 2)))" <file.glb>` for the GLB contract audit.
- **DeepSeek Harness:** the `@local/dsh-3d-studio` bundle (source `plugins/dsh-3d-studio`) adds `blender_run`, `blender_inspect`, `blender_style`, `blender_parts`. Reinstall with **Plugins** > **Add plugin** or `plugin_manager` `install_bundle`.
- **Rule:** one part per script, numbers before geometry, open the contact sheet every round, max 3 fix rounds per part.

## Shared Skills, Commands and Button Style (every agent)

- **One copy of each skill.** `.agents/skills/<name>/SKILL.md` is the canonical skill for Claude, Codex, Antigravity, ZCode and DeepSeek.
  - Claude Code reaches the same files through generated bridges in `.claude/skills/`. Never edit a bridge.
  - After adding or renaming a skill, run `node tools/agent-skills/sync-claude-skills.mjs`. `--check` exits 1 when a bridge is missing or stale.
- **Buttons and commands.** Any new or restyled button, key, pad, toggle, pill, tab, chip, command input or menu row loads `strudel-optical-button` together with `strudel-visual-style`.
  - The role decides the colour: brass only on commit actions, green only while something is alive.
  - CSS comes from the skill's `references/optical-button.css`. Product renders and GLBs come from `tools/blender/build_optical_button.py`.
  - Its §8 checklist is part of acceptance.
- **Command recipes.** `.claude/commands/glass-button.md`, `blender-part.md` and `blender-ship.md` are plain Markdown.
  - Claude Code runs them as `/glass-button`, `/blender-part` and `/blender-ship`.
  - Every other agent follows the same steps by reading the file.
  - They cover: one optical key (CSS, render, GLB or generator prompt); the course loop for one Blender part (One Rule, numbers first, one part per script, render, inspect, at most 3 fix rounds); and verified GLB, FBX or STL delivery.
- **3D studio sessions.** Any request to build, rig, animate, light, render or fix a Blender scene or asset loads `.agents/skills/blender-3d-studio/SKILL.md`, modes `scene`, `model`, `animate`, `product`, `render`, `fix`.
  - Claude Code runs `/blender-studio <mode> <subject>`. Every other agent reads `references/command-modes.md`, or pastes `references/portable-prompt.md` when the IDE cannot load skills.
  - It composes `blender-3d-workflow` (geometry), `blender-3d-director` (look and delivery) and `strudel-visual-style` (product palette). New work goes to `scratch/3d-studio/<slug>/`; never overwrite an existing scene.
- **Which Claude for 3D work:**

  | Model | Use it for |
  |---|---|
  | Opus 5.5 | almost everything |
  | Fable 5.2 | long jobs, whole scenes, leading Opus agents |
  | Sonnet 5.5 | simple parts and variants |

## Strudel Language for AI-Written Code (one shared list)

- **`src/lib/studio/strudelVocabulary.ts`** is the only list of Strudel functions, sounds, chords and scales that AI-written or shared code may use. The studio, the chat, the hosted MCP server and the validation agent all read it, and `STRUDEL_GUIDE` is generated from it.
  - To add a function: add it there with its growth and argument types. `test_strudel_language.ts` then compares it with real Strudel in random programs. Run that test with a few seeds, for example `STRUDEL_SEED=7 STRUDEL_PROGRAMS=900 npx tsx --test test_strudel_language.ts`.
  - After changing the sound packs in the engine, regenerate `src/lib/audio/soundPackCatalog.ts` with `node tools/list-pack-sounds.mjs`.
- **`src/lib/studio/soundFinder.ts`** describes every sound (type, mood words, range, example) for the Sounds panel in Code and for the hosted tool `hosted_sound_search`. A new sound needs a line there; `test_sound_finder.ts` lists the ones it misses.
- **`src/lib/studio/rehearse.ts`** judges a score before the crowd hears it: four bars are played into memory (`src/lib/strudel/rehearsal.ts`, with superdough's own code) and read by `src/lib/audio/loudness.ts` (LUFS, peak, lows, mids, highs). The renderer lives in `tools/patch-superdough.mjs` as `openStudioRehearsal`; run `node tools/patch-superdough.mjs` after changing it, and `node tools/test-rehearsal-browser.mjs <origin>` to check it.
- **`src/lib/audio/ears.ts`** is what a paired AI hears: the last 8 seconds of each stem and of the mix. The limits for "hard to hear" are tuned on the 43 genre mixes, so check them again after changing the recipes' gains. `node tools/test-ears-browser.mjs <origin>` plays a mix with a buried bass and lets an AI find and fix it.
- **`src/lib/audio/ownSounds.ts`** holds the sounds a musician drops into Code. Their names always begin with `my_`, which is how the draft check and the sample validator tell them from a typing mistake. They live in this browser's IndexedDB, not in the project file. `node tools/test-own-sounds-browser.mjs <origin>` checks a loop at four tempos and after a reload.
- **Deck jumps** go through `AudioDeck.jump()` in `src/lib/dj/audio-deck.ts`. It cuts on the audio clock and, with Snap on, keeps the count (`keepBeat` in `beatgrid.ts`). Use it instead of `seek()` for anything a DJ presses while a track plays. `node tools/test-deck-jumps-browser.mjs <origin>` listens to the output.
- **Meter** is the line `// METER 7/8` in the code (`src/lib/strudel/meter.ts`), 4/4 without it. One cycle is one bar and the tempo counts quarter notes, so never write `240 / bpm` or `* 4` for a bar: use `bpmToCps()` or `barBeats()`. A queued score with another tempo or meter passes `cps` in its `cycleChange`; calling `setCps` while the scheduler asks for notes puts the next one seconds away. `node tools/test-meter-browser.mjs <origin>` measures the bars.
- **Tunings** (`src/lib/studio/tunings.ts`): scales such as `D4:bayati`, `C4:slendro` or `C4:quarter:tones` give notes between the keys, as MIDI numbers with decimals (63.5). Never round `note`, and don't expect a whole number or a name.
- **`src/lib/studio/strudelDraft.ts`** reads the code and never runs it. It refuses JavaScript, sounds the studio doesn't have, and code above the limits in `STUDIO_DRAFT_LIMITS` (notes per bar, loudness, length, operations, work).
- **`src/lib/music/recipes`** holds one recipe per genre (tempo, key, rhythm, bass, harmony, sounds, form and a playable example). The chat's local generator, the model's instructions and the hosted tool `hosted_style_guide` all read it. A new genre is one entry there; `test_genre_recipes.ts` checks its names, its notes and that the shared check accepts its example.
  - Listening notes: hand percussion from the orchestra pack is recorded 15 to 40 dB softer than the drum machines. Give each layer its own gain, and pick the loud strokes (`conga:18`, `bongo:4`, `cowbell:6`), or a conga pattern disappears behind a 909.
- **Automatic repairs** (`.reverb` → `.room`, a `setcpm` line and so on) belong in `REPAIRS` in `validateMusicalSyntax.ts`. A repair is only suggested when the result passes the shared check. This replaces the older notes about `UNSUPPORTED_PATTERNS`, `SAMPLE_BANKS` and `INSTRUMENT_REGISTRY` for syntax and sounds.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
