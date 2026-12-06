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

- [x] Confirm the existing Site's owner and public audience in the owning workspace. Read its version 3 source and integrate the repairs with its current studio code.
- [x] Build the corrected Site candidate at source commit `b0aa74ce9d3398939ecc6a41c4128af4a747d092`. The final 38 focused tests, music quality, changed-file lint, and compiled Worker test passed.
- [ ] Push that corrected commit from the owner workspace, save its matching build archive, and publish. The connection used for the latest save attempt returned “Sites project not found.” The last verified public version is 3, and its directory endpoint returned HTTP 404.
- [ ] Configure production pairing storage, OAuth, the session encryption key and the exact allowed studio origin. Verify browser pairing on the deployed Site.
- [ ] Serve the directory verification challenge on the MCP domain. Complete the dashboard domain check, connect the public endpoint and scan its tools.
- [ ] Supply the verified publisher identity, published privacy and terms URLs, review credentials and a recording from the live integration. Keep credentials in the review portal.
- [ ] Run an authenticated edit from ChatGPT or Codex against the live Site. Confirm the visible edit and audible mixer change in the paired browser.
- [ ] Submit for OpenAI review and publish after approval. Have an independent user find the listing, install it, pair, edit and disconnect. Confirm their old grant no longer controls the studio.

### Implementation and verification · 6 December 2026

The 0.1.4 source implements a single track and mixer grant, shows the project, draft and approval deadline, and keeps the chosen draft when a request expires. The public transport and studio now distinguish an unusable request from a temporary outage. The SDK HTTP test and 27 focused tests passed. The production-build browser regression passed with three open tabs, a clock-controlled expiry during approval, retry after service failure, edit receipts, Undo, conflict review and revocation. Muting drums reduced their test tone by 44.6 dB while bass varied by less than 0.1 dB.

The Sites Worker built on the saved version 4 source passed its compiled-worker checks. Production acceptance is tracked below.

- [x] Verify production OAuth discovery (HTTP 200), anonymous initialization (HTTP 401), desktop sign-in and five tools on 6 December 2026.
- [ ] Deploy the revised public Site from its owning workspace and authorize a disposable project in the chosen Code tab.
- [ ] Verify an applied edit, Undo and an audible mixer change through the installed plugin.
- [ ] Disconnect the live studio and confirm the old grant is rejected.
