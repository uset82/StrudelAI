---
name: fl-studio-daw-ui
description: FL Studio Vectorial Slate DAW UI palette, layout hierarchy, and hardware control rules for StrudelAI.
---

# FL Studio Vectorial Slate — StrudelAI Studio UI

Use these rules for every Studio/DAW surface. Values are locked to `src/components/workstation.css`.

## 1. Locked palette tokens

```css
--studio-canvas: #273239
--studio-well: #263138
--studio-panel: #404c54
--studio-raised: #4e585e
--studio-border: #2c373d
--studio-edge: #727c81
--studio-text: #edf0ed
--studio-muted: #cad1d1
--studio-amber: #f6b765
--studio-green: #aee078
--studio-red: #f29789
```

## 2. Layout hierarchy

- `--studio-canvas` is the workstation floor; `--studio-well` is recessed (meters, inputs, track lanes).
- `--studio-panel` holds racks and toolbars; `--studio-raised` is for knobs, buttons, and fader thumbs.
- `--studio-border` defines 1px seams; `--studio-edge` is the single highlight edge on raised controls.
- `--studio-text` for primary labels; `--studio-muted` for secondary labels and disabled states.
- `--studio-amber` for selected/armed, `--studio-green` for signal/valid, `--studio-red` for clip/error.

## 3. Hard prohibitions

1. Never use `BorderBeam`, `ThinkingOrb`, neon cyan/purple gradients, or vertical hover bounce (`translateY`).
2. Audio level meters must animate ONLY with `transform: scaleY(...)` (`transform-origin: bottom`), never CSS `height`.
3. Numeric readouts (BPM, dBFS, bars, time) must use `font-variant-numeric: tabular-nums`.
