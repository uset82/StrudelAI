# StrudelAI workstation release checklist

## Publish the tested workstation

- [x] **01. Verify the release contents.** The workstation application source was identical at `9bd0f34` and `64f158f`. The second commit added the verification, configuration and planning files. [Release comparison](https://github.com/uset82/StrudelAI/compare/9bd0f34..64f158f)
- [x] **02. Build the workstation and run its regression suites.** The original release passed TypeScript, the production build, Studio, joined-session and music-quality checks. Lint reported one unused import in the standalone Grow test harness.
- [x] **03. Verify the public workspaces.** At 1440 × 900 and 390 × 844, Home accepted a music request, Code accepted an edit, the chatbox accepted an unsent draft, and both DJ routes exposed two decks and the crossfader. [Home](https://strudelzeroai.canner.app/) · [Code](https://strudelzeroai.canner.app/#studio=code) · [DJ](https://strudelzeroai.canner.app/dj)
- [x] **04. Exercise Grow and Arrangement.** The note ring, Filter + and Original / A / B / C worked. Hover stayed silent. The paired IDE variation flow preserved the manually edited Playlist through Apply and Undo. [Instrument evidence](design/studio-ui/verification/grow/instrument/README.md)
- [x] **05. Publish the full tested commit.** GitHub accepted a fast-forward to `64f158f15ce869051fc70ef5a1d26f87b27c1536`. A separate remote branch read returned the full SHA. [GitHub commit](https://github.com/uset82/StrudelAI/commit/64f158f15ce869051fc70ef5a1d26f87b27c1536)
- [x] **06. Confirm the deployment by SHA.** GitHub recorded success for Canner deployment `8203863402` serving `strudelzeroai.canner.app`. [Canner deployment](https://canner.ca/dashboard/projects/strudelzeroai/deployments/a853f0f8-a266-4203-86ab-a9f5a0650ac6)

## Use a real music request

- [ ] **07. Play, edit, review and sync on Canner.** Submit “Make a 120 BPM house pattern with kick, hats and bass.” in a disposable room. Measure audio, compare Home source with the editable Code buffer, and review the generated tracks in the rack. Shorten a Playlist clip, ask chat to change just the last bass bar, then check that only the reviewed bass changes on Apply. Verify the manually shortened clip survives until the explicit Playlist sync.
  - [x] Reproduce the handoff failure on the original deployment. Home returned HTTP 200 and played the result. The rack rejected the generated pink-noise filter and gain sweeps. [Original failure](design/studio-ui/verification/grow/release-journey/64f158f-rack-validation.json)
  - [x] Preserve the generated sweeps in the rack, Playlist preview and Garden phrase capture. Compare the staged FX events with native Strudel over four cycles and test the accepted parameter limits. [Parser regression](../test_studio_strudel.ts)
  - [x] Finish the complete house-pattern journey on the local production candidate. Compare the exported rack snapshots before review and after Apply, and the Playlist clip metadata before and after explicit sync. [Candidate results](design/studio-ui/verification/grow/release-journey/local/results.json)
  - [ ] Run the complete journey on the deployed fix and attach its result.

## Repair the first branch hold on touch

- [x] **08. Reproduce the first-touch failure.** Start Chromium at 390 × 844 with a fresh profile per autoplay policy. Touch a visible stem before any other input. On `64f158f`, the first hold and drag had zero output under both policies and a second hold sounded. [Native measurements](design/studio-ui/verification/grow/first-touch/baseline.json)
- [x] **09. Give the musician a clear audio start.** A branch press attempts playback immediately. **Enable Garden audio** provides a deliberate first tap, **Audio ready** requires a running context, and **Retry audio** recovers from an unavailable output. Releasing the branch cancels the pending note. Cold entry creates zero audio contexts and requests zero microphones. [First-touch regression](../tools/test-studio-garden-first-touch-browser.py)
- [ ] **10. Verify the fix through release.** Require audible output at the stored growth, one continuous note while dragging, and silence after release. Run the Garden instrument and paired IDE suites. Record the production mobile audio, release SHA and Canner result.
  - [x] Run local Chromium on the production build, including first hold under strict and permissive autoplay, explicit Enable, and failure followed by Retry. [Local measurements](design/studio-ui/verification/grow/first-touch/local.json) · [Local recording](design/studio-ui/verification/grow/first-touch/local-enabled-touch.webm)
  - [x] Run desktop and touch Garden interaction tests, the filter and instrument test, and the paired IDE test through three variations, Apply, Undo and explicit Playlist sync.
  - [ ] Repeat the touch tests against the deployed fix and attach the public recording.
  - [ ] Repeat on a physical phone when one is available. This release was tested with Chromium touch emulation. The test workstation had no attached Android or iOS handset.

## Separate single-track handoff

The release journey above generated four populated tracks. The Home review handler also passes a take with exactly one changed role to the multi-track staging command, which requires at least two. This case has its own acceptance checks.

- [ ] **11. Stage one changed role.** Create a Home take that differs only in bass. Route that one change to the single-track draft command and show the existing compare, apply and discard controls. Preserve the current atomic review when two or more roles change.
- [ ] **12. Verify the edit boundary.** Confirm Discard keeps the previous revision, Apply changes only bass, and both actions leave a shortened Playlist clip intact. Repeat with a two-track take and with a take identical to the current rack.
