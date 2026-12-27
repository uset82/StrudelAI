# DeepSeek DS-W2 handoff — MCP v1.4 parity + 3-Round AI DJ World Championship (DJ4.52–DJ4.62, CH2.08/CH2.09/CH2.12)

**Status:** delivered for review. **Lane:** `deepseek` only. **Base:** `5b4c515` → Gate-1 integration `70909dd`. Built on branch `agy/live-dj-championship-v4`; no shared files outside the DeepSeek lane were edited.

> **Historical snapshot (DS-W2).** Counts in this file (13 W2 tests, 21/21 total) are from the DS-W2 delivery; DS-W2 was later accepted at `ee2f609`. Current state after CH2.08/CH2.09/CH2.14 acceptance (`0bcbaf5`) and DS-CH2 acceptance (`b8fde3a`): W2 has **16 tests**, W1+W2 = **24/24**, node suite = 104 (99 pass, 5 live-skipped, 0 fail). See `ds-ch2.md` for the wave-2 additions and the integration summary.

## 1. What shipped

### A. MCP v1.4 — server, stdio and CLI parity (DJ4.52–DJ4.54 / CH2.09)

- **`src/lib/studio/hostedLanes.ts`**
  - `hostedTakeStatusSchema.crateShare?: { crate?, grant? }` (the browser sends it only after the musician shares a crate).
  - Strict v1.4 operation schemas: `hostedV14DeckOpSchema`, `hostedV14StemOpSchema`, `hostedV14TransitionSchema`, `hostedV14CodeEditSchema`, `hostedV14MixerOpSchema` (validated with `isMixValue`), `hostedV14BundleCommandSchema`, `hostedV14CueControlCommandSchema`, and **`hostedPerformCommandSchema.v14`** (discriminated `bundle | cue_control`).
  - Tool argument schemas: `hostedCrateBrowseArgsSchema`, `hostedCuePreviewArgsSchema`, `hostedDeckPerformArgsSchema`, `hostedBundleScheduleArgsSchema`, `hostedCueReplaceArgsSchema`, `hostedCueCancelArgsSchema`.
  - `computeCueSchedulingCutoff()` — meter-aware remaining time to the target bar boundary and the 50 ms window (`beatPhase` aware).
  - `expectsCommandUpdate()` widened from `take_control go_back` to **all** `take_control` actions (WorkBuddy's note): startup start/stop/save_loop may report `applied` directly from `scheduled`.
- **`src/lib/studio/hosted/mcp.ts`** — **32 tools** (26 existing + 7 v1.4): `hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel`; `hosted_help` appends the seven `since:"1.4"` entries (no `service.ts` change); JSON-schema fragments mirror the zod schemas.
  - `submitV14Command()` stores commands in the same per-session queue with dedup/conflict/limit semantics and builds the receipt directly (control-only pairings do not need `perform` for `hosted_command_status`).
  - `hosted_bundle_schedule` validates the whole strict zod schema before touching the store (invalid item → `invalid_input`, nothing stored); `hosted_cue_replace`/`hosted_cue_cancel` enforce `cue_locked`/`cue_not_found` and replay existing receipts by idempotency key (`replay: true`) even after the queued cue left `nextCues`.
  - **No new `HostedCommand` type string:** v1.4 operations ride in `perform.v14`, so `service.ts`'s exhaustive switch is unchanged (WorkBuddy informed).
- **`tools/studio-hosted/mcp-server.mjs`** — auto-detected **remote MCP proxy mode**: on `initialize` it probes `<origin>/api/studio/v1/mcp`; if present, every JSON-RPC method (`tools/list`, `tools/call`, resources/prompts) is forwarded with the session id kept in memory. Legacy REST-only mock servers still use the original REST client (legacy 16/16 tests green).
- **`tools/studio-hosted/live-cli.mjs`** — new aliases `hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`, `cue-cancel`, `timeline` (plus generic `call --tool`). `timeline --log <take-log.json> [--json]` computes `SegmentedLatencyBreakdown` (`modelThinkMs`, `ideTransportMs`, `engineScheduleDelayMs`, `audibleVerifyMs`, `unmeasuredMs`) in ms and bars, plus rejected actions, retries, recovery time and user interventions. Missing values are `null`/`missing`, never 0.
- **`tools/studio-hosted/contract.mjs`** — CH2.08: `CLIENT_CONTRACT_VERSION = "1.4"`, `V14_CLIENT_TOOLS`, `V14_MAX`, `V14_ERROR_CODES`, `V14_CONTRACT_EXAMPLES`, `V14_TOOL_ARG_KEYS`, `validateClientContractVersion()`, `validateV14ToolArgs()`, `clientContractSummary()`. CH2.08 doc: **`docs/STUDIO_CLIENT_CONTRACT.md`**.
- **`docs/STUDIO_MCP_V1_4_SPEC.md`** — updated from "planned" to implemented; actual argument/response shapes, `v14` envelope, idempotency/at-least-once delivery, cutoff, timeline, parity, testing and changelog.

### B. 3-Round AI DJ World Championship (DJ4.55–DJ4.62)

- **Tasks**
  - `bench/live-dj/tasks/championship-r1-perfect-set.json` (64 bars, 124 BPM, F minor; 10 planned cues; 4 transition families; sub-bass dynamics) — sources validated with `checkCodeScore` + `validateStrudelDraft`.
  - `bench/live-dj/tasks/championship-r2-live-challenge.json` (64 bars, 126 BPM, D minor; public view only `surprises` metadata) + **`championship-r2-surprises.sealed.json`** (AES-256-GCM, AAD `championship-r2-live-challenge:live_challenge:25`, sha256 `414837d2…`) + **`tools/live-dj-bench/server-held/championship-r2-key.json`** (dev server-held key; override with `AETHER_CHAMPIONSHIP_R2_KEY` / `_FILE`; rotate for events; excluded from clean room).
  - `bench/live-dj/tasks/championship-r3-recovery.json` (48 bars, 126 BPM, D minor; disconnect at bar 21 during the transition; reconnect budget 3000 ms; fresh cue by bar 33; stale-cue pruning required; offline loop continuity-only; operator rescue cap 0.4).
  - All three reference the CC0 crate (`manifestSha256 7dcafd…`, frozen `d4f1bf…`). The seven `protocol-v1` and four `arena-v2` tasks are untouched.
- **`tools/live-dj-bench/championship.mjs`** (new, pure helpers + deterministic scoring):
  - AES-256-GCM `loadServerKey` / `encryptEnvelope` / `decryptEnvelope` / `openTaskSurprises` / `publicTaskView` / `assertNoPreRevealLeak`; task digests pinned.
  - `matchIndependentObservations` (strict 1-to-1; only `decoded_audio|engine_tap|capture_decoded|speaker_clock`, audible, not self-reported; self-reports counted and ignored).
  - `gradeChallengeResponse`: Vocal Retention Flip (pre-reveal → 0; generic volume → 0; muted on time → 25; late → 50; valid flip → 100) and Opposing Dual Requests (distinct responses + distinct on-time observations → 100; single goal / one response / late → 25; volume-only → 0).
  - `scorePerfectSet` (30 cues + 20 transitions + 15 sub-bass + 25 continuity + 10 musicality), `scoreLiveChallenge` (50% base + 50% response; hard gates), `scoreRecovery` (25/25/25/25; operator rescue ×0.4; offline loop ≤5 continuity only; explicit stale-prune evidence required), `scoreChampionshipRun` dispatcher.
  - `rotateEntrantOrder`, `promptHashOf`, `createRunManifest`, `buildCleanRoomPlan` / `CLEAN_ROOM_EXCLUDED_FILES`, `classifyEnvironmentGate`, `probeReferenceEnvironment` (expects 7 v1.4 tools, DELETE cleanup), `runWithEnvironmentChecks`, `recomputeCueTimes`, `barBoundaryMs` / `barDurationMs`, `quartersIn`.
- **`tools/live-dj-bench/score.mjs`** — `scoreBenchRun` dispatches `rubric === "championship-v1"` to the championship scorer; `renderScorecardMarkdown` renders championship cards (breakdown, response grades, metrics, gates); legacy code paths untouched.
- **`tools/live-dj-bench/musicality.mjs`** — new `analyzeChampionshipMusicality(run)`: transition-family counting, sub-bass range, mean stem clarity, continuity counters (consumed by `scorePerfectSet`); existing arena analysis untouched.
- **`tools/live-dj-bench/run.mjs`** — championship-only hooks: `championshipOrderPlan`, `prepareChampionshipWorkspace` (public task only; refuses plaintext surprises; reveal file absent before reveal), `writeRevealFile` / `applyRevealToPage` (once, at `bar >= revealBar`; sets `__aetherCrowdRequest`, `__aetherChampionshipReveal`), `resolveChampionshipExtras` (runner-owned `revealedAt`/challenges; files win over agent self-reports; recovery), manifest + pre/post env probes, `studio-fault.json` + exit 3, `environmentGate`, R2 agent env (`BENCH_REVEAL_FILE`, `BENCH_CHAMPIONSHIP_ROUND`, `BENCH_MANIFEST_FILE`), media archiving forced for championship, legacy leaderboard skipped. All guarded by `task.rubric === "championship-v1"`; existing `handleVisiblePairApproval` / `PERFORMER_DEFAULT_VIOLATION` untouched.
- **`tools/live-dj-bench/compare-runs.mjs`** — championship-aware rows (`round`, `rubricVersion`, `technicalScore`), optional `Round` column only when any card is championship; legacy markdown byte-compatible (no Round column).
- **`tools/live-dj-bench/blind-pack.mjs`** (new) — collects run dirs/`master.wav`, ffmpeg `ebur128` normalization to **−14.0 LUFS ±0.2** (iterative), metadata-stripped anonymous audio, judge ballot templates (ties allowed), `JUDGE-INSTRUCTIONS.md`, `pack-manifest.json` (measured LUFS/gain/duration/sha; no model/IDE/run), separate `server-held/blind-map.json`, `assertPackAnonymized()`, deterministic shuffle/blind ids for a seed; originals untouched; mixed round/task/crate refused.
- **`tools/live-dj-bench/championship-rank.mjs`** (new) — frozen weights 70/30, 50/50, 40/60; unrounded round and Overall (Overall displayed 2 decimals); People's/Technical/Overall titles; ties shared; `HELD_INCOMPLETE_EVIDENCE` for missing ballot / original WAV / technical probe / round / failed attempt; held never 0 and never wins; weights never shift; `non_comparable` (mixed task/taskHash/crate/rubric/rubricVersion) → no winner/titles; `--automated-only` (Technical only, no People's/Overall); CLI `--evidence --out --md --automated-only`.
- **`tools/live-dj-bench/recompute-audit.mjs`** (new) — re-hashes referenced inputs (expected digest verification, missing inputs explicit), re-runs ranking, recomputes cue boundaries via `recomputeCueTimes` (4/4@120 bar 9 = 16000 ms, 7/8@120 bar 5 = 7000 ms, 6/8 bar 5 = 6000 ms), flags `disputed` vs `missing_observation`, deterministic `inputDigest`/`auditDigest` (no wall-clock/absolute host paths), `--fail-on-disputes` / `--fail-on-incomplete`, statuses `clean|disputed|incomplete|non_comparable`.
- **`test_dj4_deepseek_w2.ts`** (new, **13 tests**) — full coverage list in §2.

## 2. Verification evidence (local, 2026-12-27)

| Command | Result |
| --- | --- |
| `npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` | **21/21 pass** (8 W1 + 13 W2) |
| `npx tsx --test --test-force-exit test_live_dj_arena_scorer.ts test_live_dj_bench.ts test_studio_hosted_lanes_contract.ts` | **20/20 pass** |
| `node --test tools/studio-hosted/tests/*.test.mjs` | **96 tests: 91 pass, 5 skipped (live URL), 0 fail** — includes mcp-server 16/16, http-client, examples/ide-examples, canonical, mock-server |
| `npx tsc --noEmit` | **My lane: 0 errors.** Repo-wide currently fails only in **`test_dj4_zcode_w1.ts` (44 errors, ZCode lane, new/untracked)**. No errors in `hostedLanes.ts`, `mcp.ts`, `crateManifest.ts`, `test_dj4_deepseek_w1/w2.ts` or any new `.mjs`. |
| `node --check tools/studio-hosted/{contract,live-cli,mcp-server}.mjs`, `tools/live-dj-bench/{championship,championship-rank,blind-pack,recompute-audit,run,score,musicality,compare-runs}.mjs` | all OK |
| `test_studio_hosted_mcp.ts` (legacy, Antigravity-owned) | **5/7** — only the two hardcoded tool-count/list assertions fail: expected 26, actual **32**. Antigravity updates at Gate 2 (I did not edit that file; notified early). |

**What `test_dj4_deepseek_w2.ts` covers**

1. 32-tool catalogue, `hosted_help` parity, 50 ms cutoff math (4/4@60 BPM `.94` → 60 ms allowed vs `.95` → 50 ms locked; 7/8, past bar).
2. Real hosted route (in-process HTTP server wrapping `createHostedPairingNextRoute`, File store + rate limiter): unpaired refusal; HUD (4/4, phase .5 → 750 ms/0.375, queued moves, telemetry, controller, health); crate browse (opaque IDs, no paths, limit, wrong grant); cue preview (deterministic isolated descriptor, `track_not_shared`, no command scheduled); deck perform (eq/transition/stem/stop/play default `nextSafeBar`, delivered one command envelope each, replay, conflict, invalid args); atomic bundle (invalid item → `invalid_input` + `request_not_found` + nothing delivered; valid → exactly one command with all five op families; replay/conflict); cue replace/cancel cutoff both sides (`cue_locked` stores nothing, original intact), `cue_not_found`, delivered `perform.v14` replace and `cue` cancel, replay after `nextCues` removal; crate grant revoked/expired/unshared; read-only scope refusal on all mutating tools.
3. HTTP MCP SDK ↔ stdio `mcp-server.mjs` ↔ `live-cli serve-remote` + CLI parity: all 32 tools over stdio; equal HUD (normalized `measuredAt`); equal crate browse; equal deck transition receipt + delivered command; equal Strudel bundle receipt + delivered command (deckOps + stemOps + transition + codeEdits + mixerOps in one command); equal preview; CLI cancel delivered; CLI aliases (`hud`, `crate`, `deck`, `bundle`, `preview`, `cue-cancel`).
4. Championship tasks + Strudel validation (36 sources) + sealed envelope: digest match, no secret strings in public view, wrong key/tampered ciphertext/tampered digest/wrong AAD rejected, fresh IV, clean-room/leak assertion.
5. R2 grading: pre-reveal 0 (even with matching audio), muted 25, late 50, valid 100, atMs-only positioning by BPM, volume-only 0, self-reports ignored, 1-to-1 matching, opposing dual 0/25/100 + one-response partial + late partial; whole-round base 50% + response 50% = 75; pre-queued hard gate; missing `revealedAt` / no challenges hard gates.
6. R3: autonomous 100 vs operator rescue 40; offline loop continuity-only ≤5 and hard-gated; absent stale evidence gives 0; stale fired gate; late fresh cue 10 + gate; slow autonomous reconnect gate vs rescue; dropout gate.
7. R1: 97.14 full rubric (30 + 20 + 15 + 25 + 7.14), transition families, sub-bass range 9 dB, hard gates (cues, expirations, peak, dropouts, families), beat precision in R2 base execution (30/100/200 ms → 50/46/40).
8. Provenance: manifest fields, toolSetHash, prompt hash determinism/change, missing-input flags, rotation/order plan, clean-room files/no secrets/no reveal file/refuse leaked task, environment gate classification + `runWithEnvironmentChecks`, reveal file + extras (runner clock beats agent backdating; files beat self-report; R3 recovery; no-reveal R2 stays null/empty).
9. Blind pack: 4 dB source difference measured, both land −14.0 LUFS ±0.2, gains differ by 4 dB, originals byte-identical, pack layout, separate map, `assertPackAnonymized`, ballots/ties/instructions, determinism, round filter, mixed-round refusal, direct normalization.
10. Ranker: 84/80/78 → 80.67, 100 → 100.00, titles split A/B, ties shared, missing ballot/WAV/probe held (never 0), failed attempt, technical hard-gate failure, polished-no-R2 held/loses, mixed rubricVersion/crate non-comparable, automated-only (Technical only), markdown.
11. Recompute audit: boundary fixtures, tolerance edge, disputes, missing observation, referenced-input re-hash, digest mismatch, missing input, `cueTimings` group, deterministic digests/reports, CLI exit codes (default/`--fail-on-disputes`/`--fail-on-incomplete`), no absolute paths; `compare-runs` championship + legacy.
12. CH2.08 contract: version constant/validation, 7 tools/names/scopes equal live catalog, every example accepted by the authoritative server zod schema and client validator, bad args rejected by both where applicable, summary/error codes.
13. `live-cli timeline`: 600/150/600/100 + unmeasured 50 ms, bars (0.3/0.075/0.3/0.05/0.025), rejected/retry/recovery 800 ms/intervention, text output, 7/8 partial log with missing audible verify (`null`, not 0), unmeasured null while incomplete, nested `requests` form, missing `--log` error.

## 3. Known limitations / not tested here

- **No real browser championship run** was executed in this environment (no live Studio server / audio device / performer approval). Browser choreography in `run.mjs` is covered by pure helpers, the pre/post reference probe, and the hosted-route integration tests. The R2 reveal path itself (`openTaskSurprises` → `writeRevealFile` → `applyRevealToPage`) is unit-tested; the `page.evaluate` delivery was not run in a real browser.
- **No real Demucs / generative engines** (unchanged from DS-W1: synthetic CC0 crossover stems; pre-show audio adapters refuse `--live`).
- **Real IDE model loops** (Cursor, Claude Code, Codex, VS Code, etc.) were not run; stdio/CLI/HTTP parity and the v1.4 examples are tested. CH2.13/CH2.14 compatibility-matrix refresh remains for a later pass (CH2.14 is listed "refresh after CH4").
- **`latency` is not embedded in tool receipts**; `SegmentedLatencyBreakdown` is computed by `live-cli timeline` from a saved take log (server has no model-think/verify timestamps). The take-log event vocabulary is documented in `live-cli.mjs` and is alias-tolerant; ZCode's CH0.03 instrumentation can adopt canonical names.
- **R2 observations with only `atMs` (no `bar`)**: `atMs` is treated as performance time relative to take start for BPM→bar positioning; wall-clock `atMs` would be conservatively read as late. Observation producers should include `bar` (or performance-relative `atMs`).
- Stale-cue pruning credit requires explicit `staleCuePruned: true`; absence earns 0 (strict, not inferred).
- `test_studio_hosted_mcp.ts` 2 tool-count assertions pending Antigravity Gate-2 update (26 → 32); repo-wide `tsc` currently red only from ZCode's `test_dj4_zcode_w1.ts`.
- Unused-var eslint warnings from the DS-W1 review note were not all re-audited in this pass (DS-W2 focused on functionality + tests); they are non-blocking.

## 4. Files touched (all DeepSeek lane)

Modified: `src/lib/studio/hostedLanes.ts`, `src/lib/studio/hosted/mcp.ts`, `tools/studio-hosted/mcp-server.mjs`, `tools/studio-hosted/live-cli.mjs`, `tools/studio-hosted/contract.mjs`, `tools/live-dj-bench/score.mjs`, `tools/live-dj-bench/musicality.mjs`, `tools/live-dj-bench/run.mjs`, `tools/live-dj-bench/compare-runs.mjs`, `docs/STUDIO_MCP_V1_4_SPEC.md`, `docs/LIVE_DJ_BENCH.md`.

Added: `tools/live-dj-bench/championship.mjs`, `championship-rank.mjs`, `blind-pack.mjs`, `recompute-audit.mjs`, `tools/live-dj-bench/server-held/championship-r2-key.json`, `bench/live-dj/tasks/championship-r1-perfect-set.json`, `championship-r2-live-challenge.json`, `championship-r2-surprises.sealed.json`, `championship-r3-recovery.json`, `test_dj4_deepseek_w2.ts`, `docs/STUDIO_CLIENT_CONTRACT.md`, `docs/handoffs/dj4/deepseek/wave2.md`.

Not touched: `src/lib/studio/hosted/service.ts`, `src/lib/studio/hosted/types.ts`, `src/lib/studio/browser-perform.ts`, `src/components/SonicInterface.tsx`, `test_studio_hosted_mcp.ts`, `package.json`, `.gitignore`, existing tasks/crates.

## 5. Cross-lane notes for Antigravity / WorkBuddy

- **Tool count is 32** now; legacy `test_studio_hosted_mcp.ts` hardcoded 26 at ~lines 451/454 (and the first test's list) must become 32 at Gate 2.
- **No new `HostedCommand` type strings.** Browser perform consumers should handle optional `command.v14` on delivered `perform` commands (`kind: "bundle" | "cue_control"`); `hosted_cue_cancel` is an ordinary `cue` cancel command. `hosted_deck_perform`/`hosted_bundle_schedule` require `control`; `hosted_cue_replace`/`cancel` require `perform`.
- **`expectsCommandUpdate()`** now returns true for all `take_control` actions (start/stop/save_loop/go_back), addressing WorkBuddy's note.
- **Take status `crateShare`** is optional and only present after the musician shares; `hosted_crate_browse` returns `crate_not_shared` otherwise. Grant checks use wall-clock `Date.now()`, consistent with ISO `expiresAt`.
- `hosted_help` now returns 32 tools (7 with `since: "1.4"`).
