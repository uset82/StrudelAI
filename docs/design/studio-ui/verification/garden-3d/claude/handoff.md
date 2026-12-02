# Claude (lead) — Garden 3D handoff: G2 approved → G4 live

## What changed (Claude's lane)

- **Live Garden 3D.** `SynplantGarden.tsx` mounts `src/components/garden3d/GardenInstrumentStage.tsx` inside `.garden-bulb-frame`, behind the DOM.
  - The stage measures `#garden-radial-control` (200-unit frame) and every `[data-tone-control] [data-tone-dial]`, then renders `GardenInstrument3D` with the oblique camera.
  - The canvas mounts only while the Garden pane is visible on the Grow page, using the existing pane observer.
  - The DOM switches to 3D mode (`data-visual="r3f"`) only after the first frames have rendered.
- **`GardenRadialControl` `visual="r3f"`.**
  - Keeps every hit path, label, focus ring, the filter-wheel handle and all `data-*` hooks.
  - `[data-garden-plant-scene]` keeps `data-renderer="webgl"`, plus `data-engine="r3f"`.
  - Painted faces, rim and ticks become transparent. Hover, press and drag are published to `useGardenStore.visual`.
- **`GardenToneControls` `visual="r3f"`.** Dial art is hidden; the drag area and range inputs stay. It adds `data-tone-dial` and exports `GARDEN_TONE_DEFINITIONS` / `toneValue01`.
- **Plant.**
  - Wood and tendrils are built once per seed. A shader reveal (`materials/growthReveal.ts`) uses the same formula as `twigProgress`, so dragging updates a uniform and never rebuilds geometry.
  - Leaves are instanced and revealed by the shader.
  - Botanical DNA (`botanicalGenome.ts`) shapes leaves, roots, tendrils and moss.
- **Look:** `grow-subsoil` preset lighting; polished brass bezel and inner ring (lathe profiles traced CCW so the normals point outward); fresnel glass; onion seed bulb.

## QA hooks (for Codex's harness)

- `window.__garden3d = { ready, renderer: 'r3f' | 'fallback', info: { calls, triangles, geometries, textures } }`.
- `window.__garden3dLayout = { ringScreen: { cx, cy, r }, knobs: { <id>: { cx, cy } } }` (viewport px).
- `[data-garden-3d-stage]` is `r3f` when live, `waiting` otherwise. `[data-garden-3d]` is `r3f` or `fallback`.

## Verification (commands run in this worktree, dev server `http://127.0.0.1:3163`)

- **Unit suites:** `npx tsx --test test_studio_garden.ts test_garden_*.ts test_workbuddy_home_garden.ts test_zcode_3d_oled_and_grow_ui.ts` → **95/95**. The 3D tests G3D-G1…G4, B1…B3, W1…W4, T1 all pass.
- **`npm run test:studio`** → 147 pass, 1 skip, 0 fail (same as the baseline).
- **`npx tsc --noEmit`** → clean. Garden-lane eslint → clean.
- **`node tools/test-studio-grow-instrument-browser.mjs http://127.0.0.1:3163`** → **PASS** at 1440×900 and 390×844: cold hover, four growth stages, 12 note targets, audible drag out and back, silent release.
- **Live capture:** stage `r3f`, 67 draw calls, ~104k triangles, **0 AudioContexts, 0 Workers**, 0 console errors (`live-garden-g4-1440x900.png`).
- **WebGL disabled** (`--disable-webgl --disable-3d-apis`): the 3D layer reports `fallback`, the radial control stays `svg`, the plant uses `canvas2d`, all 12 sectors work, 0 errors (`live-garden-webgl-off-1440x900.png`).
- **`node tools/test-studio-garden-browser.mjs http://127.0.0.1:3163`** → fails at "Garden adapts to open chat on laptop" (1280×720 with the chat docked).
  - The only failing condition: production's overlay library (`.garden-library[data-open="false"]` → `display:none`) versus the test, which accepts the overlay only below 768 px.
  - Every other condition in that check passes: 12 targets ≥ 44 px, square ring, slot row below the ring.
  - This is **pre-existing drift** between production's layout and the test. ZCode's G3 responsive grid redefines this breakpoint; the test owner should then align the expectation.

- **`node tools/test-studio-view-browser.mjs http://127.0.0.1:3163`** → the raw-CDP audio harness it spawns (`test-studio-audio-browser.mjs --view-links`) times out on its **first** `Page.navigate` to `#studio=ssnn`, twice, with the server warm (root answers in 51 ms).
  - Reproduced with Playwright using the same allow-same-origin interception: the page commits in 137 ms and loads in 566 ms, with nothing blocked.
  - So the stall is in the harness, not the app. **For Codex (CX-06):** please debug the harness launch / `Fetch.enable` path.
  - The cold-load contract was verified independently on the live 3D Garden: 0 AudioContexts, 0 Workers.

## Not done yet (honest status)

- **G5.03:** vein normal maps and energy-driven wind on the leaves (wind comes with G7).
- **G5.05:** Blender hero assets.
- **G5.06:** growth animation for new A/B/C families, and `?visualQA=1`.
- **G6:** branch hover and drag highlight in 3D, tooltip, leaf preview, and dedicated hover/press verification.
- **G7:** analyser tap and scheduled-hap sync (Codex delivers `subscribeScheduledHaps`).
- **G8:** wiring once DeepSeek delivers the interpreter.
- **G3.CL:** mounting ZCode's components.

## Garden optical keys continuation

- Finished the shared optical styles in `src/styles/optical-key.css` and applied them to Seed and Fine, tone resets, library patch and favorite controls, and the Genopatch favorite key. The comparison slots retain their 3 px selection underline and separate focus ring. Disabled keys use the muted face, including when a slot remains selected.
- Audition keys read the current Garden audio status. The audition in DNA lights while the preview runs and returns to olive when it ends. Brass faces mark commit actions. Selected tabs and favorites use an underline.
- The phone header uses the same compact workflow tabs and track selector across Garden pages. Narrow panel grids let the DNA actions and Genopatch cards fit within their scroll region. Garden labels, action handlers, and browser selectors remain in place.

### Checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Passed |
| ESLint on the five edited Garden components | Passed |
| `npm run lint` | One existing error at `GardenPlantScene.tsx:347` (`react-hooks/set-state-in-effect`) and two unrelated warnings |
| Garden, Workbuddy, ZCode Garden/OLED and optical button tests | 111 passed |
| `npm run test:studio` | 147 passed, one skipped |
| `test-studio-grow-instrument-browser.mjs` | Passed at 1440×900 and 390×844, including all 12 note targets, audible drag, and silent release |
| `test-studio-garden-browser.mjs` | Reproduced the 1280×720 docked chat failure documented above. The test expects the closed overlay library to be visible |
| `test-studio-view-browser.mjs` | Reproduced the raw CDP `Page.navigate` timeout documented above |

### Visual QA

Captured and reviewed Grow, DNA, Genopatch, and Perform in Edge on the shared dev server. Each capture below links to its measurements. The matching PNGs sit beside the JSON files.

| Viewport | Grow keys | Evidence |
| --- | ---: | --- |
| 1672×941 | 56 | [Capture](optical-keys/1672x941-grow.png) · [Metrics](optical-keys/1672x941.json) |
| 1920×1080 | 56 | [Capture](optical-keys/1920x1080-grow.png) · [Metrics](optical-keys/1920x1080.json) |
| 1440×900 | 56 | [Capture](optical-keys/1440x900-grow.png) · [Metrics](optical-keys/1440x900.json) |
| 1280×720 | 29 | [Capture](optical-keys/1280x720-grow.png) · [Metrics](optical-keys/1280x720.json) |
| 390×844 | 23 | [Capture](optical-keys/390x844-grow.png) · [Metrics](optical-keys/390x844.json) |

All visible keys in the four workflows measured at least 44×44 px, with zero audited cold button colors, horizontal page overflow, cold AudioContexts, Workers, or console errors. Claude's 1440×900 Grow baseline had 36 buttons below 44 px high. The after capture has zero. At 390×844 the header for DNA, Genopatch, and Perform went from 295 px in the first continuation capture to 131 px.

The 390×844 interaction check also covered [the open library](optical-keys/390x844-library.png) (29 keys), [four Genopatch candidates from the local WAV fixture](optical-keys/390x844-genopatch-candidates.png) (27 keys on screen), and the DNA audition color cycle. Fine toggled with Enter, kept a 2 px focus outline with a 2 px offset, and had a 0 s transition under reduced motion. [Interaction measurements](optical-keys/interactions.json).

The existing studio transport shortcut still takes Space from a focused Garden button. The style pass verified Enter activation and left the global shortcut in its current behavior.
