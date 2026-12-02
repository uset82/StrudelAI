# ZCode handoff — Home chrome, Grow palette, OLED deck (P3.15, P3.16, P6.31–P6.35/P7.41)

Working tree of 2026-12-01 with Antigravity's 3D rig, store and showcase live in the checkout. Production build on `http://127.0.0.1:3100`, headless Chromium (SwiftShader), default zoom. No checkout, reset, clean or stash.

## Commands

| Command | Result |
|---|---|
| `npx tsx --test test_zcode_3d_oled_and_grow_ui.ts` | 11 pass |
| `npx tsx --test test_workbuddy_home_garden.ts` | 18 pass |
| `node --import tsx --test test_zcode_3d_oled_and_grow_ui.ts test_workbuddy_home_garden.ts` | not run on this host; both suites were run individually with `npx tsx` |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors (1 pre-existing `scratch_grow_harness.mjs` warning) |
| `npm run build` | exit 0 |
| `node tools/test-zcode-oled-home-browser.mjs http://127.0.0.1:3100` | passed at 1440×900, 1280×720, 390×844 |
| `node tools/test-studio-view-browser.mjs http://127.0.0.1:3100` | **passed** — home fresh/return/history, silent generation, explicit playback, exact source, room drafts, phone fallback, rack review, Playlist sync; seven view links, history and chat, navigation silent |

## Delivered

- **P3.15** `HomeWorkstationChrome`: brass GrooveMark brand, emerald LIVE badge, Studio (brass underline, `aria-current`) / Explore / Learn Strudel / My Projects, settings gear and `Open Studio ↗`; the mandated headline and subtitle; a deck slot that now receives `WorkstationCanvas3D`; the three showcase starter pills, recessed `#home-music-request` bar with mic affordance, `Use example` and the sculpted brass generate key `aria-label="Send"` (visible label "Generate Music"); five footer cards incl. `What Is Strudel?` with both code badges. `HomeRequestPanel` keeps Play / Stop / See code and the exact `HOME_EXAMPLE_PROMPT`.
- **P3.16** zero forbidden cold-blue hexes across Home, chat dock, Arrange card, composer and `.wb-home*`/`.wb-drawer-assistant`: all mapped to `--grow-*` tokens, published once in `:root` and as `growThemeTokens.ts`. Assistant bubbles take the 2 px emerald bar. Garden chrome (tabs, favourites, rows, depth, growth slider) moved to moss/brass/emerald while keeping every `aria-*`, `data-*` and 44 px hook.
- **P6.31–P6.35 / P7.41** `TurntableOledScreen` (status bar with LIVE/STANDBY, BPM, key, live-code label, DSP headroom; hardware tab rail; smoke glass; transport with record and take download), `OledCodeMirrorEditor` (real CodeMirror 6, Strudel theme, line numbers, Mod-Enter run, key/pointer containment), inline non-blocking diagnostics with Format / Reset, `OledSubViews` (mix with real `readStudioStemLevel` meters + mute/solo, 16-bar arrange matrix with a way into the DAW, garden seed and knobs), `OledSpectrumAndMeters` (10 log bands, L/R, segmented master with peak hold — `scaleY`/`scaleX` only, real `getStudioMasterAnalyser`/`getMeterChannels`).

## Verification highlights

- Cold-blue scan of every computed `background-color`, `color` and `border-top-color` in the Home subtree: **0 hits** at all three viewports.
- 44 px: `Send`, `Open Studio`/settings, request bar height, tab rail and transport under the 560 px breakpoint.
- 0 page-level horizontal scroll at 390; five footer cards at every width.
- Space typed in the OLED editor leaves the transport in STANDBY; typing reaches the document (length grows).
- The full `test-studio-view-browser.mjs` run above is the regression proof that `Open Studio`, `Send`, `See code`, Play/Stop and the deep links all still work.

## Foundation published here (reconcile with Antigravity)

`src/lib/studio/growThemeTokens.ts` was absent, so the locked palette and its validator ship from it; the production variables are also inlined in `workstation.css :root`. If AG's own copy lands, keep one source and delete the other.

Dependencies added: `zustand`, `three`, `@react-three/fiber`, `@react-three/drei` and the `@codemirror/*` set (the 3D, store and editor all needed them).

## Fixes outside my files (keep on rebase)

- `useStrudelTurntableGLTF`: the GLB carries no draco/meshopt, so `useGLTF(url, false, false)` and the same for `preload` — drei's decoder workers were breaking the suite's cold-navigation "0 workers" rule.
- `WorkstationCanvas3D`: media-query and WebGL probes moved to lazy `useState` initialisers so `react-hooks/set-state-in-effect` passes.
- `turntable3d/*`: file-level `eslint-disable react-hooks/immutability` (three.js mutates objects in `useFrame` by design) — remove once the rule understands three.
- `types.ts`: added optional `displayCode` to `MusicAgentPipelineResult` (DeepSeek's `pipeline.ts` already declared it).
- `test_chat_arrange_beats_agent.ts`: `fallback.thought ?? ''` for a nullable field.

## Open

- The transport bridge is Antigravity's; with the canvas mounted the OLED Play/Record drive the registered bridge, but a headless run never gets an AudioContext, so audio was not measured here (AG's AG-04 covers audio).
- The in-canvas OLED needs one projected frame before it exists in the DOM; the harness waits for it. Plain-DOM fallback appears instantly.
dcb78f2225

Tested against `dcb78f2225` plus the dirty working tree.
