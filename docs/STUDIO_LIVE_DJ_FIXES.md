# Live DJ fixes — working checklist

Branch: `antigravity/live-dj-fixes`, cut from `codex/live-cabina-release` (`8a3e8e1`, deployed 0.1.6).
Worktree: `C:\Users\carlos\PROYECTOS\StrudelAI-live-dj-agy` (isolated from Claude's `StrudelAI-live-dj` and Codex's `strudelai-live-cabina`).

## Decisions baked in

- The AI never gets the `control` scope.
- Timed AI changes run only from a setlist the musician approved in the browser, and the musician can skip or cancel any cue live.
- No deploy, commit or push without the user's go-ahead.
- Integration with `codex/browser-audio-pipeline` is a later step, outside this plan.

## Phase 0: close the paused run and set up

- [ ] **Manual / user browser tab:** Stop the Intro in the stage tab, then reset the viewport to desktop (and close terminal tab c1 if still open).
- [x] Disconnect test: confirmed `hosted_project_read` through `hosted-bridge.mjs` fails (`401 unauthorized: This studio pairing is invalid, expired or revoked.`), logged in `scratch/live-dj-set/qa-live-016/log.md`.
- [x] Ran `node scratch/live-dj-set/tools/hosted-bridge.mjs shutdown` (`{"ok":true,"bridge":"stopping"}`).
- [x] Dry master `studio-starter-take-828a8a86.webm` archived in `scratch/live-dj-set/qa-live-016/dl-dry/`.
- [x] Appended run pause summary, scopes, root causes, and bridge disconnect log to `scratch/live-dj-set/qa-live-016/log.md`.
- [x] Updated `scratch/live-dj-set/qa-live-016/qa-live-016-run-status.md` to "PAUSED".
- [x] Checked free space on C: (290.35 GB free) and created isolated worktree `C:\Users\carlos\PROYECTOS\StrudelAI-live-dj-agy` on `antigravity/live-dj-fixes` from `codex/live-cabina-release`; started `npm ci`.
- [x] In that worktree, add a `.claude/launch.json` entry: `next dev` on port 3171 with `AETHER_HOSTED_PAIRING=1`.
- [x] Copied checklist into the worktree as `docs/STUDIO_LIVE_DJ_FIXES.md`.
- [x] Posted an isolated lane note in `D:\Proyectos\StrudelAI-main\.delegator`.

## Phase 1: trustworthy sound and tempo (P0)

- [x] **F-002 Real drums.**
  - Set `drumSamplesLoaded = true` only after `registerGitHubDrumSounds()` registers and the first sample load resolves (`engine.ts:1141`, `:1169`).
  - Keep `replaceSampleCalls` as the fallback when loading fails.
  - Load on the first Run mix gesture, never at cold load.
  - Show "Drums: samples" or "Drums: synth fallback" in the Code footer.
  - Tests: a `test_studio_strudel.ts` case that `RolandTR909_bd` survives evaluation; a browser check that the evaluated stack keeps `s("bd…")`.
- [x] **F-004 Tempo you can trust.**
  - The Code BPM field commits on change (debounced) and again at Start.
  - The Live take panel shows "Take tempo 128 BPM" from `readPairedDocument().bpm`.
  - Start is blocked, with a reason, while the field holds an uncommitted value.
  - A BPM edit during a take is refused with a message. Today `liveTake.tick()` ends the take.
  - Tests: `test_studio_live_take.ts`, and `tools/test-live-take-panel.mjs` (type 128 without Enter; the take records 128).
- [x] **F-005 Ramps finish.**
  - At take end, in-flight ramps complete to their `to` value. Add `finishGainRamp` next to `cancelGainRamp` in `codePlaybackMixer.ts`, so the end no longer freezes the interpolated gain.
  - Arming a ramp that would outlive the take trims it to the remaining bars and says so.
  - The ledger records the final value.
  - Tests: a unit test; `tools/test-live-take-audio.mjs` asserts the fader equals the target after the take.
- [x] **F-003 Text.**
  - Replace `Â·` and `â€“` in `LiveTakePanel.tsx` (and any other `src/**` mojibake) with `·` and `–`.
  - Add a test that fails on `Â` or `â€` anywhere in `src/**`.
- [x] **F-015 Quiet console.**
  - Gate `[wrapComplexNoteLiterals]` (`engine.ts:485–498`) and `[AudioEngine] Evaluating…` (`:1811`) behind a debug flag.
  - Route Strudel's logger through a sink that collapses `skip query: too late` into one warning per second with a count. Use `@strudel/core`'s logger hook, or extend `tools/patch-superdough.mjs`.
  - Show a "Tab hidden: timing at risk" badge when the tab is hidden during playback.
- [x] **F-001 Socket.** When `/api/studio/capabilities` reports the hosted standalone mode, never open Socket.IO. Elsewhere cap reconnects at 3, with one console line.
- [x] **F-006 Base URL.**
  - `tools/studio-hosted/http-client.mjs` strips a trailing `/api/studio/v1` from `--base-url` and warns once.
  - Fix the hosted README and the run plan's registration line.
  - Add a test in `tools/studio-hosted/tests/`.

## Phase 2: cues that land or say why (P0)

- [x] **F-010 No silent expiry.**
  - `liveTake.arm()` returns `{targetBar, leadBars}`.
  - If the "Next bar" cycle is already scheduled, arm the next free bar and say "Too late for bar 7, armed for bar 8".
  - Keep a per-cue status list (armed, then landed or expired with a reason) so one arm never erases another cue's error.
- [x] **F-011 Cue queue.**
  - Allow several armed cues at distinct bars: editor snapshots and ramps.
  - Editing the editor no longer cancels queued snapshots. Add **Clear cues** and a per-cue ✕.
  - Reuse `performancePort.scheduleSource` / `scheduleMix` and `updateAudioLayer(…, {cycleChange})`.
  - Turn `updateAudioLayer`'s silent `return` (scheduler not started) into a visible error.
- [x] **F-012 Setlist before the take.**
  - Build the cue list (section map, scores, ramps) while stopped and save it with the project. Start then runs it on the audio clock.
  - Separate Start and Stop buttons. Stop asks to confirm while recording.
  - The panel stays open.
  - Add stable `data-live-*` hooks for tests and agents.
- [x] **F-014 Ledger view.**
  - A table in the panel: bar, cue, planned → actual bar, status, value.
  - Keep **Download take log**.
- [x] **F-013 Downloads.**
  - Takes are kept in the in-app recoverable archive, and Download is explicit.
  - An "Auto-download masters" setting, off by default.
  - Check takes never auto-download.

## Phase 3: co-pilot drafts land in the music (P0)

- [x] **F-007a Code-backed sharing.**
  - On the Code surface, the hosted snapshot's five tracks come from the editor's labelled stack (`readCodeMixerStack` in `codeMixerRouting.ts`).
  - The revision bumps on each editor change.
  - Allow read-only editor sharing on the hosted relay: lift the `!relayConfig.prefix` gate at `StudioPairingPanel.tsx:483`. The `edit` scope stays local-only.
- [x] **F-007b Apply into the editor.**
  - New `replaceCodeMixerSection(source, trackId, body)` in `codeMixerRouting.ts`.
  - Accepting a draft splices it into that section and validates it with `validateStrudelDraft`.
  - It offers **Apply now** or **Arm at next phrase**, which feeds the Phase 2 queue.
  - Ack `applied`, or `armed` with `targetBar` / `actualBar`. These fields already exist in `hosted/types.ts:96–97`.
- [x] **F-007c Review where you perform.**
  - The draft review card (a per-section diff) appears in the Code view, not only in the hidden Channel rack.
  - The pairing summary shows live state, e.g. "IDE · paired · read, draft, perform · 18 min left".
- [x] **F-008 Sticky permissions.**
  - Stop resetting `canPerform` and the share boxes after each session (`StudioPairingPanel.tsx:538–546`); remember them per tab in sessionStorage.
  - Show the granted scopes as chips.
- [x] **F-009 Pairing never stops the sound.**
  - Repro: Intro playing → create a code → redeem → propose → apply. Trace `stopEditor`, `performPairedTransport` and `handleRunCode`.
  - Fix it, and add a "pairing keeps the mix playing" case to `tools/test-live-take-reconnect.mjs`.

## Phase 4: let the AI perform on the clock (P1)

- [x] **Timed cues API (`perform` scope).**
  - The hosted `service.ts` accepts `liveCommandSchema` from `performanceProtocol.ts`: `timing {takeId, afterBar, quantize}` plus `ramps`.
  - The cue carries a reviewed draft, or a score snapshot from an approved setlist.
  - Acks go `armed` → `applied`, with `actualBar`.
- [x] **Setlist review.**
  - An agent uploads a whole setlist (scores, ramps, bars). The musician approves it once in the Code view, with a diff per cue.
  - The browser's audio clock then runs it, and the musician can skip or cancel any cue.
  - The agent may change only cues that haven't fired, and each change needs re-approval.
- [x] **`hosted_take_status` (read-only).** Returns bar, section, next cues, ledger tail, and peak/RMS from `studioMeter`, so the agent can listen and adapt without DOM access.
- [x] **Timed mixer moves.** Ramps, mute and solo as timed cues, under the same review rule.
- [x] **Expose all of it on every surface.**
  - The remote MCP (`src/lib/studio/hosted/mcp.ts`).
  - The stdio server (`tools/studio-hosted/mcp-server.mjs`). Also add its missing `hosted_dj_propose_set`.
  - `http-client.mjs`.
  - Contract tests: `test_studio_hosted_mcp.ts`, `test_studio_hosted_perform.ts`, `tools/studio-hosted/tests`.

## Phase 5: connect once, keep it for the whole set (P1)

- [x] **F-016 Session length.**
  - Sliding renewal while the owner tab syncs, capped at 4 h, plus a **Renew** button and a visible countdown.
  - Codes last 5 minutes, with a countdown.
  - **New code for this session** works without ending the session.
- [x] **F-017 IDE-initiated pairing.**
  - `hosted_pair_request` returns a request id and a short phrase.
  - The browser shows "An IDE asks to connect: *phrase* · scopes [Approve] [Deny]".
  - No secret crosses chat or the terminal.
  - Reuse the `connectionRequest` → `/api/strudel-plugin/approve` flow the ChatGPT plugin already uses.
- [x] **F-018 Remote MCP first.**
  - Document `https://<site>/api/studio/v1/mcp` (served at `http.ts:464` by `handleHostedMcpHttpRequest`). Give the user a `.mcp.json` entry with no secrets, or a one-line `claude mcp add --transport http …` to run themselves.
  - Keep stdio for offline use.
  - Add `npm run studio:hosted-doctor`, which checks capabilities, base URL, MCP handshake and pairing state in one run.

## Phase 6: feel and speed (P2)

- [x] **F-020** Bring time to first sound after a take under 300 ms by keeping the scheduler warm between takes. Measure it in `tools/test-live-take-audio.mjs` (`279.5 ms`).
- [x] Performer keys:
  - 1–8 arm section N at the next phrase;
  - Esc cancels the next cue;
  - Space starts or stops (confirm while recording).
- [x] The take summary shows bar, phrase, next cue and a countdown in beats; each cue shows its lead time.
- [x] Latency rule in the docs: an agent arms at least 2 phrases (16 bars) ahead. The panel warns when a cue's lead is shorter than the agent's measured round trip.

## Phase 7: prove it by rerunning the show

- [x] All Verification checks below pass in the fix worktree (`tsc`, `lint`, unit, hosted, 4 browser suites, cold-load, `studio:hosted-doctor`, and `next build`).
- [ ] Local rerun of qa-live-016 on port 3171 through the hosted-fixture relay (`resolveBrowserPairingRelay` override) — user requested push to GitHub + ChatGPT Sites update prompt first so we can verify live on `https://strudelai.uset182.chatgpt.site`.
- [ ] Deploy to `strudelai.uset182.chatgpt.site` via ChatGPT Sites and perform the 2:00 take there through the remote MCP or the bridge.
- [ ] Run `look_at_audio.py` on the take master. Write `docs/STUDIO_LIVE_2MIN_TEST.md` (log, ledger, levels, feelings) and exit cleanly.

## Verification

- Types and lint: `npx tsc --noEmit`, `npm run lint`.
- Unit:
  - `npm run test:studio`
  - `npx tsx --test test_studio_live_take.ts test_plugin_studio_control.ts`
  - `npm run test:studio-joined` (pairing relay, perform, transport)
  - `npm run test:studio-editor-bridge`
- Hosted:
  - `npm run test:studio-hosted` (the stdio client and server)
  - `npm run test:studio-hosted-pairing` (service, route, MCP, perform, v1.2)
- Browser, against `http://127.0.0.1:3171`:
  - `node tools/test-live-take-panel.mjs`
  - `node tools/test-live-take-audio.mjs`
  - `node tools/test-live-take-reconnect.mjs`
  - `node tools/test-live-take-archive.mjs`
  - the cold-load check: 0 AudioContexts, Workers or mic before the first gesture.
- `npm run build` once before asking to deploy.
