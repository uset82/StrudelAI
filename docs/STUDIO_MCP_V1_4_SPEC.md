# Studio Hosted MCP — v1.4 Specification & Client Contract (DJ4.27)

**Status:** v1.4 Wave 1 published (2026-12-27, `deepseek`, DS-W1). `hosted_studio_hud` is implemented and
tested. The remaining v1.4 commands are **specified here and planned for DS-W2** and are explicitly
marked `planned`. Anything marked `implemented` is exercised by `test_dj4_deepseek_w1.ts` or an
existing hosted test; anything `planned` is **not** yet available and must not be reported as
supported by a client.

**Sources of truth (import, never copy):**

| Concern | File |
| --- | --- |
| Frozen cross-lane types (`StudioHudV14`, `HearingV3Summary`, `HybridDeckSnapshot`, `PerformerIntentNote`, `CrateManifestV1`, `SegmentedLatencyBreakdown`, championship weights) | `src/lib/dj/dj4Contracts.ts` |
| Hosted lanes, v3 Ears / speaker health / hybrid / HUD args & response schemas, lead-time math | `src/lib/studio/hostedLanes.ts` |
| MCP tool catalog (`HOSTED_MCP_TOOLS`), JSON-RPC handling, dispatch | `src/lib/studio/hosted/mcp.ts` |
| Session, scope, rate-limit, audit behaviour | `src/lib/studio/hosted/{types,service}.ts` |
| Existing client tooling | `tools/studio-hosted/{mcp-server,live-cli,http-client,contract}.mjs`, `docs/handoffs/PROMPT_DEEPSEEK.md` |

---

## 1. Versioning

| Constant | Value | Meaning |
| --- | --- | --- |
| `HOSTED_MCP_CONTRACT_VERSION` (`mcp.ts`) | `"1.4"` | Tool-surface contract version. Additive to v1.0–v1.3. |
| `hosted_studio_hud` response `protocolVersion` / `version` | `"1.4"` | Identifies the HUD contract on the wire. |
| `HOSTED_MCP_SERVER_INFO` | `{ name: "strudel-studio-hosted", version: "0.3.0" }` | Server identity; `version` is the server semver, not the tool surface. `hosted_help.serverVersion` remains `"0.3.0"`. |
| `SUPPORTED_MCP_PROTOCOL_VERSIONS` | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` | MCP JSON-RPC protocol negotiation (unchanged). |
| `HOSTED_CONTRACT_V12` (`hostedLanes.ts`) | `"1.2"` | Hosted snapshot / sync wire contract; untouched by v1.4. |

**Compatibility promise:** every v1.0–v1.3 tool keeps its name, scope, arguments, limits and
response shape. v1.4 adds `hosted_studio_hud` (26th tool) and optional fields
(`earsV3`, `speakerHealth`, `hybrid` on `HostedTakeStatus`); the v1.3 `hearing` / `soundReadingSchema`
stay strict and unchanged. Clients must ignore unknown additive fields.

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

### 2.1 Scope per tool (v1.4 catalogue, 26 tools)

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
| `hosted_crate_browse` | planned (DS-W2) | `read` | yes |
| `hosted_cue_preview` | planned (DS-W2) | `read` | no (isolated preview only) |
| `hosted_deck_perform` | planned (DS-W2) | `control` | no |
| `hosted_bundle_schedule` | planned (DS-W2) | `control` | no |
| `hosted_cue_replace` / `hosted_cue_cancel` | planned (DS-W2) | `perform` | no |

`hosted_help.tools` is kept 1-to-1 with `tools/list`; v1.4 adds
`{ name: "hosted_studio_hud", scopes: ["read"], since: "1.4" }` inside `mcp.ts` so the
service-owned catalogue does not need editing.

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

## 6. Planned v1.4 commands (DS-W2 — specified, not yet implemented)

These are frozen here so clients, tests and the spec agree before DS-W2. They require the
implemented Wave-1 crate manifest (`src/lib/dj/crateManifest.ts`) and hybrid engine (WorkBuddy).

| Command | Scope | Arguments (limits) | Response fields |
| --- | --- | --- | --- |
| `hosted_crate_browse` | `read` | `grantId?` (<=80), `limit?` 1..32. Grant is created by the musician for named `trackIds`; browse never follows sync or filesystem changes. | `{ contentTrust: "untrusted-data-display-only", crateId, grantId, tracks: [{ trackId (trk_…), title, artist, bpm, downbeatSec, durationSec, musicalKey, camelotKey, integratedLufs, cuePointsSec[], stems: DjStemId[], license }] }`. Never a local path. Revoked/expired → `grant_revoked` / `grant_expired` with no crate data. |
| `hosted_deck_perform` | `control` | `requestId?`, `action: load \| cue_preview_ready \| play \| pause \| cue \| beatmatch \| eq \| filter \| loop \| stem \| transition \| stop`, `deck?: A\|B`, `trackId?`, `band?: low\|mid\|high`, `value?`, `stem?: drums\|bass\|vocals\|other\|all`, `stemAction?: mute\|solo\|gain\|restore`, `bars?: 4\|8\|16\|32`, `style?: eq_bass_swap\|filter_blend\|dub_echo_out\|hard_cut\|loop_roll_build\|spinback`, `idempotencyKey?` (<=80). | `{ requestId, action, deck?, status: "scheduled" \| "applied" \| "rejected", reason?, targetBar?, actualBar?, deckSnapshot? }`; `load` only on an idle deck; `cue` is private and must not reach the master. |
| `hosted_cue_preview` | `read` | `deck: A\|B`, `trackId?`, `action: load\|play\|cue\|stop`, `positionSec?` ≥0, `durationMs?` <= 8000, `stem?`, `gain?` 0..1.5 | `{ previewId, deck, action, isolated: true, masterBleed: false, durationMs, peakDbfs?, rmsDbfs? }`; never touches the audience mix and cannot be scheduled by control. |
| `hosted_bundle_schedule` | `control` | `idempotencyKey` 1..80, `targetBar` 1..4096, `beat?` 1..8.75, `label?` <=160, `deckOps?` <=16, `stemOps?` <=16, `transition?` `{from: A\|B, bars: 4\|8\|16\|32, style: 6 enum}`, `codeEdits?` 1..5 `{trackId, source<=4096}`, `mixerOps?` <=8 `{trackId, control, value, durationBars<=256}` (`AtomicBundleScheduleInput`). | **Atomic:** every item is validated before any reaches the live mix; any invalid item → `422`/`409` error with a per-item `issues[]` and **zero changes applied**. Success: `{ requestId, idempotencyKey, status: "scheduled", targetBar, accepted: true, bundle, latency: SegmentedLatencyBreakdown }`. Replays return the same receipt. |
| `hosted_cue_replace` | `perform` | `requestId` (1..80), `targetBar` 1..4096, `beat?`, replacement move (`edits?`, `operations?`, `ramps?`, `label?`), `idempotencyKey?`. | `{ requestId, status: "scheduled" \| "rejected", targetBar, replacedRequestId?, reason? }`. Cutoff is **50 ms before the target bar boundary**: before → replaces; at/after → `cue_locked` (or `late`), never a silent drop; old cue remains intact on rejection. |
| `hosted_cue_cancel` | `perform` | `requestId` (1..80), `idempotencyKey?`. | `{ requestId, status: "cancelled" \| "rejected", cancelledAtBar?, leadTimeMs?, reason? }`; same ±50 ms cutoff; idempotent repeat returns the same result. |
| `hosted_take_control` `go_back` | `control` | existing (`action: "go_back"`) | Existing safe recovery: return to the musician's last saved stable loop; audio never gaps. |

**Idempotency (planned DS-W2):** every mutating v1.4 command accepts `idempotencyKey` (<=80);
duplicate submissions, slow model responses and interrupted tool calls return the original receipt
and never repeat a move. Keys are scoped to the paired session.

**Segmented latency (planned DS-W2):** responses that claim an audible outcome include
`latency: { modelThinkMs, ideTransportMs, engineScheduleDelayMs, audibleVerifyMs, unmeasuredMs }`
(`dj4Contracts.SegmentedLatencyBreakdown`). Unknown segments are `null`, **never 0**; the segments
must cover the interval from request to verified audible change or name what was unmeasured.

**CLI / stdio parity (DS-W2):** `tools/studio-hosted/mcp-server.mjs` and `live-cli.mjs` expose the
same tools; Wave-2 adds dedicated CLI aliases (`live-cli hud`, `live-cli crate`, `live-cli deck`,
`live-cli bundle`) and a parity test that runs the same deck transition, live Strudel edit and
combined monitoring check through (1) `hosted/mcp.ts`, (2) the stdio bridge and (3) the CLI.
`live-cli call --tool hosted_studio_hud --args '{"intendedMoveNote":"…"}'` is the generic entry
point.

---

## 7. Testing and drift control

- `test_dj4_deepseek_w1.ts` (DS-W1) validates: tool catalogue + `hosted_help` parity; unpaired
  refusal; paired 4/4 HUD over the real hosted HTTP route; argument rejection; 7/8 after owner sync;
  `StudioHudV14` conformance (compile-time + `studioHudV14Schema`/`hostedStudioHudSchema` parse);
  all meter/cutoff values in §5.3; hybrid override; speaker-health source and derived fallbacks.
- `test_studio_hosted_mcp.ts` is the existing v1.0–v1.3 contract suite. It asserts the 25-tool
  list/count; Antigravity updates those two assertions to 26 at Gate 1 integration (DS-W1 does not
  edit that file).
- `npx tsx --test test_dj4_deepseek_w1.ts` must stay green; `test_studio_hosted_v12.ts` must stay
  unchanged and green (v1.2 contract untouched).
- Client-side `tools/studio-hosted/contract.mjs` and `http-client.mjs` are guarded by their own
  tests; Wave-2 updates them for the v1.4 commands and adds the parity test.

## 8. Changelog

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-27 | 1.4 (DS-W1) | Adds `hosted_studio_hud` (`StudioHudV14` superset, 4/4 & 7/8 meter-aware lead time, 50 ms cutoff, `earsV3`, `speakerHealth`, `hybrid`, `PerformerIntentNote` telemetry); optional `earsV3`/`speakerHealth`/`hybrid` on `HostedTakeStatus`; v1.3 shapes unchanged. Spec also freezes the planned DS-W2 commands. |
