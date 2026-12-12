---
name: music-quality-review
description: Validate music quality, timing, source correctness and audio measurements before applying changes.
---

# Music Quality Review

Use only tools actually exposed by the connected StrudelAI server; inspect their schemas. If unavailable, provide a draft or instructions and clearly label it unexecuted. Read current session state and scopes first; use fresh revisions and unique request IDs. Stage changes for user review; never treat pending/staged as applied or scheduled as audible. Preserve unrelated tracks and project state. Never expose credentials or execute arbitrary JavaScript. For a stale revision, reread and propose a fresh diff. Use https://strudelai.uset182.chatgpt.site/#studio=code for the existing studio.

Separate static syntax validation, sample availability, musical review, runtime playback and audio measurement. Report what actually ran, failed, or was not tested. Assess genre, meter, harmony, arrangement, instrument roles, dynamics and variation. Use actual PCM metrics if available: clipping, peak/RMS, silence and frequency balance. Do not equate a synthetic test with audible browser output. Ask user to audition when listening evidence is missing. Fix the smallest failing section and preserve valid work.
