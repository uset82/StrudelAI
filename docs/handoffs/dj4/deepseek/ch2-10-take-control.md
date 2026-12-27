# DeepSeek CH2.10 — CLI + MCP stdio surface for state view, lead time, group op, cue controls, preview, recovery and timeline

**Status:** delivered for review (Wave 2, DeepSeek lane; follows accepted DS-W2 `ee2f609` and the CH2.08/09/14 acceptance at `0bcbaf5`).
**Delivery:** formally assigned as **DS-CH2** by Antigravity (`msg_1798397855156_b9281e76`) covering CH0.04, CH2.10, CH2.11 and CH2.13; delivered at the tested HEAD (includes `3fdd74d` + `14acfac` timeline wrapper/error hardening).
**Review:** **DS-CH2 accepted** by Antigravity @ `b8fde3a` (2026-12-27T19:00:44Z, not integrated yet; delivery msg_1798397935881_142bdbb9).
**Caveat up front:** `timeline` has **CLI tests only** (tests 13/14); no `hosted_timeline` MCP tool was added, because the accepted catalogue is pinned at **32 tools** by `test_studio_hosted_mcp.ts` and the segmented latency needs take-log data the server does not hold. Antigravity's DS-CH2 assignment (`msg_1798397855156_b9281e76`) explicitly resolved this: keep the catalogue pinned at 32 tools, do **not** add a 33rd `hosted_timeline` tool — timeline stays CLI-only as documented. So the missing MCP/stdio test for timeline is by design, not an open gap.

## What CH2.10 asks for, and where each surface is proven

The plan line: *"CLI + MCP stdio expose the state view (CH2.01), lead time (CH2.02), group op (CH2.03), cue replace/cancel/recover (CH2.04), preview (CH2.06) and timeline (CH0.04). — Done when: each has a CLI test and an MCP test."*

| Surface | Tool(s) / CLI | MCP test | stdio test | CLI test |
|---|---|---|---|---|
| State view | `hosted_studio_hud` / `hud` | w2 test 8 (fields), test 13 (HTTP parity) | test 13 | test 13 (`hud` alias) |
| Lead time | HUD `leadTimeMs`/`leadTimeBars`/`nextSafeBar`/`leadTimeCutoffMs` + `computeStudioHudLeadTime` / `computeCueSchedulingCutoff` | w2 test 7 (4/4 and 7/8 units), test 8, test 13 (HTTP: 875 ms, 0.4375 bars, `nextSafeBar` 6) | test 13 (same computed values) | test 13 (`hud --beat-phase 0.25`, same computed values) |
| Group op | `hosted_bundle_schedule` / `bundle` | w2 test 8 (atomicity: invalid mix/draft → nothing stored; one command), test 13 | test 13 | test 13 (`bundle` alias) |
| Cue replace | `hosted_cue_replace` / `cue-replace` | w2 test 8 (cutoff both sides, `cue_locked`, `cue_not_found`, replay), test 15 (lost-reply replay), test 13 | test 13 | test 13 (`cue-replace` alias) |
| Cue cancel | `hosted_cue_cancel` / `cue-cancel` | w2 test 8, test 13 | test 13 | test 13 (`cue-cancel` alias) |
| Recover | `hosted_take_control go_back` / `take-control go_back` | w2 test 16 (see below) | test 13 | test 13 (`take-control go_back`) |
| Preview | `hosted_cue_preview` / `preview` | w2 test 8 (isolated, determinism, no master track), test 13 | test 13 | test 13 (`preview` alias) |
| Timeline | `live-cli timeline --log` | **none — no MCP tool by design** (catalogue stays 32 per DS-CH2) | **none** | w2 tests 13 and 14 |

`docs/STUDIO_COMPATIBILITY.md` §A/§D records the same mapping for every command.

## Test 13 (parity) — what the three paths now execute

`test_dj4_deepseek_w2.ts` → "HTTP MCP, stdio mcp-server.mjs and live-cli.mjs parity: same HUD, deck transition and Strudel bundle" (the node suite runs it through `tools/studio-hosted/tests/parity.test.mjs`):

- **HUD + lead time:** HTTP, stdio and CLI `hud --beat-phase 0.25` must be deeply equal, and each must compute `nextSafeBar: 6`, `leadTimeMs: 875`, `leadTimeBars: 0.4375`, `leadTimeCutoffMs: 50` (bar 5, beat 3, 4/4, 120 BPM).
- **Deck transition** and **Strudel bundle:** already compared (same receipts and delivered command across HTTP MCP, stdio and CLI `deck`/`bundle`).
- **Preview:** HTTP, stdio (`hosted_cue_preview`) and CLI `preview` alias return the same isolated descriptor.
- **Cue replace:** HTTP, stdio and CLI `cue-replace` replace the same queued cue (`parity-cue-1`); receipts (`requestId`, `status`, `targetBar`, `idempotencyKey`, `leadTimeMs`, `replacedRequestId`) and the delivered `perform` + `perform.v14 { kind: 'cue_control', action: 'replace', targetRequestId, source }` command are equal across the three.
- **Cue cancel:** HTTP, stdio and CLI `cue-cancel` cancel the same queued cue (`parity-cue-2`); receipts and the delivered `cue` cancel command (`cueId: 'parity-cue-2'`) are equal.
- **Take-control recovery:** HTTP, stdio and CLI `take-control go_back` submit `hosted_take_control` → pending receipt; all three deliver the identical `{ type: 'take_control', action: 'go_back', bars: 4 }` command.

## Test 16 (HTTP MCP, real hosted route) — `hosted_take_control` detail

`hosted_take_control over HTTP MCP: control scope required, idempotent receipts, go_back/start/stop/save_loop fields, one delivery and startup ack+applied`

- `go_back` (`bars: 5`) → pending receipt, explicit `requestId`, no invented `targetBar`.
- Duplicate 400 ms later with same `requestId` + command → same receipt and `expiresAt` (no TTL extension, no second command); different action with same `requestId` → `request_conflict`.
- Invalid input before storage: `action: 'dance'`, `bars: 0`, unknown field → `invalid_input`.
- Owner sync delivers exactly one command; a second pre-ack sync redelivers the same `requestId` only.
- `commandAcks: [{ status: 'scheduled' }]` + `commandUpdates: [{ status: 'applied', actualBar: 7 }]` in the same sync → both accepted; `hosted_command_status` reads `applied`/`actualBar: 7`; retry returns `applied`, same `expiresAt`; next sync does not redeliver.
- `start` passes `bpm: 128`, `bars: 32`, `checkTake: true`, `tailSeconds: 4` unchanged; ack `scheduled` + update `applied actualBar 6` in the same sync is accepted (widened `expectsCommandUpdate()` covers all `take_control` actions). `save_loop`, `stop` (`tailSeconds: 2`) delivered.
- Read-only pairing → `insufficient_scope` for `go_back` and `start` (also asserted in the v1.4 scope block, test 8).

## Verification (executed)

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts          # 25/25 (W1 8, W2 17; 16/24 at DS-CH2 acceptance)
node --test tools/studio-hosted/tests/*.test.mjs                                          # 104: 99 pass, 5 skipped, 0 fail
npx eslint test_dj4_deepseek_w2.ts                                                        # clean
npx tsc --noEmit                                                                          # 0 errores (verificado @ 14acfac)
```

## Residual limits

- **Timeline MCP/stdio test absent by design** (catalogue stays at 32 per the DS-CH2 assignment; timeline is CLI-only). Timeline CLI covers real `PerformanceTimeline.toJSON()` logs (test 14) and generic fixtures (test 13); CH0.03 browser instrumentation is still not wired into live take logs, so real-format logs are built by tests/tools for now.
- Real browser Performer UI, real IDE apps, real championship browser runs and real Demucs/generative engines were not executed.
- CH2.01–CH2.07 are ZCode's tasks in the plan; the surfaces above are exercised through DS-W2's `hosted_studio_hud`/`hosted_bundle_schedule`/`hosted_cue_*` and the real hosted route. If ZCode's server work changes tool names or adds a dedicated recover tool, this table must be refreshed.
