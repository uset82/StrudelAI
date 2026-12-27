# Phase 0 Baseline Delta Audit (`2be1b9b` → `3006eaf` / `70e38d0`) — `DJ4.01`

**Date:** 2026-12-27  
**Branch:** `agy/live-dj-championship-v4`  
**Owner:** Antigravity (`antigravity`, Supervisor & Integrator)  
**Comparison:** Reference revision `2be1b9b` (used during *Redline* & *Silent Night Shift* post-mortems) vs `origin/main` (`3006eaf`, PR #55 + PR #56) + local `70e38d0`.

## Commit Delta Summary (`2be1b9b..3006eaf`)
- `7eca880` / `879eedb` (PR #55 — `agy/live-dj-arena-v3`, `DJ3.01–DJ3.28`): Frame-0 key accuracy (`songKey.ts`), lossless Stereo WAV + 720p H.264/AAC showcase recorder (`showcaseVideoRecorder.ts`), 7 quantized DJ macros (`djMacros.ts`), batch `moves[]` (up to 16) + multi-command sync (`maxCommands: 8`), `hosted_rehearse`, `StudioEars` `pumpingDb` / `lowEndClash` / `crestFactorDb`, and Season-1 Arena v2 scorer (`musicality.mjs`, `compare-runs.mjs`).
- `8d5812e` / `3006eaf` (PR #56 — `agy/smart-coding-chat-v2`, `SC1.01–SC1.18`): AST Strudel code hygiene (`strudelCodeHygiene.ts`), whole-groove chat editing, contextual sub-bass shadowing, and Cuban Salsa recipe.

## Per-Symptom Status Matrix (Preventing Duplicate Work in Wave 1 & Wave 2)

| # | Symptom from `NEWCHANGES.md` / *Redline* / *Silent Night Shift* | Status on `3006eaf` | Evidence in Repo | Action in `DJ4` |
|---|---|---|---|---|
| 1 | Chrome `10 ms` default AudioContext buffer dropouts under dense scores | **Already Fixed (`30 ms`)** | `tools/patch-superdough.mjs:248` (`AUDIO_BUFFER_SECONDS = 0.03`) | Keep regression guard + add `speakerHealth.ts` hardware underrun vs musical rest detector (`WB-W1`) |
| 2 | `.duck()` overwrote stem fader gain node | **Already Fixed** | `tools/patch-superdough.mjs:71-83` (`this.duckNode` separate from `this.output`) | Add regression test in `test_dj4_workbuddy_w1.ts` verifying ducking respects live fader rides (`WB-W1`) |
| 3 | Vowel filter loudness jumped up to 19 dB chord-to-chord | **Already Fixed** | `tools/patch-superdough.mjs:87-129` (`aetherVowelGain`) | Add regression test in `test_dj4_workbuddy_w1.ts` verifying `<= 3 dB` chord variance (`WB-W1`) |
| 4 | VCSL melodic instruments (`piano1`, `folkharp`, `xylophone_medium_ff`, `vibraphone_soft`, `marimba`, `glockenspiel`) off in octave/gain | **Already Measured & Mapped** | `src/lib/audio/packTuning.ts:1-80` | Verify runtime application on playback + focus `WB-W1` on the 22 Chrome blocked CC0 instruments |
| 5 | KEY display stuck on C minor at Frame-0 | **Already Fixed** | `src/lib/studio/songKey.ts` + `useHeardKey.ts` (`DJ3.04`) | Keep regression guard; add deck audio chroma key detection (`WB-W2`) |
| 6 | **Early startup move (`scheduled -> applied`) returns `409 invalid_ack` and kills session after ~30 s lease** | **STILL BROKEN ON `HEAD`** | `src/lib/studio/hosted/service.ts:2425-2441` + `src/components/StudioPairingPanel.tsx:605-650` | **P0 Fix in Wave 1:** `WB-W1` (`DJ4.07–DJ4.12`) + `ZC-W1` (`DJ4.30`) |
| 7 | **FOH `< 60 Hz` sub-bass blind spot (`areas[0]` lumps `< 200 Hz`, pre-limiter only, no tap/age/missing-sample labels)** | **STILL BROKEN ON `HEAD`** | `src/lib/audio/ears.ts:50` (`hz(i) < 200 ? 0`) | **P0 Fix in Wave 1:** `WB-W1` (`DJ4.13–DJ4.16`) + `ZC-W1` (`DJ4.32`) |
| 8 | **22 Chrome instruments + `steinway` / `vcsl_sd` / `vcsl_rim` blocked by `ERR_RESPONSE_HEADERS_MULTIPLE_CONTENT_DISPOSITION`** | **STILL PRESENT** | `src/lib/audio/githubDrumCatalog.ts` / `studioSampleLoader.ts` | Clean-filename CC0 fallback / mirror in `WB-W1` (`DJ4.18`) |
| 9 | **Code editor collapses to ~1 line when `LiveTakePanel` is open (`1600×1000`) & `SonicInterface` `liveTakeKey` full redraw** | **STILL PRESENT** | `LiveTakePanel.tsx` / `VibeCoderWorkspace.module.css` / `SonicInterface.tsx` | `ZC-W1` (`DJ4.31`) + `AG` Gate 1 (`DJ4.39`) |
| 10 | **Leaving `DJ` view cancels active transition & blocks paired DJ actions (`active={false}`)** | **STILL BROKEN ON `HEAD`** | `src/components/DJMixerView.tsx:1040,2294,2868` | **P0 Fix in Wave 2:** `WB-W2` (`DJ4.46–DJ4.48`) + `ZC-W2` (`DJ4.63–DJ4.64`) + `AG` Gate 2 (`DJ4.68`) |
| 11 | **DJ recorder capped at `120 s / 24 MiB`, separate bus from 5 `Code` stems, no off-air deck hot-swap** | **STILL BROKEN ON `HEAD`** | `src/lib/dj/mixRecording.ts:6-7` | `WB-W2` (`DJ4.47`, `DJ4.49`) |
| 12 | **No permissioned `CrateManifest`, no Demucs 4-stem decks, no atomic `MCP v1.4` bundles, no 3-Round Blind Championship** | **MISSING ON `HEAD`** | `src/lib/studio/hosted/mcp.ts:317-353` (2 demo IDs only) | `DS-W1` + `DS-W2` + `WB-W2` + `ZC-W1/W2` |
