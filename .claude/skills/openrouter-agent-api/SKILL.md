---
name: openrouter-agent-api
description: "Harden the OpenRouter Agent SDK path for this Strudel assistant. Use when changing `src/lib/music-agent/openrouterAgent.ts`, `/api/agent` provider fallback behavior, model candidate loops, timeout or cost caps, typed tools, debug metadata, response schemas, or stable local fallback behavior when OpenRouter is unavailable."
---

<!-- generated-by: tools/agent-skills/sync-claude-skills.mjs · source: .agents/skills/openrouter-agent-api/SKILL.md · do not edit here -->

# openrouter-agent-api

This is the Claude Code entry for a skill shared by every agent in this repository (Claude, Codex,
Antigravity, ZCode and DeepSeek). The skill lives in one place so it never drifts between tools:

1. Read `.agents/skills/openrouter-agent-api/SKILL.md` in full now, before doing anything else.
2. Follow it as if it were this file. Its relative links (for example `references/...`) resolve from `.agents/skills/openrouter-agent-api/`.
3. All paths are relative to the repository root.

To change the skill, edit `.agents/skills/openrouter-agent-api/SKILL.md`, then run `node tools/agent-skills/sync-claude-skills.mjs`.
