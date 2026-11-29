# studio-hosted: HTTP + MCP clients for the hosted Studio API

Clients for the hosted Studio session API (`/api/studio/v1`), developed against a
**simulated server** included here so nothing blocks on the real backend. This folder
is self-contained: zero runtime dependencies, runs on stock Node >= 18. It does not
modify the Next.js server, the local CLI (`tools/studio-cli.ts`) or the local MCP
server (`tools/studio-mcp.ts`).

## Contract

Base path: `/api/studio/v1`. Auth: `Authorization: Bearer <token>`. Envelope:
`{ "ok": true, "result": ... }` or `{ "ok": false, "error": { "code", "message", ... } }`.

| Route | Method | Purpose |
| --- | --- | --- |
| `/sessions/{id}/project` | GET | Project snapshot: `revision` + `tracks` (`drums`, `bass`, `melody`, `voice`, `fx`) |
| `/sessions/{id}/drafts` | POST | Propose a single-track draft: `{ requestId, trackId, baseRevision, source }` |
| `/sessions/{id}/requests/{requestId}` | GET | Read a draft request status |

### Status semantics (the invariant)

`pending` and `staged` **never** mean applied. A draft is applied only in the hosted
session after human review. The client derives `applied` from `status` alone and
ignores any server-sent `applied` boolean (`contract.mjs` → `appliedFromStatus`),
so a broken reply can never make pending look applied. There is a regression test
for exactly that.

### Error codes

`access_denied` (401/403), `stale_revision` (409, carries `currentRevision`),
`duplicate_request` (409, same requestId used with a different payload),
`session_not_found`, `request_not_found`, `invalid_request_id`, `invalid_track`,
`invalid_base_revision`, `invalid_source`, `invalid_request`, `invalid_json`,
`method_not_allowed`, plus client-side `unavailable` (unreachable / timeout /
disconnect), `invalid_reply`, `track_missing`, `config_invalid`.

Retrying the **same** draft (same `requestId` + same payload) is idempotent and
replays the current state; it is never rejected as stale.

## Files

| File | Purpose |
| --- | --- |
| `contract.mjs` | Routes, field rules, `appliedFromStatus` invariant, draft validation |
| `http-client.mjs` | `StudioHostedHttpClient`: `getProject()`, `getBass()`, `proposeDraft()`, `getRequest()` |
| `mcp-server.mjs` | MCP stdio server (newline-delimited JSON-RPC 2.0) exposing 4 tools |
| `mock-server.mjs` | Simulated hosted server (in-memory) + CLI; `/_mock/control` is a test-only fixture |
| `demo.mjs` | End-to-end walkthrough against the simulator |
| `tests/` | `node:test` suites + optional official-SDK conformance check |
| `examples/` | VS Code and Cursor MCP configuration examples |

## Run the simulated server

```sh
node tools/studio-hosted/mock-server.mjs --port 8431 --token hosted-demo-token --session demo-session
```

## Test commands

Simulator test suite (34 tests — no dependencies, no build step):

```sh
node --test "tools/studio-hosted/tests/*.test.mjs"
```

Walkthrough demo:

```sh
node tools/studio-hosted/demo.mjs
```

Optional: conformance against the official `@modelcontextprotocol/sdk` client
(already a repo dependency — run from the repo root with `node_modules` installed):

```sh
node tools/studio-hosted/tests/sdk-conformance.mjs
```

## Connect an IDE (examples)

Start the simulated server first (command above), then use one of:

- **VS Code** — copy [`examples/vscode-mcp.json`](examples/vscode-mcp.json) to
  `.vscode/mcp.json` (uses `${workspaceFolder}`).
- **Cursor** — copy [`examples/cursor-mcp.json`](examples/cursor-mcp.json) to
  `.cursor/mcp.json` in the project (or `~/.cursor/mcp.json`) and adjust the
  absolute path.

MCP tools exposed: `hosted_project_read`, `hosted_bass_read`, `hosted_draft_propose`,
`hosted_request_status`. Tool descriptions state the invariant: staging never applies.

## What is tested where

**Validated against the simulator (automated):** reading project/bass, proposing a
draft with `requestId`/`trackId`/`baseRevision`/`source`, reading request status,
pending→staged→applied lifecycle with `applied:false` until `applied`, idempotent
replay of the same draft from HTTP **and** MCP, `access_denied` on all routes,
`stale_revision` with `currentRevision`, disconnect (refused port, mid-request
socket teardown, client timeout), the lying-`applied` invariant, malformed drafts,
MCP handshake (`initialize`/`tools/list`/`tools/call`), MCP protocol errors
(-32700 / -32601 / -32602), MCP error surfacing as `isError` results, and MCP
disconnect. The MCP server is additionally driven by the official
`@modelcontextprotocol/sdk` client (`tests/sdk-conformance.mjs`), and the exact
launch recipes in `examples/vscode-mcp.json` and `examples/cursor-mcp.json` are
executed by the suite (`tests/ide-examples.test.mjs`): the JSON is parsed and the
server is spawned with the file's command, args and env, then driven through
handshake, tool listing, bass read, draft propose and request status. Only the
checkout-dependent script path and simulator URL are resolved at test time.

**NOT validated here:** a real hosted backend does not exist yet, and the examples
have not been exercised inside the VS Code / Cursor UI itself in this environment.
To validate manually: start the simulator, load the example config in your IDE,
confirm the server lists 4 tools, ask the agent to "read the bass track" and
"propose a bass draft", and confirm `hosted_request_status` reports
`applied:false` for `pending`/`staged`.
