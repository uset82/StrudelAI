# AI Strudel Music Assistant Redesign Task Plan

This file is the source of truth for the implementation pass.

## Current Status

* [x] Current system audit completed.
* [x] OpenRouter Agent SDK and Zod installed.
* [x] Shared music-agent pipeline implemented.
* [x] API and socket surfaces unified behind shared pipeline.
* [x] Validation, corpus data, and tests expanded.
* [x] Final automated verification completed.
* [ ] Human listening pass completed.

## Implementation Notes

* Use OpenRouter Agent SDK for bounded refinement, with deterministic local generation as the safety fallback.
* Keep the public `/api/agent` request and response shape stable.
* Treat training data as reference material, not as an exact-copy output library.
* Keep secrets out of generated docs, logs, and test fixtures.
* Keep repo-local Codex skills in `.agents/skills`; do not wire hosted OpenAI Skills API into production runtime unless the app later moves to OpenAI Responses API shell environments.

## Agent Guidance And Skills Hardening

* [x] Create root `AGENTS.md` with project overview, API contract, music-quality rules, checks, and security guidance.
* [x] Create `.agents/skills/strudel-music-generation/SKILL.md`.
* [x] Create `.agents/skills/strudel-validation/SKILL.md`.
* [x] Create `.agents/skills/music-quality-evaluation/SKILL.md`.
* [x] Create `.agents/skills/openrouter-agent-api/SKILL.md`.
* [x] Validate all four skill manifests with `quick_validate.py`.
* [x] Add server-flag-only music-agent debug metadata support.
* [x] Make legacy OpenRouter no-key behavior fall back locally instead of returning a provider setup error.
* [x] Add regression coverage for boom-bap drums-only, less-robotic contextual edits, drums-only retry, and malformed unsupported Strudel.
* [x] Run `npm run test:music-quality`, `npm run lint`, and `npm run build`.
* [ ] Confirm skill routing in a fresh Codex session: Strudel generation improvement -> `$strudel-music-generation`.
* [ ] Confirm skill routing in a fresh Codex session: broken Strudel repair -> `$strudel-validation`.
* [ ] Confirm skill routing in a fresh Codex session: listening-test expansion -> `$music-quality-evaluation`.
* [ ] Confirm skill routing in a fresh Codex session: OpenRouter fallback tuning -> `$openrouter-agent-api`.

## Human Listening Checklist

Use this table during manual listening passes after automated tests pass.

Browser engine baseline for the current revision: `rock` used TR909-labelled oscillator/noise aliases, sawtooth bass, and saw/square guitar. `make a dark electronic beat` resolved to a drum-only loop with the bass, melody and FX explicitly cleared. `add a little distortion to the guitar` could replace the arrangement. The tests now target recorded instrument IDs, real signal capture, a scoped FX edit, and a full electronic beat. Subjective comparison needs level-matched eight-bar masters and stems, with independent ratings of realism, groove, and harshness.

Run `node tools/test-studio-audio-browser.mjs http://localhost:3000` against the local dev server to capture playback and baseline pattern fixtures through the same audio graph. It writes stereo WAV masters and stems, matched listening copies, and `measurements.json` to the output directory it prints. `AETHER_QA_FAST=1` uses shorter captures and checks retry after a simulated failed sample download. For auditioning individual recorded instruments in the dev studio, open `/?audioQA=1`, initialize audio, then run `await window.aetherAudioQA.audition('aether_rock_guitar')` in the browser console. See the sample-bank catalog for the other IDs.

| Prompt | Expected Traits | Generated Code Summary | Genre Match | Listenability | Issues | Pass/Fail |
| --- | --- | --- | --- | --- | --- | --- |
| hi → rock → change only the last bass bar | Greeting remains chat; play a rock arrangement with recorded drum, bass and guitar samples. Only the bass changes; Undo restores the take. | Chromium exercised chat and Code, measured the bass audition (about −29.3 dBFS RMS), and compared all five source documents before Apply and after Undo. | Recorded rock sample roles verified in code | Pending human listening | PCM confirms a signal, not groove or timbre. Listen for a steady backbeat and a last-bar bass variation that fits the guitar. | Browser regression passed; listening pending |
| play some rock | Backbeat, bass, guitar-like riff, controlled distortion | v1 baseline (−23.8 LUFS, guitar −30.3 LUFS, 1-bar loop 8×) failed listening (`negative-013`). v2 (`studioTracks` E-minor root/fifth guitar + 2-bar riff + 4-bar drum turnaround; single-bar bass kept for `proposeLastBassBar`): master −21.8 LUFS / TP −6.0 dBFS, guitar −24.5 LUFS (+5.8 LU); `rock-driven` (`distortion: 0.15`) −19.7 LUFS / TP −4.7 dBFS (+3.31 dB guitar delta, drums/bass untouched); `AETHER_QA_DRAFT_ONLY=1` passed | Verified in code + two-channel audio QA | Clean headroom, audible guitar & bar-4 drum turnaround; human listening still required | Recorded `negative-013`; v2 verified by spectrogram + `--qa` + Chromium capture | v2 automated PASS; human listening pending |
| make a dark electronic beat | Pitched 4-on-floor kick, dark minor offbeat bass, audible moody motif, restrained multi-bar FX | v1 baseline (−23.7 LUFS, buried triangle `gain(0.16)`, identical 1-bar loop + every-bar noise) failed listening (`negative-014`). v2 (4-bar snare/hat turnarounds, 2-bar C-minor bass & filtered sawtooth call-and-response melody `gain(0.27)`, 2-bar spaced pink-noise sweep): master −23.4 LUFS / TP −10.5 dBFS | Verified in code + two-channel audio QA | Clean headroom, audible dark synth motif & spaced 2-bar FX; human listening still required | Recorded `negative-014`; v2 verified by spectrogram + `--qa` + Chromium capture | v2 automated PASS; human listening pending |
| hard rock | Stronger backbeat and E-minor root/fifth riff, distortion still controlled at 0.18 or lower | Reject OpenRouter refinements that raise guitar distortion to 0.2+ | TBD | TBD | Prior output sounded over-distorted and out of tune | TBD |
| make a guitar riff | Riff-focused rock texture, root/fifth relationship | TBD | TBD | TBD | TBD | TBD |
| funky groove | Syncopated drums, active bass, clipped chords | TBD | TBD | TBD | TBD | TBD |
| calm ambient music | Slow pads, no forced drums, spacious FX | TBD | TBD | TBD | TBD | TBD |
| drum and bass | 174 BPM, broken beat, rolling bass | TBD | TBD | TBD | TBD | TBD |
| something like eminen | Safe artist-reference rap traits, punchy half-time drums, low sub bass, no melodic lead unless requested | Prior output used generic C-minor triangle bass and clean sine hook | Fail | Fail | Too melodic; typo missed rap vocal-bed routing | Fail |
| thats no even close to eminen | Correction stays in safe rap vocal-bed traits with tighter drums/sub and no lead hook | Prior output added a C-minor square-wave hook and saw bass | Fail | Fail | Complaint plus typo still routed to melodic hook behavior | Fail |
| SSNN default preset during continuous playback | Continuous, even neural pulse stream; controls remain responsive; no bursty vibration or long dropouts | Prior implementation created up to 12 one-shot voices per animation frame and tied audio timing to repaint cadence | Fail | Fail | Bursty output, UI lag, and sound stopped after a few events | Fail |
| Generate techno, then listen in SSNN | Neural spikes and resynthesis should follow the workstation FFT while the 960-neuron simulation stays off the UI thread | Prior SSNN only used microphone FFT when SpecListen was enabled; otherwise generated tracks did not drive the LIF input | Fail | Fail | SSNN sounded autonomous/unrelated and the panel occasionally shook under simulation load | Fail |
| make a SSNN sound harder | SSNN should sound close, present, and punchy at the default master gain without masking the workstation mix | Default SSNN showed a high wet setting that was not wired to DSP, with conservative per-spike gain and wide placement | Fail | Fail | Neural voices sounded distant or behind the main mix even with visible spike activity | Fail |
