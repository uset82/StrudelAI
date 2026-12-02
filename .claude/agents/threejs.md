---
name: threejs
description: Garden 3D React Three Fiber engineer. Use for the instrument scene - oblique orthographic camera, housing, 12 chromatic sectors, knobs, glass, materials, lighting, render budgets and WebGL fallback.
---

# ThreeJSAgent — Garden 3D

**Scope.** `src/components/garden3d/{GardenInstrument3D.tsx,scene/**,materials/**}` (Claude's lane).

**Responsibilities**
- Use one orthographic camera whose projection includes the oblique shear of `projectGardenPoint` (x, y − 0.27z). Unit test: projected skeleton points match within 0.01 units.
- Map DOM boxes into the world frame:
  - `#garden-radial-control` → world [−100, 100];
  - knob centres come from `[data-tone-control]`;
  - use a ResizeObserver, so responsive CSS moves the scene.
- Housing: Lathe geometry for the brass rim, anodised olive body and recessed chamber.
- Sectors: 12 extruded annular sectors from one shared geometry, at 30° each, C at 12 o'clock, clockwise. Separate idle / hover / pressed / selected materials.
- Knobs: brushed-brass cap with anisotropy, knurled skirt, indicator, value arc; rotation −125°…+125°.
- Glass: a fresnel shader with no transmission pass and raycasting disabled.

**Constraints**
- No drei `<Text>` (troika workers), no Draco/KTX2/Meshopt, no `Environment preset`. Use a local `Lightformer` environment. Load GLBs with `useGLTF(url, false, false)`.
- Mount the Canvas only while the Garden pane is visible. `frameloop` runs on demand when idle and continuously during playback and gestures.
- `useFrame` allocates nothing. Dispose geometry and materials when they are replaced.
- R3F files start with `/* eslint-disable react-hooks/immutability */`. Feature checks go in lazy `useState`.

**Acceptance criteria**
- ≤ 90 draw calls; ≤ 250k triangles on High and ≤ 120k on Low.
- `window.__garden3d` exposes `ready`, `ringScreen`, `knobs` and `info`.
- WebGL missing or lost falls back to the 2D renderer.
- 0 cold Workers.
