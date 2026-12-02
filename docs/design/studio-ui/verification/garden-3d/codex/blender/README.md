# Garden Blender 4.5 validation

The Garden botanical center now uses a procedural 3D scene authored in Blender 4.5.3. The Blender source exports a complete raised instrument render model and a compact plant-only GLB for the live Garden. The browser keeps the existing HTML/SVG pitch ring and controls so keyboard access, branch hit targets, audio, and the filter wheel remain interactive.

## Validation checklist

- [x] **01. Build the Garden instrument in Blender.** Generate twelve raised pitch sectors, a recessed glass chamber, a forked central plant, a seed pod, five tactile sound controls, and the lower mod/filter controls. Source: [`build_garden_botanical.py`](../../../../../../../tools/blender/build_garden_botanical.py).
- [x] **02. Review the EEVEE blockout.** Check framing, branch silhouette, readable engraved labels, and 3D control relief at 960 × 540 before the final render.
- [x] **03. Render the final model in Cycles.** Blender 4.5.3 completed a denoised 48-sample render at 1920 × 1080: [`garden-relief-1920x1080.png`](garden-relief-1920x1080.png). The render is captured before export.
- [x] **04. Export self-contained GLBs.** Full validation instrument: `public/models/garden/garden-botanical.glb` (7.61 MB). Browser Garden model: `public/models/garden/garden-plant.glb` (2.89 MB, raised ring, chamber, and plant; no duplicate tone knobs). Materials are embedded PBR materials and no external image or network asset is needed.
- [x] **05. Check asset and render contracts.** `npx tsx --test test_garden_glb_contract.ts` passes: GLB v2 chunks, 12 pitch sectors, five controls, 12 independent branch families, embedded buffers, asset size budgets, and the 1920 × 1080 PNG dimensions.
- [x] **06. Connect the 3D Garden model.** `GardenBotanicalGLB` loads the raised ring, chamber, and forked plant through Three.js/R3F. The DOM still handles pitch labels, note selection, branch dragging, and parameter controls. Growth data scales the matching branch family and the active pitch wedge. A WebGL capability probe avoids creating a failing renderer; the raster scene remains the no-WebGL fallback.
- [x] **07. Restore the shared app compile.** Rename the colliding `quickStyles` local and fix the JSX fragment delimiter. Import `useState` where the studio bar uses it. `npx tsc --noEmit --incremental false` passes.
- [x] **08. Finish Chromium browser verification.** Cold entry created 0 AudioContexts, 0 workers, and 0 microphone requests. All twelve notes, Original/A/B/C, drag growth, filter wheel, five tone controls, PAT bass scheduling, and the audible no-WebGL fallback passed. The normal run reports `webgl` and `botanicalModel: loaded`. See [`browser-results.json`](../browser/browser-results.json), [`garden-blender-glb-1440x900.png`](../browser/garden-blender-glb-1440x900.png), and [`webgl-disabled-garden.png`](../browser/webgl-disabled-garden.png).

## Render

![Blender Cycles Garden instrument render](garden-relief-1920x1080.png)

## Rebuild command

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' -b -t 8 --python tools/blender/build_garden_botanical.py -- --engine CYCLES --render-preview docs/design/studio-ui/verification/garden-3d/codex/blender/garden-relief-1920x1080.png --width 1920 --height 1080 --samples 48
```

## Scope notes

- The Blender image is a model-validation render, not a screenshot of the live browser UI.
- The browser uses the 2.89 MB raised Garden assembly export. DOM/SVG note labels and hit targets remain interactive over the Blender ring so note audition, keyboard access, growth, and mod-wheel behavior keep working.
- A dithered smoked-glass shell is used in both render engines. It adds a real dome and a machined seat; the center's dark backing remains behind the foliage.
