# Arrange-Chat Contracts, Surgical Sync & Undo — Antigravity Handoff

- **Baseline SHA:** `9bd0f347a1619246a45427382af9610f2df848bf`
- **Automated Verification Passed (`AG-01..AG-03`):**
  - `npx tsc --noEmit` -> `0` errors
  - `npx eslint src/lib/studio/arrangeChatPlan.ts src/lib/arrangement/commands.ts src/lib/arrangement/sessionSync.ts src/hooks/useArrangementDraft.ts src/hooks/useSonicSocket.ts test_arrange_chat_sync.ts tools/test-arrange-chat-audio-browser.mjs` -> `0` errors, `0` warnings
  - `node --import tsx --test test_arrange_chat_sync.ts test_studio_garden.ts` -> `18/18` passed (`4/4` Arrange-Chat + `14/14` Garden)
  - `npm run test:studio-joined` -> `41/41` passed
  - `npm run test:music-quality` -> passed
  - `npx tsx test_agent_validator.ts` -> `64/64` passed
- **Owned files delivered:**
  - `src/lib/studio/arrangeChatPlan.ts` (`AG-01`)
  - `src/lib/arrangement/commands.ts` (`AG-02`)
  - `src/lib/arrangement/sessionSync.ts` (`AG-02`)
  - `src/hooks/useArrangementDraft.ts` (`AG-03`)
  - `src/hooks/useSonicSocket.ts` (`AG-03`)
  - `test_arrange_chat_sync.ts` (`AG-01..AG-03` unit verification)
  - `tools/test-arrange-chat-audio-browser.mjs` (`AG-04` Chromium `SONG` audio + EBU R128 harness, ready for full-stack run once `DS` and `ZC` land)

## Completed & Pending Tasks

- [x] **AG-01 · Shared Arrange-Chat & Rhythm schemas (`src/lib/studio/arrangeChatPlan.ts`).** Published strict Zod schemas (`arrangementContextSchema`, `arrangementAgentPatchSchema`, `arrangeClipBeatPatchSchema`, `arrangeLaneMixPatchSchema`, `rhythmReportSchema`), `dbToLinearGainSplit` / `linearVolumeToDb`, `inspectSubdivisionGrid`, `repairPatternRhythmGrid`, `deriveFallbackArrangeExecution` (including defense-in-depth tonal-track preservation and `aether_rock_*` kit retention), and `ARRANGE_CHAT_GOLDEN_FIXTURES`.
- [x] **AG-02 · Surgical `Arrange` sync & clip/filter commands (`commands.ts`, `sessionSync.ts`).** Added `update_clip_source` and `set_lane_filter` to local `commandSchema` while leaving paired external `arrangementEditSchema` untouched. Implemented `applyAgentArrangementPatch` supporting `update_existing_clips`, `insert_fill_bar` (carving e.g. bars `1–8` into `1–7` + `8` without overlap), `add_section_clip`, and `replace_lane_loop`, plus `dB` fader (`Lane.volume` + `Clip.gain`) and `Lane.fx.filter` (`lpf`/`hpf`/`bpf`) updates without disturbing manual clips on other lanes.
- [x] **AG-03 · `useSonicSocket` & `useArrangementDraft` bridge (`src/hooks/useSonicSocket.ts`, `src/hooks/useArrangementDraft.ts`).** Wired live `arrangementContext` on `/api/agent` requests, validated `data.arrangementPatch` + `data.rhythmReport` with client fallback, and exposed `registerArrangementBridge`, `lastArrangementPatch`, `lastRhythmReport`, `lastUpdatedClipIds`, `applyRecommendedTempo`, `dismissRhythmReport`, and `restoreSonicStateSnapshot`.
- [ ] **AG-04 · End-to-end Chromium `SONG` audio & EBU R128 verification.** Harness published in `tools/test-arrange-chat-audio-browser.mjs`; execute against the integrated build once **DeepSeek** (`DS-01..DS-05`) and **ZCode** (`ZC-01..ZC-05`) complete their mounted changes.

---

## Handoff Contracts for DeepSeek (`DS-01..DS-05`)

Import directly from `@/lib/studio/arrangeChatPlan`:

```ts
import {
    arrangementContextSchema,
    arrangementAgentPatchSchema,
    rhythmReportSchema,
    extractInstrumentIdsFromPattern,
    inspectSubdivisionGrid,
    repairPatternRhythmGrid,
    ARRANGE_CHAT_GOLDEN_FIXTURES,
    type StudioArrangementContext,
    type ArrangementAgentPatch,
    type RhythmReport,
} from '@/lib/studio/arrangeChatPlan';
```

- On `POST /api/agent`, parse `const parsedArrange = arrangementContextSchema.safeParse(body.arrangementContext)`.
- Return the standard `{ type: "update_tracks", thought, bpm, tracks }` shape plus validated `arrangementPatch: ArrangementAgentPatch` and `rhythmReport: RhythmReport`.

---

## Handoff Contracts for ZCode (`ZC-01..ZC-05`)

Consume from `useSonicSocket(...)` in `src/components/SonicInterface.tsx`:

```ts
const {
    // ...existing fields...
    registerArrangementBridge,
    lastArrangementPatch,
    lastRhythmReport,
    lastUpdatedClipIds,
    applyRecommendedTempo,
    dismissRhythmReport,
    restoreSonicStateSnapshot,
} = useSonicSocket({ ... });
```

1. **Register the live bridge in `SonicInterface.tsx`:**
   ```ts
   useEffect(() => registerArrangementBridge({
       readContext: () => ({
           arrangement: playlistRef.current,
           activeView: viewForMode(viewMode),
           transportMode,
       }),
       commitAgentUpdate: ({ previousState, nextArrangement }) => {
           const prevArrange = playlistRef.current;
           const prevName = projectName;
           omitTimelineHistory.current = true;
           updatePlaylist(nextArrangement);
           rememberEdit({
               type: 'liveControl',
               restore: () => {
                   omitTimelineHistory.current = true;
                   updatePlaylist({ ...prevArrange, isPlaying: playlistRef.current.isPlaying });
                   setProjectName(prevName);
                   if (previousState) restoreSonicStateSnapshot(previousState);
               },
           });
       },
       commitRecommendedTempo: (bpm) => {
           updatePlaylist({ ...playlistRef.current, bpm });
           setTempoBpm(bpm);
       },
   }), [projectName, registerArrangementBridge, rememberEdit, restoreSonicStateSnapshot, transportMode, updatePlaylist, viewMode]);
   ```
2. **Pass `lastArrangementPatch`, `lastRhythmReport`, `applyRecommendedTempo`, and `dismissRhythmReport` to `<StudioChatDock />`** to render the Arrange update pill and the `Apply <Recommended> BPM` button (`≥44 px` target on mobile).
