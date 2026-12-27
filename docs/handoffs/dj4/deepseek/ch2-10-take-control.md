# DeepSeek CH2.10 groundwork — `hosted_take_control` over HTTP MCP and CLI `take-control`

**Status:** groundwork; **CH2.10 not formally claimed as delivered** (no CH2.10 assignment message received). The plan lists CH2.10 as depending on CH2.01–CH2.07 (server side), which are not yet on this branch; this pass closes the one part that already existed in the DeepSeek lane but had no direct behavioural evidence: the recovery/take-control tool.

## What was added

### `test_dj4_deepseek_w2.ts` — test 16 (HTTP MCP, real hosted route)

`hosted_take_control over HTTP MCP: control scope required, idempotent receipts, go_back/start/stop/save_loop fields, one delivery and startup ack+applied`

Against the real hosted route (`createHostedPairingNextRoute` + `FileHostedPairingStore`) and the real 32-tool MCP server:

- `go_back` with `{ requestId, action: 'go_back', bars: 5 }` → pending receipt, explicit `requestId` preserved, no invented `targetBar`, `expiresAt` present.
- Duplicate submission 400 ms later with the same `requestId` and command → same receipt, same `expiresAt` (no TTL extension, no second command); same `requestId` with a different action → `request_conflict`.
- Invalid input rejected before storing: `action: 'dance'`, `bars: 0`, unknown field → `invalid_input`.
- Owner sync delivers exactly one `take_control` command (`action: 'go_back'`, `bars: 5`); a second pre-ack sync redelivers the same `requestId` (at-least-once), never a duplicate move.
- Recovery completion: `commandAcks: [{ status: 'scheduled' }]` + `commandUpdates: [{ status: 'applied', actualBar: 7 }]` in the same sync → both accepted; `hosted_command_status` reads `applied`/`actualBar: 7`; a retry of the original call returns `applied` with the same `expiresAt`; the next sync does not redeliver.
- `start` passes `bpm: 128`, `bars: 32`, `checkTake: true`, `tailSeconds: 4` through unchanged; ack `scheduled` + update `applied actualBar 6` in the same sync is accepted (this exercises the DS-W2 widening of `expectsCommandUpdate()` to **all** `take_control` actions, not only `go_back`).
- `save_loop` and `stop` (`tailSeconds: 2`) are delivered with their fields.
- Read-only pairing (`scopes: ['read']`): `hosted_take_control` → `insufficient_scope` for both `go_back` and `start`.
- `hosted_take_control` is also asserted as `insufficient_scope` in the existing scope-enforcement block of the v1.4 tools test (test 8).

### `test_dj4_deepseek_w2.ts` — parity test (test 13) CLI alias

`live-cli.mjs take-control go_back --request-id parity-take-goback --bars 4` on the CLI bridge → pending receipt with that `requestId`, delivered command `{ type: 'take_control', action: 'go_back', bars: 4 }` to the paired owner. That gives the alias both an MCP test (test 16) and a CLI test (test 13).

### Docs updated

- `docs/STUDIO_COMPATIBILITY.md`: table A row 21 (`hosted_take_control`) is now **verificado** with the executed evidence above; limits note replaced accordingly; W1+W2 evidence count updated to 24/24; `tsc` line updated to the current repo-wide fact (only another lane's WIP fails).
- `docs/STUDIO_IDE_GUIDE.md`: evidence count 24/24; limits list now says `hosted_take_control` is covered over HTTP MCP and CLI, while the real browser Performer UI was not launched.
- `docs/STUDIO_SWITCHES.md`: section F.5 evidence count 24/24 and same clarification.
- `docs/handoffs/dj4/deepseek/ch2-client-contract.md`: addendum after review.

## Verification (executed)

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w2.ts                                  # 16/16
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts          # 24/24
node --test tools/studio-hosted/tests/*.test.mjs                                          # 104: 99 pass, 5 skipped, 0 fail
npx eslint test_dj4_deepseek_w2.ts                                                        # clean
npx tsc --noEmit                                                                          # only test_dj4_opencode_w1.ts (other lane, WIP)
```

## What still belongs to CH2.10 and is not done here

Plan wording: "CLI + MCP stdio expose the state view (CH2.01), lead time (CH2.02), group op (CH2.03), cue replace/cancel/recover (CH2.04), preview (CH2.06) and timeline (CH0.04). — Done when: each has a CLI test and an MCP test."

- **Done / covered now:** `hosted_take_control` via MCP (test 16) and CLI `take-control` (test 13); cue replace/cancel and preview via HTTP MCP, stdio bridge and CLI (test 13 + W2 tests); timeline via `live-cli timeline` tests 13/14 (CLI only; no MCP tool, catalogue stays 32 — pending supervisor decision).
- **Waiting on the server side:** state view (CH2.01), lead time (CH2.02), group op (CH2.03), and a dedicated cue recover beyond `hosted_take_control go_back` (CH2.04) are not on this branch yet; no tool names exist to expose in CLI/stdio. Once CH2.01–CH2.07 land, CH2.10 needs a CLI test + MCP test per new surface.
- **Not run:** real browser Performer UI for take control; real IDE apps.
