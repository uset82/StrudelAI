# studio-hosted: HTTP + MCP clients for the hosted Studio API

Clients for the hosted Studio session API (`/api/studio/v1`), developed against a
**simulated server** included here so nothing waits on the real backend (or its
Antigravity runtime). This folder is self-contained: zero runtime dependencies,
runs on stock Node >= 18. It does not modify the Next.js server, the local CLI
(`tools/studio-cli.ts`) or the local MCP server (`tools/studio-mcp.ts`).

## Contract

Base path: `/api/studio/v1`. Auth: `Authorization: Bearer <token>`. Envelope:
`{ "ok": true, "result": ... }` or `{ "ok": false, "error": { "code", "message", ... } }`.

| Route | Method | Purpose |
| --- | --- | --- |
| `/sessions/{id}/project` | GET | Project snapshot: `revision` + `tracks`, where **track values are plain text** (`tracks.bass` is the Strudel source string) |
| `/sessions/{id}/drafts` | POST | Propose a single-track draft: `{ requestId, trackId, baseRevision, source }` |
| `/sessions/{id}/requests/{requestId}` | GET | Read a draft request status |

### Statuses and application

Draft statuses are `pending`, `staged`, `rejected` and `expired`. **There is no
applied status.** pending and staged never mean applied on their own; rejected and
expired are terminal and never apply.

Application is checked by reading the NEW revision: an open draft (pending/staged)
whose `baseRevision` is behind the current project revision has been applied. The
client exposes this as `isApplied(requestId)`, which reads the request and the
project and derives `applied`. Any stray server-sent `applied` field is stripped
from client views, so a broken server cannot smuggle application state.

### Error codes

Contract codes: `unauthorized` (401, missing/invalid token), `insufficient_scope`
(403, read-only token trying to write, or a session the token cannot access),
`request_conflict` (409, same `requestId` used with a different payload) and
`revision_conflict` (409, stale `baseRevision`; carries `currentRevision`).

Auxiliary codes outside the draft flow: `not_found` (404), targeted `invalid_*`
validation codes (400), plus client-side `unavailable` (unreachable / timeout /
disconnect), `invalid_reply`, `track_missing` and `config_invalid`.

Retrying the **same** draft (same `requestId` + same payload) is idempotent and
replays the current state; it is never rejected as stale.

## Files

| File | Purpose |
| --- | --- |
| `contract.mjs` | Routes, field rules, statuses, `deriveApplied` (revision-based), draft validation |
| `http-client.mjs` | `StudioHostedHttpClient`: `getProject()`, `getBass()`, `proposeDraft()`, `getRequest()`, `isApplied()` |
| `mcp-server.mjs` | MCP stdio server (newline-delimited JSON-RPC 2.0) exposing 4 tools |
| `mock-server.mjs` | Simulated hosted server (in-memory) + CLI; `/_mock/control` is a test-only fixture |
| `demo.mjs` | End-to-end walkthrough against the simulator |
| `tests/` | `node:test` suites + optional official-SDK conformance check |
| `examples/` | VS Code and Cursor MCP configuration examples |

## Run the simulated server

```sh
node tools/studio-hosted/mock-server.mjs --port 8431 \
  --token hosted-demo-token --read-only-token hosted-demo-readonly --session demo-session
```

The write token can read and propose; the read-only token can only read
(`insufficient_scope` on POST `/drafts`).

## Test commands

Simulator test suite (38 tests — no dependencies, no build step):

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
`hosted_request_status` (status + revision-derived `applied`). Tool descriptions
state the invariant: staging never applies, and there is no applied status.

## What is tested where

**Validated against the simulator (automated):** reading project/bass from text
tracks, proposing a draft with `requestId`/`trackId`/`baseRevision`/`source`,
reading request status, the full application flow — pending and staged report
`applied:false`, applying moves the revision while the status stays open, and
`isApplied` then reports `applied:true` from the revision; superseded drafts
expire and never count as applied; rejected drafts never apply even after the
revision moves. Idempotent replay of the same draft from HTTP **and** MCP;
`unauthorized` on all routes with a bad token; `insufficient_scope` for a
read-only token (HTTP and MCP); a session the token cannot access;
`request_conflict` and `revision_conflict` (with `currentRevision`); disconnect
(refused port, mid-request socket teardown, client timeout); stray-`applied`
regression; malformed drafts; MCP handshake (`initialize`/`tools/list`/`tools/call`),
MCP protocol errors (-32700 / -32601 / -32602), MCP error surfacing as `isError`
results, and MCP disconnect. The MCP server is additionally driven by the official
`@modelcontextprotocol/sdk` client (`tests/sdk-conformance.mjs`), and the exact
launch recipes in `examples/vscode-mcp.json` and `examples/cursor-mcp.json` are
executed by the suite (`tests/ide-examples.test.mjs`): the JSON is parsed and the
server is spawned with the file's command, args and env, then driven through
handshake, tool listing, bass read, draft propose and request status. Only the
checkout-dependent script path and simulator URL are resolved at test time.

**NOT validated here:** the real hosted backend does not exist yet (the simulator
is the reference implementation for client development), and the examples have not
been exercised inside the VS Code / Cursor UI itself in this environment. To
validate manually: start the simulator, load the example config in your IDE,
confirm the server lists 4 tools, ask the agent to "read the bass track" and
"propose a bass draft", and confirm `hosted_request_status` reports `applied:false`
for pending/staged until the project revision moves past `baseRevision`.
