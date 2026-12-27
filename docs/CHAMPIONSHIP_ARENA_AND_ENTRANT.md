# Championship Arena & Multi-Model Clean-Room Entrant (OC-W1 · DJ4.66b)

This document describes the three deliverables shipped by `opencode` for Wave 1 of the Live AI DJ
Championship (`DJ4.66b`):

1. A universal clean-room `MCP v1.4` championship entrant driver (`src/lib/championship/entrantStrategy.ts`
   and the CLI at `tools/championship-entrant/llm-entrant.mjs`).
2. A blind-listening judge booth (`src/lib/championship/ballotBuilder.ts`,
   `src/components/championship/BlindJudgeBooth.tsx`).
3. A 3-round World Championship leaderboard at `/championship`
   (`src/lib/championship/leaderboardModel.ts`,
   `src/components/championship/ChampionshipLeaderboard.tsx`,
   `src/components/championship/ChampionshipArena.module.css`, `src/app/championship/page.tsx`).

---

## 1. Clean-room championship entrant

### 1.1 Transport boundary

Both the TypeScript engine and the CLI driver speak **only** to `/api/studio/v1/mcp` using JSON-RPC
2.0 (`initialize` + `tools/call`). The entrant has zero browser DOM access and never reads hidden
surprise keys or server-only blind mapping directories. The allowlisted tool surface is:

| Action tools (required v1.4) | Connection bootstrap |
| --- | --- |
| `hosted_studio_hud` | `hosted_pair_request` |
| `hosted_crate_browse` | `hosted_pair_redeem` |
| `hosted_cue_preview` | `hosted_take_status` |
| `hosted_deck_perform` | `hosted_command_status` |
| `hosted_bundle_schedule` | `hosted_help` |
| `hosted_cue_replace` | |
| `hosted_cue_cancel` | |
| `hosted_perform` | |
| `hosted_take_wait` | |

Any tool name outside the allowlist throws `CleanRoomViolationError` before a request is made
(`createCleanRoomClient` in `entrantStrategy.ts`, `createTrackedClient` in the CLI). Every call is
timed and recorded (`toolCalls`: tool, `atMs`, `durationMs`, `ok`, `errorCode`, `targetBar`, arg
summary) so the run report is auditable without leaking payload source text.

### 1.2 Strategies

`--strategy adaptive-hybrid | vocal-flip | fault-recovery` (default: `fault-recovery` for the
recovery round, `adaptive-hybrid` otherwise). When no `OPENROUTER_API_KEY` / `OPENAI_API_KEY` is
present (or `--offline` is passed) the run is fully deterministic and never touches the network
beyond the MCP endpoint.

#### Round 1 — `perfect_set`

- **Harmonic / BPM planning** (`planCrateSet`, `buildPerfectSetPlan`): parses Camelot keys (and
  converts named keys such as `F minor` to Camelot), orders the crate into a chain where every
  consecutive pair is within `MAX_HARMONIC_COST = 3` (same key, relative major/minor, fourth/fifth,
  or an energy/mood move) and `MAX_BPM_SHIFT_PERCENT = 6 %`. Tracks that cannot join the harmonic
  cluster are reported as `droppedTracks` instead of forcing an unmusical jump.
- **Zero-leak previews**: every planned candidate is checked with `hosted_cue_preview`
  (`isolated: true`, `masterBleed: false`, `audibleInMaster: false`) before any deck op is
  scheduled. A preview that reports master bleed aborts the round with `preview_leak_detected`
  before touching the master.
- **Phrase-aligned atomic transitions**: transitions land on phrase bars
  (`1 + k * 8`, `phraseAlignedTargetBar`) at or after `hud.nextSafeBar`, using at least four
  distinct transition families across the set (`eq_bass_swap`, `filter_blend`, `dub_echo_out`,
  `loop_roll_build`; strategy variants swap in `spinback` / `hard_cut`). Each transition is a
  single `hosted_bundle_schedule` bundle with deck ops, stem ops and the transition envelope.
- **Sub-bass (`<60 Hz`) clash avoidance**: `buildSubBassSafeTransition` mutes the outgoing deck's
  bass stem and (for `eq_bass_swap` / `hard_cut`) restores the incoming bass at the same bar. For
  the other styles both bass stems stay muted during the blend and a follow-up bundle at
  `targetBar + bars` fades the outgoing deck out and restores the incoming bass. `simulateSubBass`
  / `bundlesHaveSubBassClash` verify that at no bar both decks are simultaneously on air with
  audible bass stems.
- A key-aware peak-lift `hosted_perform` (deterministic Strudel edits generated from the task key,
  no hardcoded song copying) and a `hosted_deck_perform` preload of the next harmonic track
  complete the round.

#### Round 2 — `live_challenge`

- **Strict post-reveal reaction**: before the reveal bar the entrant only runs generic base-set
  moves (an opening groove and a placeholder base cue at the next phrase bar). The reveal is read
  from `hosted_studio_hud.crowdRequest` / `reveal` (or, in the real runner, from
  `BENCH_REVEAL_FILE`) **only when `hud.bar >= revealBar`**. Nothing challenge-related is read,
  planned, queued or submitted before `revealedAtMs`.
- Every response record is stamped with `queuedAtMs >= revealedAtMs` and carries its challenge id,
  matched goals, tool(s), target bar and operation summary.
- **Vocal Retention Flip** (`kind: vocal_retention_flip` or `--strategy vocal-flip`): a single
  atomic `hosted_bundle_schedule` that restores and gains Deck A's `vocals` stem, loads/plays a
  new backing on Deck B, mutes the outgoing bass, restores the incoming bass (sub-bass safe) and
  runs a 4-bar `filter_blend` on the next phrase bar at or before the challenge deadline.
- **Opposing Dual Requests** (`kind: opposing_dual_requests`, or the two-goal default): two
  distinct, non-volume responses — `hosted_cue_replace` replaces the pre-reveal queued base cue
  with a brighter, higher-energy keyed edit set (goal 1), and a `hosted_bundle_schedule` bundle
  applies EQ cuts, filter 0.25, `dub_echo_out` and a sparse room pad for the intimate goal (goal 2).
  Distinct tools, distinct target bars (33 / 41), distinct operations. Volume-only responses are
  never generated (`isNonVolumeCall` must be true for every call).

#### Round 3 — `recovery_challenge`

- **Autonomous detection**: `detectHudFault` watches the HUD for `controller.state ===
  'disconnected_holding'` (classified as `mid_transition_disconnect` while a transition is
  running, else `controller_disconnect`), stale queued cues, and audio-health warnings. Rejected
  or early moves are detected from structured tool errors (`cue_locked`, `early_move_rejected`,
  `earliestSafeBar`, `retryAfterMs`).
- **Autonomous reconnect**: polls `hosted_studio_hud` (300 ms cadence) until the controller is
  healthy again and measures `reconnectMs`; `withinReconnectBudget` compares it with the task's
  3000 ms budget. No operator action is requested or performed.
- **Stale cue pruning**: explicitly cancels the stale cue id (task `recovery.staleCueId`, default
  `r3-stale-cue`) via `hosted_cue_cancel` with a deterministic idempotency key.
- **Fresh audible cue**: schedules a phrase-aligned fresh bundle (keyed code edits, deck ops,
  sub-bass safe stem ops, transition) at or after `targetFreshCueBar` (bar 33). If the server
  rejects it as early/locked, the entrant honours `earliestSafeBar` / `retryAfterMs`, records the
  rejection in `recovery.rejectedMoves`, and retries at the next safe phrase bar.
- `operatorRescueUsed` and `offlineLoopUsed` are always `false`; a simulated offline loop is never
  used as a substitute for recovery.

### 1.3 LLM guidance (OpenRouter / OpenAI-compatible)

The CLI optionally asks an LLM to choose among a small, validated list of candidate decisions
(opening transition style, challenge-answer kind, fresh-cue style):

- Env: `OPENROUTER_API_KEY` (OpenRouter, `OPENROUTER_BASE_URL` override, default
  `https://openrouter.ai/api/v1`) or `OPENAI_API_KEY` (`OPENAI_BASE_URL` override, default
  `https://api.openai.com/v1`). `--model` defaults to `deepseek/deepseek-chat`, `--ide` defaults to
  `opencode` and is sent as the pairing `clientLabel`.
- Request shape: `POST <base>/chat/completions` with `temperature: 0.2`, `max_tokens` (default
  600, `--llm-max-tokens`), and a strict JSON `{ "choice": "..." }` instruction. Choices are
  validated against the offered list; an invalid or unexpected answer falls back to the
  deterministic choice.
- **Strict timeout**: `AbortController` with `--llm-timeout-ms` / `AETHER_LLM_TIMEOUT_MS` (default
  20 s). Timeouts increment `llm.timeouts` and fall back to the deterministic strategy without
  failing the round.
- **Token / cost telemetry**: every response's `usage` (`prompt_tokens`, `completion_tokens`,
  `total_tokens`, and `usage.cost` when present, or optional `OPENROUTER_INPUT_COST_PER_M` /
  `OPENROUTER_OUTPUT_COST_PER_M` estimates) is accumulated into `report.llm` (`calls`,
  `promptTokens`, `completionTokens`, `totalTokens`, `costUsd` or `null` when unknown,
  `modelThinkMs`, `timeouts`, `fallbacks`, `errors`). `--max-cost-usd` stops further calls once a
  known cost reaches the cap.
- API keys are never printed, written to the report or included in error strings; all logs are
  limited to generic error categories.

### 1.4 CLI

```bash
node tools/championship-entrant/llm-entrant.mjs \
  --target http://127.0.0.1:3184 \
  --task bench/live-dj/tasks/championship-r1-perfect-set.json \
  --strategy adaptive-hybrid \
  --model deepseek/deepseek-chat --ide opencode \
  --out scratch/entrant-r1.json

# Deterministic offline (CI-safe, no keys):
node tools/championship-entrant/llm-entrant.mjs --target http://127.0.0.1:3184 \
  --task bench/live-dj/tasks/championship-r2-live-challenge.json --strategy vocal-flip --offline
```

Flags: `--target` (`BENCH_TARGET_URL`), `--task` (`BENCH_TASK_FILE`), `--round`, `--strategy`,
`--model`, `--ide`, `--out` (`BENCH_RESULT_FILE`), `--reveal-file` (`BENCH_REVEAL_FILE`),
`--llm-timeout-ms`, `--llm-max-tokens`, `--max-cost-usd`, `--max-polls`, `--offline`, `--help`.
The JSON report contains the full round report shape plus `agent`, `model`, `ide`, `pairing`,
`llm` and `generatedAt`.

---

## 2. Blind-listening judge booth

### 2.1 Manifest refusal

`validatePackManifest` / `parsePackManifestText` scan the complete manifest recursively
(case-insensitive, hyphen/underscore-insensitive key matching) and **refuse any manifest
containing the spoiler keys `model`, `ide`, `entrantKey` or `blindMap` at any depth** (`findSpoilerKeys`).
Structural checks additionally enforce `schemaVersion`, `packId`, a championship round,
`anonymized !== false`, at least one entry, opaque `blind-<alnum>` ids, `.wav` audio files, and
`measuredLufs` inside `targetLufs ± toleranceLufs` (default `-14.0 ± 0.2` LUFS). A refused manifest
is never adopted: the booth keeps its previous anonymized state and shows a fault banner listing
the spoiler keys or structural errors.

### 2.2 Audio policy (0 cold AudioContexts)

Page load and React rendering never construct an `AudioContext`, `Worker` or
`getUserMedia` request. Playback is created **only inside the explicit Audition click handler**
(`handleAudition`): `new AudioContext()` → `decodeAudioData` → `BufferSource` → destination, and
the context is closed on stop, end or unmount. The Audition key is disabled until a matching
`-14.0 LUFS` WAV file is mapped to the selected blind entry by its opaque `blind-<id>.wav`
filename; unmatched files are listed without guessing.

### 2.3 Scoring & ballot export

The booth renders five `0..20` range controls — `groove`, `musicalDevelopment`, `originality`,
`transitions`, `challengeResponse` — with a live sum `0..100` (`listeningScore`), ties allowed.
`buildBlindBallot` validates all five dimensions and produces a `ChampionshipBlindBallot`:

```json
{
  "ballotId": "ballot-blind-7c1a9e2f4b03-judge-1",
  "blindEntryId": "blind-7c1a9e2f4b03",
  "judgeId": "judge-1",
  "round": "perfect_set",
  "groove": 18,
  "musicalDevelopment": 18,
  "originality": 18,
  "transitions": 18,
  "challengeResponse": 18,
  "listeningScore": 90,
  "allowTie": true
}
```

`exportBallotJson` re-validates the ballot, downloads `<ballotId>.json` on click and displays it in
the export well. The shape is accepted directly by `championship-rank.mjs` (five dimension fields,
`listeningScore` equal to their sum, `judgeId`, `round`, `allowTie`) and its listening score is the
`listeningScore` input of `dj4Contracts.computeAdaptiveRoundScore`. A built-in anonymized
audition state (three opaque entries, no WAV needed) makes the booth usable without a pack.

---

## 3. World Championship leaderboard

`ChampionshipLeaderboard` consumes `championship-rank.mjs` JSON (schemaVersion 1) through
`parseRankingJson` and includes two deterministic built-in fixtures (`SHOWCASE_CHAMPIONSHIP_RANKING`,
`SHOWCASE_NON_COMPARABLE_RANKING`) so the arena renders usefully without a backend.

- **Title cards**: Overall World Champion, People's Champion, Technical Champion. Winners come from
  `titles.overall`, `titles.peoples`, `titles.technical`, including shared titles when the ranker
  reports `tie: true`; an undeclared title (automated-only / incomplete) renders its empty reason.
- **Adaptive weights**: chips show `R1 70/30`, `R2 50/50`, `R3 40/60` and the unrounded worked
  example `84 / 80 / 78 → 80.67`. Per-entrant round cells show the unrounded combined score with
  its listening/technical components (`L 90.0 · T 70.0`); the showcase `deepseek-opencode` entrant
  reproduces `84 / 80 / 78` and `displayOverall: "80.67"`.
- **`HELD_INCOMPLETE_EVIDENCE` banner**: rendered whenever the ranker reports held entrants or an
  entrant is not `ranked`. Lists each entrant and its hold reasons. Held entrants render their
  available components but no overall score (`—`); they are never displayed as zero and never
  appear in a title card.
- **`non_comparable` banner**: when `status === 'non_comparable'` (or `comparison.status`), a fault
  banner lists the comparison problems and all three title cards show `Not declared —
  non-comparable evidence`; no winner is rendered.
- **`(Model × IDE)` latency & token comparison**: each entrant row shows model think ms, tool
  latency ms, total LLM tokens, estimated cost (USD, 4 dp) and LLM call count. Missing values
  render as `—` (never 0). The showcase fixture marks one entrant's cost as unknown and a held
  entrant without telemetry to demonstrate the missing-value display.
- **Loading**: `Load ranking JSON` accepts real `championship-rank.mjs` output and refuses
  malformed JSON with a visible error.

---

## 4. Hardware aesthetic & design rules

- The page root publishes `growThemeVars()` from `src/lib/studio/growThemeTokens.ts` as `--grow-*`
  custom properties on `<main data-championship-arena>`; every component and the CSS module draws
  only from those tokens (forest-olive anodized surfaces, CNC brass for the export commit key and
  active underline, chlorophyll only while an audition is alive, rust for faults).
- Zero forbidden cold-blue hexes and zero cold Tailwind palette utility classes anywhere in the
  owned files; no randomized values or identifiers are invented for meters or UI state
  (`Math`-based random calls are absent; ids are deterministic from data attributes and names).
- Optical keys follow `strudel-optical-button`: 44 px minimum targets, a 1 px press travel, brass
  commit key with top highlight and foot, secondary olive keys, focus rings in brass, and
  `prefers-reduced-motion` removal of key transitions. Sliders are 44 px tall with custom brass
  thumbs; all numbers use tabular mono figures.

---

## 5. Verification

- `npx tsx --test test_dj4_opencode_w1.ts` — 20+ unit/integration tests:
  clean-room allowlist and violation, harmonic planning, phrase alignment, preview isolation,
  sub-bass clash simulation, full mock MCP R1 set, R2 zero pre-reveal actions, R2 post-reveal
  vocal flip and dual-request responses, R3 autonomous reconnect / stale prune / fresh cue and
  early-move retry, spoiler-manifest refusal, ballot contract/export, ranker `84/80/78 → 80.67`
  compatibility, `HELD_INCOMPLETE_EVIDENCE`, leaderboard view model, CLI offline/LLM/timeout
  runs, and cold-blue / cold-Tailwind / random scans across all owned files.
- `npx eslint src/lib/championship src/components/championship src/app/championship tools/championship-entrant test_dj4_opencode_w1.ts tools/test-dj4-opencode-visual.mjs` — 0 errors / 0 warnings.
- `npx tsc --noEmit` — 0 errors.
- `node tools/test-dj4-opencode-visual.mjs http://127.0.0.1:3184` — 5 viewports
  (`1672×941`, `1920×1080`, `1440×900`, `1280×720`, `390×844`): 0 cold AudioContext / Worker /
  getUserMedia, 0 console errors, 0 horizontal overflow, booth + leaderboard landmarks mounted.

### Not tested here

- Live OpenRouter / OpenAI API credits and real model responses (offline deterministic strategies
  and a local OpenAI-compatible mock with token/cost telemetry and timeout fallback cover the
  contract).
- Real browser championship runs against a full audio device/Studio pairing session; entrant
  rounds are verified against an in-process mock MCP v1.4 client and a local JSON-RPC HTTP MCP
  server.
