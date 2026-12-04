# Voice Lab 2.0

Voice Lab turns a recorded, imported, or synthesized take into three usable results: a processed WAV, an audio clip placed on the song timeline, or an editable Strudel melody. The singer keeps the original recording and can compare, revise, undo and reopen their work.

## Product decisions

- Support songs up to ten minutes per mono or stereo take. Keep the existing twelve-take limit. Decode and render on demand, cache peaks, and release inactive audio buffers.
- Recording is dry. Headphone monitoring is off initially. The user can enable low-latency correction and harmonies while singing. Device selection, permission denial, disconnect, cancel and leaving Voice all require explicit behavior.
- English editable speech uses local inference and an on-demand model download. Native speech remains available as an explicitly labeled audition. The microphone, transcript, takes and models are independent resources.
- Autosave originals, edits and drafts locally per project. An explicit portable download includes the media, edit data and Arrange placements for another device. Preserve existing project JSON and paired-IDE contracts.
- Use the attached 1672 × 941 Voice Lab image for layout. Keep the shared browser, transport and chat. The center contains the Edison editor with synchronized waveform, spectral strip, formants, time ruler and overview. Below it are preset/speech, effect controls, and ambience/drafts. Use recorded PCM and real sample clocks for every visual. Show an empty editor before a take exists.
- Use the existing olive anodized palette with brass commit keys, ivory text and active signal LEDs. Use Blender 4.5 product renders for the hardware finish, and semantic controls for keyboard, pointer and touch. Preserve surface usability at 1920 × 1080, 1672 × 941, 1440 × 900, 1280 × 720 and 390 × 844.

## Architecture and compatibility

1. The project owns a versioned take catalog using opaque IDs. An edit describes source ranges, split points, levels and fades against immutable source audio. Undo and redo move through revisions. A/B audition must not mutate either version.
2. The active Voice renderer is `renderVoiceBuffer`. Today it renders with Tone OfflineContext at 48 kHz and supplies preview, WAV and session sample registration. Extend that path and share parameter definitions with the headphone monitor. Register output with the shared audio engine, keeping transport and master output under studio control. Cancel superseded renders.
3. Keep the current WaveSurfer integration and local spectral analysis. Build synchronized selection, seeking, zoom and analysis against the same edited timebase. Formant estimates are for voiced windows and have confidence gaps. Input metering taps the microphone; output metering taps the processed signal.
4. Use a single pitch/time backend. Playback speed changes clip length while preserving musical pitch. Pitch and formant controls operate on the take; timing controls apply to recorded buffers. The live monitor follows input timing. Pitch correction gates on voiced confidence and smooths correction toward the selected key; harmonies add defined intervals. Give users independent wet and dry control and handle clipping through the final limiter.
5. Retain the ten front-panel effects and add advanced controls for parametric EQ, compression, de-essing, limiting, denoise, formants and harmonies. Effects render into the same output heard in preview, including tails and any committed ambience.
6. A transcription worker takes mono 22,050 Hz PCM for Basic Pitch. Convert note onsets, durations, velocity and rests to beats and Strudel cycles using project tempo and meter. Let users edit and audition a validated instrument pattern and stage it for Garden or Arrange. Preserve the recording independently.
7. The assistant returns bounded commands with a base revision and local target. Preview, Apply, Discard and Undo use the same edit ownership as the front panel. A provider receives text instructions and bounded settings only. Pairing v1 continues to share its existing effect-only snapshot. Applying to Arrange places a rendered take once at the chosen bar, supports seek/loop and survives portable restore.

## Sources and dependency decisions

| Area | Decision and primary source |
| --- | --- |
| Editing | Reuse installed [WaveSurfer v7](https://wavesurfer.xyz/) (BSD-3-Clause). Study [AudioMass](https://github.com/pkalogiros/AudioMass), [Waveform Playlist](https://github.com/naomiaro/waveform-playlist) and [audio-editor](https://github.com/delislt/audio-editor) for selection, undo, fades and offline export. Third-party codecs in those editors have separate notices. |
| DSP | Extend installed [Tone.js](https://github.com/Tonejs/Tone.js) (MIT). Prefer the MIT [Signalsmith Web release](https://github.com/Signalsmith-Audio/signalsmith-stretch/blob/main/web/release/README.md) for independent pitch, speed and formants. Its live-input and buffered modes differ. [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS) is an alternative with version-dependent licensing. |
| Analysis and restoration | [RNNoise](https://github.com/xiph/rnnoise) (BSD-3-Clause) with the [Jitsi WASM build](https://github.com/jitsi/rnnoise-wasm) (Apache-2.0 wrapper). Verify the pinned model/build and its 48 kHz frame requirements. [Audion](https://github.com/tapava/audion) is an MIT reference for LPC formant displays. Study [VoiceClear Studio](https://github.com/ThanabordeeN/voiceclear-studio), [pitch_correction](https://github.com/bubiche/pitch_correction) and [voiceeditor](https://github.com/IbrahimSobh/voiceeditor) as references; the tuning demo is AGPL and the other two have no verified root license. |
| Speech and melody | Lazy-load [Kokoro.js](https://github.com/hexgrad/kokoro/tree/main/kokoro.js) for editable PCM. Record runtime, selected voice and model licenses separately. Use installed [Basic Pitch](https://github.com/spotify/basic-pitch-ts) (Apache-2.0) and assess the existing [Pitchfinder](https://github.com/peterkhayes/pitchfinder) distribution, whose package declares “GNU v3”, before bundling its code into a browser worker. |
| Studio | Follow [Strudel sample semantics](https://strudel.cc/learn/samples/), the project's existing [OpenRouter SDK](https://openrouter.ai/docs/agent-sdk/overview) boundary and [MCP tools](https://github.com/modelcontextprotocol/typescript-sdk) for scoped proposals. Continue to use the existing studio transport. |

## Acceptance evidence

Use synthetic tone, vowel, silence, impulse and noise fixtures that may be redistributed. Measure independent duration and pitch, harmony intervals, retained speech after denoising, stereo channel isolation, attack/tail timing, limiter peaks, and PCM parity between processed preview and WAV. Report live monitoring latency and processing headroom on the actual device tested. Test a ten-minute take, offline recovery, a fresh-browser portable round trip, and device loss. Record browser/device coverage and separate synthetic loopback measurements from physical microphone-to-headphone latency.
