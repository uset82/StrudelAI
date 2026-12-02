# Command modes

One contract, six deliverables. Load `blender-3d-studio/SKILL.md` first; this file is the per-mode recipe.

Every mode uses the same loop: build → preview → inspect → fix (max 3 rounds) → report. The differences are the defaults, the acceptance checklist and the deliverable.

## `scene` — build a 3D environment

**Use when:** a place, set, street, interior, landscape or diorama.

**Defaults:** ground 15 × 15 m, camera at eye height 1.6 m, 24 mm lens, `daylight-archviz` unless a mood is named, 1280 × 800 preview.

**Steps**

1. Ground plane and a scale reference: a 1.7 m figure or a 2 m door, hidden in the final render.
2. Blockout masses first (buildings, terrain, furniture), then the hero element, then set dressing by rule (array, scatter with fixed seed).
3. Materials: two hues plus neutrals; one accent only on the focal object.
4. Lights and camera from the preset; sun direction consistent across the frame.
5. Render wide + one detail, inspect both.

**Acceptance:** horizon believable; no floating props; shadows agree; the hero reads at thumbnail size; the scale reference matches the intended size.

## `model` — create an editable 3D asset

**Use when:** a prop, product, machine, vehicle, piece of furniture, or any single asset.

**Defaults:** real metres, origin at base centre, Z up, named parts, neutral QA grey first and a look preset after.

**Steps**

1. Write `parts.json` (see `blender-3d-workflow`) or the design-doc dialect; validate it with `blender_parts`.
2. One part per script for complex assemblies; a single script for simple props.
3. Primitives + modifiers: bevel hard edges, mirror symmetry, array repeats; recalculate normals.
4. Materials with real values; pack textures.
5. `blender_inspect` at 768 px with `front, side, top, three_quarter`; open the contact sheet.
6. Turntable review (240 frames, 30 fps) for anything that ships.

**Acceptance:** size within 5 mm of spec; attachments 0 mm; no floating or intersecting parts; named nodes; clean normals; budget met.

## `animate` — rig and animate a character or object

**Use when:** motion is the deliverable, or an asset needs a rig.

**Defaults:** 30 fps, 5–8 s loop (or the stated duration), EEVEE preview, H.264 MP4 when `ffmpeg` is available.

**Steps**

1. Write the shot list or motion brief: what moves, when, how fast, camera behaviour.
2. Build or import the rig: named bones/controls, constraints, normalized `0..1` controls where the mechanism allows.
3. Check ground contact, foot slide, interpenetration, centre of mass.
4. Three pose tests (extreme poses) before any keyframe polish.
5. Animate, then render a low-res sequence — not one still — and inspect several frames plus a contact strip.
6. Only then render the final.

**Acceptance:** loop start/end match; no foot slide or mesh tearing; timing readable; camera move motivated; preview approved.

## `product` — cinematic product visualization

**Use when:** the shot sells an object.

**Defaults:** `strudel-hardware` for surfaces inside the app, `studio-night` for external work, 85 mm, f/4, 1600 × 1000, EEVEE preview then Cycles final.

**Steps**

1. Import or build the hero; place it on the sweep with a contact shadow.
2. Apply the preset (`blender_style` in DSH, `blender_studio.py style` elsewhere).
3. Compose: subject 55–70 % of the frame, one hero angle, negative space on one side.
4. Preview; judge composition, light direction, material read; change one variable per round.
5. Approve, then Cycles with denoising; open the final at full size.

**Acceptance:** one light direction; no clipped whites; palette of two hues plus neutral; contact shadow; product surface uses a repo-safe preset.

## `render` — lighting, cameras and final output

**Use when:** the scene exists and needs the shot finished.

**Defaults:** 1920 × 1080, Cycles GPU with denoising after approval, 128 samples, PNG.

**Steps**

1. Verify lights and camera before samples: exposure, white balance, focus distance.
2. Render a 768 px preview with the final framing and grade.
3. Fix lighting one variable at a time; re-preview.
4. Final render; inspect at 100 % for noise, fireflies and banding.
5. Report engine, samples, resolution and render time.

**Acceptance:** final matches the approved preview; no visible noise; histogram healthy; nothing important cropped.

## `fix` — inspect and improve an existing project

**Use when:** a `.blend` exists and something is wrong.

**Defaults:** preserve the existing look; change only what the complaint requires; save a new version.

**Steps**

1. Copy the file first; never edit in place.
2. Run `blender_inspect` / `report` without shifting the camera; list every defect in `cm`/`mm`, ranked by consequence.
3. Fix the largest cause, re-render the same view, compare before/after.
4. Close the list, then stop; do not rebuild the scene to hide one defect.

**Acceptance:** the reported complaint is resolved; no new defect; before/after renders shown; new file version saved.
