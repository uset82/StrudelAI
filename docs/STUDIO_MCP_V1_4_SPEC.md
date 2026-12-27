# Studio Hosted MCP — v1.4 Specification & Client Contract (DJ4.27)

**Status:** v1.4 **fully implemented** (2026-12-27, `deepseek`, DS-W1 + DS-W2). All seven v1.4
tools are live in `HOSTED_MCP_TOOLS` (32 tools total) and exercised by `test_dj4_deepseek_w1.ts`
and `test_dj4_deepseek_w2.ts`; `test_dj4_deepseek_w2.ts` also runs HTTP-MCP / stdio / CLI parity
against the real hosted route. The companion versioned client contract lives in
`tools/studio-hosted/contract.mjs` and `docs/STUDIO_CLIENT_CONTRACT.md`.

**Sources of truth (import, never copy):**

| Concern | File |
| --- | --- |
| Frozen cross-lane types (`StudioHudV14`, `HearingV3Summary`, `HybridDeckSnapshot`, `PerformerIntentNote`, `CrateManifestV1`, `SegmentedLatencyBreakdown`, championship weights) | `src/lib/dj/dj4Contracts.ts` |
| Hosted lanes, v3 Ears / speaker health / hybrid / HUD args & response schemas, lead-time math | `src/lib/studio/hostedLanes.ts` |
| MCP tool catalog (`HOSTED_MCP_TOOLS`), JSON-RPC handling, dispatch | `src/lib/studio/hosted/mcp.ts` |
| Session, scope, rate-limit, audit behaviour | `src/lib/studio/hosted/{types,service}.ts` |
| Existing client tooling | `tools/studio-hosted/{mcp-server,live-cli,http-client,contract}.mjs`, `docs/handoffs/PROMPT_DEEPSEEK.md` |
| Versioned client contract (CH2.08) | `docs/STUDIO_CLIENT_CONTRACT.md`, `tools/studio-hosted/contract.mjs` (`CLIENT_CONTRACT_VERSION`, `V14_CONTRACT_EXAMPLES`, `validateV14ToolArgs`) |

---

## 1. Versioning

| Constant | Value | Meaning |
| --- | --- | --- |
| `HOSTED_MCP_CONTRACT_VERSION` (`mcp.ts`) | `"1.4"` | Tool-surface contract version. Additive to v1.0–v1.3. |
| `CLIENT_CONTRACT_VERSION` (`contract.mjs`) | `"1.4"` | Client-side version constant; `validateClientContractVersion()` refuses unknown versions. |
| `hosted_studio_hud` response `protocolVersion` / `version` | `"1.4"` | Identifies the HUD contract on the wire. |
| `HOSTED_MCP_SERVER_INFO` | `{ name: "strudel-studio-hosted", version: "0.3.0" }` | Server identity; `version` is the server semver, not the tool surface. `hosted_help.serverVersion` remains `"0.3.0"`. |
| `SUPPORTED_MCP_PROTOCOL_VERSIONS` | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` | MCP JSON-RPC protocol negotiation (unchanged). |
| `HOSTED_CONTRACT_V12` (`hostedLanes.ts`) | `"1.2"` | Hosted snapshot / sync wire contract; untouched by v1.4. |

**Compatibility promise:** every v1.0–v1.3 tool keeps its name, scope, arguments, limits and
response shape. v1.4 adds seven tools (tools 26–32: `hosted_studio_hud`, `hosted_crate_browse`,
`hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`,
`hosted_cue_cancel`) and optional fields (`earsV3`, `speakerHealth`, `hybrid`, `crateShare` on
`HostedTakeStatus`); the v1.3 `hearing` / `soundReadingSchema` stay strict and unchanged. No new
`HostedCommand` **type string** was added: v1.4 operations travel in an optional `v14` envelope on
the existing `{type:"perform"}` command, so `service.ts`'s exhaustive switch is unchanged.
Clients must ignore unknown additive fields.

---

## 2. Transport, sessions and pairing

- **Endpoint:** `/api/studio/v1/mcp` (`STUDIO_HOSTED_API_PREFIX = "/api/studio/v1"`).
- **Methods:** `POST` (JSON-RPC 2.0 single or batch), `GET` → `405 method_not_allowed` (no SSE),
  `DELETE` with `Mcp-Session-Id` → `204` termination.
- **Session header:** `Mcp-Session-Id` (43-char opaque id; stored server-side only as SHA-256).
- **Stateless JSON:** every response is `application/json`; no server-sent event stream.
- **Pairing:** `hosted_pair_request` (long-poll `waitMs <= 25000`) or `hosted_pair_redeem` with a
  one-use 24-char code. The bearer token never crosses chat; the MCP session is bound server-side.
- **Scopes (granted by the musician):** `read`, `draft`, `perform`, and opt-in `control`
  (Performer mode; requires `read + draft`, expires after `performerMinutes` 5–60, revocable at once
  by the musician; `Stop AI`/Esc keeps audio playing).
- **Unpaired:** only `hosted_help`, `hosted_sound_search`, `hosted_style_guide`, `hosted_pair_request`
  and `hosted_pair_redeem` work. Every other tool returns `not_paired` (401).
- **Read-only tool guarantee:** `hosted_studio_hud` never schedules, acks, mutates or starts audio.

### 2.1 Scope per tool (v1.4 catalogue, 32 tools)

| Tool | Status | Required scope | Read-only |
| --- | --- | --- | --- |
| `hosted_pair_redeem` | implemented (v1.0) | none | no |
| `hosted_project_read` | implemented (v1.0) | `read` | yes |
| `hosted_bass_read` | implemented (v1.0) | `read` | yes |
| `hosted_draft_propose` | implemented (v1.0) | `draft` | no (stages for review) |
| `hosted_request_status` | implemented (v1.0) | `read` or `draft` | yes |
| `hosted_transport` | implemented (v1.1) | `perform` | no |
| `hosted_command_status` | implemented (v1.1) | `perform` | yes |
| `hosted_lane_propose` | implemented (v1.2) | `draft` | no |
| `hosted_dj_read` | implemented (v1.2) | `read` | yes |
| `hosted_dj_propose_set` | implemented (v1.2) | `draft` | no |
| `hosted_dj_perform` | implemented (v1.2) | `perform` | no |
| `hosted_multi_draft_propose` | implemented (v1.2) | `draft` | no |
| `hosted_range_draft_propose` | implemented (v1.2) | `draft` | no |
| `hosted_pair_request` | implemented (v1.1) | none | no |
| `hosted_take_status` | implemented (v1.1) | `read` | yes |
| `hosted_setlist_propose` | implemented (v1.2) | `draft` | no |
| `hosted_cue_arm` | implemented (v1.2) | `perform` | no |
| `hosted_take_wait` | implemented (v1.2) | `read` | yes |
| `hosted_slot_fill` | implemented (v1.2) | `perform` | no |
| `hosted_perform` | implemented (v1.2) | `control` | no |
| `hosted_take_control` | implemented (v1.2) | `control` | no |
| `hosted_sound_search` | implemented (v1.2) | none | yes |
| `hosted_style_guide` | implemented (v1.2) | none | yes |
| `hosted_rehearse` | implemented (v1.3) | `read` | no (in-memory rehearsal only) |
| `hosted_help` | implemented (v1.2) | none | yes |
| **`hosted_studio_hud`** | **implemented (v1.4, DS-W1)** | **`read`** | **yes** |
| **`hosted_crate_browse`** | **implemented (v1.4, DS-W2)** | **`read`** | **yes** |
| **`hosted_cue_preview`** | **implemented (v1.4, DS-W2)** | **`read`** | **no (isolated preview only; never touches the master)** |
| **`hosted_deck_perform`** | **implemented (v1.4, DS-W2)** | **`control`** | **no** |
| **`hosted_bundle_schedule`** | **implemented (v1.4, DS-W2)** | **`control`** | **no** |
| **`hosted_cue_replace` / `hosted_cue_cancel`** | **implemented (v1.4, DS-W2)** | **`perform`** | **no** |

`hosted_help.tools` is kept 1-to-1 with `tools/list`; v1.4 adds the seven
`{ name, scopes: [...], since: "1.4" }` entries inside `mcp.ts` so the service-owned catalogue
does not need editing.

---

## 3. Limits and common conventions

- **Request ids:** `^[A-Za-z0-9_-]{1,80}$` (`hostedRequestIdSchema`). Mutating tools use
  `requestId` as an idempotency key: an identical retry returns the same receipt; the same id with
  different content → `409 request_conflict`.
- **Revisions:** non-negative integers ≤ `Number.MAX_SAFE_INTEGER`. Stale `baseRevision` →
  `409 revision_conflict`.
- **Track ids:** `drums | bass | melody | voice | fx` (`STUDIO_TRACKS`).
- **Bar/beat:** bars 1..4096; `beat` is a place in the bar (1 = downbeat, quarter steps).
- **Text limits:** labels ≤ 160; single-track source ≤ 4096; whole-score source ≤ 32768;
  performance telemetry strings ≤ 200; HUD `intent.action` ≤ 160; `reason` ≤ 240.
- **Structured errors:** `{ error: { code, message, hint?, retryAfterMs?, diagnostics? } }`.
  Common codes: `invalid_input` (400), `not_paired` (401), `insufficient_scope` (403),
  `origin_rejected` (403), `rate_limited` (429), `revision_conflict` (409), `draft_pending` (409),
  `request_conflict` (409), `plan_not_ready` (409), `setlist_not_approved` (409),
  `draft_not_approved` (409), `cue_already_fired` (409), `unknown_tool` (400), `dj_unavailable` (409).
- **Rate limits (per client, default; global = 10× in `DEFAULT_HOSTED_GLOBAL_RATE_LIMITS`):**

  | Action | Per-client / minute |
  | --- | --- |
  | `mcp_initialize` | 20 |
  | `mcp_request` | 240 |
  | `pair_start` / `pair_redeem` | 20 each |
  | `owner_sync` | 240 |
  | `owner_revoke` | 30 |
  | `agent_read` | 180 |
  | `agent_draft` | 60 |
  | `agent_status` | 240 |
  | `agent_command` | 30 |
  | `agent_command_status` | 240 |

  One `hosted_studio_hud` call reads the project and the derived take status and therefore consumes
  up to **two** `agent_read` tokens.
- **No secrets in results/logs:** no bearer tokens, owner tokens, pairing codes, cookies, raw IPs,
  `.env` values or local filesystem paths. Crate browse returns opaque `trk_…` IDs and sanitized
  display strings only.

---

## 4. Existing tool argument limits (v1.0–v1.3, unchanged)

Authoritative JSON Schemas are `HOSTED_MCP_TOOLS` in `src/lib/studio/hosted/mcp.ts`. Summary:

| Tool | Arguments and limits |
| --- | --- |
| `hosted_pair_redeem` | `code` 24 chars `[A-Za-z0-9_-]` |
| `hosted_project_read`, `hosted_bass_read`, `hosted_dj_read`, `hosted_take_status`, `hosted_help`, `hosted_studio_hud` | none (HUD: see §5) |
| `hosted_draft_propose` | `requestId`, `trackId`, `baseRevision >= 0`, `source <= 4096` |
| `hosted_request_status` | `requestId` |
| `hosted_transport` | `action: start\|stop`, optional `requestId` |
| `hosted_command_status` | `requestId` |
| `hosted_lane_propose` | `lane: arrangement\|ssnn\|voice\|mixer\|dj`, `plan` (lane schema), optional `requestId` |
| `hosted_dj_propose_set` | `plan` (`djSetPlanSchema`), optional `requestId` |
| `hosted_dj_perform` | `action: play\|perform_transition\|stop`, `deck?: A\|B`, `planRequestId?`, `requestId?` |
| `hosted_multi_draft_propose` | `baseRevision`, `edits` 2..5 `{trackId, source<=4096}`, optional `requestId` |
| `hosted_range_draft_propose` | `trackId`, `baseRevision`, `start`/`end` 0..32768, `expected`/`replacement` <= 4096 |
| `hosted_pair_request` | `scopes` 1..4, `performerMinutes` 5..60, `clientLabel` 1..80, `room`, `requestId`, `waitMs` 0..25000 |
| `hosted_setlist_propose` | `plan` (`hostedSetlistPlanSchema`: cues 1..32), optional `requestId` |
| `hosted_cue_arm` | `action: arm\|cancel`, `timing`, `ramps` 1..5, `operations` 1..5, `setlistRequestId?`, `cueId?`, `draftRequestId?`, `label?`, `requestId?` |
| `hosted_take_wait` | `untilBar` 1..4096, `untilCueId?`, `timeoutMs` 0..25000 |
| `hosted_slot_fill` | `setlistRequestId`, `slotId`, `source` 1..4096, optional `requestId` |
| `hosted_perform` | `label?`, `timing?`, `targetBar?` 1..4096, `beat?` 1..8.75, `forBeats?` 0.25..64, `source?` <= 32768, `edits?` 1..5, `operations?` 1..8, `ramps?` 1..5, `macro?`, `moves?` 1..16, `bpm?` 40..240, `bpmBars?` 0.0625..256, `rehearse?`, `anyway?`, `requestId?` |
| `hosted_take_control` | `action: start\|stop\|save_loop\|go_back`, `bars?` 1..4096, `tailSeconds?` 0..60, `bpm?` 40..240, `checkTake?`, `sections?` <= 32, `requestId?` |
| `hosted_sound_search` | `query?` <= 80, `type?` enum, `limit?` 1..40 |
| `hosted_style_guide` | `style?` <= 80 |
| `hosted_rehearse` | `source?` <= 32768, `edits?` 1..5, `sections?` 1..16, `bar?` 1..4096, `bpm?` 40..240, `waitMs?` 0..25000, `requestId?` |

---

## 5. `hosted_studio_hud` — implemented in v1.4 (DS-W1)

**Scope:** `read`. **Read-only.** One compact view for choosing the next safe bar, built from the
paired project snapshot and the derived take status. Never schedules or mutates anything.

### 5.1 Arguments (all optional; unknown keys rejected `invalid_input` 400)

| Argument | Type / limits | Meaning |
| --- | --- | --- |
| `intendedMoveNote` | string 1..200 | Performer telemetry: the move intended next. Echoed only. |
| `postponedReason` | string 1..200 | Performer telemetry: why an intended move was postponed. Echoed only. |
| `beatPhase` | number 0..1 | Fraction through the reported beat for sub-beat lead time. Omitted → lead time is measured from the start of the reported beat (upper bound). |
| `intent` | object (`PerformerIntentNote`) | `{ id 1..80, intendedBar 0..4096, beat? 1..16, action 1..160, status: executed\|postponed\|abandoned, reason? <=240, relatedRequestId? }`. Echoed in `performerTelemetry.intent`. |

### 5.2 Response — superset of `dj4Contracts.StudioHudV14`

Required contract fields (validated by `studioHudV14Schema`; the full response by
`hostedStudioHudSchema`, both in `hostedLanes.ts`):

| Field | Type | Derivation |
| --- | --- | --- |
| `protocolVersion` | `"1.4"` | Contract marker. |
| `bar`, `beat`, `meter`, `bpm` | int ≥0, int 1..8, `\d+/(4\|8\|16)`, 40..240 | From `takeStatus` (`meter` defaults `4/4`). |
| `nextSafeBar` | int ≥0 | First bar boundary at least 50 ms away (`bar+1`, or `bar+2` inside the cutoff). |
| `leadTimeMs`, `leadTimeBars` | number ≥0 | Meter-aware lead time (§5.3). |
| `decks` | `{ A: HybridDeckSnapshot, B: HybridDeckSnapshot }` | `takeStatus.hybrid.deckA/deckB` when the hybrid engine reports; otherwise synthesized from the shared DJ lane snapshot (`dj.decks.*`, `crossfader`); otherwise rest decks. |
| `codeTracks` | `Record<InstrumentType, { active, muted, gain }>` | Per code stem: `active = hasSource && !muted && (no solo || soloed) && gain > 0`; `gain` from `takeStatus.mix.stems` else `project.mixer.tracks[].gain` else 1; `muted` likewise. |
| `queuedMoves` | array of `{ requestId, targetBar, beat, kind, label?, cueKind?, leadBars? }` | From `takeStatus.nextCues`. `kind` is the contract union `code\|mixer\|deck\|stem\|transition\|bundle` (`score/slot/gate/tempo → code`; `ramp/mixer → mixer`); `beat` defaults 1; `cueKind`/`leadBars` are additive. |
| `controller` | `ControllerOwnershipView` | `state`: `idle` when take idle; `ai_active` when `performer.active`; `disconnected_holding` when running without control and page/worker clock/timing is unhealthy; else `musician_override`. Includes `clientLabel` and `controlExpiresAt` when known. |
| `audioHealth` | `SpeakerHealthReport` + additive diagnostics | `takeStatus.speakerHealth` when reported (`source: "speakerHealth"`), else derived (`source: "derived"`): `underrunCount = hearing.dropouts ?? 0`, `captureMode = idle ? "off" : recording ? "wav" : "off"`, `latencyHintSec 0.03`, status `degraded` if over ceiling or dropouts > 0 else `healthy`. |
| `ears` | `HearingV3Summary \| null` | `takeStatus.earsV3 ?? null` (4-band FOH, metadata, before/after delta, speaker health, sub-bass collapse warning). |

Additive fields (always present on the wire except `performerTelemetry`):

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | `"1.4"` | Alias of `protocolVersion`. |
| `measuredAt` | epoch ms | Server time when composed. |
| `leadTimeCutoffMs` | number | 50. |
| `stems` | `{ master, tracks: {drums,bass,melody,voice,fx}, muted[], soloed[] }` | Richer five-stem envelope: `gain`, `muted`, `soloed`, `tone` (strip controls away from rest or null), `peakDbfs`, `rmsDbfs`, `clearPct` and `loudnessLufs` (from v1.3 `hearing`, null if absent). |
| `controllerHealth` | `{ state, performerActive, controlExpiresAt, pageVisible, workerClockActive, lateQueriesLastSec, timingRisk, concerns[] }` | Additive health detail. Concern tags: `take_idle`, `take_not_running`, `no_performer_control`, `page_hidden`, `worker_clock_inactive`, `late_queries`, `timing_risk`. |
| `audioHealth` extras | `peakDbfs`, `rmsDbfs`, `ceilingDbfs` (`-1`), `headroomDb` (`-1 - peak`, rounded 0.01), `overCeiling`, `dropouts`, `lowEndClash`, `concerns[]`, `source` (`"speakerHealth" \| "derived"`) | Audio-level diagnostics. Concern tags: `no_level_reading`, `peak_over_ceiling`, `audio_dropouts`, `low_end_clash`. |
| `performerTelemetry` | `{ intendedMoveNote?, postponedReason?, intent? }` | Present only when at least one argument was supplied. |

Optional `HostedTakeStatus` additions consumed by the HUD (v1.3 `hearing` unchanged):
`earsV3?: HearingV3Summary | null`, `speakerHealth?: SpeakerHealthReport`,
`hybrid?: HybridMasterSnapshot` (mirrors `dj4Contracts.ts`).

### 5.3 Meter-aware lead time (`computeStudioHudLeadTime`)

Tempo counts **quarter notes**; one bar is `quartersIn(meter) = beats * 4 / beatUnit` quarters
(`4/4 → 4`, `7/8 → 3.5`). `beatInBar` is the live take's quarter-note index
(`1..ceil(quarters)`): in 7/8 beat 4 is the final half-quarter.

```
quarterMs      = 60000 / bpm
barDurationMs  = quartersIn(meter) * quarterMs
beatWidth      = min(1, quartersIn(meter) - (beat - 1))        // 7/8 beat 4 → 0.5 quarter
elapsedMs      = ((beat - 1) + beatPhase * beatWidth) * quarterMs   // beatPhase default 0
remainingMs    = barDurationMs - elapsedMs
safe           = remainingMs > 50                               // HOSTED_STUDIO_HUD_CUTOFF_MS
nextSafeBar    = bar + (safe ? 1 : 2)
leadTimeMs     = remainingMs + (safe ? 0 : barDurationMs)       // rounded 0.01 ms
leadTimeBars   = leadTimeMs / barDurationMs                     // rounded 4 decimals
```

Worked values (asserted in `test_dj4_deepseek_w1.ts`):

| State | barDurationMs | remainingMs | nextSafeBar | leadTimeMs | leadTimeBars |
| --- | --- | --- | --- | --- | --- |
| 4/4, 120 BPM, bar 5, beat 3, phase 0 | 2000 | 1000 | 6 | 1000 | 0.5 |
| 7/8, 120 BPM, bar 5, beat 3, phase 0 | 1750 | 750 | 6 | 750 | 0.4286 |
| 7/8, 120 BPM, bar 5, beat 4, phase 0 | 1750 | 250 | 6 | 250 | 0.1429 |
| 4/4, 60 BPM, bar 9, beat 4, phase 0.94 | 4000 | 60 | 10 | 60 | 0.015 |
| 4/4, 60 BPM, bar 9, beat 4, phase 0.95 | 4000 | 50 (at cutoff → unsafe) | 11 | 4050 | 1.0125 |

`beatPhase` is optional; without it the browser-reported beat index measures from the start of
that beat, so `leadTimeMs` is the maximum time still available at that beat. A move scheduled for
`nextSafeBar` must still be validated by the scheduling tool's own cutoff.

### 5.4 Example

```json
// tools/call hosted_studio_hud
{ "intendedMoveNote": "bass swap into the drop", "postponedReason": "keep the vocal phrase", "beatPhase": 0.5 }
```

```json
{
  "protocolVersion": "1.4", "version": "1.4", "measuredAt": 1800000000123,
  "bar": 5, "beat": 3, "meter": "4/4", "bpm": 120,
  "nextSafeBar": 6, "leadTimeMs": 500, "leadTimeBars": 0.25, "leadTimeCutoffMs": 50,
  "decks": { "A": { "deck": "A", "trackId": "dj-demo-extended", "playing": true, "mode": "stereo", "fader": 1, "onAir": true, "…": "HybridDeckSnapshot" },
             "B": { "deck": "B", "trackId": "dj-demo-drama", "playing": false, "mode": "stereo", "fader": 0, "onAir": false, "…": "HybridDeckSnapshot" } },
  "codeTracks": { "drums": { "active": true, "muted": false, "gain": 0.9 }, "bass": { "active": true, "muted": false, "gain": 0.72 },
                  "melody": { "active": true, "muted": false, "gain": 0.55 }, "voice": { "active": false, "muted": true, "gain": 0.3 }, "fx": { "active": false, "muted": false, "gain": 0.2 } },
  "queuedMoves": [ { "requestId": "cue-drop", "targetBar": 9, "beat": 1, "kind": "code", "label": "Drop", "cueKind": "score", "leadBars": 4 } ],
  "controller": { "state": "ai_active", "clientLabel": "Test IDE", "controlExpiresAt": 1800000000000 },
  "audioHealth": { "underrunCount": 0, "underrunTotalMs": 0, "lastUnderrunAtMs": null, "intentionalRestCount": 1,
                   "captureMode": "wav", "latencyHintSec": 0.03, "status": "healthy", "source": "speakerHealth",
                   "peakDbfs": -2.1, "rmsDbfs": -13.4, "ceilingDbfs": -1, "headroomDb": 1.1, "overCeiling": false,
                   "dropouts": 0, "lowEndClash": false, "concerns": [] },
  "ears": { "mix": { "loudness": -11.5, "peak": -2.1, "low": -14, "mid": -15, "high": -24,
                     "bands": { "sub": -18, "lowMid": -14, "mid": -15, "high": -24 }, "crestFactorDb": 9.4 },
            "meta": { "tapPoint": "pre_limiter", "windowSec": 8, "ageMs": 120, "coverageRatio": 0.98,
                      "missingSamples": [], "silentStems": ["fx"] },
            "beforeAfterDelta": { "requestId": "cue-drop", "affectedPart": "bass", "actualBar": 5,
                                  "deltaLufs": 1.2, "deltaSubDb": 2.0, "clearBefore": 60, "clearAfter": 64, "uncertainty": "low" },
            "subBassCollapseWarning": false },
  "stems": { "master": 0.82, "tracks": { "…": "HostedStudioHudStem" }, "muted": ["voice"], "soloed": [] },
  "controllerHealth": { "state": "running", "performerActive": true, "controlExpiresAt": 1800000000000,
                        "pageVisible": true, "workerClockActive": true, "lateQueriesLastSec": 0, "timingRisk": false, "concerns": [] },
  "performerTelemetry": { "intendedMoveNote": "bass swap into the drop", "postponedReason": "keep the vocal phrase" }
}
```

(The example elides nested `HybridDeckSnapshot`/`HearingV3Summary`/stem objects for brevity; the
schemas require every field listed in §5.2 and in `dj4Contracts.ts`.)

---

## 6. Implemented v1.4 commands (DS-W2)

All six additions are live. Their argument objects are strict zod schemas in `hostedLanes.ts`
(`hosted*ArgsSchema`); copy-pasteable valid examples are exported as `V14_CONTRACT_EXAMPLES` in
`tools/studio-hosted/contract.mjs` and checked against those schemas by `test_dj4_deepseek_w2.ts`.

| Command | Scope | Arguments (limits) | Response fields |
| --- | --- | --- | --- |
| `hosted_crate_browse` | `read` | `grantId?` (1..80), `limit?` 1..32. Reads the crate the musician explicitly put in `takeStatus.crateShare` (`{crate, grant}`); no sync/filesystem following. | `{ ok: true, crateId, title, grantId, grantedBy, issuedAt, expiresAt, contentTrust: "untrusted-data-display-only", noLocalPaths: true, tracks: [{ trackId (trk_…), title, artist, bpm, downbeatMs, durationMs, key:{root,mode,camelot}, loudnessLufs, cuePoints[{id,bar,ms,label}], beatgridLength, stems[], license:{id,name}, tags[], provenance }], totalTracks }`. Never a local path or filename. Unshared → `crate_not_shared` (409); wrong grantId → `grant_not_found` (404); revoked/expired → `grant_revoked` / `grant_expired` (409) with no crate data. |
| `hosted_cue_preview` | `read` | `deck: A\|B`, `trackId?` (must be in the shared crate when present), `action: load\|play\|cue\|stop`, `positionSec?` 0..7200, `durationMs?` 50..8000, `stem? drums\|bass\|vocals\|other\|all`, `gain?` 0..1.5. | `{ previewId: "prev_<16 hex>" (deterministic for the same args), deck, trackId, action, positionSec, durationMs, stem, gain, isolated: true, bus: "prelisten", masterBleed: false, audibleInMaster: false, status: "accepted" }`. Never schedules a command and never touches the master. |
| `hosted_deck_perform` | `control` | `requestId?`, `idempotencyKey?`, `action: load\|play\|pause\|cue\|beatmatch\|eq\|filter\|loop\|stem\|transition\|stop\|key_lock\|mode\|fader`, `deck? A\|B` (required except `stop`), `trackId?` (load), `band? low\|mid\|high` + numeric `value` (eq), numeric `value` (filter), `stem` + `stemAction: mute\|solo\|gain\|restore` (stem), `bars: 4\|8\|16\|32` + `style` (transition), `targetBar?` 1..4096, `beat?`, `label?` ≤160, `beatPhase?` 0..1. | Receipt `{ requestId, status: "pending" \| ..., targetBar?, expiresAt, idempotencyKey, action, deck, ... }`. Emits ONE `{type:"perform", targetBar, v14:{kind:"bundle", deckOps?/stemOps?/transition?}}`. `stop` stops both decks. Omitting `targetBar` uses the HUD's `nextSafeBar` for the current take status. |
| `hosted_bundle_schedule` | `control` | `idempotencyKey` 1..80 (required), `targetBar` 1..4096 (required), `beat?` 1..8.75, `label?` ≤160, `deckOps?` 1..16 `{deck, action, value?, band?}`, `stemOps?` 1..16 `{deck, stem, action, value?}`, `transition?` `{from, bars, style}`, `codeEdits?` 1..5 `{trackId, source≤4096}`, `mixerOps?` 1..8 `{trackId, control, value, durationBars?}` (value validated by `isMixValue`). At least one item required. | **Atomic:** the whole zod schema is validated before the store is touched; any invalid item → `invalid_input` (400) with **zero commands stored** (proved by `hosted_command_status` → `request_not_found` and by the next sync delivering nothing new). Success: one `perform.v14` bundle command; receipt `{requestId, status, targetBar, expiresAt, idempotencyKey, bundle: <args>}`. Same key + same payload → same receipt; same key + different payload → `request_conflict` (409). |
| `hosted_cue_replace` | `perform` | `requestId` (the queued cue, 1..80), `idempotencyKey?`, `targetBar?` (defaults to the queued target), `beat?`, `label?` ≤160, replacement move: `source?` ≤32768 or `edits?` 1..5 or `operations?` 1..8 or `ramps?` 1..5 or `macro?`. `beatPhase?` 0..1 refines the scheduling clock. | Cutoff is **50 ms before the target bar boundary** (`computeCueSchedulingCutoff`). At/inside 50 ms → `cue_locked` (409), nothing stored and the original cue untouched. Missing/expired cue → `cue_not_found` (404). Success: receipt `{requestId, status, targetBar, expiresAt, idempotencyKey, replacedRequestId, leadTimeMs}` and ONE `{type:"perform", targetBar, v14:{kind:"cue_control", action:"replace", targetRequestId, source?/edits?/operations?/ramps?/macro?}}`. Replaying the same `idempotencyKey` returns the existing receipt (`replay: true`) even after the cue left `nextCues`. |
| `hosted_cue_cancel` | `perform` | `requestId` (the queued cue, 1..80), `idempotencyKey?`, `beatPhase?` 0..1. | Same 50 ms cutoff; at/inside → `cue_locked` (409), original untouched; missing → `cue_not_found` (404). Success: delegates to the existing cue-cancel command path → `{type:"cue", action:"cancel", cueId:<queued requestId>}` with `requestId = idempotencyKey \|\| "cancel-<queued>"`; receipt `{requestId, status, expiresAt, idempotencyKey, cancelledRequestId, targetBar, leadTimeMs}`. Repeating (with or without the default id) returns the same receipt (`replay: true`). |

**No new `HostedCommand` type string (important for cross-lane compatibility).** v1.4 deck, stem,
transition, bundle and cue-control operations are carried in an optional `v14` envelope on the
existing `perform` command (`hostedPerformCommandSchema.v14`, a discriminated union on
`kind: "bundle" | "cue_control"`). `HostedCommandV12` and `service.ts`'s exhaustive switch are
unchanged; the browser/WorkBuddy perform path receives `command.v14` inside the ordinary perform
delivery and can ack it with the normal `commandAck`/`commandUpdate` flow. `hosted_cue_cancel`
still uses the existing `cue` command. `expectsCommandUpdate()` was widened to every
`take_control` action (start/stop/save_loop/go_back) so startup take-control moves can report
`applied` directly from `scheduled` without `invalid_ack`.

**Idempotency and delivery.** `idempotencyKey` (≤80) is the command `requestId` for the v1.4
commands; keys are scoped to the paired session. Identical retries return the original receipt
(`status`, `expiresAt`, `targetBar`); the same key with a different command → `request_conflict`
(409). Control-scope commands return their own receipt directly (a control-only pairing cannot
call the perform-scope `hosted_command_status`). Delivery to the browser is **at-least-once until
acked**: repeated owner syncs may repeat unacknowledged commands with the same `requestId`, and
`commandAck` (armed) followed by `commandUpdate` (applied, actualBar) moves the receipt to
`applied`. This is what makes an interrupted tool call safe to retry: the browser dedupes by
requestId and the server never creates a second command.

**Segmented latency (CH2.12).** `live-cli timeline --log <take-log.json> [--json]` computes the
frozen `dj4Contracts.SegmentedLatencyBreakdown` (`modelThinkMs`, `ideTransportMs`,
`engineScheduleDelayMs`, `audibleVerifyMs`, `unmeasuredMs`) from a saved take log, in ms and bars
(meter-aware; tempo counts quarter notes), plus rejected actions, retries, recovery time and user
interventions. Unknown segments are `null` / `missing` and `unmeasuredMs` stays `null` unless every
other bucket is known — missing is **never** 0. Tool receipts do not embed `latency` themselves:
the server has no model-thinking or audible-verification timestamps; that evidence comes from the
take log (browser timeline instrumentation) and is computed by the CLI. Accepted event kinds and
aliases are documented at the top of `computeTimelineReport` in `live-cli.mjs`.

Timeline input formats: the real **`PerformanceTimeline.toJSON()`** shape
(`{ events: [{ milestone, atMs, bar, beat, meter, bpm, requestId, deltaMs, deltaBars, missingObservation }], intents: PerformerIntentNote[] }`,
from `src/lib/studio/performanceTimeline.ts`) is read directly, as is a take-log wrapper
`{ takeId, timeline: … }` — also when nested in an archive/export container such as
`{ snapshot: { timeline } }`, `{ log: … }`, `{ takeLog: … }` or `{ start: { timeline } }` — and the
generic `{ events: [{ kind, atMs }] }` / `{ requests: [{ requestId, events }] }` forms. A file with
no timeline/events at all (for example a take log captured before CH0.03 instrumentation) is
refused with `timeline: no timeline events found in the log…` instead of printing an empty report
that could be mistaken for measurements; an explicitly empty `events: []` still reports everything
as missing. For real milestones: `cmd_received` → receipt, `cmd_applied` → audible-change proxy,
`audible_verified` → verification; `control_disconnected` → `control_restored` gives recovery time;
a repeated `cmd_received` for one request counts as a retry (same rule as `PerformanceTimeline.summary()`);
`intents` are reported as performer notes (`executed`/`postponed`/`abandoned`, rejected count);
events flagged `missingObservation: true` keep the affected diff `null` (never 0). Bars are taken
from the event `bar`/`beat` positions when present (accurate across tempo glides), otherwise
`ms / barDurationMs`. This keeps the MCP catalogue at 32 tools — timeline remains a CLI report, not
a new tool.

**CLI / stdio parity (CH2.09).** `tools/studio-hosted/mcp-server.mjs` auto-detects a real hosted
`/api/studio/v1/mcp` endpoint on `initialize` and proxies every JSON-RPC method (`tools/list`,
`tools/call`, resources/prompts) to it, keeping the MCP session id in memory; on a legacy REST-only
mock server it falls back to its original REST client. The CLI bridge and aliases expose the same
tools: `live-cli hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`, `cue-cancel`, `timeline`
(plus generic `call --tool ...`). `test_dj4_deepseek_w2.ts` runs the same HUD, deck transition,
Strudel bundle, crate browse, preview and cue cancel through (1) HTTP MCP SDK client, (2) the stdio
bridge and (3) `live-cli serve-remote` + CLI, and compares normalized receipts, delivered commands
and HUD views.

---

## 7. Testing and drift control

- `test_dj4_deepseek_w1.ts` (DS-W1) validates: tool catalogue + `hosted_help` parity; unpaired
  refusal; paired 4/4 HUD over the real hosted HTTP route; argument rejection; 7/8 after owner sync;
  `StudioHudV14` conformance (compile-time + `studioHudV14Schema`/`hostedStudioHudSchema` parse);
  all meter/cutoff values in §5.3; hybrid override; speaker-health source and derived fallbacks.
- `test_studio_hosted_mcp.ts` is the existing v1.0–v1.3 contract suite. It asserts the 25-tool
  list/count; it was bumped to 26 at Gate 1 and must be bumped to **32** at Gate 2 (Antigravity
  owns that file; DS-W1/DS-W2 do not edit it).
- `test_dj4_deepseek_w2.ts` (DS-W2 had 13 tests; now 16 after CH0.04/CH2.11/CH2.10) validates: the 32-tool catalogue and `hosted_help`
  parity; HUD / crate browse / isolated preview / deck perform / atomic bundle / cue replace &
  cancel over the real hosted route (unpaired, revoked/expired/unshared grants, invalid bundle
  storing nothing, 50 ms cutoff both sides, `cue_not_found`, scope enforcement, replay and
  `request_conflict`); HTTP-MCP ↔ stdio ↔ CLI parity for HUD, deck transition, Strudel bundle,
  crate browse, preview and cue cancel; championship tasks + sealed R2 envelope (no pre-reveal
  leak, wrong key / tamper refused); R2 grading (pre-queue 0, muted 25, late 50, valid 100,
  generic-volume 0, self-reports ignored, 1-to-1 matching, opposing dual); R3 recovery vs operator
  rescue and offline-loop continuity-only; R1 perfect-set rubric; manifest / prompt hash / rotation
  / clean-room / environment gates / reveal file / run extras; blind pack (-14.0 LUFS ±0.2,
  anonymization, untouched originals, separate map, ties); adaptive ranking (84/80/78 → 80.67,
  100 → 100.00, held evidence, ties, failed attempts, missing round, non-comparable,
  automated-only); recompute audit determinism, cue boundaries, disputes, missing observations and
  exit codes; CH2.08 contract examples vs server zod schemas; `live-cli timeline` buckets.
- `npx tsx --test test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts` must stay green;
  `test_live_dj_arena_scorer.ts`, `test_live_dj_bench.ts`, `test_studio_hosted_lanes_contract.ts`
  and `test_studio_hosted_v12.ts` must stay unchanged and green for the legacy rubrics/contracts.
- Client-side `tools/studio-hosted/contract.mjs` (v1.4 constants, examples, client validation) and
  `http-client.mjs` are guarded by their own tests plus the CH2.08 contract test. `mcp-server.mjs`
  and `live-cli.mjs` keep their legacy mock-server tests green (16/16) alongside the new proxy mode
  and CLI aliases.
- **Not tested here:** real browser runs of the three championship tasks (no live Studio server /
  audio device in this environment); real Demucs / generative engines for the crate (synthetic CC0
  crossover stems are verified); real IDE clients (examples are schema-validated and the stdio/CLI
  paths are exercised, but each IDE's own model loop is not).

## 8. Changelog

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-27 | 1.4 (DS-W1) | Adds `hosted_studio_hud` (`StudioHudV14` superset, 4/4 & 7/8 meter-aware lead time, 50 ms cutoff, `earsV3`, `speakerHealth`, `hybrid`, `PerformerIntentNote` telemetry); optional `earsV3`/`speakerHealth`/`hybrid` on `HostedTakeStatus`; v1.3 shapes unchanged. Spec also freezes the planned DS-W2 commands. |
| 2026-12-27 | 1.4 (DS-W2) | Implements the six remaining v1.4 tools (32 total): `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel`; optional `crateShare` on `HostedTakeStatus`; `perform.v14` envelope (no new command type strings); 50 ms cue cutoff; idempotency/replay; `expectsCommandUpdate` widened to all `take_control` actions; stdio auto-proxy + CLI aliases; `live-cli timeline` with `SegmentedLatencyBreakdown`; `docs/STUDIO_CLIENT_CONTRACT.md` + `contract.mjs` v1.4 constants/examples/validation. |
