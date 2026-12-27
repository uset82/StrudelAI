# `tools/dj-crate` — offline crate compiler & pre-show adapter (DJ4.23–DJ4.26)

This folder turns **permissioned, musician-owned audio** (or the built-in CC0 demo loops) into a
verified crate: a `crate.json` manifest with SHA-256 checksums, beatgrids, first downbeats,
musical/Camelot keys, EBU R128 loudness and downbeat-aligned 4-stem WAVs
(`drums`, `bass`, `vocals`, `other`). It also defines the **pre-show** synthesis hooks that are
strictly disabled during timed live benchmark runs. See
[`docs/design/dj-crate-open-source-audit.md`](../../docs/design/dj-crate-open-source-audit.md)
for the open-source audit behind these choices.

## Requirements

- Python 3.10+ with `numpy`, `scipy`, `soundfile`, `librosa` (the repo's environment already has them).
- **Optional:** `demucs` installed locally (`htdemucs`). The compiler never downloads weights or
  fetches anything from the network. Without Demucs it uses the deterministic STFT
  frequency-crossover fallback and tags every stem `synthetic-crossover-fallback-v1`.
- No Node dependencies beyond the repo (`npx tsx` for the freeze/verify helpers).

## 1. Compile the Season-1 CC0 crate

```bash
python tools/dj-crate/prepare-crate.py --demo --out bench/live-dj/crates/season1-cc0
```

- Deterministic synthesis (`tools/dj-crate/demo-spec` is embedded; a copy is written to
  `source-spec.json`), dedicated to the public domain under **CC0-1.0**.
- 4 loops × 4 bars at 44.1 kHz stereo 16-bit PCM (~28 MB including stems and sources).
- The generator's ground-truth stems are discarded; the compiler analyses and re-separates the
  summed source exactly like any musician-supplied track, so the fallback/validator path is real.
- Runs offline and writes no absolute paths into the crate.

Try Demucs if it is installed:

```bash
python tools/dj-crate/prepare-crate.py --demo --out scratch/season1-demucs --stem-engine demucs
# or let auto pick it, and accept the tagged fallback if Demucs is absent:
python tools/dj-crate/prepare-crate.py --spec my-crate.json --out scratch/my-crate --stem-engine auto --allow-fallback
```

## 2. Compile a musician-shared crate

```jsonc
{
  "crateId": "my-crate",
  "title": "My Crate",
  "license": { "id": "CC-BY-4.0", "name": "Creative Commons Attribution 4.0" },
  "baseDir": ".",
  "tracks": [
    {
      "sourceWav": "path/to/source.wav",
      "title": "Track",
      "artist": "Artist",
      "declaredBpm": 124,                       // optional; disambiguates half/double tempo
      "license": { "id": "CC-BY-4.0", "name": "..." },
      "permission": { "musicianShared": true }, // required for non-demo crates
      "overrides": {
        "bpm": 124, "downbeatMs": 0,
        "key": { "root": "A", "mode": "minor", "camelot": "8A" },
        "loudnessLufs": -14.0
      },
      "cues": [{ "id": "intro", "bar": 1, "label": "Intro" }],
      "provenance": { "origin": "musician-shared", "timedRunEligible": true }
    }
  ]
}
```

```bash
python tools/dj-crate/prepare-crate.py --spec my-crate.json --out scratch/my-crate
```

**What is checked**

- **Decode integrity:** RIFF/WAVE header, supported format/rate/channels, frames match header,
  finite samples, 1–900 s, peak ≥ −60 dBFS. Truncated/corrupt files fail with `decode_error`.
- **First downbeat:** low-band (kick/bass) energy at beat phases (mod 4) from `librosa` beat tracking,
  then refined to the rising edge. Confidence = best phase / second-best phase; must be ≥ 1.08 unless
  `overrides.downbeatMs` is supplied (`downbeatMethod: "manual-override"`).
- **Half/double tempo:** candidates `{t/2, t, 2t}` from onset autocorrelation; resolved nearest the
  declared BPM (snapped within 2 %) or an 80–160 octave prior; manual override wins.
- **Key:** Krumhansl–Schmuckler over harmonic STFT chroma → Camelot; `overrides.key` records a
  manual override and the detected key is kept in the validation report for audit.
- **Loudness:** ITU-R BS.1770-4 / EBU R128 integrated loudness (K-weighting at 48 kHz, 400 ms blocks,
  −70 LUFS absolute gate, −10 LU relative gate). Matches `ffmpeg ebur128` within ~0.01 LU on the
  demo crate (verified: −17.505 LUFS vs ffmpeg −17.5 LUFS).
- **4 stems:** Demucs `htdemucs` (real) or fallback. Stems start at the verified downbeat; `other`
  carries the residual so the stems always sum to the downbeat-trimmed source.

**Stem validation** (written into `validation-report.json`; any failed check aborts the build):

| Check | Fallback threshold | Demucs threshold |
| --- | --- | --- |
| Downbeat alignment | cross-correlation lag ≤ 2 ms for every stem | ≤ 2 ms |
| Phase sum | residual RMS ≤ −55 dBFS **and** sum correlation ≥ 0.9995 | residual ≤ −30 dBFS, sum corr ≥ 0.985 |
| Cross-stem leakage | max pairwise correlation ≤ 0.80; bass ≥ 50 % of energy below 150 Hz | ≤ 0.85 |
| LUFS balance | \|source − sum\| ≤ 0.5 LU; every stem > −48 LUFS | ≤ 1.0 LU |
| Residual preservation | ≥ 99.9 % source energy retained | ≥ 97 % |

The demo crate with the fallback reports residual RMS ≈ −240 dBFS (exact phase sum), sum
correlation 1.0, 0 ms alignment lag, LUFS delta 0.0 and max pairwise correlation 0.52–0.56.

## 3. Validate an existing crate

```bash
python tools/dj-crate/prepare-crate.py --validate-only bench/live-dj/crates/season1-cc0/crate.json
```

Re-reads every file, compares checksums/bytes with `crate.json`, re-decodes, re-runs stem validation
using the engine tag stored on each stem, and re-checks the source loudness. Exits 2 on any drift.
Used by tests for corrupt media, modified checksums and Demucs-style exports.

## 4. Freeze and verify a round (immutable, zero substitution)

```bash
npx tsx tools/dj-crate/freeze-round.ts \
  --crate bench/live-dj/crates/season1-cc0/crate.json \
  --out bench/live-dj/crates/season1-cc0/frozen/season1-r1.json \
  --round r1-perfect-set --task championship-r1-perfect-set --playlist all-plus-first-reprise

npx tsx tools/dj-crate/verify-round.ts \
  --crate bench/live-dj/crates/season1-cc0/crate.json \
  --frozen bench/live-dj/crates/season1-cc0/frozen/season1-r1.json
```

The frozen manifest (`src/lib/dj/crateManifest.ts` → `freezeRoundManifest`) records the crate
manifest SHA-256, every asset checksum/byte count, playlist order **including repeated entries**
(each occurrence has its own `entryId` and `position`), cue points, beatgrids, BPM, key/Camelot,
EBU R128 loudness, `analysisVersion`, and `timedRunEligible`. `verify-round.ts` recomputes hashes
from disk and refuses on any missing/changed asset, edited manifest, reordered playlist or
`analysisVersion` change. **Nothing is fetched or substituted** (unlike spotDL `sync`).

## 5. Pre-show synthesis adapter (never during a timed run)

```bash
python tools/dj-crate/synth-crate-adapter.py --list-engines
python tools/dj-crate/synth-crate-adapter.py --engine audiocraft --prompt "warm pad loop" --bpm 124 --bars 4 --out scratch/preshow --dry-run
python tools/dj-crate/synth-crate-adapter.py --engine audiocraft --import-wav loop.wav --title "Night Pad" --prompt "..." --out scratch/preshow
```

Supported engines: `audiocraft` (code MIT, weights CC-BY-NC-4.0), `ace-step` (code Apache-2.0,
weights MIT per HF card), `stable-audio-tools` (code MIT, weights Stability AI Community License),
`yue` (code Apache-2.0, YuE2 weights CC-BY-NC-4.0 + creator permission; YuE-v1 weights Apache-2.0).

**Hard live guard:** `--live`, or env `AETHER_LIVE_BENCH=1` / `AETHER_TIMED_RUN=1`, is refused
(exit 4) for every mode including `--dry-run` and `--import-wav`. Imported/generated loops get
`timedRunEligible: false`; `freezeRoundManifest(..., purpose: "ranked")` and
`verifyRankedSessionStart` refuse them (`asset_not_timed_run_eligible`). Generated loops are
pre-show material only. No hook downloads weights or accepts a licence; `--generate` runs only when
the operator already installed the engine (Python API hooks for AudioCraft / Stable Audio Tools;
operator command templates `DJ4_PRESHOW_CMD_ACE_STEP` / `DJ4_PRESHOW_CMD_YUE` for ACE-Step / YuE).

## Files written by `--demo`

```
bench/live-dj/crates/season1-cc0/
  crate.json                  # CrateManifest (schemaVersion 1)
  source-spec.json            # deterministic spec used for the build
  provenance.json             # engine, library versions, Demucs availability, licence note
  validation-report.json      # per-track checks, metrics, stages, job diagnostics
  frozen/season1-r1.json      # frozen round manifest (created by freeze-round.ts)
  audio/<slug>/source.wav     # 44.1 kHz stereo 16-bit PCM
  audio/<slug>/stems/{drums,bass,vocals,other}.wav  # downbeat-aligned
```

> Note: the repository `.gitignore` ignores `*.wav` globally. The Season-1 crate's WAVs are
> force-added with `git add -f` so the verified CC0 assets travel with the manifest and tests.
