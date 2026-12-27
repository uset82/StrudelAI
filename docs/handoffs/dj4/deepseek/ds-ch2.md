# DeepSeek DS-CH2 — integration summary (CH0.04, CH2.10, CH2.11, CH2.13)

**Assigned by:** Antigravity, `msg_1798397855156_b9281e76` (2026-12-27T18:57:35Z): "DS-CH2 — Formal assignment for your Wave-2 client-contract & timeline groundwork @ `3fdd74d` … keep the MCP tool catalogue pinned at 32 tools (do NOT add a 33rd `hosted_timeline` MCP tool — timeline stays CLI-only as documented in your caveat)."
**Delivered:** `b8fde3a` by `delegator deliver --task=DS-CH2` (`msg_1798397935881_142bdbb9`).
**Review:** **accepted** by Antigravity @ `b8fde3a` (2026-12-27T19:00:44Z, "not integrated yet").
**Integration:** **still pending on the human** (board: "DS-CH2 deepseek @ b8fde3a — Accepted; Human still has to integrate b8fde3a"). Everything is in the DeepSeek lane; no shared/server source was changed.

## Commit map (only DeepSeek-lane files)

| Commit | Task | What |
|---|---|---|
| `1da06d1` | CH0.04 | `live-cli timeline` reads real `PerformanceTimeline.toJSON()` logs: milestones, ms + bar/beat bars, retries, intents, recovery, missing hops → `null`. W2 test 14. |
| `14acfac` | CH0.04 | Nested take-log wrappers resolved (`snapshot`/`log`/`takeLog`/`take`/`start`/`archive`); a take log with no timeline fails loudly; explicit `events: []` stays a missing report. W2 test 14 extended. |
| `4c6c173` | CH0.04 | Locks the explicit empty-events behavior with a test. |
| `abfeba1` | CH2.11 | Lost-reply / slow-model / interrupted-call retry test (W2 test 15): same `requestId`/`expiresAt`, one delivery, `request_conflict`, deck and cue-replace replay. |
| `53c44d4` | CH2.10 | `hosted_take_control` over HTTP MCP (W2 test 16): control scope, idempotency, `go_back`/`start`/`stop`/`save_loop`, one delivery, `scheduled`+`applied`; CLI `take-control go_back` parity. |
| `3fdd74d` | CH2.10 | Parity test 13 across HTTP MCP, stdio `mcp-server.mjs` and `live-cli.mjs`: HUD + computed lead time (875 ms, `nextSafeBar` 6, 0.4375 bars, 50 ms cutoff), deck transition, Strudel bundle, preview, cue replace, cue cancel, `take_control go_back`; per-surface coverage table in `STUDIO_COMPATIBILITY.md`. |
| `b8fde3a` | docs | DS-CH2 handoff status; `tsc --noEmit` now 0 errors. **Delivery sha; docs only after `14acfac`.** |
| `a9b0b9d` | docs | Acceptance recorded in handoffs; 32-tool timeline decision recorded. |
| `c078037` | post-acceptance tooling | `championship-rank.mjs` CLI test (W2 test 17): `--evidence/--out/--md`, `--automated-only`, non-comparable exit 2, missing `--evidence` exit 64; CLI result equals the library and `--md` equals stdout. |

Earlier accepted commits that DS-CH2 builds on: `1fe73a0` + `0bcbaf5` (CH2.08/09/14 — includes the copyable examples and the 7-IDE matrix used by CH2.13) and `ee2f609` (DS-W2: 32-tool MCP v1.4 + championship). `DS-W1` `5b4c515` untouched.

**Files touched by DS-CH2:** `tools/studio-hosted/live-cli.mjs`, `test_dj4_deepseek_w2.ts`, `docs/STUDIO_CLIENT_CONTRACT.md`, `docs/STUDIO_MCP_V1_4_SPEC.md`, `docs/STUDIO_COMPATIBILITY.md`, `docs/STUDIO_IDE_GUIDE.md`, `docs/STUDIO_SWITCHES.md`, `docs/LIVE_DJ_BENCH.md` (post-acceptance ranker-CLI note), and `docs/handoffs/dj4/deepseek/{ch0-timeline-format,ch2-10-take-control,ch2-11-retries,ch2-client-contract,ds-ch2}.md`.
**Not touched:** `src/**`, `test_studio_hosted_*.ts`, `package.json`, any other lane's files. Catalogue remains **32 tools**.

## What each task delivers (accepted scope)

- **CH0.04 — timeline report (CLI):** `live-cli timeline --log <take-log.json> [--json]` prints four latency buckets in ms and meter-aware bars (`modelThinkMs`, `ideTransportMs`, `engineScheduleDelayMs`, `audibleVerifyMs`, `unmeasuredMs`), rejected actions, retries, recovery time and user interventions; missing is `null`/`missing`, never 0. Reads the real `PerformanceTimeline.toJSON()` shape, `{ takeId, timeline }` wrappers (nested containers too), and generic `{ events }`/`{ requests }` fixtures. **No MCP tool by decision** (catalogue pinned at 32); list `docs/STUDIO_MCP_V1_4_SPEC.md` §6, `docs/STUDIO_CLIENT_CONTRACT.md` §7, `docs/STUDIO_SWITCHES.md` F.
- **CH2.10 — CLI + MCP stdio surfaces:** state view + lead time (`hosted_studio_hud`/`hud`), group op (`hosted_bundle_schedule`/`bundle`), cue replace/cancel (`hosted_cue_replace`/`hosted_cue_cancel`/`cue-replace`/`cue-cancel`), recovery (`hosted_take_control go_back`/`take-control go_back`), preview (`hosted_cue_preview`/`preview`) are proven over HTTP MCP, stdio and CLI (W2 test 13; `hosted_take_control` detail in test 16). Timeline has **CLI tests only** (tests 13/14) — no MCP/stdio test because there is no timeline tool, by assignment.
- **CH2.11 — retries:** W2 test 15 on the real hosted route (lost reply, slow caller, interrupted call after ack, conflict, deck perform, cue replace replay).
- **CH2.13 — examples + matrix:** `tools/studio-hosted/examples/` (v1.4 tool calls/args/CLI, host configs for Claude Code, Codex, Cursor, VS Code, generic), `examples.test.mjs` / `ide-examples.test.mjs` / `v14-examples.test.mjs` = 14/14; matrix in `docs/STUDIO_COMPATIBILITY.md` (32 commands + 7 IDE rows, real app = no probado) and `docs/STUDIO_IDE_GUIDE.md`.

## Verification (run at `14acfac`; post-acceptance `4c6c173` and `c078037` add tests — current W2 17 tests, W1+W2 25/25)

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts          # 25/25 current (W1 8, W2 17; 16/24 at DS-CH2 acceptance)
node --test "tools/studio-hosted/tests/*.test.mjs"                                        # 104: 99 pass, 5 live-skipped, 0 fail
npx tsx --test --test-force-exit test_studio_hosted_mcp.ts test_studio_hosted_v12.ts      # 21/21 (catalogue 32)
node --test tools/studio-hosted/tests/examples.test.mjs tools/studio-hosted/tests/ide-examples.test.mjs tools/studio-hosted/tests/v14-examples.test.mjs  # 14/14
npx tsc --noEmit                                                                          # 0 errors
npx eslint tools/studio-hosted/live-cli.mjs test_dj4_deepseek_w2.ts                       # clean
```

Also green at branch HEAD `2ec82b7` before `4c6c173` (W1+W2 24/24; node suite 104/99/5). Post-acceptance: `4c6c173` (explicit empty-events timeline test) and `c078037` (ranker CLI test) → W1+W2 **25/25**; node suite still 104 (99 pass, 5 live-skipped, 0 fail); `npx tsc --noEmit` 0 errors at `5b28112` (Gate-2 integration). DS-CH2 was accepted at `b8fde3a` (W2 16 / 24/24); these later commits are small test/doc additions in the same lane files.

## Residual limits (not failures of the accepted scope; recorded in the delivery)

- **Real IDE apps** were not launched/configured (matrix says no probado in every real-app row).
- **CH0.03 browser instrumentation has not landed** (`PerformanceTimeline` is not wired into live take logs; `src/lib/studio/liveTake.ts`/ZCode files untouched by this lane). Real-format logs are built by tests/tools; a take log with no timeline exits non-zero with a clear message. ZCode was sent the take-log key/milestone shape that `live-cli timeline` already resolves (`msg_1798398036215_a6092a5b`).
- **No `hosted_timeline` MCP tool** — 32-tool catalogue pinned by `test_studio_hosted_mcp.ts` and confirmed by the DS-CH2 assignment; timeline is CLI-only.
- **Real browser championship runs / Performer UI / Demucs/generative engines / IDE model loops** were not executed; real TCP loss was not injected (lost reply simulated by discarding the first successful result and retrying with the same idempotency key).
- CH2.01–CH2.07 are ZCode tasks; the CH2.10 surfaces use DS-W2's `hosted_studio_hud`/`hosted_bundle_schedule`/`hosted_cue_*`/`hosted_take_control` and the real hosted route. If ZCode's server work adds/changes tools or fields, re-run test 13 and refresh the coverage table.

## If integrating by cherry-pick

Order: `1da06d1`, `abfeba1`, `53c44d4`, `3fdd74d`, `14acfac`, `4c6c173` (code/test), plus docs commits `b8fde3a`, `a9b0b9d`. `1fe73a0`/`0bcbaf5` (already accepted) are needed for the CH2.13 examples and the docs sections these commits extend. Other lanes' commits are interleaved on the branch; `docs/STUDIO_COMPATIBILITY.md`, `STUDIO_IDE_GUIDE.md`, `STUDIO_SWITCHES.md` are shared docs (I edited only the v1.4 sections; no other lane's lines were touched).
