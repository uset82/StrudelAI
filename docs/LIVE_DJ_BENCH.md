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

## Scoring Rubric (100 points + Hard Gates)

| Dimension | Weight | Metric |
|---|---|---|
| Cue accuracy | 35 pts | Fraction of planned cues applied on exact `plannedBar === actualBar` |
| Timing & clock discipline | 20 pts | Zero silent expirations, mean `lateMs`, late-query warnings within budget |
| Musical & key adherence | 15 pts | Fraction of pitched notes in confirmed ledger edits that stay inside the task's key/scale |
| Audio safety & loudness | 15 pts | Master peak `<= -1.0 dBFS`, finite RMS/LUFS (via `look_at_audio.py --metrics-only --json` when audio is captured), 0 dropouts |
| Pairing & flow efficiency | 15 pts | One pairing approval, low human intervention count, fast arming latency |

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
```

## Scorecard Schema (`scorecard.json`)

Each run writes `scorecard.json` and `scorecard.md` to `--out-dir` (default `scratch/live-dj-bench/<taskId>-<timestamp>/`) with:
- `schemaVersion: 1`, `taskId`, `mode`, `target`, `agent`, `model`, `ide`, `startedAt`, `finishedAt`
- `passed`, `totalScore` (`0–100`), `breakdown` (`cueAccuracy`, `timing`, `keyAdherence`, `audioSafety`, `efficiency`)
- `metrics` (`plannedCues`, `appliedOnBar`, `slips`, `expirations`, `maxLateMs`, `meanLateMs`, `lateQueriesTotal`, `inKeyRatio`, `peakDbfs`, `rmsDbfs`, `integratedLufs`, `dropouts`, `maxOffBeatMs`, `quietestPart`, `hiddenVerified`, `stopAiKeptPlaying`, `postRevokeBlocked`, `interventions`, `pairLatencyMs`)
- `hardGateFailures: string[]`
