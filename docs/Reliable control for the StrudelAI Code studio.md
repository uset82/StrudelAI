# Reliable control for the StrudelAI Code studio

**12 December 2026 · Local implementation verified. Hosted release blocked.** [Verification and failure ledger](CODE_STUDIO_CONTROL_HANDOFF.md)

The [deployed Code room](https://strudelai.uset182.chatgpt.site/?room=qa-live-016-mxc6fbal#studio=code) loads. Its current build still requires the wrench menu. The guided controls and paired editor flow below were verified in the local build. The release gate requires a separate check after publication.

The goal is to make the supplied Code studio URL usable for a human or agent that needs to inspect code, propose edits, apply approved changes, run or stop the mix, and recover safely when the browser, audio permission, pairing lease, or deployment fails.

## In scope

- Restore and smoke test the deployed page route before any control work depends on it.

- Make the Code workspace the authoritative target for read, edit, run, stop, and undo operations.

- Keep MCP pairing, broker origin checks, approval flow, revision conflicts, leases, and failure states explicit and observable.

- Make audio unlock and remote execution safe, measurable, and repeatable.

- Verify local and hosted behavior separately with browser tests and release gates.

## Evidence already found

- The root, exact room, capabilities and OpenAPI all returned HTTP 200. A serialized Next fallback caused the earlier false 404 report. Chromium rendered the Code workspace with the original room and fragment intact.

- Public HTTP access is discovery-only. Code editor controls are advertised as `local_pairing` and require an explicit paired session.

- Existing repository tests cover editor diffs, approval, hashes, revision conflicts, pairing scopes, leases, audio unlock, stop, undo, tab close, and transport failures.

- The known integration risk is a target mismatch between the Code editor's room draft/editor source and older tools that address a five-track studio project.

## Release decisions

- **Chosen control boundary**. The first release guarantees a local paired bridge. Hosted remote control remains a follow-up phase after the local route, pairing, editor, audio, and recovery gates pass.

- **Chosen acceptance environment**. Release-blocking checks run against local `http://127.0.0.1:3163` and the exact hosted URL in Chromium at desktop and mobile sizes.

## Acceptance walkthrough

1. Open the supplied URL and assert that the application shell and Code workspace are present.

2. Read the visible editor source and its document revision through the paired bridge.

3. Preview a diff without changing the editor, approve it, and apply it only if the revision still matches.

4. Type in the editor to force a conflict and verify that the stale apply is rejected without overwriting the user's text.

5. Use the browser's local gesture to unlock audio, run the mix, inspect meter data, stop it, and undo the last edit.

6. Close the tab or revoke the lease and verify a bounded, redacted failure response.

## Success evidence

- The deployed page route returns the app shell and Code workspace rather than a 404.

- Pairing succeeds with explicit `read`, `edit`, and `perform` scopes and no secret leakage.

- Read state matches the exact visible Code source, including document ID and revision.

- Preview is side-effect free, apply increments the revision, stale apply returns `revision_conflict`, and undo restores the exact prior source.

- Run before unlock returns `user_action_required` with no audio side effect. Run after one local gesture returns measured peak/RMS data. Stop is idempotent.

- Lease expiry, revocation, and tab close produce bounded errors within the agreed timeout.

## Implementation checklist

Checked items refer to the local implementation unless they explicitly mention the deployed site. The phases below are ordered by dependency. Each checkbox names the behavior to implement and the evidence that proves it works.

## Original friction map

- **P0 deployment and route**. The exact URL can return a 404 page even while Studio APIs respond. A page smoke gate must prove the app shell and Code workspace exist before pairing is tested.

- **P0 session bootstrap**. The deep link reaches Code but the session remains local and disconnected. The pairing panel is hidden behind the wrench menu and can show `Awaiting approval`. A room ID provides context and does not grant authorization.

- **P0 provider timeout**. Code requests enter the coding assistant path, wait through an OpenRouter timeout, and retry the same provider failure. The deterministic `/api/agent` fallback is available on the simpler path but is not used for this coding failure.

- **P1 target mismatch**. Older tools can address a five-track studio project while Code edits a room draft/editor source. Every bridge operation must use one document ID, source hash, and revision from the visible editor.

- **P1 permission and lease friction**. Pairing needs explicit `read`, `edit`, and `perform` scopes, a one-use code, an origin allowlist, a bounded lease, idempotency, and redacted diagnostics.

- **P1 audio state mismatch**. The player can report `Audio ready` or `Pause` while the live session remains `IDLE` and meters stay flat. Transport, audio unlock, and meter state need one observable contract.

- **P1 layout and discoverability**. The Code view is dense and the main pairing action is buried. The user needs a guided CTA with clear local audio, provider, and pairing states.

- **P1 genre fallback quality**. Adjectives such as `short warm` and `clear bassline` can fall through to a generic template with the wrong genre traits. Fallback planning must preserve intent and tempo characteristics.

## Phase 0 — Baseline and reproduction

- [x] Record the current response for the exact URL, the root route, `/api/studio/capabilities`, and `/api/studio/openapi`.

- [x] Document the baseline and reproduce the affected paths in controlled tests. Provider errors and flat meters were tested with fixtures and browser telemetry. No live provider outage was established.

- [x] Map each symptom to its owner and current test. Add a small failure ledger with expected status, observed status, and the next diagnostic signal.

- [x] Establish the release test targets: local `http://127.0.0.1:3163` and the exact hosted URL in Chromium at desktop and mobile sizes.

## Phase 1 — Restore the page and make pairing understandable

- [x] Confirm the deployed page works and preserves `room` plus `#studio=code`. No route change was necessary.

- [x] Add a route smoke test that requires HTTP success, the app marker, the Code workspace marker, and no rendered 404.

- [x] Verify the existing exact deployment origin allowlist. Add an expected-origin diagnostic on single-origin deployments and deny mismatches without a CORS grant.

- [x] Keep discovery endpoints separate from control endpoints. The local bridge must be the only control path in this release.

- [x] Add a visible pairing status strip with `Disconnected`, `Awaiting approval`, `Paired`, `Expired`, and `Revoked` states.

- [x] Replace the hidden-only wrench flow with a guided `Connect to Codex` action that opens the existing pairing panel and explains each permission.

- [x] Display the three independent states beside the action: local audio, provider, and pairing.

- [x] Verify that a room URL alone never creates authorization and that closing or refreshing the tab clears the expected lease state.

## Phase 2 — Make Code the authoritative document

- [x] Make `useCodeEditorBridge` read the exact visible Code source, document ID, content hash, and revision.

- [x] Route read, preview, apply, run, stop, and undo through that same document identity.

- [x] Keep preview side-effect free and show the proposed diff before approval.

- [x] Require an approval record and matching revision for apply. Increment the revision only after a successful write.

- [x] Return `revision_conflict` when the user types after preview. Preserve the user's current source and return enough state to re-read it.

- [x] Make undo restore the exact prior source and revision-safe state.

- [x] Add browser coverage for read parity, preview, approved apply, stale apply, invalid code rejection, and undo.

## Phase 3 — Harden permissions, leases, and failure behavior

- [x] Enforce explicit `read`, `edit`, and `perform` scopes at every bridge method.

- [x] Bind one-use pairing codes to the intended origin and tab. Keep credentials in memory and require fresh pairing on refresh. The broker bounds an unreachable tab to a 30-second lease.

- [x] Enforce the command TTL and at-most-once idempotency contract. Make Stop safe to repeat.

- [x] Return typed failures for `pairing_revoked`, `tab_unreachable`, `user_action_required`, `revision_conflict`, and provider timeout.

- [x] Show the one-time pairing code only during redemption. Keep credentials out of diagnostics, logs, screenshots and test output.

- [x] Verify revoke, expiry, disconnect, tab close, and reconnect behavior with bounded timeouts.

## Phase 4 — Make the DJ performance loop reliable

- [x] Require one local browser gesture to unlock audio. Before unlock, Run returns `user_action_required` and leaves the editor and transport unchanged.

- [x] After unlock, Run starts the same transport state observed by the Code UI, socket layer, and meter bus.

- [x] Publish measured peak/RMS data when playback is active and show a clear stopped or idle state when it ends.

- [x] Make Stop idempotent and make a second Run either resume the current document or return a clear state conflict.

- [x] Add a visible recovery action for blocked audio and for a disconnected pairing lease.

- [x] Verify the complete flow: read → preview → approve → apply → unlock → run → meter → stop → undo.

## Phase 5 — Bound provider failures and preserve musical intent

- [x] Add a client-visible deadline and cancellation path to Code chat generation.

- [x] On provider timeout, quota, or invalid coding output, stop waiting and select the deterministic local pipeline or present an explicit `Try built-in take` action for supported compositions.

- [x] Make Retry avoid repeating the same failed provider call without a changed request or a local fallback choice.

- [x] Keep the current editor source unchanged when a provider response is ambiguous or invalid.

- [x] Separate genre detection from adjective parsing so prompts such as `short warm house groove with a clear bassline` keep house rhythm, tempo, bass role, and density.

- [x] Add regression tests for provider timeout, 429, malformed coding response, retry, local fallback, and adjective-rich genre prompts.

## Phase 6 — Verification and release gates

- [x] Run the focused bridge, pairing, browser, and coding assistant tests.

- [x] Run `npm run test:music-quality`, `npm run lint`, and `npm run build` for the final integration.

- [ ] After publication, rerun the hosted Chromium gate with `--require-guided` at all five sizes. Local desktop and mobile passed. The current public deployment failed at the pairing entry.

- [x] Treat the release as blocked when the page route is 404, pairing needs more than one approval attempt, Code state differs from the visible editor, stale apply overwrites typing, audio runs before unlock, meters stay flat during active playback, or provider failure leaves the user waiting.

- [x] Save a short handoff with the exact environment, browser version, routes, test commands, and any remaining physical-audio uncertainty.

## Deferred phase — hosted remote connector

- [ ] Design a separate hosted v1.3 control contract with explicit authentication, origin policy, lease storage, audit events, and rate limits.

- [ ] Add a remote connector only after the local release gates pass and the hosted route is continuously smoke-tested.

- [x] Keep hosted discovery responses from implying that Code actions are remotely executable until the connector is actually enabled.

## Final decisions

- Local paired bridge first, with local and hosted Chromium checks as release-blocking acceptance gates. Hosted remote execution remains deferred until the local gates pass.
