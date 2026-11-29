# Hosted Studio Pairing Server (`/api/studio/v1`)

Server-side pairing, session isolation, draft queue, and storage contract for StrudelAI hosted pairing (T05).

- **Local broker untouched:** `src/lib/studio/pairing.ts` and `pairing-http.ts` remain independent for loopback use.
- **Not published by default:** this package exposes transport-agnostic handlers only; no Next.js/Netlify route is enabled until wired behind a feature flag during integration.
- **No secrets persisted:** `ownerToken`, `clientToken`, and single-use `code` are hashed with SHA-256 and verified in constant time. Never pass credentials in URL query strings, examples, or logs.

## HTTP Contract (`/api/studio/v1`)

All responses use `{ ok: true, result }` or `{ ok: false, error: { code, message } }` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.

### IDE / External Client Routes (no CORS; `Origin` header rejected with `403`)

| Method & Path | Auth / Scope | Behavior |
| --- | --- | --- |
| `POST /api/studio/v1/pair/redeem` | None (single-use `{ code }`) | Atomically consumes the one-time pairing code and issues `{ sessionId, token, scopes, expiresAt }`. Replay or expiry returns `401 invalid_pair_code`. |
| `GET /api/studio/v1/sessions/{id}/project` | `Bearer <clientToken>`, scope `read` | Returns `{ revision, tracks: { drums, bass, melody, voice, fx } }` where every track value is a plain Strudel string. |
| `POST /api/studio/v1/sessions/{id}/drafts` | `Bearer <clientToken>`, scope `draft` | Accepts `{ requestId, trackId, baseRevision, source }`. Enqueues `pending` without mutating tracks or playback. Identical retries deduplicate without creating duplicates; differing payload with same `requestId` → `409 request_conflict`; stale `baseRevision` with new `requestId` → `409 revision_conflict`; invalid Strudel → `422 invalid_draft`. |
| `GET /api/studio/v1/sessions/{id}/requests/{requestId}` | `Bearer <clientToken>`, scope `draft` | Returns `{ requestId, status, expiresAt, reason? }` where `status` is `pending`, `staged`, `rejected`, or `expired`. **`staged` means received for browser review, never applied.** After manual approval in the browser, verify the new revision with `GET /project`. |

### Browser Owner Routes (exact configured `Origin` required; `OPTIONS` preflight allowed for `POST`)

| Method & Path | Auth | Behavior |
| --- | --- | --- |
| `POST /api/studio/v1/pair/start` | Allowed browser `Origin` | Starts a session (`{ scopes, snapshot, projectId? }`) bound to that `Origin` and returns `{ sessionId, ownerToken, code, expiresAt, pairExpiresAt }`. |
| `POST /api/studio/v1/owner/{id}/sync` | Same `Origin` + `Bearer <ownerToken>` | Refreshes browser lease, publishes monotonic snapshots, delivers pending drafts, and accepts `{ requestId, status: 'staged' \| 'rejected', reason? }` acknowledgements. |
| `POST /api/studio/v1/owner/{id}/revoke` | Same `Origin` + `Bearer <ownerToken>` | Immediately deletes the session, invalidating client tokens, unredeemed codes, and pending drafts. |

## Run the Real HTTP Server Locally (Temporary Storage)

Start the real `/api/studio/v1` server on loopback (`127.0.0.1:43762` by default) backed by a fresh temporary `FileHostedPairingStore` in `os.tmpdir()` (cleaned up on graceful exit; Netlify routes remain disabled):

```sh
npx tsx src/lib/studio/hosted/server.ts
```

Optional flags:

- `--port <0-65535>` (default `43762`; use `0` for an ephemeral port)
- `--origin <origin>` (repeatable; defaults to `http://localhost:3000` and `http://127.0.0.1:3000`)
- `--store <filePath>` (use an explicit local JSON store file to test restarts across runs)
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

## Production Storage Requirements (Netlify)

`FileHostedPairingStore` proves durability and deduplication across local service and OS-process restarts, **not** durability across stateless Netlify serverless functions. Before enabling hosted pairing on a deploy preview:

1. **Implement `HostedPairingStore` over a shared transactional backend:**
   - **PostgreSQL / Neon / Turso:** store one row per `session_id` (`PRIMARY KEY`), a nullable `UNIQUE` index on `pair_code_hash`, `version INTEGER`, `expires_at BIGINT`, `last_browser_sync_at BIGINT`, and JSON payload. Implement `updateSession` and `redeemByCodeHash` inside transactions using row locking (`SELECT ... FOR UPDATE`) or optimistic CAS (`WHERE version = $expected`), and schedule or trigger `pruneExpired`.
   - **Redis / Upstash:** store `session:<id>` plus an atomic code index `code:<pairCodeHash>` using Lua scripts or `WATCH`/`MULTI` CAS so concurrent redeems and draft retries remain strictly atomic.
2. **Replace `FixedWindowRateLimiter`** with a shared store or edge/WAF rate limiter across serverless instances.
3. **Wire behind a feature flag** (disabled by default) in a catch-all Next.js Route Handler delegating to `createHostedPairingHttpHandler(service, { allowedOrigins, trustProxyProto: true })`.

## Integration Alignment Notes (`codex/zocde-hosted-clients`)

As of `404ae15` in `codex/zocde-hosted-clients`, the HTTP/MCP clients match this server on `tracks.<role>` strings, error codes (`unauthorized`, `insufficient_scope`, `request_conflict`, `revision_conflict`), and draft statuses (`pending`, `staged`, `rejected`, `expired`). One remaining client detail to note during integration:

- **`GET /sessions/{id}/requests/{requestId}` receipt shape:** this server preserves the exact local broker receipt `{ requestId, status, expiresAt, reason? }` (no `baseRevision` field). `StudioHostedHttpClient.isApplied(requestId)` in `404ae15` currently derives `applied` via `Number.isInteger(request.baseRevision) && revision > request.baseRevision`, so without `baseRevision` on the receipt `isApplied` returns `applied: false` even after manual apply unless either the client tracks `baseRevision` from the draft submission / checks `GET /project` directly, or both sides agree to include `baseRevision` in the shared receipt contract.
