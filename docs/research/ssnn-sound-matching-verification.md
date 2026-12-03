# SSNN sound matching verification

Open **SSNN → Match sound**, choose an isolated synth note or drum hit, and select up to two seconds. Use **Find matches** to compare the original with playable candidates. Edit a candidate's genes, audition and plant a variation, then apply it to a mixer column. **File → Save SSNN preset** keeps the patch, and **File → Save session** keeps the patch with the rest of the Studio project. An IDE connection is optional. [Accepted implementation plan](https://chatgpt.com/space/page_769341f0d65c8191b5fdbe50fadc85fc)

## 1. Reference and benchmark

- [x] **1.1 Document the reference workflow.** The manual and demo chapter markers establish the steps from sample trim to a playable patch, gene edits, branch audition, and saving. SSNN uses its own synthesis parameters and preset format. [Research notes](./synplant-how-it-works.md) · [Official manual](https://cdn.soniccharge.com/public/Synplant%20User%20Guide.pdf#page=16) · [Matching chapter](https://www.youtube.com/watch?v=rN7B8LUY3WU&t=1243s) · [Branch chapter](https://www.youtube.com/watch?v=rN7B8LUY3WU&t=1966s)
- [x] **1.2 Build the reference set.** Seven seeded renders cover bass, FM lead, pluck, sustain, kick, snare, and hi-hat. Four CC0 recordings cover a kalimba pluck and three close-mic drum hits. Target settings and seed ranges are separate from the learned initializer's training set. Synthetic clips are 750 ms at 22.05 kHz with specified root frequencies, and recorded clips use their bundled WAVs capped at two seconds. The recorded pluck uses automatic pitch detection. Drums use the unpitched mode, which still models the body's frequency and sweep. [Kalimba source and trim](../../public/audio/ssnn/SOURCES.md) · [Drum sources](../../public/studio-sounds/README.md)
- [ ] **1.3 Complete the baseline on a physical phone and review the A/B clips by ear.** Garden feature mapping, random search, seeded refinement, and JavaScript CMA-ES have measured results below. Desktop Chromium and emulated Android have browser timings. Desktop audio checks measured the waveforms, spectra, true peak, and audible output level.

## 2. Gene schema and playback

- [x] **2.1 Define editable sound genes.** A versioned patch defines 16 named normalized values. Changing each gene changes the expected audio property in the shared renderer. Drum fixtures exercise transient noise, body pitch, and pitch sweep.
- [x] **2.2 Share fitting and live synthesis.** Browser tests verified identical synthesized source buffers at 44.1 and 48 kHz and exercised all eight factory engines. Preset and session tests verified saved genes alongside earlier file formats.

## 3. Reference to candidate

- [x] **3.1 Prepare references locally.** File selection, clipping, original audition, pitch confidence and override, drum mode, silence rejection, and malformed-file feedback are available in the browser. Tests exercised a detected 220 Hz note, the recorded snare, and seeded drum pitch sweep.
- [x] **3.2 Render and refine.** A cancellable worker scores audio renders with a fixed evaluation budget and reports candidates as it searches. Tests compared the initial guess with random and seeded search, and exercised cancellation, restart, and replacing a reference while searching.
- [x] **3.3 Audition and keep candidates.** The results include distinct alternatives, level-matched auditions, score breakdowns, and weak-match feedback. A browser test reopened an exported preset with the gene patch in its mixer column. PCM tests checked transposition and deterministic drum replay.

## 4. Editing and network modulation

- [x] **4.1 Edit genes and audition.** The editor supports exact values, reset, undo, audition, and explicit Apply. The DSP test confirmed that Spectral Shift changed tone while preserving note pitches and onsets.
- [x] **4.2 Grow and plant branches.** Twelve reproducible branches vary timbre. Zero growth reproduces the seed. Planting keeps the selected variation's exact PCM at the same note and velocity, gives future growth a fresh seed, and preserves the planted patch through export.
- [x] **4.3 Route live spikes to the patch.** The synthesis scheduler and selected neuron trace use observations from the same network ticks. The DSP test checked that an opted-in gene patch changes tone on a measured spike and uses the neutral preview sound on a fallback trigger.

## 5. Browser release and IDE

- [ ] **5.1 Verify the public release on desktop and phone.** The production build passed and the complete no-IDE flow passed in fresh desktop Chromium and emulated Android contexts, with no uploads during reference matching. The iPhone layout passed in emulated WebKit. That WebKit build omits Web Audio. The public release and physical phone audio remain to be verified.
- [x] **5.2 Extend the paired IDE contract.** Version 2 supports listing and editing genes, proposing a match or cancellation, inspecting progress, and selecting a candidate. It requires browser opt-in, an opaque reference ID and current patch revision. Version 1 preset plans still work.
- [ ] **5.3 Complete the IDE client matrix.** A real MCP stdio client and the CLI passed inspect, propose, preview, apply, cancellation, stale-revision rejection, undo, and revocation against the local browser relay. Native IDE client verification remains open. JSON preset export and import passed in the browser.
- [ ] **5.4 Complete release QA.** Level-matched WAV pairs, the benchmark table, and timing measurements are available locally. Session and preset round-trips, cancellation, malformed input, active playback during matching, and mobile layout passed. Physical-device listening and public release verification remain open.
- [x] **5.5 Assess a learned starting point.** A 128-example nearest-neighbor initializer was evaluated on the same held-out targets with 144 renders. It increased some scores and reduced the recorded snare score from 0.825 to 0.799. The release uses the seeded search.

## Benchmark results

Scores measure spectral, envelope, and, for pitched notes, pitch similarity on a 0–1 scale. They are comparative measurements. Each search used 144 renders. Garden mapping is the one-render baseline. The seeded search beat random search on all 11 targets and outscored the tested CMA-ES configuration on seven.

| Reference | Garden | Random | Seeded | CMA-ES | Learned start |
| --- | ---: | ---: | ---: | ---: | ---: |
| Synth bass | 0.754 | 0.786 | 0.921 | 0.911 | 0.921 |
| FM lead | 0.572 | 0.683 | 0.709 | 0.658 | 0.709 |
| Synth pluck | 0.765 | 0.841 | 0.943 | 0.924 | 0.943 |
| Sustained synth | 0.854 | 0.854 | 0.893 | 0.923 | 0.921 |
| Recorded pluck | 0.648 | 0.769 | 0.848 | 0.843 | 0.848 |
| Synth kick | 0.808 | 0.835 | 0.903 | 0.881 | 0.903 |
| Synth snare | 0.775 | 0.775 | 0.875 | 0.819 | 0.886 |
| Synth hi-hat | 0.878 | 0.878 | 0.914 | 0.915 | 0.914 |
| Recorded kick | 0.675 | 0.863 | 0.920 | 0.924 | 0.928 |
| Recorded snare | 0.741 | 0.796 | 0.825 | 0.800 | 0.799 |
| Recorded hi-hat | 0.720 | 0.733 | 0.808 | 0.824 | 0.825 |

FM lead and recorded hi-hat had the lowest scores in their respective sound families. The recorded snare's spectrum shows a longer low-level tail than the synthesized match. The fit range covers one isolated note or hit.

| Production preview | Synth first / final | Snare first / final |
| --- | ---: | ---: |
| Desktop Chromium | 160 / 499 ms | 236 / 487 ms |
| Pixel 7 emulation with 4× CPU slowdown | 244 / 601 ms | 432 / 581 ms |

The browser samples include button interaction, the worker, and UI rendering. The 11-clip Node benchmark took 4–15 ms to publish an initial candidate and 83–372 ms to finish. The A/B renders measured −6.9 dBTP for bass, −0.9 dBTP for recorded snare, and −0.4 dBTP for recorded hi-hat.

### Reproduce the checks

The Studio suite passed 155 tests with one skipped. The hosted pairing suite passed 66 with one skipped. Hosted telemetry tests verified that match progress can update at the same preset revision and that edits still require a fresh revision.

```sh
npx tsx --test test_ssnn_genes.ts test_ssnn_gene_match.ts test_ssnn_lab_files.ts test_studio_ssnn.ts
node tools/test-ssnn-dsp-browser.mjs
node tools/test-ssnn-sound-lab-browser.mjs http://127.0.0.1:3163
npx tsx tools/benchmark-ssnn-gene-match.ts
```

The benchmark writes level-matched WAVs and `results.json` under `scratch/ssnn-gene-qa/benchmark`. For the optional equal-budget comparison, install [numopt-js](https://github.com/takuto-NA/numopt-js) into a scratch prefix, then pass the benchmark flag.

```sh
npm install --prefix scratch/ssnn-gene-qa/cma-benchmark --no-save --ignore-scripts numopt-js@0.6.0
npx tsx tools/benchmark-ssnn-gene-match.ts --cma-es
```
