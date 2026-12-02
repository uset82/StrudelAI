---
description: Export a Blender asset for its target (GLB for the web and R3F, FBX for a game engine, STL for a printer) and prove it by importing it back
argument-hint: "<asset .blend|.glb> [web|engine|roblox|print]"
---

# /blender-ship $ARGUMENTS

Load `.agents/skills/blender-3d-director/references/qa-and-ship.md` first. Nothing ships until it has been imported back and checked.

| Target | Format | Check after import |
|---|---|---|
| web or R3F (the default) | GLB | file size, 1024 px textures, names kept, one node per part |
| Unity or Unreal | FBX | scale 1, bone count, every animation plays |
| Roblox | FBX | under 20k triangles per mesh |
| 3D printer | STL | one closed mesh, walls of 2 mm or more, millimetres |

## web (StrudelAI)

- Export a GLB with modifiers and transforms applied, one node per part, names kept, and textures packed (`img.pack()`).
- Do not use Draco, KTX2 or Meshopt. The app loads models with `useGLTF(url, false, false)` and must not start a Worker on load.
- Keep textures at 1024 px. The Garden budget is ≤ 90 draw calls and ≤ 250k triangles on High (≤ 120k on Low); other scenes follow their own plan.
- Audit the file, then render it:

```bash
BLENDER="C:/Program Files/Blender Foundation/Blender 4.5/blender.exe"
node -e "import('./plugins/dsh-3d-studio/lib/glb.js').then(m => console.log(JSON.stringify(m.auditGlb(process.argv[1]), null, 2)))" <file.glb>
"$BLENDER" -b -noaudio --python tools/blender/blender_studio.py -- report --input <file.glb> --out-dir scratch/3d-qa/<asset>/ship --res 768
```

  Open the renders, or a contact sheet made from them with `tools/blender/contact_sheet.mjs`.
- A GLB under `public/models/` must pass its contract test: `npx tsx --test test_<asset>_glb_contract.ts`.

## engine

1. Export an FBX: mesh, armature and all animations, scale 1, Add Leaf Bones off.
2. Import it back into an empty scene.
3. Play every animation, then print the bone count, triangle count and height.

## print

1. Make one closed mesh: no holes, no inside faces, walls at least 2 mm thick, a flat base.
2. Run the 3D-Print Toolbox checks and fix what fails.
3. Export the STL in millimetres.

## Report

- Both file sizes, source and shipped.
- The counts printed after import, and the audit result.
- Where the file is.
