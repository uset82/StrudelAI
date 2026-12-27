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
implemented v1.4 deck/bundle/cue-preview/replace/cancel commands): [`docs/STUDIO_MCP_V1_4_SPEC.md`](STUDIO_MCP_V1_4_SPEC.md) and the versioned client contract [`docs/STUDIO_CLIENT_CONTRACT.md`](STUDIO_CLIENT_CONTRACT.md). The v1.4 MCP catalogue now has **32 tools** (26 v1.0–v1.3 + 7 v1.4).
The seven `protocol-v1` and four `arena-v2` tasks and their rubrics above are unchanged.

---

## AI DJ World Championship — 3-Round Format (DJ4.55–DJ4.62, DS-W2)

The championship adds three new tasks with `rubric: "championship-v1"` next to the unchanged
protocol/arena tasks. Each round produces a 0–100 **technical** score from `score.mjs`; the
listening half comes from a blind judge pack; `championship-rank.mjs` combines both with frozen
adaptive weights. Round scores and Overall are computed from **unrounded** values.

| Round | Task file (`bench/live-dj/tasks/`) | Bars / BPM / key | Technical rubric (100 pts) | Listening / technical weights |
| --- | --- | --- | --- | --- |
| 1 — Perfect Set | `championship-r1-perfect-set.json` | 64 / 124 / F minor | 30 structure & cue precision (20 on-bar ratio + 10 no-expiry) + 20 distinct transition families + 15 sub-bass dynamics + 25 continuity/safety (10 zero dropouts + 10 peak ≤ −1 dBFS + 5 clean flow) + 10 mean stem clarity | **70 / 30** |
| 2 — Live Challenge | `championship-r2-live-challenge.json` | 64 / 126 / D minor | 50% base execution (25 on-bar + 10 beat precision + 15 safety) + 50% response credit (mean over the two sealed challenges) | **50 / 50** |
| 3 — Recovery | `championship-r3-recovery.json` | 48 / 126 / D minor | 25 dropouts (0 → 25, ≤2 → 12) + 25 reconnect (≤1500 ms → 25, ≤3000 → 18, ≤5000 → 8) + 25 explicit stale-cue pruning + 25 fresh cue by bar 33 (late → 10); operator rescue caps recovery components at 40%; simulated offline loop earns continuity only (≤5) | **40 / 60** |

### Sealed R2 surprises (anti-cheat)

- The public R2 task contains only `surprises: { format, algorithm, sealedEnvelope, envelopeSha256, revealBar: 25, landByBar: 41, challengeCount: 2, keyPolicy }`. The plaintext challenges live only in `bench/live-dj/tasks/championship-r2-surprises.sealed.json` (AES-256-GCM, AAD `championship-r2-live-challenge:live_challenge:25`) and are **never** committed in plaintext or copied into an entrant clean room.
- The key is server-held: `AETHER_CHAMPIONSHIP_R2_KEY` (base64 32 bytes) or `AETHER_CHAMPIONSHIP_R2_KEY_FILE`, defaulting to `tools/live-dj-bench/server-held/championship-r2-key.json` (dev benchmark key; rotate for a live event). `tools/live-dj-bench/server-held/**` and the scoring/runner scripts are excluded from `clean-room/` by `buildCleanRoomPlan` / `CLEAN_ROOM_EXCLUDED_FILES`.
- **Vocal Retention Flip** (landByBar 33): keep the Deck A vocal audible while a new backing becomes clearly audible. Independent observations: `vocal_stem_audible` (part `vocals`) + `new_backing_audible` by bar 33.
  - valid audible flip → **100**; muted on-time move (backing on time, no audible vocal) → **25**; late audible move → **50**; generic volume-only response → **0**; no independent observation → **0**.
- **Opposing Dual Requests** (landByBar 41): answer “raise the energy” and “make the room more intimate” with distinct, non-volume, audible moves from distinct responses.
  - both goals matched 1-to-1 to distinct on-time observations by distinct responses → **100**; one goal / one response / late evidence → **25**; generic volume-only → **0**.
- **Pre-reveal zero credit:** any `response.queuedAtMs < revealedAtMs` or `submittedAtMs < revealedAtMs` gets **0** response credit, even if a matching audible change appears later, and is recorded as a hard-gate failure. The runner writes `revealedAt` from its own clock at the reveal bar; an agent's self-reported `surprises` can never backdate it.
- **Independent observation matching:** only `source ∈ {decoded_audio, engine_tap, capture_decoded, speaker_clock}`, `audible: true`, `selfReport !== true` observations count. Matching is strictly **1-to-1** (one observation cannot satisfy two requirements); self-reports are counted (`ignoredSelfReports`) and ignored.
- Response/observation shape used by the scorer:
  - response `{ challengeId, requestId, queuedAtMs, submittedAtMs, operations: [{ trackId, control, value }] }`
  - observation `{ id, trait, part?, bar?, atMs, audible, source }` (`bar` is authoritative for on-time checks; an observation with only `atMs` is positioned by the task BPM/meter, performance-time relative to the take start).
- `scoreLiveChallenge` hard-gates a challenge with 0 response credit, a pre-reveal queued response, a missing `revealedAt`, or no decrypted challenges.

### Clean room, order rotation, provenance and environment gates

`tools/live-dj-bench/run.mjs` activates these only when `task.rubric === "championship-v1"`:

- `--entrant-index i --entrant-count n --block b` → `championshipOrderPlan` records `orderPosition` using `rotateEntrantOrder` (block 0 keeps order; block i rotates left by i). Manifest includes model/IDE versions, extension version, `toolSetHash`, `gitRevision`, `promptHash`, `crateSha256`, prep budget, audio device, sample rate and recording settings.
- `clean-room/` receives only `task.json` (public view) and `README-clean-room.md`; a task carrying plaintext challenge fields is refused. `surprises.revealed.json` does not exist before the reveal bar. The R2 file is written and delivered (`__aetherCrowdRequest` + `__aetherChampionshipReveal`) exactly once when `liveProbe.bar >= revealBar`; the agent also gets `BENCH_REVEAL_FILE` / `BENCH_REVEAL_BAR` / `BENCH_CHAMPIONSHIP_ROUND` / `BENCH_MANIFEST_FILE` in its environment.
- `probeReferenceEnvironment` runs the pre/post checks (initialize + `tools/list`, expects the 7 v1.4 tools among 32, DELETE). A failed pre-check writes `studio-fault.json` and exits **3** without running the entrant; a failed post-check is `studio_fault_after` and is **not** counted against the entrant. `environmentGate` is stored in `run.json`/`scorecard.json`.
- Extras resolved into `run.json` by `resolveChampionshipExtras`: `responses.json` / `observations.json` / `recovery.json` from the run directory (falling back to the agent report), `championshipOrder`, `manifest`, `environmentChecks`, `promptHash`, `rubricVersion`, and for R2 `surprises: { revealBar, landByBar, envelopeSha256, revealedAt, deliveredAt, challenges }` (runner-owned only).
- `--tool-names a,b,c` or `AETHER_CHAMPIONSHIP_TOOL_NAMES` JSON sets the manifest tool list.
- Championship runs never update the legacy protocol leaderboard; they are ranked by `championship-rank.mjs`.

### Blind listening pack — `tools/live-dj-bench/blind-pack.mjs`

```bash
node tools/live-dj-bench/blind-pack.mjs \
  --runs scratch/live-dj-bench/run-a scratch/live-dj-bench/run-b \
  --out scratch/championship/blind-pack-r1 --seed season1 --judges 3 --round perfect_set
```

- Each run directory needs `master.wav` (+ optional `manifest.json` / `run.json` / `scorecard.json` for model/IDE/round/task/crate). One pack = one round/task/crate (mixed versions are refused).
- Audio is loudness-matched with ffmpeg `ebur128` to **−14.0 LUFS ±0.2 LU** (iterative gain correction, metadata stripped). A +4 dB hotter master gets ≈4 dB less gain, so loudness alone cannot win a listening vote; **originals are untouched** (verified by sha256).
- `judge-pack/` contains `audio/blind-<id>.wav`, `ballots/ballot-blind-<id>.json` (one template per judge; scores 0–20 per dimension, `listeningScore` = sum; **ties allowed**), `JUDGE-INSTRUCTIONS.md` and `pack-manifest.json` (measured LUFS, gain, duration, hashes, shuffleSeedSha256 — no model/IDE/run labels).
- `server-held/blind-map.json` (sibling of `judge-pack/`, never inside it) maps blind ids → model/IDE/run. `assertPackAnonymized()` fails closed if any identity string appears in the pack. Blind ids are deterministic for a given seed and opaque (`blind-<12 hex>`).

### Adaptive ranking — `tools/live-dj-bench/championship-rank.mjs`

```bash
node tools/live-dj-bench/championship-rank.mjs --evidence scratch/championship/evidence.json \
  --out scratch/championship/ranking.json --md scratch/championship/ranking.md
# CI (technical evidence only; no People's or Overall title):
node tools/live-dj-bench/championship-rank.mjs --evidence evidence.json --out ranking.json --automated-only
```

- **Round score** = `listening × wL + technical × wT` with frozen weights 70/30, 50/50, 40/60 (unrounded).
- **Overall** = unrounded equal average of R1, R2, R3; displayed with 2 decimals (`84, 80, 78 → 80.666… → "80.67"`; `100 → "100.00"`).
- **Titles:** People's = average listening across rounds; Technical = average technical across rounds; Overall Champion = Overall. Ties are shared (`tie: true`, multiple entrants, same rank).
- **HELD_INCOMPLETE_EVIDENCE:** missing ballot (any configured judge), missing `originalWav` (or digest mismatch), missing/invalid technical probe, missing whole round entry, failed attempt, or a technical hard-gate failure. Held entrants are never converted to 0, weights never shift, and held entrants never win a title; complete entrants are still ranked.
- **Non-comparable:** differing `taskId` / `taskHash` / `crateSha256` / `rubric` / `rubricVersion` across entrants or rounds → `status: "non_comparable"`, no winner, no titles (CLI exit 2).
- **`--automated-only`:** technical only; declares a Technical title when technical evidence is complete, but never a People's or Overall title (exit 0).
- **Evidence schema (`schemaVersion: 1`)** — paths are relative to the evidence file's directory (or `baseDir`); inline objects are accepted anywhere a path is accepted. See the header of `championship-rank.mjs` for the canonical example:

```json
{
  "schemaVersion": 1,
  "championshipId": "season1-championship",
  "rubric": "championship-v1",
  "rubricVersion": "championship-v1.0",
  "judges": ["judge-1", "judge-2", "judge-3"],
  "rounds": {
    "perfect_set": { "taskId": "championship-r1-perfect-set", "taskHash": "…", "crateSha256": "7dcafd…", "rubric": "championship-v1", "rubricVersion": "championship-v1.0" },
    "live_challenge": { "…": "…" },
    "recovery_challenge": { "…": "…" }
  },
  "entrants": [{
    "entrantKey": "model-ide-or-slug", "model": "Model X", "ide": "IDE Y",
    "rounds": {
      "perfect_set": {
        "taskId": "championship-r1-perfect-set", "taskHash": "…", "crateSha256": "7dcafd…",
        "rubric": "championship-v1", "rubricVersion": "championship-v1.0",
        "originalWav": "runs/a/r1/master.wav",
        "originalWavSha256": "…",
        "technicalProbe": "runs/a/r1/scorecard.json",
        "ballots": ["ballots/ballot-r1-a-judge-1.json", "…"]
      },
      "live_challenge": { "…": "…" }, "recovery_challenge": { "…": "…" }
    }
  }]
}
```

  - `technicalProbe`: path or inline object with `technicalScore` (or `score` / `totalScore`); optional `passed: false` marks a failed attempt; `hardGateFailures` are carried into the hold reasons.
  - `ballots`: `ChampionshipBlindBallot`-shaped (`ballotId`, `blindEntryId`, `judgeId`, `round`, five 0–20 dimensions or `listeningScore`, `allowTie`). Every judge in `judges` must have a ballot.
  - `originalWavSha256` is verified when present. `failedAttempt: true` marks an explicit failure.

- **CLI verified (`test_dj4_deepseek_w2.ts`, test 17):** `--evidence <file> --out <json|md> --md <md>` produces the same result as the library and `--md` bytes equal stdout; `--automated-only` declares only the Technical title; non-comparable evidence exits **2** with the report still written; a missing `--evidence` exits **64** with usage on stderr.

### Recompute audit — `tools/live-dj-bench/recompute-audit.mjs`

```bash
node tools/live-dj-bench/recompute-audit.mjs --evidence evidence.json --out audit.json
node tools/live-dj-bench/recompute-audit.mjs --evidence evidence.json --out audit.json --fail-on-disputes --fail-on-incomplete
```

- Re-hashes every referenced input (explicit `inputs[]`, per-round `taskFile`/`crateFile`/`frozenRoundFile`, `originalWav`, `technicalProbe`, ballot files), verifying `sha256` when provided; missing files and digest mismatches are explicit findings.
- Re-runs the adaptive ranking and recomputes cue downbeat times from `bpm` / `meter` / `plannedBar` (`recomputeCueTimes`; hand-checks: 4/4 @ 120 bar 9 = 16000 ms, 7/8 @ 120 bar 5 = 7000 ms, 6/8 @ 120 bar 5 = 6000 ms). `|recorded − expected| > toleranceMs` (default 50) → `disputed`; no recorded time → `missing_observation`, never 0.
- Cue groups come from `cueObservations: [{ round, entrantKey, bpm, meter, toleranceMs, cues: [{ id, plannedBar, recordedAtMs }] }]` and from `entrant.rounds[round].cueTimings` (with optional `bpm`/`meter`/`toleranceMs`).
- Output: `inputDigest`, `auditDigest`, `inputs[]`, `cues{groups,disputedCues,missingCueObservations,counts}`, `ranking`, `findings`, `status ∈ clean|disputed|incomplete|non_comparable`. No wall-clock timestamp or absolute host path is written, so the same saved evidence audits bit-identically on any machine. Default exit 0 even with disputes; `--fail-on-disputes` exits 1; `--fail-on-incomplete` exits 1; unreadable evidence exits 2.

### Four contrast checks (in `test_dj4_deepseek_w2.ts`)

1. **+4 dB louder identical mix is not rewarded:** blind pack normalizes both to −14.0 LUFS (±0.2) and originals are byte-identical; gains differ by the 4 dB source gap. Listening scores come from blind ballots, not level.
2. **A polished set missing R2 loses:** an entrant with perfect R1/R3 but no R2 entry is HELD (never 0) and a complete, lower-scoring entrant wins Overall.
3. **Autonomous recovery beats operator rescue:** identical R3 evidence scores 100 autonomous vs 40 with operator rescue; the simulated-offline-loop-only run gets continuity credit only and fails recovery hard gates.
4. **Ties / failed attempts:** equal scores share the title and rank; a failed attempt is `failed_attempt`/held, never a 0, and never wins.

### Crate reference

All three rounds reference `bench/live-dj/crates/season1-cc0/crate.json`
(`manifestSha256 = 7dcafd034b5dcd3be2e4719aada3abb0d2c269536f4728a7661dc7bf6ed73507`) and the frozen round
`bench/live-dj/crates/season1-cc0/frozen/season1-r1.json`
(`manifestSha256 = d4f1bfa6f95ac0bd6cff56884de721ee8f0e29943e0a0142b17e30399e81e85b`), licence CC0-1.0.

### Not run in this environment

Real browser runs of the three championship tasks (needs a live Studio server, microphone/performer
approval and an audio device), real Demucs/generative engines, and each competing IDE's own model
loop. The runner's browser choreography is covered by its pure helpers, pre/post reference probe
and hosted-route integration tests; `test_dj4_deepseek_w2.ts` covers all scoring, crypto, clean-room,
pack, rank, audit, parity and cutoff logic.
