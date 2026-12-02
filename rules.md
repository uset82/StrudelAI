# StrudelAI Engineering, Design & Security Rules (`rules.md`)

All contributors and coding agents (`Antigravity`, `ZCode`, `DeepSeek`) must follow these non-negotiable rules.

## 1. Real Instrument, Never Fake Decoration

- **Modular 3D Asset:** `public/models/StrudelAI.glb` must never be flattened into one static mesh. All 21 hardware parts must exist as named, addressable glTF nodes with accurate pivot origins.
- **Real Audio Signals Only:** Spectrum bars (`16-BAND SPECTRUM`), stereo `OUTPUT (L/R)`, `MASTER` meters, and pad LED beat flashes must read real Web Audio `AnalyserNode` / per-stem orbit data (`src/lib/audio/studioMeter.ts` & `src/lib/audio/workstationMasterBus.ts`). Never use `Math.random()` or fake timers to simulate audio meters.
- **No Unwired Controls:** Every visible button, pad, knob, fader, and tab on the 3D deck and OLED monitor must execute a real state/audio action via `src/store/useWorkstationStore.ts`.

## 2. Zero Cold Audio / Zero Background Workers on Page Load

- Navigating to `/` (`Home`) or any `#studio=` view must create **`0` `AudioContext`s**, **`0` audio `Worker`s**, and **`0` `getUserMedia` calls** until an explicit user interaction (`Play`, `Record`, `Initialize audio`, or `Mic`).
- Verified automatically by `tools/test-studio-view-browser.mjs` and `tools/test-3d-workstation-browser.mjs`.

## 3. Zero Cold-Blue Palette Invariant (Home, Garden, Strudel Chat)

- Consume `GROW` / `growThemeVars()` from `src/lib/studio/growThemeTokens.ts`.
- Zero occurrences of legacy cold-blue hex values (`#0e1218`, `#151922`, `#11161d`, `#191f28`, `#1a2029`, `#262d37`, `#20262d`, `#2b333c`, `#303640`, `#0f1319`, `#181d25`, `#0d1117`, `#0b0f14`, `#afb6c0`, `#9aa4b0`) in Home, OLED, Grow Chat Dock, and 3D Workstation styling.

## 4. API & Test Contract Stability

- Keep `/api/agent` request shape (`prompt`, `currentCode`, `currentState`, `frequencyData`, `arrangementContext`, optional `workstationContext`) and response shape (`type: "update_tracks"`, `thought`, `bpm`, `tracks` with keys `drums`, `bass`, `melody`, `voice`, `fx`) 100% backward-compatible.
- Preserve `HOME_EXAMPLE_PROMPT = 'Make a dusty 90 BPM beat'`, `Open Studio` navigation action, `#home-music-request`, `Play` / `Stop` / `See code`, and all existing `data-testid` / `aria-label` hooks tested by `test_workbuddy_home_garden.ts` and `tools/test-studio-view-browser.mjs`.

## 5. Security, Sandbox & Licensing Hygiene

- **Secret Hygiene:** Never read, print, copy, log, or commit `.env.local` values, OpenRouter/Gemini API keys, or authorization headers in source code, tests, docs, `taskplan.md`, or console logs.
- **Code Execution Sandbox:** AI-generated and user-edited OLED Strudel code must pass `validateStrudelCode` (`StrudelCodeAudioValidationAgent`) and `sanitizeCodeForEval` before evaluation. Strip/reject unsafe JS identifiers (`window`, `document`, `fetch`, `eval`, `Function`, `process`, `import`, `localStorage`, `cookie`).
- **Open-Source Licensing (AGPL-3.0 / MIT):** Preserve upstream license boundaries (`@strudel/*` and `superdough` are AGPL-3.0; `three`, `@react-three/*`, `zustand`, `@codemirror/*` are MIT). Keep upstream Strudel/Superdough code inside `node_modules` and document attributions cleanly.

## 6. Multi-Agent Concurrency & Verification Discipline

- **Exclusive File Ownership:** Agents only edit files assigned to their role in `AGENTS.md` and `docs/STUDIO_3D_WORKSTATION_AGENT_PROMPTS.md`.
- **Git Safety:** Never run `git checkout`, `git reset`, `git clean`, or `git stash` while peer agents are active.
- **Sequential Truthful Checkboxes:** Mark a checkbox `[x]` in `taskplan.md` only after the feature is implemented and verified by automated checks (`npx tsc --noEmit`, unit/contract tests, lint, build, or Chromium QA).

## 7. Garden 3D Botanical Synthesizer Rules

- **A real instrument, never a picture.** The ring, knobs and plant are interactive 3D, wired to `GardenAuditionEngine` and `gardenPatchControls`. No static images or SVG stand-ins for the instrument. The existing 2D renderer remains only as the no-WebGL fallback.
- **Keep the Garden test contracts:**
  - `#garden-radial-control` (`data-growth`, `-radii`, `-selected-branch`, `-hover-branch`, `-plant-seed`, `-dragging`, `-listening`), `[data-grow-surface]`, `[data-filter-wheel-handle]`, `[data-grow-controls]`, `[role=button][data-branch]`.
  - `[data-garden-plant-scene][data-renderer]`, `#garden-comparison-bar`, `[data-slot]`, `[data-tone-control]`.
  - All aria-labels and exact button texts.
  - Hold semantics: pressing never changes growth, release fades, cancel is immediate, and audio goes silent on hide, blur, hashchange and Escape.
- **Picking geometry is shared.** 3D wood is built from `getGardenPlantSkeleton()` and projected with the same oblique shear as `projectGardenPoint`, so the DOM hit layer and the 3D plant always agree.
- **AI honesty.** Garden AI replies come from `/api/garden/interpret`. If the provider fails, the deterministic local interpreter runs and the reply is labelled "Local interpreter — AI unavailable". Never claim AI success that did not happen.
- **Apply discipline.** Nothing changes the project until the user clicks Apply sound or Apply to Arrange. Both are undoable. Apply to Arrange writes the Playlist only on that explicit click.
- **One shared dev server per worktree** (`.next/dev/lock`): `http://127.0.0.1:3163`. One writer per file, as listed in `AGENTS.md` → "Garden 3D file ownership".

## 8. Blender 4.5 + AI 3D Engineering Discipline (All Agents: AG, CX, CL, ZC, DS)

- **Load `.agents/skills/blender-3d-workflow/SKILL.md` before any 3D work.**
- **Ruler vs. Sculpt Rule:** Code ruler-measurable hard-surface/architectural/procedural parts in Blender Python; use 3D generators (`Tripo`/`Hunyuan3D`) + Blender clean/rig only for sculpted organic forms.
- **Numbers Before Geometry:** Write or update `parts.json` / `orthographic-spec.json` (real-world metres, base centre `z = 0`, `0.0 mm` attachment gap, `apekshik/anymachine` `0..1` mechanical pivots) before modeling.
- **Mandatory Visual Render Inspection (Max 3 Rounds):** After every Blender script edit, run `tools/blender/blender_inspect_and_render.py` (`768 px` EEVEE `front`, `side`, `top`, `three_quarter` + `assembly-report.json`), visually inspect the rendered PNGs, list concrete discrepancies in `cm`/`mm`, and cap fixes at 3 rounds per part before reporting to the user.
