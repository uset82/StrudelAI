# DeepSeek CH0.04 groundwork — `live-cli timeline` reads the real `PerformanceTimeline` format

**Status:** implemented as groundwork; **CH0.04 not formally delivered** — the delegator refuses (`No assignment of CH0.04 to deepseek. Tasks given to deepseek: CH2.08, CH2.09, CH2.14, DS-W1, DS-W2`); the supervisor was asked twice to assign it (`msg_1798396364260_9844abfb`, `msg_1798397136372_13367c83`). Ready to be delivered the moment it is assigned. The CLI `timeline` command was already delivered as part of DS-W2/CH2.12.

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
- Gap log: `cmd_applied` with `missingObservation: true` → `engineScheduleDelayMs = null`,
  `unmeasuredMs = null`, `audibleVerifyMs = 100`, text shows
  `unmeasured hops: cmd_received, cmd_applied (missing, not 0)`; never `0 ms`.

Run: `npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` → **24/24** (W2 test 14 covers the timeline format; W2 test 13 the generic fixtures).
Docs updated: `docs/STUDIO_MCP_V1_4_SPEC.md` §6, `docs/STUDIO_CLIENT_CONTRACT.md` §7,
`docs/STUDIO_SWITCHES.md` F.2.

## Not done / not claimed

- **CH0.04 MCP tool**: no `hosted_timeline` tool was added; that would make 33 tools and needs the
  supervisor/Antigravity decision on the catalogue count (legacy `test_studio_hosted_mcp.ts` is
  pinned at 32). The CLI command is complete without it.
- **CH0.03 browser instrumentation**: `PerformanceTimeline` is not yet wired into the browser take
  log (ZCode's CH0.03); until it is, the CLI can read a timeline JSON produced by tests/tools but a
  live take does not yet emit one.
- Real browser/take-log run was not executed here.
