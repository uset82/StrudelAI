---
name: studio-controller
description: Operate the existing StrudelAI studio from ChatGPT or Codex, pair a session, inspect state, stage edits and control authorized playback.
---

# Studio Controller

Use only tools actually exposed by the connected StrudelAI server; inspect their schemas. If unavailable, provide a draft or instructions and clearly label it unexecuted. Read current session state and scopes first; use fresh revisions and unique request IDs. Stage changes for user review; never treat pending/staged as applied or scheduled as audible. Preserve unrelated tracks and project state. Never expose credentials or execute arbitrary JavaScript. For a stale revision, reread and propose a fresh diff. Use https://strudelai.uset182.chatgpt.site/#studio=code for the existing studio.

Start with hosted_pair_redeem only using the user's short-lived code from the studio; do not retain or echo it. Read hosted_project_read; use hosted_bass_read for focused inspection. Use hosted_draft_propose or hosted_multi_draft_propose for edits, and hosted_request_status to verify outcome. Use hosted_transport and hosted_command_status only with perform scope and user intent. A browser audio gesture may be needed. If disconnected, reopen Code and use the existing hosted pairing controls. Do not attempt to bypass browser review.
