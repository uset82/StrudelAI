# DeepSeek — paired Grow protocol handoff

**Owner:** DeepSeek (paired IDE commands and chat intent)
**Branch:** `codex/browser-audio-pipeline`
**Base:** `1a76510`
**Tested source SHA:** `65bc672` (implementation `366aee3`, fixture follow-ups `1d6b193`, project-revision fingerprint fix `ad13b3b`, and per-slot growth fingerprint fix `65bc672`; this handoff is a later docs-only commit)
**Scope:** `src/lib/studio/gardenPaired.ts`, Garden portions of `pairing.ts`, `pairing-http.ts`, `browser-pairing-types.ts`, `capabilities.ts`, `tools/studio-live-client.ts`, `test_studio_grow_paired.ts`, `test_studio_commands.ts`.

## Status by task

| ID | Status | Evidence |
|---|---|---|
| 02 dependency | **passed** | The paired request/receipt uses Codex's `GardenComparisonSnapshot`/`GardenVariationRequest`/`GardenVariationReceipt` from `src/lib/studio/gardenComparison.ts`, not a parallel shape. Fixture: `docs/design/studio-ui/verification/grow/deepseek/fixtures.json`. |
| 06 | **passed** | `garden_inspect` (read) and `garden_request_variations` (draft) added to the live client; broker route `POST /v1/sessions/{id}/garden-variations`; pending, duplicate, stale, project-edit, selection-growth, wrong-room, disconnected and silent-state tests pass. Integrated Chromium + stdio MCP reached the ready receipt with the same three IDs, duplicate retry and wrong-room 409. `garden_plan_patch` v1 and `garden_propose_patch` remain untouched and their existing tests still pass. |
| 10 | **partially passed / rerun pending** | The local production browser + MCP stdio run pairs, applies a hand-written bass, requests three variants and gets the same A/B/C IDs in browser and IDE. It then hit two broker fingerprint bugs: an unrelated project revision and the per-slot growth array changed on B selection at the same plant revision. Both are fixed (`ad13b3b`, `65bc672`) with regressions. The preview must be rebuilt before the Apply/Undo/Playlist leg can be re-run; task 10 is not claimed passed. |

## Contract delivered

### Snapshot lane

The browser's pairing snapshot may include:

```json
"garden": {
  "version": 1,
  "roomId": "bass-room-7",
  "projectRevision": 0,
  "plantRevision": 7,
  "seed": "bass-subsoil",
  "depth": "wild",
  "sounding": false,
  "target": { "trackId": "bass" },
  "selectedBranch": 3,
  "growth": [0.05, 0.13, 0.2, 0.28, 0.35, 0.43, 0.5, 0.58, 0.65, 0.73, 0.8, 0.88],
  "selectedSlot": "Original",
  "candidates": null
}
```

This is `GardenComparisonSnapshot` from `src/lib/studio/gardenComparison.ts`. Selection (`selectedSlot`), audition (`sounding`), candidate family and capture state are browser-owned and never imply playback. The fixture contains `selectedSilentB` and `soundingB` to make that distinction testable, plus a ready snapshot with candidate timbres.

### Tools

`garden_inspect` — no arguments, read scope. Returns `{ garden: GardenComparisonSnapshot }` without selecting, auditioning, applying or playing.

`garden_request_variations` — draft scope. Input:

```json
{
  "prompt": "Give this bass more bite",
  "requestId": "grow-bass-1",
  "projectRevision": 0,
  "plantRevision": 7,
  "trackId": "bass",
  "drumVoice": null
}
```

Only `prompt` is required. The active snapshot supplies room, target, seed, project revision and plant revision. A prompt that names a different track or drum voice returns `target_mismatch`; two track names return `ambiguous_target`; an explicit stale revision returns `revision_conflict`. The request is deterministic for a given prompt and snapshot.

The tool returns `pending` immediately, with the exact `GardenVariationRequest` and `playback: "not_started"`, `applied: false`. It never returns candidate IDs before acknowledgement. Use `paired_draft_status`; a ready receipt contains:

```json
{
  "status": "ready",
  "requestId": "grow-bass-1",
  "roomId": "bass-room-7",
  "projectRevision": 0,
  "plantRevision": 7,
  "candidateIds": {
    "A": "cand_bass_subsoil_r7_A",
    "B": "cand_bass_subsoil_r7_B",
    "C": "cand_bass_subsoil_r7_C"
  }
}
```

A rejected receipt has `status: "rejected"` and one of `invalid_request`, `wrong_room`, `stale`, `wrong_target`, `unavailable`, `id_conflict`. A duplicate request ID with identical request content returns the same receipt; with different content it is `request_conflict`; another room token gets `unauthorized`.

### Browser receiver contract for Codex

Pending delivered by `sync`:

```json
{
  "kind": "garden",
  "requestId": "grow-bass-1",
  "request": { "version": 1, "roomId": "bass-room-7", "requestId": "grow-bass-1", "projectRevision": 0, "plantRevision": 7, "target": { "trackId": "bass" }, "intent": "Give this bass more bite" },
  "expiresAt": 1796130000000
}
```

Codex should:

1. Add the `garden` lane to the browser snapshot from the registered `GardenComparisonPort.inspect()`.
2. When `pending.kind === "garden"`, call `gardenComparison.requestVariations(pending.request)` exactly once.
3. Ack with `{ requestId, status: receipt.status === 'ready' ? 'staged' : 'rejected', garden: receipt }`. The broker validates and stores the ready receipt.
4. Keep selection, capture, Apply and Playlist sync as separate musician actions. The protocol never starts audio, fetches a microphone, captures a phrase, applies a candidate or syncs Playlist.
5. A cold page stays silent: inspect/request/ack only move data.

If the port rejects, forward the receipt's `reason` as the ack `reason` for plain-language UI; the broker stores the rejected receipt when supplied.

### Preserved APIs

- `garden_plan_patch` remains the version-1 deterministic portable recipe, branches 0–8.
- `garden_propose_patch` still submits a whole-track source draft for browser review.
- All five track keys, `/api/agent` request/response fields and the chat/code/musicgen paths are untouched.

## Commands and results

At `65bc672`:

```powershell
npx tsx --test test_studio_grow_paired.ts
# 9 tests, 9 pass, 0 fail

npx tsx --test test_studio_commands.ts test_studio_browser_pairing_relay.ts test_studio_grow_paired.ts
# 21 tests, 21 pass, 0 fail

npx tsx --test test_studio_pairing.ts
# 23 tests, 23 pass, 0 fail

npx tsx --test test_studio_cli.ts
# 22 tests, 22 pass, 0 fail

npx eslint src/lib/studio/gardenPaired.ts src/lib/studio/pairing.ts src/lib/studio/pairing-http.ts src/lib/studio/browser-pairing-types.ts src/lib/studio/capabilities.ts tools/studio-live-client.ts test_studio_grow_paired.ts test_studio_commands.ts
# clean (no warnings)

npx tsc --noEmit
# green in the integrated working tree after Codex's gardenPhraseCapture landed

npm run lint
# 0 errors, 3 warnings in parallel Garden UI files (GardenRadialControl.tsx x2, homeGardenContracts.ts x1), not this lane
```

The integrated browser/MCP check was run against Codex's local production preview. It passed pairing, hand-written-bass Apply, request, ready receipts, duplicate IDs and wrong-room rejection; it then exposed the two fingerprint 409s above, both now fixed. A rebuilt preview is required before marking the Apply leg green.

`npx tsc --noEmit` was **not green** at handoff time because Codex's in-flight files referenced `@/lib/studio/gardenPhraseCapture` and `captureGardenPhrase`, which did not yet exist, and `SynplantGarden.tsx` had an in-progress audition-status type. None of those errors are in this lane. Re-run after Codex lands those files; do not report this lane as type-checked until then.

## What was not tested

- A real desktop VS Code/Cursor **GUI** pairing: the MCP stdio client is real, but the harness drives it, not a person typing in an IDE chat.
- The final Apply, Undo and Playlist-sync pass: the integrated harness times out at the Apply-to-track step, which belongs to Codex/Antigravity.
- The public hosted pairing path. The local loopback broker/client is exercised; if the public hosted path is expected to carry Grow, it still needs its own adapter/ack route and is not covered here.
- No provider, external model, microphone or secret was used. The fixture is redacted and contains no tokens.

## Evidence paths

- Implementation: `src/lib/studio/gardenPaired.ts`, `src/lib/studio/pairing.ts`, `src/lib/studio/pairing-http.ts`, `tools/studio-live-client.ts`.
- Tests: `test_studio_grow_paired.ts`, updated `test_studio_commands.ts` capability inventory.
- Fixture and copy: `docs/design/studio-ui/verification/grow/deepseek/fixtures.json`.
- Shared contract: `src/lib/studio/gardenComparison.ts` (Codex-owned).
