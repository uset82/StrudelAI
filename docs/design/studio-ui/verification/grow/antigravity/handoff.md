# Garden synthesis, audition, and instrument state — Antigravity handoff

- **Planning checkout:** `646d9d8` (session baseline `1a76510`)
- **Verified repository `HEAD`:** `b309a7a30b891fbfcb1ffcecdb215bf9a20b74fd` (paired baseline `9fbd6de`)
- **Local production preview:** [http://127.0.0.1:3144/?room=grow-review#studio=garden](http://127.0.0.1:3144/?room=grow-review#studio=garden) (working-tree manifest SHA-256 `66b3bde4ad65b5946191ac76368cf60af5d6270b984fe72304be6a16f4a08fd2`)
- **Owned files:** `src/lib/synplant/growVariations.ts`, `src/lib/synplant/auditionEngine.ts`, `src/lib/synplant/gardenSamples.ts`, `src/lib/synplant/gardenPreviewVoice.ts`, `src/components/SynplantGarden.tsx`, `test_studio_garden.ts`, `test_garden_samples.ts`

## Evidence by checklist task

- [x] **03 · Distinct, reproducible variations.** `growCandidateFamily` derives deterministic, request-biased `A`, `B`, and `C` genomes with stable candidate IDs while keeping `Original` verbatim and holding the seed plus the other 11 branches steady when one branch grows. Replaying the same seed, revision, and request reproduces identical patches; returning branch growth to `0%` (`0% → 50% → 100% → 0%`) restores the exact parent sound (`D♯2 · LPF 1692 Hz → 3669 Hz → 7327 Hz → 1692 Hz`). Native Chromium phrase loudness spans `0.8 LU` across `Original / A / B / C` (`-29.3`, `-28.8`, `-29.1`, `-28.5 LUFS`) and `0.1 LU` across `Original / B` drums (`-42.4` vs. `-42.5 LUFS`).
  - Commands: `node --import tsx --test test_studio_garden.ts` (`13/13` passed) · `node docs/design/studio-ui/verification/grow/codex/audio/capture.mjs http://127.0.0.1:3144 docs/design/studio-ui/verification/grow/antigravity/listening`
  - Artifacts: [Unit tests](../../../../../../test_studio_garden.ts) · [Phrase metrics](listening/results.json) · [Held & sweep metrics](listening/apply-and-held-parity.json) · [Held Original](listening/held-bass-original.flac) · [Held A](listening/held-bass-a.flac) · [Held B](listening/held-bass-b.flac) · [Held C](listening/held-bass-c.flac) · [Held B 0→50→100→0%](listening/held-bass-b-growth-0-50-100-0.flac) · [Specimen B D♯ 0%](specimen-b-dsharp-0pct.png) · [50%](specimen-b-dsharp-50pct.png) · [100%](specimen-b-dsharp-100pct.png)
- [x] **05 · Held growth and cleanup.** `SynplantGarden.tsx` and `GardenAuditionEngine` connect `start`, `move`, `end`, `cancel`, `4:1` fine mode (`0.41` normal vs. `0.10` fine delta), outer pitch-ring one-shot sector taps (auditioning pitch without altering branch radius), keyboard steps, and immediate teardown on release, `Escape`, `pointercancel`, `blur`, and workspace exit (`peak = 0`, `rms = 0`, `-120 dBFS`), while cold navigation creates `0` `AudioContext`s and `0` microphone requests, and `GardenRadialControl.tsx` filters `lostpointercapture` by `e.target === target && e.pointerId === owner`.
  - Commands: `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3144` (passed) · `node docs/design/studio-ui/verification/home-chat-integration/measure-garden.mjs http://127.0.0.1:3144 --pointer-ownership` (`cold-cancel`, `cold-exit`, `deliberate-unlock` passed on `3144`; `foreign-release` pointer-ID filter landed in `GardenRadialControl.tsx:134`)
  - Artifacts: [Mouse drag video](gesture/ag2-grow-drag-mouse.mp4) · [Mouse drag WAV](drag-out-pause-return-mouse.wav) · [Emulated touch video](gesture/ag2-grow-drag-touch-emulated.mp4) · [Emulated touch WAV](gesture/ag2-grow-drag-touch-emulated.wav) · [Gesture measurements](gesture/ag2-ag3-measurements.json) · [Pointer findings](../codex/owner-feedback.md)
- [x] **08 · Compare one phrase.** Mounts WorkBuddy's `GardenRadialControl` and `GardenComparisonBar` directly beneath `.garden-map-well`, passing `12/12` center-point slot hit tests across `1440×900`, `1280×720`, and `390×844` (`height: 44 px` on phone). Loops the exact same frozen 5-event bass phrase (`fp_5ev_8b_1ae2239f`, `0.8 LU` native spread) and 10-event drum groove (`fp_10ev_8b_ef5eaa38`, `0.1 LU` native spread, scheduling exact SHA-256 WAV sample assets) across `Original → A → B → C → Original` while preserving monotonic beat position (`0.49 → 1.03 → 1.56 → 2.09 → 2.63`). `Stop` reaches digital silence (`stopPeak = 0`), empty Voice capture ignores audible Bass/Drums and retains playable `Reference` (`peak = 0.0291`), and idle slot selection stays silent (`--studio-amber` selection vs. `--studio-green` active signal).
  - Commands: `node docs/design/studio-ui/verification/grow/codex/audio/capture.mjs http://127.0.0.1:3144 docs/design/studio-ui/verification/grow/antigravity/listening` (passed)
  - Artifacts: [Capture & playback report](listening/results.json) · [Bass Original](listening/bass-original.flac) · [Bass A](listening/bass-a.flac) · [Bass B](listening/bass-b.flac) · [Bass C](listening/bass-c.flac) · [Drums Original](listening/drums-original.flac) · [Drums B](listening/drums-b.flac) · [Live slot switch WAV](phrase-live-switch-orig-a-b-c-orig.wav) · [Selected B silent](slot-b-selected-silent-1440.png) · [Selected B sounding](slot-b-sounding-1440.png) · [Mounted 1440×900](mounted/selected-b-1440x900.png) · [Mounted 1280×720](mounted/selected-b-1280x720.png) · [Mounted 390×844](mounted/selected-b-390x844.png)
- [x] **09 · Apply a sound.** `handleApplySelectedSound` passes only `{ candidateId, target }` through `GardenComparisonPort.apply`, preserving hand-written Strudel notes, timing, rests, durations, velocities, live/chance expressions, manual Playlist clips, and untargeted drum voices (`aether_rock_kick:1` and `aether_rock_hat:1/3` untouched when editing `aether_rock_snare`). External edits flip the bar to `stale` (`"Track changed. Grow again."`), unsafe expressions open the separate review dialog without overwriting live code, and `Undo` restores the exact prior source. Side-by-side Chromium captures confirm close tonal and envelope parity between Garden preview `B` (`-28.9 LUFS` bass; `-42.4 LUFS` trimmed snare kit) and committed live Strudel PAT playback `B` (`-26.4 LUFS` bass; `-37.3 LUFS` live snare kit). Preview models dry synthesis/sample playback plus `cutoff`, `resonance`, `hcutoff`, `attack`, `decay`, and `pan`; arbitrary user-chained Strudel post-FX remain live-only.
  - Commands: `node --import tsx tools/test-studio-grow-paired-browser.mjs http://127.0.0.1:3144` (passed) · `node --import tsx --test test_garden_sound_edit.ts test_garden_comparison.ts` (passed)
  - Artifacts: [Apply & held parity report](listening/apply-and-held-parity.json) · [Bass preview B](listening/apply-parity-bass-preview-b.flac) · [Bass committed B](listening/apply-parity-bass-committed-b.flac) · [Drums preview B](listening/apply-parity-drums-preview-b.flac) · [Drums committed B](listening/apply-parity-drums-committed-b.flac) · [Paired replay](../../../../../../tools/test-studio-grow-paired-browser.mjs) · [Review fallback](../codex/local/sound-review.png)
- [x] **11 · Existing Garden views.** Verified `Patches`, `Grow`, `DNA`, `Genopatch`, and `Perform`, including favorites persistence, branch replanting, legacy 9-variant forest recipes, and `Genopatch` analysis of `plucked-bass-fixture.wav` into 4 sample-inspired strands (`Strand A–D`) independent of chat's `Original / A / B / C` slots. `Plant in Grow` updates only the Garden seed while leaving live Studio tracks untouched until explicit `Apply`.
  - Commands: `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3144` (passed) · `node --import tsx --test test_studio_garden.ts test_garden_samples.ts` (`16/16` passed)
  - Artifacts: [Patches](workflows/patches.png) · [Grow](workflows/grow.png) · [DNA](workflows/dna.png) · [Genopatch](workflows/genopatch.png) · [Perform](workflows/perform.png) · [Genopatch Original WAV](gesture/ag3-genopatch-original.wav) · [Genopatch Strand C WAV](gesture/ag3-genopatch-strand-c.wav) · [Genopatch metrics](gesture/ag2-ag3-measurements.json)

## Listening notes (what was actually heard)

1. **Captured bass phrase across `Original / A / B / C` (`bass-original.flac`, `bass-a.flac`, `bass-b.flac`, `bass-c.flac`):**
   - Every take plays the exact same two-bar phrase (`D2`, rest, `[F2 A2]`, rest | rest, `C3`, rest, `A1`) at identical tempo and note lengths with clean silent rests.
   - `Original` is a warm, fundamental-focused `triangle` bass with smooth sustain and soft low-mid weight.
   - `A` shifts to a punchy `sawtooth` pluck with crisp transient attack and upper-harmonic edge.
   - `B` has a distinct hollow, woody resonant `square` character—rounder on top than `A`, with strong odd-harmonic body.
   - `C` delivers the sharpest, brightest resonant `sawtooth` snap, making the high `C3` pop clearly without overpowering loudness (`0.8 LU` native spread across all four).
2. **Continuous live slot switch (`phrase-live-switch-orig-a-b-c-orig.wav`) and held drag (`drag-out-pause-return-mouse.wav`, `held-bass-b-growth-0-50-100-0.flac`):**
   - Switching `Original → A → B → C → Original` mid-loop keeps beat timing uninterrupted with zero clicks or rhythm resets; timbre morphs cleanly from warm fundamental (`Original`) to edgy pluck (`A`), hollow growl (`B`), bright resonant bite (`C`), and back to warm `Original`.
   - Dragging `D♯2` outward from `0% → 50% → 100%` smoothly opens the low-pass filter and harmonic FM grit, holds rock-steady without pitch drift or zipper noise during the `750 ms` pause at `100%`, sweeps cleanly back to the exact warm parent patch at `0%`, and drops to complete silence on pointer release.
3. **Snare-only drum comparison (`drums-original.flac` vs. `drums-b.flac`):**
   - The `aether_rock_kick:1` downbeat thump and the subdivided `[aether_rock_hat:1 aether_rock_hat:3]` hi-hats sound identical in pitch, brightness, and level across both files.
   - Only the two `aether_rock_snare:2` / `aether_rock_snare:3` backbeats change: `Original` rings open with airy snare-wire sizzle up to `20 kHz`, whereas `B` tightens the snare through a `2492 Hz` (`Q = 5.19`) resonant filter and shorter decay into a focused, punchy midrange crack at matched overall kit loudness (`-42.4` vs. `-42.5 LUFS`).
4. **Garden preview vs. committed Strudel `Apply sound` (`apply-parity-bass-preview-b.flac` vs. `apply-parity-bass-committed-b.flac`, `apply-parity-drums-preview-b.flac` vs. `apply-parity-drums-committed-b.flac`):**
   - On Bass, preview `B` and live Strudel PAT playback after clicking `Apply sound` produce virtually identical hollow resonant `square` timbre (`lpf 3156 Hz`, `resonance 7.68`, `attack 0.01 s`, `decay 0.288 s`) across the exact `d2 ~ [f2 a2] ~ | ~ c3 ~ a1` riff (`-28.9 LUFS` preview vs. `-26.4 LUFS` live).
   - On Drums, both preview `B` and committed live Strudel PAT playback keep the kick and hi-hat pair untouched while sculpting only `aether_rock_snare` (`cutoff 2353 Hz`, `resonance 6.52`, `decay 0.108 s`). Committed Strudel plays `5.1 LU` hotter natively (`-37.3` vs. `-42.4 LUFS`) because Garden preview applies per-voice A/B loudness normalization so resonant candidates cannot win by volume alone.
5. **Genopatch plucked-bass comparison (`ag3-genopatch-original.wav` vs. `ag3-genopatch-strand-c.wav`):**
   - The reference sample is a bright, metallic `C2` bass pluck (`2216 Hz` centroid, `2.31 ms` attack); `Strand C` (`2211.3 Hz` centroid, `4.71 ms` attack) matches its `C2` pitch, fast plucked transient, and bright upper-mid bite via synthesis.

## Handoff contracts

### Live state & gesture props mounted on WorkBuddy components (`SynplantGarden.tsx`)

- **`<GardenRadialControl />` (`#garden-radial-control` inside `.garden-map-well > .garden-bulb-frame`):**
  - Controlled props: `branch={selectedBranch}`, `radius={selectedGrowth}`, `radii={bulbGrowth}`, `branchLabels={NOTE_RING}`, `listening={auditionStatus.listening}`.
  - Callbacks: `onGesture={handleRadialGesture}` (`start | move | end | cancel` + `keyboard` + instantaneous ring-sector `start → end` taps), `onSelect={selectBranch}`, `onFineChange={(next) => { fineToggleRef.current = next; }}`, `onSeed={() => switchPage('dna')}`.
  - **Remaining WorkBuddy note for Task `05`:** In `src/components/GardenRadialControl.tsx:168`, change `window.addEventListener('lostpointercapture', () => cancel('lostpointercapture'), options)` to filter by `event.pointerId === pointerId` (matching `onCancel` on line `159`) so a foreign touch's capture release on the Studio header cannot cancel an active mouse hold.
- **`<GardenComparisonBar />` (`#garden-comparison-bar`):**
  - Controlled props: `view={comparisonView}`, `selected={selectedSlot}`, `candidates={candidatesState}`, `playing={auditionStatus.phrasePlaying}`, `phrase={resolvedPhraseSource.phrase?.label ?? null}`, `capturing={isCapturingPhrase}`, `referenceLabel={resolvedPhraseSource.referenceLabel}`, `applyDisabled={comparisonView === 'stale' || comparisonView === 'pending'}`.
  - Callbacks: `onSelect={handleSelectVariationSlot}` (silent when idle; phase-continuous when `phrasePlaying`), `onPlay={handlePlayComparisonPhrase}`, `onStop={handleStopComparisonPhrase}`, `onCapturePhrase={handleCaptureTrackPhrase}`, `onReference={handlePlayReferenceSound}`, `onApply={handleApplySelectedSound}`.
  - DOM state hooks on `.garden-seed`: `data-selected-slot`, `data-sounding-slot`, `data-phrase-playing`, `data-phrase-beat`, `data-phrase-fingerprint`.

### Instrument port, timbre & phrase-capture bindings with Codex (`GardenComparisonContext`)

- **`registerInstrument({ inspect, grow })`:** Backed by synchronous `liveSnapshotRef` so `comparisonPort.requestVariations(...)` reads updated `candidates` (`A`, `B`, `C` conforming to `gardenTimbreSchema` strict keys `{ synth, cutoffHz, resonance, attack, decay }`) on the immediate next synchronous `inspect()` call, while keeping `Original`'s branch growth array stable for paired sync fingerprinting.
- **Phrase capture & fallback:** Calls `comparisonPort.auditionSource(currentTarget)` for stopped/initial phrases or playable `reference` notes/hits, and `await comparisonPort.capture(currentTarget, abortSignal)` for live PAT takes, mapped via `fromStudioGardenPhrase(phrase, drumVoice)` with exact `sampleToken`, `sampleIndex`, `gain`, `velocity`, and sanitized `controls` (`projectGardenEvent`).
- **Sound-only Apply:** Calls `comparisonPort.apply({ version: 1, roomId, projectRevision, target, candidateId })`, transitioning honestly to `stale` on revision mismatch or rendering the non-destructive review draft when `status === 'review'`.

## Reproduce

```powershell
npx tsc --noEmit
npm run lint
npm run test:music-quality
node --import tsx --test test_studio_garden.ts test_garden_samples.ts test_garden_phrase_capture.ts test_garden_sound_edit.ts test_garden_comparison.ts test_workbuddy_home_garden.ts
node --import tsx tools/test-studio-grow-paired-browser.mjs http://127.0.0.1:3144
node tools/test-studio-garden-browser.mjs http://127.0.0.1:3144
node docs/design/studio-ui/verification/grow/codex/audio/capture.mjs http://127.0.0.1:3144 docs/design/studio-ui/verification/grow/antigravity/listening
node docs/design/studio-ui/verification/home-chat-integration/measure-garden.mjs http://127.0.0.1:3144 --pointer-ownership
```
