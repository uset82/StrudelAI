# Garden browser handoff

Use `useGardenComparison()` from `@/components/GardenComparisonContext` inside SynplantGarden. The workstation supplies the context. The TypeScript declarations are in [gardenComparison.ts](../../../../../../src/lib/studio/gardenComparison.ts).

| Owner | Callback | Observable result |
|---|---|---|
| Antigravity | Register a stable instrument in an effect and return `comparison.registerInstrument({inspect, grow})` as its cleanup. Read current values from a ref. | `inspect()` returns the actual seed key, mutation depth, twelve branch radii, selected branch, selected slot, sounding flag, revision and current family. Index 0 is C, 3 is D♯ and 11 is B. |
| Antigravity | `grow(request)` synchronously publishes the family to the instrument ref, schedules its React state update and returns the same three candidates. | Growing is silent. A/B/C have distinct, stable IDs. Each timbre specifies synth, cutoff in Hz, resonance, attack and decay in seconds. For drums the source sample remains the selected hit. Increment plantRevision when the seed, target or editable growth changes. Creating a family and selecting a slot preserve the source revision. |
| WorkBuddy | Display the instrument snapshot and forward gestures to Antigravity. | A focused B and selected Original remain distinguishable at rest. Only the audition engine turns on signal. |
| Antigravity | `comparison.auditionSource(target)` and `await comparison.capture(target, abortSignal)` | Reuse the returned phrase object for all four slots. Timing is in cycles, with BPM attached. If missing, offer the returned reference note or hit. Capture records scheduled events on the selected live track. A cancelled or empty take leaves the reference available. |
| Antigravity | `comparison.apply({roomId,projectRevision,plantRevision,target,slot,candidateId})` | Use the revisions of the original family. On review, show the original source beside the separate editable reference patch. The musician chooses how to adapt that sound. |
| DeepSeek | The browser adapts the paired wire schema in `gardenPaired.ts` to the registered instrument. | The paired revision identifies a particular room/project/plant combination. A staged acknowledgement carries the actual browser candidate IDs. Pending and disconnected belong to the pairing session. |

Illustrative local instrument request, independent of live test evidence:

```json
{"version":1,"roomId":"grow-baseline-1a76510","requestId":"r1","projectRevision":12,"plantRevision":7,"target":{"trackId":"bass"},"intent":"Give this bass more bite"}
```

On success the receipt identifies request r1 and maps A/B/C to the IDs supplied by the plant. A drum request can use `{"trackId":"drums","drumVoice":"sd"}`. Invalid requests, another room, a stale revision, an unrelated target, an unavailable instrument and conflicting reuse of an ID each have an explicit rejection. Read-only pairing can inspect a shared plant. Draft permission enables growing. Neither operation starts sound.
