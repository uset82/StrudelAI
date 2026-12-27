# Studio Hosted Client Contract — v1.4 (CH2.08)

**Version:** `CLIENT_CONTRACT_VERSION = "1.4"` in `tools/studio-hosted/contract.mjs`
**Status:** implemented and tested (2026-12-27, DeepSeek DS-W2).
**Owners:** server schemas live in `src/lib/studio/hosted/{mcp,hostedLanes,service}.ts` (Antigravity/WorkBuddy);
client contract constants and validation live in `tools/studio-hosted/contract.mjs`; this document is the prose contract.

This is the **versioned client contract**: every command a client may send, its argument limits,
the permission (scope) it needs, the response fields it returns, the error codes it may surface,
and the idempotency/retry rules. If this document and the server zod schemas disagree, the server
schemas are authoritative and this document is a bug — the contract test below catches drift.

**Related documents**

- `docs/STUDIO_MCP_V1_4_SPEC.md` — full v1.4 wire spec (HUD fields, lead-time math, implementation notes).
- `docs/LIVE_DJ_BENCH.md` — 3-round championship tasks, blind pack, ranking, audit.
- `src/lib/dj/dj4Contracts.ts` — frozen cross-lane types (`StudioHudV14`, `SegmentedLatencyBreakdown`, `AtomicBundleScheduleInput`, `Championship*`).
- `tools/studio-hosted/contract.mjs` — `CLIENT_CONTRACT_VERSION`, `V14_CLIENT_TOOLS`, `V14_MAX`, `V14_CONTRACT_EXAMPLES`, `V14_ERROR_CODES`, `validateV14ToolArgs()`, `validateClientContractVersion()`, `clientContractSummary()`.

---

## 1. Versioning policy

| Constant | Value | Meaning |
| --- | --- | --- |
| `CLIENT_CONTRACT_VERSION` | `"1.4"` | The contract this client implements. Check server compatibility before use. |
| `CLIENT_CONTRACT_MIN_SUPPORTED` | `"1.0"` | Oldest contract still accepted by the v1.4 client. |
| `CLIENT_CONTRACT_VERSION_FIELD` | `"protocolVersion"` | Field that carries `"1.4"` in `hosted_studio_hud` and the HUD response. |
| `HOSTED_MCP_CONTRACT_VERSION` | `"1.4"` | Server tool-surface version (`src/lib/studio/hosted/mcp.ts`). |
| `hosted_help.serverVersion` | `"0.3.0"` | Server semver, not the contract version. |
| `HOSTED_CONTRACT_V12` | `"1.2"` | Snapshot/sync wire contract; untouched by v1.4. |
| MCP protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` | JSON-RPC negotiation. |

Rules:

1. **Additive within 1.x.** New tools, optional fields and new `since` values are minor additions.
   A client must ignore unknown response fields and must not send unknown argument keys (strict
   objects server-side).
2. **Breaking changes bump the minor version.** Removing/renaming a tool, scope, argument,
   response field or error code bumps `CLIENT_CONTRACT_VERSION` and `HOSTED_MCP_CONTRACT_VERSION`.
3. **No silent guessing.** `validateClientContractVersion()` returns
   `{ ok: false, code: "unsupported_contract_version" }` for anything other than `"1.4"`.
4. **No new command type strings in v1.4.** v1.4 operations use an optional `v14` envelope on the
   existing `perform` command, so the v1.2 command union and browser exhaustive switches stay valid.

---

## 2. Transport, auth and scopes

- **MCP endpoint:** `POST <origin>/api/studio/v1/mcp` (JSON-RPC 2.0, JSON responses, no SSE).
  `Mcp-Session-Id` is returned by `initialize` and kept in memory by clients; never printed or
  written to disk. `DELETE` with the header terminates the session.
- **Pairing:** `hosted_pair_request` (musician approves in the browser; `waitMs <= 25000`) or
  `hosted_pair_redeem` with a one-use 24-char code. Tokens never cross chat or tool results.
- **Scopes (granted by the musician):**
  - `read` — read project, HUD, take status, crate browse, private preview.
  - `draft` — stage drafts for review (never applied without musician approval).
  - `perform` — timed cues, cue replace/cancel, perform commands.
  - `control` — **opt-in Performer mode** (requires `read + draft`, 5–60 minutes, revocable;
    Stop AI / Esc keeps audio playing): `hosted_perform`, `hosted_take_control`, and the v1.4
    `hosted_deck_perform` / `hosted_bundle_schedule`.
- **Unpaired:** only `hosted_help`, `hosted_sound_search`, `hosted_style_guide`,
  `hosted_pair_request`, `hosted_pair_redeem`. Everything else returns `not_paired` (401).
- **Read-only tools** never schedule, ack, mutate or start audio: `hosted_project_read`,
  `hosted_bass_read`, `hosted_request_status`, `hosted_command_status`, `hosted_dj_read`,
  `hosted_take_status`, `hosted_take_wait`, `hosted_sound_search`, `hosted_style_guide`,
  `hosted_help`, `hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`.

`clientContractSummary()` returns the machine-readable v1.4 subset (tools, scopes, limits, cutoff,
latency fields, error codes).

---

## 3. Tool catalogue (32 tools)

### 3.1 v1.4 tools (7)

| Tool | Scope | Read-only | Arguments (limits) | Response fields |
| --- | --- | --- | --- | --- |
| `hosted_studio_hud` | `read` | yes | `intendedMoveNote?` ≤200, `postponedReason?` ≤200, `beatPhase?` 0..1, `intent?` `PerformerIntentNote` | `protocolVersion:"1.4"`, `version`, `measuredAt`, `leadTimeCutoffMs:50`, `bar`, `beat`, `meter`, `bpm`, `nextSafeBar`, `leadTimeMs`, `leadTimeBars`, `decks{A,B}`, `codeTracks`, `queuedMoves[]`, `controller{state,...}`, `audioHealth`, `ears`, `stems{master,tracks,muted,soloed}`, `controllerHealth`, `performerTelemetry?` |
| `hosted_crate_browse` | `read` | yes | `grantId?` 1..80, `limit?` 1..32 | `ok:true`, `crateId`, `title`, `grantId`, `grantedBy`, `issuedAt`, `expiresAt`, `contentTrust`, `noLocalPaths:true`, `tracks[]` (opaque `trk_…`, title, artist, bpm, downbeatMs, durationMs, key, loudnessLufs, cuePoints, beatgridLength, stems, license, tags, provenance), `totalTracks` |
| `hosted_cue_preview` | `read` | yes (isolated) | `deck A\|B`, `trackId?`, `action load\|play\|cue\|stop`, `positionSec?` 0..7200, `durationMs?` 50..8000, `stem? drums\|bass\|vocals\|other\|all`, `gain?` 0..1.5 | `previewId: "prev_<16 hex>"` (deterministic), `deck`, `trackId`, `action`, `positionSec`, `durationMs`, `stem`, `gain`, `isolated:true`, `bus:"prelisten"`, `masterBleed:false`, `audibleInMaster:false`, `status:"accepted"` |
| `hosted_deck_perform` | `control` | no | `requestId?`, `idempotencyKey?` ≤80, `action load\|play\|pause\|cue\|beatmatch\|eq\|filter\|loop\|stem\|transition\|stop\|key_lock\|mode\|fader`, `deck? A\|B` (required except `stop`), `trackId?`, `positionSec?`, `band? low\|mid\|high`, `value?`, `stem? drums\|bass\|vocals\|other\|all`, `stemAction? mute\|solo\|gain\|restore`, `bars? 4\|8\|16\|32`, `style? eq_bass_swap\|filter_blend\|dub_echo_out\|hard_cut\|loop_roll_build\|spinback`, `targetBar?` 1..4096, `beat?` 1..8.75, `label?` ≤160, `beatPhase?` 0..1 | Receipt `{requestId, status, targetBar?, actualBar?, lateMs?, expiresAt, reason?}` + `idempotencyKey`, `action`, `deck`, `targetBar` |
| `hosted_bundle_schedule` | `control` | no | `idempotencyKey` 1..80 (required), `targetBar` 1..4096 (required), `beat?` 1..8.75, `label?` ≤160, `deckOps?` 1..16, `stemOps?` 1..16, `transition?` `{from,bars 4\|8\|16\|32,style}`, `codeEdits?` 1..5 `{trackId, source≤4096}`, `mixerOps?` 1..8 `{trackId∈drums,bass,melody,voice,fx,master, control∈volume,low,mid,high,filter,echo,reverb,stutter, value (isMixValue), durationBars? 0.0625..256}`; at least one item | Receipt + `idempotencyKey`, `targetBar`, `bundle` (echo of args) |
| `hosted_cue_replace` | `perform` | no | `requestId` (queued cue) 1..80, `idempotencyKey?`, `targetBar?` 1..4096, `beat?`, `label?` ≤160, `source?` ≤32768, `edits?` 1..5, `operations?` 1..8, `ramps?` 1..5, `macro?` `DJ_MACRO_IDS`, `beatPhase?` 0..1; one replacement move required | Receipt + `idempotencyKey`, `replacedRequestId`, `targetBar`, `leadTimeMs`, `replay?` |
| `hosted_cue_cancel` | `perform` | no | `requestId` (queued cue) 1..80, `idempotencyKey?`, `beatPhase?` 0..1 | Receipt + `idempotencyKey`, `cancelledRequestId`, `targetBar`, `leadTimeMs`, `replay?` |

Exact copy-pasteable valid examples for all seven: `V14_CONTRACT_EXAMPLES` in
`tools/studio-hosted/contract.mjs`. `validateV14ToolArgs(tool, args)` mirrors the critical bounds
client-side; the server zod schemas remain authoritative.

### 3.2 v1.0–v1.3 tools (25, unchanged)

`hosted_pair_redeem`, `hosted_project_read`, `hosted_bass_read`, `hosted_draft_propose`,
`hosted_request_status`, `hosted_transport`, `hosted_command_status`, `hosted_lane_propose`,
`hosted_dj_read`, `hosted_dj_propose_set`, `hosted_dj_perform`, `hosted_multi_draft_propose`,
`hosted_range_draft_propose`, `hosted_pair_request`, `hosted_take_status`, `hosted_setlist_propose`,
`hosted_cue_arm`, `hosted_take_wait`, `hosted_slot_fill`, `hosted_perform`, `hosted_take_control`,
`hosted_sound_search`, `hosted_style_guide`, `hosted_rehearse`, `hosted_help`.

Their names, scopes, argument limits and response shapes are frozen (see
`docs/STUDIO_MCP_V1_4_SPEC.md` §4 and `contract.mjs`). `hosted_help.tools` is 1-to-1 with
`tools/list` and includes the seven v1.4 entries with `since: "1.4"`.

---

## 4. v1.4 command envelopes (`perform.v14`)

v1.4 mutating tools emit the existing `perform` command with an optional `v14` envelope:

```json
{
  "type": "perform",
  "targetBar": 13,
  "label": "Drop bundle",
  "v14": {
    "kind": "bundle",
    "deckOps": [{ "deck": "B", "action": "load", "value": "trk_89ad371dbc743c05" }],
    "stemOps": [{ "deck": "B", "stem": "vocals", "action": "solo" }],
    "transition": { "from": "B", "bars": 4, "style": "hard_cut" },
    "codeEdits": [{ "trackId": "melody", "source": "note(\"d4 f4 a4 d5\").s(\"sine\").gain(0.32)" }],
    "mixerOps": [{ "trackId": "master", "control": "volume", "value": 0.9 }]
  }
}
```

| `v14.kind` | Produced by | Fields |
| --- | --- | --- |
| `bundle` | `hosted_deck_perform`, `hosted_bundle_schedule` | `deckOps?`, `stemOps?`, `transition?`, `codeEdits?`, `mixerOps?` (at least one) |
| `cue_control` | `hosted_cue_replace` | `action:"replace"`, `targetRequestId`, and `source?`/`edits?`/`operations?`/`ramps?`/`macro?` |

`hosted_cue_cancel` uses the existing `{ "type": "cue", "action": "cancel", "cueId": "<queued requestId>" }`
command (no new type). No new `HostedCommand` type string exists; `service.ts`'s exhaustive switch
is untouched.

**Delivery and acks.** Owner `sync` with `maxCommands: 1..8` returns delivered commands. Delivery
is **at-least-once until acknowledged**: a sync before ack may repeat the same `requestId`;
`commandAck` (`armed`/`scheduled`) and then `commandUpdate` (`applied`, `actualBar`, `lateMs` or
`cancelled`/`expired`) settle the receipt. The browser dedupes by `requestId`.

---

## 5. Idempotency, retries and the 50 ms cutoff

### 5.1 Idempotency

- For mutating v1.4 tools the **`idempotencyKey` is the command `requestId`** (`^[A-Za-z0-9_-]{1,80}$`).
  For `hosted_deck_perform` without a key, `requestId` is used, else a UUID.
- Same key + identical command → **same receipt** (`requestId`, `status`, `expiresAt`,
  `targetBar`); no second command, no repeat move.
- Same key + different command → `409 request_conflict`.
- `hosted_cue_replace` / `hosted_cue_cancel` replay the stored receipt (`replay: true`) when called
  with the same idempotency key (or the default `cancel-<queued>` id), even if the cue has already
  left `nextCues` after the first attempt succeeded.
- Keys are scoped to the paired session; a new pairing starts fresh.
- Safe retry recipe: on a lost reply/timeout, resend the **same** tool call with the **same**
  idempotency key; do not invent a new key. Then read `hosted_command_status` (perform scope) or
  the v1.4 tool receipt to learn the state. Missing/expired commands never need a second move.

### 5.2 Cue scheduling cutoff

`computeCueSchedulingCutoff` uses the same meter-aware clock as the HUD (`bar`, `beatInBar`,
`meter`, `bpm`, optional `beatPhase`). Cue replace/cancel are **refused** when the target bar
boundary is within **50 ms** (inclusive) or already passed:

- 4/4 @ 60 BPM, current bar 5 beat 4, target bar 6: `beatPhase 0.94` → 60 ms → allowed;
  `beatPhase 0.95` → 50 ms → `cue_locked` (409).
- A locked attempt stores **nothing** and leaves the original queued cue untouched; the tool
  message includes the remaining ms and the cutoff.
- Attempting to replace/cancel a cue that is not in `nextCues` → `cue_not_found` (404).
- `hosted_cue_cancel` reuses the existing cue-cancel command path under `perform` scope.

---

## 6. Response shapes and error codes

Successful MCP tool results are `{ isError: false, structuredContent: <fields above> }`.
Failures are `{ isError: true, structuredContent: { error: { code, message } } }`; the HTTP
transport maps the same codes to statuses. Stable codes clients must handle (`V14_ERROR_CODES`):

| Code | HTTP | Meaning |
| --- | ---: | --- |
| `not_paired` | 401 | Session not bound to a pairing; pair first. |
| `insufficient_scope` | 403 | Pairing lacks the required scope (`read`/`draft`/`perform`/`control`). |
| `invalid_input` | 400 | Arguments failed validation; nothing stored/scheduled. |
| `crate_not_shared` | 409 | Musician has not shared a crate in this session. |
| `grant_revoked` | 409 | Share grant was revoked. |
| `grant_expired` | 409 | Share grant expired. |
| `grant_not_found` | 404 | Requested `grantId` is not the session's grant. |
| `track_not_shared` | 404 | Track not in the shared crate. |
| `cue_not_found` | 404 | No queued cue with that `requestId`. |
| `cue_locked` | 409 | Target bar within 50 ms cutoff; original cue untouched. |
| `request_conflict` | 409 | `requestId`/`idempotencyKey` reused with a different payload. |
| `request_not_found` | 404 | No command with that `requestId` in this session. |
| `session_limit` | 429 | Pairing reached its command cap; create a new pairing. |
| `not_found` | 404 | Unknown route/tool. |

Read/response invariants: crate objects never include local paths or filenames; cue preview never
schedules and never reaches the master; HUD/read tools never mutate; `queuedMoves` maps cue kinds
to `code|mixer|deck|stem|transition|bundle`; `leadTimeMs` is computed from the meter-aware clock
(4/4 and 7/8 etc.; tempo counts quarter notes).

---

## 7. Monitoring, latency and timeline

- **HUD:** `hosted_studio_hud` is the one concise state view: bar/beat/meter/BPM, `nextSafeBar`,
  `leadTimeMs`/`leadTimeBars`, decks A/B, `codeTracks`, `queuedMoves`, controller state, speaker-aware
  `audioHealth`, Ears v3, stems and controller health. `protocolVersion` is `"1.4"`.
- **Segmented latency (CH2.12):** `live-cli timeline --log <take-log.json> [--json]` produces
  `SegmentedLatencyBreakdown` — `modelThinkMs`, `ideTransportMs`, `engineScheduleDelayMs`,
  `audibleVerifyMs`, `unmeasuredMs` — in ms and bars, plus rejected actions, retries, recovery time
  and user interventions. Unknown values are `null` / `missing`, never 0; `unmeasuredMs` is `null`
  unless every other bucket is known. Take-log event kinds and aliases are documented in
  `live-cli.mjs` (`computeTimelineReport`). Tool receipts do **not** embed `latency`; the server
  has no model-thinking or audible-verification timestamps.
  - Accepted inputs: the real `PerformanceTimeline.toJSON()` object
    (`{ events: [{ milestone, atMs, bar, beat, meter, bpm, requestId, missingObservation }], intents }`),
    a take-log wrapper `{ takeId, timeline }` (also nested in `{ snapshot }`, `{ log }`, `{ takeLog }`,
    `{ take }`, `{ start }` or `{ archive }`), or the generic `{ events: [{ kind, atMs }] }` /
    `{ requests }` fixture forms. A log with no timeline/events at all is refused with
    `timeline: no timeline events found in the log…`; `events: []` explicitly reports everything as
    missing. Real milestones map as: `cmd_received` → receipt,
    `cmd_applied` → audible change, `audible_verified` → verification,
    `control_disconnected` → `control_restored` → recovery. A repeated `cmd_received` for one
    request is one retry; `intents` report performer `executed`/`postponed`/`abandoned` notes;
    `missingObservation: true` hops stay `null`. Bars use event `bar`/`beat` positions when
    present, else `ms / barDurationMs`.
- **Championship timing:** cue recomputation uses `recomputeCueTimes` / `recompute-audit.mjs`
  (meter-aware; 4/4 @ 120 bar 9 = 16000 ms; 7/8 @ 120 bar 5 = 7000 ms).

---

## 8. Client entry points and conformance

| Entry point | What it is | Notes |
| --- | --- | --- |
| HTTP MCP | `POST /api/studio/v1/mcp` | Authoritative surface; all 32 tools. |
| `tools/studio-hosted/mcp-server.mjs` | stdio MCP bridge | Auto-detects a real hosted MCP endpoint and proxies every JSON-RPC method (session id in memory); falls back to the legacy REST client for old mock servers. |
| `tools/studio-hosted/live-cli.mjs` | Local bridge + CLI | `serve-remote <url> --port <p>` then `call --tool …` or aliases `hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`, `cue-cancel`, `timeline`; pairing via `pair-request`/`pair-wait` or `call --tool hosted_pair_redeem`. |
| `tools/studio-hosted/contract.mjs` | Client contract module | Version constant, tool scopes, limits, examples, error codes, validation. |

**Conformance test (CH2.08 / CH2.09):** `test_dj4_deepseek_w2.ts` checks:

1. every `V14_CONTRACT_EXAMPLES[tool].args` against the server zod schema
   (`hostedStudioHudArgsSchema`, `hostedCrateBrowseArgsSchema`, `hostedCuePreviewArgsSchema`,
   `hostedDeckPerformArgsSchema`, `hostedBundleScheduleArgsSchema`, `hostedCueReplaceArgsSchema`,
   `hostedCueCancelArgsSchema`);
2. `V14_CLIENT_TOOLS` names/scopes against the live 32-tool catalogue and `hosted_help`;
3. `validateV14ToolArgs` accepts valid examples and rejects bad bounds (`bars: 5`, unknown style,
   empty bundle, bad `beatPhase`, unknown keys);
4. the same HUD, deck transition, Strudel bundle, crate browse, preview and cue cancel through
   HTTP MCP, stdio and the CLI bridge produce equal normalized results;
5. the 50 ms cutoff on both sides, `cue_not_found`, `cue_locked` leaving the cue intact,
   `request_conflict`, replay after cue removal, scope enforcement and invalid-bundle atomicity.

Run: `npx tsx --test test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts`.

---

## 9. Changelog

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-27 | 1.0–1.3 | Existing hosted MCP tools, drafts/lanes, DJ control, cue arm, rehearsal. Documented in `STUDIO_MCP_V1_4_SPEC.md` §4. |
| 2026-12-27 | 1.4 | Adds `hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel` (tools 26–32), `crateShare` on take status, `perform.v14` envelopes, 50 ms cutoff, idempotent replay, stdio proxy + CLI aliases, `timeline` latency breakdown, this contract document and `contract.mjs` v1.4 validation. |
