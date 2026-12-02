# DeepSeek — Garden AI interpretation handoff (G8)

**Owner:** DeepSeek · **Lane:** AI Garden interpretation, chat/patch copy, listening checklist
**Branch:** `codex/browser-audio-pipeline` · **Worktree:** `D:\Proyectos\StrudelAI-main\StrudelAI-main`
**Start condition:** G1.12 is checked, `growVariations.ts`/`gardenPatchControls.ts` are synced, and the shared Garden contract is present.

## Files changed

- `src/lib/music-agent/garden/gardenInterpretation.ts` — request/response schemas, clamping, sanitising, patch/control limits.
- `src/lib/music-agent/garden/localGardenInterpreter.ts` — pure deterministic fallback built on `parseGrowRequestBias`, local control mapping, intent/target detection.
- `src/lib/music-agent/garden/gardenInterpreter.ts` — server OpenRouter path, 8 s timeout, candidate loop, JSON validation, local fallback.
- `src/app/api/garden/interpret/route.ts` — nodejs POST route, 20 req/min per-IP limit, safe 400/429/500 responses.
- `src/lib/studio/gardenInterpretClient.ts` — browser client with local fallback and labelled provider error.
- `src/lib/music-agent/garden/gardenCopy.ts` — replies, fallback/clarify/not-garden/target-mismatch copy, patch-card naming.
- `test_garden_interpreter.ts` — 14 tests.
- `docs/design/garden-3d/ai-garden-interpretation.md` — contract, flow, failure labels, cost, privacy.

No existing Garden engine, Store, OLED, `SonicInterface`, `/api/agent` or peer-owned files were edited.

## Verification

```powershell
npx tsx --test test_garden_interpreter.ts
# 14 tests, 14 pass, 0 fail

npm run test:music-quality
# Music quality regression tests passed.

npx tsc --noEmit
# 0 errors at the time of the DS run.

npm run lint
# 0 errors; 1 unrelated warning (scratch_grow_harness.mjs)
```

The route tests cover malformed bodies (400), a schema-valid valid request (200, no-store), and the 20/minute per-IP limit (429).

**Concurrent-tree note:** after the DS checks passed, a peer's in-flight `src/components/garden3d/panels/GardenSeedAndVariations.tsx` landed with JSX parse errors. The current full `tsc`/`lint` failure is that peer file only; it is not in this lane. The DS files were green and are unchanged since; rerun the full gate after ZCode finishes the panel.

## Contract for Claude

- Chat calls `interpretGardenRequest` from `src/lib/studio/gardenInterpretClient.ts` with the active request. It returns `GardenInterpretation`.
- Only `intent === 'variation'` should call `growCandidateFamily`; pass `biasOverrides` on the request and apply `controls` to the relevant Garden controls.
- `names[0..2]` are the A/B/C patch-card labels; `reply` is the chat body. Keep `source === 'local'` visibly labelled `Local interpreter — AI unavailable.` and show `providerError` only as a recoverable status, never as an AI success.
- The canonical prompt `Give this bass more sub punch and make it warmer` locally yields positive `warmth` and `punch`.
- Whole-track prompts return `not_garden`; target conflicts/questions return `clarify`; no branch family should be grown for either.
- The provider path is never assumed: `source: 'openrouter'` only appears after a schema-valid, clamped provider response. All failures return `source: 'local'` plus `providerError`.

## Listening checklist (DS-09)

Codex's captures are in `docs/design/studio-ui/verification/garden-3d/codex/browser/`. I ran `look_at_audio.py` on the canonical A/B/C set plus the tone-control, filter-wheel and branch-drag captures; the full metrics are in [`audio/listening.json`](audio/listening.json) with spectrum/wave PNGs beside them.

| Capture | LUFS | True peak | Observation |
|---|---:|---:|---|
| Original | −23.0 | −14.7 dBFS | Audible; low-mid fundamental and a clean tail. |
| A | −22.4 | −10.4 dBFS | Audible; brighter upper harmonics than B. |
| B | −20.3 | −9.0 dBFS | Audible; strongest low-mid weight of the three. |
| C | −21.0 | −8.5 dBFS | Audible; brightest harmonic profile. |
| Tuning | −13.2 | −8.1 dBFS | Audible; pitch change visible in the spectrum. |
| Atonality | −14.5 | −8.3 dBFS | Audible; widened/detuned partials. |
| Effect | −16.1 | −6.2 dBFS | Audible; longer room/delay energy after the attack. |
| Release | −15.3 | −9.1 dBFS | Audible; waveform shows a smooth release, no stepped cut. |
| Volume | −10.5 | −3.9 dBFS | Audible level change; still below the −1 dBFS ceiling. |
| Filter wheel | −14.8 | −9.1 dBFS | Audible cutoff sweep; spectrum changes with the gesture. |
| Branch drag | −19.6 | −9.1 dBFS | Continuous 2.88 s drag; smooth level envelope, no click. |
| Fallback C | −24.2 | −17.5 dBFS | Audible fallback branch. |

Expected for the canonical request: more sub weight/warmth, more punch, three recognisably different branches, no clipping or clicks. Observed in the captures: all stems are audible; every true peak is below −1 dBFS; A/B/C differ in harmonic balance; the release and branch-drag waveforms decay smoothly; the tone/filter captures change the expected spectral region. The tool's `LRA 0.0`/“brick” label is a limitation of these short steady audition clips, not a clipping result.

No failure was observed, so no new negative regression was required. Subjective human listening is still recommended before product sign-off; the checklist above is an objective/spectrogram audit, not a claim of subjective "warmth" by ear.

## Not tested

- Live OpenRouter call: no provider key is available in this test environment. The server path is covered with an injected provider for success, invalid JSON, HTTP 500, timeout and rate-limit failures.
- Claude's G8 chat routing and ZCode's OLED/patch-card rendering: not wired in this worktree yet, so no visual QA of the copy at the required viewports.
- DS-09 human subjective listening: the automated/spectrogram checklist is attached, but no human ear sign-off was available in this environment.
- No `next dev` or `next build` was started in this worktree, per the shared-server rule.
- No secrets, `.env.local` values or provider headers were read, logged or committed.
