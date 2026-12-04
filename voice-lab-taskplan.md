# Voice Lab implementation checklist

Complete phases in order. Within a phase agents can own separate subsystems. Each box closes only after the documented implementation and an applicable test or inspection pass. Store local screenshots, audio fixtures, and run logs in `scratch/voice-lab-qa/`. Keep original audio private.

## Phase 1 — Verify baseline and settle the design

- [x] Inspect the deployed Voice view, the supplied reference, repo rules, installed libraries, capture/render paths, IDE draft contract, and existing automated tests. The deployed empty view has recording/import, WaveSurfer and Spectral modes, ten effects and native speech preview. The Voice unit suite passed five tests.
- [x] Review upstream projects, distinguish candidate libraries from design references, and document license constraints in `voice-lab-mainidea.md`.
- [x] Agree on ten-minute takes, portable projects, on-device English speech, and optional live headphone correction and harmonies.

## Phase 2 — Build and test workstation subsystems

- [ ] Capture and monitor. Select a device, preserve dry PCM, meter input/output, release all tracks/nodes on cancel or device loss, and verify ten-minute limits. Test permission denial, clean input and opt-in processed headphone monitoring.
- [ ] Build the revisioned take editor. Implement selection, trim, split, fades, normalization, undo/redo, synced waveform/spectrogram/formants, real ruler and zoom. Verify edits with known PCM and confirm originals are unchanged.
- [ ] Add the durable take catalog and versioned portable project. Include original media, edited takes, draft data and placement references. Test restoration in a fresh browser, malformed input, missing media and quota failures.
- [ ] Implement the DSP chain. Validate independent pitch/time, voiced pitch correction, harmony, formants, RNNoise, EQ, dynamics, saturation, modulation, delay, reverb, ambience and limiting. Compare processed preview, headphone monitoring where applicable, and WAV with measured fixtures.
- [ ] Implement local speech generation and hum transcription. Test an editable speech clip, interrupted model loading and an isolated melody with rests, timing and confidence.
- [ ] Rebuild the Voice surface inside the shared shell. Use the attached reference for geometry, repo optical-button and Blender assets for hardware, and accessible responsive controls. Visually inspect desktop and phone and exercise every visible action.

## Phase 3 — Integrate the studio workflows

- [ ] Bind real take, selection, project and chain revisions to Voice presets, A/B drafts and chat proposal review. Run Preview/Apply/Discard/Undo and stale-draft tests while preserving the v1 IDE contract.
- [ ] Route the processed take through the shared mixer, place it once at the intended Arrange bar, rehydrate samples, and verify seek, split, looping, mute/solo and project reopen with measured PCM.
- [ ] Audition editable, validated hum-to-Strudel patterns using the chosen instrument; send unique clips to Arrange and stage a playable phrase for Garden without replacing prior takes.

## Phase 4 — Acceptance and handoff

- [ ] Verify ten-minute recording/import, offline behavior, resource cleanup, portable restore, waveform edits, preset comparisons, local speech, and microphone privacy. Record model versions, byte sizes, runtime and any unsupported device behavior.
- [ ] Run Voice and studio tests, typecheck, lint, browser journeys and visual QA at all five specified sizes. Record objective audio measurements and distinguish pass, fail, and untested.
- [ ] Record known failures and remaining blockers. Mark tasks complete from evidence, and provide the working local Voice URL and proof. Production publication is a separate action.
