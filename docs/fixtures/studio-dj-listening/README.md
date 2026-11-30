# DJ listening reference

This is the 21.56-second local Chromium capture from `tools/test-studio-dj-browser.mjs --save-listening`. It contains only the two [bundled CC0 demos](../../../public/dj-demo/README.md), **Extended** and **Drama** by Tricks & Traps. The recording uses a scheduled eight-bar, equal-power fade with test beat markers, not independently verified musical downbeats.

- [demo-mix.wav](demo-mix.wav): Deck A alone until approximately 3.41 s; center of the fade around 11.42 s; Deck B alone from 19.41 s.
- [demo-cue-sheet.json](demo-cue-sheet.json): source attribution, track order and fader marks.
- [cue-only-master.wav](cue-only-master.wav): silent master control with a tone routed to an emulated cue device.
- [measurements.json](measurements.json): browser/audio metrics. No physical cue device or subjective listening result is implied.

The [listening and validation guide](../../STUDIO_BETA_LISTENING_AND_HANDOFF.md) shows how to reproduce the capture and verify physical headphones. Other captures stay in ignored `scratch/`.

From the repo root, run `node tools/check-dj-listening-kit.mjs` to check the archived files offline, or pass a folder from a new `--save-listening` run. The command reads both stereo WAVs and checks their lengths, peaks, cue timing and source credits against the accompanying JSON and bundled manifest. It does not play audio or test an output device.

The report contains **three separate takes**. Top-level `capturedFrames` (70,944 here) is the earlier short deck-meter recording, whose WAV is not archived. `recordedPhrase.capturedFrames` (1,034,912) belongs to `demo-mix.wav` and the saved cue sheet. `cueControl.frames` (31,776) belongs to `cue-only-master.wav`. Silence in that last file checks the emulated route only; headphone isolation and musical downbeats still require a person.
