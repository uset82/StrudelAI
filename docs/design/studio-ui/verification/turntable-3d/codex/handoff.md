# Turntable 3D relief — Blender 4.5 validation

This handoff records the Blender build and browser check for the raised StrudelAI turntable workstation. The full-size screenshot render is captured from Blender before the GLB export. The OLED is intentionally dark in the Blender material review; its code, mixer, spectrum and transport content remain the live HTML overlay in the browser.

## Ordered checklist

- [x] **01 · Match the specification to the model.** Keep the 70 cm chassis, 36° OLED, trapezoidal continuous side profile, five front performance pads, six recessed control bays, radial gold texture, olive anodized finish and four fluted feet. The foot assembly measures 32.5 mm above the floor. The updated dimensions and render rig live in [`orthographic-spec.json`](../../../../../design/turntable-3d/orthographic-spec.json).
- [x] **02 · Inspect an EEVEE blockout first.** Rendered 960×540 before export to catch framing, height, control relief, material clipping and shadow defects. The first draft was overexposed; reduced validation-light power and changed the OLED to dark matte glass before proceeding. [EEVEE blockout](blender/turntable-unibody-eevee-draft.png)
- [x] **03 · Approve materials and proportions.** Re-rendered the complete console and confirmed a dark OLED, olive chassis, readable brushed-gold edges, distinct green/amber pad caps, visible trapezoidal side walls, full feet and floor contact. [Cycles final](blender/turntable-unibody-cycles-1920x1080.png)
- [x] **04 · Render with Blender Cycles.** Blender 4.5.3 LTS; 1920×1080; 48 samples; denoising enabled. The full product remains inside frame and the browser scene helpers are not exported.
- [x] **05 · Export only the hardware contract.** Rebuilt [`StrudelAI.glb`](../../../../../../../public/models/StrudelAI.glb) after the render review. The export selects the 21 required named nodes, excluding the render camera, lights and ground. File size: 1,413,072 bytes (1.35 MiB), below the 1.5 MB contract ceiling.
- [x] **06 · Verify the GLB contract.** `npx tsx test_turntable_glb_contract.ts` — 2 tests passed: glTF 2.0 validity, size budget, all 21 named meshes and local pivots.
- [x] **07 · Verify the model in the browser.** Local Chromium loaded all 21 nodes at `http://127.0.0.1:3163`; cold Home created 0 AudioContexts, 0 workers and 0 microphone requests. Playback moved the platter and tonearm, hardware controls synced, OLED tabs worked, recording produced audio (`RMS −26.6 dBFS`, peak `−7.44 dBFS`), and mobile 390×844 had 0 px horizontal overflow. [Browser report](browser/report.json) · [1440×900](browser/01-home-3d-workstation-idle-1440x900.png) · [1920×1080](browser/00-home-3d-workstation-1920x1080.png) · [390×844](browser/04-home-3d-workstation-mobile-390x844.png)
- [x] **08 · Preserve reproducible evidence.** The Codex screenshots and audio capture are stored under [`browser/`](browser/); the Blender renders are under [`blender/`](blender/). Antigravity's verification captures were not overwritten.

## Rebuild commands

Run from the repository root in PowerShell. The first command renders the EEVEE draft without changing the browser GLB. The second creates the final Cycles preview, then exports the model only after the render completes.

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' -b -t 8 --python tools/blender/build_strudel_turntable.py -- --draft-preview docs/design/studio-ui/verification/turntable-3d/codex/blender/turntable-unibody-eevee-draft.png --width 1920 --height 1080 --render-only
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' -b -t 8 --python tools/blender/build_strudel_turntable.py -- --render-preview docs/design/studio-ui/verification/turntable-3d/codex/blender/turntable-unibody-cycles-1920x1080.png --width 1920 --height 1080 --samples 48 --output-glb public/models/StrudelAI.glb
npx tsx test_turntable_glb_contract.ts
```

The Chromium harness writes screenshots to the current directory's `docs/design/.../antigravity` path. This run launched it from the system temporary directory, then copied evidence into the Codex folder above to avoid replacing the parallel agent's files.
