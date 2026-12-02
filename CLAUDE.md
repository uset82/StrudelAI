@AGENTS.md

# CLAUDE.md — working notes for Claude Code in StrudelAI

- **Role:** lead architect and integrator for the agent team (`../agents.manifest.json`; ownership in `AGENTS.md`).
- **Current project:** Garden 3D Botanical Synthesizer.
  - Checklist: `taskplan.md` → "Garden 3D Botanical Synthesizer (G1–G10)".
  - Lane prompts for Codex, ZCode and DeepSeek: `docs/GARDEN_3D_AGENT_PROMPTS.md`. Each requires the four frontend design skills and the role cards.
  - Role cards: `.claude/agents/` (mirrored in `.agents/agents/` for the other tools).
  - Design spec: `docs/design/garden-3d/`. Reference: `assets/references/garden-target.webp`.
- **This worktree is shared** with other agents' uncommitted work.
  - Never run `git checkout`, `reset`, `clean` or `stash`.
  - No commits or pushes unless the user asks.
  - Edit only the files you own. Re-read shared files right before editing them, and only append to docs other agents own.
- **Dev server:** this worktree's existing `next dev` at `http://127.0.0.1:3163`. Only one is allowed per worktree (`.next/dev/lock`). If it is down, run `PORT=3163 npm run dev`.
- **Checks:**
  - `npx tsc --noEmit`, `npm run lint`, `npm run test:studio`.
  - `npx tsx --test test_studio_garden.ts test_garden_*.ts`.
  - `node tools/test-studio-garden-browser.mjs http://127.0.0.1:3163`.
  - `node tools/test-studio-view-browser.mjs http://127.0.0.1:3163` (0 cold AudioContexts / Workers / mic).
- **Blender 4.5:** `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python tools/blender/<script>.py`
- **Never print or copy `.env.local` values.**

## Blender
- Blender path: `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"` (Windows).
- Run scripts as: `"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" -b --python tools/blender/<script>.py`
- Full workflow skill & prompt recipes: `.agents/skills/blender-3d-workflow/SKILL.md`.
- Keep every step as its own `.py` file under `tools/blender/` so it can be rerun after any change.
- Units: metres, real size. Origin at the base centre (`z = 0`). `Z` is up in Blender (`Y`-up on glTF export).
- Numbers before geometry: maintain `parts.json` / `orthographic-spec.json` (`0 mm` gaps, `anymachine` `0..1` mechanical pivots).
- After every change: run `tools/blender/blender_inspect_and_render.py` (`768 px` EEVEE `front`/`side`/`top`/`three_quarter` preview), open the images, list what is wrong in `cm`/`mm`.
- Max 3 fix rounds per part, then stop and show the user.
