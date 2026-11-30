# Hosted Studio Pairing Server (`/api/studio/v1`)

Server-side pairing, session isolation, draft queue, Next.js route adapter, and reusable storage conformance suite for StrudelAI hosted pairing (T05).

- **Local broker untouched:** `src/lib/studio/pairing.ts` and `pairing-http.ts` remain independent for loopback use.
- **Off by default:** `src/app/api/studio/v1/[...path]/route.ts` runs on `runtime = 'nodejs'`, returns `404 { ok: false, error: { code: "not_found" } }` without `AETHER_HOSTED_PAIRING=1`, and never creates a store while disabled.
- **No secrets persisted:** `ownerToken`, `clientToken`, and single-use `code` are hashed with SHA-256 and verified in constant time. Never pass credentials in URL query strings, examples, tests, or logs.

## Frozen Common Contract v1 (`/api/studio/v1`)

All responses use `{ ok: true, result }` or `{ ok: false, error: { code, message } }` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

### IDE / External Client Routes (no CORS; `Origin` header rejected with `403`)

| Method & Path | Auth / Scope | Behavior |
| --- | --- | --- |
| `POST /api/studio/v1/mcp` | `Mcp-Session-Id` (after `initialize`) | Stateless Streamable HTTP MCP endpoint (JSON responses only, no SSE; `GET` → `405`, `DELETE` → `204`). `initialize` creates an unpaired hashed MCP session that expires in `pairTtlMs` (`2 min`). Exposes 13 tools: `hosted_pair_redeem`, `hosted_project_read`, `hosted_bass_read`, `hosted_draft_propose`, `hosted_request_status`, `hosted_transport`, `hosted_command_status`, `hosted_lane_propose`, `hosted_dj_read`, `hosted_dj_propose_set`, `hosted_dj_perform`, `hosted_multi_draft_propose`, and `hosted_range_draft_propose`. The IDE bearer token never leaves the server, and the MCP session dies on revocation or browser lease expiry. |
| `POST /api/studio/v1/pair/redeem` | None (single-use `{ code }`) | Atomically consumes the one-time pairing code and issues `{ sessionId, token, scopes, expiresAt }`. Replay or expiry returns `401 invalid_pair_code`. |
| `GET /api/studio/v1/sessions/{id}/project` | `Bearer <clientToken>`, scope `read` | Returns `{ revision, tracks: { drums, bass, melody, voice, fx } }` plus any optional shared v1.2 lane snapshots (`arrangement`, `ssnn`, `voice`, `mixer`, `dj`). |
| `POST /api/studio/v1/sessions/{id}/drafts` | `Bearer <clientToken>`, scope `draft` | Accepts `{ requestId, trackId, baseRevision, source }`. Enqueues `pending` without mutating tracks or playback. Identical retries deduplicate without creating duplicates; differing payload with same `requestId` → `409 request_conflict`; stale `baseRevision` with new `requestId` → `409 revision_conflict`; invalid Strudel → `422 invalid_draft`. |
| `POST /api/studio/v1/sessions/{id}/multi-track-drafts` | `Bearer <clientToken>`, scope `draft` | Additive v1.2 multi-track batch (`{ requestId, baseRevision, edits: [{ trackId, source }] }`, 2..5 distinct tracks, max 4096 chars/source) validated against `hostedMultiTrackDraftRequestSchema`. Enforces every v1 rule (`422 invalid_draft` if any source fails, `409 revision_conflict`, single pending `409 draft_pending`, dedup/`409 request_conflict`); delivered to the browser as `kind: "multi_track"`, with per-track `diagnostics` on rejection. |
| `POST /api/studio/v1/sessions/{id}/range-drafts` | `Bearer <clientToken>`, scope `draft` | Additive v1.2 character-range edit (`{ requestId, trackId, baseRevision, start, end, expected, replacement }`, UTF-16 offsets `0..32768`, texts up to 4096 chars) validated against `hostedRangeDraftRequestSchema` and `spliceHostedRange`. Order: `400 invalid_input`, dedup/`409 request_conflict`, `409 revision_conflict`, `409 range_conflict` when the track slice differs from `expected`, `422 invalid_draft` (with bounded `error.diagnostics` when Strudel validation fails or spliced length exceeds 4096), single pending `409 draft_pending`, and `429 session_limit`; delivered to the browser as `kind: "range"`. |
| `POST /api/studio/v1/sessions/{id}/<lane>-drafts` | `Bearer <clientToken>`, scope `draft` | Additive v1.2 lane endpoints (`arrange-drafts`, `ssnn-drafts`, `voice-drafts`, `mixer-drafts`, `dj-drafts`) validated against `src/lib/studio/hostedLanes.ts`. Requires the browser to share that lane (`409 <lane>_unavailable`), shares the single-pending queue and request cap, and enforces monotonic lane revisions. |
| `GET /api/studio/v1/sessions/{id}/requests/{requestId}` | `Bearer <clientToken>`, scope `draft` | Returns `{ requestId, status, expiresAt, reason?, diagnostics? }` (no `baseRevision` or `applied` fields) where `status` is `pending`, `staged`, `rejected`, or `expired`. **`staged` means received for browser review, never applied.** Rejected track drafts may include up to 10 `diagnostics` (`{ line, column, message }`). |

### Additive v1.1 `perform` Scope & Transport Commands (v1 unchanged)

The `perform` scope is strictly additive and opt-in: browsers only include `"perform"` in `POST /pair/start` `scopes` when the musician explicitly enables the opt-in checkbox (unchecked by default). Without `"perform"`, v1 routes and `/owner/{id}/sync` responses remain unchanged.

| Method & Path | Auth / Scope | Behavior |
| --- | --- | --- |
| `POST /api/studio/v1/sessions/{id}/commands` | `Bearer <clientToken>`, scope `perform` | Accepts `{ requestId, command: { type: "transport", action: "start" \| "stop" } }`. Enqueues `pending` with a short TTL (`performCommandTtlMs = 10_000` ms) and returns `{ requestId, status, expiresAt }`. Identical retries deduplicate without creating duplicates; differing command content with the same `requestId` → `409 request_conflict`; missing `perform` scope → `403 insufficient_scope`. Never mutates tracks or `revision`. |
| `GET /api/studio/v1/sessions/{id}/commands/{requestId}` | `Bearer <clientToken>`, scope `perform` | Returns `{ requestId, status, expiresAt, reason? }` where `status` is `pending`, `scheduled`, `rejected`, or `expired`. Missing `perform` scope → `403 insufficient_scope`. |

#### Browser Owner Sync with `perform` (`POST /api/studio/v1/owner/{id}/sync`)

- For sessions with `"perform"`, the sync response includes `command: { requestId, command, ttlMs } | null` (at most **one** unexpired pending command per sync, with remaining `ttlMs > 0`).
- The browser acknowledges a delivered command in a subsequent sync with `commandAck: { requestId, status: "scheduled" \| "rejected", reason? }`.
- The server responds with `commandAckResult: { requestId, accepted }`. **The browser only executes transport `start`/`stop` when `accepted === true`.**
- **Expiry, revocation & slow-write safety:** Expired commands (`ttlMs <= 0`) are never delivered and any late or invalid `commandAck` on a **still-authorized** session receives `200` with `commandAckResult: { requestId, accepted: false }`. Replayed acks for already finalized commands also receive `accepted: false` (at-most-once execution). By contrast, revoking the session deletes all queued/delivered commands immediately and rejects any subsequent sync, ack, or IDE call with **`401 unauthorized`** (and `404 mcp_session_not_found` for hosted MCP protocol calls). All request/command/session ID lookups strictly check own properties (`Object.hasOwn`) so prototype property names (`toString`, `constructor`, etc.) never resolve, and session/command expiry is re-evaluated against `now()` inside store mutation callbacks so slow Postgres writes or CAS retries cannot commit expired state.
- **Locked audio (`user_action_required`):** When browser audio is not unlocked, the browser acknowledges `status: "rejected", reason: "user_action_required"`. The command is finalized as `rejected` and is never re-delivered or executed later even if audio is subsequently unlocked.
- **Storage, rate limiting, and audit:** Commands are stored inside the session document (zero Postgres schema migration required), rate-limited per client HMAC key + global backup cap (`agent_command`, `agent_command_status`), and logged with redacted audit events (`command_submitted`, `command_deduplicated`, `command_status_read`, `command_delivered`, `command_acknowledged`, `command_ack_rejected`) containing no tokens, pairing codes, or raw IPs.

### Browser Owner Routes (exact configured `Origin` required; `OPTIONS` preflight allowed for `POST`)

| Method & Path | Auth | Behavior |
| --- | --- | --- |
| `POST /api/studio/v1/pair/start` | Allowed browser `Origin` | Starts a session (`{ scopes, snapshot, projectId? }`) bound to that `Origin` and returns `{ sessionId, ownerToken, code, expiresAt, pairExpiresAt }`. |
| `POST /api/studio/v1/owner/{id}/sync` | Same `Origin` + `Bearer <ownerToken>` | Refreshes browser lease, publishes monotonic snapshots, delivers pending drafts, and accepts `{ requestId, status: 'staged' \| 'rejected', reason? }` acknowledgements. |
| `POST /api/studio/v1/owner/{id}/revoke` | Same `Origin` + `Bearer <ownerToken>` | Immediately deletes the session, invalidating client tokens, unredeemed codes, and pending/staged drafts. |

## Activating the Next.js Route Locally (and Why NOT on Netlify Yet)

The App Router endpoint lives at `src/app/api/studio/v1/[...path]/route.ts` and delegates to `createHostedPairingNextRoute` (`src/lib/studio/hosted/nextRoute.ts`).

### Enable locally in development (`next dev` / `npm run dev`)

Set **server-only** environment variables (never `NEXT_PUBLIC_*`) before starting the local Next.js dev server:

```powershell
$env:AETHER_HOSTED_PAIRING = '1'
$env:AETHER_HOSTED_PAIRING_ORIGINS = 'http://localhost:3000,http://127.0.0.1:3000'
# Optional: override local dev file path (defaults to scratch/hosted-pairing-dev.json)
$env:AETHER_HOSTED_PAIRING_STORE_PATH = 'scratch/hosted-pairing-dev.json'
npm run dev
```

- Without `AETHER_HOSTED_PAIRING=1`, every request to `/api/studio/v1/...` returns `404 { "ok": false, "error": { "code": "not_found", ... } }` and never touches disk or initializes a store.
- Allowed origins are read strictly from `AETHER_HOSTED_PAIRING_ORIGINS`. `NEXT_PUBLIC_*` variables are ignored.

### Enabling with Serverless Postgres (Neon / Netlify DB)

When `AETHER_HOSTED_PAIRING=1` is set alongside `AETHER_HOSTED_PAIRING_DATABASE_URL` (or fallback `NETLIFY_DATABASE_URL`), the route automatically uses `PostgresHostedPairingStore` and `PostgresHostedRateLimiter` via `@neondatabase/serverless` over stateless HTTP (no persistent sockets):

1. Run the idempotent schema migration once per database/branch (reads `AETHER_HOSTED_PAIRING_DATABASE_URL` or `NETLIFY_DATABASE_URL` from the environment and never prints the URL):
   ```sh
   npx tsx src/lib/studio/hosted/postgresMigrate.ts
   ```
2. Set the server-only environment variables (`AETHER_HOSTED_PAIRING=1`, `AETHER_HOSTED_PAIRING_ORIGINS=<exact origins>`, `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET=<at least 16 random chars>`, and `AETHER_HOSTED_PAIRING_DATABASE_URL` or `NETLIFY_DATABASE_URL`).
3. **Fail-closed guarantees:**
   - Without `AETHER_HOSTED_PAIRING=1`, every route returns `404 not_found` without touching the database or loading `@neondatabase/serverless`.
   - In production (`NODE_ENV=production`) or any serverless runtime (`NETLIFY`, `AWS_LAMBDA_FUNCTION_NAME`, `CONTEXT`, `VERCEL`, etc.) without a DB URL, without `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` (>= 16 chars), or if tables are missing / DB is unreachable, the route returns **`503 storage_unavailable`** without falling back to local/temp files and without exposing the connection URL, secret, raw client IP, or driver details.
4. **Per-client HMAC rate limiting, global backup cap, and bounded pruning:**
   - Client identity on Netlify is read exclusively from Netlify's platform-injected `x-nf-client-connection-ip` header (which Netlify's edge strips/overwrites so clients cannot spoof it; `X-Forwarded-For` / `Client-IP` are ignored). IPv4/IPv6 values are canonicalized and hashed with HMAC-SHA256 using `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` (or an ephemeral process-local random secret in local development when unset). Raw IP addresses are never stored in Postgres, logs, or HTTP responses.
   - Each action enforces a per-client fixed-window limit (`<action>:c:<hmac>`) AND a higher global backup cap (`<action>:global`) in a **single atomic PostgreSQL CTE statement**. Per-client denials short-circuit the global CTE so one abusive IP cannot exhaust the global bucket for honest clients.
   - `PostgresHostedRateLimiter` automatically prunes expired rows from `hosted_pairing_rate_limits` in bounded batches (`LIMIT 500`, oldest `reset_at` first) on a periodic cooldown (`pruneIntervalMs = 60_000`, `pruneEveryChecks = 64` allowed checks, or once on a cold-start `pair_start`) without adding a `DELETE` query on every request.

### How `PostgresHostedPairingStore` guarantees strict concurrency over stateless HTTP

- **Single-use code redeem (`redeemByCodeHash`):** runs optimistic CAS (`UPDATE ... SET version = version + 1, pair_code_hash = NULL, client_token_hash = $4, ... WHERE session_id = $1 AND version = $9 AND pair_code_hash = $10 RETURNING version`). Under concurrent redeems, PostgreSQL matches strictly one row; the loser receives 0 rows, retries `SELECT WHERE pair_code_hash = $1`, finds nothing, and fails with `401 invalid_pair_code`.
- **Revision and deduplication CAS (`updateSession`):** every mutation increments `version` conditionally (`WHERE session_id = $1 AND version = $9 RETURNING version`) with bounded retries, preventing lost updates or duplicate `requestId` entries.
- **Strict concurrent capacity (`createSession` / `maxActiveSessions`):** a plain `WHERE (SELECT COUNT(*) ...) < $max` check is not race-safe under PostgreSQL `READ COMMITTED`, because two concurrent requests can observe the same snapshot count and both insert. Instead, `hosted_pairing_sessions` assigns each active row a `slot_index INTEGER NOT NULL CHECK (slot_index >= 0)` protected by a **`UNIQUE` index (`hosted_pairing_sessions_slot_index_uidx`)** and picks a free slot from `generate_series(0, maxActiveSessions - 1)`. If two concurrent requests pick the same free slot, PostgreSQL raises unique violation `23505` for one of them, which retries into another free slot (or receives `429 capacity` once all `0..maxActiveSessions-1` slots are occupied). By the pigeonhole principle, the table can never exceed `maxActiveSessions` active sessions even across parallel stateless serverless invocations.
- **Migration and corruption safety:** `migrateHostedPairingPostgres` creates tables and indexes idempotently (one statement per HTTP call). Corrupted `data` JSON, schema mismatches, or `version` column mismatches fail closed with `500 store_corrupt`. Missing tables (`42P01`) or connection errors return redacted `503 storage_unavailable`.

See [`STORAGE_DECISION.md`](./STORAGE_DECISION.md) for the backend selection decision and approved retention parameters (`HOSTED_PAIRING_DEFAULTS`).

### Human Checklist for Activating a Netlify Deploy Preview (`preflight.ts`)

Before enabling hosted pairing on a Netlify Deploy Preview (never on `main` / production without explicit approval):

1. **Configure server-only environment variables in Netlify** (Deploy Preview context only — **never** prefix any of these with `NEXT_PUBLIC_`):
   - `AETHER_HOSTED_PAIRING=1`
   - `AETHER_HOSTED_PAIRING_ORIGINS=<exact https:// deploy-preview origin(s), comma-separated>` (no trailing slash, no path, no `*`, no `http://`)
   - `AETHER_HOSTED_PAIRING_DATABASE_URL` (or `NETLIFY_DATABASE_URL` when using Netlify DB / Neon)
   - `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` (random secret of at least 16 characters, e.g. `openssl rand -base64 32`)
   - Optional (only outside Netlify/DB auto-detection): `AETHER_HOSTED_PAIRING_TRUST_PROXY_PROTO=1`
2. **Apply the idempotent Postgres schema migration once on that preview database branch:**
   ```sh
   npx tsx src/lib/studio/hosted/postgresMigrate.ts
   ```
3. **Run the preview preflight check** (verifies flag, exact `https://` origins, database reachability, required tables/indexes, secret length, and proxy isolation without printing any secret or URL; exits non-zero if anything is missing):
   ```sh
   npx tsx src/lib/studio/hosted/preflight.ts
   ```

## Standalone Local HTTP Server CLI (Temporary Storage)

You can also run the real `/api/studio/v1` server independently of Next.js on loopback (`127.0.0.1:43762` by default) backed by a fresh temporary `FileHostedPairingStore` in `os.tmpdir()` (cleaned up on graceful exit):

```sh
npx tsx src/lib/studio/hosted/server.ts
```

Optional flags:

- `--port <0-65535>` (default `43762`; use `0` for an ephemeral port)
- `--origin <origin>` (repeatable; defaults to `http://localhost:3000` and `http://127.0.0.1:3000`)
- `--store <filePath>` (use an explicit local JSON store file to test restarts across runs)
- `--perform-command-ttl-ms <ms>` (short TTL for v1.1 `perform` commands; defaults to `10000`)
- `--json` (emit a single readiness JSON line on stdout)
- `--audit` (emit redacted audit events without secrets on stderr)

## Walkthrough: Start Pairing, Sync Browser, and Revoke (Local Test)

Keep returned tokens and pairing codes in memory only; never print, log, or commit them.

### 1. Start pairing (browser owner)

```powershell
$api = 'http://127.0.0.1:43762/api/studio/v1'
$origin = 'http://localhost:3000'
$snapshot = @{
    revision = 3
    tracks = @{
        drums = 's("bd sd bd sd")'
        bass = 'note("e2 e2 g2 a2").s("triangle")'
        melody = 'note("e4 g4 b4").s("sine")'
        voice = ''
        fx = ''
    }
}
$owner = (Invoke-RestMethod -Uri "$api/pair/start" -Method Post `
    -Headers @{ Origin = $origin } -ContentType 'application/json' `
    -Body (@{ projectId = 'demo-project'; scopes = @('read', 'draft'); snapshot = $snapshot } | ConvertTo-Json -Depth 5 -Compress)).result
```

### 2. Redeem one-time code, read bass, and propose draft (IDE client, no `Origin` header)

```powershell
$client = (Invoke-RestMethod -Uri "$api/pair/redeem" -Method Post `
    -ContentType 'application/json' `
    -Body (@{ code = $owner.code } | ConvertTo-Json -Compress)).result
$owner.code = $null

$ideAuth = @{ Authorization = "Bearer $($client.token)" }
$project = (Invoke-RestMethod -Uri "$api/sessions/$($client.sessionId)/project" -Headers $ideAuth).result
$project.revision
$project.tracks.bass

$draft = @{ requestId = 'bass-01'; trackId = 'bass'; baseRevision = $project.revision; source = 'note("e2 g2").s("triangle")' }
(Invoke-RestMethod -Uri "$api/sessions/$($client.sessionId)/drafts" -Method Post `
    -Headers $ideAuth -ContentType 'application/json' `
    -Body ($draft | ConvertTo-Json -Compress)).result.status   # "pending"
```

### 3. Sync browser to receive the draft and acknowledge `staged`

```powershell
$ownerHeaders = @{ Origin = $origin; Authorization = "Bearer $($owner.ownerToken)" }
$delivery = (Invoke-RestMethod -Uri "$api/owner/$($owner.sessionId)/sync" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' `
    -Body (@{ snapshot = $snapshot } | ConvertTo-Json -Depth 5 -Compress)).result
$delivery.pending.requestId   # "bass-01"

# Acknowledge that the draft is queued for human review (not applied).
$null = Invoke-RestMethod -Uri "$api/owner/$($owner.sessionId)/sync" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' `
    -Body (@{ snapshot = $snapshot; ack = @{ requestId = 'bass-01'; status = 'staged' } } | ConvertTo-Json -Depth 5 -Compress)

# IDE sees `staged`; `GET /project` still reports revision 3 until the musician clicks Apply.
(Invoke-RestMethod -Uri "$api/sessions/$($client.sessionId)/requests/bass-01" -Headers $ideAuth).result.status
```

### 4. Revoke access (browser owner)

```powershell
(Invoke-RestMethod -Uri "$api/owner/$($owner.sessionId)/revoke" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' -Body '{}').result   # @{ revoked = $true }
$owner = $null; $client = $null; $ideAuth = $null; $ownerHeaders = $null
```

After revocation, any IDE call to `/project`, `/drafts`, or `/requests/{requestId}` immediately returns `401 unauthorized`.

## Reusable Store Conformance Suite & Postgres Tests

Any new `HostedPairingStore` backend must pass `runHostedStoreConformance(createStore)` from `src/lib/studio/hosted/storeConformance.ts`.

- **Local file store conformance:** `test_studio_hosted_store_conformance.ts` (includes real two-OS-process redeem racing).
- **Real Postgres (PGlite WASM) conformance & route tests:** `test_studio_hosted_postgres.ts` runs `runHostedStoreConformance` against real PostgreSQL in WASM (`@electric-sql/pglite`), marks the two-process test `skipped` with reason (PGlite cannot be shared across OS processes), and exercises interleaved `Promise.all` redeem, CAS, and strict `maxActiveSessions` capacity races, `PostgresHostedRateLimiter`, idempotent migration / `postgresMigrate.ts` redaction, missing-table `503 storage_unavailable`, and the full production Next.js route flow.

## Owner Preview Gate (Single-Command Check)

Before signing off a real Netlify Deploy Preview backed by Neon (or locally in dry-run mode against PGlite), run `src/lib/studio/hosted/previewGate.ts`:

```sh
# 1. Local dry-run against two cold route instances sharing PGlite (no network or Neon):
npx tsx src/lib/studio/hosted/previewGate.ts --dry-run

# 2. Live preview with AETHER_HOSTED_PAIRING=1 (disposable session + rate-limiter check):
npx tsx src/lib/studio/hosted/previewGate.ts https://deploy-preview-123--strudelai.netlify.app

# 3. Rollback / production check with AETHER_HOSTED_PAIRING=0:
npx tsx src/lib/studio/hosted/previewGate.ts https://deploy-preview-123--strudelai.netlify.app --expect-disabled
```

What each result means (never prints tokens, pairing codes, or environment variables):

- `[OK] durable_pairing` — a disposable session was created, redeemed, read back via `GET /project`, and immediately revoked (`401 unauthorized` confirmed after revoke).
- `[OK] shared_rate_limiter` — repeated non-secret invalid `pair/redeem` probes from the same client reached `429 rate_limited`.
- `[OK] other_client_unaffected` / `[SKIPPED]` — a second client IP stayed unthrottled (`401 invalid_pair_code`, not `429`) while the first client was `429`-limited (`OK` in `--dry-run` or with two client IPs; `SKIPPED` when probing from a single public IP).
- `[OK] flag_off_404` — with the feature flag disabled, `pair/start` and `pair/redeem` return `404 not_found` without touching storage.
- Exit code `0` = gate passed; `1` = a check failed; `2` = invalid CLI arguments or unreachable URL.
