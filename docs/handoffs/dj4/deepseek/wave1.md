# DeepSeek — Wave 1 Handoff (`DS-W1` · DJ4.20–DJ4.29)

**Agent:** `deepseek` · **Branch:** `agy/live-dj-championship-v4` · **Base:** `f8ae2cf` (Antigravity Phase 0 contracts)
**Delivery commit:** the commit that adds this handoff (see delegator receipt for `DS-W1`; only deepseek-lane paths are staged).
**Status:** Wave 1 complete; paused for Antigravity Gate 1 before Wave 2 (DJ4.52–DJ4.62).

## 1. Deliverables (all inside the deepseek lane)

| Task | Deliverable | What it does |
| --- | --- | --- |
| DJ4.20 | `docs/design/dj-crate-open-source-audit.md` + `tools/dj-crate/audit-snapshot.json` | Pinned (2026-12-27) audit of Demucs, Spooty, Jarri-Spooty, Harmony, Spotiarr, spotDL, AudioCraft, ACE-Step, Stable Audio Tools, YuE and REA: versions, maintenance, code licence, separate model-weight terms, asset redistribution rules, and what StrudelAI adapts or rejects. |
| DJ4.21–22 | `src/lib/dj/crateManifest.ts` | Pure-TS crate contract matching `dj4Contracts.CrateManifestV1` / `CrateTrackEntry` / `CrateStemAsset`: canonical JSON, pure SHA-256 (matches Node), sealed `manifestSha256`, opaque `trk_…` ids, inert display sanitizer, revocable/expiring `CrateShareGrant` + `browseCrate` (no paths ever), `verifyCrateAssets`, `freezeRoundManifest` (order, repeats, cues, beatgrid, key/Camelot, LUFS, BPM, `analysisVersion`, per-asset checksums) and `verifyRankedSessionStart` / `assertRankedSessionStart` refusals (missing/changed asset, edited manifest, reordered playlist, version drift, pre-show track). No sync or repair. |
| DJ4.23–26 | `tools/dj-crate/prepare-crate.py` | Offline Demucs `htdemucs` 4-stem compiler with deterministic STFT frequency-crossover fallback; decode/duration checks, downbeat verification + refinement, half/double-tempo resolution, manual overrides, key/Camelot detection, ITU-R BS.1770-4 / EBU R128 loudness, beatgrid/cues, and stem validation (alignment, phase sum, leakage, LUFS balance, residual preservation). Demucs-style exports use engine-specific relaxed thresholds; `--validate-only` re-checks files/checksums/loudness/stems. |
| DJ4.23–26 | `bench/live-dj/crates/season1-cc0/` | Verified, offline, CC0-1.0 crate: 4 synthesized loops, 44.1 kHz stereo 16-bit sources + downbeat-aligned stems, `crate.json` (`CrateManifestV1`), `validation-report.json`, `provenance.json`, `source-spec.json`, `LICENSE`, `README.md`, `frozen/season1-r1.json` (5-entry Round-1 playlist with reprise). |
| DJ4.25 | `tools/dj-crate/synth-crate-adapter.py` | Pre-show hooks for AudioCraft / ACE-Step / Stable Audio Tools / YuE with code vs weight licence metadata. `--live` or `AETHER_LIVE_BENCH=1`/`AETHER_TIMED_RUN=1` → exit 4 for **all** modes; generated/imported loops are `timedRunEligible: false` and refused by ranked freeze/verify. No weights downloaded, no licence auto-accepted, no network. |
| DJ4.22 helpers | `tools/dj-crate/freeze-round.ts`, `tools/dj-crate/verify-round.ts`, `tools/dj-crate/README.md` | Freeze a round from a sealed crate + verify every asset digest on disk; no substitution. |
| DJ4.27 | `docs/STUDIO_MCP_V1_4_SPEC.md` | Versioned client contract: 26 existing/v1.4 tools with scopes and limits, rate limits, errors, full `hosted_studio_hud` / `StudioHudV14` field reference, meter-aware lead-time formulas and worked values, planned DS-W2 commands (`hosted_crate_browse`, `hosted_deck_perform`, `hosted_cue_preview`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel`, `go_back`, idempotency, `SegmentedLatencyBreakdown`) clearly marked planned. |
| DJ4.29 | `src/lib/studio/hostedLanes.ts`, `src/lib/studio/hosted/mcp.ts` | `hosted_studio_hud` (26th MCP tool, `read` scope, read-only) returning a superset of frozen `StudioHudV14`: meter-aware 4/4 & 7/8 lead time with 50 ms cutoff, hybrid decks A/B, `codeTracks`, `queuedMoves`, `controller`, `audioHealth` (speaker health + level extras), `ears` (optional `takeStatus.earsV3`), additive `stems`, `controllerHealth`, `leadTimeCutoffMs`, `performerTelemetry`; optional `intendedMoveNote`/`postponedReason`/`beatPhase`/`intent` (`PerformerIntentNote`). Optional `earsV3`, `speakerHealth`, `hybrid` added to `HostedTakeStatus`; v1.3 `hearing`/`soundReadingSchema` untouched. `hosted_help` catalogue patched inside `mcp.ts` (service.ts untouched). |
| DJ4.28 | `docs/LIVE_DJ_BENCH.md` | New "Season-1 4-Stem Crate & MCP v1.4" section; all 7 `protocol-v1` + 4 `arena-v2` tasks/rubrics unchanged. |
| Tests | `test_dj4_deepseek_w1.ts` | 8 tests covering audit artefacts, SHA/canonical JSON/sanitizer, permissioned browse/revocation/no-path, freeze/verify/tamper/cutoff/duplicates/pre-show refusal, real crate + corrupt media + Demucs-style export + misalignment + adapter guard, lead-time math, HUD composition/schema/concerns, and `hosted_studio_hud` over the real hosted MCP HTTP route (pair → 4/4 → owner sync → 7/8 → invalid args → help parity). |

## 2. Verification evidence (run in this checkout, 2026-12-27)

| Command | Result |
| --- | --- |
| `npx tsx --test test_dj4_deepseek_w1.ts` | **8/8 pass**, ~45 s (`# pass 8`, `# fail 0`). Covers all items above. |
| `npx tsc --noEmit` | **exit 0** at final run (an intermediate run showed 3 errors in WorkBuddy's `test_dj4_workbuddy_w1.ts`; WorkBuddy fixed them; zero errors ever in deepseek files). |
| `python tools/dj-crate/prepare-crate.py --validate-only bench/live-dj/crates/season1-cc0/crate.json` | `result: "passed"`, 4 tracks, 0 errors. |
| `npx tsx tools/dj-crate/verify-round.ts --crate …/crate.json --frozen …/frozen/season1-r1.json` | `ok: true`, 5 entries, 20 assets checked. |
| Crate seal | `manifestSha256 = 7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507` (TS `crateContentSha256` === value written by Python). |
| Frozen Round-1 | `manifestSha256 = d4f1bfa6f95ac0bd6cff56884de721ee8f0e29943e0a0142b17e30399e81e85b`. |
| EBU R128 cross-check | Source 1: our −17.505 LUFS vs `ffmpeg ebur128` −17.5 LUFS / true peak −0.9 dBFS. |
| Stem validation (fallback build) | Per track: residual RMS −240 dBFS, sum correlation 1.0, 0 ms alignment lag, LUFS delta 0.0, max pairwise stem correlation 0.52–0.56, bass > 99 % energy below 150 Hz. |
| `npx tsx --test test_studio_hosted_mcp.ts` | **5/7 pass**. The 2 failures are the pre-existing hard-coded 25-tool list and `tools.length === 25` assertions (now 26 with `hosted_studio_hud`). Per Antigravity's instruction (msg 13:30Z) DS-W1 must **not** edit `test_studio_hosted_mcp.ts`; Antigravity updates those two assertions to 26 at Gate 1. `hosted_help.tools` already includes `hosted_studio_hud` so the `hosted_help`↔`tools/list` parity test passes. |
| `delegator check --agent=deepseek` | Branch-wide check reports Antigravity's shared Phase-0 files (`dj4Contracts.ts`, `taskplan.md`, `.gitignore`, etc.) as outside deepseek's lane because they are committed/shared on the branch; none are in my delivery commit. My commit stages only deepseek-owned paths (verified with `git show --name-only`). |

## 3. Contract alignment notes (for Antigravity / WorkBuddy / ZCode)

- **`CrateManifestV1`** — the on-disk crate now has `version: 1`, `crateId`, `analysisVersion`, `frozenAtIso`, sealed `manifestSha256`, and tracks carrying every `CrateTrackEntry` field (plus `CrateStemAsset` fields on each stem). Additive rich fields (`display`, `licenseRef`, `source`, `downbeatMs`, `beatgrid`, `cuePoints`, `key`, `loudnessLufs`, `provenance`, per-stem `file`/`bytes`/`sampleRate`/`channels`/`durationMs`/`engine`) are kept and cross-validated. `CrateManifest` and `CrateTrack` **extend** the frozen interfaces, so consumers of `CrateManifestV1` can read the crate directly. `CrateManifestV1.tracks[].stems[].assetRef` equals `file` (POSIX crate-relative path such as `audio/01-aurora-drive/stems/drums.wav`), never an OS path.
- **`StudioHudV14`** — `hosted_studio_hud` returns `protocolVersion: "1.4"`, `bar`, `beat`, `meter`, `bpm`, `nextSafeBar`, `leadTimeMs`, `leadTimeBars`, `decks` (`HybridDeckSnapshot` A/B), `codeTracks` (`Record<InstrumentType,{active,muted,gain}>`), `queuedMoves` (contract kinds + additive `cueKind`/`leadBars`), `controller` (`ControllerOwnershipView`), `audioHealth` (`SpeakerHealthReport` + level extras), `ears` (`HearingV3Summary | null`). `HostedStudioHud` in `hostedLanes.ts` is `Omit<StudioHudV14,'audioHealth'> & { audioHealth: HostedStudioHudAudioHealth; …additive }`; the test assigns it to `StudioHudV14` at compile time and parses both `studioHudV14Schema` and `hostedStudioHudSchema`.
- **`earsV3` / `speakerHealth` / `hybrid`** — optional fields on `hostedTakeStatusSchema` (and the v1.3 `hearing` / `soundReadingSchema` are byte-for-byte unchanged). `hosted_studio_hud` uses `takeStatus.earsV3` for `ears`, `takeStatus.speakerHealth` for `audioHealth` (else derives and marks `source: "derived"`), and `takeStatus.hybrid` for `decks` (else synthesizes from `project.dj`, else rest decks). WorkBuddy can start reporting these fields whenever ready; ZCode UI can consume `earsV3` / `speakerHealth` / `controller`.
- **`PerformerIntentNote`** — `performerIntentNoteSchema` in `hostedLanes.ts` matches the frozen interface; HUD accepts optional `intent` and echoes it in `performerTelemetry.intent` alongside the simpler `intendedMoveNote` / `postponedReason` strings. Telemetry only; it never schedules.
- **`CrateManifestV1` + `StudioHudV14` type imports** — `crateManifest.ts` and `hostedLanes.ts` import the frozen types from `src/lib/dj/dj4Contracts.ts` (read-only).
- **Legacy test** — `test_studio_hosted_mcp.ts` needs only: add `'hosted_studio_hud'` to the exact tools list (~L115-150) and change `25` → `26` at the two `listTools().length` assertions (~L450/453). No other legacy test was changed by DS-W1.
- **`.gitignore`** ignores `*.wav`; the crate's WAVs are force-added (`git add -f bench/live-dj/crates/season1-cc0`). A future `.gitignore` exception for `bench/live-dj/crates/**/*.wav` (Antigravity owns `.gitignore`) would make rebuilds show cleanly.
- **No edits** to `service.ts`, `types.ts`, `SonicInterface.tsx`, `package.json`, `taskplan.md`, `dj4Contracts.ts`, `.gitignore`, or any WorkBuddy/ZCode-owned file.

## 4. What was NOT run / limitations (honest)

- **Real Demucs weights**: `demucs` is not installed in this environment. The committed crate used the deterministic STFT fallback (`synthetic-crossover-fallback-v1`); the Demucs validation path was exercised by tagging a crate copy `demucs-htdemucs` (passes) and by shifting one stem 5 ms with an updated checksum (fails `downbeat_alignment`, `phase_sum`, `residual_preservation`). A real `htdemucs` run needs a machine with Demucs installed (`--stem-engine demucs`); no weights were downloaded or committed.
- **Real generative engines**: none of AudioCraft / ACE-Step / Stable Audio Tools / YuE is installed. Tested: engine/licence listing, dry-run plans, live-run guard (arg + env → exit 4), WAV import + provenance, compiling the imported loop and `asset_not_timed_run_eligible` refusal. No real model generation was run; no gated weights were fetched or licences accepted.
- **Browser / UI / 5-viewport QA**: not in DS-W1; owned by ZCode/Antigravity. The HUD was tested through the real hosted MCP HTTP route (in-process Next route handler), not a running `next dev` (Antigravity owns the server at `127.0.0.1:3184`).
- **Wave 2** (DJ4.52–DJ4.62: full CLI/stdio parity, deck/bundle/cue tools, idempotency, segmented latency, 3-round championship tasks, clean-room runner, blind pack, adaptive rank, recompute audit) is **not started** and waits for Gate 1.

## 5. How to reproduce

```bash
python tools/dj-crate/prepare-crate.py --demo --out bench/live-dj/crates/season1-cc0
npx tsx tools/dj-crate/freeze-round.ts --crate bench/live-dj/crates/season1-cc0/crate.json \
  --out bench/live-dj/crates/season1-cc0/frozen/season1-r1.json \
  --round r1-perfect-set --task championship-r1-perfect-set --playlist all-plus-first-reprise
npx tsx tools/dj-crate/verify-round.ts --crate bench/live-dj/crates/season1-cc0/crate.json \
  --frozen bench/live-dj/crates/season1-cc0/frozen/season1-r1.json
python tools/dj-crate/prepare-crate.py --validate-only bench/live-dj/crates/season1-cc0/crate.json
npx tsx --test test_dj4_deepseek_w1.ts
npx tsc --noEmit
```

## 6. Suggested Gate-1 checks for Antigravity

1. Update the two 25→26 assertions in `test_studio_hosted_mcp.ts`, then run
   `npx tsx --test test_dj4_deepseek_w1.ts test_studio_hosted_mcp.ts test_studio_hosted_v12.ts` (expect all green).
2. Import `CrateManifestV1` from `dj4Contracts.ts` and parse `bench/live-dj/crates/season1-cc0/crate.json`
   (type-level compatibility; runtime validation via `validateCrateManifest`).
3. Call `hosted_studio_hud` from the running server (`http://127.0.0.1:3184`) with an MCP client and
   validate against `studioHudV14Schema` / `hostedStudioHudSchema`; confirm `tools/list` has 26 tools and
   `hosted_help.tools` matches.
4. If WorkBuddy's `HostedTakeStatus` gains `earsV3`/`speakerHealth`/`hybrid` from the browser, re-run the
   HUD route test with those fields and confirm `source: "speakerHealth"` / non-null `ears`.
5. Accept Gate 1, then release `DS-W2` (DJ4.52–DJ4.62).
