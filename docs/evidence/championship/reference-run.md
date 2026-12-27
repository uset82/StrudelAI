# CH0.02 — Fixed Reference Performance Harness: Method

**Purpose:** repeat one fixed, original reference performance before and after every change with the same device, sample rate, browser, assets and recording settings, so that consecutive runs on one build produce comparable evidence files.

**Harness:** `tools/live-dj-bench/reference-run.mjs` · **Pinned profile:** `tools/live-dj-bench/reference-profile.json` · **Tests:** `tools/live-dj-bench/reference-run.test.mjs`

## One documented command

Offline deterministic run (no live server or audio device required — the documented command used for the committed two-run proof):

```bash
node tools/live-dj-bench/reference-run.mjs --mode=offline --repeat=2
```

Live Studio run (real browser, audio device and recording; two consecutive runs on the same build):

```bash
node tools/live-dj-bench/reference-run.mjs --mode=live --target http://127.0.0.1:3172 --repeat=2 --audio-device "default-output" --sample-rate 48000 --save-wav
```

For a hosted target add `--human`; for a real listening check add `--headed`. Never set `AETHER_BENCH_AUTOAPPROVE=1` against a non-loopback URL — `tools/live-dj-bench/run.mjs` refuses that with exit code 2.

Both forms write into `docs/evidence/championship/reference-runs/` by default (override with `--out-dir`). Keep each before/after pair in a separate `--out-dir` (for example `docs/evidence/championship/reference-runs/before-79c14de/` and `.../after-<sha>/`).

## What is pinned

`reference-profile.json` (`championship-reference-v1`, version 1) fixes:

| Pin | Value | How it is pinned / recorded |
|---|---|---|
| Task & cue script | `sunrise-64`, 64 bars, 128 BPM, 4/4, 10 cues | `bench/live-dj/tasks/sunrise-64.json` SHA-256 `176b70a6a32f…`; `cueGridOf()` derives exact bar times (`bar 5 = 7500 ms`, `bar 33 = 60000 ms`, `bar 57 = 105000 ms`) |
| Assets | `season1-cc0` frozen CC0 crate | `bench/live-dj/crates/season1-cc0/crate.json` file SHA-256 `79e3b290…`, sealed `manifestSha256 = 7dcafd034b5d…`, `analysisVersion = dj4-2026.12-v1` |
| Device | `default-output`, 2 channels | `device.audioDevice` (override `--audio-device` / `AETHER_REFERENCE_AUDIO_DEVICE`); `device.audioDeviceMeasured = false` in muted/offline runs |
| Sample rate | `48000 Hz` | `sampleRateHz` and `recording.sampleRateHz` (override `--sample-rate` / `AETHER_REFERENCE_SAMPLE_RATE`) |
| Browser | name, version, `1440x900`, headless, muted output | `resolveBrowserPin()` reads `AETHER_QA_BROWSER` or the standard Edge/Chrome paths and records the `--version` string; currently `msedge 159.0.4402.78` |
| Recording settings | `wav-pcm-s16le-stereo`, 48 kHz, 120 s / 24 MiB max, 1 s tail, 720p H.264/AAC video off | `recording` object passed to `run.mjs` as `--recording-settings` plus `--save-wav` / `--record-video` flags |
| Build | git `HEAD` | `git rev-parse HEAD` recorded as `pinned.buildRevision` |
| Agent | `reference` (scripted MCP-only) | `tools/live-dj-bench/reference-agent.mjs`, via `run.mjs --agent reference` |

Any CLI override is recorded in `overrides` and inside the pinned fields. **`profileHash`** is the SHA-256 of canonical JSON of all pinned fields; a changed device, rate, browser, asset, recording setting or build revision changes `profileHash` and makes the two runs `not_comparable`.

## Evidence files

For each run `i` (1..repeat):

- `run-i/reference-evidence.json` — normalized evidence: `mode`, `status`, `pinned`, `profileHash`, `cueGrid`, `timeline` (8 events), `metrics`, `rawEvidenceFiles`, `evidenceDigest`.
- Live mode additionally keeps `run-i/scorecard.json` and `run-i/run.json` from `run.mjs`, plus `runner-stdout.txt` / `runner-stderr.txt` on failure.

Comparison files:

- `comparison.json` — `command`, `comparison` verdict, both digests.
- `comparison.md` — pinned-field table, diff counts, missing-observation list.
- `command.txt` — exact command string.

`evidenceDigest` hashes only comparable fields (canonical JSON), excluding wall-clock `recordedAt`, run ordinals, and temporary paths. Two runs on the same build with identical evidence therefore share a digest.

## Comparability rules

1. **Pinned fields must match exactly** (`profileHash`, `mode`, `buildRevision`, device, sample rate, browser name/version/viewport/headless/muted, task/crate hashes, recording settings). Any difference → `not_comparable`.
2. **Metrics must be within profile tolerances** (`cueTimeMs: 50`, `peakDbfs: 0.5 dB`, `integratedLufs: 1.0 LU`, `appliedOnBarDelta: 0`, `dropouts: 0`, `interventions: 0`), cue grid and run status identical. Any breach → `drift`.
3. **Everything else → `comparable`.**
4. **Missing observations are `null` with `status: "missing_observation"`** — never `0`. A `null` in one run versus a measured value (including `0`) in another is reported under `missingObservations` and produces `drift`, so a lost measurement cannot silently pass as a good one.

The 8 timeline events pinned for the common timeline are `pairing`, `audio_unlock`, `sample_readiness`, `first_audible_bar`, `command_receipt`, `execution`, `audible_change`, `restored_control`. `CH0.03` (ZCode) adds full take-log stamping; until then unmeasured events stay `null` in both modes.

## Committed proof on build `79c14de`

Command: `node tools/live-dj-bench/reference-run.mjs --mode=offline --repeat=2`

| Field | Run 1 | Run 2 |
|---|---|---|
| Mode | `offline-deterministic` | `offline-deterministic` |
| Build | `79c14dec9edd1bfe4ec4ad016541b72b5e99cf2a` | same |
| Device / rate | `default-output` / `48000 Hz` | same |
| Browser | `msedge 159.0.4402.78 (1440x900)` | same |
| Task / crate | `176b70a6a32f…` / `7dcafd034b5d…` | same |
| Evidence digest | `a2c71987f27f…` | `a2c71987f27f…` |

**Verdict `comparable`**: 0 pinned diffs, 0 metric diffs, 0 missing-observation mismatches. A second consecutive invocation of the same command produced the same verdict and digest. The harness unit suite (`node --test tools/live-dj-bench/reference-run.test.mjs`) passes 7/7, covering cue-grid arithmetic, pin drift for all six pin categories, tolerance boundaries, missing-vs-zero, live normalization and the CLI two-run proof.

## Limitations (explicitly untested)

`--mode=offline` exercises the frozen task grid, pinned environment and comparability logic only; it does **not** start a browser, audio device, recorder or MCP session, so its `timeline` and live audio `metrics` are all `missing_observation`. The committed two-run proof establishes repeatability of the harness and pinned evidence format, not speaker sound quality. A live two-run pair on a local Studio server with `--save-wav` (and a separate listening check) remains to be executed as part of `CH6.06`; `--mode=live` is implemented and unit-tested at the normalization boundary but has not been run against a live server here.
