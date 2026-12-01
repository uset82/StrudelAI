# DeepSeek — 3D Workstation AI music, OLED code & validation handoff

- **Owner:** DeepSeek (music agents, Strudel validation, API, workstation copy)
- **Tested source:** `f732e38` on `codex/browser-audio-pipeline` (the shared working tree also contains Antigravity's 3D/store/audio files and ZCode's OLED/Home files)
- **API:** `/api/agent` stays `{ type: "update_tracks", thought, bpm, tracks }` plus optional `displayCode`, `musicalKey`, `bars`, `arrangementPatch`, `rhythmReport`.
- **`HOME_EXAMPLE_PROMPT`:** untouched.

## Checklist

- [x] **P7.36 — Workstation-aware orchestration + immediate fallback.** `/api/agent` accepts optional `workstationContext` (`musicalKey`, `bars`, `knobs`). Key overrides the brief/theory/generated note material; bars drive the arrangement metadata and display header. A missing provider key returns exactly one built-in take (`Made with the built-in generator.`) with the same response shape. Timeout/quota paths already return from the single provider call without model rotation.
- [x] **P7.37 — Full-track intent/theory/sound/stem generation.** Rock, 90 BPM Boom-Bap and Acid 303 prompts route through the shared intent/theory/sound pipeline and produce five track keys with genre-specific kits and roles.
- [x] **P7.38 — OLED-ready `displayCode`.** Every `update_tracks` response gets `stack(...)` with `// Drums`, `// Bass`, `// Melody`, `// Voice`, `// FX` comments and a header `// StrudelAI workstation · <bpm> BPM · Key: … · Bars: …`. `musicalKey`/`bars` are returned when supplied.
- [x] **P7.39 — Validation.** Generated stems run through `validateGeneratedTracks` and `StrudelCodeAudioValidationAgent`; suggested patches are applied, invalid output falls back locally, and the final response is revalidated.
- [x] **P7.40 — Sandbox isolation.** New generated tracks are scrubbed of `window`, `document`, `cookie`, `fetch`, `eval`, `Function`, `process`, `import`, `localStorage`, `sessionStorage`, `XMLHttpRequest`, `WebSocket`, `require` and `globalThis` before validation/display.
- [ ] **P7.41 — Showcase copy + OLED wiring.** DS delivered `STRUDEL_WORKSTATION_HERO`, `WHAT_IS_STRUDEL`, `WORKSTATION_FEATURE_CARDS`, `WORKSTATION_STARTER_PILLS`, `LEARN_STRUDEL_LESSONS`, the three starter prompts and the deterministic chat explanation. ZCode's `HomeRequestPanel` already imports and renders the starter pills; the OLED lessons/live reveal and the final `What Is Strudel?` wiring remain shared UI work.
- [x] **P7.42 — Multi-turn stem refinement.** `make the guitar more distorted`, `drop the bass an octave`, `more dub delay on melody` and `add a drum fill in bar 8` modify only the requested stem; other active stems stay byte-identical.
- [x] **P8.43 — Recorded/kit drums.** Rock uses `aether_rock_kick/snare/hat:0..3`; boom-bap uses 808/909; acid/techno use 909. Multi-velocity variants and a ghost-snare layer are present.
- [x] **P8.44 — Guitar, bass and keys.** Recorded rock guitar is filtered to 3800 Hz with controlled distortion; recorded bass is low-passed at 680 Hz; hip-hop workstation texture uses a warm piano/Rhodes-style chord layer; acid gets a filtered high stab.
- [x] **P8.45 — Velocity and human feel.** Multi-velocity drum tokens, ghost notes, rests and phrase variation are used instead of a single static hit.
- [ ] **P8.46 — Shared headroom gate.** DS applies deterministic static-gain staging (`estimatedPeakDbfs < -1.0`) and kick/bass separation in the API response; final true-peak verification against the real Web Audio master remains with Antigravity's `P8.47`/Chromium QA.
- [x] **P9.49 — Agent/quality suites.** See commands below.

## Commands and results

```powershell
node --import tsx --test test_3d_workstation_agent.ts test_chat_arrange_beats_agent.ts
# 33 tests, 33 pass, 0 fail

npm run test:music-quality
# Music quality regression tests passed.

npx tsx test_agent_validator.ts
# 64 passed, 0 failed

npx tsc --noEmit
# clean

npm run build
# exit 0

npm run test:studio
# 147 passed, 1 skipped, 0 failed

npm run test:studio-joined
# 41 passed, 0 failed

npm run lint
# 0 errors, 1 warning in scratch_grow_harness.mjs (not this owner's module)
```

`npm run lint` now passes the DS changes with 0 errors; the only warning is an unrelated scratch harness. The full lint gate is green for this lane.

## Consumer contract

```ts
// ZCode / Antigravity
import {
  STRUDEL_WORKSTATION_HERO, WHAT_IS_STRUDEL, WORKSTATION_FEATURE_CARDS,
  WORKSTATION_STARTER_PILLS, LEARN_STRUDEL_LESSONS,
} from '@/lib/studio/strudelShowcase';
import { STUDIO_QUICK_PROMPTS } from '@/lib/dj/djQuickPrompts';
```

`POST /api/agent` request addition:

```json
"workstationContext": {
  "musicalKey": "C minor",
  "bars": 16,
  "knobs": { "filter": 0.4, "reverb": 0.6, "delay": 0.3 }
}
```

Response additions:

```json
"displayCode": "// StrudelAI workstation · 132 BPM · Key: C minor · Bars: 16\nstack(…// Drums…// Bass…// Melody…)",
"musicalKey": "C minor",
"bars": 16
```

- The OLED should display `displayCode` as-is in CodeMirror; comments are intentional.
- `musicalKey`/`bars` are optional for legacy callers.
- `arrangementPatch`/`rhythmReport` remain optional and ride alongside unchanged standard fields.
- `what is strudel` / `how does strudel work` returns a `chat` response and never clears active tracks.

## Open items for the integrated build

- ZCode wiring of `P7.41` UI and live code reveal.
- The browser request sender must include `workstationContext` from `useWorkstationStore` in `postMusicRequest`; the API contract and normalization are ready, but that hook is owned by the peer integration lane.
- Antigravity `P8.47` true-peak measurement and full Chromium 3D/OLED integration QA.
- Full `INT` gate must be rerun on the integrated tree; no deployment/push is implied by this handoff.
- No provider keys, `.env.local` values or secrets are included here.
