# Publish the StrudelAI Code workspace repairs

**Release goal** — A musician can open [the public Code studio](https://strudelai.uset182.chatgpt.site/#studio=code), click an existing line, type, accept a Strudel suggestion, ask chat to write a beat into the editor, and hear distinct mixer changes. Tick the production boxes only against that URL. The studio can ship while plugin sign-in, database setup and directory review are pending.

## Production verification

- [x] Published public Site version 4 from commit `b0aa74ce9d3398939ecc6a41c4128af4a747d092`. Sites confirmed deployment `appgdep_6b1489705d348191929ab37845fc1f21` succeeded. [Public Code studio](https://strudelai.uset182.chatgpt.site/#studio=code)
- [x] In a fresh browser, clicked an existing `gain` line, inserted and deleted a character at the caret, and accepted the `gain` autocomplete suggestion with playback stopped.
- [x] Confirmed the Spanish greeting preserved the score and a 90 BPM boom-bap request wrote drums and bass into the editor while the transport stayed stopped.
- [x] Verified Run mix and Stop audio. Measured the audio output for drum gain, mute and bass solo. The bass remained audible when the drums were muted and mixer changes preserved the editor source.
- [ ] Verify chat edits enter an already-playing loop on the next cycle.
- [ ] Finish plugin setup. The public MCP endpoint currently returns HTTP 503.

## What is ready

- [x] Reproduce the focus issue on the public Site. On December 5, 2026 the Site reported version 3. In a fresh desktop browser session, clicking a displayed letter in `gain` hit the editor toolbar. The textarea did not receive focus.
- [x] Verify the repair on the built Site. Clicking a displayed letter in `gain` focused the textarea at character 47. A keyboard insert appeared at the caret and Backspace restored the original source. Strudel completion worked with playback stopped.
- [x] Verify the candidate’s 38 focused tests, music-quality regression, changed-file lint and compiled Worker checks. Browser tests covered chat inserting the requested 90 BPM boom-bap groove while stopped, Run mix and audible drum mute.
- [x] Verify the source bundle, built archive and PR identity. GitHub PR #7 was open and draft when checked. Its Netlify deploy preview passed. The Site has a separate source repository and publication step.

## Files for the person publishing the release

The owner or an invited Site editor can use the same handoff ZIP. Extract it into one folder. It contains this checklist and the two files below. The source bundle carries both Site repair commits on top of the original Site source. The tarball contains the corresponding compiled Worker and browser assets.

| File | SHA-256 |
| --- | --- |
| `strudelai-site-v3-to-b0aa74c.bundle` | `5cb8da34cef5cdd9429d1eb9787a206cf31621fd277e22c050009543e689409c` |
| `strudelai-studio-verified.tar.gz` | `d3f6fd4c557fbd4b753b7f13accee0c02ae0576b21295d8001f584b7c9b0e115` |

| Release reference | Value |
| --- | --- |
| Existing Sites project | `appgprj_6b12ea53abec8191b66eef1cb8420e33` |
| Original Sites source | `6f6f9746bfb4b211179f00584c4a0649e4e3378c` |
| Verified Sites source to deploy | `b0aa74ce9d3398939ecc6a41c4128af4a747d092` |
| GitHub release | [uset82/StrudelAI PR #7](https://github.com/uset82/StrudelAI/pull/7), branch `codex/strudelai-public-plugin`, last checked at `7aa65901ab7f6576097ae02225e680cda245c73d` |

### 1. Give maintainers access and open the Site

StrudelAI has already had its first publication. Each active member of the owning ChatGPT workspace who receives the **Editor** role can publish future studio updates to the existing URL under their own account.

- [ ] For each maintainer who needs access, the owner opens StrudelAI in **Sites → Share**, searches for the workspace member, selects **Editor** and confirms the invitation. Keep the studio’s link access **Public**. To revoke a maintainer’s grant later, use **Share → Who has access**. [OpenAI’s instructions for Site collaborators](https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites)
- [ ] The invited maintainer opens **Sites → Shared with you → StrudelAI** in their own account. Verify that the Site reports the editor role. If **Editor** or **Shared with you** is missing, ask the workspace admin to check Sites availability for that account. [OpenAI’s instructions for Site collaborators](https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites)

Sites gives maintainers short-lived access to push source. Publishing to the public URL also requires saving and deploying the built version through Sites. The available workflow offers automatic publication on Git push only for owner-private Sites. GitHub repository access and plugin directory publisher access are managed separately.

- [ ] Switch to the ChatGPT workspace where **Sites** shows StrudelAI among the Sites you own or edit. Open a chat there, attach the handoff, and paste the release prompt below. On the same computer, the local folder paths in the accompanying chat also work.
- [ ] Look up the project by ID. Confirm the live address, owner/editor role, public audience, last successful deployment and version. Record the current source commit and version so you can restore that version if a production test fails.
- [x] Open the existing Site’s source with the Sites source helper and a fresh write credential. A successful source checkout is the access check. If it says “Sites project not found,” switch to the owning workspace or have the owner grant editor access. Keep the credential within the hosting workflow.

### 2. Push the Site source and publish the matching build

- [ ] Verify both SHA-256 values. From the extracted handoff folder in PowerShell, run `Get-FileHash -Algorithm SHA256 .\strudelai-site-v3-to-b0aa74c.bundle, .\strudelai-studio-verified.tar.gz`.
- [ ] In the clean checkout opened from the Site, import the bundle. In the commands below, set `$bundle` to the absolute path of the extracted .bundle file. The source helper can already have opened the corrected checkout on this machine. Check HEAD before integrating it again.

```powershell
git status --short --branch
git rev-parse HEAD
git bundle verify "$bundle"
git fetch "$bundle" refs/heads/main:refs/heads/strudelai-verified-candidate
git rev-parse refs/heads/strudelai-verified-candidate
```

- [ ] Confirm the fetched candidate equals `b0aa74ce9d3398939ecc6a41c4128af4a747d092`. If the Site branch is its ancestor, run `git merge --ff-only refs/heads/strudelai-verified-candidate`. If it already equals the candidate, it is ready. If the remote has newer changes, integrate those in a clean checkout, preserve its Site-specific work, rebuild and rerun the tests against the merged source. Use the resulting new commit and matching archive for publication.
- [x] Push via the Sites source workflow to this project’s configured branch. Confirm the full remote commit. Use the verified tarball for the exact verified commit, or use the newly rebuilt archive for a different commit. In the public Site workflow, save the version with its commit and archive, then deploy that saved version to the existing public audience. Wait for `succeeded`.
- [x] Record the saved version, deployment ID, deployed commit and literal URL. Open the Code studio in a fresh browser. The repaired mixer includes **Master, Vocals, Drums, Bass, Melody, FX and Reverb**. The editor footer mentions **Ctrl+Space**. Verify actual editing below even if those labels appear.

### 3. Verify the live Code workspace

Use a disposable draft in a fresh browser session. Keep **Live typing** off at first. It controls evaluation while typing. Ordinary keyboard editing should work with it off. Record browser, viewport, version, pass/fail and observed result for each item.

- [ ] **Pointer and caret.** On the public Code URL, click a letter in the middle of an existing `.gain(...)` line in the highlighted drum section. Press a letter, verify it appears at that exact position, then press Backspace. Repeat on a bass line. Check arrow keys, selection, replacement, undo, and repeat after toggling Wrap. The caret should follow the click in both views.
- [x] **Autocomplete.** Type `s("bd").ga`. Press Ctrl+Space, select `gain` and accept with Enter or Tab. Verify the completion appears in the editor and the transport stays stopped.
- [ ] **Chat.** Send “¿Cómo vas?” and verify the Spanish reply leaves the score intact. Then send “Make a 90 BPM boom-bap groove with drums and bass.” Record the time to visible editable code. Verify the score contains drum and bass parts, chat gives a short reply, and the stopped studio stays silent until **Run mix**.
- [ ] **Live edits.** Click **Run mix**. While it plays, ask for a hi-hat pickup. Check that the edited part enters on the next loop cycle, the bass pattern is preserved, and only the requested part changes. Check **Stop audio** and **Run mix** again.
- [x] **Mixer.** With both drums and bass audible, move the drums fader down and back up. Mute drums, then unmute and solo bass. Listen to the targeted stem and the other stem at each step. Confirm the fader and buttons match the sound and that the editor source stays intact.
- [ ] **Public access.** Repeat opening the studio, typing and Run mix with an ordinary user outside the owner workspace. Record the result before marking the studio delivered.

If a live check fails, compare the served version and commit with the saved deployment. If the new version is live, capture the failing click location, focus, visible source and transport state, and fix that reproducer before republishing. If the release has broken existing playback or editing, redeploy the previously recorded working version and record the rollback.

### 4. Validate the directory package before upload

- [x] Verify the earlier draft archive against the source used to build that draft. `StrudelAI-plugin.zip` contains the StrudelAI manifest with publisher Carlos Carpio, one OAuth connection, a paired-studio skill and the icon. The package check verified eight review cases. Draft SHA-256 `f723647fd1e59cd911cfe8f855a6f75886ebe9b43734e70c6028883d5145fc7a`. The revised OAuth client is in the release branch and awaits the final archive build below.
- [x] Confirm the organization-settings status. Carlos supplied the settings showing **Verified**. The Plugins upload screen separately requires a selectable verified developer identity. [OpenAI Plugins](https://platform.openai.com/plugins)
- [ ] Confirm that the Plugins portal offers Carlos Carpio as the verified publishing identity for USET182. The Default project screenshot shows **Complete identity verification** before a file can be selected. Carlos reports that Continue returns to Organization settings. [Submission instructions](https://developers.openai.com/plugins/deploy/submission/)
- [ ] Confirm receipt of a StrudelAI draft in Platform. Carlos reported an earlier draft upload on December 5. Obtain the draft link or check the imported version under **Metadata & Skills**. The observed v0.1.1 attempt stopped before file selection.
- [x] Validate revised submission source against Plugin Creator’s preparation requirements. The manifest, icon, onboarding skill, OAuth declaration and five positive plus three negative cases passed local checks. The source now declares no purchases and no country restrictions. Eight local plugin tests and the HTTP integration test passed with test credentials, including pairing approval, track and mixer acknowledgements, user isolation and revocation.
- [x] Synchronize the release source. PR #7 commit `9ac0bdc16d84fe1e22381c3fa435fe78059cc543` includes the revised manifest and publisher draft. The branch and remote match. Rechecked all eight local plugin tests and the HTTP integration test. The final ZIP build is scheduled after the live review materials are available. [Release commit](https://github.com/uset82/StrudelAI/commit/9ac0bdc16d84fe1e22381c3fa435fe78059cc543)
- [x] Confirm both hosting previews for the synchronized release. Cloudflare Workers and the Netlify deploy preview passed on `9ac0bdc`. [PR checks](https://github.com/uset82/StrudelAI/pull/7/checks)
- [ ] Verify the public website explicitly identifies StrudelAI and its publisher, Carlos Carpio. The studio and issue tracker both load publicly.
- [x] Prepare local review copies of the privacy and terms pages in the release worktree. The production build succeeded. Local HTTP checks returned 200 for both pages, verified the headings and publisher, and found the policy links on the studio home page. Publisher approval and live publication are pending.
- [x] Build the updated ZIP for the existing OpenAI draft. Version `0.1.1` includes the registered public Auth0 client. The package check passed and the downloaded copy matched SHA-256 `f7e8cedc807a78a170afd8c4052f1e62bcef951b15e2578ae4d56bcf7f411956`. [Download the verified draft ZIP](https://raw.githubusercontent.com/uset82/StrudelAI/8459f54bad1d83eb0d1a45d3da2f282256f8c912/StrudelAI-Sites-Plugin-Integration/StrudelAI-plugin.zip)
- [ ] Build the public-review ZIP once production sign-in works and the published privacy policy, terms and demo recording URLs are in the manifest. Verify it with `python package_plugin.py --check --require-listing`.
- [ ] Record the StrudelAI draft link and verify its imported MCP connection and portal findings.
- [ ] In the draft’s MCP settings, obtain the host verification challenge. In the owning Site, save its exact value in `STRUDEL_PLUGIN_DOMAIN_CHALLENGE`. Verify that the challenge route returns that text after deployment.

### 5. Enable sign-in and verify pairing

- [x] Provision the free Neon StrudelAI project, apply the pairing schema and verify the three pairing tables. Save the connection as the production secret `AETHER_HOSTED_PAIRING_DATABASE_URL` on the owning Site. The recorded settings revision was 2.
- [x] Run the release preflight against the production Neon database. It verified connectivity and all three tables and required unique indexes. The run used the intended origin and feature flag locally. Full deployment preflight is pending the production rate-limit secret and checks against the deployed settings. Neon reports a six-hour project history window in `aws-us-east-1`.
- [x] Verify owner access to the existing public ChatGPT Site and read the names of its production settings. The Neon connection was saved as a secret. The public studio returned HTTP 200, while the plugin endpoint and OAuth resource metadata both returned HTTP 503.
- [x] Configure the Auth0 API in the publisher-authorized tenant. Read back the exact MCP audience, RS256, 20-minute access tokens, compatibility resource profile, and the user grant for `studio:control`. Machine-to-machine grants are disabled for this API.
- [x] Register the public StrudelAI OAuth client, enable the password connection for it, and verify that sign-up is allowed and discovery advertises PKCE S256. Verify the public client settings in the revised package source and push them to PR #7. [OAuth client commit](https://github.com/uset82/StrudelAI/commit/1595a2c83b31f9e07e3ca5c8568d06795f1703b3)
- [x] Check the release handler with the live Auth0 discovery document. It advertised the canonical MCP resource and `studio:control`, and returned HTTP 401 with the correct Bearer challenge on anonymous initialization. Cloudflare Workers and the Netlify deploy preview both passed for `1595a2c`. The production Site still returned 503 for discovery and initialization. [PR checks](https://github.com/uset82/StrudelAI/pull/7/checks)
- [x] Register the desktop Git plugin callback `http://127.0.0.1:32471/callback/AG-n1lNgdUqM` on the existing Auth0 public native client. A fresh PKCE request to the live Auth0 authorization endpoint with `prompt=none`, the canonical resource, and `studio:control` returned HTTP 302 to this exact callback with matching state and `login_required`. This verifies the allowlist before interactive sign-in.
- [x] Repair the Git marketplace client and test its production sign-in request. Installed v0.1.1 reported zero MCP servers. The updated desktop plugin v0.1.3 registered `strudelai`, requested the audience once in the local discovery test, and attempted OAuth against production. The live metadata and anonymous MCP routes both returned HTTP 503, with no Bearer challenge. Sites rejected the production configuration write with `Sites project not found`. End-to-end musician sign-in and pairing are pending an owner deployment. [Desktop release](https://github.com/uset82/StrudelAI/commit/5802bd17c1704330e0b203fecb160b04f1c30766)
- [ ] Register the exact directory callback shown in the OpenAI draft and verify a musician can complete sign-up, consent and return to OpenAI.
- [x] Run the browser test against the local production build with a fixture pairing store. It confirmed direct pattern writes, undo, conflict handling, disconnect and a playing-loop edit. Audio measurement showed drum mute attenuating the drum signal by about 50 dB while bass varied by less than 1 dB. Production OAuth and the reviewer demo still need a run on the public Site.
#### Repair the live 503 and pair a musician

- [x] **Prepare and rehearse the owner deployment.** Release commit `7f4363c` includes the five public Site settings, a production pairing preflight and an anonymous sign-in check. The saved v4 Worker returned discovery `200` and initialization `401` with the expected Bearer challenge in rehearsal. The public deployment still returned `503` on both checks on December 6, 2026. [Owner deployment steps](https://github.com/uset82/StrudelAI/blob/7f4363caa55429cdc56e2aa245683aa12b57e007/StrudelAI-Sites-Plugin-Integration/PUBLIC_RELEASE.md#restore-production-sign-in-on-strudelai)
- [x] **Reproduce on the public Site.** The studio returned `200`. The protected-resource metadata returned `503` with `Studio authentication is not configured.` An anonymous MCP `initialize` returned `503` without a Bearer challenge. Auth0 discovery and its RS256 keys were reachable, and the installed Git plugin reported v0.1.3 enabled. The discovery handler reads the issuer and origin from the running Site. Investigate those settings first. [Discovery handler](https://github.com/uset82/StrudelAI/blob/5802bd17c1704330e0b203fecb160b04f1c30766/src/lib/studio/plugin/auth.ts)
- [ ] **1. Open the owner’s edit session.** In the workspace that owns StrudelAI, open the existing studio and choose **Edit site → Describe your edits → Send edits**, or open the original Site creation chat. Verify this session can read the production settings of `appgprj_6b12ea53abec8191b66eef1cb8420e33`. Record the current live version, deployment ID and configuration revision. The previous session received `Sites project not found` on a production write. [Site editing instructions](https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites)
- [ ] **2. Save the production runtime settings below.** Read back the five public values, confirm the three secret bindings are present, and record the saved configuration revision. Generate a missing session or rate-limit secret once in the hosting secret store. Retain existing valid secrets across deployments.

| Production runtime setting | Required value |
|---|---|
| `STRUDEL_PLUGIN_OAUTH_ISSUER` | `https://dev-s34i4iwzpzy3oauh.us.auth0.com/` (include the final slash to match Auth0’s `iss`) |
| `STRUDEL_PLUGIN_OAUTH_JWKS_URL` | `https://dev-s34i4iwzpzy3oauh.us.auth0.com/.well-known/jwks.json` |
| `STRUDEL_PLUGIN_ORIGIN` | `https://strudelai.uset182.chatgpt.site` |
| `AETHER_HOSTED_PAIRING` | `1` |
| `AETHER_HOSTED_PAIRING_ORIGINS` | `https://strudelai.uset182.chatgpt.site` |
| `AETHER_HOSTED_PAIRING_DATABASE_URL` | Existing Neon production secret |
| `STRUDEL_PLUGIN_SESSION_KEY` | Persistent server secret generated from at least 32 random bytes |
| `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` | Independent persistent server secret; generate from 32 random bytes if missing |

- [ ] **3. Preflight and deploy.** Run `npm run studio:hosted:preflight` from the release checkout in a secure environment with the production pairing bindings. Verify it exits successfully and finds the existing Neon tables and indexes. Deploy the existing Site with the saved configuration revision. Record the successful deployment ID, Site version, source commit and revision. Open the public Code studio and verify it still returns `200`.
On 6 December 2026 desktop plugin 0.1.3 signed in, listed all five public tools, and opened the musician’s consent panel. The production endpoint passed both discovery checks below. Live approval, an audible edit and revocation on the revised public studio are still pending.

- [x] **4. Verify public discovery.** Open the [production metadata endpoint](https://strudelai.uset182.chatgpt.site/.well-known/oauth-protected-resource/api/strudel-plugin/mcp). Require `200` and JSON with `resource` equal to `https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp`, `authorization_servers` containing the exact issuer above, and `scopes_supported` containing `studio:control`. If the same `503` persists, compare the live deployment and saved revision, then check how the production Worker exposes the issuer and origin to this route.
- [x] **5. Verify the anonymous challenge.** Send the anonymous initialization request below. Require `401` and a `WWW-Authenticate: Bearer` header containing the production metadata URL and `scope="studio:control"`. This confirms a musician can start the sign-in flow.

```powershell
$endpoint = 'https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp'
$body = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"strudelai-check","version":"1"}}}'
$response = Invoke-WebRequest -Method Post -Uri $endpoint -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $body -SkipHttpErrorCheck
$response.StatusCode
$response.Headers['WWW-Authenticate']
```

- [x] **6. Sign in through the installed Git plugin.** As a musician, start StrudelAI’s connection, complete Auth0 sign-in and grant `studio:control`. Verify the authenticated tool list contains exactly `pair_studio`, `read_studio`, `edit_tracks`, `mix_tracks`, and `edit_status`. If this step fails after steps 4 and 5 pass, inspect the returned OAuth error and compare the issuer, signing-key URL, audience, scope and registered desktop callback against the release settings. [Release settings](https://github.com/uset82/StrudelAI/blob/codex/strudelai-public-plugin/StrudelAI-Sites-Plugin-Integration/PUBLIC_RELEASE.md)
- [ ] **7. Pair and hear an edit.** Call `pair_studio` with `{}`, open its returned `studioUrl`, and approve the combined track and mixer permission in the chosen Code tab. Verify `read_studio` succeeds after approval. With playback stopped, request drums and bass, confirm the patterns reach the editor, and press **Run mix**. During playback, request a hi-hat pickup and listen across the next cycle. Mute drums and verify that bass stays audible. Confirm each edit via `edit_status`, then disconnect and verify the old session can no longer edit the studio. If authenticated tool discovery works but pairing fails, check the hosted-pairing flag, allowed origin, session secrets and Neon preflight for the deployed revision.
- [ ] **8. Record the result.** Add the deployment ID, configuration revision, two HTTP statuses, desktop plugin version, and audible result to this checklist. Record session references and credentials only in their intended secure systems. If the deployment breaks existing studio playback, restore the recorded working version and settings and verify playback again.

### 6. Submit, publish and confirm public use

- [x] Publish the opt-in Git marketplace on the public release branch. A clean Codex desktop CLI profile added `uset82/StrudelAI` at `codex/strudelai-public-plugin`, discovered and installed StrudelAI v0.1.1, and reported it enabled. The installed manifest, OAuth configuration, studio skill and icon matched the release source. Public studio HTTP 200 and anonymous MCP initialization HTTP 503 were observed at this check. [Marketplace catalog](https://github.com/uset82/StrudelAI/blob/fd9658cc6913f96a1d065f00b4d0fba6090ad931/.agents/plugins/marketplace.json)
- [ ] Approve the privacy policy and terms for the actual production setup, including who handles deletion requests and how long pairing records are retained. Publish both on stable HTTPS URLs. Put those URLs and the actual demo recording URL in the manifest, rebuild the ZIP, then run `python package_plugin.py --check --require-listing`.
- [ ] Upload the revised ZIP to the same draft. Complete domain verification and the OAuth/tool scan, provide a working reviewer account through the secure portal, complete the publisher declarations and submit for review.
- [ ] After approval, select **Publish plugin**. Test discovery, install, pairing and playback from an uninvited account. Record the public listing URL.
- [x] Pushed the release build fix and draft-upload instructions as `7883fa1`. The local production build and eight plugin tests passed. Cloudflare Workers and the Netlify deploy preview both passed on that commit. PR #7 is open and ready for code review. [PR #7](https://github.com/uset82/StrudelAI/pull/7)
- [ ] Finish the GitHub review and record the merge commit when merged.

## Prompt for the owner or editor publishing the studio

> I am releasing an update to the existing public StrudelAI Site at https://strudelai.uset182.chatgpt.site/#studio=code, project appgprj_6b12ea53abec8191b66eef1cb8420e33. Execute the attached STUDIO_RELEASE_CHECKLIST.md. Use the verified source bundle and matching Worker archive to publish the editor, chatbot, autocomplete and mixer repairs to this Site first. Preserve newer Site changes and its public audience. Check each box only after verifying it. Before declaring the studio live, click inside an existing gain line on the public URL, type and delete a character at the caret, accept an autocomplete suggestion, generate a beat and test audible mixer changes. Report the live version, deployment ID and commit. Continue the GitHub and public plugin steps where my account has access. Identify any remaining hosting settings the Site owner must configure or directory action the plugin publisher must complete.
