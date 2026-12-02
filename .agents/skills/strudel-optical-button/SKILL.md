---
name: strudel-optical-button
description: StrudelAI's button system - how to make any button, key, pad, toggle, pill, send/apply action, command row or palette row look like a precision smoked-glass object rather than a web button, and how to render one as a 3D product shot. Use whenever the work adds or restyles a button, CTA, transport key, tab, chip, command input, menu row, or 3D key render, or when someone says the buttons need more style.
---

# Optical button

A key in StrudelAI is not a coloured rectangle. It is a small manufactured object: a deep smoked-glass face set in a clearer base, lit by one broad highlight and one narrow band, with everything else left dark. This skill turns that into three things you can ship: the CSS for the real interface, a Blender render or GLB, and a prompt for an image generator.

Read it beside `strudel-visual-style` (the palette and the material rules). This skill does not add a colour: it says how a key is built and lit.

## 1. The three inputs

Every optical key is defined by three things. In StrudelAI only the first is free:

| Input | Where it comes from |
|---|---|
| **Text** | The label the control already has. Never rename a control to make it look better. |
| **Button colour** | The control's **role** (section 2). The role decides the colour; a colour is never chosen because it looks nice. |
| **Background colour** | The surface the key sits on. Default `--g3d-subsoil` (`#0c130f`). |

## 2. The role decides the colour

| Role | Use for | Body | Base and bevel |
|---|---|---|---|
| **secondary** (default) | tabs, chips, toggles, tools, anything that is not a commit | forest-olive smoked glass, `--g3d-moss` into `--g3d-loam` | `--g3d-lichen` |
| **commit** | the one action a panel is for: Send, Apply, Plant, Grow | deep amber glass, `--g3d-brass-shadow` | brass, `--g3d-brass-deep` |
| **alive** | only while something is sounding, recording or growing | deep green glass from `--g3d-chlorophyll-deep` | `--g3d-chlorophyll-deep` |
| **disabled** | unavailable | canopy glass, no highlights, text at 55% | moss |

Two rules keep this honest. Brass appears only on commit actions. Green appears only on a key that is alive right now: an audition key that is not playing is a plain secondary key.

## 3. Which deliverable

| You need | Read | Tool |
|---|---|---|
| The real button in the app | [references/css-recipe.md](references/css-recipe.md) | [references/optical-button.css](references/optical-button.css) |
| A product render, a hero image, or a GLB of a key | [references/blender-recipe.md](references/blender-recipe.md) | `tools/blender/build_optical_button.py` |
| An image from a generator (concept, marketing, mood board) | [references/prompt-templates.md](references/prompt-templates.md) | the template in that file |

If the request is "make the buttons look better" with no surface named, restyle the keys of the screen the user is looking at with the CSS recipe. Do not start a render.

## 4. The form, in numbers

All ratios are of the key's width in a render and of the key's height in CSS (interface keys are wide).

| Element | Ratio | Why |
|---|---|---|
| Base thickness | 6% (5 to 7%) | enough to read as an object, not a slab |
| Inner face width | 82% (80 to 84%) | a visible base band all round |
| Outer corner radius | 7% | restrained |
| Inner corner radius | 22% | much broader than the outer, so the face reads as molded |
| Pillow fillet | 14% | a broad, continuous transition; tangent to both the face and the base |
| Face rise | 2.8% | slightly raised |
| Face dome | 0.4% | a barely visible convexity |
| Micro-bevel | 1.5% | a precision edge instead of a razor |
| Label height | 9.3%, capped at 62% of the face width | small; long labels shrink and never wrap |

The face must not look like a keyboard keycap: no stepped skirt, no groove between face and base, no stacked outlines. One continuous pillow.

## 5. The light, which is what makes it look real

Three sources and one absence. Every deliverable keeps the same arrangement, so the family holds together.

| Source | Position | What it draws |
|---|---|---|
| **Softbox**, large | above and to the left | one broad white highlight travelling along the upper-left fillet, soft enough to bleed a little onto the face |
| **Strip**, narrow and long | to the side, slightly below or level with the key | a thin bright line down the right-hand fillet and the outer bevel on that side |
| **Fill**, very weak | in front, near the camera | keeps the face from collapsing to black; lights the label |
| **Negative fill** | everywhere else | large dark zones between the highlights. The studio is black. Nothing bounces. |

Light comes from the upper left in the interface too, so the top and left edges of a key are lit and the bottom and right edges are dark, except where the strip lands on the right.

## 6. The camera is fixed

For renders: 90 mm lens on a full frame, 17° away from looking straight down at the key, the key itself turned 14° counter-clockwise so its upper edge rises to the right. The key fills 68 to 76% of the frame width and its centre is the centre of the canvas. There is no floor, wall or shadow. Every render uses these numbers; that is what makes a set of keys one family.

## 7. Spectrum: warm only inside the app

Dispersion is allowed, but only as thin fringes where light bends through the bevel and the sidewalls. The prompt templates offer two variants:

- **In-app** (anything that appears in Home, Studio, Garden or OLED): fringes are amber, yellow-green and an occasional red. No cyan, blue or violet, because the product has a zero-cold-blue rule and a blue fringe on a brass key breaks it.
- **External** (mood boards, marketing, anything outside the product): the full set, still only at the edges.

In both cases at least 80 to 90% of the key stays in its own colour. A rainbow across the face is a failure.

## 8. Checklist

- [ ] Exactly one key per render, centred, uncropped, on its background colour.
- [ ] The face is deep: it reads as smoked glass, not as a pastel or plastic keycap.
- [ ] One broad highlight upper-left, one narrow band on the right, dark zones between. No third highlight.
- [ ] The label appears once, small, off-white, flat (no emboss, outline or glow), and follows the surface.
- [ ] Brass only on commit; green only while alive; no lit colour on an idle key.
- [ ] In CSS: 44 x 44 px minimum, no vertical hover movement, a press travels down by 1 px, focus is a 2 px brass outline, `prefers-reduced-motion` removes the transitions.
- [ ] No forbidden cold-blue value in any computed colour.

## 9. Anti-patterns

A rainbow gradient on the face · neon or glowing edges · an embossed or outlined label · a keycap skirt or a groove around the face · two or three equal highlights · a bright flat face with no depth · a green idle key · brass on a secondary or destructive action · a different camera angle per render · a hover that lifts the key.
