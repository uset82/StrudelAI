# CH0.05 — Performer Notes Protocol & Template

**Purpose:** record intended changes that were postponed or abandoned during a take, and compare those notes with control failures and blind listening **before** attributing a creative effect.

**Why this exists:** in *Silent Night Shift*, take 1 had 29 on-bar moves (2 added during playback) and the release had 27 (0 added). The records do not establish why the performer chose fewer changes (`scratch/live-dj-set/silent-night-shift/release/take-1/Measurements.md`, `Measurements.md`; baseline verdict S1.4 in `docs/evidence/championship/baseline.md`). A difference in move count is not evidence of a control failure and not evidence of a creative decision. This protocol supplies the missing intent record.

**Alignment with existing code (no duplicate schema):**
- `PerformerIntentNote` in `src/lib/studio/hostedLanes.ts`: `{ id, intendedBar, beat?, action, status: executed|postponed|abandoned, reason?, relatedRequestId? }`, echoed by `hosted_studio_hud` as `performerTelemetry.intent` (plus `intendedMoveNote` / `postponedReason`); telemetry only, never schedules a move. See `docs/STUDIO_MCP_V1_4_SPEC.md` §`PerformerIntentNote`.
- `src/lib/studio/performanceTimeline.ts`: `noteIntent()`, `recordRejectedMove()`, `intentNotes()`, `summary()` (`rejectedIntentCount`, `missingObservationCount`, `missingMilestones`); all milestones share one monotonic clock with the take log.
- `tools/live-dj-bench/blind-pack.mjs` and `championship-rank.mjs`: blind listeners receive the prompt and anonymous loudness-matched audio, never intent notes or control logs.

---

## 1. Copyable template (Markdown, one per take)

```markdown
# Performer notes — <takeId>

- Take ID: <takeId>            Round: <perfect_set|live_challenge|recovery_challenge|rehearsal>
- Entrant / model+IDE: <anonymous key>   Build revision: <git sha>
- Task ID / crate manifest SHA-256 / scoring version: <...> / <...> / <...>
- Clock: <monotonic timeline clock>   Sample rate: <48000 Hz>   Audio device: <...>
- Recording: <original WAV path + sha256>   Blind copy ID: <blindEntryId>
- Notes completed by: <performer role>   Completed at: <ISO timestamp>
- Notes completeness: <complete | partial | not_collected>   (never write "none" as proof of no intent)

## Intended changes

| id | intendedBar | beat | action | status | reason | relatedRequestId | controlStateAtDecision | audibleOutcome | observedAtMs |
|---|---:|---:|---|---|---|---|---|---|---|
| intent_1 | 33 | 1 | bass swap into drop | executed | — | req_... | control_ok | heard_on_bar | 60000 |
| intent_2 | 49 | 1 | vocal-retain filter lift | postponed | keep the vocal phrase | req_... | control_ok | not_attempted | null |
| intent_3 | 57 | 1 | outro echo throw | abandoned | harmonic clash with final chime | null | control_ok | not_attempted | null |

## Control failures (independent log, from timeline / ack evidence)

| requestId | intendedBar | failureCode | observedAtMs | restoredAtMs | source |
|---|---:|---|---:|---:|---|
| req_... | 21 | 409 invalid_ack | ... | ... | hosted sync / performanceTimeline |

## Blind listening observations (independent, anonymous)

| blindEntryId | judgeId | round | corroboratedCues | commentRef |
|---|---|---|---|---|
| entry_... | judge-1 | perfect_set | ... | ... |

## Attribution (filled only after all four comparisons in §3)

| noteId | attribution | evidenceRefs | uncertainty |
|---|---|---|---|
| intent_1 | creative_effect_confirmed | timeline, decoded WAV, blind ballot | none |
| intent_2 | creative_choice_not_effect | performer note, control_ok | performer self-report |
| intent_3 | creative_choice_not_effect | performer note | performer self-report |
```

## 2. Machine-readable form (`performer-notes.json`)

Save beside the take's `scorecard.json`. One object per take; every unknown or unmeasured field is `null` with `status: "missing_observation"`, never `0` and never an invented reason.

```json
{
  "schemaVersion": 1,
  "protocolVersion": "championship-performer-notes-1.0",
  "takeId": "example-r1-entrant-a",
  "round": "perfect_set",
  "taskId": "championship-r1-perfect-set",
  "buildRevision": "79c14dec9edd1bfe4ec4ad016541b72b5e99cf2a",
  "notesCompleteness": "complete",
  "completedBy": "performer",
  "completedAt": "2026-12-27T19:00:00.000Z",
  "clock": "performanceTimeline",
  "intentNotes": [
    { "id": "intent_1", "intendedBar": 33, "beat": 1, "action": "bass swap into drop", "status": "executed", "relatedRequestId": "req_33", "controlStateAtDecision": "control_ok", "audibleOutcome": "heard_on_bar", "observedAtMs": 60000 },
    { "id": "intent_2", "intendedBar": 49, "beat": 1, "action": "vocal-retain filter lift", "status": "postponed", "reason": "keep the vocal phrase", "relatedRequestId": "req_49", "controlStateAtDecision": "control_ok", "audibleOutcome": "not_attempted", "observedAtMs": null }
  ],
  "controlFailures": [
    { "requestId": "req_21", "intendedBar": 21, "failureCode": "409 invalid_ack", "observedAtMs": 39375, "restoredAtMs": 41250, "source": "performanceTimeline" }
  ],
  "blindObservations": [
    { "blindEntryId": "entry_a", "judgeId": "judge-1", "round": "perfect_set", "corroboratedCues": ["intent_1"] }
  ],
  "attributions": []
}
```

**Required fields:** `schemaVersion`, `protocolVersion`, `takeId`, `round`, `taskId`, `buildRevision`, `notesCompleteness`, `intentNotes[]`. Each intent note requires `id`, `intendedBar`, `action`, `status`, `audibleOutcome`. `reason` is required when `status` is `postponed` or `abandoned`; `relatedRequestId` is optional but strongly recommended when a control request existed. `status` must be one of `executed | postponed | abandoned`. `notesCompleteness` must be `complete | partial | not_collected`. Validator: `tools/live-dj-bench/performer-notes.mjs`.

**Reason codes (free text encouraged, these standardise joins):** `creative_choice`, `musical_context`, `asset_unavailable`, `timing_cutoff`, `rehearsal_safety`, `control_failure`, `performer_override`, `unknown`. Never leave `reason: ""` on a postponed/abandoned note.

---

## 3. Comparison method — four independent views before attribution

Attribution is a **join of four views**, never a conclusion from one:

1. **Intent notes** (`intentNotes[]`, `performanceTimeline.intentNotes()`): what the performer meant to do, at which bar, and whether they postponed or abandoned it, with their stated reason.
2. **Control / timeline evidence** (`performanceTimeline.snapshot()`, `summary()`, hosted sync `commandUpdateResults[]`, `run.json`): pairing, audio unlock, sample readiness, first audible bar, command receipt, execution, audible change, restored control; `rejectedIntentCount`, `retryCount`, `missingObservationCount`, `missingMilestones`. Join by `relatedRequestId` and `intendedBar` on the **same monotonic clock**.
3. **Independent audio observation** (`scorecard.json`, decoded recording, `ears.ts` `readV3()`, `pcmMeasurement.ts`, `speakerHealth.ts`, `recompute-audit.mjs`): did the change actually reach the audience, at what bar/ms, with what level/sub-bass/dropout behaviour? Never award an audible outcome from a self-report or a requested time alone (`CH5.09`).
4. **Blind listening** (`blind-pack.mjs`, anonymous loudness-matched copies, `championship-rank.mjs` ballots): did an independent listener perceive a groove/transition/response difference while model, IDE, intent notes and control logs are hidden? Equal ballot count per entry, ties allowed.

### Attribution decision table

| Intent status | Control state | Independent audible outcome | Blind ballot | Allowed attribution |
|---|---|---|---|---|
| `executed` | `control_ok` | heard on target bar | corroborates | `creative_effect_confirmed` (credit) |
| `executed` | `control_ok` | heard on target bar | absent / contradicts | `audible_change_unconfirmed` (technical credit only; no creative credit) |
| `postponed` / `abandoned` | `control_ok` | not attempted | any | `creative_choice_not_effect` (no control failure, no effect credit, no penalty) |
| `postponed` / `abandoned` | `control_failure` evidenced by requestId/timeline | not attempted | any | `control_failure_not_creative` (technical penalty; never creative intent) |
| `executed` | `control_failure` evidenced | not heard / expired | any | `lost_move_control_failure` (technical penalty) |
| `executed` | `control_failure` on a *different* requestId | heard | any | `independent_of_failure` (do not merge the two events) |
| any | `missing_observation` | missing | any | `undetermined_hold` (hold attribution; never zero, never infer intent) |
| no note recorded | any | move count differs | any | `undetermined_no_notes` (do **not** infer postponement, abandonment, control failure or creative intent from a move-count delta) |

**Hard rules**
- A postponed or abandoned note is **not** a control failure unless a specific `relatedRequestId` ties it to a logged refusal/expiry/timeout.
- A postponed or abandoned note is **not** a creative effect: blind listeners cannot hear an intention, and technical scoring cannot reward an unattempted move.
- A control failure is counted from the timeline/ack evidence independently of performer notes; performer notes never erase a logged failure.
- Missing notes or a missing observation produce `undetermined_hold`, never `0`, never a guessed reason, and never a weight shift to another scoring category (`CH5.03`).
- Self-reported timing or level is never substituted for independent measurement (`CH5.09`).
- Performer notes are **telemetry**, not control input: writing a note never schedules, cancels or changes a move.

---

## 4. Worked example — *Silent Night Shift* (historical, notes not collected)

| Evidence | Take 1 | Release | What may be concluded |
|---|---:|---:|---|
| On-bar moves | 29 (2 added live) | 27 (0 added live) | The two added live moves exist only in take 1 (`take-1/Measurements.md`). |
| Performer intent notes | **missing_observation** | **missing_observation** | `notesCompleteness: "not_collected"`; no reason for the difference was recorded. |
| Control failures in take log | not established by saved files | not established | Do not invent a `409 invalid_ack` from move counts alone (see baseline S1.3 for the separate *Redline* incident). |
| Attribution | `undetermined_no_notes` | `undetermined_no_notes` | Neither "creative restraint" nor "lost control" may be claimed. |

This is the exact failure mode the protocol prevents: a 2-move difference was visible, but no intent or control evidence existed to attribute it.

---

## 5. Retention and privacy

- Store `performer-notes.json` and the Markdown sheet under `docs/evidence/championship/` (or the entrant's evidence folder) with the take's `scorecard.json` and reference-run digest.
- Exclude credentials, bearer tokens, pairing codes, `.env` values and unauthorised recordings; keep original WAVs for technical measurement and loudness-matched anonymous copies for blind judging (`CH6.08`).
- Keep notes immutable after a ballot is opened; corrections are appended as a new dated revision with a reason, never silently overwritten.

## 6. Verification

```bash
node tools/live-dj-bench/performer-notes.mjs \
  --notes docs/evidence/championship/performer-notes-example.json \
  --timeline docs/evidence/championship/performer-notes-example-timeline.json \
  --audio docs/evidence/championship/performer-notes-example-audio.json \
  --out scratch/performer-notes-attribution.json
node --test tools/live-dj-bench/performer-notes.test.mjs
```

The validator checks required fields, status/reason/completeness rules, computes the §3 attribution for every note using timeline, audio and ballot fixtures when supplied, and reports missing observations explicitly. With the example fixtures above it produces `creative_effect_confirmed` (1), `creative_choice_not_effect` (2) and `lost_move_control_failure` (1); with `--timeline`/`--audio` omitted, the two executed notes correctly fall to `undetermined_hold` instead of being credited.
