# opencode Wave 1 handoff — OC-W1 (DJ4.66b)

**Owner:** `opencode` (DeepSeek). **Branch:** `agy/live-dj-championship-v4`. **Lane:** opencode only.
Full implementation notes: `docs/CHAMPIONSHIP_ARENA_AND_ENTRANT.md`.

## Delivered

| Item | File(s) |
| --- | --- |
| Clean-room MCP v1.4 entrant strategy (R1 harmonic/BPM planning, isolated previews, phrase-aligned bundles, sub-bass clash avoidance; R2 strict post-reveal reactions; R3 autonomous reconnect, stale prune, early-move retry) | `src/lib/championship/entrantStrategy.ts` |
| Entrant CLI (JSON-RPC `/api/studio/v1/mcp`, OpenRouter/OpenAI-compatible LLM with timeout + token/cost telemetry, deterministic offline strategies, pairing, reveal file support) | `tools/championship-entrant/llm-entrant.mjs` |
| Blind pack manifest guard, 0..20 dimension ballot builder, export/parse and built-in anonymized audition state | `src/lib/championship/ballotBuilder.ts` |
| Leaderboard view model, 84/80/78 → 80.67 worked example, showcase + non-comparable fixtures, ranking JSON parser, telemetry rows | `src/lib/championship/leaderboardModel.ts` |
| Blind-listening judge booth (spoiler-manifest refusal, zero cold audio, click-gated AudioContext, five 0..20 sliders, ties allowed, ballot JSON download/copy) | `src/components/championship/BlindJudgeBooth.tsx` |
| World Championship leaderboard (Overall World Champion / People's Champion / Technical Champion cards, R1 70/30 · R2 50/50 · R3 40/60, HELD_INCOMPLETE_EVIDENCE + non_comparable banners, (Model × IDE) latency/token comparison) | `src/components/championship/ChampionshipLeaderboard.tsx` |
| Hardware aesthetic CSS module using `--grow-*` tokens only (forest-olive, CNC brass, chlorophyll, rust faults) | `src/components/championship/ChampionshipArena.module.css` |
| `/championship` route publishing `growThemeVars()` | `src/app/championship/page.tsx` |
| Unit/integration tests (25) | `test_dj4_opencode_w1.ts` |
| 5-viewport browser QA tool (plain ESM JavaScript) | `tools/test-dj4-opencode-visual.mjs` |
| Documentation | `docs/CHAMPIONSHIP_ARENA_AND_ENTRANT.md` |

## Verification results

| Command | Result |
| --- | --- |
| `npx tsx --test test_dj4_opencode_w1.ts` | **25/25 pass, exit 0** (mock MCP R1/R2/R3 runs, R2 no-pre-reveal and post-reveal responses, R3 autonomous recovery + rejected early cue retry, spoiler-manifest refusal, ballot contract + ranker `84/80/78 → 80.67`, `HELD_INCOMPLETE_EVIDENCE`, leaderboard view model, CLI offline + LLM telemetry + timeout fallback, cold-blue / cold-Tailwind / random scans over all owned files) |
| `npx eslint src/lib/championship src/components/championship src/app/championship tools/championship-entrant test_dj4_opencode_w1.ts tools/test-dj4-opencode-visual.mjs` | **exit 0 — 0 errors, 0 warnings** |
| `node tools/test-dj4-opencode-visual.mjs http://127.0.0.1:3184` | **all 5-viewport checks passed** — 1672×941, 1920×1080, 1440×900, 1280×720, 390×844; 0 cold AudioContext / Worker / getUserMedia, 0 console errors, 0 horizontal overflow, both landmarks mounted |
| `npx tsc --noEmit` | **0 errors in opencode lane** (`src/lib/championship/**`, `src/components/championship/**`, `src/app/championship/**`, `tools/championship-entrant/**`, `test_dj4_opencode_w1.ts`). Repo-wide currently reports 3 errors in concurrently edited files outside this lane: `src/lib/audio/studioAudioQa.ts` (2 × TS2783) and `test_studio_hosted_startup.ts` (TS2459). Not touched by this lane. |
| `node --check tools/championship-entrant/llm-entrant.mjs` / `node --check tools/test-dj4-opencode-visual.mjs` | both OK |

## Notes for Antigravity

- Entrant tool allowlist: the nine v1.4 action tools plus connection bootstrap (`hosted_pair_request`, `hosted_pair_redeem`, `hosted_take_status`, `hosted_command_status`, `hosted_help`). Any other tool name throws `CleanRoomViolationError` before a request leaves the process.
- The CLI report is emitted as JSON to stdout and/or `--out` / `BENCH_RESULT_FILE`; it carries `toolCalls`, `challengeResponses` (`queuedAtMs >= revealedAtMs`), `recovery`, `llm` telemetry and never API keys.
- `/championship` is a server page publishing `growThemeVars()` with two client components; it has no data fetching, no audio and no workers on load. `ChampionshipLeaderboard` includes optional `entrant.telemetry` support (`modelThinkMs`, `toolLatencyMs`, `totalTokens`, `costUsd`, `llmCalls`) for real runs.
- Built-in showcase fixture entrant `deepseek-opencode` (DeepSeek V4.1 Flash × OpenCode) displays `80.67` from round scores `84 / 80 / 78`; a held entrant demonstrates the `HELD_INCOMPLETE_EVIDENCE` banner. A "Non-comparable sample" button previews the non-comparable banner.

## Untested / limits

- Live OpenRouter/OpenAI credits and real model responses (local mock covers usage/cost telemetry and abort-timeout fallback).
- Real browser championship runs against Studio audio devices; entrant rounds verified against the in-process mock MCP client and a local JSON-RPC MCP HTTP server.
