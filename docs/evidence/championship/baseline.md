# CH0.01 — Championship Baseline Comparison

**Task:** `CH0.01` (WorkBuddy lane) · **Date:** 2026-12-27 · **Source of symptoms:** `NEWCHANGES/NEWCHANGES.md` (read-only), `scratch/live-dj-set/silent-night-shift/release/{Post,Measurements}.md`, `scratch/live-dj-set/silent-night-shift/release/take-1/Measurements.md`, `scratch/live-dj-set/redline/release/Next-steps-plan.md` lines 127–143.

## 1. Revisions compared and method

| Revision | Date | Meaning |
|---|---|---|
| `2be1b9b` | 2026-12-26 | PR #52 (`agy/licence-and-preview`). Reference revision cited in the post-performance review and *Redline* / *Silent Night Shift* post-mortems. |
| `3006eaf` | 2026-12-27 | PR #56 (`agy/smart-coding-chat-v2`). **Chosen release** — base of `championship` (`70e38d0` adds handoff/plan docs only, no runtime code). |
| `e63c688` | 2026-12-27 | Current tested working branch tip (`agy/live-dj-championship-v4`) with accepted DJ4 Waves 1 & 2 (`8491daf`, `5b4c515`, `70909dd`, `ee2f609`, `6e3fee9`, `1f077df`, `b190a23`, `b8b40fd`, `ca151a9`, `5765532`). Shown as a **second column** so that "already fixed" is not confused with "fixed at the chosen release". |

**Commit delta `2be1b9b..3006eaf`** (4 commits): `7eca880` / `879eedb` (PR #55, `DJ3.01–DJ3.28`: frame-0 `songKey.ts`, lossless WAV + 720p showcase recorder, 7 DJ macros, batched `moves[]` + 8-command sync, `hosted_rehearse`, `ears.ts` `pumpingDb` / `lowEndClash` / `crestFactorDb`, Arena v2 scorer); `8d5812e` / `3006eaf` (PR #56, `SC1.01–SC1.18`: AST Strudel hygiene, whole-groove chat editing, contextual sub-bass shadowing, Cuban salsa recipe).

**Verdicts** (required three labels):
- **present** — the reported behaviour is reproducible from the code and/or saved take evidence at `3006eaf`.
- **already fixed** — the fix exists at `3006eaf` (or, where explicitly marked, on accepted `e63c688`) and has a regression guard.
- **cannot reproduce** — no defect can be established from the saved evidence or the code; includes cases where the feature was absent so no faulty behaviour can be exercised, and cases where the records do not establish a cause. Explicitly labelled with the reason.

**Evidence rules:** every row cites a file:line, a named test, or a saved measurement. "Untested" never becomes "fixed". Regression tests for already-fixed items are retained and listed in §6.

## 2. Saved performance baseline (what the symptoms came from)

**Silent Night Shift** — 124 BPM, A minor, 62 bars ≈ 120 s + 4 s ring-out, Codex on `strudelai.party`, no backing track.

| Measure | Take 1 | Release | Source |
|---|---:|---:|---|
| WAV integrated loudness / true peak | −13.1 LUFS / −1.4 dBTP | −13.1 LUFS / −1.4 dBTP | `take-1/Measurements.md`, `Measurements.md` |
| Score changes on target bar | 7 / 7 | 7 / 7 | same |
| Scheduled moves on target bar | 29 / 29 (2 added live) | 27 / 27 (0 added live) | same |
| Studio speaker dropouts | 1 gap, 80 ms | 2 gaps, 53 ms total | same |
| MP4 ↔ WAV alignment at 10/48/82/108 s | +0.0 ms, r = 1.000 | +0.0 ms, r = 1.000 | same |
| Energy < 60 Hz, Fireside (rel. total) | −8.1 dB | −8.0 dB | same |
| Energy < 60 Hz, Midnight (rel. total) | **−39.1 dB** (bass stem active) | **−5.9 dB** | same |
| Section LUFS range | −16.8 … −11.5 | −17.1 … −11.8 | same |

**Redline rehearsal incident** (`scratch/live-dj-set/redline/release/Next-steps-plan.md`, Task 3b, 2026-12-26): an AI starts a take and sends a mixer move before bar 1 while sounds load. Move lands (`scheduled` → `applied`); `syncBrowser` allows `applied` only after `armed`, returns `409 invalid_ack`; the browser keeps the rejected report at the front of its queue, so every subsequent sync is refused; after the 30 s browser lease the server deletes the session. Music plays on; the AI loses control ~30 s after the first move. Root cause was "read in the code, not yet proven with a test" at the time of the review — now proven and fixed on `e63c688` (§3, S2).

**Completed benchmark work present at `3006eaf`:**
- `bench/live-dj/leaderboard.json` / `LEADERBOARD.md`: 6 scripted-reference (`mcp-reference`) runs dated 2026-12-08 — `hidden-tab-32`, `performer-64`, `recovery-32`, `sunrise-64` at 100, `copilot-duel-48` and `drop-swap-32` at 97; peak −1.11 dBFS, 0 late queries. These are **studio technical checks**, not model/IDE rankings; the review notes "Benchmark files were changing during review".
- `docs/LIVE_DJ_BENCH.md`: protocol-v1 and arena-v2 rubrics, 11 task definitions in `bench/live-dj/tasks/`, hard gates, anti-cheat rules, harness command.
- `tools/live-dj-bench/`: `run.mjs`, `score.mjs`, `compare-runs.mjs`, `musicality.mjs`, `reference-agent.mjs`, `server-held/`.
- `docs/evidence/DS-1-baseline-before-fixes.json`, `DS-1-baseline.json`, `DS-2-http-fallback.json`, `DS-3-comparison.json`, `DS-1-audio/measurements.json`: local preview-path harness with 0 provider calls, explicitly "not integrated" and not physically auditioned (`DS-3-comparison.json` note).
- **Added on accepted `e63c688`:** `tools/live-dj-bench/{championship.mjs,championship-rank.mjs,blind-pack.mjs,recompute-audit.mjs}`, 3 championship tasks, `bench/live-dj/crates/season1-cc0/` (frozen CC0 4-stem crate, `manifestSha256 = 7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507`, `validation-report.json`), `docs/LIVE_DJ_BENCH.md` §"Season-1 4-Stem Crate & MCP v1.4".

## 3. Per-symptom verdict matrix

### 3.1 Establish what the performer could hear and control (NEWCHANGES §1)

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S1.1 | Timing unreliable once set running | **cannot reproduce** (saved takes show exact bar hits) | 7/7 score changes, 27/27 moves on target bar; `Measurements.md`; 6/6 scripted-reference PASS in `bench/live-dj/leaderboard.json` | unchanged; `test_live_dj_bench.ts` |
| S1.2 | Speaker monitor gaps: 2 × 53 ms (release), 1 × 80 ms (take 1), cause unknown | **present** (unexplained hardware underrun vs musical rest) | `Measurements.md`, `take-1/Measurements.md`; no rest/underrun classifier in `src/lib/audio/` | **already fixed** (detector): `src/lib/audio/speakerHealth.ts`, `test_dj4_workbuddy_w1.ts` (`DJ4.16`); browser reproduction still CH3.03–05 |
| S1.3 | Loss of control ~30 s after early mixer move while playback continued | **present** | `src/lib/studio/hosted/service.ts:2476-2493` (`scheduled → applied` not in `validTransition` → `409 invalid_ack`); `src/lib/studio/browser-perform.ts:243-279` (no early-move response); `Next-steps-plan.md` lines 127–143 | **already fixed**: `8491daf` (`DJ4.07–08`), `5765532` (`DJ4.65`); `test_dj4_workbuddy_w1.ts` (`DJ4.07–12`), `test_dj4_zcode_w1.ts` (`DJ4.30`), `test_dj4_zcode_w2.ts` (`DJ4.65`) |
| S1.4 | Take 1 had 2 live additions, release had none; reason not in records | **cannot reproduce** (insufficient performer evidence) | `take-1/Measurements.md` vs `Measurements.md` (29 vs 27 moves, no intent log); `docs/CHAMPIONSHIP_TASK_PLAN.md` CH0.05 assigns the notes protocol | CH0.05 still open (`docs/evidence/championship/performer-notes-template.md` pending) |
| S1.5 | Bass hard to judge from meters; < 60 Hz = −39.1 dB in take-1 Midnight vs −5.9 dB release; `areas[0]` lumps < 200 Hz | **present** | `src/lib/audio/ears.ts:48` (`hz(i) < 200 ? 0 : …`), `src/lib/audio/loudness.ts:65` (`SoundReading` broad low band); `take-1/Measurements.md`, `Measurements.md` | **already fixed** (split + warning): `src/lib/audio/ears.ts` `foh` split (<60 / 60–200 / 200–4000 / >4000), `readV3()`, `subBassCollapseWarning`; `test_dj4_workbuddy_w1.ts` (`DJ4.13–14`, `DJ4.15`) with 45 / 110 / 170 Hz + silent probes |
| S1.6 | Finished WAV −13.1 LUFS / −1.4 dBTP; video/audio 0.0 ms offset | **cannot reproduce** (mastering and alignment are sound; note these describe the finished file, not the live master) | `Measurements.md`, `take-1/Measurements.md`; `src/lib/audio/studioMeter.ts:26` brickwall ceiling −1.08 dBFS | unchanged; CH3.08 still asks for live-master vs decoded-recording split |

### 3.2 Keep the AI in control through startup and reconnects (NEWCHANGES §2)

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S2.1 | First move before readiness silently dropped / poisons ack queue | **present** | `src/lib/studio/browser-perform.ts:243-279` always returns `scheduled` with no `earliestSafeBar`/`retryAfterMs`; `service.ts:2493` rejects the resulting `applied` | **already fixed**: `earliestSafeBar`, `retryAfterMs`, `earlyMove()` in `browser-perform.ts`; `performanceTimeline.ts`; `test_dj4_workbuddy_w1.ts` (`DJ4.08–10`) |
| S2.2 | Failed receipt blocks later acknowledgments until 30 s lease expiry | **present** | `service.ts:2476-2493` returns `409` for the whole sync; `browser-perform.ts` keeps pending acks at queue head | **already fixed**: per-item `commandUpdateResults[]` with HTTP 200, `computeReconnectState`, `reviewedAcks` eviction (`5765532`); `test_dj4_workbuddy_w1.ts` (`DJ4.07–12`), `test_dj4_zcode_w1.ts` (`DJ4.30`), `test_dj4_zcode_w2.ts` (`DJ4.65`) |
| S2.3 | Duplicated, delayed and out-of-order receipts leave displayed state ≠ engine | **present** | `service.ts:2468-2482` only idempotent replay of identical terminal status; no bounded eviction | **already fixed** for tested cases: `test_dj4_workbuddy_w1.ts` (`DJ4.11–12`) and `test_dj4_zcode_w2.ts` (`DJ4.65`); broader browser/E2E still CH6.01–04 |
| S2.4 | Disconnect during transition / reconnect state / revoke during reconnect | **present** (no reconnect state in hosted sync result) | `src/lib/studio/hosted/types.ts` `HostedSyncResult` @ `3006eaf` lacks `reconnect`, `nextSafeBar`, `controllerState` | **already fixed** for state & control paths: `HostedReconnectState`, `take_control` receipts, `controllerState`, `test_dj4_workbuddy_w1.ts` (`DJ4.12`); full view-independent transport CH4.13–21 |

### 3.3 Make the audience output measurable (NEWCHANGES §3)

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S3.1 | Rolling pre-limiter readings; broad low band < 200 Hz; no tap/window/age/coverage labels | **present** | `ears.ts:48`, `ears.ts:108-203` (`Hearing`, `SoundReading`); `src/lib/audio/studioMeter.ts:170`, `studioMixerLevels.ts:8` | **already fixed** in `ears.ts` (`HearingMetadataV3`, `measurePoint`, `windowSec`, `ageMs`, `coverageRatio`, `postLimiter`); `test_dj4_workbuddy_w1.ts` (`DJ4.13–14`). Full CH3.01 coverage of `studioMeter.ts` / `studioMixerLevels.ts` still open |
| S3.2 | Paired AI had no direct listening feed in recorded session | **present** | `StudioEars` tap exists (`ears.ts:207`), but no FOH post-limiter summary consumed by the hosted HUD | **already fixed**: `StudioEars.postLimiter`, `readV3()`, `describeReading()`; wired into `LiveTakePanel` HUD at `b190a23` (`DJ4.32/40`); `test_dj4_zcode_w1.ts` (`DJ4.32`) |
| S3.3 | Missing sample indistinguishable from silent channel | **present** | `SoundReading` (`loudness.ts:2`) has no coverage/age fields; `ears.ts:125` uses a zero `nothing: Moment` placeholder | **already fixed** in `readV3()` (`coverageRatio`, `sampleAgeMs`, `missing`); `test_dj4_workbuddy_w1.ts` (`DJ4.13–14`); CH3.01 extends to meter/mixer-level types |
| S3.4 | Gaps with recording off / audio capture on / video capture on; musical rest vs stalled device | **present** | No underrun/rest classifier at `3006eaf`; `Measurements.md` reports "Dropouts: 2 (53 ms), speakers only" without separation | **already fixed** (classifier): `src/lib/audio/speakerHealth.ts` (`captureModeFor`, 1-/2-beat intentional rests); `test_dj4_workbuddy_w1.ts` (`DJ4.16`). Controlled-load reproduction still CH3.03–05 |
| S3.5 | Sub-bass < 60 Hz not exposed separately from wider < 200 Hz low band; 45/110/170 Hz + silent probes | **present** | `ears.ts:48` single `<200 Hz` area | **already fixed**: `foh` band mapping `hz(i)<60 ? 0 : hz(i)<200 ? 1 : …`, `fohBandsOf`; `test_dj4_workbuddy_w1.ts` (`DJ4.13–14`) asserts four probes and band split |
| S3.6 | Two Midnight sections: weaker sub-bass should be distinguished without false warning on breakdown | **present** | `take-1/Measurements.md` (−39.1 dB) vs `Measurements.md` (−5.9 dB); no sub-collapse warning at `3006eaf` | **already fixed** (warning logic): `subBassCollapseWarning` + bass-active gating, `test_dj4_workbuddy_w1.ts` (`DJ4.15`). Full section-comparison evidence CH3.07 |
| S3.7 | Loudness / peak / clipping on live master and decoded recording; pumping, clicks, abrupt changes | **present** (partial instrumentation only) | `ears.ts` already has `pumpingDb`, `lowEndClash`, `crestFactorDb` (added in `7eca880`); `loudness.ts`, `pcmMeasurement.ts`, `studioAudioQa.ts` exist; no live-master vs decoded-recording comparison | unchanged for the dual-point comparison; **already fixed** for the pre-limiter diagnostics, guarded by `test_ears.ts` and `test_audio_measurement.ts`; CH3.08 open |
| S3.8 | AI preview must never leak into audience mix | **cannot reproduce** (no preview path exists at `3006eaf`, so no leakage can occur) | `src/lib/studio/hosted/mcp.ts` @ `3006eaf` has no preview/dry-run command; `src/lib/dj/preListenRender.ts` @ `3006eaf` has no `createCuePreviewSession` | **already fixed** (isolated preview added): `createCuePreviewSession()`, `isCuePreviewIsolated()`, `masterBleed: 0` in `preListenRender.ts`, `test_dj4_workbuddy_w2.ts` (`DJ4.50`), `test_dj4_deepseek_w2.ts`; CH3.09 isolated-signal verification pending |
| S3.9 | Before/after feedback: affected part, actual bar, uncertainty, stale reconnect data | **cannot reproduce** (feature absent) | No before/after response field in `ears.ts` or `mcp.ts` @ `3006eaf` | **already fixed** (calculation): `beforeAfterDelta` / cue marker in `ears.ts`, `test_dj4_workbuddy_w1.ts` (`DJ4.13–14`); response surface CH2.07 / CH3.10 pending |

### 3.4 Same usable controls for every model and IDE (NEWCHANGES §4)

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S4.1 | No versioned command list, argument limits, permissions, response fields; no IDE parity | **present** | `src/lib/studio/hosted/mcp.ts`, `tools/studio-hosted/mcp-server.mjs`, `tools/studio-hosted/live-cli.mjs` @ `3006eaf` expose different command sets | **already fixed**: `docs/STUDIO_CLIENT_CONTRACT.md` (v1.4, 32 tools), `tools/studio-hosted/contract.mjs`, parity test `test_dj4_deepseek_w2.ts` (`CH2.08`, HTTP/stdio/CLI parity) |
| S4.2 | No concise state view, meter-aware lead time, atomic group op, cue replace/cancel, idempotency, timing breakdown | **present** | `mcp.ts` @ `3006eaf` lacks `hosted_studio_hud`, group validate/schedule, cutoff math | **already fixed** (v1.4): `StudioHudV14`, `nextSafeBar`, `leadTimeMs`/`leadTimeBars`, atomic `perform.v14` bundle, `cue cutoff 50 ms`, `live-cli timeline`; `test_dj4_deepseek_w1.ts` (`DJ4.29`), `test_dj4_deepseek_w2.ts`, `test_dj4_workbuddy_w2.ts` (`DJ4.46–48`) |
| S4.3 | Leaving DJ view cancels active transition; `active={false}` blocks paired DJ actions | **present** | `src/components/DJMixerView.tsx:1034,1040,1089,2146,2368,2551,2868,2952,3015,3088` @ `3006eaf` | **already fixed** (`!active` blockers): `5765532` (`DJ4.64–65`), `test_dj4_zcode_w2.ts` (no `!active` guards on remote command functions); full view-independent transport CH4.13–21 |

### 3.5–3.7 Three rounds, reproducible rankings, release verification (NEWCHANGES §§5–7)

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S5.1 | No 3-round championship scoring, hidden-request isolation, blind listening or recovery challenge | **present** (missing capability) | `tools/live-dj-bench/` @ `3006eaf` has `score.mjs` / `musicality.mjs` / `run.mjs` only; `docs/LIVE_DJ_BENCH.md` still describes protocol-v1 and arena-v2 | **already fixed** (tooling implemented, not yet run on real performances): `championship.mjs`, `championship-rank.mjs`, `blind-pack.mjs`, `recompute-audit.mjs`, sealed R2 envelope, 3 tasks; `test_dj4_deepseek_w2.ts`, `test_dj4_agy_contracts.ts` (90/70 → 84, 80, 78 → 80.67; held evidence). CH5.01–24 fairness/round verification pending |
| S5.2 | "Benchmark files were changing during review" | **present** at review time; **already fixed** by release freeze | `NEWCHANGES/NEWCHANGES.md` note; `3006eaf` tree pins 11 task JSONs, `bench/live-dj/leaderboard.json`, `docs/LIVE_DJ_BENCH.md`; accepted `e63c688` adds sealed `CrateManifestV1` (`manifestSha256` in §2) | frozen crate/rounds; `test_dj4_deepseek_w1.ts` (`DJ4.21–26`), `test_dj4_deepseek_w2.ts` (`recompute audit`) |
| S6.1 | No provenance, reset/rotation, matched trials, blind ballots or scoring version binding | **present** (missing capability) | No provenance manifest or blind pack at `3006eaf` | **already fixed** (implementation): `championship-provenance`, blind pack (`−14.0 LUFS` loudness match), `recompute-audit.mjs`; `test_dj4_deepseek_w2.ts`. Real trials CH5.11–17 / CH6.06 not run |
| S7.1 | Release verification gaps (browser perform startup/ack sequence, explicit reconnect script, full hidden muted browser suite, real-output listening check) | **cannot reproduce** (verification not yet executed; no failure to attribute) | `docs/CHAMPIONSHIP_TASK_PLAN.md` CH6.01–06.08 open; `test_studio_browser_perform.ts` and `tools/test-live-take-reconnect.mjs` not run here | CH6.01–06.08 pending; no browser suite or real-output set run in this baseline |

### 3.8 DJ deck access, first hybrid test, and Chrome sample blockage

| ID | Symptom | Verdict @ `3006eaf` | Proof @ `3006eaf` | Status @ `e63c688` |
|---|---|---|---|---|
| S8.1 | AI sees only 2 bundled demo IDs; no permissioned crate, local path hiding or frozen collection | **present** | `src/lib/studio/hosted/mcp.ts:294-312` (`dj-demo-extended`, `dj-demo-drama`), no crate manifest | **already fixed**: `bench/live-dj/crates/season1-cc0/crate.json`, `CrateManifestV1`, opaque IDs, freeze/verify; `test_dj4_deepseek_w1.ts` (`DJ4.21–26`) |
| S8.2 | Recorder capped at 120 s / 24 MiB; 64-bar 112 BPM 4/4 + 2 s tail ≈ 139.14 s cannot be captured | **present** | `src/lib/dj/mixRecording.ts:6-7` (`DJ_MIX_MAX_SECONDS = 120`, `DJ_MIX_MAX_PCM_BYTES = 24 * 1024 * 1024`); `test_studio_dj_recording.ts:49,246` enforces the cap | **already fixed**: `chunkSink`/`onChunk` streaming up to 1200 s / 20 min, `deck_hot_swap` cue; `test_dj4_workbuddy_w2.ts` (`DJ4.49`), default 120 s / 24 MiB unchanged |
| S8.3 | No synchronized 4-stem decks, stereo/stem layering guard, per-stem mute/solo/gain/restore or pitch-lock | **present** | `src/lib/dj/audio-deck.ts`, `src/lib/dj/stemDeckPlayer.ts` absent @ `3006eaf` | **already fixed**: `StemDeckPlayer` sample-accurate stereo↔4-stem (`doubleLayered === false`), per-stem controls, opt-in WSOLA `AudioWorklet` pitch-lock (0.79–1.57 cents error at ±6 %); `test_dj4_workbuddy_w2.ts` (`DJ4.43–45`), `tools/test-dj4-workbuddy-audio.mjs` |
| S8.4 | DJ output and 5 Code stems on separate buses; double summation / cue preview leakage risk | **present** | `src/lib/dj/mixRecording.ts` + `src/lib/audio/codePlaybackMixer.ts` @ `3006eaf`; no `HybridDjEngine` | **already fixed**: `HybridDjEngine`, `applyV14Envelope()`, `createV14HybridPerformerPort()`, `DJMixerView` port adapter (`5765532`), single pre-limiter sum, `createCuePreviewSession()` (`masterBleed: 0`); `test_dj4_workbuddy_w2.ts` (`DJ4.46–50`), `test_dj4_zcode_w2.ts` (`DJ4.63–64`) |
| S8.5 | First hybrid test bar-17/21/25 scenario; leaving DJ view cancels running transition | **present** | `DJMixerView.tsx:1040` (`cancelTransition('Transition cancelled when you left the DJ workspace.')`) @ `3006eaf` | **partially fixed**: `!active` blockers removed (`5765532`), `transition.ts` 4/8/16/32-bar × 6 styles with non-4/4 refusal (`test_dj4_workbuddy_w2.ts` `DJ4.47`); live `readLiveTakeClock()` alignment and full bar-17/21/25 E2E still CH4.13–21 |
| S8.6 | OSS comparison (Harmony, Spotiarr, Jarri Spooty, Spooty, spotDL, Demucs), stem validation, offline collection test | **present** (missing) | no `oss-review.md`, no crate validation report @ `3006eaf` | **partially fixed**: `bench/live-dj/crates/season1-cc0/validation-report.json` (stem alignment/leakage/balance, `synthetic-crossover-fallback-v1` explicitly tagged); OSS review and full offline collection test CH5.23–24 |
| S8.7 | 22 Chrome instruments + `steinway` / `vcsl_sd` / `vcsl_rim` blocked by `ERR_RESPONSE_HEADERS_MULTIPLE_CONTENT_DISPOSITION` | **present** | `src/lib/audio/githubDrumCatalog.ts`, `src/lib/audio/studioSampleLoader.ts` @ `3006eaf` | **already fixed**: clean-filename CC0 fallbacks + jsDelivr rewrite + retry; `test_dj4_workbuddy_w1.ts` (`DJ4.17–18`) |
| S8.8 | KEY display stuck on C minor at Frame-0 | **already fixed** @ `3006eaf` | `src/lib/studio/songKey.ts`, `src/lib/studio/useHeardKey.ts` (added `7eca880`, `DJ3.04`); `test_song_key.ts` | unchanged, regression retained |
| S8.9 | Chrome `10 ms` AudioContext default buffer dropouts; `.duck()` overwrote stem fader gain; vowel filter up to 19 dB chord jump | **already fixed** @ `3006eaf` (already in `2be1b9b`) | `tools/patch-superdough.mjs:79,81-83` (`this.duckNode` separate from `this.output`), `:87-129` (`aetherVowelGain`), `:248` (`AUDIO_BUFFER_SECONDS = 0.03`); zero diff `2be1b9b..3006eaf` for that file | regression enforced by `test_dj4_workbuddy_w1.ts` (`DJ4.17`) |
| S8.10 | VCSL melodic instruments off in octave/gain | **already fixed** (measured & mapped) @ `3006eaf` | `src/lib/audio/packTuning.ts:1-80`; `test_pack_instruments.ts`; `test_dj4_workbuddy_w1.ts` (`DJ4.17–18`) | unchanged, regression retained |

## 4. Verdict summary

- **Already fixed at `3006eaf`:** S8.8, S8.9, S8.10 (plus partial diagnostics S3.7). The review's "reference revision" `2be1b9b` predates PR #55/#56, so these three were already corrected before the chosen release.
- **Present at `3006eaf`:** S1.2, S1.3, S1.5, S2.1–S2.4, S3.1–S3.4, S3.5–S3.7, S4.1–S4.3, S5.1–S5.2, S6.1, S8.1–S8.7.
- **Cannot reproduce at `3006eaf`:** S1.1 (timing exact), S1.4 (no intent log), S1.6 (finished file loudness/alignment sound), S3.8 and S3.9 (feature absent, so no faulty behaviour), S7.1 (verification not yet executed).
- **On accepted `e63c688`:** most P0 reliability, measurement, preview, recorder and hybrid-engine symptoms are **already fixed** with passing regression tests (§6); what remains is mostly E2E/browser/real-hardware verification and the CH3/CH4/CH5/CH6 task list, not a re-diagnosis of the original causes.

## 5. Regression tests retained for fixes already in

| Fix | File | Named test(s) | Run result on `e63c688` |
|---|---|---|---|
| Buffer 30 ms, `.duck()` upstream, vowel ≤ 3 dB, packTuning, CC0 fallbacks | `test_dj4_workbuddy_w1.ts` (`DJ4.17`, `DJ4.17–18`); `test_pack_instruments.ts` | `DJ4.17 .duck() stays upstream of the live fader…`; `DJ4.17–18 VCSL packTuning accuracy…` | W1 11/11 pass; audio suite 44/44 pass |
| Frame-0 key accuracy | `test_song_key.ts` | key detection cases | pass (44/44 audio/bench suite) |
| Pre-limiter `pumpingDb`, `lowEndClash`, `crestFactorDb`; meter/ears agreement | `test_ears.ts`, `test_audio_measurement.ts`, `test_meter.ts` | `the ears read the same numbers from a spectrum as the meter reads from the samples` | pass (44/44 audio/bench suite) |
| Startup `scheduled → applied`, 30 s/60 s lease, early move, reconnect, Ears v3 45/110/170 Hz + silent, sub-collapse, speaker health | `test_dj4_workbuddy_w1.ts` | `DJ4.05–06`, `DJ4.07–08`, `DJ4.08`, `DJ4.09–10`, `DJ4.11–12`, `DJ4.12`, `DJ4.13–14`, `DJ4.15`, `DJ4.16` | 11/11 pass |
| Poisoned ack eviction, editor floor, FOH meter, no `!active` blocker | `test_dj4_zcode_w1.ts`, `test_dj4_zcode_w2.ts` | `DJ4.30 a refused update leaves the queue…`; `DJ4.31 the Code view floors the editor at ten lines…`; `DJ4.65 no !active blocker guards remote command functions` | code present, test names verified |
| Permissioned crate, freeze/verify, offline validation, HUD/lead time, v1.4 parity, championship scoring/rank/audit/blind pack | `test_dj4_deepseek_w1.ts`, `test_dj4_deepseek_w2.ts`, `test_dj4_agy_contracts.ts`, `test_live_dj_bench.ts`, `test_live_dj_arena_scorer.ts` | `DJ4.21 SHA-256/canonical JSON…`; `CH2.08 versioned client contract…`; `adaptive ranking: 90/70 -> 84, 80, 78 -> 80.67…`; `recompute audit: deterministic digests…` | code present, test names verified; `test_dj4_agy_contracts.ts` covers the 90/70 math |
| Stereo↔4-stem, pitch-lock, chroma key, hybrid single sum, transitions, chunked recording, zero-bleed preview | `test_dj4_workbuddy_w2.ts`, `tools/test-dj4-workbuddy-audio.mjs` | `DJ4.43…`, `DJ4.44…`, `DJ4.45…`, `DJ4.46-48…`, `DJ4.47…`, `DJ4.49…`, `DJ4.50…` | 11/11 pass (61.06 s) |
| DJ recorder 120 s / 24 MiB cap (baseline behaviour @ `3006eaf`, superseded on `e63c688`) | `test_studio_dj_recording.ts` | `limit bounds actual bytes at 44.1, 48 and 192 kHz`; `automatic limit spans multiple blocks…` | pass (44/44 audio/bench suite) |

## 6. Verification actually run for this baseline

On `e63c688` (working tree), all passed:
- `npx tsx --test test_dj4_workbuddy_w1.ts` → 11 tests, 11 pass, 0 fail (7.59 s).
- `npx tsx --test test_dj4_workbuddy_w2.ts` → 11 tests, 11 pass, 0 fail (61.06 s).
- `npx tsx --test test_ears.ts test_song_key.ts test_pack_instruments.ts test_audio_measurement.ts test_meter.ts test_rehearse.ts test_live_dj_bench.ts test_live_dj_arena_scorer.ts test_studio_dj_recording.ts` → 44 tests, 44 pass, 0 fail (5.46 s).

- `npx tsc --noEmit` → **13 errors, all in uncommitted ZCode-lane working-tree files** (`src/components/DJMixerView.tsx` 12, `src/components/StudioPairingPanel.tsx` 1); zero errors in this lane. At committed `e63c688` the accepted deliveries reported 0 errors. This is a concurrent in-progress edit, not a regression from `CH0.01`.

**Not run:** browser suites (`npm run test:browser`), `test_dj4_zcode_w1/w2.ts`, `test_dj4_deepseek_w1/w2.ts`, `tools/test-live-take-reconnect.mjs`, real Chrome `AudioWorklet`/`MediaRecorder`, real loudness/Demucs engines, `npm run lint`, `npm run build`. Those are recorded as **untested**, not fixed or failed by inference. Cross-checked against the earlier accepted delivery evidence documented in `docs/handoffs/dj4/workbuddy/wave1.md` and `wave2.md`.

## 7. Open work carried forward

1. `CH3.01` — complete label coverage on `studioMeter.ts` and `studioMixerLevels.ts` (already done in `ears.ts`).
2. `CH3.03–05`, `CH3.07–08`, `CH3.09–10` — controlled-load gap reproduction, Midnight section comparison, dual-point loudness/clipping, isolated preview leakage, before/after feedback fixtures.
3. `CH4.13–21` — view-independent hybrid transport and the live `readLiveTakeClock()` bar-17/21/25 E2E test.
4. `CH5.01–24` — validate the championship scoring/fairness tooling on real trials, OSS review, offline collection test.
5. `CH6.01–08` — browser suite extension, explicit reconnect run, full hidden muted browser suite, real-output listening check, sanitized evidence.
6. `CH0.02`, `CH0.05` — fixed reference performance harness and performer notes protocol (next in this lane).

No source code was changed by `CH0.01`; this document is the baseline of record and preserves all existing regression tests.
