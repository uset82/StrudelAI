# DeepSeek CH2 handoff — client contract, parity, examples and compatibility docs (CH2.08 / CH2.09 / CH2.14, + CH2.13 support)

**Status:** CH2.08 / CH2.09 / CH2.14 **accepted** by Antigravity @ `0bcbaf5` (not integrated yet). The CH2.13 examples/matrix support and the wider Wave-2 bundle were re-reviewed and **accepted as DS-CH2** @ `b8fde3a` on 2026-12-27. Follows accepted DS-W2 `ee2f609`; integrates with Gate-2 commits `6e3fee9`, `ca151a9`.
**Lane:** `deepseek` only.

## 1. CH2.08 — Versioned client contract

Delivered first in `ee2f609`; this pass adds node-suite drift guards and examples.

- **`docs/STUDIO_CLIENT_CONTRACT.md`** — version `1.4`; transport/auth/scopes; the 32-tool catalogue with argument limits, required scope and response fields; `perform.v14` envelopes; idempotency/retry and 50 ms cutoff rules; error-code table; monitoring/latency/timeline; entry points; conformance.
- **`tools/studio-hosted/contract.mjs`** — `CLIENT_CONTRACT_VERSION = "1.4"`, `CLIENT_CONTRACT_MIN_SUPPORTED`, `V14_CLIENT_TOOLS`, `V14_MAX`, `V14_ERROR_CODES`, `V14_CONTRACT_EXAMPLES`, `V14_TOOL_ARG_KEYS`, `SEGMENTED_LATENCY_FIELDS`, `CUE_SCHEDULING_CUTOFF_MS`; `validateClientContractVersion()`, `validateV14ToolArgs()`, `clientContractSummary()`.
- **Server-schema drift guard:** the CH2.08 test in `test_dj4_deepseek_w2.ts` imports the real zod schemas from `src/lib/studio/hostedLanes.ts` (`hostedStudioHudArgsSchema`, `hostedCrateBrowseArgsSchema`, `hostedCuePreviewArgsSchema`, `hostedDeckPerformArgsSchema`, `hostedBundleScheduleArgsSchema`, `hostedCueReplaceArgsSchema`, `hostedCueCancelArgsSchema`), validates every `V14_CONTRACT_EXAMPLES[tool].args` against them, checks `V14_CLIENT_TOOLS` names/scopes against the live 32-tool catalogue, and checks that bad bounds are rejected by client and server. **`tools/studio-hosted/tests/contract.test.mjs`** runs that test from the node suite and fails on drift (it strips `NODE_TEST_CONTEXT` so the nested runner executes).
- **Copyable examples:** `tools/studio-hosted/examples/v14-tool-calls.json` (args for all seven v1.4 tools; equal to `V14_CONTRACT_EXAMPLES`), `v14-bundle-args.json`, `v14-deck-args.json`; validated by **`tools/studio-hosted/tests/v14-examples.test.mjs`**.

## 2. CH2.09 — Three-path client parity

- **Parity test:** `test_dj4_deepseek_w2.ts` → “HTTP MCP, stdio mcp-server.mjs and live-cli.mjs parity: same HUD, deck transition and Strudel bundle”.
  - Starts the **real hosted route** in-process (`createHostedPairingNextRoute` + `FileHostedPairingStore` + rate limiter + real HTTP server on `127.0.0.1:<ephemeral>`).
  - **Path 1:** `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` → `/api/studio/v1/mcp` (the `hosted/mcp.ts` route) with all 32 tools.
  - **Path 2:** spawns `tools/studio-hosted/mcp-server.mjs --base-url <local>` (auto-detected remote MCP proxy mode); `initialize` → `tools/list` (32 tools) → `hosted_pair_redeem` → `hosted_studio_hud`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_preview`.
  - **Path 3:** spawns `tools/studio-hosted/live-cli.mjs serve-remote <local> --port <free>` → pairs with `hosted_pair_redeem` → calls `hud`/`crate`/`deck`/`bundle`/`preview`/`cue-cancel` aliases.
  - Compares normalized HUDs (`measuredAt` stripped), crate browse results, preview descriptors, receipt shapes (`requestId`, `status`, `targetBar`, `action`/`deck`/`idempotencyKey`), and the **delivered commands** from each client's owner sync (deck transition and one atomic Strudel bundle with deckOps + stemOps + transition + codeEdits + mixerOps). CLI cue-cancel command (`cue` cancel) is checked separately.
- **Node-suite guard:** `tools/studio-hosted/tests/parity.test.mjs` asserts the parity test source references all three paths and executes the parity test through tsx (stripping `NODE_TEST_CONTEXT`), so `node --test "tools/studio-hosted/tests/*.test.mjs"` fails if any path drifts.

## 3. CH2.14 — Compatibility docs (every command, every IDE explicit)

- **`docs/STUDIO_COMPATIBILITY.md`** — top note + new final section «Contrato de cliente v1.4 (CH2.08 / CH2.14) — corte 2026-12-27»:
  - **Table A:** all **32 contract commands** with scope, status (`verificado` / `no probado`) and executed evidence (w2 / mcp / v12 / node). `hosted_take_control` is explicitly **no probado** for direct behaviour (catalog membership only).
  - **Table B:** IDE/client rows for **ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex** (+ VS Code): recipe, discovery (`tools/list` 32), stdio, CLI, HTTP MCP, 7 v1.4 tools, and **App real = no probado** for every row. “Shared transport” is defined; app-level untested is never written as supported.
  - Evidence commands + explicit limits.
- **`docs/STUDIO_IDE_GUIDE.md`** — new section «Hosted MCP v1.4 (contract 1.4) — per-IDE status and copyable recipes»: the same per-IDE matrix, generic stdio command, Claude Code `.mcp.json`, Codex `~/.codex/config.toml`, Cursor/VS Code templates, ZCode/WorkBuddy/DeepSeek bridge recipes, scopes/safety (50 ms cutoff, idempotency, isolated preview), evidence and untested list.
- **`docs/STUDIO_SWITCHES.md`** — new section **F** before «Volver atrás»: v1.4 env vars (`STUDIO_HOSTED_BASE_URL`, `STUDIO_LIVE_BRIDGE_PORT`, `STUDIO_HOSTED_SESSION`/`TOKEN`, `AETHER_CHAMPIONSHIP_R2_KEY` / `_FILE`, `AETHER_CHAMPIONSHIP_TOOL_NAMES`, `AETHER_BENCH_AUTOAPPROVE`, `AETHER_QA_BROWSER`, `BENCH_REVEAL_*`/`BENCH_CHAMPIONSHIP_ROUND`/`BENCH_MANIFEST_FILE`) and CLI/runner flags, each marked verified or not tested; R2 key rotation/sealing steps; rollback/disable notes.
- **Host recipes:** `tools/studio-hosted/examples/mcp-host-configs.md` (per-IDE configs + matrix), `claude-code-mcp.json`, `codex-mcp.toml`; existing `cursor-mcp.json` / `vscode-mcp.json` remain tested by `ide-examples.test.mjs`.
- **New v1.4 examples:** `tools/studio-hosted/examples/v14-cli.md`, `v14-tool-calls.json`, `v14-bundle-args.json`, `v14-deck-args.json`.

## 4. Verification (this pass, 2026-12-27)

| Command | Result |
| --- | --- |
| `npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` | **25/25 pass** at current state (24/24 at DS-CH2 acceptance; 21/21 at this delivery; W2 also asserts R2 key env override / weak-key refusal / missing-key failure) |
| `node --test "tools/studio-hosted/tests/*.test.mjs"` | **104 tests: 99 pass, 5 skipped (live URL), 0 fail** — adds `contract` (3), `parity` (2), `v14-examples` (3) to the previous 96 |
| `npx tsx --test --test-force-exit test_studio_hosted_mcp.ts` | **7/7 pass** (32 tools; Antigravity’s `6e3fee9` update confirmed) |
| `npx tsx --test --test-force-exit test_studio_hosted_v12.ts` | **14/14 pass** |
| `npx eslint` on touched/new JS/TS files | clean |
| `npx tsc --noEmit` | 0 errors (checked before this docs/examples pass on the same source tree; no TS source changed afterwards, only test assertions) |

## 5. Not tested / limitations

- Real ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex or VS Code app sessions: **not run**. Configs are templates validated statically (or against the mock server for Cursor/VS Code) and the shared transport is verified. Untested is never support.
- `hosted_take_control` direct behaviour: catalog membership only in this pass.
- Real browser championship runs, real Demucs/generative engines, per-IDE model loops: not run.
- `championship-rank.mjs` CLI flags (`--out`, `--md`, `--automated-only`) were not executed via CLI at CH2.08/CH2.14 delivery; **now verified** by W2 test 17 (post-acceptance, see `ds-ch2.md`). The ranking function and `--automated-only` option were already tested.
- `AETHER_CHAMPIONSHIP_TOOL_NAMES` and `AETHER_CHAMPIONSHIP_R2_KEY_FILE` overrides are implemented but not exercised in W2; the R2 env override is verified, the default key file is verified.
- Latency (`SegmentedLatencyBreakdown`) is computed by `live-cli timeline` from take logs; not embedded in tool receipts.

## 6. Files

Modified: `test_dj4_deepseek_w2.ts`, `docs/STUDIO_COMPATIBILITY.md`, `docs/STUDIO_IDE_GUIDE.md`, `docs/STUDIO_SWITCHES.md`.
Added: `tools/studio-hosted/tests/{contract,parity,v14-examples}.test.mjs`, `tools/studio-hosted/examples/{v14-tool-calls.json,v14-bundle-args.json,v14-deck-args.json,v14-cli.md,mcp-host-configs.md,claude-code-mcp.json,codex-mcp.toml}`, `docs/handoffs/dj4/deepseek/ch2-client-contract.md`.
No server/shared source changes; no change to `test_studio_hosted_*.ts`.

## 7. Addendum after review (CH2.10 / CH2.11 / CH0.04 groundwork)

All three CH2 tasks were **accepted** by Antigravity at `0bcbaf5` (not integrated yet). Subsequent groundwork commits in the DeepSeek lane changed two statements above:

- **`hosted_take_control` is no longer "catalog membership only".** `1da06d1` / the follow-up CH2.10 commits add test 16 in `test_dj4_deepseek_w2.ts`: `go_back` recovery, `start`/`stop`/`save_loop`, `control` scope enforcement (`insufficient_scope` with a read-only pairing), idempotent receipts (same `requestId` → same `expiresAt`, no second command; different command → `request_conflict`), one delivery, `scheduled`+`applied` in the same sync. The parity test (test 13) now runs cue replace/cancel and `take_control go_back` through HTTP MCP, stdio and CLI, and compares the computed HUD lead time. `docs/STUDIO_COMPATIBILITY.md` row 21 and the limits lists now say **verificado**; the real browser Performer UI was still not launched.
- **W1+W2 is 25/25 at current state** (W1 8, W2 17; 24/24 at DS-CH2 acceptance): adds test 14 (timeline real `PerformanceTimeline.toJSON()` format, `1da06d1`), test 15 (CH2.11 lost-reply / slow-model / interrupted-call retries, `abfeba1`) and test 16 (`hosted_take_control`, this commit). Post-acceptance: `4c6c173` extends test 14 (empty events), `c078037` adds test 17 for the `championship-rank.mjs` CLI.
- Timeline note: `live-cli timeline` reads the real `PerformanceTimeline` shape; CH0.03 browser instrumentation still does not emit it into live take logs, so the CLI consumes real-format logs built by tests/tools until CH0.03 lands. No MCP timeline tool was added (catalogue remains 32).
- Repo-wide `npx tsc --noEmit` is **0 errors** again at `14acfac` (the transient other-lane WIP that failed earlier was fixed). No DeepSeek file ever appeared in the tsc output.
