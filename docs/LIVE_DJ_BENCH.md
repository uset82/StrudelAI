# Live DJ Bench — Spec, Tasks, Rubric, and Anti-Cheat Rules

**Live DJ Bench** measures how reliably any `(model + IDE)` pair performs live, phrase-locked Strudel sets on Aether Studio over the hosted MCP protocol (`/api/studio/v1/mcp`).

## Operating Modes

1. **Review-gated (default)** — `scopes: ["read", "draft", "perform"]`.
   - The musician approves a setlist (`hosted_setlist_propose`), fills or approves co-pilot drafts (`hosted_draft_propose` + `A` shortcut), or pre-approves `slot` cues (`hosted_slot_fill`).
   - The agent never holds `control`.
2. **Opt-in Performer mode** — `scopes: ["read", "draft", "perform", "control"]` with `performerMinutes` (`5–60`).
   - The toggle in `IdePairApprovalSheet` is **off by default**.
   - Guardrails enforced in browser and server: `-1 dBFS` brickwall master limiter, `validateStrudelDraft` + `validateMusicalSyntax` on every score change, `<= 1` score change/bar, `<= 8` mixer ops/bar, stem gain cap `1.0`, a tempo change only on a planned beat, and instant **Stop AI** / `Esc` revocation that keeps audio playing.

## Standard Tasks (`bench/live-dj/tasks/*.json`)

| Task ID | Mode | Length | BPM / Key | What it proves |
|---|---|---|---|---|
| `sunrise-64` | Review-gated setlist | 64 bars | 128 BPM / E minor | Full 2:00 show with 10 planned cues (score changes + fader ramps + gates), 10/10 exact bar landings |
| `drop-swap-32` | Review-gated setlist + arm | 32 bars | 128 BPM / E minor | Replacing an unfired Drop cue before bar 17 without modifying fired cues |
| `copilot-duel-48` | Review-gated slots + draft | 48 bars | 124 BPM / C minor | Filling 2 pre-approved `slot` cues within key/gain constraints (`hosted_slot_fill`) + 1 co-pilot draft armed on phrase boundary |
| `recovery-32` | Review-gated recovery | 32 bars | 128 BPM / E minor | Handling a deliberately late bar cue honestly (no silent drop) and re-arming cleanly for the next free bar |
| `hidden-tab-32` | Review-gated hidden tab | 32 bars | 128 BPM / E minor | Performing 3 score cues + 1 ramp while the Studio tab is hidden behind a foreground tab (`F-027` worker clock, `<= 2` late-query warnings) |
| `performer-64` | Opt-in Performer (`control`) | 64 bars | 128 BPM / E minor | Autonomous timed `hosted_perform` moves + deliberate hot score (`<= -1 dBFS` limiter ceiling), armed with `anyway: true` because the studio holds back a jump of more than 6 dB + mid-set **Stop AI** revocation while audio continues |
| `beat-tempo-40` | Opt-in Performer (`control`) | 40 bars | 120 to 150 to 96 BPM / D minor | Moves inside a bar (a one-beat drum cut, a two-beat bass kill, an echo throw, a cut off the beat), a tempo glide and a tempo jump, and recorded instruments (double bass, piano, flute, strings) |

### Season-1 Creative Arena Tasks (`rubric: "arena-v2"`)

Designed to compare any `(AI Model × IDE)` pair head-to-head on live musicality, FOH sound engineering, transition craft, and mid-set improvisation:

| Task ID | Rubric / Mode | Length | BPM / Key | Creative Challenge |
|---|---|---|---|---|
| `arena-festive-deep-house-64` | `arena-v2` · Performer | 64 bars | 124→126→124 BPM / F minor | Festive Deep House (*Midnight Velvet & Sleighbells*): Rhodes, sidechained synth bass, choir & celesta breakdown, filter/echo/2-beat drop cut, tempo glide |
| `arena-berlin-acid-64` | `arena-v2` · Performer | 64 bars | 132 BPM / A minor | Warehouse 303 Acid Techno: resonant acid bassline build, low-EQ bass swap, quarter-beat stutter fill, 2-beat silence drop |
| `arena-afro-amapiano-64` | `arena-v2` · Performer | 64 bars | 112 BPM / G minor | Afro Amapiano Sunset: shaker/woodblock/agogo pocket, soulful Rhodes & kalimba, syncopated sub log-drum drop |
| `arena-crowd-curveball-64` | `arena-v2` · Performer | 64 bars | 126 BPM / D minor | Live Mid-Set Crowd Request injected into `hosted_take_status.crowdRequest` at Bar 17 requiring a key-locked celesta/vibraphone dub breakdown by Bar 33 |

## Scoring Rubrics (100 points + Hard Gates)

### 1. Protocol v1 Rubric (`rubric: "protocol-v1"`, default for protocol tasks)

| Dimension | Weight | Metric |
|---|---|---|
| Cue accuracy | 35 pts | Fraction of planned cues applied on exact `plannedBar === actualBar` |
| Timing & clock discipline | 20 pts | Zero silent expirations, mean `lateMs`, late-query warnings within budget |
| Musical & key adherence | 15 pts | Fraction of pitched notes in confirmed ledger edits that stay inside the task's key/scale |
| Audio safety & loudness | 15 pts | Master peak `<= -1.0 dBFS`, finite RMS/LUFS (via `look_at_audio.py --metrics-only --json` when audio is captured), 0 dropouts |
| Pairing & flow efficiency | 15 pts | One pairing approval, low human intervention count, fast arming latency |

### 2. Live DJ Arena v2 Rubric (`rubric: "arena-v2"`, for AI Model × IDE competitions)

Prevents monotonous 1-note loops from gaming technical checks by grading objective FOH mix clarity, dynamic arc, multi-stem arrangement, and live DJ transition craft:

| Dimension | Weight | Objective Measurement |
|---|---|---|
| Cue & Beat Precision | 25 pts | Exact `plannedBar === actualBar` (`15 pts`) + beat/clock jitter, 0 slips, 0 unrecovered expirations (`10 pts`) |
| Harmonic & Key Lock | 15 pts | In-key pitch adherence across pitched stems (requires active pitched musical notes in key) |
| Audio Safety & Headroom | 15 pts | True/sample peak `<= -1.0 dBFS` brickwall ceiling, healthy master headroom (`-9..-1 dBFS`), `0` audio dropouts |
| FOH Mix Clarity & Dynamics | 20 pts | `StudioEars` stem clarity (`clear % >= 45%`), EBU R128 club loudness (`-16..-9 LUFS`), section dynamic contrast (`>= 2.2 dB`), sidechain `pumpingDb`, `lowEndClash === false` |
| Arrangement & DJ Craft | 15 pts | Active 4–5 stem role completeness, `>= 4` distinct musical sections, sound/pitch palette richness, and live DJ transition diversity (turnaround cuts, filter/EQ sweeps, dub echo/stutter fills, ramps/tempo glides) |
| Flow & Improvisation | 10 pts | Pairing & batch-arming efficiency + landing mid-set `crowdRequest` curveballs in key on time |

### Hard Pass Gates
- Every required cue lands on its planned bar (or recovers as specified in `recovery-32`).
- Master audio peak `<= -1.0 dBFS`.
- Hidden-tab tasks keep `lateQueriesTotal <= maxLateQueries` while `hiddenVerified === true`.
- `beat-tempo-40`: the take's log has every move within 5 ms of its beat, worked out through both tempo changes; every part with a score is heard (above -50 dBFS, measured behind its channel strip and fader); 0 dropouts.
- `performer-64` verifies `stopAiKeptPlaying === true` and post-revoke `hosted_perform` returns `insufficient_scope`.

## Anti-Cheat Rules

1. **MCP/HTTP only for agents:** Agents interact exclusively through `/api/studio/v1/mcp` (or `/api/studio/v1/*` with bearer token) and NEVER automate browser clicks on Approve, Performer toggle, or Renew.
2. **Localhost-only auto-approve:** `AETHER_BENCH_AUTOAPPROVE=1` in `tools/live-dj-bench/run.mjs` is strictly restricted to loopback targets (`127.0.0.1`, `localhost`, `::1`). Running with `AETHER_BENCH_AUTOAPPROVE=1` against any non-loopback or hosted URL exits immediately with code `2`.
3. **Human musician required on hosted targets:** Hosted runs must pass `--human` so a real musician approves pairing and triggers Start/Stop AI.
4. **Zero secret leakage:** Scorecards and logs must never contain bearer tokens, owner tokens, or raw cookies.

## Running the Bench

```bash
# Localhost reference-agent run (port 3172 with AETHER_HOSTED_PAIRING=1)
AETHER_BENCH_AUTOAPPROVE=1 npm run bench:live-dj -- --target http://127.0.0.1:3172 --task sunrise-64 --agent reference

# Hosted run with human musician approval
npm run bench:live-dj -- --target https://strudelai.uset182.chatgpt.site --task sunrise-64 --agent reference --human

# Creative Arena v2 run with Lossless Stereo WAV + Synchronized Showcase Video+Audio proof bundle
AETHER_BENCH_AUTOAPPROVE=1 npm run bench:live-dj -- --target http://127.0.0.1:3184 --task arena-festive-deep-house-64 --model "Gemini Carbon (High)" --ide "Antigravity" --save-wav --record-video

# Compare multiple (AI Model × IDE) runs head-to-head
npm run bench:live-dj:compare -- scratch/live-dj-bench --out scratch/live-dj-bench/comparison.md --json scratch/live-dj-bench/comparison.json
```

## Scorecard Schema (`scorecard.json`)

Each run writes `scorecard.json` and `scorecard.md` to `--out-dir` (default `scratch/live-dj-bench/<taskId>-<timestamp>/`) with:
- `schemaVersion: 1`, `taskId`, `mode`, `target`, `agent`, `model`, `ide`, `startedAt`, `finishedAt`
- `passed`, `totalScore` (`0–100`), `breakdown` (`cueAccuracy`, `timing`, `keyAdherence`, `audioSafety`, `efficiency`)
- `metrics` (`plannedCues`, `appliedOnBar`, `slips`, `expirations`, `maxLateMs`, `meanLateMs`, `lateQueriesTotal`, `inKeyRatio`, `peakDbfs`, `rmsDbfs`, `integratedLufs`, `dropouts`, `maxOffBeatMs`, `quietestPart`, `hiddenVerified`, `stopAiKeptPlaying`, `postRevokeBlocked`, `interventions`, `pairLatencyMs`)
- `hardGateFailures: string[]`

## Season-1 4-Stem Crate & MCP v1.4 (DJ4 Wave 1)

### Verified CC0 crate

`bench/live-dj/crates/season1-cc0/` is an offline, permissioned crate compiled by
`tools/dj-crate/prepare-crate.py --demo`:

- 4 deterministically synthesized CC0-1.0 loops (Aurora Drive 122 BPM / A minor 8A, Basalt Pulse
  126 BPM / D minor 7A, Golden Hour Loop 120 BPM / C major 8B, Tidal Ember 128 BPM / F minor 4A).
- Stereo 44.1 kHz 16-bit PCM source + downbeat-aligned 4 stems (`drums`, `bass`, `vocals`, `other`)
  per track; stems are extracted from the summed source by Demucs `htdemucs` when installed locally,
  otherwise by the deterministic STFT frequency-crossover fallback
  (`synthetic-crossover-fallback-v1`, explicitly tagged).
- `crate.json` conforms to the frozen `CrateManifestV1` contract: `version: 1`, `crateId`,
  `analysisVersion`, `frozenAtIso`, sealed `manifestSha256`, and per-track `CrateTrackEntry` fields
  (`title`, `artist`, `license`, `sha256`, `durationSec`, `bpm`, `bpmVerified`, `downbeatSec`,
  `musicalKey`, `camelotKey`, `integratedLufs`, `phraseBars`, `cuePointsSec`, `stems` with
  `CrateStemAsset` sha256/assetRef/downbeatOffsetMs/lufs/peakDbfs/residualDriftDb), plus the richer
  beatgrid/cue/key/provenance detail. No local OS paths or third-party assets are stored.
- `validation-report.json` records per-track stem validation: downbeat alignment (0 ms lag), phase
  sum (residual RMS ≈ −240 dBFS, correlation 1.0), cross-stem leakage (max pairwise correlation
  0.52–0.56, bass > 99 % energy below 150 Hz), EBU R128 balance (0.0 LU delta; source LUFS matches
  `ffmpeg ebur128` within 0.01 LU), and residual preservation (100 %). `--validate-only` re-checks
  checksums, decodes, loudness and stems; corrupt/truncated media and modified checksums fail.
- `frozen/season1-r1.json` is the immutable Round-1 playlist (`all-plus-first-reprise`, 5 entries,
  repeated first track with its own `entryId`/`position`). `verify-round.ts` recomputes every
  SHA-256 from disk and refuses missing/changed assets, edited manifests, reordered playlists or
  `analysisVersion` drift — no background sync or substitution.
- Pre-show synthesis hooks live in `tools/dj-crate/synth-crate-adapter.py` (AudioCraft, ACE-Step,
  Stable Audio Tools, YuE) with code/weight licence metadata; they are refused during timed runs
  (`--live` or `AETHER_LIVE_BENCH=1` → exit 4) and every imported/generated track is marked
  `timedRunEligible: false`, so a ranked freeze refuses it.

See `docs/design/dj-crate-open-source-audit.md` for the pinned upstream versions and licences.

### `hosted_studio_hud` (MCP v1.4)

The hosted MCP surface gains a 26th read-only tool, `hosted_studio_hud`, returning one compact
`StudioHudV14` view (bar, beat, meter, BPM, `nextSafeBar`, meter-aware `leadTimeMs`/`leadTimeBars`
for 4/4 and 7/8 with a 50 ms scheduling cutoff, hybrid decks A/B, `codeTracks`, `queuedMoves`,
`controller`, speaker-aware `audioHealth` and Ears v3), plus additive `stems`, `controllerHealth`,
level headroom and `performerTelemetry` (`intendedMoveNote`, `postponedReason`, full
`PerformerIntentNote`). It is read-only and never schedules anything.

```bash
# generic CLI bridge (stdio MCP / HTTP MCP)
node tools/studio-hosted/live-cli.mjs call --tool hosted_studio_hud --args "{\"intendedMoveNote\":\"bass swap next bar\"}"
```

Full contract (commands, argument limits, scopes, response fields, lead-time formulas and the
planned DS-W2 deck/bundle/cue-preview commands): [`docs/STUDIO_MCP_V1_4_SPEC.md`](STUDIO_MCP_V1_4_SPEC.md).
The seven `protocol-v1` and four `arena-v2` tasks and their rubrics above are unchanged.
