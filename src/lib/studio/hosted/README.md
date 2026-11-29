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
| `POST /api/studio/v1/pair/redeem` | None (single-use `{ code }`) | Atomically consumes the one-time pairing code and issues `{ sessionId, token, scopes, expiresAt }`. Replay or expiry returns `401 invalid_pair_code`. |
| `GET /api/studio/v1/sessions/{id}/project` | `Bearer <clientToken>`, scope `read` | Returns `{ revision, tracks: { drums, bass, melody, voice, fx } }` where every track value is a plain Strudel string. |
| `POST /api/studio/v1/sessions/{id}/drafts` | `Bearer <clientToken>`, scope `draft` | Accepts `{ requestId, trackId, baseRevision, source }`. Enqueues `pending` without mutating tracks or playback. Identical retries deduplicate without creating duplicates; differing payload with same `requestId` → `409 request_conflict`; stale `baseRevision` with new `requestId` → `409 revision_conflict`; invalid Strudel → `422 invalid_draft`. |
| `GET /api/studio/v1/sessions/{id}/requests/{requestId}` | `Bearer <clientToken>`, scope `draft` | Returns `{ requestId, status, expiresAt, reason? }` (no `baseRevision` or `applied` fields) where `status` is `pending`, `staged`, `rejected`, or `expired`. **`staged` means received for browser review, never applied.** After manual approval in the browser, verify the new revision and track with `GET /project`. |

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

### Why NOT on Netlify yet

- In production (`NODE_ENV=production`) or any detected serverless environment (`NETLIFY`, `AWS_LAMBDA_FUNCTION_NAME`, `CONTEXT`, `VERCEL`, etc.), the route **never** falls back to `FileHostedPairingStore` or temporary files: without a wired durable backend it fails closed with **`503 { "ok": false, "error": { "code": "storage_unavailable", ... } }`**.
- Local disk files do not persist across stateless Netlify Function cold starts or parallel invocations, so enabling local files in serverless would break single-use code atomicity, revision consistency, deduplication, and revocation.
- See [`STORAGE_DECISION.md`](./STORAGE_DECISION.md) for the comparison of durable Netlify backends (Neon/Netlify DB, Upstash Redis, Netlify Blobs), required dependencies, environment variable names, and proposed retention awaiting owner approval.

## Standalone Local HTTP Server CLI (Temporary Storage)

You can also run the real `/api/studio/v1` server independently of Next.js on loopback (`127.0.0.1:43762` by default) backed by a fresh temporary `FileHostedPairingStore` in `os.tmpdir()` (cleaned up on graceful exit):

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

## Reusable Store Conformance Suite

Any new `HostedPairingStore` backend (Neon/Postgres, Upstash Redis, etc.) must pass `runHostedStoreConformance(createStore)` from `src/lib/studio/hosted/storeConformance.ts` before wiring into `createHostedPairingNextRoute({ createDurableStore })`. See `test_studio_hosted_store_conformance.ts` for the reference runner over `FileHostedPairingStore`.
