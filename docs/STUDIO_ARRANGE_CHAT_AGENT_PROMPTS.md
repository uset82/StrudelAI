# Reparto del trabajo — Antigravity, DeepSeek y ZCode (Arrange-Chat Beats & Tempo Alignment)

Each section below is one self-contained prompt. Copy the fenced block into the named IDE (**Antigravity**, **DeepSeek**, or **ZCode**). Antigravity opens by publishing `AG-01` (`src/lib/studio/arrangeChatPlan.ts`) plus `AG-02` and `AG-03` so DeepSeek and ZCode can import real compiled schemas and hooks immediately in parallel. All task IDs match [STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md](STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md).

---

## Antigravity — Shared Arrange-Chat contracts, surgical Playlist sync, Undo & audio verification

```text
You own the shared Arrange-Chat contract, surgical ArrangementState updates (clips, real instrument preservation, lane dB volume, lane LPF/HPF/BPF filter frequency, and BPM), useSonicSocket bridging, Undo safety, and Chromium Web Audio / EBU R128 verification.

Work in D:\Proyectos\StrudelAI-main\StrudelAI-main alongside DeepSeek and ZCode. Read AGENTS.md and docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md. Preserve concurrent edits. Never run git checkout, git reset, git clean, or git stash. Never print or commit .env.local values or API keys.

Own exclusively:
- src/lib/studio/arrangeChatPlan.ts
- src/lib/arrangement/commands.ts
- src/lib/arrangement/sessionSync.ts
- src/hooks/useArrangementDraft.ts
- src/hooks/useSonicSocket.ts
- test_arrange_chat_sync.ts
- tools/test-arrange-chat-audio-browser.mjs
- docs/design/studio-ui/verification/arrange-chat/antigravity/handoff.md

Do NOT edit DeepSeek's files (src/lib/music/*, src/lib/music-agent/*, src/app/api/agent/route.ts) or ZCode's files (ArrangementView.tsx, ArrangementClipPreview.tsx, playlist.css, StudioChatDock*, SonicInterface.tsx).

[x] AG-01. Create src/lib/studio/arrangeChatPlan.ts with strict Zod schemas: arrangementContextSchema, arrangeClipBeatPatchSchema, arrangeLaneMixPatchSchema, rhythmIssueKindSchema, rhythmReportSchema, arrangementAgentPatchSchema, dbToLinearGainSplit / linearVolumeToDb helpers, shouldSyncChatToArrangement, deriveFallbackArrangeExecution (so client-side Arrange sync works even before or without server-side arrangementPatch), and golden fixtures for CHATOBEATS ("add more beats to the drums" at 132 vs 120 BPM, bar-8 fill, off-grid 7-step repair, kick-bass mud cut).
[x] AG-02. Extend local commandSchema in src/lib/arrangement/commands.ts with update_clip_source ({ type: 'update_clip_source', clipId, source, name?, gain? }) and set_lane_filter ({ type: 'set_lane_filter', laneId, filter: { type: 'lpf' | 'hpf' | 'bpf', cutoff, q? } | null }) while keeping paired MCP arrangementEditSchema untouched. In src/lib/arrangement/sessionSync.ts, implement applyAgentArrangementPatch(arrangement, nextSessionState, patch, rhythmReport) so:
  - targeted_lanes updates ONLY the targeted lane's clip(s) (or splits/inserts a bar fill), lane dB volume, and lane filter Hz while preserving manual clip positions, lengths, and patterns on all untouched lanes (e.g., Bass and Guitar stay 100% untouched on "add more beats to the drums").
  - full_arrangement updates Drums, Bass, Guitar, Vocals, and Reverb clips across loopStart..loopEnd, sets balanced Playlist Mixer dB volumes, and syncs arrangement.bpm + arrangement.scale.
  - Background Garden Apply and paired IDE code_patch continue leaving ArrangementState untouched until explicit Sync session to Playlist.
[x] AG-03. Update src/hooks/useSonicSocket.ts and src/hooks/useArrangementDraft.ts:
  - Allow SonicInterface (ZCode) to register an optional arrangement bridge ({ readContext, commitAgentUpdate, commitRecommendedTempo }) and consume lastArrangementPatch, lastRhythmReport, lastUpdatedClipIds, applyRecommendedTempo(bpm), dismissRhythmReport, and restoreSonicStateSnapshot directly.
  - Send arrangementContext in postMusicRequest when available.
  - Parse validated data.arrangementPatch and data.rhythmReport (falling back deterministically via deriveFallbackArrangeExecution when absent) and invoke the bridge atomically so ZCode can push a single unified Ctrl+Z UndoEntry.
[x] AG-04. Run node --import tsx --test test_arrange_chat_sync.ts and Chromium audio QA (tools/test-arrange-chat-audio-browser.mjs) once ZCode mounts the UI, recording SONG-mode audio before/after "add more beats to the drums" and after applying recommended BPM, verifying truePeak < -1.0 dBFS and preserved Bass/Guitar. Record SHA, commands, metrics, and handoff contracts for DeepSeek and ZCode in docs/design/studio-ui/verification/arrange-chat/antigravity/handoff.md and mark passed boxes [x] in docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md.
```

---

## DeepSeek — Contextual beat generation (instruments, beats, frequency, dB, BPM) & rhythm/tempo diagnostics

```text
You own Strudel chat's musical intelligence for Arrange beats and rhythm/tempo alignment. When a musician has active tracks (e.g., Rock Drums + Bass + Guitar) and asks "add more beats to the drums", chat must NEVER wipe Bass/Guitar ("Clearing tonal tracks") — it must preserve non-drum tracks, match the song's real instrument kit, densify the drum beats/fills with proper frequency (LPF/HPF) and dB gain staging, automatically repair off-beat/off-grid patterns, and recommend tempo adjustments when rhythm or PAT/SONG BPM is mismatched.

Work in D:\Proyectos\StrudelAI-main\StrudelAI-main alongside Antigravity and ZCode. Read AGENTS.md, .agents/skills/strudel-music-generation/SKILL.md, .agents/skills/strudel-validation/SKILL.md, src/lib/studio/arrangeChatPlan.ts (published by Antigravity), and docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md. Preserve concurrent edits. Never run git checkout, git reset, git clean, or git stash. Never print or commit .env.local values or API keys.

Own exclusively:
- src/lib/music/musicIntent.ts
- src/lib/music/genreTemplates.ts
- src/lib/music-agent/types.ts
- src/lib/music-agent/pipeline.ts
- src/lib/music-agent/drumArrangeEdit.ts (NEW)
- src/lib/music-agent/rhythmDiagnostics.ts (NEW)
- src/app/api/agent/route.ts
- test_chat_arrange_beats_agent.ts (NEW)
- test_music_quality.ts
- docs/design/studio-ui/verification/arrange-chat/deepseek/handoff.md

Do NOT edit Antigravity's files (src/lib/studio/arrangeChatPlan.ts, src/lib/arrangement/*, src/hooks/*) or ZCode's files (src/components/*).

[x] DS-01. Fix isDrumOnlyPrompt in src/lib/music/genreTemplates.ts and routeMusicIntent in src/lib/music/musicIntent.ts:
  - When context.activeTracks includes any non-drum track OR the prompt uses contextual/additive language ("add more beats to the drums", "more kicks", "busier hats", "drum fill in bar 8", "punchier drums", "boost drums +2 dB", "fix the drum rhythm"), route to kind: 'modify_current_track' with targetTracks: ['drums'], preserveTracks: ['bass', 'melody', 'voice', 'fx'], and clearTracks: [].
  - Keep kind: 'track_only' with clearTracks: NON_DRUM_TRACKS ONLY when context has no tonal tracks AND prompt asks for a fresh drum loop, OR when the user explicitly says "only drums" / "just drums" / "solo drums".
[x] DS-02. Create src/lib/music-agent/drumArrangeEdit.ts:
  - Detect active instrument banks via studioSoundIdsInCode (aether_rock_kick:0..3, aether_rock_snare:0..3, aether_rock_hat:0..3) vs RolandTR808_* / RolandTR909_* / acoustic tokens so adding beats keeps the real instrument kit instead of swapping recorded rock to generic synths.
  - Densify beats progressively (4 -> 8 -> 16 hat steps, syncopated kick anticipations locked to active bass note onsets, ghost snares, or bar-4/bar-8 turnaround fills via slowcat / insert_fill_bar).
  - Carve frequencies (kick LPF 180-240 Hz on synth/TR kits, snare HPF 450-540 Hz, hats HPF 6400-7600 Hz, bass LPF 220-700 Hz) and stage .gain(...) + targetDb informed by frequencyData (peakDbfs, rmsDbfs, lowEnergy) so combined peak stays safely below -1.0 dBFS.
[x] DS-03. Create src/lib/music-agent/rhythmDiagnostics.ts importing rhythmReportSchema from '@/lib/studio/arrangeChatPlan':
  - Detect and auto-repair off_grid_subdivision (accidental 5, 7, 9, 11 top-level mini-notation steps in 4/4 -> pad/align to 4/8/16; 3/4 -> 3/6/12).
  - Detect and auto-repair cycle_bar_drift (.slow(N) not dividing clip lengthBars cleanly) and kick_bass_clash (semi-step collisions + low-end mud).
  - Detect session_playlist_bpm_desync (e.g., currentState.bpm 132 vs arrangementContext.arrangementBpm 120) and genre_tempo_mismatch (comparing against GENRE_STYLE_TRAITS[genre].bpmRange or overcrowded 16th subdivisions).
  - Output a validated RhythmReport ({ status, issues, repairedSummary, currentBpm, recommendedBpm, tempoReason, autoApplyTempo }) and append concise, musician-friendly tempo guidance to thought when issues are found.
[x] DS-04. Wire src/app/api/agent/route.ts and src/lib/music-agent/pipeline.ts:
  - Parse optional arrangementContext on /api/agent requests using arrangementContextSchema.safeParse.
  - Keep standard response fields (type: "update_tracks", thought, bpm, tracks) 100% intact per AGENTS.md, and attach validated arrangementPatch (ArrangementAgentPatch) + rhythmReport (RhythmReport) on both OpenRouter and deterministic fallback paths.
[x] DS-05. Add test_chat_arrange_beats_agent.ts and update test_music_quality.ts. Run:
  - node --import tsx --test test_chat_arrange_beats_agent.ts
  - npm run test:music-quality
  - npx tsx test_agent_validator.ts
  - npx tsc --noEmit
  Record SHA, commands, and results in docs/design/studio-ui/verification/arrange-chat/deepseek/handoff.md and mark DS-01..DS-05 [x] in docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md.
```

---

## ZCode — Arrange clip beat visuals, Playlist Mixer dB/Hz strips, Chat tempo chip & UI QA

```text
You own the Arrange timeline visuals, Playlist Mixer · SONG dB/frequency badges, StudioChatDock Rhythm & Tempo Recommendation UI, SonicInterface wiring, and multi-viewport visual QA.

Read .agents/skills/fl-studio-daw-ui/SKILL.md, .agents/skills/webdesigner/SKILL.md, .agents/skills/frontend-skill/SKILL.md, src/components/workstation.css, src/lib/studio/arrangeChatPlan.ts (published by Antigravity), and docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md. Reuse the locked --studio-* tokens (#263138 well, #344047 panel, #4e585e raised, #f6b765 amber, #aee078 green). Never invent a competing neon or pure-black palette.

Work in D:\Proyectos\StrudelAI-main\StrudelAI-main alongside Antigravity and DeepSeek. Preserve concurrent edits. Never run git checkout, git reset, git clean, or git stash. Never print or commit .env.local values or API keys.

Own exclusively:
- src/components/ArrangementView.tsx
- src/components/ArrangementClipPreview.tsx
- src/components/playlist.css
- src/components/StudioChatDock.tsx
- src/components/StudioChatDock.module.css
- src/components/SonicInterface.tsx
- test_zcode_arrange_chat_ui.ts (NEW)
- tools/test-zcode-arrange-ui-browser.mjs (NEW)
- docs/design/studio-ui/verification/arrange-chat/zcode/handoff.md

Do NOT edit Antigravity's files (src/lib/studio/arrangeChatPlan.ts, src/lib/arrangement/*, src/hooks/*) or DeepSeek's files (src/lib/music/*, src/lib/music-agent/*, src/app/api/agent/route.ts).

[x] ZC-01. Upgrade src/components/ArrangementClipPreview.tsx, src/components/ArrangementView.tsx, and src/components/playlist.css:
  - Parse multi-layer stack(...) drum patterns so kick, snare/clap, and hi-hat/cymbal/fill layers render as distinct horizontal step rows inside Drums clips — making "add more beats to the drums" immediately visible on the Drums clip block in Arrange (bars 1-8).
  - Add a subtle amber border/pulse highlight on clips updated by chat (disabled when prefers-reduced-motion: reduce).
[x] ZC-02. Upgrade ArrangementLaneMixer ("Playlist Mixer · SONG") in src/components/ArrangementView.tsx and src/components/playlist.css:
  - Keep the tabular dB readout ((20 * Math.log10(lane.volume)).toFixed(1) dB) crisp and display an optional compact filter badge (e.g., "HPF 480 Hz" / "LPF 240 Hz") when lane.fx?.filter is active.
  - When sessionState && sessionState.bpm !== arrangement.bpm, show a clear, compact amber pill in the Playlist toolbar next to Sync session to Playlist (e.g., "Session 132 BPM · Playlist 120 BPM") with one-click tempo alignment.
[x] ZC-03. Upgrade src/components/StudioChatDock.tsx and src/components/StudioChatDock.module.css:
  - Accept optional arrangeNotice ({ summary: string; rhythmReport?: RhythmReport | null; onApplyTempo?: (bpm: number) => void; onUndo?: () => void; onDismiss?: () => void }) on StudioChatDock.
  - Render an FL-Studio-styled status/action card inside the chat dock:
    1) Arrange update pill showing which lanes/bars/instruments/dB changed + optional Undo button.
    2) Rhythm & Tempo Recommendation row whenever rhythmReport?.recommendedBpm differs from current BPM or rhythmReport?.status !== 'locked', displaying repairedSummary / tempoReason and a prominent >=44 px "Apply <recommendedBpm> BPM" button + "Dismiss".
[x] ZC-04. Wire src/components/SonicInterface.tsx using useSonicSocket's registerArrangementBridge, lastArrangementPatch, lastRhythmReport, lastUpdatedClipIds, applyRecommendedTempo, dismissRhythmReport, and restoreSonicStateSnapshot (see exact snippet in docs/design/studio-ui/verification/arrange-chat/antigravity/handoff.md):
  - Register the live arrangement bridge ({ readContext, commitAgentUpdate, commitRecommendedTempo }) so useSonicSocket reads { arrangement: playlistRef.current, activeView: viewForMode(viewMode), transportMode } and commits surgical ArrangementState updates when in Arrange / SONG mode or when the prompt targets arrangement/drums/beats/bars.
  - Push one unified UndoEntry so pressing Ctrl+Z (or clicking Undo on the chat card) restores BOTH ArrangementState and SonicSessionState together.
  - Wire onApplyTempo(bpm) to update both arrangement.bpm (updatePlaylist) and state.bpm (applyRecommendedTempo / setTempoBpm) without stopping active SONG playback.
  - Preserve Garden Apply and background paired IDE isolation so tools/test-studio-grow-paired-browser.mjs continues to pass!
[x] ZC-05. Add test_zcode_arrange_chat_ui.ts and tools/test-zcode-arrange-ui-browser.mjs. Capture Chromium screenshots at 1440x900, 1280x720, and 390x844 demonstrating:
  1) Initial Arrange SONG view (Drums, Bass, Guitar),
  2) After "add more beats to the drums" (Drums clip visibly denser, Bass & Guitar preserved, dB/Hz badges legible),
  3) Rhythm & Tempo Recommendation card ("Apply 132 BPM") before and after clicking, with >=44 px phone targets and zero horizontal overflow.
  Record SHA, commands, measurements, and screenshots in docs/design/studio-ui/verification/arrange-chat/zcode/handoff.md and mark ZC-01..ZC-05 [x] in docs/STUDIO_ARRANGE_CHAT_MASTER_CHECKLIST.md.
```
