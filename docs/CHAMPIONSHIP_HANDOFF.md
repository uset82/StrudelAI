# Championship Hardening — Handoff

**Team:** `supervisor` (lead) + `zcode`, `deepseek`, `workbuddy` (executors)
**Plan of record:** `docs/CHAMPIONSHIP_TASK_PLAN.md` (90 tasks, CH0–CH6)
**Separate prompts:** `docs/handoffs/PROMPT_ZCODE.md`, `docs/handoffs/PROMPT_DEEPSEEK.md`, `docs/handoffs/PROMPT_WORKBUDDY.md`
**Folder:** `D:\Proyectos\StrudelAI-main\StrudelAI-main` — one folder only, branch `championship`, base `3006eaf` (PR #56 merged)
**Board (loopback only):** `http://127.0.0.1:4141/` — started with `node "C:/Users/carlos/PROYECTOS/thedelegator/bin/delegator.mjs" chat --port=4141`

## What was set up

- TheDelegator 0.4.0 (`C:/Users/carlos/PROYECTOS/thedelegator`) now runs from the repo root: `agents.manifest.json` and `.delegator/` live in `StrudelAI-main` (they were moved from the parent folder; the old four-agent mailbox is archived in `.delegator/archive-2026-12-26/`). `agents.manifest.json` is git-ignored (local team file).
- Local `main` was fast-forwarded to `origin/main` (`3006eaf`); `championship` was created from it. Nothing was pushed.
- Manifest lanes are disjoint (`delegator doctor` → lanes verified disjoint). Only remaining doctor warning is `gh` not authenticated on this machine — not needed for local work.
- `delegator prompts` still prints generic steps (fetch/rebase/push, `delegator check`). **On this shared folder those steps do not apply** — the three prompt files override them. Follow the prompt files.

## Who does what

| Agent | Owns (write) | Plan phases |
| --- | --- | --- |
| `supervisor` | `agents.manifest.json`, `.delegator/**`, `docs/CHAMPIONSHIP_*.md`, `docs/handoffs/**` | reviews, verifies, integrates, ticks the plan |
| `zcode` | `src/lib/studio/hosted/**`, `hostedLanes.ts`, `hosted-openapi.ts`, `browser-*.ts`, `performanceProtocol.ts`, `liveTake.ts`, `liveSetlist.ts`, `liveMixMoves.ts`, `transitionPlan.ts`, `codeMixerRouting.ts`, `liveSlotValidator.ts`, `src/components/StudioPairingPanel.tsx`, `src/components/code3d/LiveTakePanel.tsx`, `src/lib/dj/**`, `src/lib/audio/{codePlaybackMixer,workstationMasterBus,studioCapture,gateTimeline}.ts`, `src/lib/strudel/engine.ts`, `test_studio_hosted_*.ts`, `test_studio_live_take.ts` | CH0.03, CH1, CH2 server side, CH4, CH6.01 |
| `deepseek` | `tools/studio-hosted/**`, `docs/STUDIO_CLIENT_CONTRACT.md`, `docs/STUDIO_COMPATIBILITY.md`, `docs/STUDIO_IDE_GUIDE.md`, `docs/STUDIO_SWITCHES.md` | CH0.04, CH2 client side |
| `workbuddy` | `src/lib/audio/{ears,studioMeter,studioMixerLevels,loudness,studioAudioQa,pcmMeasurement,controlMoves,audioStartupDiagnostics}.ts`, `src/lib/studio/{rehearse,showcaseVideoRecorder,takeArchive}.ts`, `tools/live-dj-bench/**`, `bench/live-dj/**`, `tools/test-live-take-*.mjs`, `tools/test-studio-audio-browser.mjs`, `tools/test-ears-browser.mjs`, `tools/run-browser-tests.mjs`, `test_studio_browser_*.ts`, `test_ears.ts`, `test_rehearse.ts`, `test_live_dj_*.ts`, `test_studio_ears_and_rehearsal.ts`, `docs/LIVE_DJ_BENCH.md`, `docs/evidence/**`, `qa/**` | CH0.01/02/05, CH3, CH5, CH6.02–06.08 |

Anything not listed belongs to nobody yet: ask the supervisor (`question`) before touching it.

## Working protocol (one shared folder, one shared branch)

1. **Start:** read your prompt file and `docs/CHAMPIONSHIP_TASK_PLAN.md`; run
   `node "C:/Users/carlos/PROYECTOS/thedelegator/bin/delegator.mjs" next --agent=<you>`
   and `... inbox --for=<you>`. Answer questions addressed to you with `... reply <message id> --agent=<you> --text="..."`.
2. **Acknowledge the assignment:** `... receipts ack --agent=<you> --task=<ID> --state=received`, then `--state=started` when you begin. If you cannot start or are blocked, `--state=blocked --note="..."`.
3. **Work only inside your lane.** Stage only your own files (`git add <paths>`), never `git add -A` or `git commit -a`. Do not switch branch, rebase, fetch, merge, or create worktrees/clones. Do not push. If `index.lock` exists, wait a few seconds and retry (another agent is committing). Leave Carlos's uncommitted files alone: `NEWCHANGES/NEWCHANGES.md`, `.zcode/`, `StrudelAI-Sites-Plugin-Integration/*.zip`.
4. **Commit** with the task id, e.g. `git commit -m "CH1.02: queue early move once or reject with safe retry time"`. Small, reviewable commits; no `--amend`, no hooks skipped.
5. **Verify** before delivering: `npx tsc --noEmit` (project gate) plus the task's own test command (e.g. `npx tsx --test test_ears.ts`, `node --test "tools/studio-hosted/tests/*.test.mjs"`). Report exactly what you ran and what you did **not** test.
6. **Deliver on the exact commit you tested:**
   `... deliver --agent=<you> --task=<ID> --sha=<commit> --test-cmd="<cmd>" --test-result=passed|failed --untested="<what was not run>" --text="<what changed, files, evidence>"`
7. **Talk:** progress/blockers → `... say --from=<you> --to=supervisor --type=progress_report --text="..."`; blocking question → `--type=question --text="..."`. No secrets, tokens, `.env` values or pairing codes in any message or commit.
8. **Wait for the decision:** `next --agent=<you>` shows `accepted` or `changes_requested`. If changes are requested, fix and deliver a new commit with the same task id.
9. **Do not run `delegator check` as a gate** here: on a shared branch it compares the whole branch (other agents' files included) against one lane. The supervisor verifies lane compliance per delivery commit (`git show --stat <sha>`).

## Review gate (supervisor)

For each delivery the supervisor: reads `git show --stat <sha>` and checks every path is in the lane; runs the stated test on that exact SHA; checks the acceptance line in the plan; records `delegator decide --from=supervisor --task=<ID> --agent=<name> --verdict=accepted|changes_requested --checked="..." --text="..."`; ticks the checkbox in `docs/CHAMPIONSHIP_TASK_PLAN.md` only when accepted. `main` is not merged and nothing is pushed without Carlos's approval.

## Waves

| Wave | ZCode | DeepSeek | WorkBuddy |
| --- | --- | --- | --- |
| 1 | CH0.03, CH1.01–CH1.04 | CH2.08, CH2.09, CH2.14 | CH0.01, CH0.02, CH0.05, CH3.01, CH3.06 |
| 2 | CH1.05–CH1.08, CH2.01–CH2.07 | CH0.04, CH2.10–CH2.13 | CH3.02–CH3.05, CH3.07–CH3.10 |
| 3 | CH4.01–CH4.21 | CH2.14 refresh, docs | CH5.01–CH5.24 |
| 4 | CH6.01 | docs sign-off | CH6.02–CH6.08 |

The supervisor assigns Wave 1 now; Wave 2+ assignments follow when a wave closes or earlier tasks land. Agents may pull the next unblocked task from their prompt only after the current one is delivered.

## Where the proposal lives

`NEWCHANGES/NEWCHANGES.md` (working-tree copy, Carlos's file, not to be edited): sections 1–7 = reliability, startup/reconnect, measurement, control parity, the three rounds, reproducibility, release verification; "DJ deck access and open-source options" = library + hybrid transport + OSS comparison; "First hybrid test" = the bar-17/21/25 scenario. Every proposal line maps to a CH task in the plan; the phase text keeps the original wording where it matters.
