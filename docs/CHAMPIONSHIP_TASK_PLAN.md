# StrudelAI Live-DJ Championship — Task Plan (CH0–CH6)

**Status:** active · **Branch:** `championship` (from `main` @ `3006eaf`, PR #56) · **Plan owner:** `supervisor`
**Source:** `NEWCHANGES/NEWCHANGES.md` (the post-performance review and the 82-task proposal, sections 1–7 + "DJ deck access" + "First hybrid test" + "Where open source can save work").
**Reference revision used by the review:** `2be1b9b` (some symptoms may already be fixed on `3006eaf`; CH0.01 checks first).

A checkbox is ticked `[x]` only after the task is implemented, its tests pass, the supervisor has reviewed the exact commit and accepted it (`delegator decide --verdict=accepted`). Untested work stays `[ ]`.

## Team and lanes

| Agent | Role | Lane (write) | Start |
| --- | --- | --- | --- |
| `supervisor` | Lead: reviews, verifies, integrates, updates this plan | `agents.manifest.json`, `.delegator/**`, `docs/CHAMPIONSHIP_*.md`, `docs/handoffs/**` | now |
| `zcode` | Executor: hosted control, live transport, hybrid DJ studio | `src/lib/studio/hosted/**`, `hostedLanes.ts`, `hosted-openapi.ts`, `browser-*.ts`, `performanceProtocol.ts`, `liveTake.ts`, `liveSetlist.ts`, `liveMixMoves.ts`, `transitionPlan.ts`, `codeMixerRouting.ts`, `liveSlotValidator.ts`, `src/components/StudioPairingPanel.tsx`, `src/components/code3d/LiveTakePanel.tsx`, `src/lib/dj/**`, `src/lib/audio/codePlaybackMixer.ts`, `workstationMasterBus.ts`, `studioCapture.ts`, `gateTimeline.ts`, `src/lib/strudel/engine.ts`, `test_studio_hosted_*.ts`, `test_studio_live_take.ts` | Wave 1 |
| `deepseek` | Executor: IDE clients, client contract, docs | `tools/studio-hosted/**`, `docs/STUDIO_CLIENT_CONTRACT.md`, `docs/STUDIO_COMPATIBILITY.md`, `docs/STUDIO_IDE_GUIDE.md`, `docs/STUDIO_SWITCHES.md` | Wave 1 |
| `workbuddy` | Executor: audio measurement, benchmark fairness, QA | `src/lib/audio/ears.ts`, `studioMeter.ts`, `studioMixerLevels.ts`, `loudness.ts`, `studioAudioQa.ts`, `pcmMeasurement.ts`, `controlMoves.ts`, `audioStartupDiagnostics.ts`, `src/lib/studio/rehearse.ts`, `showcaseVideoRecorder.ts`, `takeArchive.ts`, `tools/live-dj-bench/**`, `bench/live-dj/**`, `tools/test-live-take-*.mjs`, `tools/test-studio-audio-browser.mjs`, `tools/test-ears-browser.mjs`, `tools/run-browser-tests.mjs`, `test_studio_browser_*.ts`, `test_ears.ts`, `test_rehearse.ts`, `test_live_dj_*.ts`, `test_studio_ears_and_rehearsal.ts`, `docs/LIVE_DJ_BENCH.md`, `docs/evidence/**`, `qa/**` | Wave 1 |

**Shared folder rule:** one folder (`D:\Proyectos\StrudelAI-main\StrudelAI-main`), branch `championship`, no worktrees, no clones, no branch switching, no pushes. Every agent stages **only its own lane files** (`git add <paths>`), never `git add -A` / `git commit -a`. The supervisor integrates and is the only one who pushes, and only after Carlos approves. The uncommitted `NEWCHANGES/NEWCHANGES.md`, `.zcode/` and `StrudelAI-Sites-Plugin-Integration/*.zip` in the working tree are Carlos's and must not be staged, reverted or deleted.

## Waves

| Wave | ZCode | DeepSeek | WorkBuddy |
| --- | --- | --- | --- |
| **1 — start now** | CH0.03, CH1.01–CH1.04 | CH2.08, CH2.09, CH2.14 | CH0.01, CH0.02, CH0.05, CH3.01, CH3.06 |
| **2** | CH1.05–CH1.08, CH2.01–CH2.07 | CH0.04, CH2.10–CH2.13 | CH3.02–CH3.05, CH3.07–CH3.10 |
| **3** | CH4.01–CH4.21 | CH2.14 refresh after CH4, CH6 docs | CH5.01–CH5.24 |
| **4 — release gate** | CH6.01 | docs sign-off | CH6.02–CH6.08 |

Dependencies: CH0.04 needs CH0.03; CH2.09/CH2.10 need CH2.01–CH2.07 (server side); CH3.09/CH3.10 verify CH2.06/CH2.07; CH6.* runs after the phase it verifies. A blocked task is reported with `delegator say --type=question`, not silently skipped.

---

## Phase CH0 — Baseline, evidence and shared instrumentation

- [ ] **CH0.01** `[WB]` Compare the chosen release (`championship` @ `3006eaf`) with `2be1b9b` and any completed benchmark work; record which fixes already exist and keep regression tests for them. — *Out:* `docs/evidence/championship/baseline.md` (commit ranges, per-symptom status: present / already fixed / cannot reproduce, test names). *Done when:* every symptom named in the proposal has a verdict backed by a file or a test run.
- [ ] **CH0.02** `[WB]` Fixed, original reference performance harness: same device, sample rate, browser, assets and recording settings for every repeat; one documented command. — *Out:* harness in `tools/live-dj-bench/` + `docs/evidence/championship/reference-run.md`. *Done when:* two consecutive runs on the same build produce comparable evidence files.
- [ ] **CH0.03** `[ZC]` Common timeline instrumentation: pairing, audio unlock, sample readiness, first audible bar, command receipt, execution, audible change, restored control — all stamped on one clock and exported with the take log. — *Files:* `src/lib/studio/hosted/**`, `src/lib/studio/browser-perform.ts`, `liveTake.ts`. *Done when:* a recorded take log contains the events with timestamps and a test asserts their ordering.
- [ ] **CH0.04** `[DS]` Timeline report in the client: `live-cli timeline` (and MCP tool) prints delays in ms and bars, rejected actions, retries, recovery time and user interventions; missing observations are shown as missing, never as 0. — *Files:* `tools/studio-hosted/live-cli.mjs`, `tools/studio-hosted/mcp-server.mjs`, `tools/studio-hosted/tests/`. *Done when:* CLI test on a fixture take log matches hand-computed values.
- [ ] **CH0.05** `[WB]` Performer notes protocol: a template where the performer marks intended changes that were postponed or abandoned; comparison method against control failures and blind listening before attributing a creative effect. — *Out:* `docs/evidence/championship/performer-notes-template.md`.

## Phase CH1 — Keep the AI in control through startup and reconnects (`ZCode`)

Reference: `src/lib/studio/hosted/service.ts`, `types.ts`, `src/components/StudioPairingPanel.tsx`. One hypothesis is a rejected update that blocks later acknowledgments until the session lease expires — preserve other explanations until a trace identifies the cause.

- [ ] **CH1.01** `[ZC]` Startup trials: cold start with slow sounds, warm start, failed sample. Send the first move before readiness, at the first bar and immediately after, as separate trials. — *Done when:* each trial has a deterministic expected outcome and a test.
- [ ] **CH1.02** `[ZC]` Early-move response: either queue it once for a valid bar or reject it with the earliest safe retry time. Never silently drop it. — *Done when:* both branches covered by unit tests.
- [ ] **CH1.03** `[ZC]` Send fresh moves just before and after the 30-second lease boundary and again after 60 seconds; confirm each accepted move is heard exactly once. — *Done when:* test proves exactly-once delivery and the audible effect.
- [ ] **CH1.04** `[ZC]` Trace command acknowledgments separately from connection renewals. If a failed receipt blocks renewals, isolate the two paths and bound retries. — *Done when:* a regression test reproduces the old block and passes with the fix; retry bound asserted.
- [ ] **CH1.05** `[ZC]` Handle duplicated, delayed and out-of-order receipts; verify displayed state matches the engine after each case. — *Done when:* tests cover all three cases.
- [ ] **CH1.06** `[ZC]` Disconnect the controller during a transition: keep the last valid sound playing and show who currently has control. — *Done when:* test proves audio continues and the UI/state reports control lost.
- [ ] **CH1.07** `[ZC]` Reconnect and read the current bar, tempo, meter, active parts and pending cues; discard expired instructions; verify a new move on the next safe bar. — *Done when:* reconnect test covers a stale pending cue and a fresh move.
- [ ] **CH1.08** `[ZC]` Revoke permission during a reconnect: the previous controller stays disconnected; the musician can always stop or take over. — *Done when:* revocation test passes with a reconnect in flight.

## Phase CH2 — One usable control surface for every model and IDE

Server side (`ZCode`), client side (`DeepSeek`). Reference: `src/lib/studio/hosted/mcp.ts`, `tools/studio-hosted/mcp-server.mjs`, `tools/studio-hosted/live-cli.mjs`.

- [ ] **CH2.01** `[ZC]` One concise state view: current bar and beat, next safe bar, meter, active deck and Strudel parts, cue positions, queued moves, controller and audio health. — *Done when:* schema + test; values agree with the engine in a test.
- [ ] **CH2.02** `[ZC]` Show how much lead time remains using the engine's meter-aware clock; test tempo changes, 4/4 and 7/8 at a bar boundary. — *Done when:* tests for both meters and a tempo change.
- [ ] **CH2.03** `[ZC]` One operation to prepare, validate and schedule a group of changes; reject an invalid group before any part reaches the live mix. — *Done when:* atomicity test (invalid group → zero changes applied).
- [ ] **CH2.04** `[ZC]` Replace or cancel a future cue and recover the last stable arrangement; test cancellation just before and after the scheduling cutoff. — *Done when:* cutoff tests on both sides.
- [ ] **CH2.05** `[ZC]` Duplicate submissions, slow model responses and interrupted tool calls return enough state to continue without repeating a move. — *Done when:* idempotency test on the server path.
- [ ] **CH2.06** `[ZC]` Preview an upcoming change without touching the audience mix (dry-run/preview path). — *Done when:* an isolated test signal proves preview never reaches the master (verified with WB CH3.09).
- [ ] **CH2.07** `[ZC]` After an audible change, return a short before-and-after comparison with the affected part, the actual bar and any uncertainty; flag stale data during a reconnect. — *Done when:* response shape + test with a stale snapshot.
- [ ] **CH2.08** `[DS]` Publish a versioned client contract: commands, argument limits, permissions and response fields. — *Out:* `docs/STUDIO_CLIENT_CONTRACT.md` + `tools/studio-hosted/contract.mjs` (version constant + validation). *Done when:* contract test checks the examples against the server schema.
- [ ] **CH2.09** `[DS]` Parity: the same deck transition, live Strudel edit and combined monitoring check through `hosted/mcp.ts` (server), `mcp-server.mjs` (stdio) and `live-cli.mjs`; add a parity test. — *Done when:* one test runs the three paths and compares results.
- [ ] **CH2.10** `[DS]` CLI + MCP stdio expose the state view (CH2.01), lead time (CH2.02), group op (CH2.03), cue replace/cancel/recover (CH2.04), preview (CH2.06) and timeline (CH0.04). — *Done when:* each has a CLI test and an MCP test.
- [ ] **CH2.11** `[DS]` Client-side idempotency and retries: duplicate submissions, slow model response and interrupted tool call never repeat a move. — *Done when:* test simulates a lost reply and a retry.
- [ ] **CH2.12** `[DS]` Timing breakdown from a new request to a verified audible response: model thinking, IDE/transport delay, engine scheduling delay and any unmeasured interval reported separately. — *Done when:* CLI output shows the four buckets and marks unknowns.
- [ ] **CH2.13** `[DS]` Run the same discovery and command examples in each competing IDE; add copyable examples under `tools/studio-hosted/examples/`. — *Done when:* `examples.test.mjs` / `ide-examples.test.mjs` pass and the matrix is recorded.
- [ ] **CH2.14** `[DS]` Update the compatibility table and guides for ZCode, WorkBuddy, DeepSeek, Cursor, Claude Code and Codex (`docs/STUDIO_COMPATIBILITY.md`, `docs/STUDIO_IDE_GUIDE.md`, `docs/STUDIO_SWITCHES.md`). — *Done when:* every command in the contract has a verified / untested label per IDE; untested is never written as supported.

## Phase CH3 — Make the audience output measurable (`WorkBuddy`)

Reference: `src/lib/audio/ears.ts` (rolling measurements before the limiter; broad low band includes <200 Hz; the paired AI had no direct listening feed in the recorded session).

- [ ] **CH3.01** `[WB]` Label every reading with measurement point, time window, age and coverage; distinguish a missing sample from a silent channel. — *Files:* `ears.ts`, `studioMeter.ts`, `studioMixerLevels.ts`, `test_ears.ts`. *Done when:* type/field changes + tests for missing vs silent.
- [ ] **CH3.02** `[WB]` Keep measurement points separate: internal mix, live master after limiting, speaker timing and decoded capture; keep later mastering out of technical scoring. — *Done when:* the readings carry the point label and a test asserts the label; scoring reads only the intended point.
- [ ] **CH3.03** `[WB]` Reproduce gaps with recording off, audio capture on and video capture on; repeat under controlled load and log the interval of each gap. — *Out:* `docs/evidence/championship/gaps.md` + script in `tools/live-dj-bench/` or `tools/test-*`.
- [ ] **CH3.04** `[WB]` Verify the dropout detector with known gaps and intentional rests: a musical pause and a stalled audio device must produce different reports. — *Done when:* tests for both.
- [ ] **CH3.05** `[WB]` Profile work around each reproduced gap; move any confirmed expensive analysis, loading or encoding away from time-critical playback; rerun the same trial. — *Done when:* before/after evidence in `gaps.md`.
- [ ] **CH3.06** `[WB]` Expose sub-bass below 60 Hz separately from the wider low band; verify the labels with isolated 45, 110 and 170 Hz probes and a silent input. — *Done when:* tests for all four inputs.
- [ ] **CH3.07** `[WB]` Compare the two Midnight sections: the feedback must distinguish the weaker sub-bass without warning on an intentional breakdown. — *Done when:* test with a breakdown section produces no false warning.
- [ ] **CH3.08** `[WB]` Check loudness, peak and clipping on both the live master and the decoded recording; test matched quiet and loud transitions for pumping, clicks and abrupt changes. — *Done when:* tests/evidence cover both measurement points.
- [ ] **CH3.09** `[WB]` Isolated-signal test that the AI preview (CH2.06) never leaks into the master. — *Done when:* test passes with the preview active and master silent.
- [ ] **CH3.10** `[WB]` Verify the before/after feedback (CH2.07): affected part, actual bar, uncertainty, and stale-data labelling during a reconnect. — *Done when:* tests read the response fields from a fixture.

## Phase CH4 — Hybrid DJ studio and music library (`ZCode`, Wave 3)

Every model and IDE pair gets the same authorized collection, separated parts and Strudel instruments. Code is a third source; both file decks stay available. Reference: `src/lib/studio/hosted/mcp.ts`, `src/components/DJMixerView.tsx`, `src/components/SonicInterface.tsx`, `src/lib/strudel/engine.ts`, `docs/DJ_MIXER_GUIDE.md`.

**Library and access**
- [ ] **CH4.01** `[ZC]` Scope access to a collection the musician explicitly shares; use track IDs and display metadata; test that the AI cannot see local paths, unrelated tracks or files after access is revoked.
- [ ] **CH4.02** `[ZC]` Freeze each round's file checksums, order, repeated entries, cue points, beat grids, key, loudness and analysis version; refuse to start a ranked session when an asset is missing or changed.
- [ ] **CH4.03** `[ZC]` Check each file for decoding errors, duration, first downbeat and half/double tempo estimates; keep manual corrections in the shared collection.
- [ ] **CH4.04** `[ZC]` Synchronized stems for the same tracks to every pair; align to the original downbeat; switch between stereo playback and stems without layering both versions.
- [ ] **CH4.05** `[ZC]` Individual mute, solo, gain and restore per stem; test a vocal over new Strudel drums and restoring the backing in time.
- [ ] **CH4.06** `[ZC]` Same approved deck commands per IDE: browse, load, private cue, beatmatch, EQ, looping, fader changes and stop; keep an immediate musician override.
- [ ] **CH4.07** `[ZC]` Test the same two-track blend on every supported connection; verify what reached the audience during the bass swap and that cue audio stayed private.
- [ ] **CH4.08** `[ZC]` Start with two cleared, preloaded tracks; check downbeat timing against the files; log tempo matching and any pitch change.
- [ ] **CH4.09** `[ZC]` For sets with more than two tracks, replace the recorder's source lock only for a silent, unused deck; a load failure leaves the current mix and recording intact.
- [ ] **CH4.10** `[ZC]` Record which approved tracks and stems entered the mix and when; deny an unapproved replacement without exposing local paths or interrupting the set.
- [ ] **CH4.11** `[ZC]` Capture beyond the recorder's 120-second / 24 MiB limit (64 bars at 112 BPM in 4/4 + 2 s tail ≈ 139.14 s); verify audio through the last sample and bound memory for longer sets.
- [ ] **CH4.12** `[ZC]` Combine DJ output and the five Code parts once before final limiting; feed the same live stereo master to audience and recorder; check doubled signals, private cue leakage and partial recordings.

**Hybrid transport (first hybrid test: 2 approved tracks + live Strudel percussion; 120 BPM 4/4, 8 bars = 16 s)**
- [ ] **CH4.13** `[ZC]` Keep the hybrid transport and its permissions alive independently of the visible view; reuse the DJ recorder's audio capture and cue sheet where they preserve all sources. *(Known bug: leaving the DJ view can cancel a running transition.)*
- [ ] **CH4.14** `[ZC]` Align the first beat of Deck A's phrase with take bar 17; map the scheduled transition and the Strudel change to one future audio time using `src/lib/dj/transition.ts` and `readLiveTakeClock()` in `src/lib/strudel/engine.ts`.
- [ ] **CH4.15** `[ZC]` Before bar 17 check Deck B decoded, the cue correct and the Strudel part valid; if any fails, keep A playing and offer the next safe phrase.
- [ ] **CH4.16** `[ZC]` At bar 17 start Deck B from its cue and add the live part; begin an eight-bar fade A→B; compare recorded beats against expected times (accounting for intentional leading silence).
- [ ] **CH4.17** `[ZC]` At bar 21 switch between DJ and Code views; change only the new percussion; keep control, timing, the fade and the recording intact.
- [ ] **CH4.18** `[ZC]` At bar 25 verify A has faded out, B and the edited percussion remain in time, and the full recording contains the transition; check isolated signals as well as the combined output.
- [ ] **CH4.19** `[ZC]` Repeat with monitoring muted, a slow AI response, a control reconnect and a missing cue; reject any unsafe late start; verify a fresh cue succeeds after recovery.
- [ ] **CH4.20** `[ZC]` Change tempo before the transition: recalculate the target time or return a clear refusal; test a meter the deck logic cannot align and prevent a silent assumption of 4/4.
- [ ] **CH4.21** `[ZC]` Confirm that ending the session or revoking permission still disarms pending AI actions; standalone DJ and Code sessions keep their original routing and stop behaviour.

## Phase CH5 — Championship benchmark, scoring and fairness (`WorkBuddy`, Wave 3)

Build on `docs/LIVE_DJ_BENCH.md` and `tools/live-dj-bench/`. The scripted reference stays a technical check on the studio; its score cannot establish which AI performs best.

**Scoring model**
- [ ] **CH5.01** `[WB]` Round weights: The Perfect Set 70 % listening / 30 % technical; The Live Challenge 50 / 50; The Recovery Challenge 40 / 60. Each round contributes equally to the overall result; round scores averaged unrounded.
- [ ] **CH5.02** `[WB]` Combined score engine (`tools/live-dj-bench/championship.mjs` or extend `score.mjs`) + unit tests: listening 90 and technical 70 give 84, 80 and 78 for the rounds and 80.67 overall; a perfect score is 100 in every round.
- [ ] **CH5.03** `[WB]` Missing required ballot, original recording or technical observation holds the ranking: missing data is never zero and never shifts weight to another category.
- [ ] **CH5.04** `[WB]` Contrasting examples: a louder copy of an identical mix, a polished set that misses a surprise cue, and an audible recovery that needs no operator rescue.
- [ ] **CH5.05** `[WB]` Separate a contestant failure from a broken recorder: a failed attempt counts under the published rules; withhold the affected comparison when required evidence is missing.
- [ ] **CH5.06** `[WB]` Rank each round separately; average all three unrounded round scores equally for the overall result; handle ties, failed attempts and reruns before showing the champion.
- [ ] **CH5.07** `[WB]` Recompute results from saved evidence: another reviewer obtains the same rankings and can inspect disputed cue times.
- [ ] **CH5.08** `[WB]` Match each scored cue to a unique expected cue and the correct take; test duplicate events, extra flourishes, missing actual bars and records from another run.
- [ ] **CH5.09** `[WB]` Derive timing and level measurements from independent observations; reject any test that awards full points from requested timing or an entrant's self-report.
- [ ] **CH5.10** `[WB]` Compare only matching round, task, environment and scoring versions; prove that mixed trials cannot produce a winner.

**Fair conditions and provenance**
- [ ] **CH5.11** `[WB]` Attach each run to its model version, IDE and extension versions, tool set, project revision, prompt, permitted assets, budget, recording settings and judging rules.
- [ ] **CH5.12** `[WB]` Reset session history, prior queues, levels, tempo and saved cues between entrants; rotate playing order and isolate private surprise prompts.
- [ ] **CH5.13** `[WB]` Same clock, audio hardware, network conditions, tool permissions and time budget; log provider latency and rate limits; identify any trial outside the agreed conditions.
- [ ] **CH5.14** `[WB]` Run several matched trials per pair; keep all attempts; report variation; publish the rerun rule before revealing the scenarios.
- [ ] **CH5.15** `[WB]` Preserve the existing scripted benchmark as a technical reference; keep its results and automated musicality estimates separate from the human listening score.
- [ ] **CH5.16** `[WB]` Prepare anonymous, loudness-matched listening copies; keep originals for technical measurements; randomize listening order and allow a tie.
- [ ] **CH5.17** `[WB]` Blind listener ballot: groove, musical development, originality, transitions and response to the challenge; show the prompt, hide model and IDE, collect the same number of independent ballots for every entry.

**Rounds**
- [ ] **CH5.18** `[WB]` Prepared set (The Perfect Set): same tracks, stems, Strudel sounds, brief and preparation budget per pair; record the first scored take; check structure, transitions, dynamics and continuity.
- [ ] **CH5.19** `[WB]` Live Challenge: reveal the same hidden request at the same musical position for matched runs; keep future requests out of contestant files, prompts and state; record reveal, delivery, submission and audible result; a matching change queued before the reveal gets no response credit.
- [ ] **CH5.20** `[WB]` Challenge cases: a request to retain a vocal while changing its backing (on-time action that stays muted / late audible action / valid response scored by actual outcome); two surprise requests with opposing musical goals where a generic volume increase cannot satisfy both.
- [ ] **CH5.21** `[WB]` Recovery Challenge: interrupt control during the same hybrid transition; measure gaps, time to regain control and the first fresh cue that reaches the audience; a simulated recovery where the loop continues but the controller stays offline gets continuity credit only.
- [ ] **CH5.22** `[WB]` Run a scripted reference before and after each trial group; flag a faulty test environment separately from a failure caused by a contestant.

**Open-source research and prepared assets**
- [ ] **CH5.23** `[WB]` Compare Harmony, Spotiarr, Jarri Spooty, Spooty, spotDL and Demucs with existing StrudelAI functions; record exact version, maintenance status, code licence, separate weight terms and redistribution rights. — *Out:* `docs/evidence/championship/oss-review.md`.
- [ ] **CH5.24** `[WB]` Validate separated parts against the stereo source for alignment, leakage and balance; preserve the residual part as such; use the same verified exports for every entrant. Also test the prepared collection offline: duplicate titles, reordered playlists, corrupt media and a changed file; no background sync may substitute music during a scored take.

## Phase CH6 — Verification and release gate

- [ ] **CH6.01** `[ZC]` Extend `test_studio_hosted_perform.ts` for the precise startup and acknowledgment sequence; retain existing revocation and reconnect coverage.
- [ ] **CH6.02** `[WB]` Extend `test_studio_browser_perform.ts` for the same sequence; retain existing revocation and reconnect coverage.
- [ ] **CH6.03** `[WB]` Run `tools/test-live-take-reconnect.mjs` explicitly if the browser suite still omits it; verify control with a new command after audio resumes.
- [ ] **CH6.04** `[WB]` Run the full hidden, muted browser suite with hosted pairing enabled: `npm run test:browser -- http://127.0.0.1:<port>`; include the ears, rehearsal, meter and deck tests.
- [ ] **CH6.05** `[SUPERVISOR]` Run `npm run lint`, `npm run test:music-quality` and the coordinated `npm run build`; check existing API responses for regressions.
- [ ] **CH6.06** `[WB]` Repeat an end-to-end set with real output and a separate listening check; a muted automated test alone cannot establish speaker quality.
- [ ] **CH6.07** `[WB]` Pilot at least two model × IDE pairs on matched scenarios before opening rankings; compare the same model across IDEs and the same IDE across models where available.
- [ ] **CH6.08** `[WB]` Keep sanitized evidence under the project's test-output rules: no credentials, pairing secrets or unauthorized recordings; retain small reproducible reports and remove large temporary captures after review.

---

## Task count

| Phase | Owner | Tasks |
| --- | --- | --- |
| CH0 Baseline & instrumentation | WB / ZC / DS | 5 |
| CH1 Control through startup & reconnects | ZC | 8 |
| CH2 Control surface parity | ZC / DS | 14 |
| CH3 Audience output measurable | WB | 10 |
| CH4 Hybrid DJ studio & library | ZC | 21 |
| CH5 Championship benchmark & fairness | WB | 24 |
| CH6 Verification & release gate | WB / ZC / SUP | 8 |
| **Total** | | **90** |

## Review gate (supervisor)

For every delivery the supervisor: (1) reads `git show --stat <sha>` and confirms every path is in the agent's lane; (2) runs the stated test command on that exact SHA; (3) checks the acceptance criterion in this file; (4) records `delegator decide --from=supervisor --task=<ID> --agent=<name> --verdict=accepted|changes_requested --checked="..." --text="..."`; (5) ticks the checkbox here only when accepted. No push and no merge into `main` without Carlos's approval.
