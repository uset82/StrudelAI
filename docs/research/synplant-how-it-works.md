# How Synplant Works: Research Report

_Scope: Sonic Charge Synplant 1 and 2, including Genopatch.
Research date: 2026-12-03.
Primary source: the official Synplant 2 User Guide, version 2.0.2 (26 pages), read in full.
Secondary sources: the Sonic Charge product page, developer statements, academic papers, open-source projects and community reports, listed at the end.
Each section states how well its claims are verified: **Documented** means a primary source states it, **Reported** means a secondary source states it, **Inferred** means it is my reading of the evidence and the source does not say it explicitly._

_Status: draft. Sections 6 to 10 are still being completed from ongoing research._

<!-- PENDING: 0. Summary -->

## 1. What Synplant is

| Fact | Detail | Source |
|---|---|---|
| Product | Software synthesizer with a "genetic" model of sound design: patches are seeds that grow into plants | User Guide p. 3 |
| Developer | Magnus Lidström (creator), Fredrik Lidström (graphical design and additional development), Andreas Karperyd (art and design concepts); NuEdge Development / Sonic Charge, Stockholm | User Guide p. 22, p. 26 |
| Version 1 | Copyright dates start in 2008; the oldest entry in the change history is 1.0.1 (2009-09-24) | User Guide p. 25 |
| Version 2.0.0 | Released 2023-10-04 with Genopatch, a rewritten audio engine and a new DNA editor | User Guide p. 23 |
| Current guide | Version 2.0.2, dated 2024-08-29 | User Guide p. 23 |
| Formats | VST 2.4, VST3 and Audio Unit 2 on Windows 7 or later and macOS 10.13 or later; a stand-alone application exists only on macOS | User Guide p. 21; product page |
| Price | €149, upgrade from version 1 for €50, three-week trial | Product page |
| Polyphony | Minimum 12 and maximum 36 voices in the default MIDI settings; in Layered mode polyphony is multiplied by the number of active layers | User Guide p. 19, p. 20 |

Version 2 is described as a rewrite rather than an update. The change history lists a rewritten audio engine with new genes, new bulb modes, mono, legato and polyphonic voice modes, tempo sync, automation of every gene, and a JavaScript extension system. Version 1 patches load in a "compatibility mode" that reproduces the old sound "precisely without the DSP improvements of version 2" (User Guide p. 21).

## 2. The model: a seed, twelve branches, forty-eight genes

### 2.1 Seed and branches

Synplant's main view is a dark sphere called the **bulb**. A **seed** sits at its centre and up to twelve **branches** radiate out from it. A ring of twelve note buttons, the **Key Ring**, surrounds the bulb. The User Guide defines the relationship (p. 4):

> "The seed is the core of your sound in Synplant. Drag within the bulb to grow branches from this seed. Each branch has a unique timbre. Closest to the seed, all the branches sound identical to the seed, but the farther out you pull a branch, the more different it will sound."

Branch length is therefore the only sound control on the bulb, and it works as a mutation amount:

- A branch pulled back to the centre sounds exactly like the seed.
- The farther a branch is pulled out, the further its timbre departs from the seed.
- Each branch departs in its own direction, so the twelve branches give twelve different variations of one seed.

**Inferred:** the most natural implementation is that every branch owns a fixed random offset in gene space, and the branch's sound is the seed's genome plus that offset scaled by its length. The User Guide does not describe the formula. It supports this reading by saying that each branch has "a unique timbre" and that dragging one back to its origin restores the seed's sound.

### 2.2 The genes define the seed only

The DNA Editor section adds the rule that makes the model work (p. 13):

> "Observe that the genes control the seed settings only; branches grow randomly."

A patch stores one genome, not twelve. The genome describes the sound at the centre of the bulb. The branches are variations the instrument derives from it, and the DNA Editor draws them as coloured lines fanning out from the genome. The user shapes sound in two different ways:

| Action | What changes | Where |
|---|---|---|
| Drag a branch | The mutation amount of that branch. The genome does not change. | Bulb |
| Edit a gene | The seed's sound, and with it the starting point of all twelve branches | DNA Editor |

### 2.3 Creating new material

| Action | How | Effect | Source |
|---|---|---|---|
| Plant a branch | Click the Seed Button in the centre of the bulb | The selected branch becomes the new seed and twelve fresh branches grow from it | User Guide p. 4 |
| New random seed | Cmd or Ctrl + click the Seed Button | A completely new genome | User Guide p. 4 |
| Clone a branch everywhere | Alt + click the Seed Button | All twelve branches grow identically, so the patch behaves the same across the keyboard | User Guide p. 5 |
| Clone a branch to a position | Alt + drag the branch | Copies that branch's sound to another slot | User Guide p. 5 |
| Replace one branch | Cmd or Ctrl + click a Key Ring button | Grows a new random branch in that slot | User Guide p. 5 |
| Restart from the seed | Fully retract a branch | The branch returns to the seed's sound | User Guide p. 4 |

Planting a branch is the "breeding" step of the model. The user listens to the variations, keeps one by making it the new seed, and then explores a second generation of variations around it. Sound design is a walk through gene space: alternate between exploring the neighbourhood of a seed and committing to a new centre.

The **Atonality** slider controls how far new branches may drift in pitch (User Guide p. 4, p. 7). Low settings produce "more musical and playable" sounds. High settings introduce pitch modulation, and above 50 % notes become "increasingly and randomly detuned, resembling a poorly tuned instrument". The effect is weak on short branches and grows with branch length.

### 2.4 How branches are played

The **Bulb Mode** decides which branches a MIDI note triggers (User Guide p. 5):

| Mode | Mapping |
|---|---|
| Standard | Each branch corresponds to one note of an octave, from C to B |
| Velocity | Each branch responds to a velocity range. The bottom branch answers the highest velocities, 117 to 127 |
| Ranges | Branches map to six-semitone ranges, C to F and F# to B, from the bottom of the keyboard to the top |
| Layered | Several branches sound at once. Atonality detunes the layers, and each active layer multiplies the voice count |

In Standard mode a single patch therefore holds twelve different timbres, one per note of the chromatic octave. The **Rotation Control** moves the assignment around, changing which key triggers which branch without changing any sound.

### 2.5 Performance controls

| Control | Function | Source |
|---|---|---|
| Key Ring | Plays notes without changing branch lengths. In Layered mode its buttons switch layers on and off | User Guide p. 5 |
| Mod Wheel Ring | Controls a chosen target with the mod wheel. The default target, Growth +, makes every branch grow at once, which the guide calls "the classic Mod Wheel action from Synplant version 1" | User Guide p. 5, p. 7 |
| Tuning | Pitch within an octave. A Correct Tuning command retunes the patch automatically | User Guide p. 6 |
| Effect | Reverb amount and stereo panning. Branches on the left of the bulb pan left and branches on the right pan right | User Guide p. 6 |
| Volume | Master volume with a built-in soft clipper | User Guide p. 7 |
| Release | Fade-out time after a key is released | User Guide p. 7 |
| Atonality | Pitch drift allowed when branches grow | User Guide p. 7 |

The mod wheel can also target the filter, envelope time, FM amount, LFO amount, effect or volume (User Guide p. 7, p. 8). Envelope and LFO rates can sync to the host tempo.

## 3. The genome: 48 genes

The User Guide describes the genome as follows (p. 13, p. 14):

> "The DNA spiral contains 48 genes, each represented by a circle on a horizontal line."

> "Synplant's genes are not traditional synthesizer parameters. They have complex relationships and have been extensively tuned to generate useful sounds through random mutations. All gene settings range from 0.0 to 1.0, and virtually all genes have a default setting of 0.5."

Three properties matter for anyone building a similar system:

1. **One range for everything.** Every gene is a number from 0.0 to 1.0 with a default of 0.5, so any gene can be mutated by the same operation.
2. **Genes are not knob positions.** They are abstract controls with tuned, interacting relationships, designed so that random values still give usable sounds.
3. **Random mutation is the design goal.** The gene set was tuned for the case where values change at random, which is what happens when a branch grows.

The tables below condense the gene descriptions in the User Guide (p. 14, p. 15).

### 3.1 Envelope and LFO (16 genes)

| Gene | Role |
|---|---|
| `env_time` | Total duration of the sound. Above 0.9 the sound has infinite duration |
| `env_loop` | Loop time of the envelope. A loop longer than `env_time` means no looping |
| `env_tilt` | Envelope tilt. Low values give a quicker attack and longer decay, high values the opposite |
| `env_kf` | Key follow. Above 0.5 high notes are shorter and low notes longer |
| `vol_atk` | Shape of the volume attack. 0.5 is linear |
| `vol_dcy` | Shape of the volume decay. 0.5 is linear |
| `vol_sus` | Sustain level. Below 0.5 there is no sustain |
| `vol_fade` | Extra fade that starts after the attack. Active above 0.75 |
| `mod_atk` | Shape of the modulation envelope's attack |
| `mod_dcy` | Shape of the modulation envelope's decay |
| `mod_sh` | Sample-and-hold frequency applied to the modulation envelope. Only very high values activate it |
| `mod_vel` | How much velocity affects the modulation envelope. Below 0.1 it has no effect |
| `lfo_rate` | LFO rate |
| `lfo_amt` | Vibrato and tremolo amount. Below 0.5 the two oscillators are modulated in opposite directions |
| `lfo_bal` | Balance between vibrato (0.0) and tremolo (1.0) |
| `lfo_dly` | Delay before the LFO starts. Active above 0.5 |

### 3.2 Oscillators (15 genes)

| Gene | Role |
|---|---|
| `a_form` | Waveform and timbre of oscillator A |
| `a_noise` | Amount of noise mixed into oscillator A |
| `a_mod` | Pitch modulation of oscillator A from the modulation envelope |
| `a_color` | Character of the noise in oscillator A |
| `a_freq` | Pitch of oscillator A. Also affects oscillator B and the filter cutoff |
| `fm_mod` | How much the modulation envelope controls the FM amount |
| `fm_amt` | Amount by which oscillator B frequency-modulates oscillator A |
| `mix_mod` | How much the modulation envelope controls the mix between the oscillators |
| `osc_mix` | Mix between oscillator A and oscillator B |
| `b_form` | Waveform and timbre of oscillator B |
| `b_noise` | Amount of noise mixed into oscillator B |
| `b_mod` | Pitch modulation of oscillator B from the modulation envelope |
| `sub_am` | Sub-oscillator level |
| `b_freq` | Pitch of oscillator B relative to oscillator A |
| `b_sh` | Sample-and-hold rate of oscillator B. Above 0.5 the rate is fixed, below it the rate follows oscillator B's frequency |

### 3.3 Filters and effects (17 genes)

| Gene | Role |
|---|---|
| `flt_type` | Filter type, morphing from band-pass through dual low-pass, serial and parallel, to notch |
| `flt_q` | Resonance |
| `flt_mod` | Cutoff modulation from the modulation envelope |
| `flt_sep` | Distance between the cutoff frequencies of the two filter stages |
| `flt_freq` | Cutoff relative to the frequency of oscillator A |
| `flt_kf` | How the cutoff follows the keyboard. Fixed below 0.25, full key follow above 0.75 |
| `saturate` | Saturation of each voice |
| `rvb_mix` | Dry/wet mix of the built-in effect |
| `rvb_atk` | Envelope on the reverb amount. Active above 0.66 |
| `rvb_len` | Length of the reverb |
| `rvb_damp` | Damping of high frequencies as the reverb decays |
| `rvb_chor` | Chorus amount |
| `rvb_size` | Perceived size of the reverberation space |
| `adj_bass` | Output low shelf |
| `adj_treb` | Output high shelf |
| `adj_pan` | Panning of the branches around the seed |
| `adj_clip` | Gain of the soft clipper applied after the master volume |

### 3.4 Editing genes

The DNA Editor shows the genes as a spiral on the left and as grouped knobs on the right. Right-clicking a gene flips its value, accepts an exact value as text, or resets it to default (User Guide p. 14). In version 2 every gene can be automated in the host and mapped to MIDI controls (User Guide p. 23).

## 4. The synthesis engine

**Inferred from the gene list.** Sonic Charge does not publish a signal-flow diagram. The gene names and descriptions in the User Guide allow the following reading.

- **Oscillators.** Two main oscillators, A and B, plus a sub-oscillator. Each main oscillator has a waveform, a noise layer and its own pitch. Oscillator B can run in a sample-and-hold mode at a fixed rate or at a rate tied to its own pitch.
- **Frequency modulation.** Oscillator B frequency-modulates oscillator A. The FM amount and the oscillator mix can both be swept by the modulation envelope.
- **Envelopes.** One volume envelope and one modulation envelope. They share duration, tilt, loop and key-follow settings. The modulation envelope drives pitch, FM amount, oscillator mix and filter cutoff.
- **LFO.** One LFO that produces vibrato, tremolo or a blend, with an optional delay before it starts.
- **Filter.** Two filter stages with a morphing type, a variable distance between their cutoffs, envelope modulation and key follow. The cutoff is set relative to oscillator A's pitch, so the filter tracks the note.
- **Output section.** Per-voice saturation, a reverb with chorus, bass and treble shelves, a panner that places branches around the seed in stereo, and a soft clipper.

This is a subtractive and FM hybrid with two sound-shaping envelopes. Its distinguishing feature is not the synthesis method but the gene layer on top: the user never touches these sections directly unless they open the DNA Editor.

## 5. Genopatch

### 5.1 What the User Guide documents

Genopatch is the feature added in version 2. The User Guide describes it in three sentences (p. 16):

> "Genopatch is a groundbreaking AI that crafts synth patches from audio recordings. It achieves this by making educated guesses about optimal synth settings, listening to the outcomes, and iteratively refining them to match the reference audio better."

The change history for version 2.0.1 refers to "the neural net in Genopatch" (User Guide p. 23), so at least part of the "educated guesses" comes from a neural network.

### 5.2 The user's workflow

| Step | Action | Detail | Source |
|---|---|---|---|
| 1 | Load a reference sound | WAV or AIFF at any sample rate or bit depth. Samples longer than ten minutes are cut short. Drag and drop is supported | User Guide p. 17 |
| 2 | Choose a segment | At most two seconds of the sample | User Guide p. 16 |
| 3 | Start | Four strands begin to grow upward. Each strand produces a series of candidate patches, drawn as circles | User Guide p. 16 |
| 4 | Listen | Clicking a circle loads that candidate into Synplant for playing. Holding Shift selects without playing a note | User Guide p. 16 |
| 5 | Keep or restart | A strand can be discarded and restarted. Holding Alt while restarting starts from the patch currently loaded in Synplant | User Guide p. 18 |
| 6 | Save | The chosen candidate is saved as a normal `.synplant` patch | User Guide p. 16 |

### 5.3 How the search behaves

The User Guide describes the search as a convergence (p. 16):

> "Initially, the generated sounds may vary widely and not closely resemble the reference sample. However, as the strands grow, they converge toward more accurate solutions, each with unique characteristics. Once a strand reaches the top, it stops growing, as the solutions tend to become increasingly similar."

Height on screen encodes closeness to the reference. The Info panel reports the detected pitch of the reference, the rate at which solutions are tested, and details about the selected solution (User Guide p. 18).

Four practical constraints are documented:

- **It runs locally.** "The entire operation runs on your computer's CPU, requiring no internet connection." It uses all available CPU power but is designed to avoid lagging the system (User Guide p. 17).
- **It can be paused, not saved.** Closing the Genopatch window pauses the search. Closing the project erases every solution found so far (User Guide p. 17).
- **It cannot match everything.** The guide attributes this to "its synthetic nature and the limitations of its 48-gene DNA" (User Guide p. 17).
- **Pitch handling is a choice.** With Correct Tuning off, candidates are tuned so that the C3 key matches the source pitch. With it on, the candidate's pitch follows the pitch detected in the reference (User Guide p. 17).

### 5.4 What the sources do not say

The User Guide does not describe the network architecture, the training data, the comparison between a candidate and the reference, or the update rule behind the strands. The sections below add what developer statements and related research contribute.

<!-- PENDING: 5.5 Developer statements about Genopatch; 5.6 Reading of the algorithm -->
<!-- PENDING: 6. Related research; 7. Open-source projects; 8. Practice; 9. Verified vs inferred; 10. Sources -->
