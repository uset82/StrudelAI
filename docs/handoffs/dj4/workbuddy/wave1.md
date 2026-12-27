# WorkBuddy — DJ4 Wave 1 Handoff (WB-W1 · DJ4.05–DJ4.19)

Date: 2026-12-27
Lane: `workbuddy` (Lead Web Audio DSP, Live Transport Resilience & Hybrid DJ+Code Engine)
Base: `f8ae2cf` (`chore(dj4): publish Phase 0 frozen cross-lane contracts ...`)
Status: **ready for Gate 1** (awaiting supervisor acceptance before WB-W2 / DJ4.43–51)

## Files touched (all in my exclusive lane)

| File | Change |
| --- | --- |
| `src/lib/studio/performanceTimeline.ts` (new) | DJ4.05–06 monotonic `PerformanceTimeline` |
| `src/lib/studio/hosted/service.ts` | DJ4.07–08 sync resilience + reconnect state |
| `src/lib/studio/hosted/types.ts` | additive sync result fields + `HostedReconnectState` |
| `src/lib/studio/browser-perform.ts` | DJ4.09–10 deterministic early-move arm-or-reject |
| `src/lib/audio/ears.ts` | DJ4.13–15 v3 FOH reading (parallel, v1 untouched) |
| `src/lib/audio/speakerHealth.ts` (new) | DJ4.16 speaker health + capture mode |
| `src/lib/audio/githubDrumCatalog.ts` | DJ4.18 comma-path catalog + clean-filename fallbacks |
| `src/lib/audio/studioSampleLoader.ts` | DJ4.18 loader fallback wiring |
| `test_dj4_workbuddy_w1.ts` (new) | DJ4.09–18 regression suite (11 tests) |
| `docs/handoffs/dj4/workbuddy/wave1.md` (this file) | handoff |

No files outside my `owns` list were modified.

## DJ4.05–06 · Common monotonic performance timeline

`PerformanceTimeline` (`src/lib/studio/performanceTimeline.ts`):

- **Monotonic clock**: every `record()` clamps a regressed timestamp to the last observed one and marks that hop `missingObservation: true` with `deltaMs/deltaBars = null` (never `0`). The first event and any `missingObservation: true` call are also null-delta.
- **Meter-aware bars**: `barsBetween()` integrates tempo segments and divides by `quartersIn(meter)` — 4/4 = 4, 3/4 = 3, 7/8 = 3.5 quarters per bar.
- **Tempo glides**: `glideTempo({atMs, toMs, bpm})` is a linear BPM ramp integrated exactly `((bpmA + bpmB) / 2) * dt / 60_000`; cutting a glide short with `setTempo()` closes the ramp at the BPM it had reached and drops the now-unreachable constant tail (covered by a unit test).
- **Positions**: `syncPosition({bar, beat, meter, bpm})` anchors the musical position; `positionAt()` derives `{bar, beat, meter, bpm}`.
- **Intents**: `noteIntent()` / `recordRejectedMove()` store executed, postponed and abandoned moves with reasons and `relatedRequestId`; `summary()` reports `retryCount` (same `requestId` received more than once), `rejectedIntentCount`, `missingObservationCount`, `missingMilestones`, `durationMs`, `barSpan`.
- Emits the frozen `PerformanceTimelineEvent` shape from `dj4Contracts.ts`.

## DJ4.07–08 · Hosted sync resilience

`HostedPairingService.syncBrowser` (`src/lib/studio/hosted/service.ts`):

- **`scheduled -> applied` accepted** for `perform` and `take_control` (startup move that ran at its bar before the browser armed it). `completed`/`cancelled`/`expired` from `scheduled` remain valid for `perform`/`rehearse` as before.
- **Per-item `commandUpdateResults[]`**: every incoming update is evaluated after this sync's pending command acks (so `ack: scheduled` + `update: applied` in one sync is coherent). Rejected receipts return **HTTP 200** with `{requestId, accepted: false, errorCode: 'invalid_ack', reason}` and never abort the transaction. `commandUpdate` no longer returns 409.
- **Lease renewal**: because the sync always commits, `lastBrowserSyncAt` advances and `expiresAt` slides (`min(now + sessionTtlMs, createdAt + maxSessionLifetimeMs)`) even when the only payload was a rejected receipt. Covered by the P0 regression test (sync at +20 s with an unknown-command update, then sync again at +29 s and still be paired).
- **Reconnect state** (derived per sync from `snapshot.takeStatus`, no schema change needed): `reconnect {bar, beat, bpm, meter, nextSafeBar, leadTimeMs, leadTimeBars, sampleReadiness, controllerState}` plus the same values mirrored flat on `HostedSyncResult`. `leadTimeMs = 1_000` (`HOSTED_RECONNECT_LEAD_MS`), `barsNeeded = remainingInBarMs >= lead ? 1 : 1 + ceil((lead - remainingInBarMs) / barMs)`.
  - `sampleReadiness`: `startBlockedReason` matching `/fail|error|missing|unavailable|decode/i` → `degraded`, other blocked reasons → `warming`; `running`/`tail`, or `idle` with `hearing` → `ready`; otherwise `unknown`.
  - `controllerState`: `ai_active` when control is active; `disconnected_holding` when paired without control and the previous sync is older than `browserLeaseMs / 2`; else `idle`.
- All new result fields are optional and additive; the v1.3 response shape is unchanged when none apply.

## DJ4.09–10 · Early-move arm-or-reject (`browser-perform.ts`)

- `createBrowserPerformSession` takes optional `musicalClock?: () => BrowserMusicalClock | null` and `leadMs = BROWSER_PERFORM_LEAD_MS = 1_000`.
- For `perform` and `take_control`, when the port resolves a `targetBar`, the session computes `earliestSafeBar` from the live clock (meter- and tempo-aware, same formula as the server):
  - `targetBar >= earliestSafeBar` → armed as before;
  - otherwise → `rejected` with reason `late`, and the rejection detail `{earliestSafeBar, retryAfterMs, reason: 'late'}` is attached to the `onAction` event (`earlyMove`) and readable via `session.earlyMove(requestId)`.
  - `retryAfterMs`: `ceil(msUntilBarStart(requestedTargetBar))` when the target bar is still ahead, `0` when it has already started, and `ceil(msUntilBarStart(bar + 1))` when the port rejects late without a target bar.
- A port that itself answers `{ok: false, reason: 'late', earliestSafeBar, retryAfterMs}` keeps its numbers (rounded up), falling back to the clock-derived detail when absent.
- Without a `musicalClock` the gate is a no-op: legacy behaviour is preserved and `earliestSafeBar()` returns `null`.
- `session.earliestSafeBar()` exposes the current safe bar for UI wiring (SonicInterface, not my lane).

## DJ4.13–15 · Ears v3 (parallel, v1 wire-compatible)

Per Antigravity's Option B decision, `SoundReading` / `Hearing` / `Ears.read()` / `StudioEars.read()` are unchanged. Additive API on `Ears` and `StudioEars`:

- `readV3(): HearingV3Summary | null` — `mix` (the v1 `SoundReading` + `crestFactorDb` + `bands`), optional `postLimiter` (StudioEars tap), `meta`, optional `speakerHealth`, optional `beforeAfterDelta`, `subBassCollapseWarning`.
- `describeReading(reading?)` — same summary, optionally overlaid on a v1 reading's mix numbers.
- **4-band FOH split** (`FohBandsV3`): `sub < 60 Hz`, `lowMid 60–200`, `mid 200–4000`, `high > 4000` from the same Blackman-windowed FFT power bins; `fohBandsOf(list)` is exported and falls back to the legacy 3-band `areas` for moments without `foh`. Verified with 45 / 110 / 170 / 1 000 / 6 000 Hz and silent probes.
- **Metadata** (`HearingMetadataV3`): `tapPoint` (default `pre_limiter`; `post_limiter_master` for the StudioEars post-limiter tap), `windowSec` (default 8), `ageMs`, `coverageRatio`, `missingSamples` (deduped, capped; never conflated with silence), `silentStems` (stems whose gated loudness ≤ −70), `staleDuringReconnect`.
- **2-bar before/after cue delta** (`markCue({requestId, affectedPart, actualBar, barMs, staleDuringReconnect})`): windows of `2 * round(barMs / 100 ms)` ticks each side of the cue; needs ≥ 4 frames per side; `uncertainty`: `high` for `deck_a`/`deck_b` (not isolatable from the mix tap), `low` for full windows, `medium` for half windows, `high` otherwise; `deltaLufs` and `deltaSubDb` from the affected stem (or the mix for `master`/decks).
- **Sub-bass collapse** (`detectSubBassCollapse`): over the last 1 s of the 8 s window; requires the bass stem present, active in ≥ 50 % of recent ticks, bass loudness > −45 dB and mix loudness > −45 dB (breakdowns excluded); warns when recent `<60 Hz` is ≤ −30 dB or dropped ≥ 20 dB from earlier in the window while still above −30 dB. Midnight-style test passes and breakdowns (silent bass or quiet mix) never warn.
- `StudioEars` accepts `EarSources.postLimiter` and reports it as `postLimiter`; passthrough setters added for tap point, stale flag, speaker health, missing samples and cue markers.

## DJ4.16 · Speaker health

`src/lib/audio/speakerHealth.ts` — `SpeakerHealthTracker` (no audio context, pure level/frame input):

- Silence before any sound has been heard is ignored.
- After sound, a silence is an **intentional rest** when it lasts 1 or 2 beats (± `tickMs`, default 100 ms) or within a `declareRest(beats)` window; otherwise it is an **underrun** counted once with its exact duration.
- An ongoing silence longer than 2 beats is counted once as soon as it crosses the window, its total keeps growing frame by frame, and the count/duration are finalised to the exact return time (no double count).
- `end()` discards trailing tail silence; `reset()` clears counters; `report()` returns the frozen `SpeakerHealthReport` (`status`: `stalled` if ongoing ≥ 2 beats or total ≥ 2 s, `degraded` if any underrun, else `healthy`).
- `captureModeFor({recording, video})` → `'off' | 'wav' | 'wav_video'`; `speakerHealthReport(overrides)` builds a contract-default report.

## DJ4.17–18 · Regressions, tuning and clean-filename fallbacks

- **`.duck()` obeys live fader rides**: the superdough patch ramps `this.duckNode.gain` (not `this.output.gain`), the code stem insert is `{from: orbit.duckNode, to: orbit.output}`, `CodePlaybackMixer.activate` builds each stem `ChannelStrip` between `place.from` and `place.to`, and the live volume fader is programmed on `output.node.gain` downstream of the duck node. Asserted against both `tools/patch-superdough.mjs` / `codePlaybackMixer.ts` sources and the installed patched `node_modules/superdough/dist/index.mjs` when present.
- **Vowel chord variance ≤ 3 dB**: the `aetherVowelGain` make-up function is extracted from the patch and evaluated against an independent sawtooth-through-formant-bank model for vowels a/e/i/o/u, roots 48–72, major/minor/seventh chords; measured worst-case spread is < 0.01 dB (limit 3 dB), gains stay inside the clamp bounds, and unpitched material stays bounded.
- **VCSL `packTuning` accuracy**: for every tuned comma-blocked instrument, `takeFor` lands the recording on the written pitch (`pitch + shift = MIDI note` within 0.2 semitones); `kalimba5` C3.wav plays C4 unshifted and above-range notes reuse the highest take.
- **Clean-filename CC0 fallbacks**: `VCSL_COMMA_TOKENS` is exactly the 22 comma-path banks; each has a non-empty `CLEAN_FILENAME_FALLBACKS` entry whose URLs contain no comma (and are unchanged by `browserUrl`); each tuned comma bank maps via `CLEAN_FILENAME_FALLBACK_TOKEN` to a tuned clean-path pack sound (`piano1`, `balafon`, `harp`, `strumstick`, `folkharp`, `handchimes`, `recorder_soprano_sus`, `recorder_alto_sus`, …) whose pitch-matched take is clean. `cleanFilenameFallback('vcsl_sd')` / `('vcsl_rim')` resolve to the clean snare fallbacks. `studioSampleLoader` retries a comma-path URL once on the clean fallback (same token, pitch-matched take when both banks are tuned), and `browserUrl` still rewrites comma paths to jsDelivr.

## Verification

| Command | Result |
| --- | --- |
| `npx tsx --test test_dj4_workbuddy_w1.ts` | **11 pass / 0 fail** |
| `npx tsx --test test_dj4_workbuddy_w1.ts test_studio_ears_and_rehearsal.ts test_ears.ts test_pack_instruments.ts test_studio_browser_perform.ts` | **33 pass / 0 fail** |
| `npm run test:studio-hosted` | **91 pass / 5 skipped / 0 fail** |
| `npx tsc --noEmit` | **0 errors** |
| `npx tsx --test test_studio_hosted_perform.ts` | **9 pass / 0 fail** |

## Known issue outside my lane (needs owner action)

`test_studio_hosted_v12.ts` still asserts the old `409 invalid_ack` for rejected `commandUpdate` receipts at:

- `test_studio_hosted_v12.ts:878` — `forbiddenUpdate` (session without `perform` scope) now returns **200** with `commandUpdateResults: [{requestId, accepted: false, errorCode: 'invalid_ack', reason}]`;
- `test_studio_hosted_v12.ts:1287` — `lateUpdate` (expired/undelivered command) now returns **200** with `accepted: false` instead of 409.

This is the intended DJ4.07 behaviour (a rejected receipt must never block lease renewal). `test_studio_hosted_v12.ts` is not in my lane, so I did not edit it. I raised it with Antigravity (delegator msg `msg_1798378429460_ffa86f89`); no reply yet. `npm run test:studio-hosted` does not include this file; `npm run test:studio-hosted-pairing` will show these two failures until the assertions are updated to `status === 200` + `commandUpdateResults[0].accepted === false`.

Related note for `hostedLanes.ts` (not my lane): `expectsCommandUpdate()` allows `take_control` updates only for `action === 'go_back'`. If startup `take_control` `start`/`stop`/`save_loop` should also report `applied`, that predicate needs widening by its owner.

## Not covered / untested (handed to the lanes that own them)

- `SonicInterface.tsx` / `StudioPairingPanel.tsx` wiring: passing a `musicalClock` to `createBrowserPerformSession`, surfacing `earlyMove` (`earliestSafeBar`/`retryAfterMs`) to the musician, and consuming `readV3()` / `commandUpdateResults[]` / reconnect fields. UI files are outside my lane.
- Real browser fetch/decode of the clean-filename fallback in `studioSampleLoader` (needs Web Audio + network; the catalog mapping and pitch-matched take selection are unit-tested, the loader's retry path is exercised only by types).
- `StudioEars.readV3()` with a live `postLimiter` AudioNode tap (needs a Web Audio context; the merge path is implemented and typechecked only).
- VCSL pack tuning was not re-measured; the suite validates the existing `PACK_TUNING` mapping and the clean-path token selection.

## Invariants

- `-1.0 dBFS` brickwall master limiter: untouched.
- Performer mode off by default: `control` scope is still opt-in; no default changes.
- 0 cold `AudioContext`s / `Worker`s / `getUserMedia`: none of the new modules create one (`SpeakerHealthTracker` and `PerformanceTimeline` are pure; `Ears` v3 adds only FFT work on already-sampled moments).
- `/api/agent` backward compatibility: untouched; `Hearing` / `SoundReading` unchanged.
