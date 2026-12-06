# StrudelAI live coding and mixer QA

**6 December 2026 · Site version 6 · Codex plugin 0.1.4**

Test target: [public StrudelAI studio](https://strudelai.uset182.chatgpt.site/).

Codex edited three tracks in one request and changed gain, solo and mute during playback. The production audit found six issues in the editor, plugin feedback and pairing interface. The checklist records the release candidate’s fixes and verification.

## What passed in production

| Test | Evidence |
| --- | --- |
| Pair a disposable draft | The installed plugin and a fresh Chromium profile used the public service. The panel closed after approval. |
| Write a groove | One request replaced drums, bass and melody. The browser returned `applied`. All three source strings appeared in the editor while the pairing panel stayed closed, and readback preserved voice and FX. **Run mix** produced a master output of −35.93 dB RMS. |
| Change code while playing | Reducing the drum pattern’s gain from 0.30 to 0.075 lowered its tone from −33.5 to −45.6 dB. Bass stayed at −34.2 dB and the transport kept playing. |
| Retry an acknowledged edit | Resending the same request ID returned `applied`. The score and mixer snapshots stayed identical and the score revision stayed at 9. |
| Undo | Adding drums to an empty editor succeeded. **Undo last plugin change** restored the exact empty text. |
| Keep a musician’s edit | With a local and remote edit to the same track in flight, Codex received `staged`. The manual text survived. **Keep my edit** returned `rejected` to Codex with the reason “Musician kept their edit.” Discoverability is covered in item 3. |
| Disconnect | The original score was restored and playback stopped. Disconnect returned HTTP 200. The old grant then refused both a read and an edit. |

### Audible mixer control

Two labelled sine tones isolated the mixer strips. These are peak levels in the corresponding frequency bins at the browser’s master output. Each change received an `applied` receipt. Playback was started and stopped using the studio UI.

| Mixer state | Drums, 880 Hz | Bass, 220 Hz |
| --- | ---: | ---: |
| Both at unity | −33.6 dB | −34.3 dB |
| Drums solo, drum gain 0.5 | −39.6 dB | −89.2 dB |
| Solo off, drums muted, drum gain 1 | −81.5 dB | −34.2 dB |
| Both restored | −33.6 dB | −34.3 dB |

## Repair checklist

### 1. High — Run mix plays code the editor marks invalid

**Reproduce.** Play a G4 sine pattern, then enter `note("a3*4").s("sine"` with the final parenthesis missing and press **Run mix**. In two fresh profiles, the footer showed `Unclosed '('` and the text stayed invalid, yet the output switched from 392 Hz to 220 Hz. A musician can hear a successful change without having a valid score to save.

- [x] Use the editor’s existing syntax check in the manual Run path in `src/components/StrudelCodeView.tsx`. Route the button and Ctrl/Cmd+Enter through the same check. Keep the editable text intact and surface the diagnostic before handing a malformed draft to the audio engine.
- [x] Cover both a stopped transport and an already playing loop. With the malformed input, verify that a stopped transport stays stopped and a playing G4 loop stays at G4.
- [x] Add the missing parenthesis and rerun. Verify that the warning clears and the 220 Hz tone plays from the visible score. Exercise both the button and keyboard paths.

### 2. High — Auto-Fix dismisses an error without repairing the code

**Reproduce.** Run `note("a3").s("sine").inventedStudioTestMethod()`. The runtime reports that it could not play the pattern. In two fresh profiles, **Auto-Fix** dismissed the alert, left every character intact and produced the same failure on the next Run. Replacing the expression with a valid one recovered playback.

- [x] In `StrudelCodeView.tsx`, compare the proposed repair with the original before applying it or clearing the error. Keep the diagnostic visible when the repair makes no change.
- [x] For an unsupported method, display its name when the evaluator supplies it. Offer **Auto-Fix** only when a concrete correction is available, and leave manual editing available in every case.
- [x] Test an unknown method, a repairable missing delimiter and manual recovery. Assert the editor text and diagnostic after each action. Confirm the repaired or manually corrected pattern runs.

### 3. High — A conflicting edit waits for review behind the closed wrench panel

**Reproduce.** Approve the session, leave the panel closed, and change the same drum track locally and through Codex before the next sync completes. In the production test one browser sync was briefly held and then delivered to the real service to reproduce the overlap. Codex received `staged`, the review actions were hidden, and the wrench retained its ordinary label. Opening it manually revealed **Keep my edit**.

- [x] Surface a pending-review indicator on the wrench or in the Code workspace. Give it an accessible name and a direct action to open the review. Announce a new review without moving focus away from the musician’s editor.
- [x] Connect the review state in `src/components/StudioPairingPanel.tsx` to the wrench in `src/components/SonicInterface.tsx`. Clear the indicator after a decision, expiry or disconnect. Preserve the local score until the musician chooses.
- [x] Extend `tools/test-plugin-studio-control-browser.mjs` to create the conflict with the panel closed. Test both **Keep my edit** and **Apply reviewed change**. Assert discoverability, final editor contents, the matching Codex receipt and indicator removal.

### 4. Medium — Codex cannot distinguish an empty draft from existing unlabelled music

**Reproduce.** Pair a draft containing `note("a3*4").s("sine")` and run it. The note played, but `read_studio` returned five empty track strings and five neutral mixer strips. A drum edit was rejected with a request for a labelled stack, preserving the original. Clearing the editor produced the same track and mixer contents at a later score revision. The same drum edit then succeeded.

- [x] Extend the shared snapshot with a backward-compatible indication of whether the editor is empty, contains mapped tracks, or contains code that cannot be mapped safely. Include the track IDs actually available for mixing. Keep the existing revision, track and mixer fields compatible.
- [x] Carry the new fields from `src/lib/studio/browser-studio-control.ts` through the hosted snapshot schema to `read_studio` in `src/lib/studio/plugin/tools.ts`. Preserve the overwrite guard and the existing scope of shared source.
- [x] Give Codex a short recovery hint for unlabelled code before it proposes an edit. Include a minimal labelled-stack example the musician can choose to use.
- [x] Add read/edit tests for a truly empty editor, a valid standalone pattern and a labelled stack with only some tracks present. Check the reported editable/mixable tracks, successful writes where appropriate, and byte-for-byte preservation after a refused write.

### 5. Medium — Escape and an outside tap leave the wrench panel open

**Reproduce.** At 390×844 and 1440×900, open the pairing form, focus the consent checkbox or **Authorize**, and press Escape. The panel stays open. On the phone viewport, tapping the exposed **Channel rack** tab also leaves the overlay open.

- [x] Add Escape and outside-pointer dismissal to the wrench popover in `SonicInterface.tsx`. Return keyboard focus to the wrench on Escape. Let an outside pointer action reach its intended target.
- [x] Keep the pasted request and the current connection when dismissing. Preserve the existing successful-approval close behavior and the ability to retry a failed approval.
- [x] Test keyboard dismissal from the form, an outside tap, reopening with the same request and reopening while already paired at both tested viewport sizes.

### 6. Medium — The mobile pairing field and disclosure are hard to see and tap

**Reproduce.** At 390×844, the request input was 16 px high with 12 px text, transparent background and no border. Its enclosing label measured 36 px high. The pairing disclosure summary was 16 px high. The consent and **Authorize** controls already measured 44 px, and neither tested viewport showed horizontal overflow.

- [x] In `StudioPairingPanel.tsx` and the workspace popover styles, give the input a visible boundary and focus state. Use at least 16 px input text on phones and a 44 px minimum touch height for the input and pairing disclosure.
- [x] Verify the touch areas against their rendered bounds at 390×844. Paste a link, toggle the disclosure and tab through consent to **Authorize**. Confirm that the full form remains reachable without horizontal scrolling or overlap.

## Release verification

- [x] Run the focused editor, studio-control and pairing browser regressions on the release candidate. Exercise both a successful operation and its recovery path for each item above.
- [ ] Repeat the three-track edit, two-tone mixer measurements, Undo and Disconnect against a disposable draft on the updated Site. Record the Site and plugin versions, receipts and audio levels beside the results before closing the checklist.

**Coverage.** The live tests used disposable drafts in Chromium, including a phone-sized viewport. Audio figures come from Web Audio analysis. Physical mobile browsers and speaker output were outside this run.

## Release candidate verification · plugin 0.1.5

All six fixes passed candidate testing. The one open checkbox above is the repeat on the updated public Site. The original production measurements at the top of this report are from Site version 6 and plugin 0.1.4.

- The default Next.js production build passed TypeScript. All 50 focused tests passed. The HTTP integration exercised OAuth, all five MCP tools, browser approval, write receipts and revocation.
- In Chromium, the Run button and keyboard shortcuts preserved the invalid draft and the preceding 392 Hz loop. Repairing the delimiter played the visible 220 Hz score. A runtime error named the unknown method and remained actionable on retry. An ordinary comment mentioning an unsupported helper played successfully.
- The production-build browser test applied drums, bass and melody together and Undo restored the original editor text exactly. The conflict indicator appeared with the wrench closed. Keeping, applying, expiring and disconnecting cleared the indicator, and the musician’s choice was reflected in the receipt. Both 390×844 and 1440×900 passed the popover checks.
- The 880 Hz drum tone measured −33.54 dB at unity, −79.37 dB muted and −39.56 dB when soloed at half gain. The 220 Hz bass tone measured −34.18 dB at unity, −34.24 dB during drum mute and −85.97 dB during drum solo. These were independent measurements against the local production build and an isolated pairing service.
- The portable ZIP and Codex marketplace package both verified. The Site-adapted Worker also built and passed its compiled smoke test using the available saved Site source and the previous approval-close fix.

### Complete publication from the owning Sites account

The Sites connection in the release chat could read public version 6. Its editable-Sites list was empty and its source-write request returned “Sites project not found.” The GitHub release and the public Site have separate publication steps.

Open the existing StrudelAI Site in its owning account. Apply the [Site source patch](./strudelai-site-qa-0.1.5.patch) to the latest source, checking it first with `git apply --check --ignore-space-change`. The patch accounts for the Site-specific pairing code. Preserve any newer Site edits, the current public audience and production configuration. Build the Worker, run the compiled smoke test, then save and deploy the new version. Pair a disposable draft against the public URL, repeat the final checkbox, and record the deployed version, commit, receipts and audio measurements here.
