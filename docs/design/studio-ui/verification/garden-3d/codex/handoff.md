# Garden 3D browser and audio QA

Shared worktree on `codex/browser-audio-pipeline`. Tests used the shared dev server at `http://127.0.0.1:3163`. The browser mounted the existing Garden. The R3F scene and its readiness and layout hooks were absent during this pass.

## Checklist

- [x] **CX-01 · Browser launcher and PCM tap.** A fresh Garden page reported 0 AudioContexts, 0 workers, and 0 microphone requests. Stereo PCM was recorded from the real output after an explicit interaction. [Browser results](browser/browser-results.json)
- [x] **CX-02 · Scheduled hap feed.** Four unit tests passed. The live PAT scheduler emitted C and E-flat bass events on orbit 12 before their Web Audio onsets. The hook uses Strudel’s absolute output time in seconds. SONG has no attributable track on the regular non-PAT orbits. [Browser results](browser/browser-results.json)
- [ ] **CX-03 · Visual sign-off.** Captured the five requested Garden viewports and all seven other workspaces. The reference comparisons are baseline evidence. Final geometry, focus, contrast, and material review depend on the 3D scene and layout hooks. [Visual measurements](visual/visual-metrics.md)
- [ ] **CX-04 · Functional sign-off.** The twelve bass pitch classes, local Original/A/B/C audition, five keyboard-operated tone controls, Mod wheel audition, and Canvas 2D fallback produced measurable audio. Pointer hit targets and native branch drag failed. Tests for the 3D controls, the mounted interpretation flow, and Apply to Arrange are pending. [Browser results](browser/browser-results.json)
- [ ] **CX-05 · GPU sign-off.** The headed harness identified the missing R3F renderer at both sizes. FPS, draw calls, triangles, quality downgrade, memory and reduced-motion sign-off remain open. [Performance status](perf/performance.json)
- [ ] **CX-06 · Regression sign-off.** The Garden and Studio unit suites passed. A later TypeScript run reached an in-progress peer component with JSX syntax errors. The three existing browser regressions still need a green run.
- [ ] **CX-07 · Listening evidence.** Analyzed 23 WAVs from the note ring, Original/A/B/C, keyboard snapshots of the five tone controls, filter sweep, and Canvas fallback. The highest true peak was −2.9 dBFS. The branch drag and five physical knob sweeps still need captures from the 3D instrument. [Audio measurements](audio/loudness.json)

## Changes

- `tools/garden3d-browser.mjs` launches Playwright on a loopback URL, captures cold activity and console errors, and writes WAVs from a stereo PCM tap.
- `tools/test-garden-3d-visual.mjs` writes viewport screenshots, desktop comparisons, diff heatmaps, and measured layout rows. It reports missing metrics as pending.
- `tools/test-garden-3d-browser.mjs` exercises cold entry, the pitch ring, comparison audition, native drag, filter audition, fallback and live PAT clock timing. Garden interpretation is intercepted with a local fixture. The scheduled-hap probe subscribes only inside the test browser’s dev response.
- `tools/test-garden-3d-perf.mjs` samples headed Chromium rendering, exercises the instrument under pointer and transport input, and checks renderer statistics, memory and reduced motion when the R3F contract is present.
- `src/lib/strudel/scheduledHaps.ts`, its additive integration in `engine.ts`, and `test_engine_hap_listener.ts` implement and verify the feed. Publication takes the zero-listener path before reading hap values.

## Regression results

| Command | Result |
|---|---|
| `npx tsx --test test_engine_hap_listener.ts` | 4 passed |
| `npx tsc --noEmit --incremental false` | Passed before the new peer panel landed. The later run reported `TS2657: JSX expressions must have one parent element` at `GardenSeedAndVariations.tsx:42`, `TS1005: '}' expected` at line 71, and `TS1128: Declaration or statement expected` at line 72 |
| `npm run lint` | 0 errors. Three unused-symbol warnings in `scratch_grow_harness.mjs`, `localGardenInterpreter.ts` and `test_garden_interpreter.ts` |
| `npm run test:studio` | 147 passed, 1 skipped, 0 failed |
| `npx tsx --test test_studio_garden.ts test_garden_*.ts` | 56 passed, 0 failed |
| `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3163` | `Timed out: Radial control and library geometry at 1440` |
| `node tools/test-studio-grow-instrument-browser.mjs http://127.0.0.1:3163` | `44 px diameter for every playable note`. Three sectors met the target in that run |
| `node tools/test-studio-view-browser.mjs http://127.0.0.1:3163` | `Chromium did not respond to Page.navigate within 45 seconds.` Reproduced on retry |

At 1440 × 900, the live toolbar and project browser stack above the instrument. The native drag check reported `Native pointer could not reach the C branch.` The pitch measurements used keyboard input where the pointer target was covered. [Baseline screenshot](visual/1440x900.png)

Apply and Undo also passed on the existing Garden. Applying Original controls and a B variation changed only bass. Undo restored the prior source. [Apply results](apply/apply-results.json)

The provider-backed prompt, production build, and R3F sign-off are outstanding. Audio analysis ran locally.

## Follow-up — compact Garden layout and Blender plant — 2026-12-02

- [x] **CX-08 · Load the authored Blender plant in the workstation.** The 2.89 MB raised ring/chamber/plant GLB loaded through WebGL. Browser screenshot: [Garden 3D at 1440×900](browser/garden-blender-glb-1440x900.png).
- [x] **CX-09 · Keep compact Garden controls in view.** At 1280×720, the branch ring, five tone controls, Mod wheel / Filter +, Seed and Fine controls are visible. The radial surface is top-aligned and resized only on desktop heights at or below 760 px. [Compact Garden capture](visual/1280x720.png)
- [x] **CX-10 · Make the patch list reachable on compact desktop.** At 1280×720, the seed header exposes the patch-library trigger. The library opens as a right drawer, closes on Escape, and restores focus to its trigger. Browser assertion passed.
- [x] **CX-11 · Re-run Garden interaction and audio suite.** `node tools/test-garden-3d-browser.mjs http://127.0.0.1:3163` passed: silent cold load, 12 audible pitches, Original/A/B/C, branch drag and release silence, Mod wheel, five tone controls, no-WebGL audio fallback, PAT scheduling, and the compact library drawer. [Latest results](browser/browser-results.json)
- [ ] **CX-12 · Rebase desktop visual measurements to the active work surface.** `node tools/test-garden-3d-visual.mjs http://127.0.0.1:3163` still exits 1. It reports zero console errors and zero overflow; the 390×844 touch target check passes. Desktop geometry rows still compare whole-viewport positions and a permanently visible library to the earlier Garden reference, while the current shell has stacked toolbars and a closed-on-demand library drawer. Update these expected measurements without hiding real overlap or clipping failures, then rerun all five viewport captures. Current metrics: [visual-metrics.md](visual/visual-metrics.md).

The new compact layout improves the initial 1280×720 view, but CX-12 remains open. Do not treat the visual suite as a pass until the checks measure the current responsive shell and report no real clipping or overlap.

## Garden tone controls

The five controls use native range inputs with circular hit areas on desktop and 44 px tracks in narrow panels. The rendered cap aligns with its input after accounting for the oblique camera. Tuning sits above the note ring with its label and value beside it. The side pairs share the same distance from the center, and Reset sits outside the ring.

The five-cap spacing was measured from the supplied `NEWCHANGES/GROW.glb`. Its enclosure is an untextured assembly. The running Garden uses the existing independently pivoted CAD caps with a planar brushed finish.

A deliberate press prepares audio without triggering a note. A short tap plays one note. Dragging or holding starts a continuous preview, which releases on pointer-up. Focus loss and Escape clear the active gesture. Keyboard adjustments use the same native input.

Garden visual QA passed at 1672×941, 1920×1080, 1440×900, 1280×720 and 390×844. At the reported 1170×960 viewport, the dial targets measure 70×70 and the clearance above the rendered rim is approximately 12 px. [Annotated viewport after the fix](tone-controls-1170x960.png)

Run the focused browser checks with `node tools/test-garden-3d-browser.mjs http://127.0.0.1:3163 --headed --tone-only`.

The focused suite passed all six layouts, pointer and keyboard input on every dial, Reset, and touch drag at 390×844. The captured Tuning tap had one audible onset. TypeScript, targeted ESLint, and six Garden geometry and GLB checks passed. [Browser results](tone-controls-results.json)

## Machined brass and Tuning focus

The live 3D scene draws the outer bezel with a rounded crown, deep shoulder and recessed tooling groove. The inner ring has a rolled edge around the chamber glass. The FreeCAD and STEP models share the Blender profiles, and the exported mesh uses smooth normals and concentric UVs for a satin finish. `NEWCHANGES/GROW.glb` supplied the shape reference.

All five dials have a satin cap, dark knurling and a short index mark. Pointer gestures clear the separate focus halo. Keyboard focus is visible and returns after switching from mouse input to arrow keys. At 1144×1013, the 70 px Tuning target clears the projected outer bezel by 9.7 px. [Live Garden detail](machined-brass-1144x1013.png)

Blender's four-angle review and the FreeCAD and GLB contracts passed. The five standard visual viewports passed, and the headed Garden regression verified all twelve audible pitch sectors, all five dials, Reset, touch drag and the playable no-WebGL fallback. The hardware GLB is 483,536 bytes and loads without decoder extensions.
