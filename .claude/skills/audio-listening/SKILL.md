---
name: audio-listening
description: "Inspect and listen to local audio renders (.wav, .mp3, .flac, .m4a, .ogg, .opus) for Strudel and DJ quality evaluation. Provides two channels adapted from uset82/claude-audio-listening-skill: look_at_audio.py renders spectrograms, waveforms, and EBU R128 loudness locally with no API key or network; describe_audio.py relays audio to OpenRouter (defaulting to google/gemini-2.5-flash) with silence pre-checks, audio_tokens verification, and an objective --qa mode."
---

<!-- generated-by: tools/agent-skills/sync-claude-skills.mjs · source: .agents/skills/audio-listening/SKILL.md · do not edit here -->

# audio-listening

This is the Claude Code entry for a skill shared by every agent in this repository (Claude, Codex,
Antigravity, ZCode and DeepSeek). The skill lives in one place so it never drifts between tools:

1. Read `.agents/skills/audio-listening/SKILL.md` in full now, before doing anything else.
2. Follow it as if it were this file. Its relative links (for example `references/...`) resolve from `.agents/skills/audio-listening/`.
3. All paths are relative to the repository root.

To change the skill, edit `.agents/skills/audio-listening/SKILL.md`, then run `node tools/agent-skills/sync-claude-skills.mjs`.
