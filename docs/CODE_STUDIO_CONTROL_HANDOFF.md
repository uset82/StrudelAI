# Code studio verification · 12 December 2026

**Local acceptance passed. Public release remains blocked.** The [hosted Code room](https://strudelai.uset182.chatgpt.site/?room=qa-live-016-mxc6fbal#studio=code) loads but still has the old wrench-only pairing entry. The strict hosted test fails at that step. No public deployment, environment change, remote editor connector or change to the hosted score was made.

## What was verified

Windows, Node 22.22.0, Next.js 16.0.10, Playwright Core and Chromium 158.0.8127.108. Build and browser runs used isolated copies of the workspace without local environment files. The final production server used the project Socket.IO setup bound to loopback. The pairing broker listened on 127.0.0.1 port 43761 for the exact Studio origin `http://127.0.0.1:3163`. Each paired test used a fresh room. No user browser profile or provider account was needed for the automated tests.

| Check | Local | Hosted |
|---|---|---|
| Root, room, `/api/studio/capabilities`, `/api/studio/openapi` | All HTTP 200 | All HTTP 200 |
| Code workspace and editable source | 5 of 5 sizes | 5 of 5 sizes |
| Opening permissions | Connect to Codex, all nine unchecked | Wrench, all nine unchecked |
| Automatic pairing, audio contexts, page errors, page overflow | None | None |
| Full source editing through MCP | One opt-in pairing per session, desktop and mobile | Discovery declares `local_pairing`. No hosted edit attempted |
| Owner origin policy | Loopback checks passed | OPTIONS on `/api/studio/v1/pair/start` returned 204 for the deployed origin, 403 without a CORS grant for a mismatched origin |

Viewports were 1672×941, 1920×1080, 1440×900, 1280×720 and 390×844. Browser smoke blocks socket connections, external assets and writes. The independent paired runs allow the local broker and Socket.IO. Reports and masked screenshots are under `scratch/code-control/local` and `scratch/code-control/hosted`. The ordinary smoke report records availability. The stricter release check additionally requires the new button.

| Paired run | Unlock gesture | Peak / RMS in dBFS | Refresh | Close |
|---|---|---|---|---|
| Desktop | Run mix | −6.8 / −18.5 | Unreachable in 30.34 s | Revoked in 0.82 s |
| Mobile touch emulation | Enable audio, then remote Run | −6.6 / −15.7 | Unreachable in 30.56 s | Revoked in 0.06 s |

These measurements come from the individual production runs. The combined release runner repeated all 11 steps and the live socket assertion on both profiles. It passed coding recovery, then exited with status 1 at the hosted pairing entry on all five viewports. Each required fresh consent and audio unlock after refresh. A closed tab sends a best-effort revoke. When the browser drops it during refresh, the previous lease can serve its last snapshot until the 30-second heartbeat expires. It cannot authorize the replacement tab. The browser test allows 35 seconds including polling.

The warm house request produced a 124 BPM built-in draft with four kicks per bar, backbeat claps, offbeat hats, syncopated bass and filtered piano. The Web Audio capture at `scratch/code-control/audio/warm-house.wav` is 8.49 seconds at 48 kHz stereo. Offline inspection measured −31.8 LUFS integrated and −17.5 dBTP. This is a quiet, unmastered preview. Physical speakers, headphones and a real mobile device remain unverified.

## Failure ledger

| Symptom and owner | Expected | Observed and next diagnostic |
|---|---|---|
| Apparent 404 · route smoke | Room and fragment survive hydration | The serialized fallback was misleading. Check the HTTP status, rendered editor and visible error text in `test-studio-route-smoke.mjs`. |
| Hidden pairing · Code workspace and pairing panel | One explicit grant, no automatic access | Local action is visible. The current public build fails `--require-guided`. Recheck after publishing the reviewed changes. |
| Origin refusal · pairing HTTP handlers | Only the intended browser origin passes | Both allowlist comparisons passed. Check the exact scheme, hostname and port before retrying. No wildcard or client-supplied allowlist. |
| Wrong draft or stale apply · editor bridge and MCP | Same visible text, SHA-256, room, document and revision | Modified approval rejected. Typing returned `revision_conflict`. Re-read and preview a new diff. Undo restored the exact prior text. |
| Late commands · broker and panel | One execution per request, bounded failure | One-use code lasts 2 minutes, session up to 20 minutes, editor commands up to 10 seconds. A stalled start loses authorization after 5 seconds. Check the receipt and re-read state before retrying. |
| Locked or flat playback · Code and socket | First remote Run stays idle until a local gesture | Cold Run returned `user_action_required`. Both unlocked runs measured signal. Two Stops left the editor idle. Compare the main transport, socket analysis and master RMS. |
| Provider failure · coding assistant | Bound waiting, preserve the draft, avoid repeat calls | Simulated timeout, 429 and malformed answers. The server shares 12 seconds across generation and repair. The client cancels at 16 seconds and ignores late replies. Supported requests offer a built-in take. Unsupported edits require a changed prompt. |
| Wrong style · genre detection and music intent | Preserve explicit genre and bass role | “Groove” no longer overrides house. “With a clear bass line” no longer clears bass. Check the event timing tests in `test_music_quality.ts`. |

## Repeat the checks

Use the running local Studio with Socket.IO and a separate broker process. The project MCP entry uses `tools/studio-mcp.ts --pairing`. In Code choose **Connect to Codex**, select the permissions you intend to grant, create a one-time code and redeem it in the local client. Each proposed edit still needs approval. The editor text, approved edits and Run/Stop permissions are separate. A room URL provides no credentials.

```powershell
npm run studio:pairing -- --origin http://127.0.0.1:3163
```

In another terminal, with the broker and Studio running, use the combined Chromium gate. It runs local smoke, paired desktop and mobile, coding recovery and the exact hosted room in order. Any failed step returns a nonzero exit code.

```powershell
$env:AETHER_QA_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node tools/test-code-studio-release.mjs
```

The following checks reproduce the supporting evidence. Use an isolated build directory while the shared worktree is active.

```powershell
$env:AETHER_DISCOVERY_TEST_URL = 'http://127.0.0.1:3163'
npm run test:studio-editor-bridge
npm run test:studio-hosted-pairing
npm run test:studio-joined
node --import tsx --test test_studio_pairing.ts test_studio_route_pairing_smoke.ts test_studio_discovery.ts test_coding_editor_adapter.ts test_coding_conversation.ts test_coding_assistant.ts test_agent_routing.ts test_salsa_provider.ts test_code_vibecoder_ui.ts test_plugin_studio_control.ts test_strudel_public_plugin.ts test_voice_take_editor.ts
node --import tsx test_agent_validator.ts
npm run test:music-quality
npm run lint
npm run build
node tools/test-studio-route-smoke.mjs http://127.0.0.1:3163 --browser --screenshots
node tools/test-studio-route-smoke.mjs 'https://strudelai.uset182.chatgpt.site/?room=qa-live-016-mxc6fbal#studio=code' --browser --screenshots
node --import tsx tools/test-coding-chat-browser.mjs http://127.0.0.1:3163 scratch/code-control/audio
python .agents/skills/audio-listening/scripts/look_at_audio.py scratch/code-control/audio/warm-house.wav --outdir scratch/code-control/audio/analysis
```

Passing counts were 17 editor, 68 hosted pairing, 42 joined, 96 additional focused checks and 64 validator cases. PGlite's existing two-process test is skipped because the in-process WASM store cannot be shared across processes. Music quality and production build passed. Lint passed with six warnings. The lint fixes exclude generated vendor bundles, reset the voice worker controls on deactivation and rename a test-local variable in the Sites harness. The browser coding suite uses the real API handler with a simulated OpenRouter transport.

During the earlier investigation a browser test opened the supplied room in Edge and pressed Play and Run mix. A later check found no active StrudelAI tab in that window. All automated acceptance sessions used disposable contexts and closed after testing.

## Remaining release gate

Publish only a reviewed version. The working tree includes unrelated work from other contributors. After publication, rerun the combined gate against the exact hosted URL. Full hosted editor execution remains outside this release.
