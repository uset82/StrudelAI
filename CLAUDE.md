@AGENTS.md

# CLAUDE.md — working notes for Claude Code in StrudelAI

- **Role:** lead architect and integrator for the agent team (`../agents.manifest.json`; ownership in `AGENTS.md`).
- **Current project:** Garden 3D Botanical Synthesizer.
  - Checklist: `taskplan.md` → "Garden 3D Botanical Synthesizer (G1–G10)".
  - Lane prompts for Codex, ZCode and DeepSeek: `docs/GARDEN_3D_AGENT_PROMPTS.md`. Each requires the four frontend design skills and the role cards.
  - Role cards: `.claude/agents/` (mirrored in `.agents/agents/` for the other tools).
  - Design spec: `docs/design/garden-3d/`. Reference: `assets/references/garden-target.webp`.
- **One folder.** This is the only StrudelAI folder, and all agents share it. Never create a worktree, clone or copy, not even for tests. The full rule is in `AGENTS.md` → "One Folder".
  - Switch branches only while you hold the folder and it has no unsaved work. Never run `git reset --hard`, `clean` or `stash`.
  - No commits or pushes unless the user asks.
  - Edit only the files you own. Re-read shared files right before editing them, and only append to docs other agents own.
- **Dev server:** this folder's `next dev` at `http://127.0.0.1:3163`. Only one can run at a time (`.next/dev/lock`). If it is down, run `PORT=3163 npm run dev`.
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

## Blender 3D director
- Skill: `.agents/skills/blender-3d-director/SKILL.md` (+ `art-direction.md`, `prompt-library.md`, `qa-and-ship.md`). It owns art direction, the tool loop and delivery checks; `blender-3d-workflow` still owns geometry rules.
- Look: `tools/blender/style-presets/*.json`. In-app surfaces use `strudel-hardware` / `grow-subsoil`; `strudel-visual-style` owns the palette.
- Tools: `blender_run`, `blender_inspect`, `blender_style`, `blender_parts` (DSH `@local/dsh-3d-studio`). Shell equivalent: `blender -b -noaudio --python tools/blender/blender_studio.py -- report|style ...`, then `node tools/blender/contact_sheet.mjs ...`.
- Loop: build one part, `blender_inspect` at 768 px, open the contact sheet, list defects in `cm`/`mm`, fix, max 3 rounds.

## Shared skills and slash commands (Claude Code)

- **Bridges.** Every repo skill lives once, in `.agents/skills/<name>/SKILL.md`. Claude Code sees all of them through the bridges in `.claude/skills/`, which `node tools/agent-skills/sync-claude-skills.mjs` generates (`--check` lists stale ones). Edit only the canonical file, then re-run the sync.
- **Buttons.** Buttons, keys, pads, toggles, pills, chips and command rows use `strudel-optical-button` together with `strudel-visual-style`.
- **Slash commands** (`.claude/commands/`):
  - `/glass-button "<label>" [secondary|commit|alive] [css|render|glb|prompt]`
  - `/blender-part <asset>/<part>`
  - `/blender-ship <asset> [web|engine|roblox|print]`
  - `/blender-studio <scene|model|animate|product|render|fix> <subject>` loads `.agents/skills/blender-3d-studio/SKILL.md`; other agents read the same skill and `references/command-modes.md`.
- **Which Claude for 3D work:**
  - Opus 5.5 for almost everything.
  - Fable 5.2 for long jobs and whole scenes, and to lead Opus agents.
  - Sonnet 5.5 for simple parts and variants. Give variant subagents `model: "sonnet"`.
