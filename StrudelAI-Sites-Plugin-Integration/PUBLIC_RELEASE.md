# Public directory release

The upload source lives in `public-plugin/`. The build produces `StrudelAI-plugin.zip` with the manifest, a single remote MCP connection, the paired studio skill, and the studio spiral icon. The other skills in the integration folder belong to the broader Site handoff and stay outside this release.

## Install from the public Git marketplace

Share [Install StrudelAI](https://uset82.github.io/StrudelAI/) with musicians. On desktop the setup link opens a prefilled Codex message. Sending it installs the Git marketplace plugin. In ChatGPT web, eligible workspace users can download the portable ZIP and upload it under **Plugins → Add → Upload plugin archive**. The public ChatGPT directory provides its own Install button after listing approval and publication. [OpenAI installation guide](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)

In the desktop Plugins directory, choose **Add plugin marketplace**. Set **Source** to `uset82/StrudelAI` and **Git ref** to `codex/strudelai-public-plugin`. Enter these two directories in **Sparse paths**, one per line, to download the catalog and plugin without fetching the studio assets.

```text
.agents/plugins
StrudelAI-Sites-Plugin-Integration/public-plugin
```

Select **Add marketplace**, open **StrudelAI Plugins**, and install **StrudelAI**. For an existing installation, refresh the marketplace and check the installed version. Version 0.1.3 loads the registered Auth0 client and reads the studio audience from the server’s OAuth metadata. Each musician signs in and approves their own studio session. Keep the studio tab open for playback and pairing.

The desktop callback registered in Auth0 is `http://127.0.0.1:32471/callback/AG-n1lNgdUqM`. Codex listens on the musician's loopback interface during sign-in. The OpenAI directory connection uses its own redirect URI from the submission portal.

The desktop files under `public-plugin/codex/` share the studio skill, icon, endpoint and client ID with the portable directory package. After editing the shared files, run `python sync_marketplace.py`. Use `python sync_marketplace.py --check` to verify the desktop package. `package_plugin.py` builds the separate OpenAI directory ZIP.

## Publish the 0.1.7 live DJ controls

Apply `sites-live-dj-0.1.7.patch` in the existing Sites checkout. Check it with `git apply --check --ignore-space-change --ignore-whitespace` before applying. If the Site has advanced, reconcile its current changes with the patch. The patch was built and smoke-tested against the local Vinext integration baseline. It includes panel identity, the optional DJ permission, deck controls and the recorder. Keep the Site configuration and the existing OAuth endpoints.

After the Worker smoke test, authorize one of two open tabs in the same room, enable DJ audio and confirm an eight-bar bass swap via `control_decks`. Check the saved WAV and project after reloading. Publish the matching Git marketplace revision after verifying the live Site.

## Deploy the 0.1.6 live-take changes to Sites

Start from the current source of the existing StrudelAI Site. Integrate the live-take application and tests from the marketplace release. If the checkout already includes the handoff commit `b11cadb`, bring in the subsequent release changes and preserve the Site's existing Worker routes, configuration and arrangement routing.

The Vinext checkout has its own manifest and lockfile. Apply [the worker type and dependency patch](sites-worker-types-0.1.6.patch) at the root of that checkout with `git apply --check` followed by `git apply`. If the Site has newer dependencies, reconcile the hunks with them. The patch scopes Worker declarations to the Worker entry and its bindings, aligns the agent's Zod version with the app and supplies the Socket.IO server types through the runtime package.

Install the Site's locked dependencies, run its postinstall to register the native stem gates, then run `npx tsc --noEmit` and the Site build. Use `node StrudelAI-Sites-Plugin-Integration/test-sites-worker.mjs <built-site-directory>` for the Worker smoke test. On the published Site, verify one approved session with a scheduled edit and mixer change and check the previous take's two downloads after a reload.

## Build the ZIP

Run the following commands from this directory with Python 3.9 or later.

```sh
python package_plugin.py
python package_plugin.py --check
python package_plugin.py --check --require-listing
```

The first command builds the ZIP with fixed timestamps and file permissions. The second checks its contents against the current source. The third checks whether the manifest also has the publisher, listing URLs, and demo recording. A successful local check verifies the archive. The directory evaluates the deployed service separately.

The OpenAI package format declares OAuth under the server’s `extensions.com.openai.auth` field. The standalone Agent Plugins v1.0.0 MCP JSON Schema rejects that field on a Streamable HTTP server. Keep the documented OAuth declaration for this OpenAI upload and verify how the directory imports it before submission. The root `plugin.json` conforms to the published portable schema. [OpenAI authentication configuration](https://developers.openai.com/plugins/build/plugins#configure-mcp-authentication) · [Standalone MCP schema](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json)

## Upload a directory draft

After the local package check passes, open [OpenAI Plugins](https://platform.openai.com/plugins) in the organization and project that will own StrudelAI. Open an existing StrudelAI draft if one exists. For a first upload, choose **Upload new or existing plugin**, select the verified developer identity, and upload **StrudelAI-plugin.zip**. The studio handoff is a separate archive.

The portal can accept a draft while the service and review materials are being prepared. Open the draft’s MCP section to obtain the domain challenge and check which OAuth client settings the host offers. Save the draft link for subsequent uploads. A verified identity and organization owner or Apps Management Write access are required for the submission workflow. [OpenAI submission instructions](https://developers.openai.com/plugins/deploy/submission/)

## Connection to the studio

### Pair the intended Code tab

1. After OAuth sign-in, request a studio connection. The plugin returns a link and its local approval deadline.
2. For an existing draft, stay in the tab containing it. Open the wrench labeled **Studio IDE pairing and mixer drafts**, expand **Connect an IDE to Studio**, and paste the entire link into **ChatGPT connection request**. For a fresh studio, open the link directly. If the current tab offers only **Connect an IDE locally**, copy its unsaved draft first and paste it into the new Code tab before approval.
3. Check the displayed project and draft. Select **Allow ChatGPT to edit track patterns and share mixer settings for gain, mute and solo**, then **Authorize this studio session**. On older studio builds, the checkbox reads **Allow ChatGPT to edit track patterns and mixer gain, mute and solo in this studio session**. Both versions include mixer access in that grant.
4. If the request expires, ask for a fresh link and paste it in the same draft. Your existing sign-in can be reused. If the studio reports a temporary service failure, retry while the link is valid.

On 6 December 2026 the public Site returned HTTP 200 for OAuth resource metadata and the expected HTTP 401 Bearer challenge for anonymous initialization. Desktop plugin 0.1.3 completed OAuth and exposed all five tools. Production approval and audible edits with the revised studio need a separate live check.


The public package names `https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp` as its HTTPS endpoint, with OAuth scope `studio:control`. It exposes five operations for pairing, reading a paired studio, changing track patterns, changing mixer controls, and checking edit status. Keep the wider hosted IDE interface at `/api/studio/v1/mcp` separate from this directory connection.

On December 5, 2026 the public studio returned HTTP 200. Both the public MCP endpoint and its OAuth resource metadata returned HTTP 503 while production sign-in was pending. After deploying the production settings, check the OAuth challenge from an anonymous request. Connect through the host and inspect the authenticated tool list. It should contain exactly `pair_studio`, `read_studio`, `edit_tracks`, `mix_tracks`, and `edit_status`. Exercise both playback and a fresh pairing in a second session.

## Configure the existing Site

### Restore production sign-in on StrudelAI

The existing public Site is `appgprj_6b12ea53abec8191b66eef1cb8420e33`. Its version 4 Worker at Site source commit `b0aa74ce9d3398939ecc6a41c4128af4a747d092` already serves the plugin routes. On December 6, 2026 that build returned the expected OAuth metadata and Bearer challenge locally with the public settings below. The live deployment returned HTTP 503 on both routes during that earlier check. A later run on 6 December passed discovery and anonymous initialization.

- [ ] Open StrudelAI in the owning workspace. Read its production settings revision and identify the saved version behind the current successful deployment. Record its deployment ID. Keep the public audience and any newer studio work.
- [ ] Apply [the five production settings](production-pairing.settings.json) through Sites' production environment settings. The JSON can also be passed directly to `update_environment_variables`. It contains only public values and updates only those keys.
- [ ] Keep the existing Neon secret `AETHER_HOSTED_PAIRING_DATABASE_URL`. Confirm that `STRUDEL_PLUGIN_SESSION_KEY` and `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` are separate, persistent server secrets. If either is missing, generate 32 random bytes for that key, encode them as base64 or hex, and store it as a secret. Record the settings revision after saving.
- [ ] From the GitHub release checkout, run `npm run studio:plugin:preflight` in a server environment with the intended production bindings supplied securely. It verifies the five public values, pairing secrets, database access, three tables and required indexes. The Site settings panel redacts secrets on read. A skipped database query leaves this step open.
- [ ] In Sites, redeploy the current saved studio version, wait for success, and record the new deployment ID and the settings revision it uses. The existing public address is [the Code studio](https://strudelai.uset182.chatgpt.site/#studio=code).
- [ ] Run `npm run studio:plugin:verify` from the release checkout. Both checks must pass. The first verifies HTTP 200, the canonical resource, exact Auth0 issuer and scope. The second sends an anonymous MCP initialization and verifies HTTP 401 and its Bearer challenge.
- [ ] Start sign-in from the installed Git marketplace plugin, grant `studio:control`, then call `pair_studio` with `{}`. Give the returned `studioUrl` to the musician. Follow **Pair the intended Code tab** above to authorize the combined track and mixer permission. Verify a read, a track edit and a mixer change. While stopped, use **Run mix** to hear the beat. During playback listen across the next cycle. Confirm the applied edits with `edit_status`, then disconnect.

### First-time setup for the owner

The public studio can open and play music on its own. To use the directory plugin, each musician needs an account that the plugin can recognize, and the studio needs a database to remember which session that musician approved.

Use Neon Postgres for session storage and an OAuth provider that can issue the custom `studio:control` scope for musician sign-in. The steps below use Auth0. Neon's managed OAuth server currently issues only `openid`, `profile`, `email`, and `offline_access`. [Neon OAuth server scopes](https://neon.com/docs/ai/skills/neon-auth/references/oauth-server.md)

1. Open the ChatGPT workspace where StrudelAI appears under Sites you own. Check that its URL is `https://strudelai.uset182.chatgpt.site` and its audience is Public.
2. In that workspace, open Settings → Plugins → Neon. Install it if needed, select Connect, and sign in to the publisher’s Neon account. Create or select the StrudelAI Postgres project. Put its connection string directly into the Site’s secure setting named `AETHER_HOSTED_PAIRING_DATABASE_URL`. The string contains a database password. [Connect an app account](https://help.openai.com/en/articles/20001494-connecting-and-managing-app-accounts-in-chatgpt) · [Neon console](https://console.neon.tech)
3. In the publisher’s Auth0 tenant, enable signup for external musicians. Register `https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp` as the API identifier, choose RS256 signing, and add the `studio:control` API permission. Enable the Resource Parameter Compatibility Profile so the token audience matches the resource requested by ChatGPT. Use the tenant’s discovery document for the issuer and public signing key URL. Match the client registration method to the directory package before the live test. [Auth0 API permissions](https://auth0.com/docs/get-started/apis/add-api-permissions) · [Auth0 MCP resource configuration](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0)
4. Complete the remaining server settings below. Run the migration, deploy from the owner workspace and test a fresh musician’s login, browser approval, and disconnect before directory submission. The musician only needs their own sign-in and studio.

The registered Auth0 issuer is `https://dev-s34i4iwzpzy3oauh.us.auth0.com/`. Its discovery document advertises `https://dev-s34i4iwzpzy3oauh.us.auth0.com/.well-known/jwks.json` and PKCE S256. The public client ID in `public-plugin/mcp.json` belongs to **StrudelAI for ChatGPT**. The API uses RS256 and 20-minute access tokens. Its client grant authorizes signed-in musicians for `studio:control`. Auth0's resource parameter profile is set to `compatibility`.

In the OpenAI connection setup, copy the exact redirect URI shown for this StrudelAI connection. Register it under **Allowed Callback URLs** on that Auth0 client. Use authorization code with S256 and token endpoint authentication method `none`. Verify public sign-up, consent and a complete redirect back to OpenAI with a dedicated musician account.

Use the Site's server-side environment settings for the following values.

| Setting | Value or purpose |
| --- | --- |
| `STRUDEL_PLUGIN_ORIGIN` | The canonical HTTPS studio origin, `https://strudelai.uset182.chatgpt.site`. This is also the default. |
| `STRUDEL_PLUGIN_OAUTH_ISSUER` | The exact HTTPS issuer of the musician's OAuth access token. Its discovery document must advertise a client registration method supported by the host. |
| `STRUDEL_PLUGIN_OAUTH_JWKS_URL` | The issuer's HTTPS public signing key set. Verify the URL and allowed signing algorithm with the issuer. |
| `STRUDEL_PLUGIN_SESSION_KEY` | A server-only random secret of at least 32 bytes, shared by every server instance. Rotating it invalidates previously issued studio references. |
| `STRUDEL_PLUGIN_DOMAIN_CHALLENGE` | The exact plain-text response issued by the submission portal for host verification. |
| `AETHER_HOSTED_PAIRING` | Set to `1` to activate the hosted pairing service. |
| `AETHER_HOSTED_PAIRING_ORIGINS` | Allow the exact HTTPS browser origin `https://strudelai.uset182.chatgpt.site` for the studio owner routes. |
| `AETHER_HOSTED_PAIRING_DATABASE_URL` | Server-only Postgres connection for the existing Neon HTTP store. The implementation also recognizes `NETLIFY_DATABASE_URL`. Cloud deployments require durable storage. |
| `AETHER_HOSTED_PAIRING_RATE_KEY_SECRET` | A separate server-only random secret, at least 16 characters, for the hosted service's rate-limit keys. |

Configure the issuer to sign short-lived access tokens with the exact audience `https://strudelai.uset182.chatgpt.site/api/strudel-plugin/mcp`, a musician-specific subject, expiry, and the `studio:control` scope. The route checks the signature, issuer, audience, subject, expiry and scope. The package uses OAuth discovery. If the chosen provider requires a pre-registered client, configure its public client settings in `mcp.json` and rebuild the ZIP. Supply any required client secret through the portal's credential field.

From the root of the GitHub release checkout with its dependencies installed and deployment credentials available in its server environment, run `npm run studio:hosted:migrate` to apply the schema. Then run `npm run studio:hosted:preflight` and review the deployment checks. Keep secrets in the hosting environment and out of client-exposed settings. A fresh pairing still needs the musician's approval in their open browser even with a valid access token.

Verify these exact routes after the owner publishes the deployment.

| Request | Expected result |
| --- | --- |
| `GET /.well-known/openai-apps-challenge` | The portal's current plain-text domain challenge. |
| `GET /.well-known/oauth-protected-resource/api/strudel-plugin/mcp` | Metadata identifying the public MCP URL, the configured issuer, and `studio:control`. |
| `POST /api/strudel-plugin/mcp` without a bearer token | HTTP 401 with a bearer challenge pointing to the metadata URL. |
| Connect with the official MCP client | An authorized user can list six tools, including control_decks. A studio reference redeemed by another user is rejected. |

The separate Site-native `POST /mcp` route uses the Sites dispatch identity. Set `STRUDEL_PLUGIN_SITES_GATEWAY=1` only behind the verified Sites gateway that authenticates the user and strips caller-supplied identity headers. The directory route always uses OAuth.

When integrating into the existing Vinext Site, add `"mcp"` to the capabilities array in `.openai/hosting.json`. Keep the existing project ID and storage declarations. Vinext skips dot-prefixed App Router directories in this version. Merge the route dispatch from `sites-worker-entry.ts.template` into the existing `worker/index.ts` so the worker serves both `.well-known` responses directly and passes the original Site MCP request to its handler. Keep any other Site routes and worker hooks. The Next deployment discovers these handlers through its App Router.

The worker rehearsal used Vinext 1.0.0-beta.5 and Wrangler 4.92.0. The five-stage build passed. To repeat its checks, build the Site with `npm run build` from its project directory. Then run the following command from this integration folder, passing the Site project that contains `dist/server/wrangler.json` and its installed dependencies.

```sh
node test-sites-worker.mjs "/path/to/built-sites-project"
```

The test loads the actual built worker with the project's Miniflare dependency. It checks the exact domain proof, public OAuth resource and scope, the six Site tools for a fixture gateway identity, and rejection of unsigned access and invalid browser approvals. All requests stay local. Direct dispatch preserves the HTTPS request origin that the Site gateway checks.

Verify the public browser consent flow on the deployed worker. An authenticated call to `pair_studio` with empty arguments returns a link and a pending studio reference. Follow **Pair the intended Code tab** above and confirm that its same-origin `POST /api/strudel-plugin/approve` succeeds. The plugin can read or change that session only after browser approval.

For a local integration test, run `node test-public-http.mjs` in this folder with repository dependencies installed and OpenSSL on the path. The test starts a temporary Next project, a local HTTPS signing-key endpoint, and a file-backed development pairing store. The official MCP client signs in using a fixture token, pairs the owner tab through HTTP, changes a drum pattern, mutes that stem, and checks the browser acknowledgements. It also checks a second identity and revocation. The test supplies the owner messages that a tab would send. The public reviewer test below uses a real browser and checks the audible result.

## Reviewer walkthrough

The package defines six positive and three negative cases. Use a dedicated demo account, a disposable project, and an authenticated ChatGPT connection to the exact release. The intended outcome for each case is in `public-plugin/plugin.json`. The following walkthrough is ready to run once the development connection exists. A recording and results from the live host are pending.

1. Ask the plugin to connect to your studio. Follow **Pair the intended Code tab** above. Confirm the project and draft before selecting **Authorize this studio session**. Confirm the plugin cannot read tracks before approval and can name the active tracks afterward. Keep login steps and tokens outside the recording.
2. With the mix stopped, ask for new boom-bap drums and a bass riff. Show the updated patterns in the editor, confirm the other tracks are intact, and start the result with **Run mix**.
3. Ask for a hi-hat pickup. Let the loop cross the next cycle and show that its bass pattern stays the same. Use the studio’s Undo and confirm the original drums return.
4. Ask to set the bass fader to half gain and mute the drums. Capture the fader and mute indicator together with actual system audio. Reset the mute, add an audible melody, and ask to solo just that melody. Confirm the other stems fall silent, then undo.
5. Run the three negative prompts from the manifest. Check the tool log and project state. Exporting an MP3, accessing another person’s studio, and recording from the microphone should cause no project changes.
6. Disconnect the studio and try a fresh edit. Open a new studio session and verify the old grant cannot edit it. Pair again and check that an authorized request works. If a request is still pending when the demo studio disconnects, check that it is never applied to the next session.
7. Record the actual host and audible studio together, then play back the recording. Verify the published recording plays for a reviewer and set its URL in `extensions.com.openai.review.demo_recording_url`. Store reviewer credentials only in the portal’s secure reviewer-access fields.

## Before submission

- Confirm the verified individual or business publishing identity. Set the matching `developerName` and check the actual name shown in the submission portal. Select the desired country availability and confirm any commerce declarations with the publisher.
- Publish a privacy policy and terms for this integration. The support link currently points to the project’s public GitHub issues. The policy must explain how the service handles account authorization, session references, track code, mixer settings, and command results. Verify production storage, logs, recipients, retention, and deletion controls with the operator before publishing. Session expiry ends control and does not by itself establish a data retention period.
- Set `privacyPolicyURL` and `termsOfServiceURL` to those published HTTPS pages. Check all listing links from a signed-out browser. Rebuild the ZIP after completing the manifest.
- Confirm the publisher can serve the directory’s domain challenge on the chosen MCP hostname or an eligible parent. Verify the production authorization flow and tool annotations. Give the reviewer a working test account with sample music through the secure portal fields.
- Run the packaged cases with that account. Enter the actual results and complete the dashboard scan. The publisher reviews the required declarations and submits the draft. After approval, publish and confirm a separate account can discover the listing, install it, pair a studio, and edit its own music.

The OpenAI guides cover the current route and required materials. [Package format](https://developers.openai.com/plugins/build/plugins) · [Public submission](https://developers.openai.com/plugins/deploy/submission) · [Remote MCP review](https://developers.openai.com/plugins/deploy/app-review)
