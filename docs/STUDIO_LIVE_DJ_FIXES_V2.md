# Live DJ v2 — working checklist

Branch: `antigravity/live-dj-v2`, cut from `antigravity/live-dj-fixes` (`3be32a2`, deployed as Sites v9).
Worktree: `C:\Users\carlos\PROYECTOS\StrudelAI-live-dj-v2-agy` (isolated from any `claude/live-dj-v2` or Codex worktrees).

## Decisions baked in

- **Performer mode is opt-in.** Separate toggle in the approval sheet, off by default, duration 5–60 min. `control` scope ends at `controlExpiresAt`.
- **Review-gated is the default.** Without Performer mode, AI changes still need a setlist approval, a pre-approved co-pilot slot, or a reviewed draft.
- **Approvals are always the musician's click.** Pairing, Performer mode and Renew are never clicked by an agent.
- **Bench auto-approve** is allowed only on localhost test builds with `AETHER_BENCH_AUTOAPPROVE=1`, never on a hosted target.
- No deploy, commit or push without the user's go-ahead.

## Phase 0: set up

- [x] Checked free space on C: (`278.99 GB` free), created isolated worktree `C:\Users\carlos\PROYECTOS\StrudelAI-live-dj-v2-agy` on `antigravity/live-dj-v2` from `antigravity/live-dj-fixes` (`3be32a2`), and started `npm ci`.
- [x] Added `.claude/launch.json` entry `strudel-live-dj-v2-3172`: `next dev` on port `3172` with `AETHER_HOSTED_PAIRING=1`.
- [x] Copied checklist to `docs/STUDIO_LIVE_DJ_FIXES_V2.md`.
- [x] Posted isolated lane note in `D:\Proyectos\StrudelAI-main\.delegator\messages`.
- [x] qa-live-016 bookkeeping already complete; hosted bridge left untouched until hosted Phase 8 rerun.

## Phase 1: a clock that never drops (P0)

- [x] **F-027 Worker ticker.**
  - Add `src/lib/strudel/workerTicker.ts` backed by a Blob-URL dedicated Worker (`25–50 ms` tick).
  - Lazily initialize after user gesture (`initAudio`), keeping cold load at 0 Workers.
  - Pass `setInterval` and `clearInterval` to `webaudioRepl` in `engine.ts` (plus 350 ms Web Audio pre-schedule buffer in `tools/patch-superdough.mjs` and exact CPS-anchor calculation in `readLiveTakeClock`).
  - Fall back cleanly to main-thread timers when Workers are unavailable, logging once.
- [x] **F-028 Honest landing.**
  - Separate "engine committed late" from "engine failed" in `liveTake.reconcile`.
  - Record `applied` with `actualBar` and `lateMs` when confirmed after boundary.
  - Expire only on explicit failure or after 2 bars with no commit, with reason.
  - Ramps and score cues report the same fields.
- [x] **Timing visibility.**
  - Track `pageVisible`, `workerClockActive`, `lateQueriesLastSec` (from F-015 aggregator) and `timingRisk`.
  - Surface in `readTakeStatus` and Live take summary; show "Keep this window visible" when hidden at Start while still allowing Start with worker clock.
- [x] **Tests.**
  - Unit: `test_studio_live_take.ts` late-commit and failure cases (12/12 PASS).
  - Browser: new `tools/test-live-take-hidden-tab.mjs` (32-bar take while genuinely `visibilityState === "hidden"`, 3/3 cues planned = actual at `0 ms` latency, `0` late-query warnings/slices while hidden).
  - Cold-load: verified 0 cold AudioContexts, 0 Workers, 0 mic on `#studio=code` cold load.

## Phase 2: pairing that just works (P0)

- [x] **F-030 Approval sheet outside the popover.**
  - New `src/components/IdePairApprovalSheet.tsx` rendered at app root (`aria-live`, phrase, `clientLabel`, scopes, countdown, Approve/Deny, never closes on outside click).
  - Lift polling and `decideIdePairRequest` into `useIdePairRequests` hook shared by sheet and popover.
- [x] **F-024 Fresh list.**
  - Client-side filter `expiresAt <= Date.now()`.
  - Immediate poll on `visibilitychange`/`focus`/`online`, every `1.5 s` while visible, driven by worker ticker once active.
- [x] **F-023 MCP session outlives an expired request.**
  - Pair request expires with `status: 'expired'`; unpaired MCP session remains alive for its own 15-min TTL so a new request can be issued in the same session.
  - Unit test in `test_studio_hosted_mcp.ts`.
- [x] **F-022 Long-poll.**
  - `hosted_pair_request {requestId, waitMs ≤ 25000}` returns immediately on status change.
  - Pending replies include `pollAfterMs`.
  - Rate limiter counts long-poll as one call; documented in tool description.
- [x] **F-029 True countdown.**
  - `syncBrowser` returns `expiresAt` in `HostedSyncResult`.
  - Pairing chip displays slid expiry + "renews while this tab is open".
  - Unit test in `test_studio_hosted_pairing.ts`.

## Phase 3: receipts and status the agent can trust (P0)

- [x] **F-026 `applied` flag.** Fix `applied = receipt.status === 'applied' || (isOpen && …)` in single- and multi-track paths of `service.ts`; add tests in `test_studio_hosted_perform.ts` / `test_studio_hosted_mcp.ts`.
- [x] **F-025 Levels.** `readTakeStatus` reads engine's post-limiter master analyser (`getStudioMasterAnalyser()`) regardless of view plus per-stem levels from code mixer.
- [x] **Richer take status.** Add `startBlockedReason`, `sections`, `mix {master, stems, muted, soloed}`, `pendingDraft {requestId, status, armableBars}`, `setlist {requestId, cues: [{id, bar, status}]}`, `performer {active, clientLabel, controlExpiresAt}` (read-only).
- [x] **F-032 Start you can reason about.** Live-validate section map against Length with inline `data-live-sections-error`, disable Start with `aria-describedby`, and mirror reason in take status.

## Phase 4: play on the beat without racing the UI (P1)

- [x] **`hosted_take_wait`** (`read` scope): `{untilBar?, untilCueId?, timeoutMs ≤ 25000}`, browser syncs every `<= 380 ms` during a take on worker ticker; wired to remote MCP, stdio MCP and `http-client.mjs`.
- [x] **Co-pilot slots.** `slot` cue kind in `liveSetlist.ts`, hosted types, MCP schema, and `hosted_slot_fill` (`perform` scope) with `validateStrudelDraft` + `validateNotesAgainstScale` + slot constraint checks, auto-armed with ✕ cancel and Undo.
- [x] **Review card you can't miss.** Sticky take-summary chip ("Co-pilot ready · A to arm at next phrase (bar N)"), `A` shortcut, auto-scroll + focus, constant accessible button name with state in `aria-describedby`.
- [x] **Persistent dock.** Render Live take panel and review cards across all Code sub-views (Code editor, Living Code, Spectrum, Channel rack).
- [x] **F-033 Take-start mix.** Support optional setlist `startMix`; snapshot faders on Start and restore ramp-moved faders on next Start; record in ledger.
- [x] **F-037** Separate **Copy code** from **Run mix** and add stable `data-code-*` hooks.

## Phase 5: opt-in Performer mode (P1)

- [x] **Request and grant.** `hosted_pair_request` accepts `control` + `performerMinutes` (5–60); unticked Performer mode toggle in `IdePairApprovalSheet`; server enforces `controlExpiresAt`.
- [x] **What control allows.** Reuse `createBrowserStudioControl` + `liveCommandSchema`; add `hosted_perform` and `hosted_take_control` across remote MCP, stdio MCP, HTTP client and mock server.
- [x] **Guardrails.** Brickwall limiter at `−1 dBFS` on master bus (measured `−1.11 dBFS` peak under hot stacked `.gain(1.5)` voices), `validateStrudelDraft` + sanitizer on every change, rate caps (`<= 1` score/bar, `<= 8` mixer ops/bar), stem gain cap `1.0`, ledger + Undo.
- [x] **Musician stays in charge.** Prominent **Stop AI** button + `Esc` revokes `control` immediately (`POST /owner/{id}/revoke-control`) without stopping playback; live banner `"AI performing · <clientLabel> · mm:ss left · Stop AI"`; auto-expiry at `controlExpiresAt` and tab close.
- [x] **Tests.** `test_studio_hosted_perform.ts`, `test_plugin_studio_control.ts`, new `tools/test-performer-mode-browser.mjs`, and `−1 dBFS` limiter peak check.

## Phase 6: any IDE can play (P1)

- [x] **MCP resources and prompts** in `src/lib/studio/hosted/mcp.ts`: `studio://playbook`, `studio://hooks`, `studio://bench`; prompts `perform_setlist`, `copilot_answer`.
- [x] **`hosted_help`** tool returning server version, tools+scopes, rate limits, `pollAfterMs`, pairing state.
- [x] **Structured errors** `{code, message, hint, retryAfterMs?}` unified in `service.ts` and `HostedPairingError`.
- [x] **Registration docs** in `src/lib/studio/hosted/README.md` (Claude Code, Codex, Antigravity, ZCode; zero secrets).
- [x] **Supported live CLI** `tools/studio-hosted/live-cli.mjs` (`npm run studio:live -- …`) with in-memory `Mcp-Session-Id`, plus pairing/visibility check in `doctor.mjs`.

## Phase 7: the Live DJ Bench (P1)

- [x] Spec `docs/LIVE_DJ_BENCH.md`.
- [x] Tasks in `bench/live-dj/tasks/*.json`: `sunrise-64`, `drop-swap-32`, `copilot-duel-48`, `recovery-32`, `hidden-tab-32`, `performer-64`.
- [x] Runner `tools/live-dj-bench/run.mjs` (`AETHER_BENCH_AUTOAPPROVE=1` strictly localhost-only; hosted refuses auto-approve with exit 2 and requires `--human`).
- [x] Scorer `tools/live-dj-bench/score.mjs` writing `scorecard.json` + `scorecard.md`.
- [x] Scripted MCP-only reference agent `tools/live-dj-bench/reference-agent.mjs`, `npm run bench:live-dj`, and generated `bench/live-dj/LEADERBOARD.md`.

## Phase 8: prove it

- [x] All verification suites pass in v2 worktree (`tsc`, `lint`, unit, hosted, browser, bench, `npm run build`).
- [x] Local bench reference agent on port `3172`: all 6 tasks PASS with `0` late-query warnings and `0 ms` max cue latency (`sunrise-64` 100/100, `hidden-tab-32` 100/100, `recovery-32` 100/100, `performer-64` 100/100, `drop-swap-32` 97/100, `copilot-duel-48` 97/100; peak `−1.11 dBFS`).
- [ ] Ask user before committing, pushing, and deploying (Sites v10), then run production verification & hosted 2:00 take + `docs/STUDIO_LIVE_2MIN_TEST.md` + 2-IDE leaderboard runs.
