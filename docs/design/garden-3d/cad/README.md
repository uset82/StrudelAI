# Garden bezels and knob caps

[Garden hardware FreeCAD model](garden-hardware.FCStd) contains the revolved outer and inner bezels and the linked cap at each of the five controls. Change **UnitLength** in the Dimensions spreadsheet to resize the turned profiles. The source dimensions are in [parts.json](../parts.json).

[Garden hardware STEP](garden-hardware.step) contains seven solids in millimetres. The outer bezel is 309.6 mm across, the inner bezel is 203.7 mm across, and each cap is 31.8 mm across. The STEP was reopened in FreeCAD and all seven solids validated.

The browser bundle contains the three pivot-centered prototypes in metres. Blender revolves the dimensioned bezel profiles with 224 radial segments, smooth normals, and concentric UVs for the satin finish. React Three Fiber places the five caps from the corresponding DOM dial bounds. The shared geometry is ready for ordinary glTF decoding.

## Rebuild

Run these from the repository root with FreeCAD's Python and Blender 4.5.

```powershell
& 'C:/Program Files/FreeCAD 1.1/bin/python.exe' tools/freecad/build_garden_hardware.py
& 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe' -b --python tools/blender/finish_garden_hardware.py
& 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe' -b --python tools/blender/build_garden_assets.py
& 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe' -b --python tools/blender/build_garden_foreground.py
npx tsx --test test_garden_glb_contract.ts
```
