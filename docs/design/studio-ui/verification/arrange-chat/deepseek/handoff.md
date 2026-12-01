# DeepSeek — Arrange-aware chat beats, rhythm diagnostics and tempo handoff

- **Owner:** DeepSeek (contextual drum routing, beat generation, rhythm/tempo diagnostics, `/api/agent`)
- **Tested source SHA:** `ff2c354` on `codex/browser-audio-pipeline` (shared working tree also contains Antigravity's `arrangeChatPlan.ts`/Arrangement bridge and ZCode's UI changes)
- **Baseline:** `9bd0f34`
- **Contracts used:** `src/lib/studio/arrangeChatPlan.ts` (`arrangementContextSchema`, `arrangementAgentPatchSchema`, `rhythmReportSchema`) owned by Antigravity.

## Checklist

- [x] **DS-01 · Contextual drum routing.** Additive prompts (`add more beats to the drums`, `more kicks`, `busier hi-hats`, `add a drum fill in bar 8`, `make drums punchier`, `fix the drum rhythm`) route to `modify_current_track`, target only drums, keep `clearTracks: []`, and preserve `bass, melody, voice, fx`. Explicit `only/just/solo/pure drums` still use the isolation path and silence tonal tracks.
- [x] **DS-02 · Instrument-aware Arrange drum generator.** `src/lib/music-agent/drumArrangeEdit.ts` preserves the active kit family (`aether_rock_*`, `RolandTR808_*`, `RolandTR909_*`), writes 16-step patterns with kick/snare/hat roles and ghost notes, supports bar fills, emits `targetDb`/filter mix data, and produces a declarative `arrangementPatch` that Antigravity applies without DeepSeek touching ArrangementState.
- [x] **DS-03 · Rhythm repair and tempo recommender.** `src/lib/music-agent/rhythmDiagnostics.ts` detects/repairs 5- and 7-step off-grid bars, `.slow/.fast` drift against clip bars, kick/bass low-end clashes and peak-headroom risk; detects PAT/SONG desync and genre/BPM mismatch; returns the shared `RhythmReport` with `recommendedBpm`, `tempoReason` and `autoApplyTempo`. Tempo is never applied by this module.
- [x] **DS-04 · `/api/agent` and fallback wiring.** `POST /api/agent` accepts optional `arrangementContext`, parses it with `arrangementContextSchema`, derives the PAT BPM from `currentState`, and attaches validated optional `arrangementPatch` + `rhythmReport` to the standard response on the local pipeline, deterministic, provider-fallback and validated-AI returns. `generateTracksFromPlans` merges contextual edits instead of replacing the tonal context.
- [x] **DS-05 · Regression suite.** `test_chat_arrange_beats_agent.ts` covers routing, solo isolation, aether/909/808 kits, bar fills, 5/7-step repair, drift, kick/bass clash, headroom, tempo desync, shared-schema validation, local pipeline preservation and the actual `POST /api/agent` response.

## Commands and results

```powershell
node --import tsx --test test_chat_arrange_beats_agent.ts
# 17 tests, 17 pass, 0 fail

npm run test:music-quality
# passed

npx tsx test_agent_validator.ts
# 64 passed, 0 failed

npx tsc --noEmit
# clean

npm run lint
# 0 errors; one warning in scratch_grow_harness.mjs (other owner's scratch file)

npm run build
# exit 0

npm run test:studio
# 147 passed, 1 skipped, 0 failed

npm run test:studio-joined
# 41 passed, 0 failed
```

## Contract notes for Antigravity and ZCode

- The shared `arrangementContextSchema` has no `sessionBpm`. DS derives the PAT clock from `MusicContext.currentBpm` and compares it with `arrangementBpm`; `rhythmReport.currentBpm` is the SONG/Playlist BPM and `recommendedBpm` is the value to apply. If the schema later adds `sessionBpm`, `normalizeArrangementContext` already accepts it.
- `arrangementPatch.scope` is `targeted_lanes`; clips target only `drums`, `laneMix` carries `targetDb` and optional `filter`. Antigravity applies the patch atomically and keeps the manual placements/patterns of other lanes.
- `rhythmReport.autoApplyTempo` is true only for explicit tempo language (`fix the tempo`, `set … BPM`, `lock … BPM`) or a `tempo_change` intent. A normal “add more beats” returns a recommendation and leaves transport/PAT untouched.
- No playback, microphone, capture, Apply or Playlist sync happens in this path. The optional fields are additive; the legacy `{ type, thought, bpm, tracks }` shape is unchanged.
- OpenRouter was not called with a live key in this environment; the shared post-processing helper is applied after both provider and built-in generation, and the route test exercises the local path.

## Open items

- `AG-04` Chromium `SONG` audio/EBU R128 run and `INT-01` full gate still need the integrated build; this handoff covers DeepSeek's automated scope only.
- ZCode's UI should consume `arrangementPatch`/`rhythmReport` and show the `Apply <Recommended> BPM` chip; its generic handoff was written before DS-04 landed.
