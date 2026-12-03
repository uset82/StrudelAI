# Living Neural Network specimen

The workshop mesh comes from the supplied `NEWCHANGES/Neural_Tree_8_Views/ARNONEURO.glb` and its front and side reference images. The Blender script joins surface seams, reduces the mesh, grades the albedo, and preserves the supplied surface detail in a compact normal map. A roughness map softens reflections on the greens. The same camera frames the still and the live neuron marks.

## Rebuild

```powershell
$blender = 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe'
$out = 'scratch/3d-studio/ssnn-specimen-next'
& $blender -b -noaudio --python-exit-code 1 --python tools/blender/ssnn/build_neural_specimen.py -- --out-dir $out
ffmpeg -i "$out/hero.png" -c:v libwebp -quality 90 "$out/neural-specimen.webp"
& $blender -b -noaudio --python tools/blender/blender_studio.py -- report --input "$out/neural-specimen.glb" --out-dir "$out/qa" --res 768 --preset-json tools/blender/style-presets/grow-subsoil.json
```

Open `neural-specimen.blend` to adjust the lighting or inspect the packed mesh, material and camera. The hero still is 1152 × 768 at 64 EEVEE samples and uses a textured forest sweep, matte moss, and a concentrated amber glow around the resin veins. The model measures about 34.5 × 21.5 × 16.5 cm in Blender and retains the two lobes of the source sculpt. Several fine leaves and buds are faceted at the web level of detail.

Review the front, side, top, and three-quarter renders before copying the GLB, the WebP and the anchors JSON into `public/models/ssnn/` together. Each point in the JSON lies just above the specimen surface in Three.js metres. Its matching `uv` starts at the top-left corner of the still. The 960 points group into 32 layers of 30. Extending or reframing the image calls for regenerating the anchors.

```powershell
npx tsx --test test_ssnn_specimen_glb_contract.ts
```
