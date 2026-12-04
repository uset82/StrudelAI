# StrudelAI Sites deployment repair plan

Updated on 4 December 2026. This document covers the working WorkBuddy Sites deployment at the share URL below. The linked ChatGPT Sites project is a separate hosting target. This update corrects the documentation and records the existing fixes for review.

## Post-mortem

Earlier attempts applied another hosting product's deployment contract to WorkBuddy Sites. WorkBuddy's `workbuddy_sites_deploy` uploads source, installs dependencies, starts a single Node HTTP service with an injected `PORT`, and reverse-proxies its domain to that service. StrudelAI's existing Next.js custom server and Socket.IO run together on that port.

Three application/deployment fixes are already present in the working tree and the staging copy.

- [x] Load environment files before modules capture configuration. `server.ts` imports `src/server/loadEnv.ts` first. Ordinary `dotenv.config()` calls in the entry module ran after imported modules evaluated, allowing module-scope OpenRouter and MusicGen settings to capture empty values. The earlier agent response used deterministic fallback in approximately 75 ms.
- [x] Bind the server to `0.0.0.0` using the injected port so the deployment container can reach it.
- [x] Add `prep` and `sites:install` in `package.json`. Installation skips dependency lifecycle scripts, then explicitly prepares the patched audio library and browser DSP/inference assets. This avoids the blocked `onnxruntime-node` binary download introduced through Kokoro's dependency chain.

For the verified dependency set, esbuild and sharp obtain their binaries through optional dependencies. The speech preparation script copies the prebuilt `kokoro.web.js` browser asset. The application source currently has no direct Kokoro or ONNX Runtime import. Recheck these installation assumptions when dependencies change.

The apparent blank page on this network was traced to Telenor nettvern interception. Recorded DNS resolution returned `nettvern-info.telenor.net`, and HTTPS requests, including static chunks, received a 302 redirect to the Telenor warning page. Rendering succeeded in a diagnostic browser run using `--host-resolver-rules` with the observed host address `43.172.176.153` and `--no-proxy-server`. That address records the diagnostic performed on 4 December.

## Verified live state

[Open the deployed StrudelAI studio](https://wbapp-3gl9ipskvlfzdogkuqr6mf.apps.workbuddy.host/?sharecode=HINKXY4BOL)

The following live-host results were supplied as verified in the deployment handoff dated 4 December 2026. This documentation update confirmed the three source files and their matching staged copies. It carries forward those live results without repeating the deployment.

- [x] Deploy from the approximately 61 MB source snapshot in `scratch/deploy/`.
- [x] Render the homepage with 987 characters of text, the 3D turntable, and transport controls.
- [x] Return the JSON document from `/api/studio/capabilities`.
- [x] Complete an Engine.IO handshake on the same port with HTTP 200 and a session `sid`.
- [x] Serve an approximately 1 MB GLB under `/models/` with HTTP 200.
- [x] Complete a real OpenRouter request through `/api/agent` in approximately 20 seconds with no fallback warning.
- [x] Confirm that `/garden-lab` returns 404 in production. Its page calls `notFound()` when `NODE_ENV=production`; the normal Garden workspace remains the production entry.

The reviewed files are `src/server/loadEnv.ts`, `server.ts`, and `package.json`. Their contents match the corresponding files in `scratch/deploy/`. The current share URL belongs to this WorkBuddy deployment.

## Working deployment procedure

Use the current `scratch/deploy/` snapshot as the deployment source. Preserve it while reviewing the uncommitted fixes. The steps below record the procedure that produced the live deployment and can guide a later approved refresh.

### Prepare the staging copy

- [x] Stage the application source, package manifests, lockfile, configuration, and build/preparation tools.
- [x] Keep `public/`, including its models, samples, textures, and worklets.
- [x] Keep `training_data/`. It supplies runtime music references through the training-corpus dependency chain, including `src/lib/music/awesomeStrudelReferences.ts`.
- [x] Exclude `docs/` and `NEWCHANGES/` from the upload. The handoff measured approximately 178 MB of documentation/reference material and 290 MB of screenshots respectively.
- [x] Exclude development build output, local dependency installations, Git metadata, and recursive scratch copies from the deployment source.
- [x] Include the existing environment-loading fix, network bind, and install/preparation scripts in the staged application.

The uploaded snapshot also contains `.env.local` with the real OpenRouter key. This is an open credential-handling issue recorded below. Keep its values out of this document, Git commits, and console output.

### Install and build

- [x] Perform a real dependency installation in the staging environment. Turbopack rejected a junctioned `node_modules` with “symlink points out of the filesystem root.”
- [x] Run installation and the production build in the install phase. The build takes about three minutes, so it was placed in the install phase; the start-phase variant was not tested. Expect it to fail a health-check startup window rather than assume it was observed to.
- [x] Use `npm run sites:install` to execute `npm install --ignore-scripts && npm run prep`.
- [x] Use `npm run build` after installation and preparation.
- [x] Start the completed production build with `npm start`.

For a future local rebuild in the repo root, Next.js's cleanup of the approximately 681 MB `.next` directory encountered `SAFE_DELETE_BULK_CONFIRM_REQUIRED`. The recorded workaround is to rename the existing directory before the build. On Windows, the equivalent operation is shown below. Choose an unused destination if that backup name already exists, and coordinate with any server using the directory.

```powershell
Move-Item -LiteralPath '.next' -Destination '.next-prev-build'
npm run build
```

### Configure the deployment

The working WorkBuddy configuration is recorded below.

```json
{
  "language": "node",
  "port": 3000,
  "installCmd": "npm run sites:install && npm run build",
  "startCmd": "npm start"
}
```

`server.ts` reads the injected `PORT`, with 3000 as its default. Next.js routes and Socket.IO share the same listener. The deploy tool owns the reverse proxy and hosted domain.

For a later refresh, stage reviewed changes, run the same install/build/start split, and repeat the live checks above. The supplied instructions reserve deployment for a subsequent step after diff review.

## Open items

- [ ] Review the uncommitted fixes in `src/server/loadEnv.ts`, `server.ts`, and `package.json` before deciding what to commit or release next.
- [ ] Record the intended hosted pairing configuration. The live capability document currently reports pairing as `disabled`.
- [ ] Resolve the MusicGen service dependency. `MUSICGEN_URL` still points to localhost, where that service is unavailable in the deployment sandbox.
- [ ] Review credential handling for the uploaded `.env.local`. The current WorkBuddy deploy tool has no separate environment-injection parameter, and the uploaded file contains the real OpenRouter key. Determine a supported approach before a later source upload.

The documentation-only task is complete when this record reflects the working WorkBuddy deployment, the four open items remain visible, and the application files and `scratch/deploy/` snapshot are preserved.

