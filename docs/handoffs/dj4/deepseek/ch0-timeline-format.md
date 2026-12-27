# DeepSeek CH0.04 groundwork — `live-cli timeline` reads the real `PerformanceTimeline` format

**Status:** **delivered under DS-CH2** (Wave-2 bundle CH0.04, CH2.10, CH2.11, CH2.13; formally assigned by Antigravity via `msg_1798397855156_b9281e76`) and **review accepted** by Antigravity @ `b8fde3a` on 2026-12-27 (not integrated yet; delivery msg_1798397935881_142bdbb9). Commits `1da06d1`, `14acfac`. The CLI `timeline` command was already delivered in DS-W2/CH2.12. No `hosted_timeline` MCP tool was added: the assignment confirmed the catalogue stays pinned at 32 tools and timeline remains CLI-only.

## What changed

`tools/studio-hosted/live-cli.mjs` → `computeTimelineReport` / `renderTimelineText`:

- Reads the **real** timeline produced by `src/lib/studio/performanceTimeline.ts`
  (`PerformanceTimeline.toJSON()`):
  `{ events: [{ milestone, atMs, bar, beat, meter, bpm, requestId, deltaMs, deltaBars, missingObservation, note }], intents: PerformerIntentNote[] }`,
  directly as a file, or wrapped as `{ takeId, timeline: … }` (take-log style) — also when nested in
  an archive/export container (`{ snapshot: { timeline } }`, `{ log: … }`, `{ takeLog: … }`,
  `{ take: … }`, `{ start: { timeline } }`, `{ archive: … }`) — or the existing generic
  `{ events: [{ kind, atMs }] }` / `{ requests: [...] }` fixtures.
- **No-timeline logs fail loudly:** a file with neither timeline nor events/requests (for example a
  take log captured before CH0.03 instrumentation exists) exits non-zero with
  `timeline: no timeline events found in the log…` instead of printing an empty report that could
  be mistaken for measurements. An explicit `events: []` still produces the report with everything
  missing.
- Milestone mapping: `cmd_received` → command receipt; `cmd_applied` → audible-change proxy;
  `audible_verified` → verification; `control_disconnected` → `control_restored` → recovery time;
  `pairing`, `audio_unlock`, `sample_ready`, `bar_1`, `cmd_scheduled`, `cmd_armed`, `revoked` are
  listed as milestones (and missing ones reported in `missingMilestones`).
- **Bars** come from the event `bar`/`beat` positions when present (correct across tempo glides),
  otherwise `ms / barDurationMs`. `bpm`/`meter` fall back to the first event that carries them.
- **Retries:** a repeated `cmd_received` for one request counts as a retry (same rule as
  `PerformanceTimeline.summary().retryCount`); explicit `retry` events still work.
- **Performer intents:** `intents` are reported as `intentCounts { total, executed, postponed, abandoned }`,
  `rejectedIntentCount`, and the full list; printed after the request buckets.
- **Missing observations:** events flagged `missingObservation: true` (including the timeline's
  first event, which is unmeasured by definition) keep the affected diff `null`, are listed per
  request and globally, and are printed as `missing` — never 0. `unmeasuredMs` stays `null` unless
  every other bucket is known.
- **No new MCP tool:** the catalogue stays at 32; `timeline` remains a CLI report over a saved log.

## Evidence

`test_dj4_deepseek_w2.ts` → “live-cli timeline reads real PerformanceTimeline logs: ms and bar/beat bars, retries, intents, recovery, missing observations never 0” (test 14). It builds the log with the real `PerformanceTimeline` class and asserts hand-computed values:

- `req-real`: `cmd_received` 500 ms @ bar 8 beat 1 → `cmd_applied` 1100 ms @ bar 9 beat 1 →
  `engineScheduleDelayMs = 600 ms`, **1 bar** (from bar/beat, not 600/2000 = 0.3);
  `audible_verified` 1200 ms @ bar 9 beat 1.1 → `audibleVerifyMs = 100 ms`, **0.025 bars**;
  `totalMs = 700`, `totalBars = 1.025`; `modelThinkMs` / `ideTransportMs` / `unmeasuredMs` are
  `null` (the real timeline has no model or IDE-transport milestones) and listed as missing buckets.
- `req-retry`: two `cmd_received` at 4000 and 4300 ms → `retries = 1`, `engineScheduleDelayMs = 800`.
- Global: `retryCount = 1`; `control_disconnected` 2000 → `control_restored` 2500 →
  `recoveryMs = 500`; `intentCounts {total:2, executed:0, postponed:1, abandoned:1}`;
  `rejectedIntentCount = 2`; `missingMilestones = ['cmd_armed','revoked']`; first-event
  `missingObservation` counted (1).
- Wrapper `{ takeId, timeline }` and nested wrapper `{ snapshot: { timeline } }` produce the same
  `segmentedLatency` / retry / recovery values.
- A bare take log (`{ version: 1, takeId, state, bar, bpm }` without timeline) exits non-zero with
  the `no timeline events found` message.
- An explicitly empty `{ events: [], intents: [] }` log exits 0 with an empty request list and all
  five buckets `null` / listed as missing — distinct from "no timeline at all".
- Gap log: `cmd_applied` with `missingObservation: true` → `engineScheduleDelayMs = null`,
  `unmeasuredMs = null`, `audibleVerifyMs = 100`, text shows
  `unmeasured hops: cmd_received, cmd_applied (missing, not 0)`; never `0 ms`.

Run: `npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` → **25/25** at current state (W1 8 + W2 17; 24/24 at DS-CH2 acceptance; W2 test 14 covers the timeline format, W2 test 13 the generic fixtures).
Docs updated: `docs/STUDIO_MCP_V1_4_SPEC.md` §6, `docs/STUDIO_CLIENT_CONTRACT.md` §7,
`docs/STUDIO_SWITCHES.md` F.2.

## Not done / not claimed

- **CH0.04 MCP tool — decided:** the DS-CH2 assignment from Antigravity explicitly keeps the MCP
  catalogue pinned at **32 tools** and forbids adding a 33rd `hosted_timeline` tool; timeline stays
  CLI-only by design (`test_studio_hosted_mcp.ts` is pinned at 32). Segmented latency comes from a
  take log, not from server state.
- **CH0.03 browser instrumentation**: `PerformanceTimeline` is not yet wired into the browser take
  log (ZCode's CH0.03); until it is, the CLI can read a timeline JSON produced by tests/tools but a
  live take does not yet emit one.
- Real browser/take-log run was not executed here.
