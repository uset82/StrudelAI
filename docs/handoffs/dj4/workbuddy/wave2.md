# WorkBuddy Wave 2 Handoff (`WB-W2` · DJ4.43–DJ4.51)

**Branch:** `agy/live-dj-championship-v4` · **Status:** ready for Gate 2 review  
**Lane only:** `src/lib/dj/*`, `src/lib/studio/{browser-perform,performanceTimeline,showcaseVideoRecorder}.ts`, `test_dj4_workbuddy_w1.ts`, `test_dj4_workbuddy_w2.ts`, `tools/test-dj4-workbuddy-audio.mjs`. No supervisor / deepseek / zcode files touched.

## What landed

| DJ4 | File(s) | Result |
|---|---|---|
| DJ4.43 | `src/lib/dj/stemDeckPlayer.ts` (new) | `StemDeckPlayer`: sample-accurate `stereo <-> 4-stem` switching at one shared `AudioContext` instant (`outgoing.stop(when)` / `incoming.start(when, projectedOffset)`), mutually exclusive sounding lanes (`audit().doubleLayered === false`), per-stem mute/solo/gain (0..2)/restore preserved across switches, opt-in pitch-lock shared with `AudioDeck`. |
| DJ4.44 | `beatAnalysis.ts`, `beatAnalysis.worker.ts` | `analyseDjChromaKey()` 12-bin chroma via Hann-windowed 2048 FFT + 3-harmonic pitch-class folding (C2..C6) + Krumhansl correlation with bass-root/minor tie-break; returns canonical `musicalKey`, `camelotKey`, normalized `chroma`, `confidence`, `reason`. **10/10** synthetic key probes correct (requirement ≥8/10). Worker accepts `keys: true` and returns `{pulse, key}`; default response remains a bare `DjBeatAnalysis` (100% backward compatible with `beatAnalysisClient.ts`). |
| DJ4.45 | `audio-deck.ts` | `DJ_PITCH_LOCK_WORKLET_SOURCE` WSOLA grain processor (~2048-sample delay, 1024 grain / 512 hop, ±96-sample phase-match search, local read slope `1/rate`). Loaded lazily only on `AudioDeck.setKeyLock(true)` / `StemDeckPlayer.setKeyLock(true)` — zero cold AudioContexts/Workers. Shipping processor measured **≤1.6 cents error at 0.94× and 1.06×** (requirement ±5 cents). |
| DJ4.46–48 | `src/lib/dj/hybridDjEngine.ts` (new), `browser-perform.ts` | `HybridDjEngine implements HybridDjEnginePort` (frozen contract, view-independent). DJ A + B + 5 Code orbits connect **once** into `masterSum` → `-1.0 dBFS` compressor + brickwall WaveShaper → destination. Full port methods, EQ/filter/fader/loop/cue, `subscribe`, `applyV14Envelope()` for DS-W2 `perform.v14` `bundle` and `cue_control`, `canHotSwapDeck()` / `hotSwapDeck()` refusing on-air decks. `browser-perform.ts` adds `v14EnvelopeOf()` and `createV14HybridPerformerPort()` which gates v14 moves against `earliestSafeBar`/`retryAfterMs` and executes them atomically. |
| DJ4.47 | `transition.ts` | Additive `planHybridTransition()` / `hybridTransitionCurves()` / `scheduleHybridTransition()` / `cancelHybridTransition()`: `readLiveTakeClock()`-aligned (cycle/secondsPerBar/targetBar) 4/8/16/32-bar × 6 styles (`eq_bass_swap`, `filter_blend`, `dub_echo_out`, `hard_cut`, `loop_roll_build`, `spinback`), exact phrase endpoints, **non-4/4 refusal** (`meter_unsupported`), atomic multi-lane rollback. All legacy `planDjTransition` exports/tests untouched. |
| DJ4.49 | `mixRecording.ts`, `showcaseVideoRecorder.ts` | `chunkSink` streaming path on `startDjMixRecording` up to `DJ_CHUNKED_MAX_SECONDS = 1200` (20 min), streaming 8192-frame PCM blocks (64 KiB) without assembling a full WAV in memory; `cueSheet.streamed/chunkCount` and `deck_hot_swap` cue type `DJ_CHUNK_MIN_STREAM_SECONDS = 901`. Default (non-chunked) 120 s / 24 MiB behavior unchanged. `startShowcaseVideoCapture` gains `onChunk`/`chunkMs`/`maxSeconds` timeslice streaming (`SHOWCASE_CHUNKED_MAX_SECONDS = 1200`). |
| DJ4.50 | `preListenRender.ts` | `isCuePreviewIsolated()`, `createCuePreviewSession()` with offline-only render, `masterBleed: 0` on every result, `cueId`, and `revokeAll()`/`dispose()` for every object URL. No live `AudioNode` edge from preview to master. |
| DJ4.51 | `test_dj4_workbuddy_w2.ts`, `tools/test-dj4-workbuddy-audio.mjs` | 11 deterministic unit tests + standalone CLI verifier running the exact shipping worklet sources in Node VMs. |
| Cleanup | `performanceTimeline.ts`, `test_dj4_workbuddy_w1.ts` | Cleared the 2 Wave-1 unused-var ESLint warnings requested by Antigravity (`fractionInBar` unused `meter`; unused `beat` constant). Lane is `eslint` 0 errors / 0 warnings. |

## Verification (exact commands / results)

- `npx tsx --test test_dj4_workbuddy_w2.ts` → **11/11 pass**
- `node tools/test-dj4-workbuddy-audio.mjs` → `ok: true`; pitch-lock cents error `1.57 / 0.79 / 0.79` at `0.94 / 1.00 / 1.06`; chunked recording `960 s`, `46,080,000 frames`, `5,625` streamed chunks; suite `11/11`
- `npx tsx --test test_dj4_workbuddy_w1.ts test_dj4_workbuddy_w2.ts test_studio_ears_and_rehearsal.ts test_studio_dj_analysis.ts test_studio_dj_transition.ts test_studio_dj_recording.ts test_dj_turntable_and_prelisten.ts test_studio_browser_perform.ts test_dj4_agy_contracts.ts` → **61/61 pass**
- `npm run test:studio-hosted` → **91 pass / 5 skip / 0 fail**
- `npx tsc --noEmit` → **0 errors**
- `npx eslint <all lane files>` → **0 errors / 0 warnings**

## Provenance / status labels

- **Calculated & tested (deterministic Node VM / mock Web Audio graph):** chroma key accuracy, WSOLA pitch-lock cents, sample-accurate stem cut, single-sum master graph, transition curves, 16-minute chunked PCM streaming, v14 envelope application, offline preview isolation.
- **Not yet browser-tested:** real Chrome `AudioWorklet` scheduling (`aether-dj-pitch-lock`, `chunkSink` MediaRecorder timeslices), actual Demucs 4-stem decoder wiring into `HybridDjEngine.loadBuffers`, live `readLiveTakeClock()` bar alignment during a running Strudel take, and Gate-2 UI wiring (`SonicInterface.tsx` / `DJMixerView.tsx` / `ZC-W2` consuming `HybridDjEnginePort`). `HybridDjEngine` is view-independent and ready to be instantiated by the integrator; `loadBuffers` and `onCodeOps` are injected hooks.

## Integration notes for Gate 2

1. Instantiate `new HybridDjEngine({ ctx, destination: ctx.destination, clock: readLiveTakeClock, tracks, loadBuffers, codeBus: getCodeMixerInput(), onCodeOps })` after audio unlock. `codeBus` is connected to `masterSum` exactly once; do not also connect the same bus to a second limiter.
2. Wire `createV14HybridPerformerPort(engine, { clock, applyV14: (env, ctx) => engine.applyV14Envelope(env, ctx).then(r => r.ok) })` into `createBrowserPerformSession({ performer })` to consume DS-W2 `perform.v14` bundles atomically.
3. Off-air hot-swap must call `engine.canHotSwapDeck(deck)` before replacing a crate track; on-air swaps return `{ok: false, reason: 'deck_on_air'}` by design.
