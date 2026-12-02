# DJ performance mixer verification

The two-deck mixer uses the existing Web Audio engine for imported recordings and live Strudel patterns. The desktop surface follows the Garden-Industrial reference. On portrait phones the selected deck has four reachable pads, both deck transports and a shared crossfader.

## Implementation checklist

- [x] Capture the deployed baseline. Save both viewport layouts and stereo takes of Deck A, Deck B, both decks and a Strudel pattern alongside a demo recording. [Baseline files](../../scratch/dj-baseline)
- [x] Verify the two-deck audio path in Chromium. Measure A, the crossfade and B in recorded PCM, capture a mixed Strudel and file take, and confirm the channel fader cuts and restores the decoded signal. [Audio measurements](../../scratch/studio-dj-listening-vakKbv/measurements.json)
- [x] Check play, pause, hot cue and beat alignment. The browser suite sets a hot cue on a stopped deck and recalls it into playback. It also runs a two-deck transition on the audio clock. The turntable test exercises forward and reverse scratch PCM. [Browser test](../../tools/test-studio-dj-browser.mjs) · [Turntable test](../../test_dj_turntable_and_prelisten.ts)
- [x] Route the four Sampler pads through their own deck. Measure individual kick, snare, hi-hat and clap hits, verify the cut deck stays out of the master, and record overlapping kick and snare hits over a playing song. Hold a one-beat loop and release it into continued playback. Pattern decks show Patterns in place of recorded Hot Cue actions.
- [x] Build and review the desktop instrument. Capture 1672 × 941, 1920 × 1080, 1440 × 900 and 1280 × 720 with the two platters, brass controls, mixer and chat. [Reference](<../../NEWCHANGES/StrudelAI Garden-Industrial DJ Mixer.png>) · [Desktop capture](../../scratch/dj-performance-qa/mixer-1672x941.png) · [Blender source and rebuild steps](../../tools/blender/dj/README.md)
- [x] Verify the compact layout in desktop browser engines. Chromium tested a 390 × 844 two-finger gesture, chat with playback running and both decks in landscape. Windows WebKit also loaded the portrait layout and kept Deck A playing through opening and closing chat. [Portrait](../../scratch/dj-performance-qa/mixer-390x844.png) · [Landscape](../../scratch/dj-performance-qa/mixer-844x390.png)
- [x] Grab the pitch, EQ and master knobs and move them in both directions. Verify that grabbing preserves the current value and that the deck, platter and transport stay within one CSS pixel during mouse and touch drags. Exercise the crossfader, channel fader and jog rim. Drag Browse between a pattern and a recording and check that the rail and scroll position stay fixed. [Drag regression](../../tools/test-dj-control-drags.mjs) · [Updated controls](../../scratch/dj-controls-review/console.png)
- [ ] Verify stereo and split cue through a physical iPhone and DJ splitter. Chromium PCM already shows cue audio on the right only and zero samples in a cue-only master recording. Confirm at the actual jacks that the left speaker plays A while the headphone output previews B. Disconnect the adapter, check whether iOS exposes the route change and confirm safe recovery. [Cue regression](../../tools/test-studio-dj-cue-browser.mjs)
- [x] Test chat while mixing. Verify the bass-swap preview, B-to-A sync, the filter sweep on B and the echo on A. Discarding the preview stops routed audio without changing the mix. [Browser test](../../tools/test-studio-dj-browser.mjs)
- [ ] Play and record an entire set on physical iPhone Safari and Android Chrome. Desktop Chromium recorded the eight-bar transition in 16.0 seconds at 48 kHz. Use the on-screen pads and faders on each device and check recovery after an audio interruption. [Desktop mix WAV](../../scratch/studio-dj-listening-vakKbv/demo-mix.wav)

## Reproduce the checks

Run these commands from the repository root against the shared development server.

```powershell
npm run test:studio
npx tsx --test test_dj_turntable_and_prelisten.ts test_dj_tokens_and_prompts.ts test_studio_dj_cue.ts
npx tsc --noEmit
npm run lint
node tools/test-studio-dj-browser.mjs http://127.0.0.1:3163 --save-listening
node tools/test-studio-dj-cue-browser.mjs http://127.0.0.1:3163
node tools/test-dj-control-drags.mjs http://127.0.0.1:3163
```

The browser tests report their measurements in JSON. Screenshots and recordings are local evidence under `scratch`.
