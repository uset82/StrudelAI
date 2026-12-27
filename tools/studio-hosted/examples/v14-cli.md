# Live DJ CLI — v1.4 contract 1.4 recipes (copy-paste)

These commands drive the same 32-tool hosted MCP surface as HTTP MCP and the stdio bridge. They are
verified by `test_dj4_deepseek_w2.ts` (three-path parity) and by `v14-examples.test.mjs` (this
file is scanned for secrets). Run them from the repository root.

## 1. Start a local bridge and pair

```powershell
# Terminal A — local loopback bridge (MCP session id stays in that process's memory)
node tools/studio-hosted/live-cli.mjs serve-remote http://127.0.0.1:3172 --port 3859

# Terminal B — pair with the one-use code shown by the browser studio.
# The code is a runtime secret: pass it as an argument at the moment of pairing, never commit it.
node tools/studio-hosted/live-cli.mjs --port 3859 call --tool hosted_pair_redeem --args "{\"code\":\"<one-use code from the browser studio>\"}"
```

`http://127.0.0.1:3172` is a local Studio server with `AETHER_HOSTED_PAIRING=1`. For a hosted
deployment use its `https://` origin. `serve-remote` needs the opt-in `control` scope for
`deck`/`bundle` and `perform` for `cue-replace`/`cue-cancel`; the browser grants those when pairing
(control requires Performer mode).

## 2. Monitoring and state

```powershell
node tools/studio-hosted/live-cli.mjs --port 3859 hud --beat-phase 0.25 --intended-move-note "build the drop"
node tools/studio-hosted/live-cli.mjs --port 3859 crate --limit 2
node tools/studio-hosted/live-cli.mjs --port 3859 preview --deck A --action play --track-id trk_fd53f75d4739174d --position-sec 0.5 --duration-ms 1200 --stem vocals --gain 0.7
```

`hud` is the read-only StudioHudV14 view (bar, beat, meter, BPM, `nextSafeBar`, meter-aware
`leadTimeMs`/`leadTimeBars` with the 50 ms cutoff, decks, code tracks, queued moves, controller,
audio health, Ears v3). `preview` is a private prelisten descriptor: it never schedules a command
and never touches the master.

## 3. Deck transition, atomic bundle and cue control

```powershell
node tools/studio-hosted/live-cli.mjs --port 3859 deck --action transition --deck A --bars 8 --style eq_bass_swap --idempotency-key deck-transition-1 --bar 12 --label "Parity transition"
node tools/studio-hosted/live-cli.mjs --port 3859 bundle --idempotency-key bundle-1 --bar 13 --args-file tools/studio-hosted/examples/v14-bundle-args.json
node tools/studio-hosted/live-cli.mjs --port 3859 cue-replace --request-id cue-live --idempotency-key replace-1 --bar 6 --source "s(\"bd*4, ~ cp ~ cp\")" --beat-phase 0.94
node tools/studio-hosted/live-cli.mjs --port 3859 cue-cancel --request-id cue-cancel-me --idempotency-key cancel-1 --beat-phase 0.94
```

- `deck`/`bundle` emit one `{type:"perform", v14:{kind:"bundle", ...}}` command under `control`.
- `cue-replace` emits `{type:"perform", v14:{kind:"cue_control", action:"replace", ...}}`; `cue-cancel`
  uses the existing `cue` cancel command. Both require `perform` and are refused with `cue_locked`
  inside the last 50 ms before the target bar; the original cue stays untouched.
- Retry a lost reply with the **same** `--idempotency-key`: the server returns the same receipt and
  never repeats the move. A different payload with the same key returns `request_conflict`.

## 4. Timeline (latency buckets)

```powershell
node tools/studio-hosted/live-cli.mjs timeline --log take-log.json --json
node tools/studio-hosted/live-cli.mjs timeline --log take-log.json
```

`timeline` prints `modelThinkMs`, `ideTransportMs`, `engineScheduleDelayMs`, `audibleVerifyMs` and
`unmeasuredMs` in ms and bars, plus rejected actions, retries, recovery time and user interventions.
Missing observations are `null` / `missing`, never 0. The take-log format is documented at
`computeTimelineReport` in `tools/studio-hosted/live-cli.mjs`.

## 5. Generic escape hatch

```powershell
node tools/studio-hosted/live-cli.mjs --port 3859 call --tool hosted_studio_hud --args "{\"beatPhase\":0.25}"
node tools/studio-hosted/live-cli.mjs --port 3859 call --tool hosted_deck_perform --args-file tools/studio-hosted/examples/v14-deck-args.json
```

Any of the 32 tools can be called with `call --tool <name> [--args <json> | --args-file <path>]`.
