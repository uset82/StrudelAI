# Editor bridge: let a Claude app session edit, run, stop and undo in the open Code editor

ZCode task plan. Lead: Claude. Written 2026-12-03 against `codex/browser-audio-pipeline` @ `f4363c7`. Line numbers refer to that commit.

## Start prompt for ZCode

> You are ZCode. Implement the StrudelAI editor bridge in `docs/STUDIO_EDITOR_BRIDGE_ZCODE_PLAN.md`.
> - Work only in your own worktree (T0) and do tasks T0–T9 in order.
> - After each task, run its Check and add one line to your handoff.
> - Stop after two failed attempts at the same problem and report.
> - Never print `.env.local` values or pairing tokens. Do not push or merge.

## 0. Goal and scope

**Problem.** The user asked an assistant in the Claude desktop app to edit or run a pattern. The session was in the Code tab or Cowork, with StrudelAI open in the built-in browser pane. The assistant could read the page but answered that no connected tool could click the editor, insert code or press Run.

**Goal.** Fix the missing capability, not that message. The same assistant chat must be able to:
- read the open project
- make an authorized, reversible edit in the editor the user is looking at
- run and stop it
- undo the edit
- verify what happened

**Scope:**
- **Host:** the Claude desktop app. The Code tab uses the project `.mcp.json`; Cowork uses the desktop app's MCP config.
- **Studio copy:** a local copy, over the existing loopback bridge on 127.0.0.1. Nothing changes on the Netlify site or in the hosted API in this task.
- **Target document:** the visible Code editor, which is the text "Run mix" plays.

## 1. Root cause (verified 2026-12-03)

1. **Wrong registration and mode.**
   - `.mcp.json` starts `strudel-studio` as `npx tsx tools/studio-mcp.ts` with no arguments.
   - That is snapshot mode over an empty in-memory project: `studio_status` returns `revision: 0` with no file.
   - Its instructions say it "never operates browser playback or an online studio session".
   - The desktop app's own MCP config (`claude_desktop_config.json`, used by Chat and possibly Cowork; T8 confirms which) has no `strudel-studio` entry at all.
2. **No route to the open tab from a chat.**
   - The only route is the loopback broker (`tools/studio-pairing.ts`, port 43761), and someone must start it by hand.
   - It accepts one `--origin`, which defaults to `http://localhost:3000`. The shared worktree serves `http://127.0.0.1:3163`.
   - The MCP attaches only if restarted with `--live-session <uuid>` and the `STUDIO_PAIRING_TOKEN` env var. That is needed once per 20-minute pairing, which is impossible mid-chat.
   - The Netlify site cannot pair at all:
     - With hosted pairing off, `canStartBrowserPairing` (`src/lib/studio/browser-pairing-relay.ts`) allows only local http pages.
     - `https://strudelai.netlify.app/api/studio/capabilities` reports `hostedPairing: "disabled"`.
3. **No app-side actions.**
   - Local scopes are only `read` and `draft` (`src/lib/studio/pairing.ts`, `scopeSchema`).
   - Live tools can stage a track draft, and `staged` never means applied.
   - Apply, run, stop and undo are deliberate `user_gesture` exceptions (`src/lib/studio/capabilities.ts:55`).
4. **Wrong document.**
   - Pairing reads and stages the five-track `studioProject` (`src/hooks/useSonicSocket.ts`).
   - The Code editor shows `editorSource = editorDraft ?? incomingSource ?? sessionSource ?? STARTER_SOURCE` (`src/components/SonicInterface.tsx:1052`). Here `incomingSource` is `currentCode`, unless it reads "paused" or "silence".
   - In practice the editor shows the active room draft, which is saved in localStorage (`src/lib/studio/homeCodeDrafts.ts`):
     - Home generations open a new room draft (`openHomeTake`).
     - Any keystroke pins the editor to one (`editRoomDraft`).
   - "Run mix" plays that text on its own `code-editor` audio layer (`handleRunCode` → `updateAudioLayer('code-editor', …)`, `SonicInterface.tsx:866`).
   - So a track edit usually never appears in the editor the user is looking at.

Not the cause: account authorization. The Code tab can call custom MCP tools; a Claude Code session in this repo lists the `strudel-studio` tools.

## 2. Design

**Path:** Claude app chat → `strudel-studio --pairing` (stdio, token kept in process memory) → loopback broker `127.0.0.1:43761` (new `editor-commands` route, new scopes `edit` and `perform`) → the paired tab picks the command up on its existing `/v1/owner/:id/sync` poll → `useCodeEditorBridge` runs it through the app's own handlers → the tab acks with a result → the MCP returns that result.

**No simulated input.** There are no clicks or keystrokes and no generic JavaScript tool.

**App paths reused exactly:**
- **Write:** the "Load session code" path, `setEditorDraft` + `setCurrentCode` + `setSourceRevision(v+1)` (`SonicInterface.tsx:1628-1630`). It remounts `DraftCodeView`, so the screen shows exactly the new text.
- **Run:** `handleRunCode`, the function behind the Run mix button.
- **Stop:** the editor's `stop()` (`SonicInterface.tsx:1111`).

### Tools (MCP `--pairing` mode; existing track/lane tools stay)

| Tool | Input | Effect | Guarantees |
|---|---|---|---|
| `studio_pair` | `{code}` | Redeems the one-time code from the tab and keeps the token in memory. Returns sessionId, scopes, expiresAt, room and document label. | Never returns or logs the token. |
| `studio_disconnect` | `{}` | Forgets the pairing. | — |
| `get_project_state` | `{}` | Returns: <ul><li>sessionId, room and view</li><li>documentId, label and revision</li><li>the exact editor text and its `sourceHash`</li><li>BPM and key</li><li>playback `{editor, transport, runningRevision, audioUnlocked}`</li><li>the last 5 errors and `undoDepth`</li></ul> | Read-only. |
| `validate_code` | `{source}` | Runs the T1 checks and returns diagnostics. | Never touches the editor, audio or broker. |
| `preview_edit` | `{documentId, expectedRevision, newSource}` | Validates against the current text. Returns the unified diff, changed lines (old/new) and an `approvalId`. | Changes nothing. |
| `apply_code` | `{approvalId, expectedRevision, diff, summary}` | Applies the stored previewed text and saves an undo snapshot. Returns the new revision and text. | Never starts playback. |
| `run_code` | `{documentId, expectedRevision}` | Runs exactly that revision through the Run mix path. Returns the engine status and the measured master peak/RMS in dBFS, with `heard: "unknown"`. | Never unlocks audio remotely. |
| `stop_playback` | `{}` | Runs the editor Stop in the paired tab only and returns the resulting status. | Touches no other tab. |
| `undo_edit` | `{documentId, expectedRevision}` | Restores the text from before the last assistant edit, as a new revision. | Refuses if a newer edit exists. |

**Error codes** (each with a human message):
- **Connection:** `not_paired`, `bridge_offline`, `pairing_revoked`, `pairing_expired`, `tab_unreachable`, `browser_timeout`.
- **Permission and visibility:** `insufficient_scope`, `editor_not_shared`, `editor_not_visible`.
- **State conflicts:** `document_changed`, `revision_conflict`, `approval_mismatch`, `undo_conflict`, `nothing_to_undo`.
- **Code and playback:** `invalid_code` (with diagnostics), `user_action_required` ("Code applied; click Run to enable audio"), `run_failed` (with the engine message).
- **Requests:** `request_conflict`, `draft_pending`.

### Consent and approval

**Per session, in the tab's pairing panel.** All boxes start unchecked:
- "Share the Code editor text"
- "Allow edits I approve in chat (Undo available)", which grants `edit`
- "Allow Run/Stop in this tab", which grants `perform`

Ways to revoke:
- **Disconnect** in the panel
- close the tab (the 30 s lease runs out)
- stop the bridge
- `studio_disconnect` from the chat

The 20-minute TTL is unchanged.

**Per change:**
- `approvalId` = SHA-256 over sessionId, documentId, expectedRevision, the hash of the current text and the hash of the new text.
- The MCP stores the preview. `apply_code` applies only that stored text, and only if:
  - `diff` matches the stored preview, and
  - the tab still shows the same document, revision and hash.
- The `diff` and `summary` arguments make the host's permission prompt show the exact change.
- `run_code` is a separate call that needs its own approval.

**Server instructions:** never call `apply_code` or `run_code` without the user's explicit yes in this chat for that exact diff or revision.

**The tab re-checks everything** (scope, view, document, revision, hash, validation) and never trusts the broker or the MCP. The panel's activity log lists each assistant action with an **Undo** button.

## 3. Tasks

Run each task's Check before starting the next one.

### T0 — Set up and reproduce (S)

1. Create your own worktree. Do not touch the shared worktree: no checkout, reset or stash there.
   ```
   git worktree add -b codex/zcode-editor-bridge ../StrudelAI-editor-bridge f4363c7
   ```
   Then run `npm ci` in the new worktree. D: has about 129 GB free.
2. Run the dev server and the bridge:
   - dev server: `PORT=3171 npm run dev` (in PowerShell: `$env:PORT=3171; npm run dev`)
   - bridge: `npm run studio:pairing -- --origin=http://127.0.0.1:3171`
3. Reproduce root-cause items 1–4 and record one line each in the handoff.
4. **Host browser-control check** (owner: Claude or the user, because ZCode cannot drive the Claude app):
   - In the same Claude app chat, open the local Code workspace in the built-in browser.
   - Ask the assistant to click the editor, change one value and press Run mix.
   - Record the result. Simulated input has no revision or approval binding, so the bridge is built either way. This check does not block T1.

   **Result (Claude, 2026-12-03).** Run in the Claude app Code tab with the built-in browser, on the shared worktree's baseline code at `http://127.0.0.1:3163/#studio=code`:
   - **Editing works.** The assistant clicked the textarea `[aria-label="Strudel code editor"]`, selected `520` in the bass line `.lpf(520)` with the keyboard, and typed `600`. The editor kept the new line. The app saved it as a new room draft ("Workspace draft" in `strudelai:source:v1:default:drafts`), exactly as a person typing would.
   - **Run and Stop work.** The click on Run mix counted as a user gesture. The status changed from "Audio idle" to "Audio ready", the main transport reported `playing`, and the console showed no errors. "Stop audio" set the transport back to `idle`.
   - **Restored.** `520` was typed back, and the text matches the original (431 characters).
   - **Not verified:** whether the sound was audible. The assistant found no level reading in the page, and `playing` is not proof of sound.
   - **Conclusion:** the host can already drive the editor with simulated input. That input has no revision check, no approval bound to a diff and no undo snapshot, and it works only while the page is open in the pane. It is a fallback, not the fix, so T1–T7 still apply.

**Check:** the handoff has the 4 reproduction lines.

### T1 — Pure core (M)

**Files:**
- new `src/lib/studio/editorBridge.ts`
- new `src/lib/studio/codeSandbox.ts`
- `src/lib/audio/workstationMasterBus.ts` (move and re-export only)
- `src/agents/StrudelCodeAudioValidationAgent/skills/validateMusicalSyntax.ts` (additive export only)

**Steps:**
- In `editorBridge.ts`, add:
  - zod schemas for the editor snapshot, the commands (`apply`, `undo`, `run`, `stop`), the results and the error codes
  - `lineDiff(old, new)`, a bounded unified diff with no new dependency
  - `approvalIdFor(...)`
  - `checkAssistantEdit(old, new)` and `validateEditorCode(source)`
- `checkAssistantEdit` rules:
  1. The text is at most 32,768 characters.
  2. `validateVibeCoderSyntax(new).valid` passes. This is the editor's own check (`src/lib/studio/codeStemSections.ts:106`).
  3. The sandbox denylist passes, applied to code outside comments and string literals.
  4. For changed lines only, outside strings and comments:
     - identifiers must be in the allowlist: `SUPPORTED_TOP_LEVEL` and `SUPPORTED_CHAINABLE` from `validateMusicalSyntax.ts:15,21`, plus signals (`sine`, `saw`, `square`, `tri`, `rand`, `perlin`, …)
     - reject `=>`, `=`, `;`, backticks, `[ ] { }`, `new` and `this`
- Move `UNSAFE_CODE_PATTERN` and `checkWorkstationCodeSandbox` (`workstationMasterBus.ts:33,211`) into `codeSandbox.ts`. `workstationMasterBus.ts` imports `superdough`, so it is not safe to import in Node. Re-export them from `workstationMasterBus.ts` so existing imports (`OledCodeAssistant.tsx`, `useHomeSoundChat.ts`) keep working.
- Hash sources as UTF-8 SHA-256 hex: Node `crypto` in the MCP and broker, `crypto.subtle` in the tab. Add a fixture test showing both give the same hex.

**Check:** `npx tsx --test test_studio_editor_bridge.ts`

### T2 — Editor document revisions (S)

**File:** `src/lib/studio/homeCodeDrafts.ts`

**Steps:**
- `CodeDraft.revision?: number`. A missing value reads as 0, so drafts already saved in localStorage still load.
- `editRoomDraft` increments the active draft's revision. A newly created `workspace` draft starts at 1.
- `openHomeTake` drafts start at 0, and each draft keeps its own revision.
- When there is no room draft, the derived document is `documentId: "live"`, `revision: 0`, and its hash identifies it. Applying to it creates the Workspace draft, exactly as typing does.

**Check:** T2 cases in `test_studio_editor_bridge.ts` pass.

### T3 — Broker, local protocol v1.3 (M)

**Files:**
- `src/lib/studio/pairing.ts`
- `src/lib/studio/pairing-http.ts`
- `tools/studio-pairing.ts`

**Steps:**
- `scopeSchema` becomes `read | draft | edit | perform`, and consent accepts up to 4 scopes.
- The snapshot gets an optional `editor` lane.
  - Its fingerprint is keyed by documentId.
  - A lower revision of the same document returns `revision_conflict`, as other lanes do.
- New `submitEditorCommand`, served on `POST /v1/sessions/:id/editor-commands`:
  - **Scope:** apply and undo need `edit`; run and stop need `perform`.
  - **Lane:** returns `editor_not_shared` if the lane is not shared.
  - **Freshness:** checks the latest snapshot and returns `document_changed` or `revision_conflict`.
  - **Apply only:** runs `checkAssistantEdit` and verifies the new hash. Failure returns 422 `invalid_code` with diagnostics and queues nothing.
  - **Queue:** requestIds are idempotent, only one command can be pending (reuse `enqueue`), and the TTL is 10 s.
- `sync`:
  - delivers `{kind: "editor_command", …}`
  - accepts an ack `{requestId, status: "done" | "rejected", result?}` validated by schema
  - `status()` returns that result
- Keep a 10-minute tombstone for each removed session, so `authorize` returns `pairing_revoked`, `pairing_expired` or `tab_unreachable` instead of a generic `unauthorized`.
- `pairing-http.ts`:
  - add `editor-commands` to `AGENT_PATH`
  - check owner routes against a set of exact loopback origins
  - agent routes still reject any `Origin` header
- `tools/studio-pairing.ts`: make `--origin` repeatable. The defaults are `http://localhost:3000`, `http://127.0.0.1:3000`, `http://localhost:3163` and `http://127.0.0.1:3163`.

**Check:** `npx tsx --test test_studio_pairing.ts`. Every existing case must stay green.

### T4 — MCP pairing mode (M)

**Files:**
- `tools/studio-mcp.ts`
- `tools/studio-live-client.ts`
- `.mcp.json`

**Steps:**
- Add `--pairing [--broker http://127.0.0.1:43761]`. It cannot be combined with `--file` or `--live-session`. The server starts unpaired, lists every tool, and returns `not_paired` with instructions until paired.
- Refactor `createStudioLiveClient` to take a credentials getter instead of a fixed session and token.
- Add the 9 tools from §2.
  - **Preview store:** at most 20 entries, with a 10-minute TTL.
  - **Command calls:** submit, then poll `GET /requests/:id` every 150 ms for up to 8 s. After that, return `browser_timeout`.
  - **Annotations:** `readOnlyHint: true` on state, validate and preview; `false` on apply, run, stop and undo; `openWorldHint: false` on all.
- Update the server instructions to describe the pair → state → preview → ask → apply → (ask) run → stop/undo workflow and the explicit-yes rule.
- `.mcp.json` args become `["tsx", "tools/studio-mcp.ts", "--pairing"]`. The `--file` and `--live-session` modes keep working.

**Check:** `npm run test:studio-cli` passes, and so does the new `test_studio_editor_mcp.ts` (T7).

### T5 — Browser executor and panel (L)

**Files:**
- new `src/hooks/useCodeEditorBridge.ts`
- `src/components/StudioPairingPanel.tsx`
- `src/lib/studio/browser-pairing-types.ts`
- `src/lib/studio/browser-pairing-relay.ts`: `browserPairingScopes` adds `edit` and allows `perform` on the local relay
- `src/lib/studio/browser-shared-lanes.ts`: adds the `editor` lane when shared
- `src/components/SonicInterface.tsx`: hook-up lines only

**Steps:**

**`useCodeEditorBridge` returns `{snapshot, execute, runFromEditor}`.**

`snapshot()`:
- The text is exactly what is displayed: the room draft source if `editorDraft !== null`, otherwise `formatStrudelDisplayCode(editorSource)`.
- Contingency, if T7 step 1 shows the textarea differs from that text (for example because `StrudelCodeView`'s prop-sync effect at `StrudelCodeView.tsx:143` reformats it): ask Claude before adding an additive `onDisplayedCodeChange` prop to `StrudelCodeView` and publishing the textarea value instead.
- The editor counts as visible only when `viewMode === 'simple'` (`#studio=code`) and `codeTab` is `living` or `source`.

`execute(apply)`:
1. If the editor is not visible, return `editor_not_visible`.
2. If the document, revision or hash differs, return `document_changed` or `revision_conflict`.
3. Re-run `checkAssistantEdit`.
4. Write with the Load-session-code path and push the history entry.
5. Return `applied` with the new revision and text. Never call `handleRunCode`.

`execute(run)`:
1. If the revision or hash differs, return a conflict.
2. If `!isTransportAudioUnlocked()`, return `user_action_required`, highlight Run mix, and cause no other side effects. A precedent: a remote start never initializes audio (`src/lib/strudel/engine.ts:1296`).
3. Otherwise `await handleRunCode(text)`.
4. On success, set `runningRevision`, wait about 1.5 s, then read `readStudioMixerLevels(analyser)`. Return `running` with `heard: "unknown"`.
5. If it throws, return `run_failed` with the engine message.

`execute(stop)`: call `stop()` and return the resulting statuses.

`execute(undo)`:
- Only the top history entry for this document can be undone, and only if its revision and hash are still current.
- It writes the previous text as a new revision.
- Otherwise it returns `undo_conflict` or `nothing_to_undo`.

`runFromEditor`: wraps `handleRunCode` for the visible Run mix button, so user runs also record `runningRevision` and errors.

**SonicInterface hook-up** (Claude-owned file; only these lines, with the diff pasted in the handoff):
- call the hook
- `onRun={bridge.runFromEditor}` (line 1587)
- pass `editorBridge={bridge}` to `StudioPairingPanel` (line 1632)
- extract the Load-session-code body into `writeEditorSource`

**StudioPairingPanel:**
- Add the three checkboxes on the local relay only.
- Publish the `editor` lane on start and sync.
- Handle `editor_command` by calling `await editorBridge.execute(...)`, then ack with the result.
- Show notices and activity-log rows with Undo. Use the `optical-key optical-key--secondary` style and no new cold blue.
- Say "cannot apply drafts" only when `edit` was not granted.
- Leave the hosted relay unchanged.

**Check:** the T7 browser test passes, and `node tools/test-studio-view-browser.mjs http://127.0.0.1:3171` still reports 0 cold AudioContexts, Workers and mic uses.

### T6 — Capabilities and docs (S)

**`src/lib/studio/capabilities.ts`:**
- Add as `covered` on `local_pairing`:
  - `code.editor_state`
  - `code.editor_apply` (scope `edit`)
  - `code.editor_run` (scope `perform`, `audioUnlocked`)
- Add the exception `code.editor_audio_unlock` (`user_gesture`).
- Keep `code.browser_review` for track drafts.
- Update any tests that snapshot the matrix.

**`docs/STUDIO_IDE_GUIDE.md`:**
- Add the section "Let a Claude app session edit the open Code editor". It covers connect, authorize, revoke, what each tool can't do, and troubleshooting for `bridge_offline`, origin and `tab_unreachable`.
- Correct the "What this release does not connect" paragraph.
- Use placeholder paths, never tokens.

**Check:** `npm run test:studio` passes.

### T7 — Automated tests (M)

- **New `test_studio_editor_bridge.ts`:** diff, approvalId binding (each input changes the id), validator cases (accepts `.lpf(800)` → `.lpf(600)`; rejects `fetch(`, `=>`, `window.`, bracket access, unknown identifiers, unbalanced code), revisions and undo rules, hash parity.
- **`test_studio_pairing.ts` (append):**
  - editor lane schema and scope enforcement
  - pre-checks and conflicts, 422 with nothing queued
  - deliver → ack → result
  - at-most-once delivery, idempotency, tombstone codes, origin set
- **New `test_studio_editor_mcp.ts`:** the official MCP SDK client against the `--pairing` server, an in-process broker and a fake owner loop.
  - the full happy path and every error code
  - assert the token never appears in any tool output
- **`test_studio_browser_pairing_relay.ts`:** update the scope expectations.
- **New `tools/test-studio-editor-bridge-browser.mjs`** (the `tools/test-studio-mixer-browser.mjs` pattern, playwright-core and Chromium). It drives these steps in order:
  1. The value of the textarea `[aria-label="Strudel code editor"]` equals the `get_project_state` text.
  2. A one-line lpf preview and apply: the DOM shows the new line and the revision is +1.
  3. Typing after the preview gives `revision_conflict`, with the DOM unchanged.
  4. Invalid code is rejected, with the DOM and playback unchanged.
  5. Running before audio unlock gives `user_action_required`.
  6. After a real click on Run mix, `run_code` returns `running`.
  7. Stop returns idle, and undo restores the original text.
  8. Disconnect gives `pairing_revoked`.
  9. Closing the tab gives `tab_unreachable` within 35 s.

**Check commands (all green):**
- `npx tsc --noEmit`
- `npm run lint`
- `npm run test:studio`
- `npm run test:studio-cli`
- `npm run test:studio-joined`
- `npm run test:studio-hosted-pairing` (proves the hosted relay is untouched)
- `npx tsx --test test_studio_editor_bridge.ts test_studio_editor_mcp.ts`
- `node tools/test-studio-editor-bridge-browser.mjs http://127.0.0.1:3171`

### T8 — Acceptance with the user, from the same Claude app chat (S)

1. **Connect:**
   - Start the dev server and the bridge.
   - **Code tab:** approve and reconnect the project `strudel-studio` server.
   - **Cowork:** add the entry below to the desktop app's MCP config, restart the app, and confirm the tools appear. Never put a token in it.
     ```json
     "strudel-studio": {
       "command": "node",
       "args": [
         "C:/path/to/StrudelAI/node_modules/tsx/dist/cli.mjs",
         "--tsconfig", "C:/path/to/StrudelAI/tsconfig.json",
         "C:/path/to/StrudelAI/tools/studio-mcp.ts",
         "--pairing"
       ]
     }
     ```
   - If Cowork does not load local MCP servers, record that as the blocking external dependency and use the Code tab.
2. Open the Code workspace and choose Wrench → pairing panel. Tick the three boxes and create a code. Tell the chat "pair with StrudelAI code …".
3. Read the live project. The user confirms the text and revision match the open editor.
4. Preview a one-line bass `lpf` change. The assistant shows the old and new values and asks; the user approves. Apply. The line changes in the editor, and the revision is re-read.
5. Run that revision. The result is either `running` with a measured level, or "Code applied; click Run to enable audio". In the second case, the user clicks Run mix once and the assistant runs again.
6. Stop, then undo. The original line is back.
7. **Negative checks:**
   - Invalid code is rejected, and the editor and playback are unchanged.
   - Preview, then the user types, then approve: the result is `revision_conflict`, and the assistant refreshes the diff.
   - Disconnect: the next call returns `pairing_revoked`.

### T9 — Handoff (S)

Write `docs/design/studio-ui/verification/editor-bridge/zcode/handoff.md` with:
- the root cause
- the files changed
- the exact connect, authorize and revoke steps
- the tests run, with pass counts
- acceptance excerpts and screenshots, with no tokens
- what remains unverified: whether Cowork loads local MCP, and whether the sound was audible as opposed to measured
- any external dependency that still blocks the integration

## 4. Ownership for this task

**ZCode writes:**
- the new files in T1, T2, T5 and T7
- `src/lib/studio/pairing.ts` and `pairing-http.ts`
- `browser-pairing-types.ts`, `browser-pairing-relay.ts`, `browser-shared-lanes.ts`, `homeCodeDrafts.ts`, `capabilities.ts`
- `src/components/StudioPairingPanel.tsx`
- `tools/studio-mcp.ts`, `studio-live-client.ts`, `studio-pairing.ts`
- `.mcp.json` and `docs/STUDIO_IDE_GUIDE.md` (append)
- the handoff

**Limited edits, with the diff in the handoff:**
- `SonicInterface.tsx` (Claude): hook-up lines only
- `workstationMasterBus.ts` (Antigravity): the move and re-export only
- `validateMusicalSyntax.ts`: additive export only
- `StrudelCodeView.tsx`: only the T5 contingency prop, and only after Claude agrees

**Do not touch:**
- `src/lib/studio/hosted/**`, `tools/studio-hosted/**`, `src/lib/studio/hostedLanes.ts`
- `package.json`. Claude adds `test:studio-editor-bridge` at integration.
- `.env*`

**Rules:**
- Commit only on `codex/zcode-editor-bridge`. Do not push or merge.
- Claude re-runs every check before integrating.

## 5. Out of scope (phase 2, other lanes)

- Netlify and hosted parity:
  - turn on `AETHER_HOSTED_PAIRING` with its store
  - add the hosted v1.3 contract and routes, with Claude, Antigravity and DeepSeek
  - claude.ai web would also need a remote connector
- Editing the five-track project with the new tools
- Running the broker inside the MCP process
