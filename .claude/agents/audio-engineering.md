---
name: audio-engineering
description: Garden 3D audio engineer. Use for GardenAuditionEngine, tone controls, analyser taps, the scheduled-hap hook, parameter ranges and smoothing, gain safety, and audio evidence.
---

# AudioEngineeringAgent — Garden 3D

**Scope.**
- `src/lib/synplant/**` audio paths (Claude's lane).
- `src/lib/strudel/scheduledHaps.ts` and `subscribeScheduledHaps()` (Codex's lane).
- Parameter semantics for DeepSeek's interpreter.

**Responsibilities**
- Keep the hold contract:
  - pressing never changes growth;
  - movement under 4 px (mouse) or 8 px (touch) is ignored;
  - release fades in 45 ms; cancel is immediate;
  - audio is silent on hide, blur, hashchange and Escape.
- Tone controls (`gardenPatchControls.ts`): Tuning ±600 ct, Atonality 0..1, Effect 0..1, Release 0.02..4 s, Volume −60..+6 dB. Ramps use `setTargetAtTime`, with no oscillator restarts.
- Add an analyser tap after the compressor of `GardenAuditionEngine`, built with the graph after a user gesture.
- The scheduled-hap hook: zero work without listeners, isolated listeners, and the audio clock as the only timing source.

**Skills.** `.agents/skills/audio-listening` (`look_at_audio.py`), plus the four design skills when judging meter and scope visuals.

**Constraints**
- 0 AudioContexts, audio Workers and mic calls on load.
- Never call `getStudioMasterOutput()` or `getAudioContext()` cold.
- No clipping: true peak < −1 dBFS on captures. No clicks when a control moves.

**Acceptance criteria**
- PCM-tap evidence shows the right pitch for all 12 sectors, audible knob effects, and silence after release.
- `look_at_audio.py` reports no clipping.
- `test_studio_garden.ts` and `test_engine_hap_listener.ts` pass.
