---
name: strudel-visual-style
description: StrudelAI's visual design language for 2D chrome and 3D hardware - the forest-olive anodized, CNC brass and chlorophyll material system, style dials for choosing a direction, tactile control recipes, and the review checklist that keeps a surface reading as a physical instrument rather than a web app. Use for any UI, stylesheet, panel, render or product-shot decision.
---

# StrudelAI Visual Style

Use this whenever the work changes how StrudelAI **looks**: a panel, a stylesheet, a 3D material, a render, a product shot. It sits beside the two skill families the repo already has: `webdesigner` / `fl-studio-daw-ui` (the craft rules) and `blender-3d-workflow` (the 3D pipeline). This skill is the **voice**: it decides what a surface should be made of before anyone writes a rule or a shader.

## 1. The thesis, in one sentence

**A matte forest-anodized instrument with machined brass where the hands go, and chlorophyll light only where sound is alive.**

Everything below follows from that sentence. When two options both satisfy the craft rules, pick the one that is more true to it.

## 2. Materials, not colours

Hierarchy comes from what a surface is made of, never from hue. Four materials cover the whole product:

| Material | Role | Tokens | Reads as |
|---|---|---|---|
| **Subsoil** | the deepest recess: wells, inputs, LCD strips, the instrument floor | `--g3d-subsoil #0c130f` | OLED glass |
| **Forest aluminium** | panels, cards, toolbars: matte, slightly olive | `--g3d-loam #101814` · `--g3d-canopy #18231d` · `--g3d-moss #1d2922` · `--g3d-lichen #223029` | anodized, fingerprint-resistant |
| **CNC brass** | anything the hand commits with: Send, Apply, Plant, Grow, active underline | `--g3d-brass #e6a652` · `--g3d-amber #f6b765` · `--g3d-brass-deep #b9823d` · `--g3d-brass-shadow #6b4a1f` | machined, warm, with a specular top rim |
| **Chlorophyll** | light that means *alive*: a sounding voice, a lit meter, growth, the active tab | `--g3d-chlorophyll #7ee058` · `--g3d-sprout #aee078` · `--g3d-chlorophyll-deep #4f9a32` | bioluminescent |

Type is **bone** `#eef2eb`, **sage** `#b9c8ba`, **lichen** `#8fa293`. Faults are the only **rust** `#f29789`.

**Zero cold blue.** These hexes are forbidden everywhere and scanned by tests: `#0e1218 #151922 #11161d #191f28 #1a2029 #262d37 #20262d #2b333c #303640 #0f1319 #181d25 #0d1117 #0b0f14 #afb6c0 #9aa4b0`. Never introduce a blue, cyan or purple hue, including in gradients and shadows. Shadows are near-black with a green cast (`rgba(3, 8, 5, …)`), never navy.

Read tokens from `src/lib/studio/gardenDesignTokens.ts` or `src/styles/garden3d-tokens.css`. Never retype a palette hex inline.

## 3. Style dials: choose the direction before styling

Write these three lines down before touching CSS or a shader, then hold to them. They are the contract a reviewer checks.

- **Variance (1–10)** — how far the layout departs from a plain grid. StrudelAI chrome is a **3**: one clear grid, panels where a panel is an object. Home's hero may go to **5**.
- **Motion (1–10)** — StrudelAI is a **3**. Motion is feedback (a press, a meter, a tab change), never decoration. The only ambient motion is light that means sound.
- **Density (1–10)** — Studio and Garden are a **7**: a cockpit, but every control earns its place. Home is a **3**.

Then pick one **material mood** for the session and keep it:

| Mood | When | Recipe |
|---|---|---|
| **Hardware** (default for Studio) | transport, mixer, Garden panels | forest aluminium panels, brass commit keys, chlorophyll meters, 1 px seams, rim light on raised edges |
| **Glass** (OLED, readouts, LCD strips) | anything showing live values | subsoil well, inset shadow, tabular mono figures, a faint top sheen |
| **Botanical** (Garden stage) | the instrument itself | deep recess, olive sector ring, brass knob caps, a single green leaf accent; the plant is the only saturated thing |
| **Warm minimal** (Home) | the landing composition | loam floor, one brass primary action, emerald reserved for the word *Strudel* and the LIVE badge |

Two rules that keep moods from blurring: brass is never used decoratively, and chlorophyll is never used for a static, idle state.

## 4. Tactile control recipes

A control should look touchable before it is touched.

**For any button, key, pad, tab, command row or palette row, build it as an optical key:** `strudel-optical-button` holds the form, the light and the CSS, and the role decides the colour (secondary, commit, alive). The two key recipes below are its summary; when they differ from that skill, that skill wins.

- **Brass key (commit):** `linear-gradient(amber, brass)` face, `inset 0 1px 0 #ffe0ae` top highlight, `0 2px 0 brass-shadow` foot. Press: `translateY(1px) scale(0.985)` and swap the highlight for `inset 0 2px 6px rgba(0,0,0,.45)`. Never a vertical hover bounce.
- **Olive key (secondary):** lichen face, `var(--g3d-shadow-raised)` (a 1 px bone top rim over a 1 px black foot). Press as above.
- **Recessed input:** subsoil, `inset 0 2px 5px rgba(0,0,0,.5)`, seam border. Focus adds a chlorophyll ring, not a recolour.
- **Segmented meter:** chlorophyll segments lit by `transform: scaleX/scaleY` or opacity only, amber for the top segments, an amber peak-hold tip. Dim when the source is unavailable, and say why in `title`; never animate `width`/`height`, never fake a level.
- **Pill (status):** canopy fill for a user state, chlorophyll fill only while alive, rust only for a fault.
- **Selected vs focused:** selection is an amber edge plus a persistent inset underline; focus is its own 2 px amber outline outside the control. Both must survive grayscale and `prefers-reduced-motion`.

Targets are **44 × 44 CSS px minimum** at every breakpoint, and every animated surface carries a `prefers-reduced-motion: reduce` block.

## 5. Making 2D chrome read as 3D hardware

The chrome does not need WebGL to feel physical. Depth comes from three things used consistently:

1. **Elevation by rim, not by shadow.** A raised surface gets `inset 0 1px 0 rgba(238,242,235,.06)`; a recess gets `inset 0 2px 5px rgba(0,0,0,.45)`. Drop shadows only separate panels from the floor (`0 18px 44px rgba(3,8,5,.46)`).
2. **A single light direction.** Light comes from the upper left. Highlights on top edges, shade inside recesses, the peak LED on the right end of a meter. Never mix.
3. **One specular moment per surface.** The brass key highlight, the glass sheen on an LCD (`linear-gradient(115deg, #ffffff0d, transparent 38%)`). More than one reads as plastic.

Type: Geist for UI, **Geist Mono with `tabular-nums` for every number that changes** (BPM, dB, Hz, cents). Labels are sentence case; only section eyebrows and the LIVE badge are caps with tracking. Icons are `lucide-react`, one weight, never recoloured per state except to brass or chlorophyll.

## 6. Making 3D read as the same product

The Blender asset and the chrome must look like one object. Shared values live in `gardenDesignTokens.ts` under `GARDEN3D_MATERIALS`:

- **Brass:** metalness 1.0, roughness 0.3, anisotropy 0.55, clearcoat 0.15, colour `#e3ad5f`. Avoid mirror roughness under 0.10 with near-white albedo: it clips to jagged white in WebGL. Use warm satin metal and off-axis strip lights instead.
- **Olive aluminium:** metalness 0.45, roughness 0.44, colour `#1d2922`.
- **Sector ring:** `#253328`, metalness 0.38, roughness 0.52; hover `#2f4033`.
- **Leaf:** `#5fae3c` with sheen `#aee078`; the only saturated material in the scene.
- **Recess / knurl:** `#0b120e` and `#141d18`, low metalness, rough.

Lighting for a product shot: a seamless subsoil backdrop, one large soft key at 45° left, a half-strength fill on the right, a warm rim behind. Camera 35–85 mm. Change **one** variable per round. Render EEVEE previews, Cycles finals with denoising.

## 7. Review checklist

Run this against a screenshot before calling a surface done. Each line fails the pass if unmet.

- [ ] **Materials:** every surface is one of the four. No fifth colour, no gradient that is not brass or glass.
- [ ] **Cold blue:** zero forbidden hexes in computed `color`, `background-color` and `border-*-color`.
- [ ] **Brass discipline:** brass appears only on commit actions and the active underline.
- [ ] **Chlorophyll discipline:** green appears only where something is alive; an idle screen has no lit green except the LIVE badge.
- [ ] **Light direction:** highlights top-left, shade in recesses, consistent across the whole frame.
- [ ] **Numbers:** every changing value is tabular mono; nothing jitters as it updates.
- [ ] **Targets:** every interactive control is at least 44 × 44 at 390 × 844.
- [ ] **Focus and selection:** distinguishable in grayscale; both visible at once.
- [ ] **Motion:** every animated surface honours `prefers-reduced-motion`; no vertical hover bounce; meters transform-only.
- [ ] **Scroll:** zero horizontal page scroll at 390, 1280, 1440 and 1920.
- [ ] **Thesis:** squint at the frame. Does it read as one matte instrument with brass where the hands go? If any region reads as "a web card", that region is wrong.

## Garden reference pass

Use [the botanical synthesizer reference](../../../assets/references/garden-target.webp) when editing Garden → Grow. At 1672×941 the reference has a single 56 px Studio bar, a 424 px note ring centered near (612, 465), and a full-width Variations tray below the ring and mutation library. At compact widths the library opens as a drawer. See the [design measurements](../../../docs/design/garden-3d/parts.json) for the hardware scale.

Recheck the live route at 1672×941, 1920×1080, 1440×900, 1280×720 and 390×844. Use a reference-versus-live screenshot and inspect the ring, two control columns, tray, and chat. Preserve the shared DOM hit geometry and make tonal auditions after a user gesture. Run the audio checks in a hardware-accelerated browser and verify the SVG fallback with WebGL disabled.

## 8. Anti-patterns (revise on sight)

Cards with thick borders on every region · decorative gradients behind routine UI · a lit green LED on an idle state · brass on a secondary or destructive action · navy or slate shadows · more than two typefaces · icons recoloured per state · meters that animate `height` · a hover that lifts the control upward · saturated green as a brand colour on static chrome · any blue, cyan or purple hue, however small.
