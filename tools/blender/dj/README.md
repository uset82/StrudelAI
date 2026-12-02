# DJ hardware art

Blender 4.5 sources for the DJ mixer platter and rotary cap. The supplied mixer image guides the silhouette and finish. The parts specifications define the physical dimensions in metres. Each scene contains its own procedural materials, lights and top camera.

The browser uses transparent WebP renders. The controls, playhead, position markers, lighting indicators and labels come from the live mixer.

## Rebuild

From the repository root, use fresh scratch output directories.

```powershell
$blender = 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe'
& $blender -b -noaudio --python-exit-code 1 --python tools/blender/dj/build_platter.py -- --out-dir scratch/3d-studio/dj-platter-rebuild
& $blender -b -noaudio --python-exit-code 1 --python tools/blender/dj/build_knob_cap.py -- --out-dir scratch/3d-studio/dj-knob-rebuild

ffmpeg -hide_banner -loglevel error -n -i scratch/3d-studio/dj-platter-rebuild/top.png -c:v libwebp -quality 86 -compression_level 6 -pix_fmt yuva420p scratch/3d-studio/dj-platter-rebuild/platter.webp
ffmpeg -hide_banner -loglevel error -n -i scratch/3d-studio/dj-knob-rebuild/top.png -vf scale=192:192:flags=lanczos -c:v libwebp -lossless 1 -compression_level 6 scratch/3d-studio/dj-knob-rebuild/knob-cap.webp
```

Compare the rebuilt WebP files with the shipped images in `public/images/dj`. The editable compressed Blender scenes are in `scenes`.

## Verify

Run the repository Blender inspector on each scene with its matching parts specification. Review the front, side, top and three-quarter views.

```powershell
& $blender -b -noaudio --python tools/blender/blender_studio.py -- report --input tools/blender/dj/scenes/platter.blend --parts tools/blender/dj/platter.parts.json --out-dir scratch/3d-qa/dj-platter-review --res 768
& $blender -b -noaudio --python tools/blender/blender_studio.py -- report --input tools/blender/dj/scenes/knob-cap.blend --parts tools/blender/dj/knob-cap.parts.json --out-dir scratch/3d-qa/dj-knob-review --res 768
```

The platter is 132 × 132 × 5.9 mm with 18,304 triangles across three parts. The cap and its collar are 22 × 22 × 5.5 mm with 11,520 triangles across two parts. Blender 4.5.3 reopened both scenes and reported zero warnings and 0.0 mm attachment gaps. The supplied web images use EEVEE renders at 64 samples, with transparent backgrounds and the Strudel hardware palette.
