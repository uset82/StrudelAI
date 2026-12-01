# ZCode handoff — Arrange visuals, mixer indicators, tempo card, wiring (ZC-01…ZC-05)

Tested with the parallel tree of 2026-12-01 (Antigravity's `arrangeChatPlan` contract, bridge and `applyRecommendedTempo` are in the checkout; DeepSeek's diagnostics/generator are in flight). Production build on `http://127.0.0.1:3100`, Chromium `--headless=new`, default zoom. No checkout, reset, clean or stash.

## Commands

| Command | Result |
|---|---|
| `npx tsx --test test_zcode_arrange_chat_ui.ts` | 10 pass |
| `npx tsx --test test_studio_arrangement.ts test_studio_garden.ts` | 24 pass |
| `npx tsx --test test_chat_arrange_beats_agent.ts` | 12 pass |
| `npx tsc --noEmit` | clean |
| `npm run lint` | 0 errors (warnings only, all in other agents' new files) |
| `npm run build` | exit 0 |
| `node tools/test-zcode-arrange-ui-browser.mjs http://127.0.0.1:3100` | passed |

## What the checks prove

- **ZC-01** `ArrangementClipPreview` draws one staff row per drum voice (`fill/hat/other/snare/kick`) with faint guides, from kit samples *or* MIDI register when the clip is synth-based; a rewritten pattern flashes for 700 ms unless reduced motion is set. `data-voices` publishes the per-role counts. Default clip: kick 64 · snare 32 · hat 128.
- **ZC-02** every SONG strip prints its exact dB (`Drums −0.9 dB`, `Bass −1.4 dB`, `Guitar −3.7 dB`), a lane with `fx.filter` shows an `LPF/HPF <Hz>` badge, and a `PAT n · SONG m BPM` status pill appears next to Sync whenever the two clocks differ (22 px tall, 117 px wide on a 390 phone, kept visible by overriding the mobile label rule).
- **ZC-03/04** chat `add more beats to the drums` produced the card (`Arrange updated · 1 clip · 1 lane · 1 dB`, `Groove fits …`, Apply/Dismiss/Undo), rewrote the drum groove, and left the Bass clip source byte-identical. `Apply 128 BPM` moved SONG 132 → 128 and the pill cleared; `Ctrl+Z` restored 132 through one `liveControl` undo entry that also reinstates the previous session snapshot.
- **ZC-05** frames at 1440×900, 1280×720 and 390×844, no page-level horizontal scroll, rows survive every reflow. Human-readable output in `zc-run.json`; the screenshots are `zc-arrange-*.png` and `zc-arrange-after-chat.png`.

## Notes / open items

- The server still returns no `arrangementPatch`/`rhythmReport`, so these frames exercise Antigravity's client-side `deriveFallbackArrangeExecution` path. Once DS-04 emits the fields, the same card and application run on the model path — nothing on my side changes.
- DS-01 is not in yet: the fallback still writes `bass: "silence"` into the *session*, so the PAT bass track empties while the Arrange Bass clip (the thing this task is about) is preserved. The card's copy does not claim otherwise.
- SONG re-evaluation at the bar boundary relies on the existing engine reading `arrangement` each cycle; the commit keeps `isPlaying`, so playback is not stopped. A live-playback listening pass is still worth doing by Antigravity (AG-04).
