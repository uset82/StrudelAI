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
- [x] Repeat the three-track edit, two-tone mixer measurements, Undo and Disconnect against a disposable draft on the updated Site. Record the Site and plugin versions, receipts and audio levels beside the results before closing the checklist.

**Coverage.** The live tests used disposable drafts in Chromium, including a phone-sized viewport. Audio figures come from Web Audio analysis. Physical mobile browsers and speaker output were outside this run.

## Release candidate verification · plugin 0.1.5

All six fixes passed candidate testing. The original production measurements at the top of this report are from Site version 6 and plugin 0.1.4. The version 7 acceptance results follow below.

- The default Next.js production build passed TypeScript. All 50 focused tests passed. The HTTP integration exercised OAuth, all five MCP tools, browser approval, write receipts and revocation.
- In Chromium, the Run button and keyboard shortcuts preserved the invalid draft and the preceding 392 Hz loop. Repairing the delimiter played the visible 220 Hz score. A runtime error named the unknown method and remained actionable on retry. An ordinary comment mentioning an unsupported helper played successfully.
- The production-build browser test applied drums, bass and melody together and Undo restored the original editor text exactly. The conflict indicator appeared with the wrench closed. Keeping, applying, expiring and disconnecting cleared the indicator, and the musician’s choice was reflected in the receipt. Both 390×844 and 1440×900 passed the popover checks.
- The 880 Hz drum tone measured −33.54 dB at unity, −79.37 dB muted and −39.56 dB when soloed at half gain. The 220 Hz bass tone measured −34.18 dB at unity, −34.24 dB during drum mute and −85.97 dB during drum solo. These were independent measurements against the local production build and an isolated pairing service.
- The portable ZIP and Codex marketplace package both verified. The Site-adapted Worker also built and passed its compiled smoke test using the available saved Site source and the previous approval-close fix.

## Production acceptance · Site 7 and Codex plugin 0.1.5

On 6 December 2026 the owning Sites account reported a successful deployment of commit `08ba624f4491965fc8ed48cbe09894b9d8581988`, deployment `appgdep_6b154834e73081918d4a09892a843b58`, configuration revision 4. Codex read back version 7 and tested the [public studio](https://strudelai.uset182.chatgpt.site/) in disposable Chromium profiles.

| Public studio check | Observed result |
| --- | --- |
| Invalid Run and Auto-Fix | The Run button and keyboard shortcuts preserved a stopped transport or the previous 392 Hz loop. The loop remained at −35.5 dB. Repairing the visible source produced 220 Hz at −36.2 dB. The unknown-method diagnostic named the method and remained available on retry. Manual correction restored playback. |
| Pair, edit and Undo | Approval returned HTTP 200. The panel closed and focus returned to the wrench. The three-track request `v7-three-1796556996880` went from `pending` to `applied`. The editor and plugin readback contained the exact drum, bass and melody patterns. Voice and FX were preserved. Undo restored all 431 characters of the original score. |
| Score readiness | A playable standalone pattern reported `unmapped`, an empty editable-track list, no routed strips and a labelled-stack hint. The refused write preserved the source. The truly empty editor reported `blank` and accepted the same drum edit. The original labelled score reported its four routed strips. |
| Review with the panel closed | Each test briefly held a real browser sync while a musician and Codex edited the same track. The wrench announced the pending review while focus stayed in the editor. Keep produced `staged → rejected` for `v7-conflict-keep-1796557091032`. Apply produced `staged → applied` for `v7-conflict-apply-1796557101546`. The score matched each decision and the indicator cleared. |
| Pairing form at 390×844 and 1440×900 | The input and disclosure each measured 44 px high. The input had 16 px text and a visible 1 px border. Tab reached consent and Authorize. Escape returned focus to the wrench. An outside tap or click closed the panel and selected Channel rack. Reopening preserved the pasted link, permission selection and score. Neither viewport overflowed horizontally. |
| Disconnect | After stopping playback, all original tracks and mixer strips matched the starting snapshot. Disconnect returned HTTP 200. The old grant was refused by both `read_studio` and `edit_tracks`. The disposable profile was closed. |

### Live mixer and audible code edits

Each mixer request received an `applied` browser receipt. Measurements are peak levels from frequency bins at the browser’s master output during **Run mix**.

| Operation | Drums, 880 Hz | Bass, 220 Hz | Receipt ID |
| --- | ---: | ---: | --- |
| Both at unity | −33.71 dB | −34.40 dB | Baseline |
| Drums at half gain | −39.61 dB | −34.22 dB | `v7-gain-1796557018233` |
| Drums solo at half gain | −39.73 dB | −88.69 dB | `v7-solo-1796557023465` |
| Solo off, drums at unity and muted | −80.90 dB | −34.22 dB | `v7-mute-1796557029250` |
| Both restored | −33.58 dB | −34.23 dB | `v7-restore-1796557033898` |

In a separate playing-loop edit, reducing the drum pattern gain from 0.30 to 0.075 moved the drum tone from −33.71 to −45.61 dB after the next cycle. The bass stayed within 0.23 dB and playback continued. Receipt `v7-loop-1796557072408` was `applied`.
