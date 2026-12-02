# Art direction for 3D renders

The look is a decision, not a post-process. Choose it before modeling and keep it until the asset ships. This file holds the recipes behind `tools/blender/style-presets/*.json` and the judgement used to review a render.

Read `strudel-visual-style` for the product palette. This file does not replace it: presets marked repo-safe use those materials and ban cold blue.

## 1. Choose the preset

`blender_style` with no `preset` lists the catalog. Presets are lighting, camera, grade and set, not object materials.

| Preset | Backdrop | Lens / f-stop | Key · fill · rim | Use when |
|---|---|---|---|---|
| `strudel-hardware` | subsoil `#0c130f` sweep | 65 mm · f/3.5 | `#ffe9c4` · `#b9c8ba` · `#f6b765` | the render appears inside Home, Studio, Garden or OLED |
| `grow-subsoil` | subsoil sweep, humid | 50 mm · f/2.8 | `#ffe9c4` · `#b9c8ba` · `#f6b765` | Garden plant, soil, leaf or botanical prop |
| `studio-night` | charcoal `#101312` sweep | 85 mm · f/4 | `#fff1d8` · `#dde4da` · `#ffc98a` | default external product shot |
| `studio-paper` | warm paper `#e7e3da` | 100 mm · f/5.6 | white · `#f4f2ea` · white | light hardware, catalog, packaging |
| `nocturne-brass` | near-black sweep | 100 mm · f/2.4 | narrow warm key · 12 W fill · amber rim | macro detail, exploded stills, mechanism reveal |
| `oled-tech` | near-black sweep | 85 mm · f/4 | tight key · low fill · amber rim | lit screens, firmware, workstation |
| `clay-diorama` | sand `#e9e1d3` sweep | 60 mm · f/8 | 2× soft key · big fill · white rim | concept, cutaway, playful explainer |
| `chrome-futurism` | graphite `#14191c` sweep | 35 mm · f/5.6 | hard white key · cool fill · hard rim | speculative hardware, automotive |
| `film-noir` | none, black | 45 mm · f/2.8 | one hard key · almost no fill · narrow rim | mood still, title frame |
| `daylight-archviz` | none, open sky | 24 mm · f/8 | sun key · sky fill · weak rim | street, building, interior |
| `neon-dusk` | violet-black sweep | 28 mm · f/2.2 | magenta key · amber fill · orange rim | music key art, DJ visuals |

Watts in a preset are relative: the engine scales them by `(0.25 + span²)` so a 0.3 m knob and a 30 m street get comparable exposure.

Rules for choosing:

- Product surfaces inside the app: `strudel-hardware`. Only this one, and do not invent a fifth material.
- Garden assets: `grow-subsoil`. The plant is the only saturated thing in the frame.
- Anything that must read as a real object: `studio-night` or `studio-paper`.
- Macro or mechanism: `nocturne-brass`. It hides nothing and punishes bad edges.
- Non-product exploration: the remaining presets. They are not for Home, Garden or OLED.

## 2. Composition

A render fails at composition before it fails at materials.

- **Subject dominance.** Hero still 55–70 % of the frame; detail 85–100 %; environment 30–50 %. If the object is smaller than that, move the camera; do not crop in post.
- **Camera height.** Product: 10–22° above the base, looking slightly down. Mechanism detail: 5–12°. Architecture: eye height 1.6 m. A desktop object shot at eye level reads as a giant box.
- **Lens by purpose.** 24 mm environment with visible edges, 35 mm context with mild perspective, 50 mm human scale, 65–85 mm product with little distortion, 100 mm macro. A wide lens on a product is a distortion decision, not a framing decision.
- **Negative space.** Leave one quiet third for a title or UI overlay; keep it on the side the key light does not rake across.
- **Floor contact.** Every resting part touches `z = 0` with a visible contact shadow. A floating object is a defect, not a style.
- **Depth of field.** Macro f/2.2–2.8, product f/3.5–5.6, architecture f/8–11. Focus on the hero detail, never on the nearest corner.
- **Sweep, not horizon.** The seamless backdrop exists to remove the floor/wall line. If the line is visible across the object, the backdrop is too small or the camera is too low.
- **One hero angle.** Choose front-three-quarter (30–40° azimuth), and only render the secondary angles for measurement.

## 3. Light

The three-point rig is the default. Everything else is a deliberate removal.

- **Key:** large soft area, upper left, 45° azimuth, 45–55° elevation, 1.1–1.4× the object's largest dimension.
- **Fill:** opposite side, 25–35 % of key energy, larger and softer. Its job is to keep the shadow side readable, not to light the object.
- **Rim:** behind at 160–190° azimuth, 30–45° elevation, narrow (0.4–0.8×), warm for brass and wood, neutral for glass and chrome.
- **Practical:** a screen or LED is its own light. Reduce the rig when the object emits; the rim must stay weaker than the emissive.
- **Daylight:** broad key, high world strength, long soft shadows. Do not add a rim; sky bounce already separates the form.
- **Negative fill:** noir means removing light. `film-noir` keeps a 4 W fill only to avoid pure black.

Adjust one variable per round:

| Goal | Change |
|---|---|
| softer form | key `sizeScale` +0.3, `distance` −0.2 |
| more separation | rim watts +15, rim `sizeScale` −0.1 |
| less flat | fill watts −10 |
| warmer rim | rim hex → `#ffd0a0` |
| cooler fill | fill hex → `#d9e2dc` (never blue) |
| tighter hero | `distanceScale` −0.2 |
| more context | `distanceScale` +0.4 |
| lower angle | camera `elevation` −10 |
| darker mood | exposure −0.1, world strength −0.1 |
| calmer highlights | key watts −10, roughness +0.04 |

Never rebuild the rig because one frame is wrong. Find the one value that explains it.

## 4. Materials

Give every part a procedural Principled BSDF. Values are starting points, not law.

| Material | Base | Metallic | Roughness | Extra |
|---|---|---|---|---|
| CNC brass | `#e3ad5f` | 1.0 | 0.30 | coat 0.15, anisotropy 0.55 |
| satin brass | `#c9a15a` | 0.9 | 0.28 | coat 0.25 |
| forest aluminium | `#1d2922` | 0.45 | 0.44 | fingerprint-resistant, no coat |
| anodised dark | `#171a19` | 0.3 | 0.55 | subtle sheen |
| black lacquer | `#0b0d0c` | 0.0 | 0.14 | coat 0.8 |
| matte elastomer | `#171a19` | 0.0 | 0.62 | — |
| rubber | `#101312` | 0.0 | 0.75 | — |
| smoked glass | `#2b3330` | 0.0 | 0.08 | transmission 0.85, IOR 1.45 |
| clear glass | `#eef2eb` | 0.0 | 0.03 | transmission 1.0, IOR 1.45 |
| hard chrome | `#dfe6e8` | 1.0 | 0.04 | only with art-directed reflections |
| clay | `#c98d6b` | 0.0 | 0.78 | — |
| concrete | `#b8b5ac` | 0.0 | 0.85 | procedural mottling |
| asphalt | `#2f3331` | 0.0 | 0.90 | — |
| leaf | `#4f7a3d` | 0.0 | 0.45 | subsurface 0.35, sheen `#aee078` |
| wood | `#6b4a2e` | 0.0 | 0.50 | object-space noise grain, no image |
| screen emission | `#0d1210` | 0.0 | 0.05 | emission `#8fe3c8` × 2.5 |

Rules:

- Roughness below 0.10 on a large flat clips to white in WebGL and EEVEE. Keep mirror surfaces small.
- Vary roughness by 0.02–0.06 across a surface so it does not look sterile.
- Glass needs something to reflect. A flat-colour world gives a flat grey slab; use a sweep, a rim, and a gradient.
- No image textures on hard-surface parts unless the target cannot hold procedural data.
- Emissive strength 1.5–4.0, never above 6: the core clips and the falloff disappears.

## 5. Grade

- `AgX` is the default view transform. Use `AgX - Medium High Contrast` for product and hardware, no look for clay and archviz, high contrast for noir.
- Exposure usually lands between −0.2 and +0.2. Raise light energy before exposure; exposure raises everything including the background.
- EEVEE Next has no bloom toggle. If halation is required, add a Glare node in the compositor and keep the threshold high.
- White balance: 5200–5600 K daylight, 4600–5000 K night interiors. The preset colours already encode this; do not add a second temperature shift.
- Check the frame at 25 % zoom: if the silhouette and the light direction do not read, the grade cannot save it.

## 6. Style review

Run before showing the user. Each line can fail the render.

- [ ] Squint: the object reads as one shape with one light direction.
- [ ] Palette: two hues plus neutral; no fifth material colour.
- [ ] Highlights: brass and chrome keep detail; nothing clips to pure `#ffffff` except a deliberate specular dot.
- [ ] Shadows: near-black with a green cast, never navy; the shadow side still shows form.
- [ ] Contact: the base sits on the floor with a contact shadow.
- [ ] Reflections: glass and metal reflect the set, not a flat wall.
- [ ] Framing: subject dominance target met; no accidental crop of a functional detail.
- [ ] Reference: compare at 25 % and at full size; the difference list is in `cm`/`mm`, not adjectives.
- [ ] Product fit: `strudel-hardware` or `grow-subsoil` used for in-app surfaces.

## 7. Anti-patterns

Three equal lights · flat frontal key · pure white background · mirror chrome with a white light and no reflection · every edge beveled the same · fog or dust to hide bad geometry · bloom on everything · camera at eye level for a desk object · wide lens on a product · a rim stronger than the emissive screen · a new rig after every bad frame · post-processing a wrong angle · calling a render done without opening the contact sheet.
