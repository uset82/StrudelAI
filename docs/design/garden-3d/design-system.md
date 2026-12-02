# StrudelAI — Garden 3D Design System

**Sources of truth:**
- Reference image: `assets/references/garden-target.webp` (1672×941).
- Tokens: `src/lib/studio/gardenDesignTokens.ts`, mirrored 1:1 in `src/styles/garden3d-tokens.css` (enforced by `test_garden_3d_waveform.ts` G3D-T1).
- 3D numbers: `parts.json`.
- Living sheet: `design-system.html`.
- Live mock: `/garden-lab`, dev-only and `notFound()` in production.

**Figma / Claude Design:** the Figma MCP is not authorised in this workspace (run `/mcp` to authorise it), and this session has no tool for publishing a Design System artifact. As the brief's §4 fallback, the design system is reconstructed in the repo from the reference image, the local tokens, HTML/CSS and Playwright captures.

## 1. Principles

1. **One loud object.** The instrument is the only polished, lit thing on screen: brass, glass, a living plant. Panels stay matte forest and quiet.
2. **Brass means touch or commit; chlorophyll means alive.**
   - Brass/amber: hardware controls, the selected note, and commit actions (Apply sound, Apply to Arrange, send).
   - Chlorophyll green: the active tab, play, sounding notes, meters, waveforms and growth.
   - Neither colour is decorative.
3. **Every signal is real.** Meters read analysers. Waveforms are computed from the patch (`renderGenomeWaveform`) or read from a live analyser. An ungrown slot shows a dashed baseline, never an invented wave.
4. **The DOM drives, 3D renders.** Interaction, labels, accessibility and test hooks live in the DOM. The R3F scene draws underneath, aligned to it through the oblique camera.

## 2. Layout (measured at 1672 px)

| Region | Box (px) | Share of width |
|---|---|---|
| Top bar | 0–55 tall, full width | — |
| Project browser | x 12–266, y 70–905 | 15.2 % |
| Instrument card (header, tabs, stage) | x 288–1226, y 70–715 | stage 37.8 % |
| Mutation library (nested card) | x 922–1226, y 182–715 | 18.2 % |
| Variations tray | x 288–1226, y 728–900 | — |
| Strudel chat | x 1238–1660, y 70–905 | 25.2 % |
| Ring (outer brass rim) | Ø 425 px, centre (612, 465) | 25 % |

**Ring geometry, in the radial control's 200-unit frame:**
- sectors r 68–96, 30° slots, 0.9° seams;
- inner brass ring r 64.6–67.4;
- chamber r 64.6;
- rim r 96.4–101.6.
At 1672 px, 1 unit = 2.09 px.

**Knob axes, relative to the ring centre (world units, y up):**

| Knob | x | y |
|---|---|---|
| Tuning | 1.4 | 113 |
| Atonality | −121.5 | 48.4 |
| Release | −124.4 | −37.7 |
| Effect | 114.8 | 50.8 |
| Volume | 119.6 | −37.7 |

**Responsive (production, ZCode G3):**
- ≥ 1600 px: the reference grid.
- 1280–1599 px: narrower side columns.
- < 1280 px: the browser collapses to a rail and the chat becomes an overlay.
- < 900 px: the library moves below the instrument.
- ≤ 480 px: the knobs move into a row under the ring.
- At every size: zero horizontal scroll and 44 px touch targets.

## 3. Tokens

| Token | Hex | Role |
|---|---|---|
| `--g3d-subsoil` | `#0c130f` | recessed wells, inputs, chamber floor |
| `--g3d-loam` | `#101814` | app background |
| `--g3d-canopy` | `#18231d` | panels |
| `--g3d-moss` | `#1d2922` | cards inside panels |
| `--g3d-lichen` | `#223029` | raised controls, hover |
| `--g3d-bark` / `--g3d-seam` | `#2b3a30` / `#35483e` | control borders / 1 px seams |
| `--g3d-brass` / `--g3d-amber` | `#e6a652` / `#f6b765` | hardware, selected, commit |
| `--g3d-chlorophyll` / `--g3d-sprout` | `#7ee058` / `#aee078` | alive: active, sounding, meters, waves |
| `--g3d-bone` / `--g3d-sage` / `--g3d-lichen-text` | `#eef2eb` / `#b9c8ba` / `#8fa293` | text: primary / secondary / tertiary |
| `--g3d-rust` | `#f29789` | errors only |

There is zero cold blue anywhere: `FORBIDDEN_COLD_HEXES` applies, and `garden3dPaletteIsWarm()` is tested.

**Type.** Geist for everything, using tabular figures for readouts. Geist Mono is reserved for real code (DNA source, Strudel). In the reference, the pattern strings and readouts are sans, so mono is not used as a "data" decoration.

| Style | Size / weight | Used for |
|---|---|---|
| Display | 24 / 600 | "Synplant Garden" |
| Title | 18–20 / 600 | "Bass patches", "Strudel chat", "Variations" |
| Body | 15–16 / 500 | rows, buttons, messages |
| Small | 13 / 450 | patterns, captions |
| Caps | 12.5 / 600, +0.1em | only where the reference uses it: PROJECT, CHANNELS, LIBRARY, TUNING… |
| Readout | 17 / 600 | 120 · 01 : 01 · +333 ct |

**Radii:** panel 14 · card 11 · control 8 · segment 7 · pill 999.

**Spacing scale:** 4 6 8 12 16 20 24 32.

**Shadows:**
- `--g3d-shadow-panel`: soft drop plus a 7 % chlorophyll top rim.
- `--g3d-shadow-raised`
- `--g3d-shadow-pressed`
- `--g3d-shadow-brass-glow`

**Motion:**
- `--g3d-ease-snappy` (0.2, 0, 0, 1) and `--g3d-ease-spring` (0.16, 1, 0.3, 1); durations 120 / 200 ms.
- Press state: `:active` scale 0.985.
- `prefers-reduced-motion` turns off idle sway and growth animation.

## 4. Component states

| Component | Idle | Hover | Pressed | Selected / on | Disabled | Focus |
|---|---|---|---|---|---|---|
| Nav tab | sage icon + text | bone text | scale .985 | chlorophyll icon, bone 600, green→amber underline | — | 2 px sprout ring |
| Mode tab (Patches…Perform) | text on subsoil | lichen fill | press | green fill, dark text, brass inset | — | ring |
| Segmented (Gentle/Wild/Chaos) | bark border | lichen | press | amber fill, dark text | — | ring |
| Button, secondary | bark border, canopy fill | lichen | pressed shadow | — | 45 % opacity | ring |
| Button, primary (Apply…) | amber gradient, dark text | lighter amber | press | — | 45 % opacity | ring |
| Patch row | transparent | lichen | press | chlorophyll border + 12 % tint | — | ring |
| Variation slot | bark border | lichen | press | amber border + 12 % amber tint | dimmed, dashed baseline | ring |
| Note sector (3D + DOM hit) | olive `#2c3b23` | `#34462a` + glow | −1 unit travel | brass `#dca857` + warm emissive | — | DOM ring on the sector button |
| Knob (3D + DOM range) | brass cap, green arc to the value | cursor ns-resize | — | dragging: arc brightens | — | DOM ring around the knob |
| LED meter | `#233021` segments | — | — | chlorophyll; top segment amber | dim when unattributable | — |

## 5. 3D materials (from `parts.json`; palette evidence from reference crops)

| Part | Material | Reference evidence |
|---|---|---|
| Brass (rim, inner ring, caps) | `#d89d46`, metal 1, rough 0.26–0.36, spun anisotropy 0.35, env 1.45–2.1 | caps `#c59b53`–`#d3aa62` |
| Selected sector | `#dca857`, metal 0.6, rough 0.36, emissive `#6a3f12` | `#98661e`–`#cc9f57` |
| Sectors | `#2c3b23`, metal 0.5, rough 0.42, clearcoat 0.4 | `#2c3b23` / `#314028` |
| Knurl skirt | `#1a1a0c`, metal 0.35, rough 0.5, knurl normal map | `#1a1a0c` |
| Seed pod | `#ad7d33`, clearcoat 0.6, sheen `#f6b765` | `#ad7d33` / `#e7c482` |
| Leaves | albedo `#3f7a26` → `#8fd055` with veins; instance tint `#265a1e` → `#7fc24c` | `#486205` / `#33470f` |
| Chamber floor | unlit radial `#3d6a1c` → `#050905` | `#4a670e` / `#1b2f02` |
| Moss | `#26481c` → `#55652a` | `#37361f` / `#203013` |

Lighting is a local Lightformer environment with a warm base, top-left key, right strip, front fill and bottom bounce. There is no HDR fetch and no worker. Tone mapping is ACES at exposure 1.08.

## 6. Intentional deviations from the reference

- **Patch names** come from the real genome vocabulary ("Fierce square", "Groove triangle"…). The reference's "Deep analog bass" cannot be produced by the generator.
- **Ungrown A/B/C slots** show a dashed baseline. The reference draws waveforms for sounds that don't exist yet.
- **Kept controls:** these are absent from the reference but required by existing features and tests, and are restyled into a compact strip and footers:
  - seed name / Plant seed / New Seed;
  - grow prompt + Grow 3;
  - track tabs;
  - selected-branch panel (Audition / Favorite / Replant / Apply branch);
  - Branch growth;
  - Stop audition;
  - Reference.
- **The blurred foliage photo in the background corners** is only suggested with soft radial glows. A real asset would be decorative weight with no function. It is open for the user's call.

## 7. Checkpoint status (G2)

| Area | Status | Next round |
|---|---|---|
| Layout, typography, panels, chrome | Matches the reference closely at 1672×941 (`checkpoint/compare-full-1672x941.png`) | Production responsive grid (G3) |
| Ring geometry, sectors, labels, knob placement and values | Matches | — |
| Brass rim and inner ring brilliance | Too dim | Brighter, thicker bezel; gold inner ring; specular sweep |
| Glass chamber | Subtle | Convex-lens rim highlight and soft reflection band |
| Plant style | Dense bush of small leaves | Fewer, larger ovate leaves on the primaries; spiral tendrils; onion-shaped ribbed bulb |
| Sector material | Lighter and flatter than the reference | Darker olive with beveled highlight edges |

Render budget at pass 3: 68 draw calls, 125k triangles (High). Review log: `img2threejs-review-log.md`.
