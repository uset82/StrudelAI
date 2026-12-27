# WB-CH3 — Championship Audio Measurement & Resilience Evidence (CH3.02–CH3.05, CH3.07–CH3.10)

**Lane:** `src/lib/audio/**`, `src/lib/dj/preListenRender.ts`, `docs/evidence/championship/**` only. `tools/live-dj-bench/**`, `bench/live-dj/**` and `src/components/**` were not touched (CH5 belongs to DS-W2, `ee2f609`).

**Evidence status:** `tested` for deterministic probes and unit tests; `conceptual / calculated` where noted below. **No live audio device, browser capture or real lift/hardware test was performed in this wave** — numbers below come from pure TypeScript probe execution on Node `v22.23.4`, 48 kHz, with no `AudioContext` or `Worker`. They are reproducible measurements of the shipped code, not live-show recordings.

## Reproduce

```bash
npx tsx docs/evidence/championship/wb-ch3-probe.ts > docs/evidence/championship/wb-ch3-measurements.json
npx tsx --test test_dj4_workbuddy_w3.ts
npx tsx --test test_ears.ts test_dj4_workbuddy_w1.ts test_dj4_workbuddy_w2.ts
```

Saved machine-readable output: `docs/evidence/championship/wb-ch3-measurements.json` (keys `ch302`, `ch303`, `ch304`, `ch305`, `ch307`, `ch308`, `ch309`, `ch310`). JSON serializes `-Infinity` as `null`; CH3.09 also stores explicit `*Label` strings (`"-Infinity"`) so the bleed value is unambiguous.

Provenance key used below: **[computed]** = deterministic probe output in `wb-ch3-measurements.json`; **[asserted]** = verified by `test_dj4_workbuddy_w3.ts` / `test_ears.ts`; **[historical]** = taken from accepted `docs/evidence/championship/baseline.md` (`2be1b9b` → `3006eaf` → `e63c688`); **[assumed]** = probe stimulus, chosen to reproduce the symptom class, not a captured show file.

---

## CH3.02 — Four canonical measurement points, v1 wire shapes untouched

`src/lib/audio/studioMixerLevels.ts` defines `CH3_MEASUREMENT_POINTS`, `Ch3MeasurementPoint`, `MEASUREMENT_POINT_DESCRIPTIONS`, `isCh3MeasurementPoint()`. `src/lib/audio/studioMeter.ts` adds `labelSpeakerHealth()` and `separateMeasurementPoints()`. Later mastering is not a bucket and is never merged into technical scoring.

| Point | Responsibility |
|---|---|
| `internal_mix` | Pre-limiter Code/DJ internal mix and stems; balance only, never audience loudness |
| `master_post_limiter` | Live stereo master after the −1 dBFS brickwall limiter; technical scoring reference |
| `speaker_output_timing` | Speaker-clock timing and underrun/rest classification |
| `decoded_capture` | Decoded WAV recording of the audience master; checked against live master, never replaced by later mastering |

- **[computed]** `separateMeasurementPoints()` on 5 inputs (one per canonical point plus an unknown `later_mastering`) yields `1 / 1 / 1 / 1`, with `later_mastering` dropped.
- **[computed]** `labelSpeakerHealth(speakerHealthReport({ underrunCount: 2, status: 'degraded' }))` adds `measurementPoint: 'speaker_output_timing'` and leaves all frozen `SpeakerHealthReport` fields unchanged.
- **[asserted]** `toReading(-14, 0.5, [0.1, 0.05, 0.01])` key set is exactly `['high','loudness','low','mid','peak']`; `ears.read()` has no `meta` or `bands` key (`z.strictObject` v1 wire compatibility); `mixerSnapshotSchema.safeParse(...)` still accepts the v1 strict levels shape.

---

## CH3.03–CH3.04 — Controlled-load gap reproduction and detector verification

`src/lib/audio/speakerHealth.ts` was **not modified**; these probes verify its existing `SpeakerHealthTracker` against the saved symptom classes, using 100 ms ticks and 124 BPM (CH3.03) or 120 BPM (CH3.04). **[assumed]** frame streams at 100 ms ticks; **[computed]** outputs below.

### CH3.03 — Identical classification across all three capture modes

`captureModeFor({ recording: false, video: false }) = 'off'`, `{ recording: true, video: false } = 'wav'`, `{ recording: true, video: true } = 'wav_video'` **[computed]**. For each scenario, `off | wav | wav_video` produced identical `(underrunCount, intentionalRestCount, underrunTotalMs, status)` **[computed]**:

| Scenario (gaps, ms) | `off` | `wav` | `wav_video` |
|---|---|---|---|
| 2-beat and 1-beat intentional rests `[1000, 500]` | `0 / 2 / 0 / healthy` | `0 / 2 / 0 / healthy` | `0 / 2 / 0 / healthy` |
| *Silent Night Shift* release split `[53, 80]` | `2 / 0 / 200 / degraded` | `2 / 0 / 200 / degraded` | `2 / 0 / 200 / degraded` |
| *Silent Night Shift* take-1 gap `[80]` | `1 / 0 / 100 / degraded` | `1 / 0 / 100 / degraded` | `1 / 0 / 100 / degraded` |
| Controlled `[250, 2200]` | `2 / 0 / 2500 / stalled` | `2 / 0 / 2500 / stalled` | `2 / 0 / 2500 / stalled` |

`underrunTotalMs` is quantized to 100 ms ticks (±100 ms tolerance in the test), so an 80 ms gap reports 100 ms and `53 + 80` reports 200 ms. The original saved *Silent Night Shift* observations are **[historical]** (baseline.md); these are deterministic reproductions of the same gap classes, not re-recordings of the show.

### CH3.04 — Declared rests, off-beat underruns, ongoing stalls

At 120 BPM (500 ms/beat) with `tickMs = 100`, the detector treats a silence within ±100 ms of 500 ms or 1000 ms as an intentional 1-/2-beat rest. All values **[computed]**:

| Probe | `underrunCount` | `underrunTotalMs` | `intentionalRestCount` | `status` |
|---|---|---|---|---|
| 900 ms silence after `declareRest(2)` | 0 | 0 | 1 | `healthy` |
| 700 ms off-beat gap (>100 ms from 500/1000 ms, undeclared) | 1 | 700 | 0 | `degraded` |
| 2600 ms ongoing silence, before sound returns | 1 | 2600 | 0 | `stalled` |
| Same stall after sound returns at 2800 ms | 1 | 2600 | 0 | `stalled` |

The earlier 400 ms off-beat probe was rejected by the detector as a 1-beat rest (`|400 − 500| = 100 ≤ tickMs`) and was corrected to 700 ms so it sits outside the rest tolerance; the test now documents this boundary explicitly.

---

## CH3.05 — Hot-path allocation / CPU audit

Probe: 300 ticks, each running `SpeakerHealthTracker.frame()`, `Ears.add()` with a deterministic 4096-point FFT moment, `sampleMeterTapsLabeled()` on two stub `AnalyserNode` taps, plus 2000 controlled `Math.sin` arithmetic ops per tick. **[computed]** on this machine (Node `v22.23.4`):

| Metric | Value | Bound |
|---|---|---|
| `msPerTick` | `4.068 ms` | `< 10 ms` (10% of the 100 ms frame budget) |
| `heapDeltaKiB` (300 ticks) | `2392.8 KiB` | — |
| `kibPerTick` | `7.98 KiB/tick` | `< 64 KiB/tick` |

These are **Node-process measurements under controlled load**, not a real-time audio callback measurement on a live device; they bound allocation and CPU work, not driver jitter. `msPerTick` and `heapDeltaKiB` are timing/GC-dependent and will vary slightly when the probe is re-run; all other sections of the JSON are deterministic. **[asserted]** both bounds in `test_dj4_workbuddy_w3.ts`.

---

## CH3.07 — Midnight section comparison

Reproducible probes: `Ears` fed 80 × 100 ms ticks (8 s) of a 45 Hz sub + 110 Hz body + 2 kHz air mix with a 110 Hz bass stem; `readV3()` bands are the FOH 4-band split (`sub <60 Hz`, `lowMid 60–200 Hz`, `mid 200–4000 Hz`, `high >4000 Hz`). **[assumed]** stimulus amplitudes chosen to reproduce the take-1 / release / breakdown classes; all values **[computed]**:

| Section | `subDb` (<60 Hz) | `lowMidDb` | `mixLoudness` | `subBassCollapseWarning` | `silentStems` |
|---|---|---|---|---|---|
| Take-1 (sub 0.005, bass 0.5, total 0.7) | `−48.9 dB` | `−6.1 dB` | `−4.7` | **`true`** | `[]` |
| Release (sub 0.7, bass 0.5, total 0.7) | `−6.1 dB` | `−6.1 dB` | `−3.2` | `false` | `[]` |
| Intentional breakdown (sub 0.005, bass 0, total 0.05) | `−49.0 dB` | `−29.0 dB` | `−26.2` | `false` | `['bass']` |

Take-1 sub is `42.8 dB` below release while the bass stem stays active → warning fires. Breakdown has equally low sub but the whole mix is quiet and the bass stem is silent → no false warning. **[asserted]** `fohBandsOf()` at 45 / 110 / 170 Hz + silence in `test_ears.ts` (CH3.06) and `test_dj4_workbuddy_w3.ts`.

---

## CH3.08 — Dual-point loudness / peak / clipping / click / pumping comparison

`src/lib/audio/pcmMeasurement.ts` adds `decodeWavCapture()`, `approximateTruePeakDbfs()`, `countClippedSamples()`, `detectPcmClicks()`, `measurePumpingDb()`, `measurePcmQa()`. `src/lib/audio/studioAudioQa.ts` adds `compareDualPoint()` and `reportLabeled()` with `measurementPoint: 'decoded_capture'` and labeled metadata.

Both probes: 2 s × 48 kHz stereo, 124 BPM sidechained 55 Hz signal (`pcmSidechain` **[assumed]**), compared against a 16-bit PCM WAV round-trip **[computed]**:

| Case | `peakDbfs` | `rmsDbfs` | `approximateTruePeakDbfs` | `clippedSamples` | `clickCount` | `pumpingDb` | `passed` |
|---|---|---|---|---|---|---|---|
| Live master `master_post_limiter` | `−3.10` | `−7.09` | `−3.10` | 0 | 0 | `16.8` | — |
| Clean decoded WAV `decoded_capture` | `−3.10` | `−7.09` | `−3.10` | 0 | 0 | `16.8` | `true` |
| Broken WAV (`×1.4` + 2 single-sample 1.0 spikes) | `0.00` | `−4.16` | `0.00` | 4 | 4 | `16.8` | `false` |

Clean deltas: `levelDb = 0`, `peakDb = 0`, `truePeakDb = 0`, `clippedSamples = 0`, `clicks = 0`, `pumpingDb = 0`. Broken deltas: `levelDb = +2.92`, `peakDb = +3.10`, `truePeakDb = +3.10`, `clippedSamples = +4`, `clicks = +4`; `checks.noClipping = false`, `checks.decodedPeakWithinCeiling = false`. A steady 220 Hz tone at 0.5 amplitude gives `pumpingDb = 0.2`, confirming the pumping metric does not flag a non-ducked signal.

**Honest limits:** `approximateTruePeakDbfs()` is a 4× linear oversample estimate, **not** ITU-R BS.1770-4 gated true peak; `compareDualPoint().note` states this. `detectPcmClicks()` detects isolated single-sample discontinuities (`delta > 0.75` with neighbours `< 25%` of the delta), not musical transients. Later mastering stays out of technical scoring.

---

## CH3.09 — Isolated-signal cue preview proof

`src/lib/dj/preListenRender.ts` adds `PreviewIsolationReport` and `verifyCuePreviewIsolation()` around `createCuePreviewSession()`. Deterministic `OfflineAudioContext` stub renders a 220 Hz 0.5-amplitude preview and an audience master peak probe that stays silent **[assumed / computed]**:

| Field | Value |
|---|---|
| `isolatedGraph` | `true` (preview `OfflineAudioContext` ≠ live master context) |
| `previewPeakDbfs` | `−6.02 dBFS` (non-silent proof) |
| `masterPeakBeforeDbfs` / `masterPeakAfterDbfs` | `−Infinity` / `−Infinity` |
| `masterBleed` | `0` (linear) |
| `masterBleedDbfs` | `−Infinity dBFS` (`0.0` bleed) |
| `objectUrlsRevoked` / `remainingObjectUrls` | `1` / `0` |
| `passed` | `true` |
| `sharedContextWouldBeIsolated` | `false` (negative control) |

`isCuePreviewIsolated(liveMaster, liveMaster) === false` is asserted as a negative control; a zero-leak `createCuePreviewSession()` reports `revokeAll() === 0` when no URL was created. Graph-level isolation is structural: `renderDjPreviewWav()` never receives `liveMaster` and emits `masterBleed: 0`.

---

## CH3.10 — 2-bar before/after cue delta feedback

`src/lib/audio/ears.ts` adds `describeBeforeAfterDelta(summary)`, which enriches the frozen `BeforeAfterCueDelta` with `coverageRatio` and `sampleAgeMs` without altering the contract. Probe: 20 ticks quiet 45 Hz (`0.01`), `markCue({ requestId: 'req-37', affectedPart: 'bass', actualBar: 37, barMs: 1000 })`, 40 ticks loud 45 Hz (`0.6`) **[assumed / computed]**:

| Field | Value |
|---|---|
| `requestId` / `affectedPart` / `actualBar` | `req-37` / `bass` / `37` |
| `deltaLufs` / `deltaSubDb` | `+35.6` / `+35.5` |
| `uncertainty` | `low` (full 2-bar windows on an isolated stem) |
| `coverageRatio` / `sampleAgeMs` | `0.75` / `0` |
| `staleDuringReconnect` after `setStaleDuringReconnect(true)` | `true` (in both delta and `meta`) |

**[asserted]** a deck-only move (`affectedPart: 'deck_a'`) yields `uncertainty: 'high'` because Ears cannot isolate a file deck from the mix tap; `fohBandsOf([loud]).sub > fohBandsOf([quiet]).sub`; `gatedLoudness([1,1,1,1]) > -10`.

---

## Verification summary

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npx eslint` on all touched files | 0 errors, 0 warnings |
| `npx tsx --test test_dj4_workbuddy_w3.ts` | 9 / 9 pass |
| `npx tsx --test test_ears.ts test_dj4_workbuddy_w1.ts test_dj4_workbuddy_w2.ts` | 31 / 31 pass |
| `npx tsx docs/evidence/championship/wb-ch3-probe.ts` | JSON evidence regenerated |

**Not verified here:** live-device underrun behaviour, real WAV recordings from the running studio, browser AudioContext graph introspection, and ITU-R BS.1770-4 true peak. Those remain for a live championship take under the supervisor's release process.
