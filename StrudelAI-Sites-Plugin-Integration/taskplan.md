# StrudelAI public plugin release

The plugin lets a musician pair one Code workspace, compose Strudel patterns and change each stem’s gain, mute and solo. The studio plays the audio. An installed plugin needs a fresh grant for each studio session.

## Local implementation and verification

- [x] Identify the existing hosted pairing service and check the target Site. The legacy MCP endpoint reported that hosted pairing was disabled.
- [x] Implement the five public tools and authenticated, per-musician pairing references. The transport regression verifies token claims, scope, public tool discovery and isolation between two users.
- [x] Keep approval in the musician’s browser. A connection request can be opened or entered in the existing studio tab. Until the musician approves it there, it grants no access. The OAuth and browser regressions verify the flow.
- [x] Grant direct control only to the paired session. The hosted regression exercises file storage and PGlite, including expiration, retry, revocation and comparison with read-only and draft-only sessions.
- [x] Verify single and multi-track edits in the Code workspace. The browser test covers visible replacements, stopped playback, a change to a playing loop, conflict review and Undo.
- [x] Verify actual audio during gain, mute and solo changes. The browser test compares drum and bass levels and checks the track source.
- [x] Build and inspect the reproducible directory ZIP. It includes the remote MCP connection, five first-release tools described in the skill and eight reviewer scenarios. See [public release instructions](PUBLIC_RELEASE.md).
- [x] Run the production build on the GitHub main-based release branch. The focused tests and MCP SDK HTTP test passed. The production browser test verified direct editing, Undo, manual conflict handling, drum mute, half gain, solo, and revocation.
- [x] Build the existing Site’s Vinext Worker with the plugin and test the compiled Worker locally at the canonical HTTPS origin. It served the domain challenge and OAuth metadata, listed five tools for a fixture gateway identity, and rejected unauthenticated MCP requests and cross-origin approval. The Worker used local test settings.

## Publish and test with independent users

- [ ] Obtain owner/editor source access to the **existing Site**. The current connection reports no publishing role and the write credential request returns “Sites project not found.”
- [ ] Configure production pairing storage, OAuth, the session encryption key and the exact allowed studio origin. Verify browser pairing on the deployed Site.
- [ ] Serve the directory verification challenge on the MCP domain. Complete the dashboard domain check, connect the public endpoint and scan its tools.
- [ ] Supply the verified publisher identity, published privacy and terms URLs, review credentials and a recording from the live integration. Keep credentials in the review portal.
- [ ] Run an authenticated edit from ChatGPT or Codex against the live Site. Confirm the visible edit and audible mixer change in the paired browser.
- [ ] Submit for OpenAI review and publish after approval. Have an independent user find the listing, install it, pair, edit and disconnect. Confirm their old grant no longer controls the studio.

## Desktop pairing QA and repair plan · 6 December 2026

### What the tests established

| Environment | Test | Result |
| --- | --- | --- |
| Public Site, Codex desktop plugin 0.1.3 | Install, OAuth sign-in, discover tools, request a studio | Both install commands exited 0. Sign-in succeeded. Codex exposed all five public tools. A fresh request opened the pairing panel in Edge and populated its request field. |
| Public Site, anonymous client | Discover the protected resource and initialize MCP | Discovery returned HTTP 200 with the canonical resource and `studio:control`. Initialization returned the expected HTTP 401 Bearer challenge with the metadata URL and scope. |
| Public Site, original unapproved request | Read the studio after the approval window elapsed | The plugin returned `mcp_session_not_found` and “Unpaired MCP session expired.” It gave no recovery step. The live test reached the consent screen with a new request. The musician’s production grant, edits and playback still need verification. |
| Local protocol, control and relay tests | Run the two public plugin suites, two focused hosted consent cases and the browser relay suite | 15 tests passed. The separate HTTP fixture also passed using the MCP SDK, an isolated issuer and actual Next routes. It exercised approval, acknowledgements, isolation between users and revocation. |
| Local release build, disposable browser studio | Run the browser consent, editing and audio regression | Direct edits, Undo, conflict review, cancellation and revocation passed. Muting drums reduced their measured test tone by 58.1 dB while bass moved by 0.2 dB. With drums soloed at half gain, their tone dropped 6.0 dB from baseline and bass dropped 55.9 dB. These measurements came from the browser audio graph. |

The browser regression ran against the existing public-plugin release build on loopback with an isolated pairing store. The canonical production Site supplied the live observations above. The two environments answer different questions about readiness.

### 1. Make the consent screen match the grant · high priority

The live screen shows an unchecked **Share mixer settings** box next to **Allow ChatGPT to edit track patterns and mixer gain, mute and solo in this studio session**. In `start()`, selecting direct control sets `shareMixer` to true. The browser regression selects direct control alone and then successfully mutes and solos drums. The same panel offers arrangement, SSNN, voice, DJ and playback choices that the public request path discards. [Pairing panel](../src/components/StudioPairingPanel.tsx) · [Browser regression](../tools/test-plugin-studio-control-browser.mjs)

- [x] Give public plugin requests a focused consent view. Use one initially unchecked permission that explicitly names track edits, mixer settings, gain, mute and solo. Preserve the existing combined grant as the smallest fix.
- [x] Remove the redundant mixer checkbox and ignored choices from the public request view. Keep the general IDE pairing form available for its other supported clients.
- [x] Show which Code project and tab will be shared. Place the required permission beside **Authorize this studio session**. While the button is disabled, explain the next action in text that keyboard and screen-reader users can reach.
- [x] Update the desktop paired-studio skill and release walkthrough to use the actual permission and button labels. Include the wrench button’s accessible name for musicians starting from an existing tab. [Packaged skill](public-plugin/skills/paired-studio/SKILL.md) · [Release walkthrough](PUBLIC_RELEASE.md)
- [x] Verify the default view submits zero approvals and exposes no project data to the plugin. Select the permission by its accessible name, approve once, and compare the first shared snapshot and allowed operations with the displayed grant. Repeat the existing ordinary IDE pairing tests.

### 2. Give expired requests a recovery path · high priority

The pending request defaults to two minutes. The tool already returns `expiresAt`, but the instructions omit the deadline. The public transport adds guidance for a pending request, while an expired reference surfaces a low-level session error. The browser maps approval failures to the same generic retry message. [Hosted defaults](../src/lib/studio/hosted/types.ts) · [Pairing result](../src/lib/studio/plugin/tools.ts) · [Public transport](../src/lib/studio/plugin/transport.ts) · [Browser approval](../src/lib/studio/plugin/approve.ts)

- [x] Have the client show the local expiry time beside every new pairing link, derived from the returned `expiresAt`. Tell the musician that sign-in is already complete when only the studio request needs replacing.
- [x] Handle pending, expired or otherwise unusable requests, and temporary service failures separately. Give pending requests the next consent step, offer a fresh request for an unusable link, and offer retry for a temporary failure. Keep account and session details private.
- [x] When approval fails, surface the server’s actionable error category in the panel. Retain the current draft and the existing clean-up of the temporary owner session. Make a replacement request pasteable into that same tab.
- [x] Use a controlled clock to test a request just before and just after its deadline, including expiry between opening the form and clicking **Authorize**. Verify the original stays unusable, a fresh request succeeds after consent, and renewing the request requires no second OAuth login while the login is valid.
- [x] Add assertions for both the error code and the musician-facing recovery instruction. The existing public test checks only the error flag on a pre-approval read. [Public plugin test](../test_strudel_public_plugin.ts)

### 3. Pair the intended Code tab · medium priority

During the live check the already-open Edge studio offered **Connect an IDE locally**. Opening the fresh link in another tab showed the hosted authorization form. The link identifies a request, while the approving tab supplies its own project snapshot. The observed difference warrants a two-tab test before attributing it to a particular build or cache. [Request handling](../src/components/StudioPairingPanel.tsx) · [Deep-link generation](../src/lib/studio/plugin/tools.ts)

- [x] Document both paths using the labels from the live form. A musician starting fresh can open the link. A musician with an existing draft can paste the whole link into **ChatGPT connection request** in that tab if hosted pairing is available.
- [x] Add a two-tab regression using distinct drafts. Paste the request into the second tab and verify the plugin reads that exact draft and revision. Check that pairing leaves both editors’ contents intact.
- [x] Exercise an already-open tab that offers only local pairing alongside a freshly opened hosted tab. Document how to identify the hosted panel and preserve an unsaved draft before switching tabs or reloading.

### 4. Close the production verification gap · after the fixes above

- [x] Add the dated HTTP 200/401 results, successful desktop sign-in and five-tool discovery to the release checklist. Keep its earlier 404/503 observations as historical results and identify which steps still need a live musician. [Release checklist](STUDIO_RELEASE_CHECKLIST.md) · [Public release notes](PUBLIC_RELEASE.md)
- [x] Run the focused public plugin and hosted consent tests, then `node StrudelAI-Sites-Plugin-Integration/test-public-http.mjs`. Run `node --import tsx tools/test-plugin-studio-control-browser.mjs <loopback-origin>` against a release UI containing the updated public form.
- [x] Authorize a fresh public request in a disposable Code tab and compare the plugin read with the chosen draft. Codex clicked Authorize at the musician’s request. The first read returned revision 0, with the two test patterns in drums and bass and three empty tracks.
- [x] Change one stopped track, verify browser acknowledgement and exact editor text, undo the edit, then play both stems, mute drums and restore the mix.
- [x] Disconnect and verify the old grant rejects both reads and edits. The session evidence is below.

### Implementation and verification · 6 December 2026

The 0.1.4 source implements a single track and mixer grant, shows the project, draft and approval deadline, and keeps the chosen draft when a request expires. The public transport and studio now distinguish an unusable request from a temporary outage. The SDK HTTP test and 27 focused tests passed. The production-build browser regression passed with three open tabs, a clock-controlled expiry during approval, retry after service failure, edit receipts, Undo, conflict review and revocation. Muting drums reduced their test tone by 44.6 dB while bass varied by less than 0.1 dB.

The Sites Worker built on the saved version 4 source passed its compiled-worker checks. Production acceptance was completed on version 6.

**Publication.** Desktop 0.1.4 was pushed to the Git marketplace and installed from the refreshed marketplace. The downloaded ZIP matched the locally verified SHA-256. [Marketplace commit](https://github.com/uset82/StrudelAI/commit/f49f7ee112e9863941303b0ca96734c3f3accbef)

**Production deployment.** The owning workspace confirmed successful deployment of Site version 5, commit `cb1d743f470267568ea5b2466ea93568b680b050`, deployment `appgdep_6b153279db088191a88f10a7aa2dd586`, with public visibility and environment revision 4. It verified the combined permission, replacing a link without losing the draft, and eight tests plus the compiled Worker check. Codex independently read the version 5 metadata, verified the public OAuth 200 and anonymous MCP 401 responses, and obtained an authenticated pairing link with its server-issued deadline. [Public studio](https://strudelai.uset182.chatgpt.site/#studio=code)

**Build checks.** The release passed its normal Next.js production build with TypeScript. The Sites Worker passed the Vinext build and Miniflare smoke test. Its separate repository-wide TypeScript check remains red on the saved base and on the candidate. A diagnostic comparison found no new error in the changed pairing files.

### Follow-up after approving in version 5

- [x] Close the wrench panel on successful public approval and return keyboard focus to its button when the musician is using the panel. The browser regression verified that edits apply with the panel closed, Undo and Disconnect are available after reopening, and errors and ordinary IDE pairing codes stay visible. [Fix and browser regression](https://github.com/uset82/StrudelAI/commit/e1467df0ac709f243865255bcbf6c23ef23e8529)
- [x] Verify the [panel fix](../scratch/strudelai-pairing-0.1.4/close-pairing-panel.patch) in the published Site. The owner workspace deployed version 6, commit `916b29cd87e6dc38ef900959272cd8d873a3ab9b`, deployment `appgdep_6b1536ab0f088191b5a43303793a92fa`, environment revision 4.

### Production acceptance · Site 6 / Codex plugin 0.1.4 · 6 December 2026

Codex opened the public studio in an empty Chromium profile, created two test tones in a disposable draft and used the installed plugin against the live service. The browser displayed one unchecked permission and a disabled authorization button. After consent, approval returned HTTP 200, the panel closed and focus returned to the wrench. With the panel closed, the drums edit received an applied receipt and the editor showed the exact expected score. Undo restored the entire original score.

During playback the browser audio graph measured the drums tone at −33.71 dB before mute, −81.02 dB when muted and −33.72 dB after restoring it. The bass tone varied by 0.23 dB during mute. Both mixer requests received applied receipts. A final plugin read matched every original pattern and mixer strip at track revision 2 and mixer revision 2. After playback stopped, Disconnect returned HTTP 200 and the studio confirmed revocation. The old grant was then rejected for a read and for an edit. The disposable browser profile was closed.

The follow-up tested three-track coding, edits during playback, solo, gain, mute, conflict review, editor diagnostics and the mobile pairing form. Six findings have reproductions and checkable repair criteria in the [live coding and mixer QA plan](./CODE_CONTROL_QA_PLAN.md).
