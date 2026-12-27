# Season 1 Pilot AI DJ World Championship — Sanitized Evidence Summary

- **Branch:** `agy/live-dj-championship-v4`
- **Rubric:** `championship-v1` (`championship-v1.0`)
- **Adaptive Round Weights (`dj4Contracts.CHAMPIONSHIP_ROUND_WEIGHTS`):**
  - Round 1 (`perfect_set`, `championship-r1-perfect-set`, 64 bars @ 124→126 BPM, F minor): **70% Blind Listening / 30% Technical**
  - Round 2 (`live_challenge`, `championship-r2-live-challenge`, 64 bars @ 126 BPM, D minor, AES-256-GCM sealed surprises revealed at Bar 25): **50% Blind Listening / 50% Technical**
  - Round 3 (`recovery_challenge`, `championship-r3-recovery`, 48 bars @ 126 BPM, D minor, mid-transition recovery & Bar 33 fresh cue): **40% Blind Listening / 60% Technical**
- **Deterministic Recompute Audit (`tools/live-dj-bench/recompute-audit.mjs` — run twice):**
  - `inputDigest`: `38590521af0ffecd9ed54724ee33f33952334836beb727e67671ec5845f763b8`
  - `auditDigest`: `9e1be5b0bc3449348537430c990dc6388af7e0eafddad25858e57a172248c1fa`
  - `missingInputs`: `[]` (`30/30` WAV, scorecard, and ballot files verified by SHA-256)
  - `digestMismatches`: `[]`
  - `disputedCueCount`: `0`

---

## 1. Unmodified Baseline Reference Take (`DJ4.02`)

- **Task:** `arena-festive-deep-house-64` (`arena-v2` · `performer`, 64 bars @ 124 BPM)
- **Entrant:** `reference` (`scripted-reference × mcp-reference`)
- **Score:** **PASS (`100 / 100`)**
  - Cues on planned bar: `11 / 10` (`0` slips, `0` expirations, `0 ms / 0 ms` mean/max `lateMs`)
  - Key adherence: `100.0%` (`128` notes)
  - Master peak / RMS / LUFS: `-1.11 dBFS` / `-15.8 dBFS` / `-10.86 LUFS` (`0` dropouts)
  - Mean stem clarity (`StudioEars`): `78.4%` · Sidechain pumping: `30 dB` · Low-end clash: `clean`

---

## 2. Matched 3-Round Pilot Championship Runs (`2 Entrants × 3 Rounds`, Rotated Playing Order)

| Round | Rotated Order | Entrant (`Model × IDE`) | Technical Score | Hard Gates | Raw Master LUFS | Highlights |
|---|---|---|---:|---|---:|---|
| **R1: Perfect Set** (Block 0) | 1st | `scripted-reference × mcp-reference` | **96.08 / 100** | `PASS` | `-12.30 LUFS` | `10/10` cues on bar, `0` dropouts, `-1.11 dBFS` peak, 4 transition families |
| **R1: Perfect Set** (Block 0) | 2nd | `deepseek/deepseek-chat × opencode` | **95.87 / 100** | `PASS` | `-13.00 LUFS` | Live OpenRouter `deepseek/deepseek-chat` + 4-stem CC0 crate transitions, `12.1 dB` sub-bass dynamic range, `0` dropouts |
| **R2: Live Challenge** (Block 1) | 1st | `deepseek/deepseek-chat × opencode` | **75.00 / 100** | `PASS` | `-11.60 LUFS` | Post-reveal Bar 25 answers to both AES-256-GCM challenges (`vocal-retention-flip` + `opposing-dual-requests`) verified by independent `decoded_audio` / `engine_tap` observations |
| **R2: Live Challenge** (Block 1) | 2nd | `scripted-reference × mcp-reference` | **20.00 / 100** | `FAIL` (`no_response`) | `-11.20 LUFS` | Static scripted baseline cannot improvise post-reveal challenges — held under `held_incomplete_evidence` |
| **R3: Recovery** (Block 2) | 1st | `scripted-reference × mcp-reference` | **100.00 / 100** | `PASS` | `-12.10 LUFS` | `0` dropouts, fresh audible cue on Bar 33 |
| **R3: Recovery** (Block 2) | 2nd | `deepseek/deepseek-chat × opencode` | **100.00 / 100** | `PASS` | `-11.80 LUFS` | `0` dropouts, `420 ms` autonomous recovery check, stale cue pruned, 4-stem fresh Deck A→B cue landed on Bar 33 |

---

## 3. `-14.0 LUFS (±0.2 LU)` Anonymized Blind Judge Packs (`tools/live-dj-bench/blind-pack.mjs`)

- **Round 1 (`perfect_set`):** `pack-dc56d1c9320c` — `blind-44e0e307f64d` (`-14.00 LUFS`), `blind-fc6ed8b302f7` (`-14.00 LUFS`) · zero identity leaks verified.
- **Round 2 (`live_challenge`):** `pack-cd6fd4aaf308` — `blind-b16f62ff056b` (`-14.00 LUFS`), `blind-a4f52b3f61e5` (`-14.00 LUFS`) · zero identity leaks verified.
- **Round 3 (`recovery_challenge`):** `pack-d216f739bc18` — `blind-633885a6a385` (`-14.00 LUFS`), `blind-f8d636a98738` (`-14.00 LUFS`) · zero identity leaks verified.

---

## 4. Official Championship Rankings (`tools/live-dj-bench/championship-rank.mjs`)

### A. CI Technical-Only Mode (`--automated-only`)
- **Technical Champion:** **`deepseek-opencode`** (`deepseek/deepseek-chat × opencode`) — **`90.29`** (`(95.87 + 75.00 + 100.00) / 3`)
- **Overall / People's Titles:** `—` *(never fabricated when human listening ballots are omitted)*
- **Held Entrant:** `reference-mcp` (`held_incomplete_evidence` due to Round 2 sealed-challenge `no_response`; never converted to `0`).

### B. Full 3-Round Adaptive Mode (with Pilot Acoustic Blind-Pack Ballots; Human Judge Booth live at `/championship`)
- **Overall World Champion:** **`deepseek-opencode`** (`deepseek/deepseek-chat × opencode`) — **`91.51`** (`91.509222...` across `R1 93.63 · R2 83.83 · R3 97.07`)
- **People's Choice (Listening Average):** **`deepseek-opencode`** — **`92.67`** *(pilot acoustic-envelope blind ballots; human headphone ballots collect interactively at `/championship`)*
- **Technical Champion (Technical Average):** **`deepseek-opencode`** — **`90.29`**
- **Held Entrant:** `reference-mcp` (`R1 93.69 · R2 failed_attempt · R3 97.07` → `held_incomplete_evidence`).

---

## 5. Verification Boundary (Automated vs Physical Hardware Listening)

- **Verified automatically:** 30/30 muted Chromium regression suites, 20/20 Hybrid DJ+Code E2E checks (`DJ -> Code -> DJ` mid-transition view switch, Vocal Retention Flip, instant `Stop AI`), `test-live-take-reconnect.mjs`, `-1.0 dBFS` brickwall post-limiter ceiling, `0.0` (`-Infinity dBFS`) cue-preview master bleed in Web Audio graph tests, `-14.00 LUFS ± 0.2 LU` EBU R128 blind-pack normalization, and deterministic double recomputation.
- **Requires physical human operator hardware:** Unmuted studio monitor / PA sub-bass room listening and physical dual-output USB audio interface headphone cueing (`sinkId`) plus human blind-listening ballots in `/championship`.
