# studio-hosted: HTTP + MCP clients for the hosted Studio API

Clients for the hosted Studio session API (`/api/studio/v1`, contract v1 plus the
v1.1 perform commands and the v1.2 lane/DJ/multi-track/range-draft additions), developed
against a **simulated server** included here so nothing waits on the real backend. The
simulator mirrors the committed server (`codex/antigravity-hosted-pairing`,
`src/lib/studio/hosted`). This folder is self-contained (zero runtime dependencies,
Node >= 18) and does not modify the Next.js server, the local CLI or the local MCP.

## Contract (v1 + v1.1 + v1.2)

Envelope: `{ok:true,result}` / `{ok:false,error:{code,message}}`.

| Channel | Route | Scope | Purpose |
| --- | --- | --- | --- |
| IDE | `POST /pair/redeem {code}` | — | Single-use code → `{sessionId, token, scopes, expiresAt}`; replay → `invalid_pair_code` |
| IDE | `GET /sessions/{id}/project` | `read` | `{revision, tracks, arrangement?, ssnn?, voice?, mixer?, dj?}` — **track values are plain text**; shared lanes appear only while the browser shares them |
| IDE | `POST /sessions/{id}/drafts` | `draft` | `{requestId, trackId, baseRevision, source}` → receipt `pending` |
| IDE | `GET /sessions/{id}/requests/{requestId}` | `draft` | Receipt (unknown → `request_not_found`) |
| IDE | `POST /sessions/{id}/<arrange\|ssnn\|voice\|mixer\|dj>-drafts` | `draft` | v1.2 lane parity: `{requestId, plan}` → receipt `pending`; stale `plan.baseRevision` → `revision_conflict`; unshared lane → `<lane>_unavailable` |
| IDE | `POST /sessions/{id}/multi-track-drafts` | `draft` | v1.2 batch: `{requestId, baseRevision, edits:[{trackId, source}]}` with two to five distinct tracks |
| IDE | `POST /sessions/{id}/range-drafts` | `draft` | v1.2 range: `{requestId, trackId, baseRevision, start, end, expected, replacement}`; exact UTF-16 slice, result must fit 4096 characters; mismatch → `range_conflict` |
| IDE | `POST /sessions/{id}/commands` | `perform` | v1.1 `{type:'transport', action:'start'\|'stop'}` or v1.2 DJ commands (see below) → receipt `pending` (short TTL) |
| IDE | `GET /sessions/{id}/commands/{requestId}` | `perform` | Command receipt (unknown → `request_not_found`) |
| Browser | `POST /pair/start {scopes, snapshot}` | owner | Exact `Origin` required → `{sessionId, ownerToken, code, expiresAt}`; the snapshot may carry the shared lanes |
| Browser | `POST /owner/{id}/sync {snapshot, ack?, commandAck?, commandUpdate?}` | owner | Publish snapshot/lanes, deliver one draft and one command at a time, ack drafts/commands, end a scheduled transition |
| Browser | `POST /owner/{id}/revoke` | owner | Kills the session; IDE calls → `unauthorized` |

IDE routes reject any `Origin` header; browser routes demand the exact allowed one.
The client token exists only in the redeem reply and then in process memory.

### Receipts and statuses

Receipts are `{requestId, status, expiresAt, reason?, diagnostics?}` — **no
baseRevision, no applied**. Draft statuses: `pending | staged | rejected | expired`.

- `pending` → `rejected` when the browser revision moved before the ack
  (reason: "The browser project changed before the draft was acknowledged.").
- `pending` → `expired` by time (draft TTL, default 30 s on the real server).
- `staged` **stays staged** across revision moves.
- One pending draft per session across all kinds: a second one → `draft_pending` (409).
- v1.2 rejects may carry up to 10 `diagnostics {line, column, message, trackId?}`;
  a multi-track rejection names the failing track.

### Perform commands (v1.1 transport + v1.2 DJ, `perform` scope)

`POST /sessions/{id}/commands` queues a short-lived command (default TTL 10 s on the
real server); it never mutates tracks or revision. The browser receives at most one
command per sync (`command`, with the remaining `ttlMs`) and answers with
`commandAck {requestId, status:'scheduled'|'rejected', reason?}`; the sync reply then
carries `commandAckResult {requestId, accepted}`.

v1.2 commands are `{type:'dj', action:'play', deck:'A'|'B'}`,
`{type:'dj', action:'perform_transition', planRequestId}` and `{type:'dj', action:'stop'}`.
A scheduled `perform_transition` is ended by the browser with
`commandUpdate {requestId, status:'completed'|'cancelled', reason?}`.

- Command statuses: `pending | scheduled | rejected | expired | completed | cancelled`.
  Only `scheduled` means the browser accepted it; `rejected` and `expired` never run.
  `completed`/`cancelled` exist only for a scheduled `perform_transition`.
- A rejection needs a known reason (`user_action_required`, `late`, `plan_not_ready`,
  `deck_not_playing`, `not_shared`); a scheduled ack takes none.
- `pending` → `expired` by time. Late or replayed acks return `accepted:false`
  (at-most-once execution).
- Identical submits (same `requestId`, same command) replay the receipt; different
  content → `request_conflict` (409). Without `perform` scope → `insufficient_scope`.

### v1.2 lane parity, shared DJ and multi-track drafts

The browser shares a lane by including its snapshot in `pair/start` or `owner/sync`:
`arrangement`, `ssnn`, `voice`, `mixer` (each with `revision`) or `dj` (with
`djRevision`, decks A/B, crossfader and automation). A lane draft needs that lane
shared, otherwise the server replies `<lane>_unavailable` (409).

- Non-DJ lane plans carry `plan.baseRevision`, compared with the shared lane revision;
  a stale value is `revision_conflict` (409). DJ plans name whole decks and carry no
  baseRevision.
- `hosted_dj_read` is just `GET /project` restricted to `project.dj`; while the DJ is
  not shared the client raises `dj_not_shared`.
- Multi-track drafts replace two to five **distinct** whole tracks at one
  `baseRevision`; their sources are validated together, and a rejection names the
  track. Local envelope checks run in the client; the real server validates each
  plan's internals and each Strudel source.
- Range drafts replace the exact UTF-16 text at `[start, end)` of one track at
  `baseRevision` (`expected` must match that slice). Server order: `invalid_input`;
  an identical retry replays the receipt and a reused `requestId` with different
  content is `request_conflict` (deduplication comes before the checks below); then
  `revision_conflict`; then `range_conflict`; then `invalid_draft` (spliced track over
  4096 characters or failed validation); finally `draft_pending`. The browser receives
  `kind: "range"` and rechecks the slice on its own track before staging.

### Receta: propuesta multipista desde un IDE ya emparejado (v1.2)

Requisitos: sesión ya emparejada con permiso `draft` y el navegador compartiendo el
proyecto. Sirve para cualquier revisión, no solo la del ejemplo.

1. Lee la revisión actual con `hosted_project_read`: el valor que cuenta es su campo
   `revision`. Es la única base válida para una propuesta nueva.
2. Abre el ejemplo [multi-track-draft.json](examples/multi-track-draft.json) y copia
   sus `edits` (batería y bajo). **No** copies su `baseRevision` ni su `requestId`:
   son ficticios.
3. Envía `hosted_multi_draft_propose` con este JSON completo y válido. Sus `edits` ya
   son los del ejemplo D5; sustituye `4` por la `revision` que acabas de leer y
   `quickstart-1` por un `requestId` nuevo:

   ```json
   {
     "baseRevision": 4,
     "requestId": "quickstart-1",
     "edits": [
       {
         "trackId": "drums",
         "source": "s(\"bd sd bd sd\")"
       },
       {
         "trackId": "bass",
         "source": "note(\"e2 e2 g2 b2\").s(\"triangle\")"
       }
     ]
   }
   ```

4. Consulta el recibo de ese `requestId` con `hosted_request_status`.

Interpretación:

- `staged` significa que el navegador recibió la propuesta para revisión humana.
  **No** la aplica y **no** reproduce audio: el Apply es un gesto del músico en el
  navegador.
- `revision_conflict` (409) significa que la base quedó vieja. Vuelve al paso 1,
  revisa si la intención sigue teniendo sentido con la revisión nueva y usa un
  `requestId` **nuevo**. No rebases ni reintentes automáticamente el anterior.
- Un `requestId` solo se repite para reintentar exactamente el mismo contenido; si
  cambia la propuesta, usa uno nuevo.
- `pending` es solo cola; `staged` no es aplicado. Verifica la aplicación releyendo
  la revisión y las pistas, nunca con un estado inventado.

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
`range_conflict` (409, `expected` or offsets do not match the current track) ·
`draft_pending` (409) · `invalid_ack` (409) · `invalid_draft` (422, source fails
the server-side Strudel validation) · `invalid_input` (400) ·
`request_not_found` (404) · `session_limit`/`rate_limited` (429) ·
`arrangement_unavailable`/`ssnn_unavailable`/`voice_unavailable`/`mixer_unavailable`/
`dj_unavailable` (409, lane not shared). Client-side additions: `not_paired`,
`config_invalid`, `unavailable`, `invalid_reply`, `track_missing`,
`invalid_transport_action`, `invalid_lane`, `invalid_plan`, `invalid_edits`,
`invalid_range`, `invalid_deck`, `invalid_dj_action`, `invalid_plan_request_id`,
`dj_not_shared`.

Retrying the **same** draft (same `requestId` + same payload) is idempotent and
replays the receipt; it is never rejected as stale.

### Client transport rules

`baseUrl` must be `https://` anywhere or plain `http://` on loopback only
(`127.0.0.1`, `localhost`, `[::1]`); redirects are never followed; no `Origin`
header is ever sent by the client.

## Files

| File | Purpose |
| --- | --- |
| `contract.mjs` | Routes, receipts, `deriveApplied` (three-valued), `validateBaseUrl`, v1.1/v1.2 envelope validators and `validateRangeRequest`/`spliceRange` |
| `http-client.mjs` | `StudioHostedHttpClient`: `redeem()`, `getProject()`, `getBass()`, `proposeDraft()`, `getRequest()`, `isApplied()`, `requestTransport()`, `getCommandStatus()`, `proposeLane()`, `getDj()`, `performDj()`, `proposeMultiDraft()`, `proposeRangeDraft()` |
| `mcp-server.mjs` | MCP stdio server (newline-delimited JSON-RPC 2.0), 12 tools |
| `mock-server.mjs` | Simulated hosted server; `/_mock/control` is a test-only fixture |
| `demo.mjs` | Browser+IDE walkthrough against the simulator |
| `tests/` | `node:test` suites, live suite, official-SDK conformance |
| `examples/vscode-mcp.json` | Tokenless MCP configuration for VS Code |
| `examples/cursor-mcp.json` | Tokenless MCP configuration for Cursor |
| `examples/http-powershell.md` | HTTP walkthrough with `Invoke-RestMethod`: read bass, propose a draft, poll its status; the token comes from `$env:STUDIO_HOSTED_TOKEN` and is never written anywhere |
| `examples/draft-proposal.json` | A sendable draft proposal (`requestId`, `trackId: bass`, `baseRevision`, `source`) for models without tools, that a person can submit; validated by `tests/examples.test.mjs` |
| `examples/range-draft.json` | The shared range example: change only the last bass note (`start: 15`, `end: 17`, `expected: "e2"`, `replacement: "b1"`); validated by `tests/examples.test.mjs` and executed by `tests/range-draft.test.mjs` |

**`--token` no longer exists** on the MCP command line: any process can read another
process' arguments, so the CLI rejects `--token` outright (exit 2 with an
explanation). The test-only token travels exclusively via the
`STUDIO_HOSTED_TOKEN` environment variable, and real pairings use
`hosted_pair_redeem` at runtime.

## Test commands

```sh
# Hosted suite (99 tests; 94 run and pass, 5 live tests show as skipped without env):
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
uncommitted at the time of the run. The v1.2 rows below (lanes, DJ, multi-track and
range) are exercised against the simulator by this folder's suites; the integrated
server has its own v1.2 tests (A4/C12) but the live suite here does not drive those
routes yet.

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
| MCP: 12 herramientas, token solo en memoria, MCP stdio | ✅ (+ SDK oficial) | 🟡 mismo binario que el simulador; protocolo idéntico | ⬜ |
| v1.2 `hosted_lane_propose`: borradores de carril compartido + `<lane>_unavailable` | ✅ | 🟡 cubierto por las pruebas del servidor v1.2 (A2/A3); no en live suite | ⬜ |
| v1.2 `hosted_dj_read`, snapshot DJ en `/project` y `dj_not_shared` | ✅ | 🟡 cubierto por las pruebas del servidor v1.2; no en live suite | ⬜ |
| v1.2 `hosted_dj_perform`: play/transición/stop, `completed`/`cancelled` y motivos de rechazo | ✅ | 🟡 cubierto por las pruebas del servidor v1.2; no en live suite | ⬜ |
| v1.2 `hosted_multi_draft_propose`: 2–5 pistas, `kind:multi_track` y diagnósticos por pista | ✅ | 🟡 cubierto por las pruebas del servidor v1.2; no en live suite | ⬜ |
| v1.2 `hosted_range_draft_propose`: `range-drafts`, `range_conflict`/`invalid_draft` y `kind:range` | ✅ | 🟡 A4 en las pruebas del servidor y test live añadido; no ejecutado aquí sin URL | ⬜ |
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
   lists **12 tools** (`hosted_pair_redeem`, `hosted_project_read`, `hosted_bass_read`,
   `hosted_draft_propose`, `hosted_request_status`, `hosted_transport`,
   `hosted_command_status`, `hosted_lane_propose`, `hosted_dj_read`,
   `hosted_dj_perform`, `hosted_multi_draft_propose`,
   `hosted_range_draft_propose`).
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
  `pending → scheduled/rejected/expired` and the v1.2 DJ lifecycle; the live suite does
  not submit commands yet.
- v1.2 lane/DJ/multi-track against the real server: this folder's suites
  exercise them on the simulator; the integrated server has its own v1.2 tests but the
  live suite here does not drive those routes yet. Range additionally has a live test
  (`live.test.mjs`) ported from the original D9 commit; it was **not executed here**
  because no `STUDIO_HOSTED_LIVE_URL` was available, so it appears as skipped.
- Simulator approximations: the standalone `mock-server.mjs` validates request
  envelopes, revisions, and range bounds/slices, not full Strudel compilation or
  lane-plan internals (full validation runs in the real integrated server).
