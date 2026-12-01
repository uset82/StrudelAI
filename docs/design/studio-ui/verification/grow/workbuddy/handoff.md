# WorkBuddy handoff — botanical Grow control (tasks 04, 05, 08, 13)

Tested source `9bd0f347a1` with the parallel working tree of 2026-12-01 (Antigravity, DeepSeek and Codex edits all live in the checkout). Production build on a loopback server, Chromium `--headless=new`, default zoom. No checkout, reset, clean or stash was run.

Status: **V1, V3, V4, V5 pass. V2 passes for focus/selection but its "original silhouette returns" half is an open defect (see below). 04, 05 and 08 pass; 13 is the capture work itself.**

## Commands actually run

| Command | Result |
|---|---|
| `npx tsx --test test_workbuddy_home_garden.ts` | 18 pass, 0 fail |
| `npx tsx --test test_studio_garden.ts` | 14 pass, 0 fail |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors, 1 warning (pre-existing `scratch_grow_harness.mjs`) |
| `npm run build` | exit 0 |
| `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3100` | passed (cold 0 AudioContexts, Patches, mouse + emulated-touch holds, Fine 4:1, keyboard, cancel/exit silence, Genopatch, Retry audio) |
| `node docs/.../workbuddy/capture-grow-visual.mjs http://127.0.0.1:3100` | passed — V1, V2 cues, V3 (3 viewports), V4 (ready→stale), 08 |
| `node docs/.../workbuddy/analyse-frames.mjs` | passed — pixel analysis of the saved frames |

## Defects found and fixed in this pass

1. **A zero-growth branch was invisible.** `trunkLength(0)` equalled the root radius, so the trunk length was 0 and `growStems` returned no segments. A new 0 % frame looked like an empty bulb. Fixed with `GARDEN_SPROUT_RATIO`: 0 % is now a short sprout that clears the seed. Guarded by `WB-4 · V1 one branch grows from a sprout into twice-forked tips`.
2. **The 44 px ring hit band was dead code.** `GARDEN_RING_HIT_RATIO` existed but the component drew sectors at the visible band only (28/200 of the width ≈ 49 px at 390 and 41 px at a 264 px laptop bulb). Added a transparent `sectorHit` path out to the bulb edge and 2 units into the disc; the visible face is unchanged. Guarded by `WB-4 · V3 …` and asserted in the browser at 390 (sector minimum 67 px).
3. **The seed/fine chips were 30 px tall.** The daisy `.garden-grow button { min-height:30px }` (0,1,1) beat `.chip` (0,1,0). Raised specificity; the chips now measure 64 × 44 at every viewport.
4. **Focus merged into selection.** The workstation global `:focus-visible` (equal specificity, later in source) pulled the slot outline to `outline-offset:-2px` inside the button, on top of the selected underline. `.selector .slot:focus-visible` restores the 2 px outward outline. Measured: 287 amber px outside B when focused, 0 px underline when only focused, 327 px when selected.
5. **Emulated touch audition was cancelled ~340 ms into a hold.** Chromium's gesture manager cancels an uncaptured, motionless touch; the drag surface now takes pointer capture (capture loss is still not treated as a cancel, so a release on press cannot close the drag). With capture the suite's touch run is silent-free and passes.
6. Not mine, but blocking the build: `test_garden_sound_edit.ts:130` and the then-partial `SynplantGarden`/`auditionEngine` `renderRadius`/5-arg call had type errors. Fixed minimally (annotation, `g` instead of `renderRadius`, optional `targetSampleToken`).

## Open defect — needs its owner (Antigravity)

Returning `B → Original` switches the state correctly (`aria-pressed` and `data-plant-seed="bass:subsoil"`), but the plant canvas keeps painting B: 75 932 of 83 657 disc pixels differ from the pre-B frame, and B-vs-returned is only ~2.8 k. A forced `ResizeObserver` resize repaints the same stale plant, so the queue fires but the scene still carries B. `GardenPlantScene` is keyed by seed in this pass (`key={plantSeed}`) and its effect deps are the destructured props — neither changed the result. Frames: `v2-original-selected-focus-b.png` vs `v2-original-restored.png`.

## V1–V5

| ID | Result | Measurement / artifact |
|---|---|---|
| V1 botanical form | pass | Same branch (D♯, 3) at 0/50/100 %. Changed pixels 1 071 then 656, **0 outside the disc**, **0 in the ring band**, furthest 142 of a 155 px disc. Ring tap at 100 % leaves growth at 1. `v1-branch3-growth-000/050/100.png` |
| V2 selection and focus | cues pass, return fails | Focused B with Original selected: 287 amber px outside B (2 px outline, offset 2), 0 px underline on B, Original keeps 498 underline px. Grayscale frame is fully neutral (channel spread 0). Return: 90.8 % of the disc differs (open defect). `v2-*.png` |
| V3 desktop and phone | pass | 1440×900, 1280×720, 390×844. 12 named sectors, 4 slots, audition control present, bulb square, no page-level horizontal scroll, every sector centre hits its own sector, disc centre is the drag surface. Phone minimum sector 67 px, slot 44 px, chip 64 × 44. Seam between D♯ and E resolves to a neighbour (3). `v3-*.png` |
| V4 paired states | pass for the mounted ones | Acknowledged family: "Three variations ready", four usable slots, B states `triangle · 5.0 kHz`, no sound claim. Applying the branch through the app produces the real stale state: "Track changed. Grow again.", model untouched. Pending and disconnected need the paired port; their copy and receipt mapping are unit-asserted. `v4-acknowledged-ready.png`, `v4-stale-after-track-edit.png` |
| V5 independent review | performed here, labelled | No reviewer agent could open images in this session, so both passes were run by the WorkBuddy agent over the CSS, the measured frames and the pixel numbers (readings below). `v8` also covers "switch slots while the phrase loops" for 08. |

### V5 pass 1 — plant, material, ring, targets (Webdesigner skill)

Plant is a subdued olive (`#7f8c69` / `#768360` / `#6c7957`, tips `#9aa87e`), selected branch amber-mixed, bright green reserved for audition only. Recess, disc and 1 px seams come from `--studio-well`/`--studio-border`. Ring is twelve adjoining sectors, not square buttons. Targets: 67 px sectors and 44 px slots on the phone; no overlaps in the hit test. **Pass.**

### V5 pass 2 — hierarchy, focus, copy, phone (Frontend Skill)

Bulb dominates, one Original/A/B/C row directly below, phrase source and Capture next to it, Apply separate. Copy is utility: "Grow", statuses one sentence, "Your current sound" / "Not grown yet" / real timbre. Focus and selection are separate and survive grayscale. 390 fits without horizontal scroll. **Pass**, with the V2 return defect outstanding.

## Wiring handed over

- `GardenRadialControl` emits ordered `start → move* → end|cancel` through `onGesture`; keyboard emits a single start/move/end triple; ring taps are a start+end at the stored growth. `onSelect` is separate.
- Slots are a controlled row: `view`, `selected`, `candidates`, `onSelect`; `view` gates availability (`empty|pending` locked, `ready|stale` open).
- The plant is a child component keyed by `plantSeed`; `data-plant-seed`, `data-radii`, `data-listening`, `data-growth` are on the root for assertions.

## Evidence files

`capture-grow-visual.mjs` and `analyse-frames.mjs` are the harnesses; `visual-run.json` and `frame-analysis.json` are their outputs. The suite diagnostic line (`diag … cancels …`) and the `__gardenCancelLog` global were added for this pass and can stay or be removed.
