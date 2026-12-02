# StrudelAI — Interactive 3D Musical Instrument & Workstation (`mainidea.md`)

## Core Vision

**StrudelAI** (`strudelzeroai.canner.app`) transforms natural-language prompts into **real, live-coded algorithmic music** performed through a **functional 3D direct-drive turntable-synthesizer workstation** in the browser.

We are not building a static 3D illustration or cosmetic animation. Every physical hardware element on the 3D workstation—spinning 180g vinyl platter, articulated solid-brass tonearm, tilted widescreen OLED live-coding monitor, six machined brass rotary encoders, pitch fader, and five illuminated mechanical stem pads—is directly coupled to the real **Strudel + Web Audio API** engine.

## Three Unified Studio Modes

1. **Performance Mode (Home — 3D Turntable-Synthesizer Workstation):**
   - Modular 21-object `public/models/StrudelAI.glb` built in **Blender 4.5 + Python** and rendered via **Three.js + React Three Fiber v9 + Drei v10**.
   - Integrated **OLED Display** (`<Html transform occlude>` on `OLED_Display`) running a live **CodeMirror 6** editor, `CODE / MIX / ARRANGE / GARDEN` tabs, real 16-band logarithmic FFT spectrum (`32 Hz – 16 kHz`), stereo `L/R` & `MASTER` meters, `Play / Stop / Record`, and `BPM / KEY / BARS` selectors.
   - Real-time physical manipulation:
     - `Pad_Drums`, `Pad_Bass`, `Pad_Melody`, `Pad_Voice`, `Pad_FX`: tactile `-2.5mm` key travel toggling independent Superdough stem orbits (`11..15`) with live stem-RMS LED glow.
     - `Knob_Level`, `Knob_Filter`, `Knob_Resonance`, `Knob_Delay`, `Knob_Reverb`, `Knob_Room`: vertical-drag brass rotary encoders (`-135°..+135°`) driving zipper-free Web Audio master DSP (`GainNode`, `BiquadFilterNode`, safety limiter) and Strudel `.delay()`, `.room()`, `.size()` sends.
     - `Pitch_Fader`: vertical `-8%..+8%` pitch/tempo slider with `0%` center detent.
     - `Platter`, `Vinyl_Record`, `Center_Weight`, `Strobe_LED_Ring`, `Tonearm`: inertial rotation proportional to `BPM × (1 + pitchRatio)`, beat-locked emerald strobe pulse, and smooth tonearm lift/swing/park kinematics.
2. **Producer Mode (`Arrange` / `Code` / `DJ` / `SSNN` / `Voice` / `Hub`):**
   - Full 16-bar multi-lane timeline DAW, live Strudel multi-track rack, mixer drawer, and **Grow-palette 3D Strudel Chat Dock** (zero cold blue).
   - Shared single source-of-truth session synced between Home 3D Performance Mode and full Studio views (`Open Studio ↗`).
3. **Sound Garden Mode (`Synplant Garden · Grow`):**
   - Botanical dark-moss, chlorophyll emerald, and brushed-brass timbre mutator and patch library unified visually with the 3D workstation and Grow-palette chat dock.

## Visual Language (Locked Grow & Anodized Hardware Palette — Zero Cold Blue)

Defined centrally in [growThemeTokens.ts](file:///d:/Proyectos/StrudelAI-main/StrudelAI-main/src/lib/studio/growThemeTokens.ts):
- Subsoil / OLED Glass: `#0b110e`
- Ground / Studio Floor: `#101814`
- Recessed Chambers: `#16211b`
- Tactile Surfaces / Anodized Chassis: `#1d2b23` (`#1d2922`)
- Raised Aluminum Keycaps / Headers: `#26372e`
- Olive Canopy (User Bubbles / Active Pills): `#394a37`
- Precision 1px Seams: `#35483e` + specular rim `inset 0 1px 0 rgba(196, 227, 138, 0.14)`
- Chlorophyll Emerald (Live LEDs, CODE Tab, Low/Mid Spectrum): `#7ee058`
- Vacuum-Tube Amber & CNC Brushed Brass: `#f6b765` / `#e6a652`
- Warm Ivory & Botanical Sage Typography: `#eef2eb` / `#b9c8ba`

## Official Technology Stack & Documentation References

| Layer | Technology | Reference |
|---|---|---|
| Frontend & Routing | Next.js 16 + React 19 + TypeScript | https://nextjs.org/docs |
| 3D Rendering | Three.js (`three`) | https://threejs.org/docs/ |
| Declarative 3D Interaction | React Three Fiber v9 (`@react-three/fiber`) | https://r3f.docs.pmnd.rs/ |
| 3D HTML Monitors & Studio Helpers | Drei v10 (`@react-three/drei`) | https://drei.docs.pmnd.rs/ |
| Procedural Industrial 3D CAD | Blender 4.5 + Python (`bpy`) → glTF 2.0 (`.glb`) | https://docs.blender.org/manual/en/latest/addons/io_scene_gltf2/ |
| Live Coding Music Engine | Strudel (`@strudel/core`, `@strudel/webaudio`, `superdough`) | https://strudel.cc/ |
| Real-Time Audio DSP & Recording | Web Audio API (`AudioContext`, `BiquadFilterNode`, `AnalyserNode`, `MediaRecorder`) | https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API |
| Shared State Synchronization | Zustand v5 (`zustand`) | https://zustand.docs.pmnd.rs/ |
| Embedded Live Code Editor | CodeMirror 6 (`@codemirror/*`) | https://codemirror.net/docs/ |
| AI Music Agent Orchestration | OpenRouter Agent SDK (`@openrouter/agent`) + Deterministic Fallback | https://openrouter.ai/docs |
| Design System Governance | `uset82/webdesigner` + `.agents/skills/*` | `.agents/skills/webdesigner/SKILL.md` |

## Garden 3D — "Don't just generate music. Grow it." (Botanical DNA instrument)

The Garden is a **living, playable botanical synthesizer**. It is not a picture of one.
- The brass-rimmed, anodised-olive instrument holds a chromatic ring of 12 note sectors around a glass chamber where a procedural plant grows.
- **Every plant is a reproducible 3D representation of a sound.** The same seed, genome and controls always grow the same plant.
- The pitch branches are the sound's mutation paths. Dragging a branch outward mutates the sound further; dragging it back returns toward the Original.

| Plant | Sound |
|---|---|
| Seed pod | the original sound (parent genome) |
| Roots | sub and fundamental weight |
| Branches (12, one per pitch class) | mutation paths; length is growth (0..1) |
| Leaves | harmonic / brightness exploration (cutoff, harmonics; shape follows the oscillator) |
| Curvature | modulation depth (FM) |
| Asymmetry | atonality |
| Glow and moss | effect / space |
| Motion and luminance | real audio energy and rhythm (analysers and scheduled haps) |

A chat request such as "Give this bass more sub punch and make it warmer" flows through:
1. AI interpretation, validated and clamped;
2. `biasOverrides` + `GardenPatchControls`;
3. deterministic A/B/C growth (new branches animate);
4. audition;
5. Apply sound, or Apply to Arrange.

Nothing changes the project until the user applies it. Details: `docs/design/garden-3d/` and `docs/GARDEN_3D_AGENT_PROMPTS.md`.
