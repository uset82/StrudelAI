# CSS recipe: the optical key in the interface

The stylesheet next to this file, [optical-button.css](optical-button.css), is the 2D translation of the product spec. It uses only `--g3d-*` tokens from `src/styles/garden3d-tokens.css`. A proof sheet with every role and state lives in `docs/design/studio-ui/verification/optical-button/zcode/`.

## 1. How the object maps to CSS

| In the render | In CSS |
|---|---|
| Outer base with micro-bevel and near wall | the element's own background and `box-shadow` |
| The pillow face | `::before`, inset 7.5% of the key height, `z-index: -1` so the label paints above it |
| Softbox highlight on the upper-left fillet | a radial gradient in the face background plus a lit inset edge top-left |
| Strip light on the right | a 1 px lit inset edge on the right and bottom of the face |
| Weak fill | a faint radial sheen on the face |
| Negative fill | a vertical gradient into `--ok-body-deep` toward the near edge |
| Thickness | a 3 px solid shadow under the key (the wall) |
| Label under glass | bone text, no text-shadow, no glow |

Proportions are taken from the key's height because interface keys are wide. A 44 px key shows a 3 px base band, a 15 px outer radius and a 13.6 px inner radius.

## 2. Adopt it in a component

The repo uses CSS Modules. Copy the rules you need into the component's `.module.css` (or import the file from a global stylesheet if the component already has one) and keep the structure:

```tsx
<button className={`${styles.opticalKey} ${styles.opticalKeyCommit}`} type="button">
  Plant seed
</button>
```

- **Role:** add `optical-key--commit` or `optical-key--alive` to the base class.
- **Alive:** toggle `optical-key--alive` only while the control is actually sounding. Set `aria-pressed` at the same time, so the state is available without colour.
- **Sizes:** `optical-key--hero` (56 px) for the one primary action of a screen; `optical-key--square` for an icon key, with an `aria-label`.
- **Icon:** `lucide-react`, 16 px, current colour.
- **Label ghost:** optional. Wrap the label in `<span className={styles.opticalKeyLabel}>`. Chromium and Safari show a faint reflection under the coat; Firefox ignores it.

Before you change any class name, label or attribute on an existing control, grep `tools/*.mjs` and `test_*.ts`: the browser suites select by those strings.

## 3. Commands

A command row is a recessed well, not a button. The well holds a prompt glyph, the input and the commit key at its end.

```tsx
<div className={styles.commandRow} role="search">
  <span className={styles.commandRowPrompt} aria-hidden="true">›</span>
  <input className={styles.commandRowInput} id="command-input" type="text" placeholder="Describe a change, or type / for commands" aria-label="Command" />
  <button className={`${styles.opticalKey} ${styles.opticalKeyCommit}`} type="button">Send</button>
</div>
```

Rows of the palette or menu underneath are `.command-option`: flat glass, 44 px tall, sage text; the selected row gets a brass bar on the left and a brass underline; the shortcut sits in a small subsoil keycap with tabular figures.

When the well has focus its ring turns chlorophyll, which is the existing rule for recessed inputs. Do not move the brass outline there: brass marks selection and the commit key.

## 4. Interaction rules

| State | What changes | What must not change |
|---|---|---|
| hover | the softbox highlight brightens (0.26 to 0.34) | position: nothing lifts |
| active | highlight drops, an inset shade appears, the key travels down 1 px and scales to 0.985, the wall shrinks to 1 px | the label never moves relative to the face |
| focus-visible | a 2 px brass outline 2 px outside the key | the face |
| disabled | no highlights, canopy body, text at 55% | layout |

Every transition uses `--g3d-fast` and `--g3d-ease-snappy`; `prefers-reduced-motion: reduce` removes them.

## 5. Check it

```powershell
node tools/capture-optical-button-sheet.mjs
```

The script opens the proof sheet in headless Chromium (Edge or Chrome), writes `optical-button-sheet.png` at 2x and `sheet-run.json`, and prints:

- `minOptionHeight` is 44 or more.
- `motion.hover` equals `motion.rest`; `motion.active` is greater than `motion.rest`.
- `reducedMotion` is `0s`.
- `coldComputed` and `coldPixels` are empty.

Then open the PNG and look: the key should read as a dark glass object with one broad lit edge upper-left and a thinner one lower-right. If it reads as an outlined pill, the base rim is too strong relative to the face; lower the micro-bevel alpha before adding anything.

## 6. Things that break the look

`backdrop-filter` blur (it lifts the surrounding colour onto the key and costs a compositing layer per button) · a `drop-shadow` glow · an animated gradient · `box-shadow` on `::before` that animates (animate `transform` and opacity only) · a hover `translateY` with a negative value · a second accent colour for "hover" · bold or uppercase labels.
