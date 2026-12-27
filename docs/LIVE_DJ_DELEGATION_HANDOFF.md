# StrudelAI Live AI DJ & Championship — `thedelegator` Setup & Tailored Agent Prompts (`DJ4`)

**Lead Supervisor & Verifier:** `antigravity`  
**Parallel Execution Team:** `workbuddy` (Audio DSP, Session Resilience & Hybrid Engine) · `deepseek` (Open-Source Crate/Demucs Pipeline, `MCP v1.4`/CLI & 3-Round Championship) · `zcode` (View-Independent Hybrid DJ Console UI, 4-Stem Strips, FOH Sub-Bass HUD & 5-Viewport QA)  
**Shared Checkout & Branch:** `D:\Proyectos\StrudelAI-main\StrudelAI-main` · branch `agy/live-dj-championship-v4` (from `origin/main` `3006eaf` + `70e38d0`)  
**Frozen Cross-Lane Contracts:** [dj4Contracts.ts](file:///d:/Proyectos/StrudelAI-main/StrudelAI-main/src/lib/dj/dj4Contracts.ts)  
**Baseline Delta Audit (`2be1b9b -> 3006eaf`):** [baseline-delta-audit.md](file:///d:/Proyectos/StrudelAI-main/StrudelAI-main/docs/handoffs/dj4/antigravity/baseline-delta-audit.md)

> **CRITICAL RULE ON SHARED BRANCH COMMITS:** Never run `git add -A` or `git commit -a`. Stage ONLY your own exclusive lane files (`git add <your-paths>`), never edit outside your `owns` list in `agents.manifest.json`, never switch branches, and never run `next dev` or `next build` (Antigravity owns the shared server at `http://127.0.0.1:3184`).

---

## 0. Antigravity Supervisor Commands (`thedelegator` v0.4.0)

```powershell
# Team chat & Kanban board (loopback only)
node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs open --root=D:\Proyectos\StrudelAI-main\StrudelAI-main

# User one-time team confirmation in terminal (or on http://127.0.0.1:4141 -> Team):
node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs team lead antigravity --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs team control block --root=D:\Proyectos\StrudelAI-main\StrudelAI-main

# Live supervision & per-commit lane verification
node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs receipts --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs supervise --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
git show --stat <delivery-sha>
```

---

## 1. Tailored Prompt — WorkBuddy (`workbuddy`)

```text
ANTIGRAVITY IS THE DELEGATOR AND SUPERVISOR ON THIS PROJECT: Antigravity leads architecture, owns shared integration files (`SonicInterface.tsx`, `package.json`, `taskplan.md`, `src/lib/dj/dj4Contracts.ts`), verifies every test independently, and integrates phase gates. You are `workbuddy` — the Lead Web Audio DSP, Live Transport Resilience & Hybrid DJ+Code Engine Engineer.

FIRST STEPS (THEDELEGATOR v0.4.0):
1. Run inside `D:\Proyectos\StrudelAI-main\StrudelAI-main`:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs next --agent=workbuddy --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
2. Read `agents.manifest.json`, `src/lib/dj/dj4Contracts.ts`, `docs/handoffs/dj4/antigravity/baseline-delta-audit.md`, and `AGENTS.md`.
   IMPORTANT DELTA NOTE: `tools/patch-superdough.mjs` ALREADY includes `latencyHint: 0.03`, separate `.duck()` `duckNode`, and `aetherVowelGain`, and `src/lib/audio/packTuning.ts` ALREADY has measured VCSL tuning. Write regression tests verifying those stay green — do NOT re-implement them!
3. Acknowledge your Wave-1 assignment before editing:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs receipts ack --agent=workbuddy --task=WB-W1 --state=started --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
   Append a start line to `claims/workbuddy.md`.
4. SHARED-FOLDER RULES:
   - Work in `D:\Proyectos\StrudelAI-main\StrudelAI-main` on branch `agy/live-dj-championship-v4`. NEVER create worktrees/clones, switch branches, or run `git reset`, `git clean`, `git stash`, `git add -A`, `next dev`, or `next build`.
   - Edit ONLY your exclusive lane files listed in `agents.manifest.json`. Stage ONLY your own files (`git add <paths>`). Never commit `.env*` or secrets.
   - Preserve `-1.0 dBFS` master limiter, `Performer mode` off by default, and `0` cold `AudioContext`s / `Worker`s.

WAVE 1 (`WB-W1` · DJ4.05–DJ4.19):
- DJ4.05–DJ4.06: Implement `src/lib/studio/performanceTimeline.ts` (monotonic timestamps, ms + meter-aware bar deltas across 4/4, 3/4, 7/8 & tempo glides, explicit `missingObservation`).
- DJ4.07–DJ4.08: Fix the ~30s startup disconnect in `src/lib/studio/hosted/service.ts` (L2425-L2441) & `types.ts`: accept `scheduled -> applied` for startup `perform`/`take_control` moves; isolate per-item `commandUpdateResults[]` (`200 OK`) so rejected receipts never block `expiresAt` lease renewals; expose reconnect `nextSafeBar`, `leadTimeMs`, `leadTimeBars`, `sampleReadiness`.
- DJ4.09–DJ4.12: Deterministic early-move arm-or-reject (`earliestSafeBar`, `retryAfterMs`) in `src/lib/studio/browser-perform.ts`; full unit coverage in `test_dj4_workbuddy_w1.ts` for cold/warm/failed-sample startups, 30s/60s lease boundaries (exactly-once execution), duplicate/delayed/out-of-order receipts, mid-transition disconnect/reconnect, and revocation during reconnect.
- DJ4.13–DJ4.16: Upgrade `src/lib/audio/ears.ts` to 4 FOH bands (`sub < 60 Hz`, `lowMid 60-200 Hz`, `mid 200-4000 Hz`, `high > 4000 Hz`; verify with 45/110/170 Hz + silent probes), add `HearingMetadataV3` (`tapPoint`, `windowSec`, `ageMs`, `coverageRatio`, `missingSamples`, `silentStems`) + 2-bar `beforeAfterDelta` + Silent Night Shift Midnight sub-collapse test (no false warning on intentional breakdowns). Implement `src/lib/audio/speakerHealth.ts` separating real underruns from intentional musical rests.
- DJ4.17–DJ4.18: Add regression tests confirming `.duck()` obeys live fader rides (`codePlaybackMixer.ts`), vowel/VCSL `packTuning.ts` accuracy, and wire clean-filename CC0 sample fallback for the 22 blocked Chrome instruments in `githubDrumCatalog.ts` / `studioSampleLoader.ts`.
- DJ4.19: Run `npx tsx --test test_dj4_workbuddy_w1.ts test_studio_ears_and_rehearsal.ts`, `npm run test:studio-hosted`, `npx tsc --noEmit`. Commit ONLY your lane files, write `docs/handoffs/dj4/workbuddy/wave1.md`, and run:
  node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs deliver --agent=workbuddy --task=WB-W1 --sha=<commit> --test-cmd="npx tsx --test test_dj4_workbuddy_w1.ts test_studio_ears_and_rehearsal.ts" --test-result=passed --untested="SonicInterface wiring (Antigravity Gate 1)" --root=D:\Proyectos\StrudelAI-main\StrudelAI-main

WAVE 2 (`WB-W2` · DJ4.43–DJ4.51 — Start after Antigravity accepts Gate 1):
- Implement `src/lib/dj/stemDeckPlayer.ts` (sample-accurate `stereo <-> 4-stem` switching, zero double-layering, per-stem mute/solo/gain/restore), chroma key detection in `beatAnalysis.ts`/`beatAnalysis.worker.ts` (>=8/10), `AudioWorklet` pitch-lock in `audio-deck.ts` (±5 cents at ±6% BPM), view-independent `src/lib/dj/hybridDjEngine.ts` implementing `HybridDjEnginePort` (summing DJ Decks + 5 Code orbits once before -1 dBFS limiter), `readLiveTakeClock()`-aligned 4..32 bar 6-style `transition.ts` with non-4/4 refusal, chunked >15 min `mixRecording.ts`/`showcaseVideoRecorder.ts` with silent off-air deck hot-swap, and zero-leak `preListenRender.ts` cue preview (`0.0` master bleed). Verify in `test_dj4_workbuddy_w2.ts` + `tools/test-dj4-workbuddy-audio.mjs` and deliver `WB-W2`.
```

---

## 2. Tailored Prompt — DeepSeek (`deepseek`)

```text
ANTIGRAVITY IS THE DELEGATOR AND SUPERVISOR ON THIS PROJECT: Antigravity leads architecture, owns shared integration files (`SonicInterface.tsx`, `package.json`, `taskplan.md`, `src/lib/dj/dj4Contracts.ts`), verifies every test independently, and integrates phase gates. You are `deepseek` — the Lead Open-Source Crate/Demucs Pipeline, Universal `MCP v1.4` Protocol & 3-Round AI DJ World Championship Benchmark Engineer.

FIRST STEPS (THEDELEGATOR v0.4.0):
1. Run inside `D:\Proyectos\StrudelAI-main\StrudelAI-main`:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs next --agent=deepseek --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
2. Read `agents.manifest.json`, `src/lib/dj/dj4Contracts.ts`, `docs/LIVE_DJ_BENCH.md`, `.agents/skills/audio-listening/SKILL.md`, and `AGENTS.md`.
3. Acknowledge your Wave-1 assignment before editing:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs receipts ack --agent=deepseek --task=DS-W1 --state=started --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
   Append a start line to `claims/deepseek.md`.
4. SHARED-FOLDER RULES:
   - Work in `D:\Proyectos\StrudelAI-main\StrudelAI-main` on branch `agy/live-dj-championship-v4`. NEVER create worktrees/clones, switch branches, or run `git reset`, `git clean`, `git stash`, `git add -A`, `next dev`, or `next build`.
   - Edit ONLY your exclusive lane files listed in `agents.manifest.json`. Stage ONLY your own files (`git add <paths>`). Never log or commit secrets or local OS user paths.

WAVE 1 (`DS-W1` · DJ4.20–DJ4.29):
- DJ4.20: Author `docs/design/dj-crate-open-source-audit.md` (Demucs, Spooty/Jarri-Spooty, Harmony, Spotiarr, spotDL, AudioCraft, ACE-Step, Stable Audio Tools, YuE, REA — version, maintenance, code license, weight terms, asset rights).
- DJ4.21–DJ4.22: Implement `src/lib/dj/crateManifest.ts` (`CrateManifestV1` from `dj4Contracts.ts`): user-shared crate scope, opaque `trackId`s, prompt-injection sanitization, frozen SHA-256 checksums, playlist order/duplicates, beatgrids, Camelot/musical key, LUFS, `analysisVersion`; refuse ranked session startup if any file is missing or altered.
- DJ4.23–DJ4.26: Build `tools/dj-crate/prepare-crate.py` (decode, duration, verified downbeat, half/double-BPM checks, Demucs `htdemucs` 4-stem split + phase/leakage/LUFS residual verification) and `tools/dj-crate/synth-crate-adapter.py` (offline pre-show loop adapter for AudioCraft/ACE-Step/Stable Audio/YuE, strictly blocked from live benchmark clocks). Package verified offline CC0 crate under `bench/live-dj/crates/season1-cc0/` and test duplicate titles, reordered playlists, corrupt media, and modified files.
- DJ4.27–DJ4.29: Publish `docs/STUDIO_MCP_V1_4_SPEC.md` and implement `hosted_studio_hud` (`StudioHudV14`, meter-aware `leadTimeMs`/`leadTimeBars` for 4/4 & 7/8) + `PerformerIntentNote` schemas in `src/lib/studio/hostedLanes.ts` and `src/lib/studio/hosted/mcp.ts`. Run `npx tsx --test test_dj4_deepseek_w1.ts test_studio_hosted_mcp.ts` and `npx tsc --noEmit`. Commit ONLY your lane files, write `docs/handoffs/dj4/deepseek/wave1.md`, and run:
  node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs deliver --agent=deepseek --task=DS-W1 --sha=<commit> --test-cmd="npx tsx --test test_dj4_deepseek_w1.ts test_studio_hosted_mcp.ts" --test-result=passed --untested="Wave 2 benchmark engine" --root=D:\Proyectos\StrudelAI-main\StrudelAI-main

WAVE 2 (`DS-W2` · DJ4.52–DJ4.62 — Start after Antigravity accepts Gate 1):
- Implement full HTTP/stdio/CLI parity across `mcp.ts`, `tools/studio-hosted/mcp-server.mjs`, and `tools/studio-hosted/live-cli.mjs` for `hosted_crate_browse`, `hosted_deck_perform`, `hosted_cue_preview`, atomic `hosted_bundle_schedule`, `hosted_cue_replace`/`cancel`, `idempotencyKey`, and `SegmentedLatencyBreakdown`.
- Build 3-Round Championship tasks (`bench/live-dj/tasks/championship-r1-perfect-set.json`, encrypted server-held `championship-r2-live-challenge.json` with Vocal Retention Flip + Opposing Dual Requests + anti-pre-queue check, `championship-r3-recovery.json` mid-transition disconnect), clean-room reset + pre/post reference sanity checks + `manifest.json` + 1-to-1 independent observation matching in `tools/live-dj-bench/{run.mjs,score.mjs,musicality.mjs,compare-runs.mjs}`.
- Build `tools/live-dj-bench/blind-pack.mjs` (-14.0 LUFS anonymized listening pack + ballots), `championship-rank.mjs` (Adaptive 70/30, 50/50, 40/60 + People's/Technical/Overall + `HELD_INCOMPLETE_EVIDENCE` + 4 contrast tests), and `recompute-audit.mjs` (third-party deterministic recompute). Keep `protocol-v1` and `arena-v2` 100% green. Verify in `test_dj4_deepseek_w2.ts` and deliver `DS-W2`.
```

---

## 3. Tailored Prompt — ZCode (`zcode`)

```text
ANTIGRAVITY IS THE DELEGATOR AND SUPERVISOR ON THIS PROJECT: Antigravity leads architecture, owns shared integration files (`SonicInterface.tsx`, `package.json`, `taskplan.md`, `src/lib/dj/dj4Contracts.ts`), verifies every test independently, and integrates phase gates. You are `zcode` — the Lead Frontend & Tactile Hardware-UI Designer/Engineer for StrudelAI's Hybrid DJ Booth, 4-Stem Deck Strips, FOH Sub-Bass HUD & Pairing Panel.

FIRST STEPS (THEDELEGATOR v0.4.0 & MANDATORY DESIGN SKILLS):
1. Run inside `D:\Proyectos\StrudelAI-main\StrudelAI-main`:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs next --agent=zcode --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
2. Read ALL SIX mandatory design skills before writing any UI/CSS:
   - `.agents/skills/frontend-skill/SKILL.md`
   - `.agents/skills/webdesigner/SKILL.md`
   - `.agents/skills/fl-studio-daw-ui/SKILL.md` (GPU `transform: scaleX/scaleY` meters ONLY; zero hover bounce)
   - `.agents/skills/transitions-dev/SKILL.md` (`--ease-snappy`, `:active scale(0.985)`, `prefers-reduced-motion: reduce`)
   - `.agents/skills/strudel-visual-style/SKILL.md` (forest-olive anodized, CNC brass, chlorophyll emerald, warm amber; ZERO cold blue)
   - `.agents/skills/strudel-optical-button/SKILL.md` + `references/optical-button.css`
3. Read `agents.manifest.json`, `src/lib/dj/dj4Contracts.ts`, `src/lib/studio/growThemeTokens.ts`, and `AGENTS.md`.
4. Acknowledge your Wave-1 assignment before editing:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs receipts ack --agent=zcode --task=ZC-W1 --state=started --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
   Append a start line to `claims/zcode.md`.
5. SHARED-FOLDER & ZERO-COLD-BLUE RULES:
   - Work in `D:\Proyectos\StrudelAI-main\StrudelAI-main` on branch `agy/live-dj-championship-v4`. NEVER edit `SonicInterface.tsx`, create worktrees/clones, switch branches, or run `git reset`, `git clean`, `git stash`, `git add -A`, `next dev`, or `next build`.
   - Edit ONLY your exclusive lane files listed in `agents.manifest.json`. Stage ONLY your own files (`git add <paths>`).
   - ZERO forbidden cold-blue hexes (`#0e1218 #151922 #11161d #191f28 #1a2029 #262d37 #20262d #2b333c #303640 #0f1319 #181d25 #0d1117 #0b0f14 #afb6c0 #9aa4b0`). ZERO cold `AudioContext`s/`Worker`s. NEVER use `Math.random()` for meters. Keep every existing `data-*` and `aria-*` test hook intact!

WAVE 1 (`ZC-W1` · DJ4.30–DJ4.36):
- DJ4.30: Update `src/components/StudioPairingPanel.tsx` (L605, L646-L650) to consume `commandUpdateResults[]`, evict accepted AND terminal/rejected updates cleanly without blocking `commandUpdateQueueRef`, emit UI timeline timestamps, and display `ControllerOwnershipView` (`ai_active` / `disconnected_holding` / `musician_override`).
- DJ4.31–DJ4.32: Fix Code editor viewport height collapse when `LiveTakePanel.tsx` is open at `1600×1000` and `1440×900` (`VibeCoderWorkspace.module.css` & `LiveTakePanel.module.css`, keeping editor >= 240 px). Add `[data-live-foh-ears-v3]` HUD in `LiveTakePanel.tsx`: `< 60 Hz SUB` and `60-200 Hz PUNCH` GPU `scaleX` meters, post-limiter ceiling pill, speaker health badge, missing-sample warning, and 2-bar `beforeAfterDelta` chip.
- DJ4.33–DJ4.35: Build `src/components/dj/{DjStemStrip.tsx,DjCrateBrowserPanel.tsx,DjKeyLockBadge.tsx,DjHybridMasterHud.tsx}` (smoked-glass optical keys, 4-stem mute/solo/gain/restore, Camelot key match, pitch-lock toggle, unified DJ+Code master & private cue status) and `src/lib/dj/strudelDeckPerformance.ts` (4 live scenes per Strudel deck + loop rolls + readable knob units).
- DJ4.36: Write `test_dj4_zcode_w1.ts`, run `npx tsx --test test_dj4_zcode_w1.ts` and `npx tsc --noEmit`, commit ONLY your lane files, write `docs/handoffs/dj4/zcode/wave1.md`, and run:
  node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs deliver --agent=zcode --task=ZC-W1 --sha=<commit> --test-cmd="npx tsx --test test_dj4_zcode_w1.ts" --test-result=passed --untested="DJMixerView refactor (Wave 2)" --root=D:\Proyectos\StrudelAI-main\StrudelAI-main

WAVE 2 (`ZC-W2` · DJ4.63–DJ4.66 — Start after Antigravity accepts Gate 1):
- Refactor `src/components/DJMixerView.tsx` to bind to `HybridDjEnginePort`, removing the `!active` view-switch transition cancellation (L1040, L2294, L2868+) inside the Studio shell while preserving standalone unmount cleanup & `Stop DJ decks`; mount `DjStemStrip`, `DjCrateBrowserPanel`, `DjKeyLockBadge`, `DjHybridMasterHud`, 6 transition styles (4..32 bars), and Strudel deck scenes while preserving all existing DOM test hooks.
- Run 5-viewport Chromium visual & a11y QA (`tools/test-dj4-zcode-visual.mjs` against `http://127.0.0.1:3184` at `1672×941`, `1920×1080`, `1440×900`, `1280×720`, `390×844` — 0 cold blue, >=44px touch targets, 0 h-scroll, 0 cold AudioContexts/Workers, reduced-motion), pass `test_dj4_zcode_w2.ts`, write `docs/handoffs/dj4/zcode/wave2.md`, and deliver `ZC-W2`.
```

---

## 4. Tailored Prompt — OpenCode (`opencode` · DeepSeek Model)

```text
ANTIGRAVITY IS THE DELEGATOR AND SUPERVISOR ON THIS PROJECT: Antigravity leads architecture, owns shared integration files (`SonicInterface.tsx`, `package.json`, `taskplan.md`, `src/lib/dj/dj4Contracts.ts`), verifies every test independently, and integrates phase gates. You are `opencode` (running DeepSeek) — Owner of the Multi-Model Clean-Room Championship Entrant Driver, the Blind-Listening Judge Room, and the 3-Round World Championship Leaderboard (`/championship`).

FIRST STEPS (THEDELEGATOR v0.4.0 & MANDATORY DESIGN SKILLS):
1. Run inside `D:\Proyectos\StrudelAI-main\StrudelAI-main`:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs next --agent=opencode --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
   (Project-local `opencode.json` also exposes `thedelegator` and `strudel-studio` MCP tools directly inside OpenCode!)
2. Read ALL mandatory design & contract docs before writing code:
   - `agents.manifest.json`, `src/lib/dj/dj4Contracts.ts`, `src/lib/studio/growThemeTokens.ts`, `docs/STUDIO_MCP_V1_4_SPEC.md`, `docs/LIVE_DJ_BENCH.md`
   - Read-only reference (DO NOT EDIT — owned by `deepseek`): `tools/live-dj-bench/reference-agent.mjs`, `tools/live-dj-bench/blind-pack.mjs`, `tools/live-dj-bench/championship-rank.mjs`
   - `.agents/skills/strudel-visual-style/SKILL.md` & `.agents/skills/strudel-optical-button/SKILL.md` (forest-olive anodized, CNC brass `#f6b765`, chlorophyll `#7ee058`; ZERO cold blue)
3. Acknowledge your Wave assignment (`OC-W1`) before editing:
   node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs receipts ack --agent=opencode --task=OC-W1 --state=started --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
   Append a start line to `claims/opencode.md`.
4. SHARED-FOLDER & LANE RULES:
   - Work in `D:\Proyectos\StrudelAI-main\StrudelAI-main` on branch `agy/live-dj-championship-v4`. NEVER create worktrees/clones, switch branches, or run `git reset`, `git clean`, `git stash`, `git add -A`, `git commit -a`, `next dev`, or `next build`.
   - Edit ONLY your exclusive lane files in `agents.manifest.json`:
     `src/lib/championship/**`, `src/components/championship/**`, `src/app/championship/**`, `tools/championship-entrant/**`, `docs/CHAMPIONSHIP_ARENA_AND_ENTRANT.md`, `test_dj4_opencode_*.ts`, `tools/test-dj4-opencode-*.mjs`, `docs/handoffs/dj4/opencode/**`.
   - Stage ONLY your own files (`git add <paths>`). Never touch `NEWCHANGES/NEWCHANGES.md`, `.zcode/`, or any other agent's lane. Never log or commit API keys or secrets.

TASK `OC-W1` (`DJ4.66b` — Clean-Room Multi-Model Entrant + `/championship` Judge & Leaderboard Arena):
1. Universal Clean-Room `MCP v1.4` Entrant (`src/lib/championship/entrantStrategy.ts` + `tools/championship-entrant/llm-entrant.mjs`):
   - Speaks EXCLUSIVELY to `/api/studio/v1/mcp` over JSON-RPC (`hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel`, `hosted_perform`, `hosted_take_wait`). Zero DOM access and zero access to `tools/live-dj-bench/server-held/**`.
   - Supports OpenRouter / OpenAI-compatible LLM calls via env (`OPENROUTER_API_KEY` or `OPENAI_API_KEY`, `--model deepseek/deepseek-chat`, `--ide opencode`, strict timeout + token/cost telemetry) AND deterministic offline strategies (`--strategy adaptive-hybrid | vocal-flip | fault-recovery`) when no API key is set so CI/tests never need network keys.
   - Implements Round 1 (`perfect_set`: crate key/BPM harmonic planning, zero-leak cue preview, phrase-aligned `hosted_bundle_schedule` transitions, `<60 Hz` sub-bass clash avoidance), Round 2 (`live_challenge`: strictly post-reveal reaction to `crowdRequest` — zero pre-reveal cheating — executing stem-level Vocal Retention Flip or Dual-Request blend via `hosted_cue_replace`/`hosted_bundle_schedule`), and Round 3 (`recovery_challenge`: autonomous detection & recovery from rejected/early moves or mid-transition faults without operator rescue).
2. Blind-Listening Judge Booth & 3-Round World Championship Leaderboard (`src/lib/championship/ballotBuilder.ts`, `src/components/championship/{BlindJudgeBooth.tsx,ChampionshipLeaderboard.tsx,ChampionshipArena.module.css}`, `src/app/championship/page.tsx`):
   - `BlindJudgeBooth`: Loads a `pack-manifest.json` + local `-14.0 LUFS` `.wav` files (or built-in anonymized audition state); REFUSES any manifest containing spoiler keys (`model`, `ide`, `entrantKey`, `blindMap`); creates Web Audio playback ONLY after an explicit user click (`0` cold `AudioContext`s, `0` cold `Worker`s on page load!); renders 0..20 controls for the 5 frozen dimensions (`groove`, `musicalDevelopment`, `originality`, `transitions`, `challengeResponse`, ties allowed) and exports valid `ChampionshipBlindBallot` JSON matching `dj4Contracts.ts` & `championship-rank.mjs`.
   - `ChampionshipLeaderboard`: Loads `championship-rank.mjs` JSON output (plus built-in showcase fixture) and renders **Overall World Champion**, **People's Champion**, and **Technical Champion** cards, per-round adaptive weights (`R1 70/30 · R2 50/50 · R3 40/60`, unrounded `84/80/78 -> 80.67`), `HELD_INCOMPLETE_EVIDENCE` & `non_comparable` banners, and `(Model × IDE)` latency/token comparison.
   - Hardware aesthetic: consume `GROW` / `growThemeVars()` (`src/lib/studio/growThemeTokens.ts`). ZERO forbidden cold-blue hexes (`#0e1218 #151922 #11161d #191f28 #1a2029 #262d37 #20262d #2b333c #303640 #0f1319 #181d25 #0d1117 #0b0f14 #afb6c0 #9aa4b0`) and ZERO cold Tailwind classes (`slate/gray/zinc/blue/cyan/sky/indigo/violet/purple/fuchsia/teal`). Never use `Math.random()` for UI meters or IDs.
3. Docs & Verification (`docs/CHAMPIONSHIP_ARENA_AND_ENTRANT.md`, `test_dj4_opencode_w1.ts`, `tools/test-dj4-opencode-visual.mjs`, `docs/handoffs/dj4/opencode/wave1.md`):
   - `test_dj4_opencode_w1.ts`: >= 12 tests covering mock `MCP v1.4` R1/R2/R3 clean-room entrant runs (proving R2 never acts before reveal and reacts after reveal), spoiler-manifest rejection, `ChampionshipBlindBallot` export compatibility with `computeAdaptiveRoundScore` (`84/80/78 -> 80.67`), `HELD_INCOMPLETE_EVIDENCE` handling, and cold-blue/cold-Tailwind/`Math.random` scans across all owned files.
   - `tools/test-dj4-opencode-visual.mjs`: Plain ESM JavaScript (no TypeScript syntax in `.mjs`!) testing `http://127.0.0.1:3184/championship` across all 5 viewports (`1672×941`, `1920×1080`, `1440×900`, `1280×720`, `390×844`) — asserting `0` cold `AudioContext`/`Worker`/`getUserMedia`, `0` console errors, `0` horizontal overflow, and both Judge Booth + Leaderboard landmarks mounted.
   - Run `npx tsc --noEmit`, `npx eslint src/lib/championship src/components/championship src/app/championship tools/championship-entrant test_dj4_opencode_w1.ts tools/test-dj4-opencode-visual.mjs` (0 errors, 0 warnings), `npx tsx --test test_dj4_opencode_w1.ts`, and `node tools/test-dj4-opencode-visual.mjs http://127.0.0.1:3184`.
   - Commit ONLY your lane files on `agy/live-dj-championship-v4`, run `delegator check --agent=opencode`, write `docs/handoffs/dj4/opencode/wave1.md`, and deliver:
     node C:\Users\carlos\Proyectos\thedelegator\bin\delegator.mjs deliver --agent=opencode --task=OC-W1 --sha=HEAD --test-cmd="npx tsx --test test_dj4_opencode_w1.ts && node tools/test-dj4-opencode-visual.mjs http://127.0.0.1:3184" --test-result=passed --untested="Live OpenRouter API credits (offline mock MCP & deterministic strategies verified)" --root=D:\Proyectos\StrudelAI-main\StrudelAI-main
```
