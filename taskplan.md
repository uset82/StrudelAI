# AI Strudel Music Assistant Redesign Task Plan

This file is the source of truth for the implementation pass.

## Current Status

* [x] Current system audit completed.
* [x] OpenRouter Agent SDK and Zod installed.
* [x] Shared music-agent pipeline implemented.
* [x] API and socket surfaces unified behind shared pipeline.
* [x] Validation, corpus data, and tests expanded.
* [x] Final automated verification completed.
* [ ] Human listening pass completed.

## Implementation Notes

* Use OpenRouter Agent SDK for bounded refinement, with deterministic local generation as the safety fallback.
* Keep the public `/api/agent` request and response shape stable.
* Treat training data as reference material, not as an exact-copy output library.
* Keep secrets out of generated docs, logs, and test fixtures.
* Keep repo-local Codex skills in `.agents/skills`; do not wire hosted OpenAI Skills API into production runtime unless the app later moves to OpenAI Responses API shell environments.

## Agent Guidance And Skills Hardening

* [x] Create root `AGENTS.md` with project overview, API contract, music-quality rules, checks, and security guidance.
* [x] Create `.agents/skills/strudel-music-generation/SKILL.md`.
* [x] Create `.agents/skills/strudel-validation/SKILL.md`.
* [x] Create `.agents/skills/music-quality-evaluation/SKILL.md`.
* [x] Create `.agents/skills/openrouter-agent-api/SKILL.md`.
* [x] Validate all four skill manifests with `quick_validate.py`.
* [x] Add server-flag-only music-agent debug metadata support.
* [x] Make legacy OpenRouter no-key behavior fall back locally instead of returning a provider setup error.
* [x] Add regression coverage for boom-bap drums-only, less-robotic contextual edits, drums-only retry, and malformed unsupported Strudel.
* [x] Run `npm run test:music-quality`, `npm run lint`, and `npm run build`.
* [ ] Confirm skill routing in a fresh Codex session: Strudel generation improvement -> `$strudel-music-generation`.
* [ ] Confirm skill routing in a fresh Codex session: broken Strudel repair -> `$strudel-validation`.
* [ ] Confirm skill routing in a fresh Codex session: listening-test expansion -> `$music-quality-evaluation`.
* [ ] Confirm skill routing in a fresh Codex session: OpenRouter fallback tuning -> `$openrouter-agent-api`.

## Human Listening Checklist

Use this table during manual listening passes after automated tests pass.

Browser engine baseline for the current revision: `rock` used TR909-labelled oscillator/noise aliases, sawtooth bass, and saw/square guitar. `make a dark electronic beat` resolved to a drum-only loop with the bass, melody and FX explicitly cleared. `add a little distortion to the guitar` could replace the arrangement. The tests now target recorded instrument IDs, real signal capture, a scoped FX edit, and a full electronic beat. Subjective comparison needs level-matched eight-bar masters and stems, with independent ratings of realism, groove, and harshness.

Run `node tools/test-studio-audio-browser.mjs http://localhost:3000` against the local dev server to capture playback and baseline pattern fixtures through the same audio graph. It writes stereo WAV masters and stems, matched listening copies, and `measurements.json` to the output directory it prints. `AETHER_QA_FAST=1` uses shorter captures and checks retry after a simulated failed sample download. For auditioning individual recorded instruments in the dev studio, open `/?audioQA=1`, initialize audio, then run `await window.aetherAudioQA.audition('aether_rock_guitar')` in the browser console. See the sample-bank catalog for the other IDs.

| Prompt | Expected Traits | Generated Code Summary | Genre Match | Listenability | Issues | Pass/Fail |
| --- | --- | --- | --- | --- | --- | --- |
| hi → rock → change only the last bass bar | Greeting remains chat; play a rock arrangement with recorded drum, bass and guitar samples. Only the bass changes; Undo restores the take. | Chromium exercised chat and Code, measured the bass audition (about −29.3 dBFS RMS), and compared all five source documents before Apply and after Undo. | Recorded rock sample roles verified in code | Pending human listening | PCM confirms a signal, not groove or timbre. Listen for a steady backbeat and a last-bar bass variation that fits the guitar. | Browser regression passed; listening pending |
| play some rock | Backbeat, bass, guitar-like riff, controlled distortion | 8-bar Chromium audit baseline (`rock`, 136 BPM, −23.8 LUFS, LRA 0.5 LU, TP −7.0 dBFS): recorded drums/bass clean, but dry single-note guitar (`gain(0.43)`, `rel(0.12)`, −30.3 LUFS) blended into bass and looped 1 bar 8×; `rock-driven` (`distortion: 0.15`, −22.7 LUFS) brought guitar up +3.4 dB cleanly | Partial (baseline) → Tuned for v2 | Baseline too flat/repetitive; v2 adds E-minor fifth guitar voicing + 2/4-bar phrasing | Recorded as `negative-013`; human listening pending on v2 | Baseline Fail → v2 Pending human |
| make a dark electronic beat | Pitched 4-on-floor kick, dark minor offbeat bass, audible moody motif, restrained multi-bar FX | 8-bar Chromium audit baseline (132 BPM, −23.7 LUFS, LRA 0.4 LU, TP −12.0 dBFS): clean punchy kick/bass, but buried triangle melody (`gain(0.16)`) and identical 1-bar loop + beat-4 noise sweep 8× | Partial (baseline) → Tuned for v2 | Baseline clean headroom but overly static/robotic; v2 adds 2-bar bass/melody/FX + 4-bar drum turnaround | Recorded as `negative-014`; human listening pending on v2 | Baseline Fail → v2 Pending human |
| hard rock | Stronger backbeat and E-minor root/fifth riff, distortion still controlled at 0.18 or lower | Reject OpenRouter refinements that raise guitar distortion to 0.2+ | TBD | TBD | Prior output sounded over-distorted and out of tune | TBD |
| make a guitar riff | Riff-focused rock texture, root/fifth relationship | TBD | TBD | TBD | TBD | TBD |
| funky groove | Syncopated drums, active bass, clipped chords | TBD | TBD | TBD | TBD | TBD |
| calm ambient music | Slow pads, no forced drums, spacious FX | TBD | TBD | TBD | TBD | TBD |
| drum and bass | 174 BPM, broken beat, rolling bass | TBD | TBD | TBD | TBD | TBD |
| something like eminen | Safe artist-reference rap traits, punchy half-time drums, low sub bass, no melodic lead unless requested | Prior output used generic C-minor triangle bass and clean sine hook | Fail | Fail | Too melodic; typo missed rap vocal-bed routing | Fail |
| thats no even close to eminen | Correction stays in safe rap vocal-bed traits with tighter drums/sub and no lead hook | Prior output added a C-minor square-wave hook and saw bass | Fail | Fail | Complaint plus typo still routed to melodic hook behavior | Fail |
| SSNN default preset during continuous playback | Continuous, even neural pulse stream; controls remain responsive; no bursty vibration or long dropouts | Prior implementation created up to 12 one-shot voices per animation frame and tied audio timing to repaint cadence | Fail | Fail | Bursty output, UI lag, and sound stopped after a few events | Fail |
| Generate techno, then listen in SSNN | Neural spikes and resynthesis should follow the workstation FFT while the 960-neuron simulation stays off the UI thread | Prior SSNN only used microphone FFT when SpecListen was enabled; otherwise generated tracks did not drive the LIF input | Fail | Fail | SSNN sounded autonomous/unrelated and the panel occasionally shook under simulation load | Fail |
| make a SSNN sound harder | SSNN should sound close, present, and punchy at the default master gain without masking the workstation mix | Default SSNN showed a high wet setting that was not wired to DSP, with conservative per-spike gain and wide placement | Fail | Fail | Neural voices sounded distant or behind the main mix even with visible spike activity | Fail |

---

# Interactive 3D Musical Instrument & Workstation Master Task Plan (`P1.01–P9.53`)

Tracks sequential execution across **Antigravity (`AG`)**, **ZCode (`ZC`)**, and **DeepSeek (`DS`)**. A checkbox is marked `[x]` only after implementation and automated verification pass. Detailed agent prompts live in `docs/STUDIO_3D_WORKSTATION_AGENT_PROMPTS.md`.

## Phase 1 — Project Foundation (`4`)/4`)
- [x] **P1.01 · `[AG]`** Audit existing StrudelAI app & initialize `uset82/webdesigner` (`wd_intake_project` -> `task-834086`).
- [x] **P1.02 · `[AG]`** Author `mainidea.md`, `AGENTS.md` (updated), `skills.md`, and `rules.md`.
- [x] **P1.03 · `[AG]`** Install React-19-compatible 3D/state/editor stack (`three`, `@types/three`, `@react-three/fiber@^9`, `@react-three/drei@^10`, `zustand@^5`, `@codemirror/*`), publish `src/store/useWorkstationStore.ts`, and verify `npx tsc --noEmit`.
- [x] **P1.04 · `[AG]`** Publish `taskplan.md` 53-task roadmap & `docs/STUDIO_3D_WORKSTATION_AGENT_PROMPTS.md`.

## Phase 2 — 3D Modelling in Blender 4.5 (`7`)/7`)
- [x] **P2.05 · `[AG]`** Generate orthographic reference spec (`docs/design/turntable-3d/orthographic-spec.json`) defining exact dimensions, `26°` OLED angle, platter diameter, gimbal pivot, 6 knobs, pitch fader, and 5 stem pads.
- [x] **P2.06 · `[AG]`** Build modular Blender 4.5 Python pipeline (`tools/blender/build_strudel_turntable.py`) with bevels, weighted normals, UVs, and local pivots.
- [x] **P2.07 · `[AG]`** Model `Chassis`, `Brass_Feet`, `OLED_Frame`, and `OLED_Display`.
- [x] **P2.08 · `[AG]`** Model `Turntable` assembly (`Platter`, `Vinyl_Record`, `Strobe_LED_Ring`, `Center_Weight`, `Tonearm`).
- [x] **P2.09 · `[AG]`** Model individual `Rotary_Encoders` (`Knob_Level`, `Knob_Filter`, `Knob_Resonance`, `Knob_Delay`, `Knob_Reverb`, `Knob_Room`), `Pitch_Fader`, and `Performance_Pads` (`Pad_Drums..Pad_FX`).
- [x] **P2.10 · `[AG]`** Create realistic PBR materials (anodized dark forest-olive aluminum, brushed CNC brass, clearcoat 180g vinyl, smoked OLED glass, emissive emerald/amber LED rings).
- [x] **P2.11 · `[AG]`** Export `public/models/StrudelAI.glb` via Blender 4.5 CLI and verify all 21 named nodes, pivots, and size budget in `test_turntable_glb_contract.ts`.

## Phase 3 — Three.js & React Three Fiber Integration (`6`)/6`)
- [x] **P3.12 · `[AG]`** Configure `<WorkstationCanvas3D />` (`src/components/turntable3d/WorkstationCanvas3D.tsx`, `SSR: false` + WebGL fallback + `0` cold `AudioContext`s).
- [x] **P3.13 · `[AG]`** Build typed `useStrudelTurntableGLTF.ts` loader preserving all 21 named nodes and pivot transforms.
- [x] **P3.14 · `[AG]`** Set up perspective studio camera, procedural studio lighting, warm brass rim highlights, and grounded `ContactShadows` (zero cold blue).
- [x] **P3.15 · `[AG + ZC]`** Mount 3D Workstation on Home (`StudioPresentation` + `HomeWorkstationChrome`) matching the hero composition.
- [x] **P3.16 · `[ZC + AG]`** Responsive desktop (`1440×900`, `1280×720`) & mobile (`390×844`) layouts + Grow-palette `StudioChatDock` & `SynplantGarden` polish (`0` cold blue).
- [x] **P3.17 · `[AG]`** Optimize rendering (`dpr={[1, 2]}`, zero-alloc `useFrame`, `prefers-reduced-motion`, clean disposal).

## Phase 4 — Interactive 3D Hardware Controls (`6`)/6`)
- [x] **P4.18 · `[AG]`** Wire clickable mechanical `Performance_Pads` (`Pad_Drums..Pad_FX`) with `-2.5mm` spring key travel & stem mute state.
- [x] **P4.19 · `[AG]`** Wire vertical-drag `Rotary_Encoders` (`LEVEL`, `FILTER`, `RESONANCE`, `DELAY`, `REVERB`, `ROOM`) with `Shift` fine-tune, double-click reset, `-135°..+135°` rotation, and 5-LED bar feedback.
- [x] **P4.20 · `[AG]`** Wire draggable 3D `Pitch_Fader` (`-8%..+8%`) with center `0%` detent snap.
- [x] **P4.21 · `[AG]`** Animate `Platter`, `Vinyl_Record`, `Center_Weight`, and `Strobe_LED_Ring` in `useFrame` proportional to `BPM × (1 + pitchRatio)` with inertial spin-up/down.
- [x] **P4.22 · `[AG]`** Animate articulated `Tonearm` cue lift, groove tracking (`0° → 19°`), and smooth return on `Stop`.
- [x] **P4.23 · `[AG]`** Drive `Pad_Drums..Pad_FX` LED rim emissive intensity from real per-stem `readStudioStemLevel(track)` energy + mute/solo state.

## Phase 5 — Strudel + Web Audio Real-Time Engine Binding (`7`)/7`)
- [x] **P5.24 · `[AG]`** Bridge `useWorkstationStore` to `engine.ts` & `StudioPresentation` (unified Home/Studio transport & live code sync).
- [x] **P5.25 · `[AG]`** Connect 3D & OLED `Play` / `Stop` controls with user-gesture audio unlock (`0` cold `AudioContext`s).
- [x] **P5.26 · `[AG]`** Wire 5-stem pad toggles to real per-orbit Superdough gain muting (`STUDIO_ORBITS 11..15`) + Strudel layer state.
- [x] **P5.27 · `[AG]`** Build `src/lib/audio/workstationMasterBus.ts` connecting all 6 knobs (`LEVEL`, `FILTER`, `RESONANCE`, `DELAY`, `REVERB`, `ROOM`) to zipper-free Web Audio master DSP (`GainNode`, `BiquadFilterNode`, soft limiter) + live Strudel `.delay()`/`.room()`/`.size()`.
- [x] **P5.28 · `[AG]`** Wire live `BPM` (`40–240`) and `PITCH` (`-8%..+8%`) modulation to Strudel tempo/CPS & speed in real time.
- [x] **P5.29 · `[AG]`** Expose real 16-band logarithmic FFT spectrum (`32 Hz – 16 kHz`) & stereo `L/R` + `MASTER` dBFS readings from the post-bus `AnalyserNode`.
- [x] **P5.30 · `[AG]`** Implement live Master Audio Recording (`[● Record]`) via `MediaStreamAudioDestinationNode` + `MediaRecorder` with downloadable audio export.

## Phase 6 — Interactive OLED Monitor Application (`5`)/5`)
- [x] **P6.31 · `[ZC]`** Embed live `<TurntableOledScreen />` inside `OLED_Display` via Drei `<Html transform occlude>` with pointer-event isolation.
- [x] **P6.32 · `[ZC]`** Integrate CodeMirror 6 (`OledCodeMirrorEditor.tsx`) with Grow dark-subsoil syntax theme, line numbers, and `Ctrl/Cmd+Enter` live evaluation.
- [x] **P6.33 · `[ZC]`** Wire inline Strudel validation diagnostics & Format/Reset action in the OLED bar.
- [x] **P6.34 · `[ZC]`** Build `CODE`, `MIX`, `ARRANGE`, and `GARDEN` sub-views inside the 3D OLED screen.
- [x] **P6.35 · `[ZC]`** Synchronize OLED transport controls (`Play`, `Stop`, `Record`, `BPM`, `KEY`, `BARS`) bidirectionally with `useWorkstationStore`.

## Phase 7 — AI Music Generation & Streaming to the 3D Instrument (`7`)/7`)
- [x] **P7.36 · `[DS]`** Harden OpenRouter Agent SDK orchestration (`openrouterAgent.ts` + `route.ts`) for optional `workstationContext` & immediate deterministic fallback.
- [x] **P7.37 · `[DS]`** Connect specialized music agents for full-track rock/boom-bap/acid prompts and contextual stem refinements.
- [x] **P7.38 · `[DS]`** Emit cohesive 5-stem `tracks` + clean OLED-ready `displayCode` (`stack(...)`) with bar-aware phrasing.
- [x] **P7.39 · `[DS]`** Validate generated stems via `validateGeneratedTracks` + `StrudelCodeAudioValidationAgent`.
- [x] **P7.40 · `[DS]`** Enforce strict JS sandbox isolation on AI-generated Strudel output.
- [x] **P7.41 · `[DS + ZC]`** Author `src/lib/studio/strudelShowcase.ts` & wire starter pills, `"What Is Strudel?"`, and live code reveal in the OLED monitor.
- [x] **P7.42 · `[DS]`** Support multi-turn conversational stem refinement without overwriting untouched stems.

## Phase 8 — Sound Realism & Mastering (`5`)/5`)
- [x] **P8.43 · `[DS]`** Wire multi-velocity acoustic rock drums (`aether_rock_kick/snare/hat`) and TR808/909 kits.
- [x] **P8.44 · `[DS]`** Tune electric/sub bass, distorted/clean guitar, and warm Rhodes/synth voicings.
- [x] **P8.45 · `[DS]`** Apply velocity accents, ghost notes, and human timing feel.
- [x] **P8.46 · `[AG + DS]`** Calibrate mix headroom & master soft-limiting (`truePeak < -1.0 dBFS`, `60–250 Hz` separation).
- [x] **P8.47 · `[AG]`** Execute real Chromium Web Audio capture + EBU R128 LUFS / true-peak measurement & WAV listening QA for the 132 BPM rock benchmark prompt.

## Phase 9 — Testing, Optimization & Production Verification (`6`)/6`)
- [x] **P9.48 · `[AG]`** End-to-end Chromium 3D & OLED control verification (`tools/test-3d-workstation-browser.mjs`).
- [x] **P9.49 · `[DS]`** Pass AI composition, validator, and music-quality suites (`test_3d_workstation_agent.ts`, `npm run test:music-quality`, `test_agent_validator.ts`).
- [x] **P9.50 · `[AG]`** Verify audio-visual synchronization, `0` cold `AudioContext`s (`tools/test-studio-view-browser.mjs`), and `0` cold-blue CSS on Home/Chat/Garden.
- [x] **P9.51 · `[AG]`** Security, CSP/sandbox, secret hygiene, and AGPL-3.0 licensing audit.
- [x] **P9.52 · `[AG]`** Optimize `StrudelAI.glb` (`< 1.5 MB`) & Next.js chunk splitting; pass `npx tsc --noEmit`, `npm run lint`, `npm run build`, `npm run test:studio`.
- [x] **P9.53 · `[AG]`** Finalize `taskplan.md` (`53/53 [x]`), `uset82/webdesigner` review artifact, and `walkthrough.md`.


## 3D Workstation, OLED Deck & Grow Palette (ZCode)

* [x] P3.15 Home chrome: nav, hero, deck slot (`WorkstationCanvas3D`), starter pills, recessed composer with `Use example` + brass generate key, five footer cards. Evidence: `docs/design/studio-ui/verification/turntable-3d/zcode/handoff.md`.
* [x] P3.16 Cold-blue palette removed from Home, chat, Arrange card and `.wb-home*`; Garden chrome repainted to moss/brass/emerald with every `aria-*`/`data-*` kept. Gate: `test_zcode_3d_oled_and_grow_ui.ts` ZC3D-2.
* [x] P6.31 OLED screen frame, status bar, hardware tab rail, pointer/key containment.
* [x] P6.32 CodeMirror 6 editor with Strudel theme, Mod-Enter run and shortcut containment.
* [x] P6.33 Non-blocking inline diagnostics + Format / Reset.
* [x] P6.34 OLED MIX / ARRANGE / GARDEN sub-views against the shared store.
* [x] P6.35 / P7.41 Real-analyser spectrum, L/R and master meters with `scaleY`/`scaleX`, plus the transport strip (play, stop, record, take download, BPM/KEY/BARS).
* [x] Verification: 11 unit contracts, three-viewport Chromium run (0 cold hexes, 44 px, 0 h-scroll, Space contained), `tsc`, `lint`, `build`.

Notes: the palette tokens publish from `src/lib/studio/growThemeTokens.ts` and `:root`; drei's GLB decoders are off because the model is uncompressed and their workers broke the cold-nav worker budget.

---

# Garden 3D Botanical Synthesizer Task Plan (`G1–G10`)

**Lead:** Claude (`CL`). **Lanes:** Codex (`CX`), ZCode (`ZC`), DeepSeek (`DS`). Prompts: `docs/GARDEN_3D_AGENT_PROMPTS.md`. File ownership: `AGENTS.md` → "Garden 3D file ownership".

A box is `[x]` only after it is implemented **and** verified. Phases run in order within each lane. Lanes run in parallel once the contracts they depend on are published. The shared dev server is `http://127.0.0.1:3163`.

## G1 — Audit, production sync, baseline, agents
- [x] G1.01 [CL] Read-only audit of the Garden, the studio shell/audio/chat and the 3D/test tooling.
- [x] G1.02 [CL] Sync production's Garden (`origin/main` e5739b3, 92 files) into the worktree as uncommitted changes. The reversible patch is `scratch/garden3d/origin-main-e5739b3.patch`.
- [x] G1.03 [CL] Add `playwright-core` 1.65.2 as a dev dependency. It downloads no browsers; it drives Edge or the existing ms-playwright Chromium.
- [x] G1.04 [CL] Baseline static checks on the synced tree:
  - `tsc`: 0 errors.
  - Garden unit suites: 68/68.
  - `test:studio`: 147 pass, 1 skip, 0 fail.
  - `lint`: 2 errors + 3 warnings, all pre-existing outside the Garden lane: react-hooks errors in `turntable3d/WorkstationCanvas3D.tsx`, unused symbols in `HomeRequestPanel.tsx` and `scratch_grow_harness.mjs`.
- [x] G1.05 [CL] Baseline screenshots in `docs/design/garden-3d/baseline/`:
  - Garden at 1672×941, 1920×1080, 1440×900, 1280×720 and 390×844.
  - Home, Arrange, Code, DJ, SSNN, Voice and Hub at 1440×900.
  - Every page: 0 cold AudioContexts / Workers / mic, 0 console errors.
- [x] G1.06 [CL] Browser suites run on `:3163` after the user restarted the dev server (stale CSS cache cleared). Results, analysed:
  - `tools/test-studio-grow-instrument-browser.mjs` → **PASS** at 1440×900 and 390×844, including with the live 3D Garden.
  - `tools/test-studio-garden-browser.mjs` → fails only on "Garden adapts to open chat on laptop" (1280×720, chat docked). Cause: production's overlay library (`.garden-library[data-open="false"]` → `display:none`, synced from origin/main) versus the test's stacked-library expectation. Every other condition in that check passes. Pre-existing drift, to be resolved with ZCode's G3 breakpoints.
  - `tools/test-studio-view-browser.mjs` → the raw-CDP audio harness times out on its first `Page.navigate` (`#studio=ssnn`). The same navigation with the same allow-same-origin interception commits in 137 ms and loads in 566 ms via Playwright, so the stall is in the harness, not the app. Reported to Codex (CX-06); the cold-load contract was verified separately (0 AudioContexts, 0 Workers on the live 3D Garden).
- [x] G1.07 [CL] Reference saved: `assets/references/garden-target.webp` (1672×941, lossless).
- [x] G1.08 [CL] Docs: `CLAUDE.md` plus Garden 3D sections in `AGENTS.md`, `mainidea.md`, `skills.md`, `rules.md` and this checklist.
- [x] G1.09 [CL] Nine role cards in `.agents/agents/`, mirrored to `.claude/agents/`.
- [x] G1.10 [CL] Publish contracts: `src/store/useGardenStore.ts`, `src/components/garden3d/panels/types.ts`, `src/components/studioChromeTypes.ts`. The interpret schema and the hap-hook signature are fixed in the lane prompts.
- [x] G1.11 [CL] Lane prompts with the mandatory frontend design skills & agents block: `docs/GARDEN_3D_AGENT_PROMPTS.md`.
- [x] G1.12 [CL] Post "Garden 3D G1 complete" to the delegator (msg_1796168209361, to all).

## G2 — Design reconstruction → user checkpoint
- [x] G2.01 [CL] `docs/design/garden-3d/design-system.md`: measured proportions, tokens, type scale, radii, materials, component states, responsive rules, and the Figma fallback note.
- [x] G2.02 [CL] Tokens: `src/lib/studio/gardenDesignTokens.ts` + `src/styles/garden3d-tokens.css`. They extend `GROW`, with zero cold blue.
- [x] G2.03 [CL] Living sheet `docs/design/garden-3d/design-system.html`, captured by Playwright.
- [x] G2.04 [CL] Dev-only `/garden-lab` route: a full-layout static mock with fixture data.
- [x] G2.05 [CL] Live R3F look-dev instrument in `/garden-lab`: housing, 12 sectors, 5 knobs, glass, and a first-pass plant on the `bass:subsoil` skeleton.
- [x] G2.06 [CL] Side-by-side and diff against the reference → user checkpoint. Post "Garden 3D G2 checkpoint approved" only after the user approves.
  - Evidence ready, approval pending: `docs/design/garden-3d/checkpoint/compare-full-1672x941.png`, `compare-instrument.png`, `diff-full-1672x941.png`, `design-system.png`, review log `docs/design/garden-3d/img2threejs-review-log.md`.
  - Verified: 3 render passes (68 draw calls, 125k tris); `test_garden_3d_geometry.ts` + `test_garden_3d_waveform.ts` 9/9 (shear = projectGardenPoint within 0.01, 12 × 30° sectors, determinism, token mirror); Garden unit suites 63/63; `tsc` and `eslint` clean.

## G3 — Front-end reconstruction
- [ ] ZC-01 [ZC] StudioTopBar (single row: tabs, transport, BAR·BEAT / BPM / KEY, meters, toggles, settings).
- [ ] ZC-02 [ZC] StudioLedMeters (real L/R analyser, transform-only, reduced motion).
- [ ] ZC-03 [ZC] StudioSettingsPopover (real settings only, accessible).
- [ ] ZC-04 [ZC] ProjectBrowser restyle (PROJECT, CHANNELS with honest meters and ⋯ menus, LIBRARY).
- [ ] ZC-05 [ZC] StudioChatDock (⋯ menu, status dot, instrument pill, bubbles, placeholder, gardenCard slot).
- [ ] ZC-06 [ZC] Garden panels (header, mode tabs, mutation library, selected-branch panel, seed-tools strip, chat patch card); the variations tray stays in Claude's lane.
- [ ] ZC-07 [ZC] MiniWaveform drawn from real or computed data.
- [ ] ZC-08 [ZC] Layout CSS: reference grid and responsive/collapsible breakpoints; CSS contracts kept.
- [ ] ZC-09 [ZC] `test_zcode_garden3d_ui.ts` + existing UI contract suites.
- [ ] ZC-10 [ZC] Visual QA at 5 viewports with the frontend-design subagents.
- [ ] G3.CL [CL] Mount the ZCode components in `SonicInterface.tsx` / `SynplantGarden.tsx`. Existing Garden suites green; every workspace re-shot.

## G4 — 3D instrument geometry
- [x] G4.01 [CL] Sheared orthographic camera equal to `projectGardenPoint`, with a unit test (≤ 0.01 units). — verified by test_garden_3d_geometry.ts G3D-G3 (shear = projectGardenPoint within 0.01 units over 100+ skeleton points)
- [x] G4.02 [CL] DOM-aligned scene: `#garden-radial-control` → world frame [−100, 100]; knob centres from `[data-tone-control]`. — GardenInstrumentStage measures #garden-radial-control and [data-tone-dial]; live Garden at 1440×900 shows ring and knobs aligned (checkpoint/live-garden-g4-*.png)
- [x] G4.03 [CL] Housing: brass rim, anodised body, recessed chamber. — lathe profiles traced CCW (outward normals); polished bezel and inner ring
- [x] G4.04 [CL] 12 sectors: 30° each, C at 12 o'clock, clockwise; hover/pressed/selected materials; unit test. — G3D-G1/G2: 12 × 30° sectors, C at 12 o'clock, clockwise, radii equal to the DOM hit layer; idle/hover/selected materials, pressed travel
- [x] G4.05 [CL] Glass chamber: fresnel, no transmission pass, raycast off. — GlassChamber fresnel rim + window reflection, no transmission, raycast off
- [x] G4.06 [CL] Five knobs: brushed-brass cap, knurled skirt, indicator, value arc; rotation −125°…+125°. — RotaryKnob3D on the GardenToneControls ranges (toneValue01), −125°…+125°, fitted to each DOM dial
- [x] G4.07 [CL] Materials and local Lightformer lighting (no CDN HDR); WebGL missing/lost → 2D fallback. — grow-subsoil Lightformer rig (no HDR/CDN); WebGL missing or lost keeps the 2D GardenPlantScene (stage switches to r3f only after the first frames)

## G5 — Procedural botanical system
- [x] G5.01 [CL] `botanicalGenome.ts` (genome + tone controls → traits), with determinism tests. — test_garden_3d_botanical.ts G3D-B1; mapping doc docs/design/garden-3d/botanical-genome.md
- [x] G5.02 [CL] Tapered wood sweep on the `getGardenPlantSkeleton` twigs; the shader growth reveal equals `twigProgress`. — growthReveal.ts; G3D-B2 pins the GLSL formula to twigProgress; dragging updates one uniform, no geometry rebuild
- [ ] G5.03 [CL] Instanced leaves (3 shapes) with vein normals, translucency and wind.
- [x] G5.04 [CL] Seed pod, roots, tendrils, moss. — onion bulb with ribs, golden roots, tendrils, peat moss
- [ ] G5.05 [CL] Blender 4.5 asset script, `public/models/garden/garden-botanical.glb` and `test_garden_glb_contract.ts`.
- [ ] G5.06 [CL] Growth animation on new variations; deterministic `?visualQA=1` mode.

## G6 — Interaction
- [x] G6.01 [CL] Sector hover/pressed/selected states driven by the DOM layer; audition through the existing engine.
- [ ] G6.02 [CL] Knob states; drag/keyboard/reset parity with `GardenToneControls`.
- [ ] G6.03 [CL] Branch hover/selected/dragging states, plus a tooltip (synth, cutoff, resonance, envelope at the current growth).
- [ ] G6.04 [CL] Leaf/endpoint preview; Plant seed from the selected variation.
- [ ] G6.05 [CL] Keyboard and touch parity; reduced motion.

## G7 — Audio
- [x] CX-02 [CX] `subscribeScheduledHaps()` + `test_engine_hap_listener.ts`.
- [ ] G7.01 [CL] Analyser tap in `GardenAuditionEngine` (post-compressor, built after a gesture).
- [ ] G7.02 [CL] Active-note sector glow from scheduled haps; energy-reactive seed pulse and sway.
- [ ] G7.03 [CL] Verify ranges, smoothing, gain caps, no clicks (PCM) and zero cold contexts. Mapping doc: `docs/design/garden-3d/botanical-genome.md`.

## G8 — AI
- [x] DS-01 [DS] Request/response schemas, plus clamp and sanitize helpers.
- [x] DS-02 [DS] Deterministic, client-safe local interpreter.
- [x] DS-03 [DS] OpenRouter interpreter (timeout, cost cap, injection-safe, never a fake success).
- [x] DS-04 [DS] `/api/garden/interpret` route.
- [x] DS-05 [DS] `gardenInterpretClient.ts` with a labelled local fallback.
- [x] DS-06 [DS] `gardenCopy.ts` (frontend-skill tone).
- [x] DS-07 [DS] `test_garden_interpreter.ts` + `test:music-quality`, `tsc`, `lint`.
- [x] DS-08 [DS] `docs/design/garden-3d/ai-garden-interpretation.md`.
- [x] DS-09 [DS] Garden listening checklist; failures converted into regression tests.
- [x] G8.01 [CL] Chat routing: Garden request → `/api/garden/interpret` → `biasOverrides` + controls → A/B/C growth.
- [x] G8.02 [CL] Patch cards in chat (with ZC-05/06); Apply to Arrange on explicit click, undoable.
- [ ] G8.03 [CL] Fallback labelling verified; paired-IDE protocol unchanged.

## G9 — Visual refinement
- [x] CX-01 [CX] Shared Playwright launcher with PCM tap and cold-load spies.
- [ ] CX-03 [CX] Visual harness: composites, heatmaps and region metrics at 5 viewports, plus all workspaces.
- [x] G9.01 [CL] Iterate until within tolerance: panel widths ±2 %, ring Ø ±3 %, knob centres ±1.5 % of width. Desktop geometry passed at 1672×941, 1920×1080 and 1440×900. The compact checks cover the library drawer and phone controls.
- [x] G9.02 [CL] Reference, before and live comparison, measured deltas and design differences in `docs/design/studio-ui/verification/garden-3d/claude/handoff.md`.

## G10 — Performance and final validation
- [ ] CX-04 [CX] Functional E2E (`tools/test-garden-3d-browser.mjs`).
- [ ] CX-05 [CX] GPU FPS, renderer budgets and leak check (`tools/test-garden-3d-perf.mjs`).
- [ ] CX-06 [CX] Per-phase regression runs recorded.
- [ ] CX-07 [CX] Audio evidence with `look_at_audio.py`.
- [x] DS-09 [DS] Garden listening checklist; failures converted into regression tests.
- [ ] G10.01 [CL] Budgets met (≤ 90 calls; ≤ 250k / 120k triangles) and FPS measured headed.
- [ ] G10.02 [CL] Full regression: `tsc`, `lint`, `build`, `test:studio`, Garden unit and browser suites, cold-load view test, all workspaces re-shot, console errors investigated.
- [ ] G10.03 [CL] Docs synced and the final checklist reviewed.


---

# Living Arrangement Studio Master Task Plan (`A1–A8`)

Tracks sequential execution of the `#studio=arrange` Living Arrangement Studio upgrade matching the botanical industrial hardware reference. A checkbox is marked `[x]` only after implementation and automated verification pass.

## Phase A1 — Foundation, Numbers & Blender 4.5 Assets
- [x] **A1.01** Complete codebase audit, 13-repo open-source & license review, and publish sequential `A1–A8` checklist in `taskplan.md`.
- [x] **A1.02** Verify Blender 4.5 environment (`tools/blender/blender_doctor.py`) and author physical metric specification (`docs/design/arrange-3d/parts.json`).
- [x] **A1.03** Build headless Blender 4.5 asset pipeline (`tools/blender/build_arrange_assets.py`) generating `public/models/arrange/arrange-hardware.glb` (`< 1 MB`, zero Draco/KTX2/Meshopt) plus studio-lit alpha WebP renders (`knob-brass.webp`, `fader-cap-brass.webp`, `arrange-sprout-corner.webp`, `arrange-vine-top.webp`).
- [x] **A1.04** Run 4-view visual render inspection (`blender_inspect_and_render.py` / `contact_sheet.mjs`) and verify `test_arrange_glb_contract.ts` passes.

## Phase A2 — Arrangement Data Model, Spline Automation & Command Engine
- [x] **A2.05** Extend `src/types/sonic.ts` backwards-compatibly with `AutomationParameter`, `AutomationPoint`, `LaneAutomation`, `Lane.trimDb`, and clip waveform/audio metadata (`audioAssetId`, `waveformPeaks`, `trimStartBars`).
- [x] **A2.06** Extend `src/lib/arrangement/commands.ts` with Zod-validated `split_clip`, `set_clip_gain`, `set_lane_fx`, `set_lane_automation`, and `set_total_bars` commands.
- [x] **A2.07** Update `src/lib/arrangement/sessionSync.ts` default palette tokens (zero blue/cyan/purple) and starter arrangement markers (`Intro`, `Verse`, `Bass build`, `Drop`) + default Reverb spline automation curve while keeping all existing test IDs intact.
- [x] **A2.08** Verify `test_studio_arrangement.ts` passes with zero regressions.

## Phase A3 — Real Per-Lane Web Audio Orbits, Live Bus & Automation DSP
- [x] **A3.09** Implement `src/lib/audio/arrangementAudioBus.ts` (deterministic per-lane orbits `11..N`, zipper-free live Gain/Pan/Filter/Master control, real post-FX stereo `AnalyserNode` taps, 16-band logarithmic FFT spectrum, and real-time automation curve modulation; `0` cold `AudioContext`s).
- [x] **A3.10** Add `readStudioOrbitLevel(orbit)` to `src/lib/audio/studioMeter.ts` and route `buildArrangementCode()` in `src/lib/strudel/engine.ts` to per-lane `.orbit()` + `trimDb` + pan/FX + automation compilation.
- [x] **A3.11** Add unit tests verifying per-lane orbit compilation, dB/gain math, automation sampling, and zero cold `AudioContext` creation.

## Phase A4 — Multi-Modal Timeline, Tools, Waveforms, MIDI & Automation Lanes
- [x] **A4.12** Implement `src/components/arrange/ArrangementWaveformCanvas.tsx` (HiDPI canvas waveform renderer supporting decoded `AudioBuffer` peak pyramids + deterministic Strudel vocal/audio envelope synthesis).
- [x] **A4.13** Implement `src/components/arrange/ArrangementAutomationLane.tsx` (interactive cubic spline editor with draggable control points, click-to-add, double-click-to-delete, and parameter selector).
- [x] **A4.14** Implement `src/components/arrange/ArrangementClipInspectorPopover.tsx` (inline non-destructive clip pattern, synth/sample, gain, and `.wav/.mp3` import inspector).
- [x] **A4.15** Upgrade `ArrangementClipPreview.tsx` (waveform for Vocals/Audio, multi-row velocity drum ticks for Drums, emerald MIDI note bars for Bass/Guitar/Synth) and `ArrangementView.tsx` (Select/Draw/Split tools, loop preset menu, zoom slider, track header LED meters, preview patch overlay, botanical vine accent).
- [x] **A4.16** Restyle `src/components/playlist.css` to the locked obsidian-moss / forest-olive / warm brass / chlorophyll visual system (`0` cold blue/cyan/purple).

## Phase A5 — Tactile Brass Hardware Console Mixer & Shell Integration
- [x] **A5.17** Build `src/components/arrange/RotaryBrassKnob.tsx` (`webaudio-controls` drag/Shift/double-click/wheel/ARIA ergonomics + Blender spun-brass cap + SVG chlorophyll arc).
- [x] **A5.18** Build `src/components/arrange/ArrangementConsoleMixer.tsx` & `ArrangementConsoleMixer.module.css` (channel strips with `GAIN`/`PAN` brass knobs, `M`/`S` optical keys, calibrated dB scale, Blender brass fader cap, real 14-segment vertical LED meter, tabular dB readout; plus `MASTER` strip with `OUTPUT L/R` LEDs and `SPECTRUM (16-BAND)`).
- [x] **A5.19** Wire real `SONG`-mode per-channel LED meters in `ProjectBrowser`, Arrange `Record` control, and bottom-left Blender sunlit sprout vignette in `studioBotanicalShell.css`.

## Phase A6 — Full-Privilege AI Arrangement Co-Producer & Chat Card
- [x] **A6.20** Upgrade `src/lib/studio/arrangeChatPlan.ts` (`ArrangementAgentPatch` v2 supporting multi-section clip ops, new lanes, markers, mixer dB/pan/reverb/delay/filter, automation curves, structured `changes[]` diffs, 16-bar `energyCurve`, and `ARRANGE_QUICK_SUGGESTIONS`).
- [x] **A6.21** Upgrade `/api/agent` & `src/lib/music-agent/` to generate validated multi-section arrangement patches (sections, transitions, risers, basslines, automation, mixer edits) via OpenRouter + deterministic fallback and `StrudelCodeAudioValidationAgent`.
- [x] **A6.22** Redesign `ArrangeChatCard.tsx` & `ArrangeChatCard.module.css` to match the `Arrangement Update` card (energy curve SVG, emerald checkmark diffs, `Preview changes`, brass `Apply to arrangement`, `Discard`, and `Undo`).
- [x] **A6.23** Wire non-destructive `Preview changes` live playback + `Apply to arrangement` + `Discard` + `Undo` + direct-push option + Arrange pills/quick suggestions in `SonicInterface.tsx`, `useSonicSocket.ts`, and MCP/CLI command parity.

## Phase A7 — Project Export & Real WAV Audio Bounce
- [x] **A7.24** Implement `src/lib/arrangement/arrangementExport.ts` (Zod-validated `.strudel-project.json` export/import, `.strudel.js` score export, and real stereo `.wav` PCM bounce) and wire into Arrangement toolbar + Project menu.

## Phase A8 — Final Verification, Browser/Audio QA & Walkthrough
- [x] **A8.25** Write `test_living_arrangement_studio.ts` covering commands, orbit compilation, automation DSP, AI v2 patches, export/WAV encoding, and zero cold-blue CSS assertions.
- [x] **A8.26** Write and run Playwright E2E + audio + 5-viewport visual QA suite (`tools/test-living-arrangement-browser.mjs`) at `1672×941`, `1920×1080`, `1440×900`, `1280×720`, and `390×844` verifying real audible PCM output, live meters, clip/automation/mixer/AI chat workflows, and zero console errors.
- [x] **A8.27** Run full regression (`npx tsc --noEmit`, `npm run test:studio`, `npm run test:music-quality`, `npx tsx test_agent_validator.ts`, `npm run lint`), mark all verified boxes `[x]`, and deliver final visual walkthrough.


---

# Zero-Friction Live DJ Booth & Multi-AI Live DJ Arena Benchmark (`DJ3.01–DJ3.28`)

## Phase DJ3.1 — Core Bug Fixes & Frame-0 Key Accuracy
- [x] **DJ3.01** Claim `D:\Proyectos\StrudelAI-main\StrudelAI-main` in `../.delegator` and create branch `agy/live-dj-arena-v3` from newest `origin/main`.
- [x] **DJ3.02** Fix undefined `prompt` crash in `detectSpecificSong`, `detectArtistOrConcept`, `getTemplateForPrompt` (`src/lib/music/genreTemplates.ts`), and `validateGeneratedTracks` (`src/lib/music/strudelValidation.ts`).
- [x] **DJ3.03** Add regression unit tests in `test_music_quality.ts` covering prompt-less `validateGeneratedTracks(tracks)` across 5-stem live DJ scores.
- [x] **DJ3.04** Seed initial `musicalKey` in `src/components/SonicInterface.tsx` via `detectScoreMusicalKey` (`src/lib/studio/songKey.ts`) and `seedHeardKey` (`src/hooks/useHeardKey.ts`) so Frame-0 displays the true key immediately.

## Phase DJ3.2 — Lossless Stereo WAV + Built-In Synchronized Audio+Video Showcase Recorder
- [x] **DJ3.05** Extend `TakeStart`, `TakeLog`, `TakeSummary`, and `TakeFiles` in `src/lib/studio/takeArchive.ts` with `startedAtMs`, `downbeatAtMs`, `endedAtMs`, `audioBytes`, `wavAudio`, and `videoBlob`.
- [x] **DJ3.06** Build `src/lib/studio/showcaseVideoRecorder.ts` with post-gesture `AudioWorklet` stereo PCM `.wav` capture + `1280×720 @ 30 fps` Visualizer & HUD Canvas + `MediaStreamAudioDestinationNode` Audio+Video muxer (`.mp4` H.264/AAC preferred, `.webm` VP9/Opus fallback).
- [x] **DJ3.07** Wire lossless `.wav` + optional `[ ] Record showcase video (with audio)` into `startMasterRecorder` / `startRecordedTake` in `src/components/SonicInterface.tsx`, preserving `0` cold `AudioContext`s and `0` cold `Worker`s.
- [x] **DJ3.08** Update `Saved take` UI in `src/components/code3d/LiveTakePanel.tsx` with formatted duration + byte size + `#shortId` and explicit `Download WAV master`, `Download video (with audio)`, `Download WebM audio`, and `Download take log` controls.
- [x] **DJ3.09** Extend and pass `tools/test-live-take-archive.mjs` asserting lossless WAV header/PCM integrity and non-silent stereo audio inside recorded showcase video blobs.

## Phase DJ3.3 — Zero-Friction Live Improvisation & Batch MCP v1.3
- [x] **DJ3.10** Create `src/lib/studio/djMacros.ts` implementing 7 beat-quantized live DJ macros (`pre_drop_cut_1b`, `pre_drop_cut_2b`, `dub_echo_throw`, `bass_swap_cut`, `bass_sub_slam`, `master_lpf_riser_4b`, `drum_stutter_fill_2b`).
- [x] **DJ3.11** Add Bar-1 Opening Score Lock (`data-live-lock-opening`), 1-click Setlist JSON Import/Export (`data-live-import-setlist`, `data-live-export-setlist`), and 7 smoked-glass DJ Macro Pads (`strudel-optical-button`, zero cold blue) to `src/components/code3d/LiveTakePanel.tsx`.
- [x] **DJ3.12** Extend `hostedPerformCommandSchema` (`src/lib/studio/hostedLanes.ts`) and `hosted_perform` (`src/lib/studio/hosted/mcp.ts`) to accept batched `moves[]` (up to 16 timed bar/beat moves per call) and `macro` shortcuts.
- [x] **DJ3.13** Upgrade `/owner/{id}/sync` (`src/lib/studio/hosted/service.ts`) and `src/lib/studio/browser-perform.ts` to deliver & acknowledge up to `8` queued commands per sync cycle while preserving v1.1/v1.2 single-command backwards compatibility.
- [x] **DJ3.14** Add read/draft-scoped `hosted_rehearse` MCP tool and expose privacy-safe `browserConnected` + `lastBrowserSyncAgoMs` room presence in `hosted_pair_request` and `hosted_help`, plus CLI subcommands (`rehearse`, `macro`, `batch-perform`) in `tools/studio-hosted/live-cli.mjs`.
- [x] **DJ3.15** Add contract & integration tests in `test_studio_hosted_mcp.ts` covering batch `moves[]`, multi-command sync, `hosted_rehearse`, and `browserConnected`.

## Phase DJ3.4 — FOH Sound Engineer Ears v2 & Structured Section Rehearsals
- [x] **DJ3.16** Extend `src/lib/audio/ears.ts` with ~21 ms envelope tracking for `pumpingDb`, `lowEndClash` (`40–140 Hz` kick+bass overlap warning), `crestFactorDb`, and `fohHints`.
- [x] **DJ3.17** Extend `src/lib/studio/rehearse.ts` and `src/components/code3d/LiveTakePanel.tsx` (`data-live-rehearsal-table`) to return and render per-section rehearsal rows (`bar`, `label`, `loudness`, `deltaLufs`, `peak`, `key`, `stemLufs`, `problems`).
- [x] **DJ3.18** Add deterministic DSP unit tests in `test_studio_ears_and_rehearsal.ts` verifying `pumpingDb`, `lowEndClash`, and `buildSetRehearsalSection`.

## Phase DJ3.5 — StrudelAI Live DJ Arena Benchmark v2 (Multi-Model × Multi-IDE)
- [x] **DJ3.19** Build `tools/live-dj-bench/musicality.mjs` computing objective FOH Mix Clarity (`20 pts`) and Arrangement & DJ Craft (`15 pts`) scores plus mid-set `curveball` response evaluation.
- [x] **DJ3.20** Upgrade `tools/live-dj-bench/score.mjs` with `rubric: "arena-v2"` (preserving `"protocol-v1"` 100% unchanged for the 7 existing tasks) and per-dimension scorecards.
- [x] **DJ3.21** Upgrade `tools/live-dj-bench/run.mjs` and `tools/live-dj-bench/reference-agent.mjs` with mid-set `crowdRequest` prompt injection, automatic `master.wav` + optional `showcase` video archiving, `look_at_audio.py` spectrogram/waveform generation, and `--model` / `--ide` metadata tags.
- [x] **DJ3.22** Author the 4 Season-1 Creative Arena tasks in `bench/live-dj/tasks/`: `arena-festive-deep-house-64.json`, `arena-berlin-acid-64.json`, `arena-afro-amapiano-64.json`, and `arena-crowd-curveball-64.json`.
- [x] **DJ3.23** Build `tools/live-dj-bench/compare-runs.mjs` (`npm run bench:live-dj:compare`) to generate side-by-side `(Model × IDE)` comparison tables and update `docs/LIVE_DJ_BENCH.md`.
- [x] **DJ3.24** Add unit tests (`test_live_dj_arena_scorer.ts`) proving a monotonous 1-note sine loop scores `< 55/100` on `arena-v2` while a multi-section, sidechained, FOH-balanced Deep House set scores `>= 90/100`.

## Phase DJ3.6 — Full Regression, Live Benchmark Proof & Clean Hand-Off
- [x] **DJ3.25** Pass static, unit, and production build checks (`npx tsc --noEmit`, `npm run lint`, `npm run test:studio`, `npm run test:studio-hosted`, `npm run test:studio-hosted-pairing`, `npm run test:music-quality`, `npx tsx test_agent_validator.ts`, and `npm run build`).
- [x] **DJ3.26** Pass all 30 browser tests (`npm run test:browser`, 30/30 PASS, 0 failed) plus `tools/test-live-take-archive.mjs` and 5-viewport/cold-load checks (`0` cold `AudioContext`s, `0` cold `Worker`s, `0` cold-blue styles).
- [x] **DJ3.27** Execute and pass end-to-end `bench:live-dj` runs across `protocol-v1` (`sunrise-64` **100/100**) and `arena-v2` (`arena-crowd-curveball-64` **100/100**, `arena-festive-deep-house-64` **98/100**) with verified `48 kHz` Stereo WAV (`-12.0 LUFS`, `-2.6 dBTP`) and `1280×720` H.264 + `48 kHz` Stereo AAC showcase `.mp4`.
- [x] **DJ3.28** Clean temporary `scratch/` outputs, commit & push `agy/live-dj-arena-v3`, open Pull Request, switch back to `main`, release `../.delegator` claim, and publish final `walkthrough.md`.


---

# Smart Strudel Coding Chat, Code Hygiene & Musical Intelligence (`SC1.01–SC1.18`)

- [x] **SC1.01** Claimed `D:\Proyectos\StrudelAI-main\StrudelAI-main` in `../.delegator` and branched `agy/smart-coding-chat-v2` from `origin/main` (`879eedb`).
- [x] **SC1.02** Built `src/lib/studio/strudelCodeHygiene.ts` to flatten bare nested `stack(stack(...))`, prune dead `silence` / all-rest `~` / outer `.gain(0)` layers, deduplicate identical sibling layers, repair off-by-one step grids (`7 -> 8`, `15 -> 16`, `31 -> 32`), and normalize LilyPond accidentals and method aliases.
- [x] **SC1.03** Added `test_strudel_code_hygiene.ts` covering nested stacks, `.gain(0.0)` dead layers, duplicate bass lines, off-by-one 15-step repairs, and intentional odd-meter preservation.
- [x] **SC1.04** Added `selectStem?: boolean` to `applyStemEdits` (`src/store/useWorkstationStore.ts`) and passed `{ selectStem: false }` in `src/hooks/useHomeSoundChat.ts` so quick chips do not lock `selectedStem`.
- [x] **SC1.05** Unlocked whole-groove/band/intensifier scope (`isWholeGrooveEvolution`, `resolveTargetStem`) in `src/lib/music-agent/codingAssistant.ts`.
- [x] **SC1.06** Added `inferSessionGenre(prompt, history, source)` and expanded percussion/brass catalog & hand-percussion gain rules in `src/lib/music-agent/codingAssistant.ts`.
- [x] **SC1.07** Wired `preCleanProviderCandidate`, missing-track `null` filling, and line-trimmed `findUniqueAnchorInExcerpt` into `validateAnswer`.
- [x] **SC1.08** Added deterministic 2-stage progressive `contextualGrooveFallback` and widened `CodingProposal['author']` in `src/lib/music-agent/codingContract.ts` to `'openrouter' | 'builtin'`.
- [x] **SC1.09** Upgraded `src/lib/studio/homeSoundEdits.ts` with `buildContextualSubBass` (octave-below `.s("sine").lpf(140)` shadow preserving `.slow(2)` and beat-1 syncopation, flat `stack(...)` merge, duplicate prevention).
- [x] **SC1.10** Added first-class 4-stem Cuban Salsa recipe (`salsa`, `salsa cubana`, `salsa dura`, `son cubano`, `son montuno`, `mambo`, `timba`, `guaguanco`) with calibrated `clave:2`, `vcsl_conga`/`conga`, `bongo`, `cowbell:6`, `double_bass` tumbao, `piano` montuno, and bar-1 pickup `horns` in `src/lib/music/recipes/latin.ts`, removing duplicate overrides from `genreTemplates.ts` and `styleTraits.ts`.
- [x] **SC1.11** Updated `test_genre_recipes.ts` (`44` recipes) and `test_agent_routing.ts` (`clave:2`, `bongo`, `double_bass`, `horns`), verified with `test_strudel_strudel.ts` and `test_strudel_harmony.ts`.
- [x] **SC1.12** Expanded Spanish musical vocabulary and added `detectConversationLanguage(prompt, history)` in `src/lib/music/multilingualChat.ts`.
- [x] **SC1.13** Updated `src/components/CodingReviewCard.tsx` and `src/components/CodingReviewCard.module.css` to visually separate retryable errors from retained prior code (`Previous applied code (kept safe)`, collapsed by default).
- [x] **SC1.14** Added 7-turn Salsa transcript replay tests in `test_coding_assistant.ts` and sub-bass hygiene regressions in `test_music_quality.ts`.
- [x] **SC1.15** Passed `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), targeted coding/hygiene/routing/recipe tests (`49/49`), `npm run test:music-quality`, `test_agent_validator.ts` (`66/66`), `npm run test:studio` (`332/333`, 1 skipped), `npm run test:studio-hosted` (`91/96`, 5 skipped), `npm run test:studio-hosted-pairing` (`78/79`, 1 skipped), and `npm run build`.
- [x] **SC1.16** Passed live Home 4-turn Salsa + sub-bass + sabor + más sabor Playwright replay (`0` cold `AudioContext`/`Worker`, post-limiter `-14.8 LUFS`, `-0.6 dBTP`, `0.9337` peak, all 4 stems balanced `-26.32` to `-19.81 dB`) and `npm run test:browser` (`30/30` PASS, `0` failed).
- [x] **SC1.17** Updated `taskplan.md` and `walkthrough.md` Part III with before/after Strudel code and measured verification metrics.
- [x] **SC1.18** Committed, pushed `agy/smart-coding-chat-v2`, opened PR, stopped dev server, cleaned `scratch/`, switched back to clean `main`, and released `../.delegator` claim.


---

# Phased Parallel Live AI DJ & World Championship Master Task Plan (`DJ4.00–DJ4.96`)

Supervised by **Antigravity (`[AG]`)** using `uset82/thedelegator` v0.4.0 on `D:\Proyectos\StrudelAI-main\StrudelAI-main` (`agy/live-dj-championship-v4`), executing in parallel across **WorkBuddy (`[WB]`)**, **DeepSeek (`[DS]`)**, **ZCode (`[ZC]`)**, and **OpenCode (`[OC]`, DeepSeek model)** with strictly disjoint file lanes. Contracts: `src/lib/dj/dj4Contracts.ts`. Tailored agent prompts: `docs/LIVE_DJ_DELEGATION_HANDOFF.md`.

## Phase 0 — `thedelegator` Setup, Delta Audit, Baseline & Frozen Contracts (`[AG]`)
- [x] **DJ4.00 · `[AG]`** Sync `origin/main` (`3006eaf`), branch `agy/live-dj-championship-v4`, author disjoint repo-root `agents.manifest.json`, update `.gitignore`, install IDE hooks (`thedelegator install-hooks`), and verify `thedelegator doctor` (`4 agents, lanes verified disjoint`).
- [x] **DJ4.01 · `[AG]`** Complete commit-by-commit delta audit (`2be1b9b -> 3006eaf`) in `docs/handoffs/dj4/antigravity/baseline-delta-audit.md` (verifying `latencyHint: 0.03`, separate `duckNode`, `aetherVowelGain`, and `packTuning.ts` already landed).
- [x] **DJ4.02 · `[AG]`** Start shared dev server (`http://127.0.0.1:3184`, `AETHER_HOSTED_PAIRING=1`, `AETHER_HOSTED_PAIRING_ORIGINS="http://127.0.0.1:3184"`) and capture unmodified baseline reference take (`arena-festive-deep-house-64` — **PASS 100/100**, `11/10` cues on bar, `0 ms` max `lateMs`, `-1.11 dBFS` peak, `-10.86 LUFS`, `0` dropouts, `78.4%` mean stem clarity).
- [x] **DJ4.03 · `[AG]`** Publish frozen cross-lane contracts in `src/lib/dj/dj4Contracts.ts` + `test_dj4_agy_contracts.ts` and commit `docs/LIVE_DJ_DELEGATION_HANDOFF.md`.
- [x] **DJ4.04 · `[AG]`** Archive unstarted `CH*` mailbox items cleanly, dispatch tracked Wave-1 tasks (`WB-W1`, `DS-W1`, `ZC-W1`) via `thedelegator assign`, and verify `thedelegator receipts`.

## Phase 1 (Parallel Wave 1) — Resilience, FOH `StudioEars` v3, Crate/Demucs Prep & UI Shell
- [x] **DJ4.05–DJ4.19 · `[WB]` (`WB-W1`)** Monotonic timeline (`performanceTimeline.ts`), `scheduled -> applied` ack fix + isolated `commandUpdateResults[]` (`service.ts`, `types.ts`, `browser-perform.ts`), 4-band FOH `< 60 Hz` sub-bass + post-limiter + 2-bar delta (`ears.ts`), `speakerHealth.ts`, `.duck()`/vowel/`packTuning` regression guards + 22 CC0 sample fallback, verified in `test_dj4_workbuddy_w1.ts` (commit `8491daf`, accepted Gate 1).
- [x] **DJ4.20–DJ4.29 · `[DS]` (`DS-W1`)** Open-source audit (`dj-crate-open-source-audit.md`), permissioned frozen `crateManifest.ts`, offline Demucs 4-stem splitter + verifier (`tools/dj-crate/prepare-crate.py`), offline generator adapter (`synth-crate-adapter.py`), verified `bench/live-dj/crates/season1-cc0/`, `STUDIO_MCP_V1_4_SPEC.md`, and `hosted_studio_hud` (`hostedLanes.ts`, `mcp.ts`), verified in `test_dj4_deepseek_w1.ts` (commit `5b4c515`, accepted Gate 1).
- [x] **DJ4.30–DJ4.36 · `[ZC]` (`ZC-W1`)** `StudioPairingPanel.tsx` `commandUpdateResults[]` queue eviction + controller ownership banner, `LiveTakePanel.tsx` editor viewport split fix + `< 60 Hz` FOH HUD, `src/components/dj/{DjStemStrip,DjCrateBrowserPanel,DjKeyLockBadge,DjHybridMasterHud}`, and `strudelDeckPerformance.ts`, verified in `test_dj4_zcode_w1.ts` (34/34, 0 cold-blue, commit `1f077df`, accepted Gate 1).
- [x] **DJ4.37–DJ4.42 · `[AG]` (Gate 1)** Per-commit lane audit, re-run Wave-1 unit/type/lint suites, decouple `SonicInterface.tsx` `liveTakeKey` per-bar re-render, wire `fohEars={() => ears.readV3()}` + post-limiter tap + `speakerHealth`, record `thedelegator decide`, and assign Wave 2 (`WB-W2`, `DS-W2`, `ZC-W2`).

## Phase 2 (Parallel Wave 2) — 3-Source Hybrid Booth, `MCP v1.4` Bundles & 3-Round Championship
- [x] **DJ4.43–DJ4.51 · `[WB]` (`WB-W2`)** `stemDeckPlayer.ts` (zero double-layer `stereo <-> 4-stem`), chroma key detection (`beatAnalysis.ts`, 10/10), `AudioWorklet` pitch-lock (`audio-deck.ts`, <=1.57 cents at ±6%), view-independent `hybridDjEngine.ts` (unified DJ+Code master bus + `perform.v14`), `readLiveTakeClock()`-aligned 4..32 bar 6-style `transition.ts` + non-4/4 refusal, chunked `> 15 min` `mixRecording.ts`/`showcaseVideoRecorder.ts` (960 s verified) + off-air hot-swap, zero-leak `preListenRender.ts` cue preview (`test_dj4_workbuddy_w2.ts` 11/11, `test-dj4-workbuddy-audio.mjs` 11/11, commit `b8b40fd`, accepted Gate 2).
- [x] **DJ4.52–DJ4.62 · `[DS]` (`DS-W2`)** Full HTTP/stdio/CLI `MCP v1.4` parity (`hosted_crate_browse`, `hosted_deck_perform`, `hosted_cue_preview`, atomic `hosted_bundle_schedule`, `hosted_cue_replace`/`cancel`, `idempotencyKey`, segmented latency), 3-Round Championship (`championship-r1/r2/r3`, encrypted server-held curveballs, Vocal Retention Flip, Opposing Dual Requests, Mid-Transition Recovery), `-14.0 LUFS` `blind-pack.mjs`, Adaptive `championship-rank.mjs` (`84/80/78 -> 80.67`, missing-evidence hold), and `recompute-audit.mjs` (`test_dj4_deepseek_w2.ts`, commit `ee2f609`, accepted Gate 2).
- [x] **DJ4.63–DJ4.66 · `[ZC]` (`ZC-W2`)** View-independent `DJMixerView.tsx` refactor removing `!active` view-switch transition cancellation (`L1040`, `L2294`, `L2868+`), mounting 4-stem/crate/key-lock/hybrid-master UI + 5-viewport zero-cold-blue Chromium visual QA (`test_dj4_zcode_w2.ts` 47/47 W1+W2, `tools/test-dj4-zcode-visual.mjs` 5/5 viewports, commit `eb629e9`, accepted Gate 2).
- [x] **DJ4.66b · `[OC]` (`OC-W1`)** Multi-Model Clean-Room `MCP v1.4` Championship Entrant Driver (`tools/championship-entrant/llm-entrant.mjs`, `src/lib/championship/entrantStrategy.ts` — OpenRouter/OpenAI-compatible DeepSeek/Claude/Gemini/GPT + offline deterministic R1/R2/R3 strategies) + Blind-Listening Judge Booth & 3-Round World Championship Leaderboard (`/championship`, `src/app/championship/**`, `src/components/championship/**`, `src/lib/championship/ballotBuilder.ts` — spoiler-free `-14.0 LUFS` A/B/C playback, `ChampionshipBlindBallot` export, `70/30 · 50/50 · 40/60` titles, zero cold-blue, `0` cold `AudioContext`/`Worker`) + `test_dj4_opencode_w1.ts` (25/25) + 5-viewport `tools/test-dj4-opencode-visual.mjs` (commit `b18635c`, accepted).
- [x] **DJ4.67–DJ4.72 · `[AG]` (Gate 2)** Per-commit lane audit, wire `hybridDjEngine` + `MCP v1.4` ports in `SonicInterface.tsx` (`src/lib/dj/dj4Integration/studioHybridBridge.ts`, `test_dj4_agy_gate2.ts` 6/6), verify standalone routing & `-1.0 dBFS` limiter, pass `npm run build` and Wave-2 verification, and record `thedelegator decide`.

## Phase 3 — Joint Hybrid E2E, REA Cross-IDE Parity & Pilot Championship (`[AG]` Lead)
- [x] **DJ4.73–DJ4.80 · `[AG]`** Pass Bar 17–25 Hybrid DJ+Code E2E (`tools/test-dj4-agy-hybrid-browser.mjs` 20/20: Bar 20–23 `DJ -> Code -> DJ` view switch, past-bar/invalid-bundle/draft-guard fault checks, `7/8` meter guard, Bar 22 Vocal Retention Flip over Strudel percussion, zero-leak cue preview, instant `Stop AI` revocation) and HTTP/stdio/CLI 32-tool parity (`tools/studio-hosted/tests/parity.test.mjs`).
- [x] **DJ4.81–DJ4.86 · `[AG]`** Pass `test-live-take-reconnect.mjs` (`measuredReconnectGain: 0.438`, `bassRiseDb: +9.11 dB`, `f009PairedVerified: true`), full `npm run test:browser -- http://127.0.0.1:3184` (30/30 suites including `full-strudel-browser` 51/51 stems, `approvals-get-through-browser` 5/5 viewports, `way-back-browser`, `live-take-audio`), `test-dj4-workbuddy-audio.mjs` (11/11), and full `tsc`/`lint`/`test:studio*`/`test:music-quality`/`build` *(physical speaker + dual-output headphone listening documented for human operator pass)*.
- [x] **DJ4.87–DJ4.96 · `[AG]`** Execute matched 3-Round Pilot Championship (`tools/test-dj4-agy-pilot-championship.mjs`) across 2 `(Model × IDE)` entrants (`deepseek/deepseek-chat × opencode` vs `scripted-reference × mcp-reference`, rotated playing order, `-14.00 LUFS ± 0.2 LU` blind packs, `Overall 91.51` / `People's 92.67` / `Technical 90.29`, double `recompute-audit.mjs` `disputed=0`, `inputDigest=38590521af0ffecd...`, `thedelegator usage --scan`), publish sanitized evidence (`docs/handoffs/dj4/antigravity/season1-pilot-championship.md`) + `walkthrough.md`, prune large `scratch/` media, and stage branch `agy/live-dj-championship-v4` ready for user PR/merge approval.
