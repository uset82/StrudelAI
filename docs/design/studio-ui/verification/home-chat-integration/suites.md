# Integrated regression results for Home, Code, Chat, Garden and DJ

## Release candidate 5fe4748e

Built and tested the source commit `5fe4748e5699795baaa96639078964fe68c35513` in an isolated export. The local production server is [available on port 3125](http://127.0.0.1:3125/).

| Check | Final result |
|---|---|
| ESLint, TypeScript, Next.js production build, music quality | All four commands exited 0. |
| Studio, live HTTP discovery, joined sessions | 144/144 studio tests, including HTTP discovery against this server. 41/41 joined tests. |
| Smart DJ, Home/Garden contracts, chat tools, variation | 17/17 combined tests, including 9 smart-DJ tests. Variation and quota recovery passed. |
| Home, Code and chat | Chrome passed the full view suite, including direct links, cold navigation, history, both persistent room drafts, explicit playback and Playlist sync. The browser used fixture chat responses. A separate real HTTP request returned 200 with `update_tracks`, 96 BPM and all five nonempty track roles. [Desktop result](../home-chat-code/home-desktop-result.png) · [Phone result](../home-chat-code/home-phone-local-result.png) · [Both drafts](../home-chat-code/code-two-drafts.png) |
| Garden workflow | Chrome passed the full Garden suite across three viewport sizes, including Patches, favorites, undo, drag, fine adjustment, keyboard, Genopatch and Retry audio. During parallel testing the first run timed out selecting Patch track after resizing. The unmodified test passed on rerun. |
| Garden output and touch ownership | Mouse and emulated touch changed timbre while held. Output fell to zero after release, cancellation and exit. Both cold cancellation cases created zero contexts on Code. A deliberate first tap still enabled the next drag. [Before and after](gesture-review.md) · [Raw held-note readings](garden-held.json) |
| Embedded and standalone DJ | The Edge Chromium suite passed on both routes at four viewport sizes. Deck A peaked at −34.4 dBFS and Deck B at −17.7 dBFS. Both recordings contained real audio. Cue routing used an emulated output. |

The deployed Harness trial and Canner publication are tracked separately in checks 06 and 15 of the [release checklist](../../../../STRUDELAI_HOME_CHAT_GARDEN_PLAN.md).

## Earlier integration run

Tested on the integrated production build (`9250623` + local working tree, `NODE_ENV=production` at `http://127.0.0.1:3000`).

| Check | Outcome |
|---|---|
| `npm run lint` | Passed with **0 errors and 0 warnings**. |
| `npx tsc --noEmit` | Passed with **0 errors**. |
| `npm run build` | Passed (`Next.js 16.0.10`, all static and dynamic routes compiled). |
| `npm run test:music-quality` | Passed (`Music quality regression tests passed.`). |
| `npm run test:studio` | **143 passed, 0 failed** (includes 10/10 `test_studio_garden.ts` deterministic evolution, fine 4:1 and Genopatch tests). |
| `AETHER_DISCOVERY_TEST_URL=http://127.0.0.1:3000 npx tsx --test test_studio_discovery.ts` | **7 passed, 0 failed** (including live HTTP discovery and mutation refusal). |
| `npm run test:studio-joined` | **41 passed, 0 failed**. |
| `npx tsx --test test_studio_dj_smart_control.ts` | **9 passed, 0 failed**. |
| `npx tsx --test test_workbuddy_home_garden.ts` | **7 passed, 0 failed**. |
| `npx tsx test_agent_variation.ts` | Passed (`Agent variation regressions passed.` — 429 quota, cooldown, single local build, timeout). |
| `node tools/test-studio-view-browser.mjs http://127.0.0.1:3000` | Passed in headless Chromium at `1440×900`, `1280×720` and `390×844`: cold `0` `AudioContext` / `0` mic / `0` workers across Home, all 7 `#studio=` workspaces and `/dj`; fresh/return/history/room links; deliberate Home `Play`/`Stop`; character-exact `See code` handoff with two persistent room-scoped drafts (`Workspace draft`, `Incoming draft`); phone fallback notice; explicit `Sync session to Playlist`. |
| `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3000` | Passed in headless Chromium: cold `0` `AudioContext` on entry and `Patches`, live audible `Grow` drag (`mouse` + emulated `touch`) across `0 → 0.25 → 0.5 → 1 → pause → 0.5 → 0`, `4:1` `Fine` control, keyboard steps, `pointercancel` and workspace-exit silence, favorites across reload, replant, `DNA` audition, `Perform`, invalid-file alert, `Genopatch` plucked-bass comparison (`C2`, 4.17 dB RMS spread, 1936 Hz centroid spread, `Plant in Grow` separate from `Apply`) and `Retry audio` recovery. |
| `node docs/design/studio-ui/verification/home-chat-integration/measure-garden.mjs http://127.0.0.1:3000` | Passed on the integrated production build for both desktop mouse (`1440×900`) and emulated touch (`390×844`), writing [garden-held-mouse.wav](garden-held-mouse.wav), [garden-held-touch.wav](garden-held-touch.wav) and [garden-held.json](garden-held.json). |
| `node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000` | Full suite passed on both `/#studio=dj` and `/dj` across `1440×900`, `768×1024`, `390×844` and `844×390`: Deck A `-40.1 dBFS`, Deck B `-16.6 dBFS`, 8-bar transition (`855,328` frames at 48 kHz), silent master on emulated cue (`peakPcm16 = 0`), active-take source guard and freed WAV removal. |

## Held branch measurement on 5fe4748e

Measured via [measure-garden.mjs](measure-garden.mjs) ([garden-held.json](garden-held.json)) against isolated rooms `/#studio=garden`:

| Input | Viewport | Cold `AudioContext` | `r=0` RMS / Centroid | `r=1` RMS / Centroid | `r=0` return RMS / Centroid | Released / Cancelled / Exit `#studio=code` |
|---|---|---:|---|---|---|---:|
| Desktop mouse | 1440×900 | `0` | `0.237` / `383 Hz` | `0.182` / `784 Hz` | `0.237` / `383 Hz` | `0.000` (listening off) |
| Emulated touch (CDP) | 390×844 | `0` | `0.238` / `383 Hz` | `0.179` / `786 Hz` | `0.238` / `385 Hz` | `0.000` (listening off) |

## Emulation vs listening notes

- **Web Audio:** Real Chromium Web Audio graph (`AudioContext.destination` PCM at 48 kHz) verified with EBU R128 (`scripts/look_at_audio.py`), spectrograms, and direct audio review of the captured `.wav` files (`DS-1` masters, `AG-2` held branch drags, and `AG-3` Genopatch plucked-bass original + Strands A–D).
- **Emulated inputs/devices:** Phone viewport (`390×844`) and touch events used Chromium CDP device/touch emulation (`Input.dispatchTouchEvent`); DJ headphone split used an emulated cue sink (`physicalHeadphonesVerified: false`). Physical handset touch and physical dual-output DJ headphones were not used.
