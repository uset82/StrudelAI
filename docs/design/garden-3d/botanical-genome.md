# Botanical genome — how a sound becomes a plant

The Garden plant is a **reproducible 3D representation of a sound**. The same seed, genome and tone controls
always grow the same plant (`test_garden_3d_geometry.ts` G3D-G4, `test_garden_3d_botanical.ts` G3D-B1).

## 1. Three layers

| Layer | Source | Code |
|---|---|---|
| Skeleton (wood) | seed key (`track:seed`, or the A/B/C candidate id) | `getGardenPlantSkeleton()` in `src/lib/synplant/plantGeometry.ts` (12 branches, one per pitch class) |
| Growth | `radii[12]` per slot: branch drag, Grow, A/B/C families | `twigProgress()`; in 3D, `growthReveal.ts` uniforms |
| Traits | genome + `GardenPatchControls` | `botanicalTraits()` in `src/lib/synplant/botanical/botanicalGenome.ts` |

**The wood never changes shape for a given seed.** It is the same skeleton the DOM hit layer tests against
(`hitGardenPlantBranch`), projected with the same oblique shear (G3D-G3). Traits only shape leaves, roots,
tendrils, moss and glow, so the touch targets never move under the user's finger.

## 2. Sound → plant mapping

| Sound gene / control | Range | Plant trait | Direction |
|---|---|---|---|
| Oscillator `synth` | sine · square · triangle · pink · sawtooth | Leaf shape | ovate (sine, square), lanceolate (triangle, pink), serrated (sawtooth) |
| Filter `lpf` → cutoff `240·36^(1−lpf)` Hz | 180–8640 Hz | Leaf density and size | brighter → more leaves; darker/warmer → broader leaves |
| Track | bass/drums vs. melody/voice/fx | Root depth | bass and drums root deep (sub weight); others scale with darkness |
| Resonance (Q) | 0.5–16 | Tendril curl | more resonance → tighter spirals |
| Effect (`controls.effect` or `room`) | 0–1 | Moss amount, chamber glow | more space → more moss and glow |
| Release (`controls.releaseSeconds` or decay) | 0.02–4 s | Leaf droop | longer tail → leaves bow towards the floor |
| Atonality (`controls.atonality` or `spice`) | 0–1 | Leaf asymmetry | more atonal → less regular leaf angles |
| Branch growth (`radii[i]`) | 0–1 | Extension of branch *i* (pitch class *i*) | the existing Grow semantics: drag outward to mutate further |
| A/B/C candidates | per family | Their own skeleton (candidate id) | switching slots swaps the plant |

## 3. Sound → audio parameters (what the instrument actually changes)

| Control | Audio parameter | Range and curve | Code |
|---|---|---|---|
| Note sector *i* | branch note `C2…B2` (bass/drums) or `C4…B4` | — | `branchNoteName`, `playRingNote` |
| Branch drag (growth) | `evolveBranchGenome(seed, branch, g)`: synth, cutoff, resonance, FM, attack, decay, detune, spice, vowel | g^0.92 interpolation; thresholds at 0.4 / 0.42 / 0.72 | `genome.ts` |
| Tuning | pitch in cents | ±600 ct, linear | `gardenPatchControls.ts` → `resolveGardenPatchControls` |
| Atonality | growth-scaled detuned interval per branch | 0–1 × growth × ±(0.35–1) octave | same |
| Effect | room send + stereo spread | 0–1 | same |
| Release | envelope release (played notes, phrases, Apply) | 0.02–4 s; the drag-hold release stays a 45 ms fade (test contract) | same |
| Volume | post-match gain | −60…+6 dB, −60 = mute | same |
| Mod wheel · Filter + | lowpass `BiquadFilter.detune` | 0–3600 cents (up to 3 octaves), τ = 18 ms | `gardenFilterWheel.ts` |

All ramps use `setTargetAtTime` without restarting oscillators. Nothing creates an AudioContext before a user
gesture (`test-studio-view-browser.mjs` cold-load contract).

## 4. Rendering contract

- Wood and tendrils are built once per seed (`buildPlantWoodFull`, `buildTendrilsFull`), with per-vertex
  `aBranch`, `aBirth`, `aMaturity` and `aAlong` (index-parameterised like `visibleTwigPoints`).
- The shader computes `gardenProgress(uGrowth[branch], birth, maturity)`, which is the same formula as
  `twigProgress` (G3D-B2). Dragging a branch updates one uniform and never rebuilds geometry.
- Leaves are instanced and scale in from their base once the wood passes their attachment point.
