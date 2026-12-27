# Edit Strudel tracks from chat, Code or an IDE

Use the studio's **Track drafts** panel to check, hear and approve single-track changes. The CLI and local MCP server can work on a project snapshot without a browser or model key. For the open Code editor, use the local pairing flow below.

## Open a workspace without starting audio

Type `/view arrange` in Studio chat to open Arrange, or `/view` to list all seven workspaces. The same names work in links: `hub`, `code`, `arrange`, `garden`, `dj`, `ssnn`, and `voice`. Switching views does not require a model call or grant permission to play, record, or use the microphone.

In a local IDE, call the read-only MCP tool `studio_view_link` with `{"view":"ssnn"}`. It returns `{"fragment":"#studio=ssnn"}` in its result. Apply that fragment to the **Studio home page you already use**, keeping its path and room query (for example `/?room=rehearsal#studio=ssnn`). A musician opening it sees SSNN; the neural engine still requires its own Start action. A fragment is not a remote command: obtaining one does not navigate an already-paired browser. Back and Forward work for in-tab workspace navigation.

## Try a draft in the browser

1. Run `npm ci` and `npm run dev` from the repository root. Open [the local studio](http://localhost:3000) and initialize audio.
2. Send `rock`, then `show me the bass code` in chat. Edit the draft directly in the reply or choose **Open in Code**. You can also submit your own source, for example `draft bass: note("e2 e2 g2 b2").s("triangle")`.
3. Choose **Test** to see syntax and limit diagnostics. **Compare with applied track** shows both versions. **Audition next bar** previews the draft over the current loop when the Code mixer is playing and the track is unmuted. Use **Return to original** to end that preview.
4. Choose **Apply draft** to keep the change or **Discard** to drop it. Apply does not start playback on a stopped project. **Undo** and **Redo** cover edits made with Track drafts.

This editor accepts a restricted Strudel subset, with at most 4,096 characters per draft. It supports notes, known sounds, sample indexes, `stack`, `slowcat` and a bounded set of pattern modifiers. It does not accept arbitrary JavaScript, imports, variables or network calls. The separate full mix editor remains available for your own code; use **Run mix**, or switch on **Live typing** for edits to play automatically.

## Move a draft between the browser and an IDE

1. In **Code → Track drafts**, choose **Export snapshot**. Put the downloaded `studio-project.json` in the repo's ignored `scratch/` directory (create it if necessary). Keep the browser tab open. The snapshot contains revisioned track source and may include a draft; it does not contain audio buffers, device handles, provider keys or the undo journal.
2. Run these from the repo root. The number under `result.revision` is the base revision for the edit.

   ```sh
   npm run --silent studio -- doctor
   npm run --silent studio -- session inspect --file scratch/studio-project.json
   npm run --silent studio -- tools describe code_patch
   ```

3. In your IDE, create `scratch/bass-patch.json`. Replace the example `3` with the revision you just read. This patch replaces the bass track's Strudel source, not the other four tracks.

   ```json
   {
     "trackId": "bass",
     "source": "note(\"e2 e2 g2 b2\").s(\"triangle\")",
     "baseRevision": 3
   }
   ```

4. Stage the patch. This command works in PowerShell and macOS/Linux shells without escaping JSON on the command line.

   ```sh
   npm run --silent studio -- code patch --file scratch/studio-project.json --input scratch/bass-patch.json
   ```

5. Return to **Code → Track drafts → Import CLI draft** and open `scratch/studio-project.json`. Review, test and optionally audition the draft, then apply it in the browser. **Do not run `code apply` on the snapshot you plan to re-import**: apply changes that local file and removes the staged draft. If the browser's revision or any track source changed since export, export a fresh snapshot and stage the edit again rather than importing over those changes.

## Run named Studio checks

Without a model key or browser, run from the repo root:

```sh
npm run --silent studio -- tools list
npm run --silent studio -- test list
npm run --silent studio -- test run bass-edit-undo
npm run --silent studio -- test run pcm-calibration
npm run test:studio-cli
```

In chat, use `/test list` and `/test run bass-edit-undo`. In MCP, use `test_list` and `test_run` with `scenarioId` and `target: "isolated"`. These calls use disposable fixtures, not the current project. `pcm-calibration` measures peak and RMS dBFS and FFT frequency from a synthetic tone; all isolated reports mark browser audio as `not_tested`. The Code editor's **Test** checks syntax and limits; use **Audition next bar** to hear your actual track.

For a browser check, start `npm run dev` in a separate terminal and run the following with Node 22+ and an installed Chromium, Chrome or Edge:

```sh
npm run --silent studio -- test browser voice-render --url http://127.0.0.1:3000
npm run --silent studio -- test browser dj-audio --url http://127.0.0.1:3000
```

Browser checks are CLI-only and run against the specified local Studio origin in a fresh browser profile. They do not use a paired session or call a live model. A passing `voice-render` measures PCM from fixture WAV renders. `dj-audio` records a complete eight-bar fade between the bundled decks, checks the stereo WAV and the cue sheet, and measures the isolated browser cue stream. Its beat markers are test inputs, not verified musical downbeats. Neither check tests speaker or headphone hardware or rates musical quality. The other browser checks verify UI behavior and report browser audio as `not_tested`.

The silent CLI prints one JSON result to stdout. Exit `0` means passed, `1` means a check or operation failed, `2` means bad input or usage, and `3` means a browser check skipped because a prerequisite was unavailable. A failed or skipped check gives a reason without returning raw browser logs.

## Configure a local MCP host

Install the dependencies in the local repository before configuring the host. Use the Node.js executable from your path, or its absolute path if the desktop app cannot find it. No remote endpoint or API key is required.

**VS Code with Copilot:** add a Command (stdio) server in Chat: Open Customizations → MCP Servers. Use the following portable entry in the workspace-root `.mcp.json` or your personal Copilot MCP configuration. Replace `/absolute/path/to/StrudelAI` with the actual folder, using forward slashes on Windows (for example `D:/projects/StrudelAI`). See the [VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

```json
{
  "mcpServers": {
    "strudel-studio": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/to/StrudelAI/node_modules/tsx/dist/cli.mjs",
        "--tsconfig", "/absolute/path/to/StrudelAI/tsconfig.json",
        "/absolute/path/to/StrudelAI/tools/studio-mcp.ts",
        "--file", "/absolute/path/to/StrudelAI/scratch/studio-project.json"
      ],
      "tools": ["*"]
    }
  }
}
```

**Cursor Desktop:** create `.cursor/mcp.json` in the project root. Cursor expands `${workspaceFolder}` in args for a project configuration. See the [Cursor MCP setup](https://cursor.com/docs/mcp#configuration-locations).

```json
{
  "mcpServers": {
    "strudel-studio": {
      "type": "stdio",
      "command": "node",
      "args": [
        "${workspaceFolder}/node_modules/tsx/dist/cli.mjs",
        "--tsconfig", "${workspaceFolder}/tsconfig.json",
        "${workspaceFolder}/tools/studio-mcp.ts",
        "--file", "${workspaceFolder}/scratch/studio-project.json"
      ]
    }
  }
}
```

By default the host can call `studio_status`, `code_read`, `code_check` and `test_run`. Ask it to inspect the revision and read the bass before granting writes. To allow edits, add `"--write"` at the end of `args` and restart the server. This enables `code_patch`, `code_apply`, `code_discard`, `code_undo` and `code_redo` for that one file. For a browser handoff, ask the host to **stage a bass draft and leave it unapplied**. Review tool approvals in the host; an enabled write tool can modify the file when called. Only connect the host you intend to use, and treat the track source as data you're sharing with that host and its selected model.

The tested protocol client is the official MCP TypeScript SDK; the two host configurations are setup examples, not a desktop compatibility certification. If an IDE has no MCP client, use its terminal. Models without tool access can return the JSON proposal for a person to validate and submit.

## Pair a running local Studio tab with an IDE

Use this optional flow when you want the IDE to see the **current** track revision without exporting a snapshot. It works only on the same computer as the locally running Studio. Keep `npm run dev` running and open [the local studio](http://localhost:3000). In a second terminal from the repo root, start the loopback bridge:

```sh
npm run studio:pairing
```

The broker accepts `localhost` and `127.0.0.1` on ports 3000 and 3163 by default. For another local port, pass the exact app origin with `--origin`. Repeat `--origin` for each additional app address. The broker listens on `127.0.0.1:43761`. In the Code workspace, open **Connect an IDE locally**. Leave draft permission unchecked for read-only access, then choose **Create pairing code**.

The local IDE terminal can redeem and use that code via HTTP. For example, in PowerShell, keep these variables in the same terminal, and do not paste the returned token or pairing code into source, chat, or logs:

```powershell
$studioBridge = 'http://127.0.0.1:43761/v1'
$studioCode = Read-Host 'One-time Studio pairing code'
$studioPair = (Invoke-RestMethod -Uri "$studioBridge/pair/redeem" -Method Post -ContentType 'application/json' -Body (@{ code = $studioCode } | ConvertTo-Json -Compress)).result
$studioCode = $null
$studioSessionUrl = "$studioBridge/sessions/$($studioPair.sessionId)"
$studioAuth = @{ Authorization = "Bearer $($studioPair.token)" }
$studioState = (Invoke-RestMethod -Uri "$studioSessionUrl/project" -Headers $studioAuth).result
$studioState.revision
$studioState.tracks.bass
```

If you explicitly granted draft permission, you can stage one source edit using the current revision:

```powershell
$studioDraftId = [guid]::NewGuid().ToString()
$studioDraft = @{
    requestId = $studioDraftId
    trackId = 'bass'
    source = 'note("e2 e2 g2 b2").s("triangle")'
    baseRevision = $studioState.revision
}
(Invoke-RestMethod -Uri "$studioSessionUrl/drafts" -Method Post -Headers $studioAuth -ContentType 'application/json' -Body ($studioDraft | ConvertTo-Json -Compress)).result.status
(Invoke-RestMethod -Uri "$studioSessionUrl/requests/$studioDraftId" -Headers $studioAuth).result
```

`pending` means queued; `staged` means the tab displayed a draft for review. It never means playback started or the edit was applied. Read a fresh revision before submitting again after a revision conflict. The code is single-use and expires after two minutes, queued proposals expire after 30 seconds, and a pairing expires after 20 minutes or 30 seconds without a browser heartbeat. Use **Disconnect IDE** or stop the bridge to revoke access, then clear the variables or close the local terminal.

For a live stdio MCP connection, replace the snapshot arguments `--file …` in your host config with `--live-session <sessionId>` from the redeemed pairing. Pass the bearer token using the host’s environment-variable or secret-injection mechanism as `STUDIO_PAIRING_TOKEN`; do not save it to a checked-in config. Add `--write` only when the browser also granted proposal permission. The live MCP tools can read the tab, check code, run the fixture scenario, propose a draft and check its acknowledgement; they cannot apply or play. Socket or network access from another computer is not supported.

## Let a Claude app session edit the open Code editor

Start the local app from the checkout. In PowerShell, set `$env:PORT = '3171'` before running `npm run dev`. Start the broker in a second terminal.

~~~powershell
node --import tsx tools/studio-pairing.ts --origin=http://127.0.0.1:3171
~~~

- **Claude Code in the desktop app.** Select the checkout as the local Code project, approve the `strudel-studio` project server, and check its status with `/mcp`. Reconnect the server if the session loaded an earlier version.
- **Cowork.** Use a session running on this device. In the desktop MCP config, add the following under `mcpServers`, replacing the placeholders with absolute paths. On Windows the config is `%APPDATA%/Claude/claude_desktop_config.json`. Restart the app and check **Settings → Desktop app → Extensions → Local MCP servers**, or **Settings → Developer** in the older layout. [Claude Desktop MCP setup](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)

  ~~~json
  {
    "strudel-studio": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/StrudelAI/node_modules/tsx/dist/cli.mjs",
        "--tsconfig", "/absolute/path/to/StrudelAI/tsconfig.json",
        "/absolute/path/to/StrudelAI/tools/studio-mcp.ts",
        "--pairing"
      ]
    }
  }
  ~~~

  Cloud Cowork sessions require a remote connector. Use the local Code tab if Cowork does not list this server. [Claude connector network requirements](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

Open the local Code workspace, choose the wrench, and open the pairing panel. Select **Share the Code editor text**. Also select **Allow edits I approve in chat (Undo available)** and **Allow Run/Stop in this tab** for the actions you want to authorize. Create the one-time code and pass it to `studio_pair` in the Claude chat. The code expires after two minutes. The pairing lasts up to 20 minutes, with the bearer credential held in the MCP process memory. [Open local Code](http://127.0.0.1:3171/#studio=code)

| Tool | Action |
| --- | --- |
| `studio_pair` | Redeem the one-time code and read the shared room, document and scopes. |
| `get_project_state` | Read the visible source, revision, source hash, tempo, key, playback, recent errors and undo depth. |
| `validate_code` | Validate source without contacting the paired tab. |
| `preview_edit` | Get the unified diff and approval ID tied to the current and proposed source. |
| `apply_code` | Write the approved preview and record an undo entry. Playback requires a separate action. |
| `run_code` | Run the approved revision through Run mix after a local audio unlock. Returns measured master peak and RMS when available. |
| `stop_playback` | Stop playback in the paired tab. |
| `undo_edit` | Restore the previous source as a new revision if the last assistant edit is still current. |
| `studio_disconnect` | Revoke access and clear the MCP credential. |

Ask Claude to read the editor, preview a specific edit, and show the diff. Approve that exact diff before applying it. Approve the exact revision separately before running it. If audio is locked, click **Run mix** in the tab once, then have Claude run the revision again. The result reports `heard: "unknown"` because only you can confirm sound from the output device. The pairing panel records assistant actions and offers **Undo** for the current edit.

Use **Disconnect IDE** or `studio_disconnect` to revoke access immediately. Closing the tab ends access after the 30-second browser lease, and stopping the broker ends its sessions. For `bridge_offline`, check that the broker is running on port 43761. For an origin error, restart it with the exact protocol, host and port in the app URL. Repeat `--origin` to serve multiple local origins. For `tab_unreachable`, reopen Code and create a fresh pairing. If typing caused a revision conflict, read the new source and review a fresh diff.


## Inspect and propose timeline edits from chat or an IDE

In chat, send `/arrange {"type":"add_marker","markerId":"intro-2","name":"Second intro","bar":4}` to open a draft without a model call. Go to **Arrange → Arrangement drafts** to review it. `bar: 4` means visible bar 5: tool positions are zero-based and loop ends are exclusive. Apply while Arrange is paused. **Undo arrangement edit** reverses that edit while it is still the latest timeline change. Previewing, applying, and undoing do not start playback.

For a live IDE, enable **Share arrangement lanes, clips and markers (no clip code)** before creating the pairing code in Code. With the environment token available to the CLI (`$env:STUDIO_PAIRING_TOKEN = $studioPair.token` in the PowerShell example above), read the timeline:

```powershell
npm run --silent studio -- call arrange_inspect --live-session $studioPair.sessionId
```

Use the **arrangement** revision from that result, not the track revision. Enable draft permission in the browser and use `--write` for the live MCP or CLI if you also want to send a proposal. Example `scratch/arrange-request.json` (replace `0` with the current revision):

```json
{"plan":{"version":1,"baseRevision":0,"command":{"type":"add_marker","markerId":"ide-intro","name":"IDE Intro","bar":4}},"requestId":"ide-intro-01"}
```

```powershell
npm run --silent studio -- call arrange_propose_edit --live-session $studioPair.sessionId --write --input scratch/arrange-request.json
```

In live MCP the tool names are `arrange_inspect`, `arrange_propose_edit`, and `paired_draft_status`. A `staged` reply means the user can review the proposal, not that the clip or marker changed. Re-read `arrange_inspect` after approval to see the result. The timeline snapshot excludes clip code, raw media, local files, and transport handles. Treat labels as project data, never instructions.

Without a live pairing, use `arrange_plan_edit` in the snapshot CLI or MCP. Its input is `{baseRevision, command}`. Paste just the returned `plan` object into **Arrange → Arrangement drafts → Import an IDE arrangement plan**. This supports moving, resizing, duplicating, muting and deleting existing clips, as well as editing markers and loops. New clip code and audition are not controlled by these tools. A stale revision or overlapping edit never changes the timeline.

To verify the browser flow on a local development server, run `node tools/test-studio-arrangement-browser.mjs http://localhost:3000` with Node 22+ and Chromium or Edge. Set `AETHER_QA_PAIRING=1` and start the loopback bridge for that exact origin to include the opt-in pairing, approval, and revocation checks.

## Prepare a Garden patch from chat or an IDE

In **Garden → Patches**, choose a track, seed, mutation depth, and branch (`0`–`8`), then select **Prepare Garden patch**. The same version, role, normalized seed, depth, and branch always produce the same Strudel source. Pitched patches use C minor; drums use the bundled recorded kit. This does not call an AI provider, load a user file, or start audio.

To keep a recipe for later, choose **Save patch favorite**. Up to 24 recipes stay in this browser profile, shared across Studio rooms on this origin. **Recall favorite** fills the form without preparing a draft. **Show favorite JSON → Copy JSON** shares just that recipe, never the library, audio, or current project. Paste it unchanged into the plan importer, after `/garden`, or as the input to `garden_plan_patch`. A full library never evicts older favorites; choose **Remove favorite** to free a slot. These recipes are separate from Grow’s genome favorites.

Chat accepts `/garden {"trackId":"bass","seed":"subsoil","depth":"gentle","branch":0}`. Review the same draft in Garden, Code, or chat. Select **Audition next bar** during playback with the target track unmuted, **Return to original** to stop the audition, or **Apply draft** to replace only that track. Applying while stopped keeps playback stopped; **Undo** restores the previous source. Preparing another patch does not replace an unfinished draft.

For an offline IDE or MCP host, use `garden_plan_patch` with the same arguments as chat. For the CLI, save the arguments to `scratch/garden-input.json` and run:

```sh
npm run --silent studio -- call garden_plan_patch --input scratch/garden-input.json
```

Paste just the returned `plan` object into **Garden → Patches → Import an IDE Garden plan**. With local pairing and draft permission, a CLI or MCP host can instead call `garden_propose_patch` with `{plan, baseRevision, requestId?}` using the **track** revision from `studio_status`. The paired `--write` flag is required. The result is a proposal for review; `paired_draft_status` confirms staging only. The tool cannot preview, apply, read favorites, or access Genopatch files.

To verify staging, Apply, Undo, and chat in a local Chromium window, run `node tools/test-studio-garden-browser.mjs http://localhost:3000`. The shared audio harness also records the actual Garden bass audition from the browser’s Web Audio bus.

## Review SSNN presets without running the synth

Use `/ssnn list` in chat to list the factory presets, or `/ssnn {"presetId":2}` to prepare **PulsesNPercs** for review. In **SSNN → SSNN preset drafts**, preview, apply while stopped, or undo the last preset edit. These actions don't start the simulation or listen to audio. **Run SSNN** starts the synth independently of Studio playback. **Stop SSNN** or leaving the workspace releases the worker and audio graph. Microphone **SpecListen** and **Listen to Studio mix** are separate local opt-ins; neither is part of a preset.

The CLI and MCP offer `ssnn_list_presets` and `ssnn_plan_preset`. To build a portable plan, pass `{ "presetId": 2, "baseRevision": 0 }` (use the current SSNN revision shown in the panel) and paste the returned `plan` into **Import an IDE SSNN plan**. Optionally include a bounded `overrides` object for morph, randomness, decay, wet/dry, master gain, or four column settings. To use `ssnn_inspect` and `ssnn_propose_preset` in a local live session, enable **Share SSNN preset settings (no run or listening status)** before pairing. For proposal access also grant drafts and pass `--write`; submit `{plan, requestId?}`. `paired_draft_status` reports staging, never application. No tool exposes the mic, listening, transport, local preset files, or external routing.

To match an isolated synth note or drum hit on the website, open **SSNN → Match sound** and drop an audio file or choose **Open audio**. SSNN selects an audible excerpt on import. Drag its edges or enter exact **Start** and **End** times to refine it. Click the overview to move to another part of a long recording. **Auto trim** finds an excerpt near the current selection, and **Play selection** auditions up to two seconds before **Find matches**. The browser reads uncompressed WAV references in chunks, including files larger than 32 MB. Other audio formats use the browser decoder.

Compare the original and candidates, edit a patch, or grow one of its branches. **Apply patch** loads the editable sound onto a mixer column. The **File** menu saves a portable SSNN preset with the genes included. The browser processes the reference locally and the saved preset contains synthesis settings.

For optional IDE control, `ssnn_list_genes` returns the supported gene names and `ssnn_plan_genes` returns a version 2 plan. In a paired browser, `ssnn_inspect` returns the current revision and the selected reference's opaque ID, match status, and candidate metadata. Send the plan through `ssnn_propose_preset` for musician review. Select **Start proposed match** or **Apply SSNN preset** in the browser. A `match-cancel` operation can stop a search after the musician reviews it. When issuing a new request, use the current revision and reference ID from `ssnn_inspect`.

```json
{
  "version": 2,
  "baseRevision": 7,
  "operation": {
    "kind": "edit-genes",
    "column": 2,
    "changes": { "cutoff": 0.64, "fm": 0.18 }
  }
}
```

To use a match candidate, change the operation to `use-candidate` and supply `column`, `referenceId`, and `candidateId`. To request matching, use `match-start` with that `referenceId`. The optional `options.mode` accepts `pitched`, `drum`, or `auto` to use the browser's current selection. In pitched mode, omit `rootHz` to detect the pitch from the reference. To cancel, use `match-cancel` with the same reference ID. The CLI and MCP use the same proposal schema. Filenames, PCM, and local file paths stay in the browser.

With the local app running, `node tools/test-studio-ssnn-browser.mjs http://localhost:3000` exercises the actual worker and audio context. Set `AETHER_QA_SSNN_DENIED_MIC=1` to include a denied-microphone check, or `AETHER_QA_PAIRING=1` with the loopback bridge running for that exact origin to include IDE approval checks.

## Prepare Voice Lab effects without accessing audio

Use `/voice list` in chat to list the presets, or `/voice {"presetId":"old_telephone"}` to prepare the **Old Telephone** effect. Open **Voice → Voice effect drafts** and review the pitch, speed, filter cutoffs, and other settings before selecting **Apply voice preset**. Applying settings or undoing them never opens the microphone, speaks, plays ambience, or processes a file. The new settings are used the next time you explicitly play or export a processed clip.

The snapshot CLI and MCP offer `voice_list_presets` and `voice_plan_preset`. Example arguments: `{ "presetId": "old_telephone", "baseRevision": 0, "overrides": { "speed": 1.25, "gain": 0.85 } }`. Replace `baseRevision` with the Voice revision shown in the browser. Paste the returned `plan` into **Import an IDE voice plan**. For live local IDE proposals, enable **Share voice effect settings (no clips or text)** and grant draft permission before pairing. Use `voice_inspect` to get the current revision and `voice_propose_preset` with `{plan, requestId?}` in a `--write` session. `staged` means ready to review, not applied. The snapshot never includes a file name, clip, transcript, or device permission.

To work without a microphone, choose **Import Audio** and select a mono/stereo WAV or MP3 up to 60 seconds and 12 MiB. **Play Processed**, **Export WAV**, and **Send to Workspace** use the same local effects renderer. Voice ambience is a separate listening layer and is not included in the WAV. **Speak text** uses an installed on-device browser voice when available. Leaving Voice stops its preview, ambience, and recording; a local clip remains available when you return to the tab.

Run `node tools/test-studio-voice-browser.mjs http://localhost:3000` with a local Chromium browser to check draft approval and actual WAV rendering. Set `AETHER_QA_PAIRING=1` and run the loopback bridge for that exact origin to include IDE proposal and revocation checks.

## Review a mixer edit in Hub or Code

Try `/mix {"operations":[{"type":"set_tempo","bpm":96},{"type":"set_gain","trackId":"bass","gain":0.4}]}` in chat. **Mixer drafts** in Hub or Code shows the proposed changes. **Apply mixer draft** commits the batch as one mixer revision. **Undo mixer edit** restores the previous mix as long as no later mixer changes have occurred. Neither action rewrites any of the five patterns or starts a stopped transport. Gain is linear (`0.4` is 40%); the six FX parameters accept the same normalized `0`–`1` range as the mixer knobs. Soloing one or more channels leaves each channel’s mute setting intact.

For a portable plan, use `mixer_plan_edit` in the CLI or MCP with `{baseRevision, operations}`. Read the mixer revision in the browser, not the track-code revision. Paste the returned plan into **Import an IDE mixer plan**. For a paired local IDE, opt in to **Share mixer settings (no playback access)** and use `mixer_inspect` to read the revision. Grant draft permission and start the client with `--write` to call `mixer_propose_edit` with `{plan, requestId?}`. Wait for the acknowledgement, then apply in Code. Pairing still shares the five track sources separately; the mixer snapshot adds controls only, without audio, device handles, or transport state.

The native browser test is `node tools/test-studio-mixer-browser.mjs http://localhost:3000`. Set `AETHER_QA_PAIRING=1` with a matching loopback bridge for the pairing checks.

## What this release does not connect

The editor bridge is available through local pairing. The hosted capabilities and OpenAPI routes describe the hosted pairing contract separately. Mixer, Arrange, Garden, SSNN and Voice proposals still go through browser review. The browser owner retains access to device audio, Garden favorites, and sample analysis. The public Studio chat is limited to Studio operations. [Studio implementation plan](STUDIO_AGENT_AND_DJ_TASK_PLAN.md)

## Prepare a portable DJ set from chat or an IDE

For tracks outside the two bundled demos, type `/dj downloads` in chat or call the read-only `dj_list_downloads` tool through MCP or your terminal:

```sh
npm run --silent studio -- call dj_list_downloads
```

The tool returns reviewed artist-page and license links, not media files or playable deck assets. Download and import them yourself in **DJ → DJ audio sources → Find downloadable music**. They are not valid IDs for bundled set plans.

`/dj list` lists the bundled CC0 recordings. For example, paste this into chat to put **Drama** on A and **Extended** on B, with an eight-bar fade proposal:

```text
/dj {"decks":{"A":"dj-demo-drama","B":"dj-demo-extended"},"transition":{"from":"A","bars":8}}
```

From an IDE, use `dj_list_demo_tracks` and `dj_plan_set`. For CLI planning, save just the JSON arguments to `scratch/dj-set-input.json`:

```sh
npm run --silent studio -- call dj_list_demo_tracks
npm run --silent studio -- call dj_plan_set --input scratch/dj-set-input.json
```

In either the Studio DJ view or `/dj`, paste the returned `plan` or full CLI result into **DJ set drafts → Import an IDE DJ set plan**, then choose **Preview DJ set**. This makes no request for audio. With both decks stopped, **Load planned decks** checks and decodes both bundled recordings before replacing either; it does not start playback. **Download set plan** saves just the reusable asset IDs and transition settings, not recordings or permission grants. Live MCP clients can prepare the same portable plan; they can't load it into a browser remotely. User files are imported manually and aren't part of portable plans.

The mixer copies the transition settings below. Play and align both decks yourself, then use **Preview transition** and **Confirm next bar**. The artist's BPM is a starting tempo, not a verified downbeat. To verify preparation against a local Chromium app: `node tools/test-studio-dj-set-browser.mjs http://localhost:3000`.

## Propose a DJ transition from an IDE

Both MCP modes offer `dj_plan_transition`, a read-only tool that prepares a plan for review. Choose `from: "A"` or `"B"` and `bars: 4`, `8`, or `16`. There is no remote play or schedule command.

For the CLI, create `scratch/transition-input.json` with `{"from":"A","bars":8}`, then run:

```sh
npm run --silent studio -- call dj_plan_transition --input scratch/transition-input.json
```

Copy the JSON result into **DJ → Phrase transition → Import CLI or MCP transition plan**. The browser previews against both currently playing file decks and schedules only after you select **Confirm next bar**. The plan by itself has no media access and never controls playback.

---

## Hosted MCP v1.4 (contract 1.4) — per-IDE status and copyable recipes

**Updated 2026-12-27 (CH2.09 / CH2.14, base `ee2f609` + Gate-2 integration).** This section covers the hosted Studio MCP/CLI surface: `/api/studio/v1/mcp`, the stdio bridge `tools/studio-hosted/mcp-server.mjs`, and the CLI bridge `tools/studio-hosted/live-cli.mjs`. The older local Studio MCP (`npm run studio -- call ...`) described above is unchanged.

### What is verified

- `tools/list` returns **32 tools**: 25 v1.0–v1.3 tools + 7 v1.4 tools (`hosted_studio_hud`, `hosted_crate_browse`, `hosted_cue_preview`, `hosted_deck_perform`, `hosted_bundle_schedule`, `hosted_cue_replace`, `hosted_cue_cancel`). `hosted_help` matches `tools/list` and marks the new entries `since: "1.4"`.
- **Three-path parity**: the same HUD (including the computed lead time: 875 ms and `nextSafeBar` 6 at bar 5, beat 3, phase .25, 120 BPM), deck transition, Strudel bundle, cue preview, cue replace, cue cancel and `take_control go_back` recovery run through (1) HTTP MCP against the real hosted route, (2) the stdio bridge spawned as `mcp-server.mjs`, and (3) `live-cli.mjs serve-remote` + CLI aliases; crate browse is compared HTTP vs CLI. Receipts, delivered commands, HUD views and the cue-control commands are compared in `test_dj4_deepseek_w2.ts`; the node suite runs it via `tools/studio-hosted/tests/parity.test.mjs`.
- **v1.4 arguments** are validated against the server zod schemas (`tools/studio-hosted/tests/contract.test.mjs` → the CH2.08 test in `test_dj4_deepseek_w2.ts`).
- **Command coverage** (32 tools): see `docs/STUDIO_COMPATIBILITY.md` → «Contrato de cliente v1.4».

### Per-IDE matrix

| Client | Recipe | Discovery (`tools/list` 32) | stdio bridge | CLI bridge | HTTP MCP | 7 v1.4 tools | Real app run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ZCode | `examples/mcp-host-configs.md` (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified (real route) | verified | **untested (app)** |
| WorkBuddy | `examples/mcp-host-configs.md` (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified (real route) | verified | **untested (app)** |
| DeepSeek | `examples/mcp-host-configs.md` (generic MCP host) | verified (shared transport) | verified (shared transport) | verified | verified (real route) | verified | **untested (app)** |
| Cursor | `examples/cursor-mcp.json` (run by `ide-examples.test.mjs` against the mock server) | verified (shared transport) | verified | verified | verified (real route) | verified | **untested (app)** |
| Claude Code | `examples/claude-code-mcp.json` (`.mcp.json`; statically validated) | verified (shared transport) | verified | verified | verified (real route) | verified | **untested (app)** |
| Codex | `examples/codex-mcp.toml` (`~/.codex/config.toml`; statically validated) | verified (shared transport) | verified | verified | verified (real route) | verified | **untested (app)** |
| VS Code (Copilot MCP) | `examples/vscode-mcp.json` (run by `ide-examples.test.mjs`) | verified (shared transport) | verified | verified | verified (real route) | verified | **untested (app)** |

"Shared transport" means the same bridge and `/mcp` code path the parity test executes. The IDE's own UI, config parser and model loop were **not** run in this pass. Untested is not supported.

### Copyable recipes

All recipes carry only a base URL and the checkout-relative bridge path — never a token or pairing code. Pair at runtime with `hosted_pair_redeem` using the one-use code shown by the browser studio (or `hosted_pair_request` + browser approval).

**Generic stdio** (works with any MCP host that launches a stdio command):

```powershell
node tools/studio-hosted/mcp-server.mjs --base-url http://127.0.0.1:3172
```

On a real hosted server the bridge auto-detects `/api/studio/v1/mcp` and proxies all 32 tools; on a legacy REST-only mock server it falls back to its REST client. `http://127.0.0.1:3172` is a local Studio tab with `AETHER_HOSTED_PAIRING=1`; a hosted deployment uses its `https://` origin.

**Claude Code** — copy `tools/studio-hosted/examples/claude-code-mcp.json` to `.mcp.json` at the repo root:

```json
{
  "mcpServers": {
    "strudel-studio-hosted": {
      "type": "stdio",
      "command": "node",
      "args": ["tools/studio-hosted/mcp-server.mjs", "--base-url", "http://127.0.0.1:3172"]
    }
  }
}
```

**Codex** — append the block from `tools/studio-hosted/examples/codex-mcp.toml` to `~/.codex/config.toml`:

```toml
[mcp_servers.strudel-studio-hosted]
command = "node"
args = ["tools/studio-hosted/mcp-server.mjs", "--base-url", "http://127.0.0.1:3172"]
```

**Cursor** — copy `tools/studio-hosted/examples/cursor-mcp.json` to `.cursor/mcp.json` and edit the checkout path (the test expands only the known sample root).

**VS Code** — copy `tools/studio-hosted/examples/vscode-mcp.json` to `.vscode/mcp.json` (uses `${workspaceFolder}`).

**ZCode / WorkBuddy / DeepSeek** — use the generic stdio command above in the host's MCP server list, or run the CLI bridge:

```powershell
node tools/studio-hosted/live-cli.mjs serve-remote http://127.0.0.1:3172 --port 3859
node tools/studio-hosted/live-cli.mjs --port 3859 call --tool hosted_studio_hud --args "{\"beatPhase\":0.25}"
```

**CLI aliases** (`hud`, `crate`, `preview`, `deck`, `bundle`, `cue-replace`, `cue-cancel`, `timeline`) and copyable arguments are in `tools/studio-hosted/examples/v14-cli.md`, `v14-tool-calls.json`, `v14-bundle-args.json` and `v14-deck-args.json`.

### Scopes and safety

- `read`: project, HUD, take status, crate browse, private preview. `draft`: stage drafts for review. `perform`: cue replace/cancel. `control`: opt-in Performer mode (requires `read + draft`, 5–60 min, revocable; Stop AI/Esc keeps audio playing) for `hosted_deck_perform` and `hosted_bundle_schedule`.
- A cue replace/cancel inside the last **50 ms** before the target bar returns `cue_locked` and leaves the original cue untouched. Retrying with the same `idempotencyKey` returns the same receipt; a different payload returns `request_conflict`.
- `hosted_cue_preview` is an isolated prelisten descriptor (`masterBleed: false`); it never schedules a command or touches the master.

### Evidence commands

```powershell
npx tsx --test --test-force-exit test_dj4_deepseek_w1.ts test_dj4_deepseek_w2.ts   # 25/25 (W1 8 + W2 17; 24/24 at DS-CH2 acceptance)
npx tsx --test --test-force-exit test_studio_hosted_mcp.ts                        # 7/7 (32 tools)
npx tsx --test --test-force-exit test_studio_hosted_v12.ts                        # 14/14
node --test "tools/studio-hosted/tests/*.test.mjs"                                # 104: 99 pass, 5 skipped, 0 fail
npx tsc --noEmit                                                                  # 0 errors
```

### Not tested here

- Real ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code, Codex or VS Code app sessions (no app UI/config parser/model loop was launched). Untested = not supported.
- `hosted_take_control` is covered over HTTP MCP (receipt, delivery, ack → `applied`, `control` scope) and the CLI `take-control` alias; the real browser Performer UI was not launched.
- Real browser championship runs, real Demucs/generative engines, and per-IDE model loops.
- `SegmentedLatencyBreakdown` is computed by `live-cli timeline` from a take log; it is not embedded in tool receipts.
