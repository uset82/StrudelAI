---
name: audio-listening
description: Inspect and listen to local audio renders (.wav, .mp3, .flac, .m4a, .ogg, .opus) for Strudel and DJ quality evaluation. Provides two channels adapted from uset82/claude-audio-listening-skill: look_at_audio.py renders spectrograms, waveforms, and EBU R128 loudness locally with no API key or network; describe_audio.py relays audio to OpenRouter (defaulting to google/gemini-2.5-flash) with silence pre-checks, audio_tokens verification, and an objective --qa mode.
---

# Audio Listening (Two-Channel QA)

Adapted from [uset82/claude-audio-listening-skill](https://github.com/uset82/claude-audio-listening-skill) and hardened for multi-agent Strudel/DJ QA in this repository.

Use both channels whenever audio quality or transition claims matter:

| Channel | Script | Needs | Best for | Failure mode |
| --- | --- | --- | --- | --- |
| **Picture** | `scripts/look_at_audio.py` | `ffmpeg` + `ffprobe` (auto-detected on Windows WinGet/PATH), no key, no network | Level (`I/LUFS`, `LRA`, `TP`), clipping, silence verification, stereo width, transition timing, codec ceiling | No musical semantics |
| **Relay** | `scripts/describe_audio.py` | `ffmpeg` + `ffprobe`, `OPENROUTER_API_KEY` (read silently from env or `.env.local`) | Instrumentation, genre fit, robotic/repetitive feel, groove, artifacts, arrangement arc | Can confabulate even with `audio_tokens > 0` on some models |

> If your agent runtime supports native audio inspection (e.g. Gemini/Antigravity), read the `.wav`/`.mp3` directly alongside `look_at_audio.py` PNGs. Use `describe_audio.py` for text/vision-only agents (Codex, Claude, DeepSeek) or independent cross-checks.

## Verified Guardrails (Why This Copy Differs From Upstream)

1. **Default model is `google/gemini-2.5-flash` (not `google/gemini-3.8-flash`):**
   - Controlled ground-truth checks on this repo's fixtures found that `google/gemini-3.8-flash` via OpenRouter ingested `17` audio tokens on `docs/fixtures/studio-dj-listening/cue-only-master.wav` (0.66 s of all-zero silence) and still hallucinated a full garage-rock track / beatboxing, and `google/gemini-3.7-flash` ingested `75` audio tokens on a 3 s 440 Hz sine tone and reported silence.
   - `google/gemini-2.5-flash` passed all three ground-truth checks (silence -> `SILENT`, 440 Hz sine -> `single pure tone`, `demo-mix.wav` -> accurate chronological instrumentation).
   - Always treat `audio_tokens > 0` as necessary but **not sufficient** — cross-check physical claims (silence, loudness, timing, clipping) against `look_at_audio.py`.
2. **Pre-relay digital silence check:** `describe_audio.py` runs `ffmpeg` `volumedetect` before calling OpenRouter and short-circuits on digital silence (`max_volume <= -80 dB`) unless `--force-relay` is passed.
3. **Silence-aware EBU R128 reading:** `look_at_audio.py` flags silent files (`I <= -69 LUFS` or `max_volume <= -80 dB`) as `silent — no audible signal` instead of `brick`.
4. **Windows `ffmpeg` auto-discovery:** Both scripts search `PATH` first, then common Windows install paths (including WinGet `Gyan.FFmpeg`, Scoop, Chocolatey, `C:\ffmpeg\bin`).
5. **Secret hygiene (`AGENTS.md`):** Never pass API keys on the command line or print `.env.local` values. `describe_audio.py` silently loads `OPENROUTER_API_KEY` from the environment, `AUDIO_LISTENING_CONFIG`, or the repo `.env.local`; `--check-key` prints only whether a key was found and from which source, with the value fully redacted.

## Quick Usage

### 1. Measure loudness and render spectrograms + waveforms (offline, free)

```bash
python .agents/skills/audio-listening/scripts/look_at_audio.py docs/fixtures/studio-dj-listening/demo-mix.wav docs/fixtures/studio-dj-listening/cue-only-master.wav --outdir scratch/audio-looks
python .agents/skills/audio-listening/scripts/look_at_audio.py "scratch/audio-capture/*.wav" --metrics-only
python .agents/skills/audio-listening/scripts/look_at_audio.py scratch/audio-capture/rock-master.wav --outdir scratch/audio-looks --json
```

Inspect the generated `*.wave.png` and `*.spectrum.png` images directly rather than trusting the summary table alone.

### 2. Describe audio objectively for QA (OpenRouter relay)

```bash
# Objective Strudel / DJ QA prompt (recommended for evaluation)
python .agents/skills/audio-listening/scripts/describe_audio.py scratch/audio-capture/rock-master.wav --qa

# Focus on a specific question (genre accuracy, robotic loop, bass clarity, transition)
python .agents/skills/audio-listening/scripts/describe_audio.py docs/fixtures/studio-dj-listening/demo-mix.wav --qa --prompt-suffix "Check whether Deck A fades smoothly into Deck B without clipping or clicks."

# Cross-check with a second model (defaults to openai/gpt-audio-mini)
python .agents/skills/audio-listening/scripts/describe_audio.py scratch/audio-capture/rock-master.wav --qa --cross-check

# Verify OpenRouter key discovery without printing any secret characters
python .agents/skills/audio-listening/scripts/describe_audio.py --check-key

# Refresh live audio-capable models on OpenRouter
python .agents/skills/audio-listening/scripts/describe_audio.py --list-live-models
```

## Capturing Fresh Audio in This Repo

- **Generated Strudel tracks (`rock`, `rock-driven`, `electronic`, baselines, stems):**
  Start local Studio (`npm run dev` on `http://127.0.0.1:3000`) and run:
  ```bash
  node --import tsx tools/test-studio-audio-browser.mjs http://127.0.0.1:3000 scratch/strudel-listening
  ```
- **DJ 8-bar crossfade + silent cue control:**
  ```bash
  node tools/test-studio-dj-browser.mjs http://127.0.0.1:3000 --save-listening
  ```
- Pair listening findings with `$music-quality-evaluation` when recording negative examples or adding regression tests.
- Keep generated `.wav`, `.mp3`, and PNG outputs inside ignored `scratch/`.
- Automated/AI listening verifies artifacts, loudness, silence, and rough groove traits; it **never** replaces human subjective listening sign-off or physical dual-output headphone testing.
