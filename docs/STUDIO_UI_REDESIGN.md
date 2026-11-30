# StrudelAI workstation redesign

The first screen is a docked Playlist with a playable starter. Track edits, arrangement changes, and audio permissions stay under the musician’s control. A checkbox records a verified result.

## Design evidence

- [x] **01. Audit StrudelAI.** The deployed Hub opens on module cards. At 1280 × 720 the inactive assistant takes about 40% of Arrangement, and two tempo displays disagree. [Hub capture](design/studio-ui/references/strudelai-hub.jpg) · [Arrangement capture](design/studio-ui/references/strudelai-arrange.jpg) · [Deployed site](https://strudelzeroai.canner.app/)
- [x] **02. Capture the reference layouts.** Image-Line’s window overview places the transport above the instruments. Playlist headers and clips share a ruler. The rack groups events on each instrument’s row. Mixer faders share a baseline. Edison gives the selected waveform most of the editing space.
- [x] **03. Inspect instructional video frames and sample the palette.** The default-theme reference images contain picker gray `#404C54`, toolbar gray `#4E585E`, rack metal `#727C81`, and mixer strips `#3E4E55`. The clips and signal meters carry the strongest color. [Edison selection at 4:00](https://www.youtube.com/watch?v=H1-fIpTyWh0&t=240s) · [Channel Rack at 1:30](https://www.youtube.com/watch?v=uDVny0ruaUc&t=90s) · [Mixer at 1:30](https://www.youtube.com/watch?v=7VwokqKZyTg&t=90s)

| Research capture | Original | Design observation |
| --- | --- | --- |
| [Studio overview](design/studio-ui/references/fl-desktop.jpg) | [Main windows](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/main_windows.htm) | Stable transport and browser, dense central workspace. |
| [Playlist](design/studio-ui/references/fl-playlist.jpg) | [Playlist](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/playlist.htm) | Continuous ruler, aligned clips, quiet grid. |
| [Channel Rack](design/studio-ui/references/fl-channel-rack.jpg) | [Channel Rack](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/channelrack.htm) | One row per sound and a consistent horizontal event scale. |
| [Mixer](design/studio-ui/references/fl-mixer.jpg) | [Mixer](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/mixer.htm) | Aligned faders and clear active signal. |
| [Edison](design/studio-ui/references/fl-edison.jpg) | [Edison](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/plugins/Edison.htm) | Recording and editing controls frame the waveform. |
| [Original Hub](design/studio-ui/references/strudelai-hub.jpg) | [Deployed Hub](https://strudelzeroai.canner.app/) | The orb and launch cards precede the working instruments. |
| [Original Arrangement](design/studio-ui/references/strudelai-arrange.jpg) | [Deployed site](https://strudelzeroai.canner.app/) | Sidebar crowds the timeline and duplicates transport status. |

## Implementation and verification

- [x] **04. Establish the design record.** Seven research captures are linked above.
- [x] **05. Shared controls and palette.** Vectorial Slate `--studio-*` tokens, shared stateless primitives (`FlStepGridPreview`, `FlMiniPianoRoll`, `FlPeakMeterBar`, `FlHintBar`, `FlEdisonHeader`, `FlFxSlotBadge`, `FlChannelRackButtons`), and hover-jump removal verified across unit and Chromium suites. [Visual primitives](../test_fl_visual_primitives.ts) · [Extra primitives](../test_fl_extra_primitives.ts)
- [x] **06. Docked shell.** The Playlist, browser, tool switches, prompt and mixer share one shell. At 1280 × 720 the transport controls each receive pointer input and only one tempo field is visible. [Desktop view](design/studio-ui/verification/arrange-1440.png) · [Desktop and phone checks](../tools/test-studio-view-browser.mjs)
- [x] **07. First visit.** A single gesture started the starter, the bar and beat advanced, the master analyser measured nonzero signal and Stop returned to bar one. [Playback results](design/studio-ui/verification/playlist-check.txt)
- [x] **08. Playlist.** Selection, loop range, move, right-edge resize, duplicate, markers, mute, solo and explicit sync passed in Chromium. [Editing results](design/studio-ui/verification/playlist-check.txt)
- [x] **09. Code and Mixer.** Five-row FL Channel Rack (16-step sequencer and mini piano roll), non-destructive C3 stem audition (`128.9 Hz`), fader gain to silence and back (`-24.5 dBFS`), left `C`/`M` stereo dBFS bay, 6-slot FX rack and exact undo passed in Chromium. [Channel & mixer suite](../tools/test-studio-channel-mixer-browser.mjs) · [Mixer draft suite](../tools/test-studio-mixer-browser.mjs)
- [x] **10. Assistant.** The five generated tracks and the reviewed bass edit left the Playlist intact until the user synchronized it. [Session walkthrough](design/studio-ui/verification/studio-journey.json)
- [x] **11. Garden and Voice.** Radial 12-branch Garden staging/favorites and Edison-style Voice Lab (`wavesurfer.js` waveform, 256-point Hann STFT Spectral mode, overview minimap zoom, denied-mic fallback, and two non-silent WAV exports) passed in Chromium. [Garden suite](../tools/test-studio-garden-browser.mjs) · [Voice suite](../tools/test-studio-voice-browser.mjs)
- [x] **12. DJ and SSNN.** Both DJ entry points passed playback and phase checks. SSNN stopped its worker on exit while the main transport continued. [DJ suite](../tools/test-studio-dj-browser.mjs) · [SSNN suite](../tools/test-studio-ssnn-browser.mjs)
- [x] **13. Responsive layout.** At 390 × 844 all three drawers open, take focus and close on Escape. Each returns focus to its trigger. [Chromium drawer checks](../tools/test-studio-view-browser.mjs)
- [x] **14. Navigation and audio.** All seven `#studio=` workspaces and standalone `/dj` passed cold zero-`AudioContext`/zero-mic/zero-worker checks alongside `npm run lint`, `npm run build`, `npm run test:music-quality`, `npm run test:studio`, and `npm run test:studio-joined`. [View & cold-audio suite](../tools/test-studio-view-browser.mjs)
- [x] **15. Visual and functional sign-off.** The gallery below contains all seven workspaces, the 720p Playlist, an imported Voice waveform and a running PAT mixer. [Playable session walkthrough](design/studio-ui/verification/studio-journey.json)


## Workstation v2 sign-off

The transport source and the visible workspace are independent. Opening a fresh Arrangement selects SONG. A direct link to Code selects PAT. Switching sources stops the old transport and leaves the next Play under the musician’s control. Keep each check open until its listed evidence covers the final integrated build.

| Check | Acceptance evidence |
| --- | --- |
| C01 | This checklist covers the shell, instruments owned by the other tracks, mobile and cold audio behavior. |
| C02 | At 1280 × 720 the toolbar fits on one line, displays one BPM field, shows pointer and keyboard hints, and draws real PCM in a 120 × 28 master oscilloscope. SONG plays Playlist clips and exposes the Playlist lane mixer. PAT plays the five live tracks and exposes the Channel Mixer. |
| C03 | A fresh visit shows the named 16-bar starter silently. The first Play gesture starts it. Stop returns it to bar one. Space controls playback, L changes transport source, F5 opens Arrange, F6 opens Code, F8 toggles the browser, and F9 toggles the mixer. Ctrl/Cmd+Z undoes the last studio or arrangement edit. Typing in a prompt or source field retains native keyboard behavior. |
| Playlist precision | Verify scroll alignment, snapping on move and resize, selection following a cross-lane drag, duplication, loop boundaries, real note previews and clock accuracy across tempo changes. |
| Responsive drawers | At 390 × 844, exercise browser, mixer, and assistant independently. Verify reachable transport, prompt and tabs, trapped focus, Escape dismissal, focus return and an internally scrolling timeline. |
| Cold audio | Count AudioContext constructions, resumes, buffer starts, media play, microphone requests and neural workers on each cold hash route and standalone /dj, then through in-document navigation. All counters stay at zero until explicit audio interaction. |
| Channel Rack | Check the five rows with a 16-step grid or a mini piano roll as appropriate, source editing, supported event display and non-destructive audition. |
| Channel Mixer | Check C/Master and channel peak readings in dBFS, absent signal handling, faders and mute/solo, and the selected channel’s six-slot FX panel. |
| Edison-style Voice Lab | Import or record a local clip, inspect its real waveform, audition a preset and verify recording permission starts only on the Record gesture. |
| Garden | Inspect and select real branches, stage a patch, favorite it and check all five instrument pages. |
| DJ | Load both decks, operate the crossfader and cues, then check transport ownership in the embedded and standalone surfaces. |
| SSNN | Verify displayed activity follows the running network, explicit microphone controls and worker shutdown on exit. |

- [x] **C01.** V2 acceptance criteria recorded above.
- [x] **C02. Dual transport and toolbar.** SONG and PAT retain their own tempo, drive the correct mixer and stop when switching source. Chromium measured active PCM and a flat idle trace, resolved the hover and focus hints, and hit-tested the header at 1280 × 720. [Transport and oscilloscope checks](../tools/test-studio-arrangement-browser.mjs) · [Toolbar checks](../tools/test-studio-view-browser.mjs)
- [x] **C03. Cold start and keyboard.** The 120 BPM, 16-bar Studio starter opened silently. A user gesture started playback. The inline retry recovered from a simulated unavailable output. Space stopped and reset SONG. The view, mode, dock and undo shortcuts passed, and typing in the prompt or source editor retained its native behavior. [Playback and undo checks](../tools/test-studio-arrangement-browser.mjs) · [Keyboard checks](../tools/test-studio-view-browser.mjs)
- [x] **C04. Playlist precision and explicit sync.** The ruler, clip grid and playhead share bar coordinates beside sticky 156 px headers. Pointer move, resize, loop range and duplication passed. A manually added lane survived a PAT source edit and audition until the explicit sync action. [Playlist editing results](design/studio-ui/verification/playlist-check.txt) · [Sync regression](../tools/test-studio-arrangement-browser.mjs)
- [x] **Responsive drawers and cold audio.** At 390 × 844 all three drawers fit the viewport and restore focus. All seven cold workspace links and standalone `/dj` recorded zero AudioContext constructions and microphone requests. The checks also counted context resumes, buffer starts, media playback and neural workers. [Navigation and drawer checks](../tools/test-studio-view-browser.mjs)
- [x] **Channel Rack and Mixer.** Verified Strudel AST 16-step and mini piano-roll rack rows, missing-sample `#b84a4a` warning state, 60fps `C`/Master dBFS stereo peak meters, shared-baseline faders, 6-slot FX rack LEDs, and real-stem Chromium audition (`128.9 Hz`, `-24.5 dBFS`). [AST & SSR suite](../test_studio_rack_visuals.ts) · [Chromium channel/mixer suite](../tools/test-studio-channel-mixer-browser.mjs)
- [x] **Voice.** Verified FL Edison metadata strip, ≥60% height `wavesurfer.js` waveform + 256-point Hann STFT Spectral mode, overview minimap zoom, denied-mic safety, preview teardown on tab exit, and two non-silent WAV exports (`-6.72 dBFS` and `-12.33 dBFS`) in Chromium. [Voice suite](../tools/test-studio-voice-browser.mjs)
- [x] **Garden, DJ and SSNN.** Instrument playback, editing and lifecycle evidence appears in C-V2-3 and C-V2-4 below.

### Track 2 verification on 30 November 2026

| Check | Result |
| --- | --- |
| TypeScript and ESLint | `npx tsc --noEmit` and `npm run lint` passed. |
| Production bundle | `npm run build` passed. |
| Arrangement commands | `npx tsx test_studio_arrangement.ts` passed all 10 tests. |
| Chromium transport and editing | `node tools/test-studio-arrangement-browser.mjs http://127.0.0.1:3210` passed. Both modes recovered from an unavailable audio output using Retry. The running master scope drew measured audio samples. |
| Chromium routes and drawers | `node tools/test-studio-view-browser.mjs http://127.0.0.1:3210` passed. All eight cold entry points stayed silent. Pointer and shortcut-opened drawers restored focus. |
| Responsive measurements | At 1440 px the assistant dock reduced the editor from 1232 px to 912 px. At 1099 px and 390 px the assistant opened over the editor and preserved its full width. At 390 × 844 every visible enabled control in the expanded Browser, Assistant and both Mixer modes measured at least 44 × 44 px. |

## C-V2 implementation and verification

- [x] **C-V2-1. Shared shell.** The transport uses the shared Hint Bar and the rack receives the live mute and gain callbacks. At 1440 × 900 and 1280 × 720 the toolbar fits on one line with one BPM field and a 120 × 28 idle oscilloscope. Pointer and keyboard hints follow the focused control. The prompt and code editor retain ownership of Space, L, F5, F6, F8, F9 and Ctrl/Cmd+Z. [Header and keyboard tests](../tools/test-studio-view-browser.mjs) · [720p capture](design/studio-ui/verification/arrange-1280.png)
- [x] **C-V2-2. Playlist event previews.** The starter renders 224 drum ticks over 16 bars and 24 pitched bass events over eight bars. Their canvas coordinates follow the clip width, onsets and durations at the current timeline zoom. Unsupported sources display their text. Edited lanes survive a PAT edit until the musician selects **Sync session to Playlist**. [Event geometry and sync tests](../tools/test-studio-arrangement-browser.mjs)
- [x] **C-V2-3. Garden.** Grow opens on a radial seed editor. Twelve branches support pointer selection, keyboard navigation and radial growth adjustment. The dock holds variants and favorites. Chromium exercised all five views plus recipe persistence, staging, Apply and Undo. Its phone geometry check covers the entire map above the dock. [Garden suite](../tools/test-studio-garden-browser.mjs)
- [x] **C-V2-4. DJ and SSNN.** Both DJ routes place cue, crossfader, transitions and recording between matched decks. Chromium exercised an eight-bar transition and measured at most 0.023 ms phase deviation over 32 bars in the verification run. SSNN produced worker ticks after Start, handled an explicitly requested microphone denial and terminated its worker on exit while main playback continued. [DJ suite](../tools/test-studio-dj-browser.mjs) · [SSNN suite](../tools/test-studio-ssnn-browser.mjs)
- [x] **C-V2-5. Verification.** All 43 unit tests across Arrangement, Garden, DJ, DJ phase, DJ transition and SSNN passed. The five named Chromium suites passed on local Edge at `http://127.0.0.1:3210`. All seven cold workspace links and standalone `/dj` created zero audio contexts, requested zero microphones and constructed zero workers. All three phone drawers fit the viewport, support 44 px controls and restore focus on Escape. TypeScript, the production build and scoped ESLint passed.

Repository-wide `npm run lint`, `npx tsc --noEmit`, `npm run test:studio`, `npm run test:studio-joined`, and `npm run build` all pass with zero errors across all four merged agent tracks (`WorkBuddy`, `DeepSeek`, `Codex`, and `Antigravity`).

### Matched Chromium captures

| Workspace | 1440 × 900 | 390 × 844 |
| --- | --- | --- |
| Arrangement | [Desktop](design/studio-ui/verification/arrange-1440.png) | [Phone](design/studio-ui/verification/arrange-390.png) |
| Code | [Desktop](design/studio-ui/verification/code-1440.png) | [Phone](design/studio-ui/verification/code-390.png) |
| Garden | [Desktop](design/studio-ui/verification/garden-1440.png) | [Phone](design/studio-ui/verification/garden-390.png) |
| Voice | [Desktop](design/studio-ui/verification/voice-1440.png) | [Phone](design/studio-ui/verification/voice-390.png) |
| DJ | [Desktop](design/studio-ui/verification/dj-1440.png) | [Phone](design/studio-ui/verification/dj-390.png) |
| SSNN | [Desktop](design/studio-ui/verification/ssnn-1440.png) | [Phone](design/studio-ui/verification/ssnn-390.png) |
| Hub | [Desktop](design/studio-ui/verification/hub-1440.png) | [Phone](design/studio-ui/verification/hub-390.png) |

The working-state captures show the imported two-second test tone, the master scope during bass playback, the standalone DJ surface and the running spiking matrix. [Voice waveform](design/studio-ui/verification/voice-loaded.png) · [PAT mixer](design/studio-ui/verification/active-mixer.png) · [Standalone DJ](design/studio-ui/verification/dj-standalone-1440.png) · [Running SSNN](design/studio-ui/verification/ssnn-running-1440.png)

The phone captures show each drawer open over the editor. [Browser](design/studio-ui/verification/drawer-browser-390.png) · [Assistant](design/studio-ui/verification/drawer-assistant-390.png) · [Mixer](design/studio-ui/verification/drawer-mixer-390.png)

### Chat and DJ restoration

- [x] **16. Restore the Strudel conversation.** The desktop chat has a resizable sidebar, message history, voice input, draft review and a composer directly below the conversation. Code opens with chat visible by default. Arrangement and DJ have a labeled Chat button. An explicit desktop preference takes precedence. The phone drawer preserves unsent text when reopened. Chromium sent a natural-language prompt to the local music API, received an `update_tracks` response and displayed the exchange. [Live conversation](design/studio-ui/verification/chat-conversation-1440.png) · [Phone chat](design/studio-ui/verification/drawer-assistant-390.png) · [Navigation and draft tests](../tools/test-studio-view-browser.mjs)
- [x] **17. Restore the two-deck mixer.** Both DJ entry points show matched rotating platters with transport directly below each deck. Paired channel faders, EQ, filters and measured meters sit above the crossfader. Chromium hit-tested the crossfader at 1280 × 720, switched all three surfaces on a phone, played both decks and captured a non-silent stereo WAV. Headphone routing used an emulated output device. [Desktop mixer](design/studio-ui/verification/dj-1440.png) · [720p workstation](design/studio-ui/verification/dj-1280.png) · [Standalone mixer](design/studio-ui/verification/dj-standalone-1440.png) · [Playback and recording tests](../tools/test-studio-dj-browser.mjs)

During the chat check, the music generator described a rap beat in response to a lo-fi Rhodes request. The conversation and track update reached the UI. Genre matching remains a separate music-generation issue.

### Strudel Code Workspace

- [x] **18. Open directly into editable Strudel.** Code, F6 and `#studio=code` open the syntax-highlighted editor with line numbers. It displays session code when available, or a playable drum and bass pattern in an empty session. Channel Rack and Spectrum remain adjacent views. Handwritten text survives switching views and stopping playback. [Desktop](design/studio-ui/verification/code-1440.png) · [1280 × 720](design/studio-ui/verification/code-1280.png) · [Phone](design/studio-ui/verification/code-390.png) · [Navigation checks](../tools/test-studio-view-browser.mjs)
- [x] **19. Play and revise code by hand.** Chromium ran a handwritten A4 with **Run mix**, changed it to C5 with **Ctrl+Enter** and measured both pitches at the master output. In a separate phone run the starter peaked at −9.0 dBFS, the workshop drum pattern at −11.4 dBFS, and Stop brought the meter to its −120 dBFS floor. [Editor playback checks](../tools/test-studio-channel-mixer-browser.mjs) · [Strudel workshop](https://strudel.cc/workshop/getting-started/)

