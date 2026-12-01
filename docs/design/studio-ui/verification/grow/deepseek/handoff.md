# DeepSeek — paired Grow protocol handoff

**Owner:** DeepSeek (paired IDE commands and chat intent)
**Branch:** `codex/browser-audio-pipeline`
**Base:** `1a76510`
**Tested source SHA:** `65bc672` plus Codex's parallel working-tree files for the integrated browser run (the dev preview at `127.0.0.1:3100` compiled the current tree); this handoff is a later docs-only commit
**Scope:** `src/lib/studio/gardenPaired.ts`, Garden portions of `pairing.ts`, `pairing-http.ts`, `browser-pairing-types.ts`, `capabilities.ts`, `tools/studio-live-client.ts`, `test_studio_grow_paired.ts`, `test_studio_commands.ts`.

## Checklist status

- [x] **02 dependency.** Versioned inspect/request/acknowledgement agrees with Codex's `gardenComparison.ts`; room, target, project/plant revisions, request ID and candidate IDs are included. The deterministic fixture is in this folder.
- [x] **06 (inspect + three variants).** Legacy `garden_plan_patch` v1 and `garden_propose_patch` remain intact; live twelve-branch inspection works for read-only pairings; draft pairings can request exactly three variants. No external model is needed for the deterministic protocol test.
- [x] **06 (intent, ack, failures).** Pending stays pending until acknowledgement; duplicate IDs are idempotent; stale, disconnected, wrong-room and cold/silent cases are tested. Selection, capture, Apply and Playlist sync are separate actions.
- [x] **10.** The integrated Chromium + stdio MCP harness now passes the complete joined workflow on the live dev preview: same A/B/C IDs in browser and IDE, B audition without microphone, timbre-only Apply, Undo, preserved manual Playlist clip, and explicit Playlist sync. Caveat: this is Codex's MCP harness, not a human typing in a desktop IDE GUI; the production preview still needs a rebuild rerun for release evidence.

## Status by task

| ID | Status | Evidence |
|---|---|---|
| 02 dependency | **passed** | The paired request/receipt uses Codex's `GardenComparisonSnapshot`/`GardenVariationRequest`/`GardenVariationReceipt` from `src/lib/studio/gardenComparison.ts`, not a parallel shape. Fixture: `docs/design/studio-ui/verification/grow/deepseek/fixtures.json`. |
| 06 | **passed** | `garden_inspect` (read) and `garden_request_variations` (draft) added to the live client; broker route `POST /v1/sessions/{id}/garden-variations`; pending, duplicate, stale, project-edit, selection-growth, wrong-room, disconnected and silent-state tests pass. Integrated Chromium + stdio MCP reached the ready receipt with the same three IDs, duplicate retry and wrong-room 409. `garden_plan_patch` v1 and `garden_propose_patch` remain untouched and their existing tests still pass. |
| 10 | **passed (harness path)** | `node --import tsx tools/test-studio-grow-paired-browser.mjs http://127.0.0.1:3100` finished with: "PASS: production Chromium + stdio MCP returned the same three IDs, rejected wrong-room and stale requests, auditioned B without a microphone, applied only bass timbre, and kept the manual Playlist clip through Apply and Undo. Explicit sync updated the Playlist." The pair was a real MCP stdio client, not a human GUI session; the production preview at 3137/3138 predates the final growth-fingerprint fix and must be rebuilt by Codex for release evidence. |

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

The integrated browser/MCP check was run against the live dev preview on `127.0.0.1:3100` with Codex's harness:

```powershell
node --import tsx tools/test-studio-grow-paired-browser.mjs http://127.0.0.1:3100
# PASS: production Chromium + stdio MCP returned the same three IDs, rejected
# wrong-room and stale requests, auditioned B without a microphone, applied only
# bass timbre, and kept the manual Playlist clip through Apply and Undo.
# Explicit sync updated the Playlist.
```

That run used the current working tree (including the two fingerprint fixes) and a real MCP stdio client. The production preview must be rebuilt and re-run by Codex for release evidence.

`npx tsc --noEmit` was **not green** at handoff time because Codex's in-flight files referenced `@/lib/studio/gardenPhraseCapture` and `captureGardenPhrase`, which did not yet exist, and `SynplantGarden.tsx` had an in-progress audition-status type. None of those errors are in this lane. Re-run after Codex lands those files; do not report this lane as type-checked until then.

## What was not tested

- A real desktop VS Code/Cursor **GUI** pairing: the MCP stdio client is real, but the harness drives it, not a person typing in an IDE chat.
- The rebuilt **production** preview: the passing integrated run used the dev preview at `127.0.0.1:3100`; the existing 3137/3138 builds predate the final fingerprint fix. Codex must rebuild for release evidence.
- The public hosted pairing path. The local loopback broker/client is exercised; if the public hosted path is expected to carry Grow, it still needs its own adapter/ack route and is not covered here.
- No provider, external model, microphone or secret was used. The fixture is redacted and contains no tokens.

## Evidence paths

- Implementation: `src/lib/studio/gardenPaired.ts`, `src/lib/studio/pairing.ts`, `src/lib/studio/pairing-http.ts`, `tools/studio-live-client.ts`.
- Tests: `test_studio_grow_paired.ts`, updated `test_studio_commands.ts` capability inventory.
- Fixture and copy: `docs/design/studio-ui/verification/grow/deepseek/fixtures.json`.
- Shared contract: `src/lib/studio/gardenComparison.ts` (Codex-owned).
