# CH0.02 — Fixed Reference Performance: Two Consecutive Runs

**Command:** `node tools/live-dj-bench/reference-run.mjs --mode=offline --repeat=2`

**Verdict:** **comparable** · identical evidence digest: true

| Pinned field | Run 1 | Run 2 |
|---|---|---|
| Profile | `championship-reference-v1` | `championship-reference-v1` |
| Build revision | `79c14dec9edd1bfe4ec4ad016541b72b5e99cf2a` | `79c14dec9edd1bfe4ec4ad016541b72b5e99cf2a` |
| Mode | `offline-deterministic` | `offline-deterministic` |
| Audio device | `default-output` | `default-output` |
| Sample rate | `48000 Hz` | `48000 Hz` |
| Browser | `msedge 159.0.4402.78 (1440x900)` | `msedge 159.0.4402.78 (1440x900)` |
| Assets | `task 176b70a6a32f / crate 7dcafd034b5d` | `task 176b70a6a32f / crate 7dcafd034b5d` |
| Recording | `{"format":"wav-pcm-s16le-stereo","sampleRateHz":48000,"maxSeconds":120,"maxBytes":25165824,"tailSeconds":1,"video":"1280x720-h264-aac-disabled"}` | `{"format":"wav-pcm-s16le-stereo","sampleRateHz":48000,"maxSeconds":120,"maxBytes":25165824,"tailSeconds":1,"video":"1280x720-h264-aac-disabled"}` |
| Evidence digest | `a2c71987f27f5e669787bcb0f1c6e4595063ead5fba640903d4bdda0721e2c5d` | `a2c71987f27f5e669787bcb0f1c6e4595063ead5fba640903d4bdda0721e2c5d` |

**Pinned-field diffs:** 0 · **metric diffs:** 0 · **missing observations:** 0

Each run writes `run-N/reference-evidence.json`; live mode also keeps the runner's `scorecard.json` and `run.json` in the same folder.
