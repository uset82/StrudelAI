# studio-hosted: HTTP + MCP clients for the hosted Studio API

Clients for the hosted Studio session API (`/api/studio/v1`, contract v1 plus the
v1.1 perform-command addition), developed against a **simulated server** included
here so nothing waits on the real backend. The simulator mirrors the committed server
(`codex/antigravity-hosted-pairing`, `src/lib/studio/hosted`). This folder is
self-contained (zero runtime dependencies, Node >= 18) and does not modify the
Next.js server, the local CLI or the local MCP.

## Contract (v1)

Envelope: `{ok:true,result}` / `{ok:false,error:{code,message}}`.

| Channel | Route | Scope | Purpose |
| --- | --- | --- | --- |
| IDE | `POST /pair/redeem {code}` | — | Single-use code → `{sessionId, token, scopes, expiresAt}`; replay → `invalid_pair_code` |
| IDE | `GET /sessions/{id}/project` | `read` | `{revision, tracks}` — **track values are plain text** |
| IDE | `POST /sessions/{id}/drafts` | `draft` | `{requestId, trackId, baseRevision, source}` → receipt `pending` |
| IDE | `GET /sessions/{id}/requests/{requestId}` | `draft` | Receipt (unknown → `request_not_found`) |
| IDE | `POST /sessions/{id}/commands` | `perform` | `{requestId, command:{type:'transport', action:'start'\|'stop'}}` → receipt `pending` (short TTL) |
| IDE | `GET /sessions/{id}/commands/{requestId}` | `perform` | Command receipt (unknown → `request_not_found`) |
| Browser | `POST /pair/start {scopes, snapshot}` | owner | Exact `Origin` required → `{sessionId, ownerToken, code, expiresAt}` |
| Browser | `POST /owner/{id}/sync {snapshot, ack?, commandAck?}` | owner | Publish snapshot, deliver/ack drafts and one perform command at a time |
| Browser | `POST /owner/{id}/revoke` | owner | Kills the session; IDE calls → `unauthorized` |

IDE routes reject any `Origin` header; browser routes demand the exact allowed one.
The client token exists only in the redeem reply and then in process memory.

### Receipts and statuses

Receipts are `{requestId, status, expiresAt, reason?}` — **no baseRevision, no
applied**. Statuses: `pending | staged | rejected | expired`.

- `pending` → `rejected` when the browser revision moved before the ack
  (reason: "The browser project changed before the draft was acknowledged.").
- `pending` → `expired` by time (draft TTL, default 30 s on the real server).
- `staged` **stays staged** across revision moves.
- One pending draft per session: a second one → `draft_pending` (409).

### Perform commands (v1.1, `perform` scope)

`POST /sessions/{id}/commands` queues a short-lived transport command (default TTL
10 s on the real server); it never mutates tracks or revision. The browser receives
at most one command per sync (`command`, with the remaining `ttlMs`) and answers with
`commandAck {requestId, status:'scheduled'|'rejected', reason?}`; the sync reply then
carries `commandAckResult {requestId, accepted}`.

- Command statuses: `pending | scheduled | rejected | expired`. Only `scheduled`
  means the browser accepted it; `rejected` and `expired` never run.
- `pending` → `expired` by time. Late or replayed acks return `accepted:false`
  (at-most-once execution).
- Identical submits (same `requestId`, same action) replay the receipt; different
  content → `request_conflict` (409). Without `perform` scope → `insufficient_scope`.

### Application detection (no applied status exists)

`staged` is NOT applied. The client answers "was MY draft applied?" with
`isApplied(requestId)` — three-valued:

- **`true`** only when ALL hold: the receipt is still open (`pending`/`staged`),
  the published revision moved past the proposed `baseRevision`, AND the published
  `tracks[trackId]` equals the proposed `source`.
- **`false`** when it clearly did not happen (terminal status, revision unchanged,
  or the track does not match — e.g. a revision bump caused by an edit in another
  track).

The track comparison is done in **canonical form** (`canonicalStudioSource`): the
browser stores `"expr:" +` the validator-normalized source (double quotes, `m("…")`
inside `note(…)`, re-printed numbers, `silence` → `s("~")`), never the literal
proposal. Reference pairs generated with the real validator live in
`tests/fixtures/canonical-pairs.json` (regenerate with
`npx tsx tools/studio-hosted/tests/fixtures/generate-canonical-pairs.ts`).
- **`null`** when this process never proposed that `requestId`: unknown, never a
  guess. The proposal memory (`requestId → {trackId, baseRevision, source}`) lives
  in the client process (HTTP process or MCP process) and is lost on restart.

Any stray server-sent `applied` field is stripped from client views.

### Error codes

`unauthorized` (401) · `invalid_pair_code` (401) · `insufficient_scope` (403,
read-only token or inaccessible context) · `invalid_origin` (403) ·
`request_conflict` (409, requestId reused with a different payload) ·
`revision_conflict` (409, stale baseRevision or non-monotonic snapshot) ·
`draft_pending` (409) · `invalid_ack` (409) · `invalid_draft` (422, source fails
the server-side Strudel validation) · `invalid_input` (400) ·
`request_not_found` (404) · `session_limit`/`rate_limited` (429). Client-side
additions: `not_paired`, `config_invalid`, `unavailable`, `invalid_reply`,
`track_missing`, `invalid_transport_action`.

Retrying the **same** draft (same `requestId` + same payload) is idempotent and
replays the receipt; it is never rejected as stale.

### Client transport rules

`baseUrl` must be `https://` anywhere or plain `http://` on loopback only
(`127.0.0.1`, `localhost`, `[::1]`); redirects are never followed; no `Origin`
header is ever sent by the client.

## Files

| File | Purpose |
| --- | --- |
| `contract.mjs` | Routes, receipts, `deriveApplied` (three-valued), `validateBaseUrl` |
| `http-client.mjs` | `StudioHostedHttpClient`: `redeem()`, `getProject()`, `getBass()`, `proposeDraft()`, `getRequest()`, `isApplied()`, `requestTransport()`, `getCommandStatus()` |
| `mcp-server.mjs` | MCP stdio server (newline-delimited JSON-RPC 2.0), 7 tools |
| `mock-server.mjs` | Simulated hosted server; `/_mock/control` is a test-only fixture |
| `demo.mjs` | Browser+IDE walkthrough against the simulator |
| `tests/` | `node:test` suites, live suite, official-SDK conformance |
| `examples/vscode-mcp.json` | Tokenless MCP configuration for VS Code |
| `examples/cursor-mcp.json` | Tokenless MCP configuration for Cursor |
| `examples/http-powershell.md` | HTTP walkthrough with `Invoke-RestMethod`: read bass, propose a draft, poll its status; the token comes from `$env:STUDIO_HOSTED_TOKEN` and is never written anywhere |
| `examples/draft-proposal.json` | A sendable draft proposal (`requestId`, `trackId: bass`, `baseRevision`, `source`) for models without tools, that a person can submit; validated by `tests/examples.test.mjs` |

**`--token` no longer exists** on the MCP command line: any process can read another
process' arguments, so the CLI rejects `--token` outright (exit 2 with an
explanation). The test-only token travels exclusively via the
`STUDIO_HOSTED_TOKEN` environment variable, and real pairings use
`hosted_pair_redeem` at runtime.

## Test commands

```sh
# Simulator suite (68 tests; 4 live tests show as skipped without env):
npm run test:studio-hosted

# Live suite against ANY real server (skipped without the URL):
STUDIO_HOSTED_LIVE_URL=http://127.0.0.1:43762 \
  node --test tools/studio-hosted/tests/live.test.mjs

# Walkthrough against the simulator:
node tools/studio-hosted/demo.mjs

# Official @modelcontextprotocol/sdk client conformance (repo root, node_modules):
node tools/studio-hosted/tests/sdk-conformance.mjs

# Run the simulated server for IDE experiments:
node tools/studio-hosted/mock-server.mjs --port 8431
```

## Compatibility matrix

Legend: ✅ automated green · 🟡 automated green with documented caveats · ⬜ not tested.

"Servidor real local": contract read from `codex/antigravity-hosted-pairing` (commit
`d526a6d` at read time); the live suite ran against the instance already listening on
`127.0.0.1:43762`, whose worktree was at `00ee1f1` with `src/lib/studio/hosted/index.ts`
uncommitted at the time of the run.

| Capability | Simulador | Servidor real local (commit) | IDE real |
| --- | --- | --- | --- |
| `pair/start` + redeem, código de un solo uso | ✅ | ✅ live suite | ⬜ |
| Leer proyecto/bajo (tracks de texto) | ✅ | ✅ live suite | ⬜ |
| Proponer borrador + recibo sin `baseRevision`/`applied` | ✅ | ✅ live suite | ⬜ |
| Reintento idéntico deduplicado | ✅ | ✅ live suite | ⬜ |
| `request_conflict` / `revision_conflict` | ✅ | ✅ live suite | ⬜ |
| `draft_pending` (un pendiente por sesión) | ✅ | 🟡 cubierto por las pruebas del servidor; no en live suite | ⬜ |
| Token solo lectura → `insufficient_scope` | ✅ | ✅ live suite | ⬜ |
| Acuse `staged`/`rejected` del navegador | ✅ | ✅ live suite (`staged`; `rejected` solo simulador) | ⬜ |
| Aplicación detectada por revisión + pista (sin estado `applied`) | ✅ | ✅ live suite | ⬜ |
| Regresión: staged + edición en otra pista → `applied:false` | ✅ | ✅ live suite | ⬜ |
| `applied:null` para requestId no propuestos por este proceso | ✅ | ✅ live suite | ⬜ |
| Expiración por tiempo (`pending` → `expired`) | ✅ (reloj controlado) | 🟡 requiere TTL corto en el servidor; no en live suite | ⬜ |
| Lease del navegador sin heartbeat → sesión muerta | ✅ | 🟡 cubierto por las pruebas del servidor; no en live suite | ⬜ |
| `invalid_draft` (422, validador Strudel del servidor) | 🟡 aproximación (fuente no vacía) | 🟡 cubierto por las pruebas del servidor | ⬜ |
| Revocación → `unauthorized` inmediato | ✅ | ✅ live suite | ⬜ |
| Desconexión/red (puerto cerrado, teardown, timeout) | ✅ | ⬜ solo simulador (no desconectamos el servidor real a propósito) | ⬜ |
| Comandos transport `pending` → `scheduled`/`rejected`/`expired` (scope `perform`) | ✅ | ⬜ no en live suite (cubierto por las pruebas del servidor) | ⬜ |
| Un comando por sync, acuse at-most-once y TTL corto | ✅ | ⬜ no en live suite | ⬜ |
| MCP: 7 herramientas, token solo en memoria, MCP stdio | ✅ (+ SDK oficial) | 🟡 mismo binario que el simulador; protocolo idéntico | ⬜ |
| Recetas `examples/vscode-mcp.json` y `examples/cursor-mcp.json` ejecutadas | ✅ (`tests/ide-examples.test.mjs`) | ⬜ mismo binario que el simulador | ⬜ |

"IDE real" stays unchecked until a person runs the checklist below in VS Code and
in Cursor; a written configuration is not an executed test.

## Connect an IDE (no secrets in the config)

Both examples ship without tokens: the IDE pairs at runtime with
`hosted_pair_redeem`, and the token lives only in the MCP process.

**VS Code** (`.vscode/mcp.json`, uses `${workspaceFolder}`) and **Cursor**
(`.cursor/mcp.json` in the project or `~/.cursor/mcp.json`, absolute path) —
copy [`examples/vscode-mcp.json`](examples/vscode-mcp.json) /
[`examples/cursor-mcp.json`](examples/cursor-mcp.json) and adjust paths.

Checklist to tick "IDE real" (same steps for both editors):

1. Start a server: the simulator (`node tools/studio-hosted/mock-server.mjs --port 8431`)
   or the real one, and set the example's `--base-url` accordingly.
2. Reload the window and enable the `strudel-studio-hosted` MCP server; confirm it
   lists **7 tools** (`hosted_pair_redeem`, `hosted_project_read`, `hosted_bass_read`,
   `hosted_draft_propose`, `hosted_request_status`, `hosted_transport`,
   `hosted_command_status`).
3. In the browser studio, start pairing (Track drafts panel) and copy the one-use
   code; ask the agent: "empareja con el estudio usando hosted_pair_redeem con este
   código" — confirm the answer contains `sessionId`/`scopes`/`expiresAt` and NO token.
4. Ask: "lee el bajo" (`hosted_bass_read`) y luego "propón un cambio de bajo"
   (`hosted_draft_propose`); confirm the reply status is `pending` and `applied`
   is absent/`false`, and that the browser panel shows the draft for review.
5. Approve or apply in the browser, then ask "¿se aplicó mi propuesta?"
   (`hosted_request_status`): confirm `applied:true` only after the revision moved
   AND the published bass matches, `applied:false` after an unrelated edit, and
   `null` if you ask about a draft proposed from another session.

## What is NOT covered by automation here

- The VS Code / Cursor UI integration itself (needs a human; checklist above).
- `invalid_draft` (422) against the real server: the live suite uses valid Strudel
  sources; the server's own tests cover the validator, and the simulator only
  approximates it.
- Network-level failures against the real server (we do not kill the real server
  mid-request on purpose); disconnect/timeout coverage lives in the simulator suite.
- Time-based expiry against the real server: the draft TTL is 30 s by default; the
  simulator proves the transition with a controlled clock, and a live run with a
  short `--command-ttl-ms` would cover it end to end.
- Perform commands against the real server: the simulator proves
  `pending → scheduled/rejected/expired`; the live suite does not submit commands yet.
