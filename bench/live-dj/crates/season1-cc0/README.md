# Season 1 CC0 Crate

Verified, offline, 4-stem DJ crate for the AI DJ Championship. **All audio here is synthesized
deterministically by `tools/dj-crate/prepare-crate.py --demo`** (fixed seeds, no third-party
samples, no model weights, no network) and dedicated to the public domain under **CC0-1.0**.

| Track | BPM | Key | Camelot | Duration |
| --- | --- | --- | --- | --- |
| Aurora Drive | 122 | A minor | 8A | ~8.5 s (4 bars + tail) |
| Basalt Pulse | 126 | D minor | 7A | ~8.2 s |
| Golden Hour Loop | 120 | C major | 8B | ~8.5 s |
| Tidal Ember | 128 | F minor | 4A | ~8.0 s |

Each track has a stereo 16-bit 44.1 kHz source and four downbeat-aligned stems:
`drums`, `bass`, `vocals`, `other`. This build used the deterministic STFT frequency-crossover
fallback (`synthetic-crossover-fallback-v1`); Demucs `htdemucs` is used automatically when it is
installed locally, and is never bundled.

- `crate.json` — **`CrateManifestV1`**-conformant manifest (`version: 1`, `crateId`,
  `analysisVersion`, `frozenAtIso`, sealed `manifestSha256`) plus the richer additive fields:
  SHA-256 + byte count for every asset, beatgrid, first downbeat, cue points, key/Camelot,
  EBU R128 loudness, per-stem `CrateStemAsset` (sha256, assetRef, downbeatOffsetMs, lufs,
  peakDbfs, residualDriftDb), `analysisVersion`, provenance.
- `validation-report.json` — stem checks: alignment, phase sum, cross-stem leakage, LUFS balance,
  residual preservation (all passed; residual RMS ≈ −240 dBFS, sum correlation 1.0).
- `frozen/season1-r1.json` — frozen Round-1 playlist (`all-plus-first-reprise`: 4 tracks + a
  reprise of the first, each occurrence has its own `entryId`/`position`).
- `provenance.json`, `source-spec.json`, `LICENSE` (CC0 dedication).

Verify offline:

```bash
python tools/dj-crate/prepare-crate.py --validate-only bench/live-dj/crates/season1-cc0/crate.json
npx tsx tools/dj-crate/verify-round.ts --crate bench/live-dj/crates/season1-cc0/crate.json --frozen bench/live-dj/crates/season1-cc0/frozen/season1-r1.json
```

Rebuild bit-for-bit deterministically (createdAt is fixed in the spec). Re-running `--demo` into
this directory **overwrites the directory contents**, so restore this README and LICENSE if you
rebuild in place:

```bash
python tools/dj-crate/prepare-crate.py --demo --out bench/live-dj/crates/season1-cc0
npx tsx tools/dj-crate/freeze-round.ts --crate bench/live-dj/crates/season1-cc0/crate.json --out bench/live-dj/crates/season1-cc0/frozen/season1-r1.json --round r1-perfect-set --task championship-r1-perfect-set --playlist all-plus-first-reprise
```

Expected seals (with the fallback build and this spec): crate `manifestSha256`
`7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507`; frozen Round-1
`d4f1bfa6f95ac0bd6cff56884de721ee8f0e29943e0a0142b17e30399e81e85b`. If Demucs is installed and
picked by `--stem-engine auto`, the stems and therefore the hashes change; re-freeze the round.
No local paths, credentials or user data are stored in this crate.
