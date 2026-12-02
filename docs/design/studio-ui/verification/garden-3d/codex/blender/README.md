# Garden Blender 4.5 validation

The Garden botanical center now uses a procedural 3D scene authored in Blender 4.5.3. The Blender source exports a complete raised instrument render model and a compact plant-only GLB for the live Garden. The browser keeps the existing HTML/SVG pitch ring and controls so keyboard access, branch hit targets, audio, and the filter wheel remain interactive.

## Validation checklist

- [x] **01. Build the Garden instrument in Blender.** Generate twelve raised pitch sectors, a recessed glass chamber, a forked central plant, a seed pod, five tactile sound controls, and the lower mod/filter controls. Source: [`build_garden_botanical.py`](../../../../../../../../tools/blender/build_garden_botanical.py).
- [x] **02. Review the EEVEE blockout.** Check framing, branch silhouette, readable engraved labels, and 3D control relief at 960 × 540 before the final render.
- [x] **03. Render the final model in Cycles.** Blender 4.5.3 completed a denoised 48-sample render at 1920 × 1080: [`garden-relief-1920x1080.png`](garden-relief-1920x1080.png). The render is captured before export.
- [x] **04. Export self-contained GLBs.** Full instrument: `public/models/garden/garden-botanical.glb` (7.61 MB). Browser plant model: `public/models/garden/garden-plant.glb` (1.75 MB). Materials are embedded PBR materials and no external image or network asset is needed.
- [x] **05. Check asset and render contracts.** `npx tsx --test test_garden_glb_contract.ts` passes: GLB v2 chunks, 12 pitch sectors, five controls, 12 independent branch families, embedded buffers, asset size budgets, and the 1920 × 1080 PNG dimensions.
- [x] **06. Connect the plant-only model to Garden.** `GardenBotanicalGLB` loads the generated model through Three.js/R3F. The DOM still handles pitch selection and branch dragging. Growth data scales the matching branch family, and the previous raster scene remains the no-WebGL fallback.
- [x] **07. Restore the shared app compile.** Rename the colliding `quickStyles` local and fix the JSX fragment delimiter. Import `useState` where the studio bar uses it. `npx tsc --noEmit --incremental false` passes.
- [ ] **08. Finish Chromium browser verification.** Cold audio, pitch, comparisons, branch growth, filter wheel, and tone controls have passed so far. Confirm the no-WebGL case and attach [`browser-results.json`](../browser/browser-results.json) and the Garden GLB screenshot before marking complete.

## Render

![Blender Cycles Garden instrument render](garden-relief-1920x1080.png)

## Rebuild command

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe' -b -t 8 --python tools/blender/build_garden_botanical.py -- --engine CYCLES --render-preview docs/design/studio-ui/verification/garden-3d/codex/blender/garden-relief-1920x1080.png --width 1920 --height 1080 --samples 48
```

## Scope notes

- The Blender image is a model-validation render, not a screenshot of the live browser UI.
- The browser uses the 1.75 MB plant-only export inside the existing recessed center. The pitch ring remains DOM/SVG so its notes and mod-wheel interactions keep their existing behavior.
- A dithered smoked-glass shell is used in both render engines. It adds a real dome and a machined seat; the center's dark backing remains behind the foliage.
